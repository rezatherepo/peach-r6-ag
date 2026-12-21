import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const mockGetUser = vi.fn()
const mockApplyCookies = vi.fn((res: Response) => res)
let activeTestExecutor: unknown = null
let activeFakeR2: unknown = null
let r2ConfiguredFlag = true

vi.mock('@/lib/supabase/route', () => ({
  createRouteHandlerSupabaseClient: () => ({
    supabase: { auth: { getUser: mockGetUser } },
    applyCookies: mockApplyCookies,
  }),
}))

vi.mock('@/lib/server/ledger', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/ledger')>('@/lib/server/ledger')
  return {
    ...actual,
    createPostgresExecutor: () => activeTestExecutor,
  }
})

vi.mock('@/lib/storage/r2', async () => {
  const actual = await vi.importActual<typeof import('@/lib/storage/r2')>('@/lib/storage/r2')
  return {
    ...actual,
    isR2Configured: () => r2ConfiguredFlag,
    getR2Storage: () => activeFakeR2,
  }
})

import { GET as photosGET, POST as photosPOST } from '@/app/api/photos/route'
import { POST as photoPresignPOST } from '@/app/api/photos/presign/route'
import { POST as photoFinalizePOST } from '@/app/api/photos/[id]/finalize/route'
import { GET as photoUrlGET } from '@/app/api/photos/[id]/url/route'
import { PATCH as photoConsentPATCH } from '@/app/api/photos/[id]/consent/route'
import { DELETE as photoDELETE } from '@/app/api/photos/[id]/route'
import { POST as refVideoPresignPOST } from '@/app/api/uploads/ref-video/presign/route'
import { POST as refVideoFinalizePOST } from '@/app/api/uploads/ref-video/finalize/route'
import { createPgliteExecutor } from '@/lib/server/ledger'
import { createR2Storage, type R2Config, type R2Storage } from '@/lib/storage/r2'
import { finalizePhotoUpload, finalizeRefVideoUpload } from '@/lib/server/photos-api'
import { createInMemoryS3Fake } from './r2.test'

const SUPABASE_STUBS = `
  create schema if not exists auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create or replace function auth.uid()
  returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create role anon;
  create role authenticated;
  create role service_role;
`

const sql0001 = readFileSync(fileURLToPath(new URL('../../supabase/migrations/0001_init.sql', import.meta.url)), 'utf8')
const sql0002 = readFileSync(
  fileURLToPath(new URL('../../supabase/migrations/0002_phase4_and_trio_inputs.sql', import.meta.url)),
  'utf8',
)

const USER_A = 'c1000001-cccc-4ccc-8ccc-ccccccccccc1'
const USER_B = 'c2000002-cccc-4ccc-8ccc-ccccccccccc2'

const TEST_R2_CONFIG: R2Config = {
  accountId: 'acc123',
  accessKeyId: 'ak',
  secretAccessKey: 'sk',
  endpoint: 'https://acc123.r2.cloudflarestorage.com',
  buckets: {
    uploads: 'peach-uploads-test',
    renders: 'peach-renders-test',
    scenes: 'peach-scenes-public-test',
  },
  publicScenesUrl: 'https://pub-test.r2.dev',
  signedUrlTtlSeconds: 900,
}

