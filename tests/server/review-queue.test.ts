import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildCatalogSeedSql } from '@/lib/db/seed'

vi.mock('server-only', () => ({}))

const mockGetUser = vi.fn()
const mockApplyCookies = vi.fn((res: Response) => res)
const mockPresignGet = vi.fn()
let mockR2Ready = false
let activeTestExecutor: unknown = null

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
    isR2Configured: () => mockR2Ready,
    getR2Storage: () => ({
      createPresignedGetUrl: mockPresignGet,
    }),
  }
})

import { GET as adminReviewsGET } from '@/app/api/admin/reviews/route'
import { POST as adminReviewDecisionPOST } from '@/app/api/admin/reviews/[id]/decision/route'
import { createPgliteExecutor, type SqlExecutor } from '@/lib/server/ledger'
import { configuredReview } from '@/lib/server/renders/quality'
import {
  decideReview,
  detectAssetMediaType,
  isSafeRenderAssetKey,
  listReviews,
  ReviewApiError,
} from '@/lib/server/renders/review'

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

const MIGRATIONS = [
  '0001_init.sql',
  '0002_phase4_and_trio_inputs.sql',
  '0003_phase7_renders_templates_realtime.sql',
  '0004_provider_calls.sql',
  '0005_face_consent.sql',
  '0006_live_benchmark.sql',
  '0007_consent_lifecycle.sql',
  '0008_benchmark_delivery.sql',
  '0009_consent_lifecycle.sql',
  '0010_security_hardening.sql',
  '0011_render_crash_recovery.sql',
] as const

async function createTestRender(db: PGlite, userId: string, sceneId: string | null = 'soft-focus'): Promise<string> {
  const id = randomUUID()
  await db.query(
    `insert into public.renders (id, user_id, scene_id, source, kind, quality, duration_seconds, status)
     values ($1, $2, $3, $4, 'video', '720p', 5, 'rendering')`,
    [id, userId, sceneId, sceneId ? 'scene' : 'freeform'],
  )
  return id
}

describe('Gap #3a persistent approval gates & operator review queue', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite
  let executor: SqlExecutor
  let memberId: string
  let operatorId: string

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    for (const file of MIGRATIONS) {
      const sql = readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), 'utf8')
      if (file === '0005_face_consent.sql') {
        await db.exec(buildCatalogSeedSql())
      }
      await db.exec(sql)
    }
    executor = createPgliteExecutor(db)
    activeTestExecutor = executor
    memberId = randomUUID()
    operatorId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
      memberId,
      'member-review@example.test',
      operatorId,
      'operator-review@example.test',
    ])
    await db.query("update public.profiles set role = 'operator' where id = $1", [operatorId])
  }, 60_000)

  afterEach(() => {
    mockGetUser.mockReset()
    mockPresignGet.mockReset()
    mockR2Ready = false
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  afterAll(async () => {
    await db.close()
  })

  it('validates safe render asset keys and media type detection', () => {
    expect(isSafeRenderAssetKey('renders/abc/preview_480.mp4')).toBe(true)
    expect(isSafeRenderAssetKey('renders/abc/still.jpg')).toBe(true)
    expect(isSafeRenderAssetKey('uploads/abc/still.jpg')).toBe(false)
    expect(isSafeRenderAssetKey('renders/abc/../secret.mp4')).toBe(false)
    expect(isSafeRenderAssetKey('renders/abc/video.mp4?token=1')).toBe(false)
    expect(isSafeRenderAssetKey('renders/abc/video.mp4#frag')).toBe(false)
    expect(isSafeRenderAssetKey('r2://renders/abc/video.mp4')).toBe(false)

    expect(detectAssetMediaType('renders/abc/frame.jpg')).toBe('image')
    expect(detectAssetMediaType('renders/abc/frame.WEBP')).toBe('image')
    expect(detectAssetMediaType('renders/abc/clean_1080.mp4')).toBe('video')
    expect(detectAssetMediaType('renders/abc/metadata.json')).toBeNull()
  })

  it('orders pending oldest-first, decided newest-first, computes needsScores, and decides Gate 1/2/3 rows safely', async () => {
    const r1 = await createTestRender(db, memberId, 'soft-focus')
    const r2 = await createTestRender(db, memberId, 'somewhere-together')

    const gate1Id = randomUUID()
    const gate3Id = randomUUID()

    await db.query(
      `insert into public.moderation_reviews (id, render_id, reason, scores, decision, created_at)
       values
         ($1, $2, 'Approve benchmark first frame', ($3::text)::jsonb, 'pending', '2026-08-01T10:00:00.000Z'),
         ($4, $5, 'Hybrid quality review', ($6::text)::jsonb, 'pending', '2026-08-01T10:05:00.000Z')`,
      [
        gate1Id,
        r1,
        JSON.stringify({ assetKey: `renders/${r1}/raw/still.jpg` }),
        gate3Id,
        r2,
        JSON.stringify({ assetKey: `renders/${r2}/clean_1080.mp4`, jobId: 'job-gate3-1' }),
      ],
    )

    const pending = await listReviews(executor, { status: 'pending' })
    const relevant = pending.filter(row => row.id === gate1Id || row.id === gate3Id)
    expect(relevant.map(row => row.id)).toEqual([gate1Id, gate3Id])
    expect(relevant[0]).toMatchObject({
      renderId: r1,
      sceneSlug: 'soft-focus',
      needsScores: false,
    })
    expect(relevant[0].shortId).toBeTruthy()
    expect(relevant[1]).toMatchObject({
      renderId: r2,
      sceneSlug: 'somewhere-together',
      needsScores: true,
    })

    // Missing review -> 404
    await expect(
      decideReview(executor, { reviewId: randomUUID(), decision: 'approved', reviewerId: operatorId }),
    ).rejects.toMatchObject({ status: 404, code: 'REVIEW_NOT_FOUND' })

    // Gate 3 missing axes -> 400 REVIEW_AXES_INVALID
    await expect(
      decideReview(executor, { reviewId: gate3Id, decision: 'approved', character: 90, reviewerId: operatorId }),
    ).rejects.toMatchObject({ status: 400, code: 'REVIEW_AXES_INVALID' })

    // Gate 3 below 85 -> 422 REVIEW_SCORE_BELOW_THRESHOLD
    await expect(
      decideReview(executor, {
        reviewId: gate3Id,
        decision: 'approved',
        character: 80,
        motion: 80,
        temporal: 80,
        scene: 80,
        lighting: 80,
        reviewerId: operatorId,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'REVIEW_SCORE_BELOW_THRESHOLD' })

    // Gate 1 approved without axes
    const t1 = new Date('2026-08-01T10:10:00.000Z')
    const gate1Done = await decideReview(executor, {
      reviewId: gate1Id,
      decision: 'approved',
      notes: 'Clean framing',
      reviewerId: operatorId,
      now: t1,
    })
    expect(gate1Done).toMatchObject({
      id: gate1Id,
      decision: 'approved',
      notes: 'Clean framing',
      reviewerId: operatorId,
      replayed: false,
    })
    expect(gate1Done.scores.assetKey).toBe(`renders/${r1}/raw/still.jpg`)

    // Idempotent repeat same decision
    const gate1Replay = await decideReview(executor, {
      reviewId: gate1Id,
      decision: 'approved',
      notes: 'Different note ignored on replay',
      reviewerId: operatorId,
      now: new Date('2026-08-01T10:20:00.000Z'),
    })
    expect(gate1Replay.replayed).toBe(true)
    expect(gate1Replay.decidedAt).toBe(t1.toISOString())
    expect(gate1Replay.notes).toBe('Clean framing')

    // Conflicting decision -> 409
    await expect(
      decideReview(executor, { reviewId: gate1Id, decision: 'rejected', reviewerId: operatorId }),
    ).rejects.toMatchObject({ status: 409, code: 'REVIEW_ALREADY_DECIDED' })

    // Gate 3 approved with >= 85 preserves assetKey/jobId and merges axes top-level
    const t2 = new Date('2026-08-01T10:15:00.000Z')
    const gate3Done = await decideReview(executor, {
      reviewId: gate3Id,
      decision: 'approved',
      character: 94,
      motion: 90,
      temporal: 92,
      scene: 91,
      lighting: 93,
      notes: 'Natural motion',
      reviewerId: operatorId,
      now: t2,
    })
    expect(gate3Done.replayed).toBe(false)
    expect(gate3Done.weightedScore).toBe(92.05)
    expect(gate3Done.scores).toMatchObject({
      assetKey: `renders/${r2}/clean_1080.mp4`,
      jobId: 'job-gate3-1',
      character: 94,
      motion: 90,
      temporal: 92,
      scene: 91,
      lighting: 93,
    })

    // Decided ordering: newest decided_at first (gate3 t2 before gate1 t1)
    const decided = await listReviews(executor, { status: 'decided' })
    const decidedRelevant = decided.filter(row => row.id === gate1Id || row.id === gate3Id)
    expect(decidedRelevant.map(row => row.id)).toEqual([gate3Id, gate1Id])

    // Filter by renderId
    const byRender = await listReviews(executor, { status: 'all', renderId: r2 })
    expect(byRender.map(row => row.id)).toEqual([gate3Id])
  })

  it('integrates with configuredReview polling when approved via decideReview', async () => {
    const r3 = await createTestRender(db, memberId, 'soft-focus')
    const assetKey = `renders/${r3}/clean_1080.mp4`
    const limitsJson = JSON.stringify({
      similarity: 0.6,
      margin: 0.1,
      flicker: 1,
      jitter: 1,
      seam: 1,
      skinDelta: 1,
      expressionRetention: 0.5,
    })
    const review = configuredReview(executor, r3, limitsJson, 5_000)

    const inspectPromise = review.inspect(
      assetKey,
      ['photo-1'],
      [
        [
          {
            index: 0,
            arcfaceCosine: 0.85,
            runnerUpCosine: 0.2,
            flicker: 0.01,
            jitter: 0.002,
            seam: 0.005,
            skinDelta: 0.01,
            expressionRetention: 0.9,
          },
        ],
      ],
      'job-poll-1',
    )

    // Wait briefly for configuredReview to insert the pending row, then approve it
    let pendingRowId: string | null = null
    for (let i = 0; i < 40 && !pendingRowId; i++) {
      const rows = await listReviews(executor, { status: 'pending', renderId: r3 })
      pendingRowId = rows[0]?.id ?? null
      if (!pendingRowId) await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(pendingRowId).toBeTruthy()

    await decideReview(executor, {
      reviewId: pendingRowId!,
      decision: 'approved',
      character: 95,
      motion: 90,
      temporal: 92,
      scene: 90,
      lighting: 90,
      reviewerId: operatorId,
    })

    const report = (await inspectPromise) as { score: number; slots: unknown[] }
    expect(report.score).toBeCloseTo(91.9)
    expect(report.slots).toHaveLength(1)
  })

  it('enforces staff auth (401/403/200), Cache-Control: no-store, R2 signing guard, and error codes on HTTP routes', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    const r4 = await createTestRender(db, memberId, 'soft-focus')
    const revSafeId = randomUUID()
    const revUnsafeId = randomUUID()
    await db.query(
      `insert into public.moderation_reviews (id, render_id, reason, scores, decision)
       values
         ($1, $2, 'Hybrid quality review', ($3::text)::jsonb, 'pending'),
         ($4, $2, 'Suspicious asset path', ($5::text)::jsonb, 'pending')`,
      [
        revSafeId,
        r4,
        JSON.stringify({ assetKey: `renders/${r4}/clean_1080.mp4`, jobId: 'job-http-1' }),
        revUnsafeId,
        JSON.stringify({ assetKey: `uploads/${memberId}/../escape.jpg` }),
      ],
    )

    // 401 when unauthenticated
    mockGetUser.mockResolvedValueOnce({ data: { user: null } })
    const res401 = await adminReviewsGET(new NextRequest('http://localhost/api/admin/reviews'))
    expect(res401.status).toBe(401)

    // 403 for regular member
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: memberId } } })
    const res403 = await adminReviewsGET(new NextRequest('http://localhost/api/admin/reviews'))
    expect(res403.status).toBe(403)

    // 200 for operator with R2 presign only for safe renders/ key
    mockR2Ready = true
    mockPresignGet.mockResolvedValue({
      url: 'https://r2.signed.example/clean_1080.mp4?sig=123',
      bucket: 'peach-renders-dev',
      key: `renders/${r4}/clean_1080.mp4`,
      expiresIn: 120,
    })
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: operatorId } } })
    const res200 = await adminReviewsGET(
      new NextRequest(`http://localhost/api/admin/reviews?status=pending&renderId=${r4}`),
    )
    expect(res200.status).toBe(200)
    expect(res200.headers.get('cache-control')).toBe('no-store')
    const body = (await res200.json()) as {
      reviews: Array<{ id: string; assetPreviewUrl: string | null; assetMediaType: string | null }>
    }
    const safeRow = body.reviews.find(r => r.id === revSafeId)
    const unsafeRow = body.reviews.find(r => r.id === revUnsafeId)
    expect(safeRow?.assetPreviewUrl).toBe('https://r2.signed.example/clean_1080.mp4?sig=123')
    expect(safeRow?.assetMediaType).toBe('video')
    expect(unsafeRow?.assetPreviewUrl).toBeNull()
    expect(unsafeRow?.assetMediaType).toBeNull()
    expect(mockPresignGet).toHaveBeenCalledTimes(1)
    expect(mockPresignGet).toHaveBeenCalledWith({
      bucket: 'renders',
      key: `renders/${r4}/clean_1080.mp4`,
      expiresIn: 120,
    })

    // POST decision: 403 for non-staff
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: memberId } } })
    const post403 = await adminReviewDecisionPOST(
      new NextRequest(`http://localhost/api/admin/reviews/${revSafeId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ decision: 'rejected', character: 50, motion: 50, temporal: 50, scene: 50, lighting: 50 }),
      }),
      { params: Promise.resolve({ id: revSafeId }) },
    )
    expect(post403.status).toBe(403)

    // POST decision: 422 when weighted < 85
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: operatorId } } })
    const post422 = await adminReviewDecisionPOST(
      new NextRequest(`http://localhost/api/admin/reviews/${revSafeId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ decision: 'approved', character: 70, motion: 70, temporal: 70, scene: 70, lighting: 70 }),
      }),
      { params: Promise.resolve({ id: revSafeId }) },
    )
    expect(post422.status).toBe(422)
    expect(await post422.json()).toMatchObject({ code: 'REVIEW_SCORE_BELOW_THRESHOLD' })

    // POST decision: 200 when valid
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: operatorId } } })
    const post200 = await adminReviewDecisionPOST(
      new NextRequest(`http://localhost/api/admin/reviews/${revSafeId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({
          decision: 'approved',
          character: 90,
          motion: 90,
          temporal: 90,
          scene: 90,
          lighting: 90,
          notes: 'Passed operator UI review',
        }),
      }),
      { params: Promise.resolve({ id: revSafeId }) },
    )
    expect(post200.status).toBe(200)
    expect(post200.headers.get('cache-control')).toBe('no-store')
    const decisionJson = (await post200.json()) as {
      review: { decision: string; reviewerId: string }
      weightedScore: number
      replayed: boolean
    }
    expect(decisionJson.review.decision).toBe('approved')
    expect(decisionJson.review.reviewerId).toBe(operatorId)
    expect(decisionJson.weightedScore).toBe(90)
    expect(decisionJson.replayed).toBe(false)

    // Verify ReviewApiError class exported cleanly
    expect(new ReviewApiError(400, 'TEST', 'msg').code).toBe('TEST')
  })
})