async function makePortraitJpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 640, height: 800, channels: 3, background: { r: 200, g: 160, b: 140 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

describe('Phase 3 photos & ref-video API routes (demo 503, auth, cross-user 403, ffprobe)', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite
  let r2: R2Storage

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
      USER_A,
      'alice@example.com',
      USER_B,
      'bob@example.com',
    ])
    activeTestExecutor = createPgliteExecutor(db)
    const fake = createInMemoryS3Fake()
    r2 = createR2Storage({ config: TEST_R2_CONFIG, client: fake.client, presigner: fake.presigner as never })
    activeFakeR2 = r2
  }, 60000)

  afterEach(() => {
    vi.clearAllMocks()
    r2ConfiguredFlag = true
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  afterAll(async () => {
    await db.close()
  })

  function enableSupabaseEnv() {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
  }

  it('returns 503 in demo mode on every Phase 3 endpoint', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

    const idCtx = { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) }
    expect((await photosGET(new NextRequest('http://localhost:3110/api/photos'))).status).toBe(503)
    expect((await photosPOST(new NextRequest('http://localhost:3110/api/photos', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await photoPresignPOST(new NextRequest('http://localhost:3110/api/photos/presign', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await photoFinalizePOST(new NextRequest('http://localhost:3110/api/photos/x/finalize', { method: 'POST' }), idCtx)).status).toBe(503)
    expect((await photoUrlGET(new NextRequest('http://localhost:3110/api/photos/x/url'), idCtx)).status).toBe(503)
    expect((await photoConsentPATCH(new NextRequest('http://localhost:3110/api/photos/x/consent', { method: 'PATCH', body: '{}' }), idCtx)).status).toBe(503)
    expect((await photoDELETE(new NextRequest('http://localhost:3110/api/photos/x', { method: 'DELETE' }), idCtx)).status).toBe(503)
    expect((await refVideoPresignPOST(new NextRequest('http://localhost:3110/api/uploads/ref-video/presign', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await refVideoFinalizePOST(new NextRequest('http://localhost:3110/api/uploads/ref-video/finalize', { method: 'POST', body: '{}' }))).status).toBe(503)
  })

  it('returns 401 when signed out', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: null } })

    const res = await photoPresignPOST(
      new NextRequest('http://localhost:3110/api/photos/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'image/jpeg', bytes: 1024 }),
      }),
    )
    expect(res.status).toBe(401)
  })

  it('rejects unsupported MIME types and oversized payloads on presign', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_A } } })

    const badMime = await photoPresignPOST(
      new NextRequest('http://localhost:3110/api/photos/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'text/plain', bytes: 100 }),
      }),
    )
    expect(badMime.status).toBe(400)

    const tooBig = await photoPresignPOST(
      new NextRequest('http://localhost:3110/api/photos/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'image/jpeg', bytes: 20 * 1024 * 1024 }),
      }),
    )
    expect(tooBig.status).toBe(400)

    const badVidMime = await refVideoPresignPOST(
      new NextRequest('http://localhost:3110/api/uploads/ref-video/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'video/x-msvideo', bytes: 1000 }),
      }),
    )
    expect(badVidMime.status).toBe(400)
  })

  it('completes presign -> upload -> finalize -> signed URL -> cross-user 403 -> consent -> delete lock/unlock', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_A } } })

    const jpeg = await makePortraitJpeg()
    const presignRes = await photoPresignPOST(
      new NextRequest('http://localhost:3110/api/photos/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'image/jpeg', bytes: jpeg.length, label: 'Studio headshot' }),
      }),
    )
    expect(presignRes.status).toBe(200)
    const presigned = (await presignRes.json()) as { photoId: string; uploadUrl: string; key: string }
    expect(presigned.key).toBe(`uploads/${USER_A}/${presigned.photoId}/original.jpg`)
    expect(presigned.uploadUrl).toContain('X-Amz-Method=PUT')

    // Simulate direct browser PUT to R2
    await r2.putBuffer({ bucket: 'uploads', key: presigned.key, body: jpeg, contentType: 'image/jpeg' })

    // Finalize with mocked single-face detector
    const ex = createPgliteExecutor(db)
    const finalized = await finalizePhotoUpload(ex, {
      userId: USER_A,
      photoId: presigned.photoId,
      r2,
      detector: {
        async detect() {
          return { status: 'ok', faces: [{ box: { x: 180, y: 120, w: 260, h: 300 }, score: 0.96 }] }
        },
      },
    })
    expect(finalized.status).toBe(200)
    if (finalized.status === 200) {
      expect(finalized.faceStatus).toBe('ready')
      expect(finalized.photo.status).toBe('ready')
      expect(finalized.photo.faceCount).toBe(1)
    }

    // Owner gets signed GET URL
    const idCtx = { params: Promise.resolve({ id: presigned.photoId }) }
    const ownerUrlRes = await photoUrlGET(new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}/url?kind=thumb`), idCtx)
    expect(ownerUrlRes.status).toBe(200)
    const ownerUrlJson = (await ownerUrlRes.json()) as { url: string; key: string }
    expect(ownerUrlJson.key).toBe(`uploads/${USER_A}/${presigned.photoId}/thumb.webp`)
    expect(ownerUrlJson.url).toContain('X-Amz-Method=GET')

    // User B gets 403 on User A's photo URL, consent, and delete
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_B } } })
    expect((await photoUrlGET(new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}/url`), idCtx)).status).toBe(403)
    expect(
      (
        await photoConsentPATCH(
          new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}/consent`, {
            method: 'PATCH',
            body: JSON.stringify({ confirmed: true }),
          }),
          idCtx,
        )
      ).status,
    ).toBe(403)
    expect((await photoDELETE(new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}`, { method: 'DELETE' }), idCtx)).status).toBe(403)

    // Owner confirms consent
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_A } } })
    const consentRes = await photoConsentPATCH(
      new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}/consent`, {
        method: 'PATCH',
        body: JSON.stringify({ confirmed: true }),
      }),
      idCtx,
    )
    expect(consentRes.status).toBe(200)
    const consentJson = (await consentRes.json()) as { photo: { consentConfirmed: boolean } }
    expect(consentJson.photo.consentConfirmed).toBe(true)

    // Attach to an active render -> DELETE must be blocked (409)
    const renderRow = await db.query<{ id: string }>(
      `insert into public.renders (user_id, kind, source, quality, status)
       values ($1, 'video', 'scene', '720p', 'rendering') returning id`,
      [USER_A],
    )
    await db.query(`insert into public.render_inputs (render_id, role, photo_id) values ($1, 'reference_1', $2)`, [
      renderRow.rows[0].id,
      presigned.photoId,
    ])

    const blockedDel = await photoDELETE(
      new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}`, { method: 'DELETE' }),
      idCtx,
    )
    expect(blockedDel.status).toBe(409)

    // Once render finishes, DELETE soft-deletes DB row and purges all 3 R2 objects
    await db.query(`update public.renders set status = 'ready' where id = $1`, [renderRow.rows[0].id])
    const okDel = await photoDELETE(
      new NextRequest(`http://localhost:3110/api/photos/${presigned.photoId}`, { method: 'DELETE' }),
      idCtx,
    )
    expect(okDel.status).toBe(200)
    const okDelJson = (await okDel.json()) as { deleted: boolean; objectsRemoved: number }
    expect(okDelJson.deleted).toBe(true)
    expect(okDelJson.objectsRemoved).toBe(3)

    const listRes = await photosGET(new NextRequest('http://localhost:3110/api/photos'))
    const listJson = (await listRes.json()) as { photos: unknown[] }
    expect(listJson.photos).toHaveLength(0)
  })

  it('rejects a 10s reference video server-side and accepts a valid 3.5s clip', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_A } } })
    const ex = createPgliteExecutor(db)

    // 10s clip -> 422 + object purged from R2
    const p1 = await refVideoPresignPOST(
      new NextRequest('http://localhost:3110/api/uploads/ref-video/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'video/mp4', bytes: 2048 }),
      }),
    )
    expect(p1.status).toBe(200)
    const s1 = (await p1.json()) as { uploadSessionId: string; key: string }
    await r2.putBuffer({ bucket: 'uploads', key: s1.key, body: Buffer.from('fake-mp4-10s'), contentType: 'video/mp4' })

    const f1 = await finalizeRefVideoUpload(ex, {
      userId: USER_A,
      body: { uploadSessionId: s1.uploadSessionId },
      r2,
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '10.0' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
        }),
        stderr: '',
      }),
    })
    expect(f1.status).toBe(422)
    if (f1.status !== 200) expect(f1.code).toBe('duration_too_long')
    expect((await r2.head({ bucket: 'uploads', key: s1.key })).exists).toBe(false)

    // 3.5s clip -> 200 + duration_ms persisted
    const p2 = await refVideoPresignPOST(
      new NextRequest('http://localhost:3110/api/uploads/ref-video/presign', {
        method: 'POST',
        body: JSON.stringify({ contentType: 'video/mp4', bytes: 2048 }),
      }),
    )
    const s2 = (await p2.json()) as { uploadSessionId: string; key: string }
    await r2.putBuffer({ bucket: 'uploads', key: s2.key, body: Buffer.from('fake-mp4-3s'), contentType: 'video/mp4' })

    const f2 = await finalizeRefVideoUpload(ex, {
      userId: USER_A,
      body: { uploadSessionId: s2.uploadSessionId },
      r2,
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '3.5' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
        }),
        stderr: '',
      }),
    })
    expect(f2.status).toBe(200)
    if (f2.status === 200) expect(f2.durationMs).toBe(3500)
  })
})
