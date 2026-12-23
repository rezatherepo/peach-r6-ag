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

import { GET as adminConsentListGET, POST as adminConsentCreatePOST } from '@/app/api/admin/consent/route'
import { GET as adminConsentDetailGET, PATCH as adminConsentUpdatePATCH } from '@/app/api/admin/consent/[id]/route'
import { POST as adminConsentRevokePOST } from '@/app/api/admin/consent/[id]/revoke/route'
import { POST as adminConsentPurgePOST } from '@/app/api/admin/consent/purge/route'
import {
  createConsentGrant,
  getConsentGrant,
  getConsentSummaryReport,
  listConsentGrants,
  resolveVaultUploadKey,
  revokeConsentGrant,
  runConsentPurge,
  updateConsentGrant,
  type PurgeR2Storage,
} from '@/lib/server/consent-api'
import { createPgliteExecutor, grantPurchase, type SqlExecutor } from '@/lib/server/ledger'
import { bindFaces, requireFaces } from '@/lib/server/renders/consent'
import { createRenderJob } from '@/lib/server/renders/create'
import { runConsentPurgeCron } from '@/lib/server/renders/crons'
import { getRenderDetail, retryRender, unlockRenderClean } from '@/lib/server/renders/queries'
import { stageBenchmark } from '@/lib/server/renders/stage'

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

const MIGRATION_FILES = [
  '0001_init.sql',
  '0002_phase4_and_trio_inputs.sql',
  '0003_phase7_renders_templates_realtime.sql',
  '0004_provider_calls.sql',
  '0005_face_consent.sql',
  '0006_live_benchmark.sql',
  '0007_consent_lifecycle.sql',
  '0008_benchmark_delivery.sql',
  '0009_consent_lifecycle.sql',
] as const

function makeMockR2(initialObjects: Record<string, number>, uploadsBucket = 'peach-uploads-dev') {
  const objects = new Map<string, number>(Object.entries(initialObjects))
  const deletedCalls: string[] = []
  const r2: PurgeR2Storage = {
    resolveBucket(bucket) {
      return bucket === 'uploads' ? uploadsBucket : String(bucket)
    },
    async head({ key }) {
      const size = objects.get(key)
      return size === undefined ? { exists: false } : { exists: true, contentLength: size }
    },
    async delete({ key }) {
      deletedCalls.push(key)
      objects.delete(key)
    },
  }
  return { r2, objects, deletedCalls }
}

async function makeUser(db: PGlite, role: 'user' | 'operator' | 'admin' = 'user'): Promise<string> {
  const id = randomUUID()
  await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${id}@example.test`])
  await db.query("update public.profiles set role = $2, plan = 'studio' where id = $1", [id, role])
  return id
}

async function makePhoto(
  db: PGlite,
  userId: string,
  overrides: Partial<{
    status: string
    faceCount: number | null
    consentConfirmed: boolean
    deletedAt: string | null
    thumbKey: string | null
  }> = {},
): Promise<{
  id: string
  originalKey: string
  processedKey: string
  thumbKey: string | null
}> {
  const id = randomUUID()
  const originalKey = `uploads/${userId}/${id}/original.jpg`
  const processedKey = `uploads/${userId}/${id}/processed.webp`
  const thumbKey = overrides.thumbKey === undefined ? `uploads/${userId}/${id}/thumb.webp` : overrides.thumbKey
  const status = overrides.status ?? 'ready'
  const faceCount = overrides.faceCount === undefined ? 1 : overrides.faceCount
  const consentConfirmed = overrides.consentConfirmed ?? true
  await db.query(
    `insert into public.photos (
       id, user_id, label, original_key, processed_key, thumb_key, status,
       face_count, quality_score, face_box, consent_confirmed_at, deleted_at
     ) values ($1, $2, 'portrait', $3, $4, $5, $6, $7, 0.92, ($8::text)::jsonb, $9, $10)`,
    [
      id,
      userId,
      originalKey,
      processedKey,
      thumbKey,
      status,
      faceCount,
      JSON.stringify({ x: 80, y: 80, w: 220, h: 260 }),
      consentConfirmed ? '2026-01-01T00:00:00.000Z' : null,
      overrides.deletedAt ?? null,
    ],
  )
  return { id, originalKey, processedKey, thumbKey }
}

describe('Gap #5 consent & legal lifecycle (migration 0009, intake, audit, enforcement, purge)', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite
  let executor: SqlExecutor
  let memberId: string
  let operatorId: string

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    for (const file of MIGRATION_FILES) {
      const sql = readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), 'utf8')
      if (file === '0005_face_consent.sql') {
        await db.exec(buildCatalogSeedSql())
      }
      await db.exec(sql)
    }
    executor = createPgliteExecutor(db)
    activeTestExecutor = executor
    memberId = await makeUser(db, 'user')
    operatorId = await makeUser(db, 'operator')
    await grantPurchase(executor, { userId: memberId, amount: 2000, label: 'Test pack', providerPaymentId: randomUUID() })
  }, 60_000)

  afterEach(() => {
    vi.clearAllMocks()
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

  it('keeps consent, faces and consent_events server-only under RLS and enforces append-only audit rows', async () => {
    const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in ('consent', 'faces', 'consent_events')
       order by c.relname`,
    )
    expect(rls.rows).toEqual([
      { relname: 'consent', relrowsecurity: true },
      { relname: 'consent_events', relrowsecurity: true },
      { relname: 'faces', relrowsecurity: true },
    ])

    for (const role of ['anon', 'authenticated'] as const) {
      await db.exec(`set role ${role}`)
      for (const table of ['consent', 'faces', 'consent_events'] as const) {
        await expect(db.query(`select count(*) from public.${table}`)).rejects.toThrow()
      }
      await db.exec('reset role')
    }

    // Legacy pre-0009 row compatibility (verification_method NULL) + append-only trigger check
    const photo = await makePhoto(db, memberId)
    const legacyId = randomUUID()
    await db.query(
      `insert into public.consent (
         id, photo_id, scene_id, slot, owner_ref, evidence_ref,
         owner_18_verified_at, requester_18_verified_at, likeness_granted_at, expires_at, purge_after
       ) select $1, $2, id, 'reference_1', 'owner-attested:legacy', $3,
                now(), now(), now(), now() + interval '10 days', now() + interval '10 days'
         from public.scenes where slug = 'soft-focus'`,
      [legacyId, photo.id, `r2://peach-uploads-dev/vault/legacy-${legacyId}.json`],
    )

    const fetched = await getConsentGrant({ executor, consentId: legacyId })
    expect(fetched.status).toBe(200)
    if (fetched.status === 200) {
      expect(fetched.data.grant.verificationMethod).toBeNull()
      expect(fetched.data.grant.lifecycleState).toBe('active')
    }

    // Check constraint prevents marking purged_at without purge_evidence
    await expect(
      db.query('update public.consent set purged_at = now() where id = $1', [legacyId]),
    ).rejects.toThrow()

    // Insert an event and confirm UPDATE on consent_events is blocked by trigger
    const evRes = await db.query<{ id: string }>(
      `insert into public.consent_events (consent_id, actor, action, reason)
       values ($1, $2, 'created', 'test') returning id`,
      [legacyId, operatorId],
    )
    await expect(
      db.query("update public.consent_events set reason = 'tampered' where id = $1", [evRes.rows[0].id]),
    ).rejects.toThrow('append-only')
  })

  it('validates intake inputs, enforces conflicts, writes audit events and makes revocation idempotent', async () => {
    const t0 = new Date('2026-06-01T12:00:00.000Z')
    const photo = await makePhoto(db, memberId)
    const notReadyPhoto = await makePhoto(db, memberId, { status: 'processing' })
    const multiFacePhoto = await makePhoto(db, memberId, { faceCount: 2 })
    const noCheckboxPhoto = await makePhoto(db, memberId, { consentConfirmed: false })

    const basePayload = {
      photoId: photo.id,
      sceneId: 'soft-focus',
      slot: 'reference_1' as const,
      requesterUserId: memberId,
      ownerRef: 'kyc:owner-101',
      evidenceRef: `r2://peach-uploads-dev/vault/kyc-${randomUUID()}.json`,
      verificationMethod: 'verified_identity' as const,
      owner18VerifiedAt: '2026-06-01T11:00:00.000Z',
      requester18VerifiedAt: '2026-06-01T11:05:00.000Z',
      likenessGrantedAt: '2026-06-01T11:10:00.000Z',
      explicitGrantedAt: '2026-06-01T11:15:00.000Z',
      expiresAt: '2026-07-01T12:00:00.000Z',
      purgeAfter: '2026-07-08T12:00:00.000Z',
    }

    // Invalid retention window (purgeAfter < expiresAt)
    const badWindow = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: { ...basePayload, purgeAfter: '2026-06-15T12:00:00.000Z' },
    })
    expect(badWindow).toMatchObject({ status: 400, code: 'INVALID_RETENTION_WINDOW' })

    // Future verification timestamp
    const futureTs = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: { ...basePayload, owner18VerifiedAt: '2026-06-01T13:00:00.000Z' },
    })
    expect(futureTs).toMatchObject({ status: 400, code: 'FUTURE_VERIFICATION_TIMESTAMP' })

    // Photo state checks
    expect(
      await createConsentGrant({ executor, actor: operatorId, now: t0, body: { ...basePayload, photoId: notReadyPhoto.id } }),
    ).toMatchObject({ status: 422, code: 'PHOTO_NOT_READY' })
    expect(
      await createConsentGrant({ executor, actor: operatorId, now: t0, body: { ...basePayload, photoId: multiFacePhoto.id } }),
    ).toMatchObject({ status: 422, code: 'PHOTO_FACE_COUNT_INVALID' })
    expect(
      await createConsentGrant({ executor, actor: operatorId, now: t0, body: { ...basePayload, photoId: noCheckboxPhoto.id } }),
    ).toMatchObject({ status: 422, code: 'PHOTO_UPLOAD_CONSENT_MISSING' })
    expect(
      await createConsentGrant({ executor, actor: operatorId, now: t0, body: { ...basePayload, requesterUserId: operatorId } }),
    ).toMatchObject({ status: 422, code: 'PHOTO_REQUESTER_MISMATCH' })

    // Slot exceeding solo scene reference_count
    expect(
      await createConsentGrant({ executor, actor: operatorId, now: t0, body: { ...basePayload, slot: 'reference_2' } }),
    ).toMatchObject({ status: 422, code: 'SLOT_OUT_OF_RANGE' })

    // Successful create
    const created = await createConsentGrant({
      executor,
      actor: operatorId,
      route: 'POST /api/admin/consent',
      now: t0,
      body: basePayload,
    })
    expect(created.status).toBe(201)
    if (created.status !== 201) throw new Error('expected created')
    const grantId = created.data.grant.id
    expect(created.data.grant.verificationMethod).toBe('verified_identity')
    expect(created.data.grant.lifecycleState).toBe('active')

    // Active slot conflict -> 409
    const dupSlot = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: { ...basePayload, evidenceRef: `r2://peach-uploads-dev/vault/other-${randomUUID()}.json` },
    })
    expect(dupSlot).toMatchObject({ status: 409, code: 'ACTIVE_CONSENT_EXISTS' })

    // Duplicate evidence_ref on another scene -> 409
    const dupEvidence = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: { ...basePayload, sceneId: 'somewhere-together' },
    })
    expect(dupEvidence).toMatchObject({ status: 409, code: 'EVIDENCE_REF_CONFLICT' })

    // Update mutable fields + audit
    const updated = await updateConsentGrant({
      executor,
      actor: operatorId,
      route: 'PATCH /api/admin/consent/[id]',
      consentId: grantId,
      now: t0,
      body: {
        verificationMethod: 'owner_attested_synthetic',
        purgeAfter: '2026-07-10T12:00:00.000Z',
        reason: 'Reclassified synthetic evidence and extended purge grace window',
      },
    })
    expect(updated.status).toBe(200)
    if (updated.status === 200) {
      expect(updated.data.grant.verificationMethod).toBe('owner_attested_synthetic')
      expect(updated.data.grant.purgeAfter).toBe('2026-07-10T12:00:00.000Z')
    }

    // Revoke (first time)
    const tRevoke1 = new Date('2026-06-02T10:00:00.000Z')
    const rev1 = await revokeConsentGrant({
      executor,
      actor: operatorId,
      route: 'POST /api/admin/consent/[id]/revoke',
      consentId: grantId,
      now: tRevoke1,
      body: { reason: 'Owner requested immediate withdrawal' },
    })
    expect(rev1.status).toBe(200)
    if (rev1.status !== 200) throw new Error('expected revoke')
    expect(rev1.data.replayed).toBe(false)
    expect(rev1.data.grant.revokedAt).toBe(tRevoke1.toISOString())
    expect(rev1.data.grant.revokedReason).toBe('Owner requested immediate withdrawal')

    // Second revoke is idempotent and does NOT invent a new revoked_at
    const tRevoke2 = new Date('2026-06-02T15:00:00.000Z')
    const rev2 = await revokeConsentGrant({
      executor,
      actor: operatorId,
      consentId: grantId,
      now: tRevoke2,
      body: { reason: 'Duplicate click' },
    })
    expect(rev2.status).toBe(200)
    if (rev2.status === 200) {
      expect(rev2.data.replayed).toBe(true)
      expect(rev2.data.grant.revokedAt).toBe(tRevoke1.toISOString())
    }

    // Revoked grant cannot be updated or reactivated
    const patchRevoked = await updateConsentGrant({
      executor,
      actor: operatorId,
      consentId: grantId,
      now: tRevoke2,
      body: { expiresAt: '2026-08-01T12:00:00.000Z' },
    })
    expect(patchRevoked).toMatchObject({ status: 409, code: 'CONSENT_REVOKED' })
    await expect(db.query('update public.consent set revoked_at = null where id = $1', [grantId])).rejects.toThrow(
      'reactivated',
    )

    // Verify full audit event trail (created, updated, revoked — no duplicate revoked row)
    const detail = await getConsentGrant({ executor, consentId: grantId, now: tRevoke2 })
    expect(detail.status).toBe(200)
    if (detail.status === 200) {
      expect(detail.data.events.map(e => e.action).reverse()).toEqual(['created', 'updated', 'revoked'])
      expect(detail.data.events[0].beforeState?.revokedAt).toBeNull()
      expect(detail.data.events[0].afterState?.revokedAt).toBe(tRevoke1.toISOString())
    }
  })

  it('enforces exact expiry boundary (expires_at <= now), revocation and purge across render creation, staging, retry and delivery', async () => {
    const tCreate = new Date('2026-07-01T10:00:00.000Z')
    const tExpires = new Date('2026-07-01T12:00:00.000Z')
    const tBeforeExpiry = new Date('2026-07-01T11:59:59.000Z')
    const tPurgeAfter = new Date('2026-07-02T12:00:00.000Z')

    const photo = await makePhoto(db, memberId)
    const created = await createConsentGrant({
      executor,
      actor: operatorId,
      now: tCreate,
      body: {
        photoId: photo.id,
        sceneId: 'soft-focus',
        slot: 'reference_1',
        ownerRef: 'kyc:expiry-owner',
        evidenceRef: `r2://peach-uploads-dev/vault/expiry-${randomUUID()}.json`,
        verificationMethod: 'verified_identity',
        owner18VerifiedAt: '2026-07-01T09:00:00.000Z',
        requester18VerifiedAt: '2026-07-01T09:00:00.000Z',
        likenessGrantedAt: '2026-07-01T09:00:00.000Z',
        explicitGrantedAt: '2026-07-01T09:00:00.000Z',
        benchmarkGrantedAt: '2026-07-01T09:00:00.000Z',
        expiresAt: tExpires.toISOString(),
        purgeAfter: tPurgeAfter.toISOString(),
      },
    })
    expect(created.status).toBe(201)
    if (created.status !== 201) throw new Error('expected grant')
    const grantId = created.data.grant.id

    // Create a ready render bound to this consent
    const { renderId } = await createRenderJob({
      executor,
      userId: memberId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photo.id],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await executor.transaction(tx => bindFaces(tx, renderId, tBeforeExpiry))
    await db.query("update public.renders set status = 'ready', provider = 'runpod' where id = $1", [renderId])
    await db.query(
      `insert into public.render_outputs (render_id, kind, r2_key, width, height, bytes, watermarked, codec)
       values ($1, 'preview_720', $2, 720, 1280, 1000, true, 'h264'),
              ($1, 'clean_1080', $3, 1080, 1920, 2000, false, 'h264')`,
      [renderId, `renders/${renderId}/preview_720.mp4`, `renders/${renderId}/clean_1080.mp4`],
    )

    const signSpy = vi.fn().mockResolvedValue({ url: 'https://signed.example/asset' })

    // 1 second before expiry -> delivery succeeds
    const detailOk = await getRenderDetail({
      executor,
      userId: memberId,
      renderId,
      r2: { createPresignedGetUrl: signSpy },
      now: tBeforeExpiry,
    })
    expect(detailOk.outputs.find(o => o.kind === 'preview_720')?.url).toBe('https://signed.example/asset')
    expect(signSpy).toHaveBeenCalledTimes(1)

    // At exact expiry boundary (expires_at === now -> expires_at <= now MUST fail!)
    signSpy.mockClear()
    await expect(
      getRenderDetail({
        executor,
        userId: memberId,
        renderId,
        r2: { createPresignedGetUrl: signSpy },
        now: tExpires,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'CONSENT_REQUIRED' })
    expect(signSpy).not.toHaveBeenCalled()

    // Unlock clean is also blocked at exact expiry boundary (before spending Peaches)
    await expect(
      unlockRenderClean({
        executor,
        userId: memberId,
        renderId,
        r2: { createPresignedGetUrl: signSpy },
        now: tExpires,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'CONSENT_REQUIRED' })
    expect(signSpy).not.toHaveBeenCalled()

    // Benchmark staging is blocked at exact expiry boundary
    await expect(stageBenchmark(executor, randomUUID(), grantId, tExpires)).rejects.toThrow('grant')

    // Retry of a non-refunded failed non-mock render is blocked when consent is expired
    await db.query("update public.renders set status = 'failed', peaches_refunded = false where id = $1", [renderId])
    await expect(retryRender({ executor, userId: memberId, renderId, now: tExpires })).rejects.toMatchObject({
      status: 403,
      code: 'CONSENT_REQUIRED',
    })

    // Retry succeeds 1 second before expiry
    const retried = await retryRender({ executor, userId: memberId, renderId, now: tBeforeExpiry })
    expect(retried.status).toBe('queued')

    // Live createRenderJob fails closed with 403 CONSENT_REQUIRED when grant is revoked
    await revokeConsentGrant({
      executor,
      actor: operatorId,
      consentId: grantId,
      now: tBeforeExpiry,
      body: { reason: 'Test live create block' },
    })
    const prevMock = process.env.PIPELINE_MOCK
    const prevEp = process.env.RUNPOD_ENDPOINT_ID
    process.env.PIPELINE_MOCK = 'false'
    process.env.RUNPOD_ENDPOINT_ID = 'test-endpoint'
    try {
      await expect(
        createRenderJob({
          executor,
          userId: memberId,
          input: {
            source: 'scene',
            sceneSlug: 'soft-focus',
            durationSeconds: 5,
            quality: '720p',
            photoIds: [photo.id],
            emailMeWhenReady: false,
            idempotencyKey: randomUUID(),
          },
        }),
      ).rejects.toMatchObject({ status: 403, code: 'CONSENT_REQUIRED' })
    } finally {
      if (prevMock === undefined) delete process.env.PIPELINE_MOCK
      else process.env.PIPELINE_MOCK = prevMock
      if (prevEp === undefined) delete process.env.RUNPOD_ENDPOINT_ID
      else process.env.RUNPOD_ENDPOINT_ID = prevEp
    }

    // Purged grant fails requireFaces even if timestamps were valid
    await expect(requireFaces(executor, renderId, [photo.id], tBeforeExpiry)).rejects.toThrow('Verified adult')
  })

  it('purges expired R2 photo + vault keys with deletion evidence, is idempotent, and protects shared photos & active renders', async () => {
    // Use a date window earlier than the June/July/Dec grants created by earlier tests so purge scans only this test's grants.
    const t0 = new Date('2026-02-01T00:00:00.000Z')
    const day = (n: number) => new Date(t0.getTime() + n * 86_400_000)

    // 1. Standalone photo + R2 vault object + unrelated object that must never be deleted
    const soloPhoto = await makePhoto(db, memberId)
    const soloVaultKey = `vault/solo-${randomUUID()}.json`
    const unrelatedKey = `uploads/${memberId}/keep-me/original.jpg`

    // 2. Shared photo with two grants: G1 expires Day 10 / purge Day 15; G2 expires Day 30 / purge Day 35
    const sharedPhoto = await makePhoto(db, memberId)
    const g1VaultKey = `vault/shared-g1-${randomUUID()}.json`
    const g2VaultKey = `vault/shared-g2-${randomUUID()}.json`

    // 3. External vault ref photo (non-R2 ref)
    const extPhoto = await makePhoto(db, memberId)

    const mockStorage = makeMockR2({
      [soloPhoto.originalKey]: 1000,
      [soloPhoto.processedKey]: 500,
      [soloPhoto.thumbKey!]: 200,
      [soloVaultKey]: 300,
      [unrelatedKey]: 9999,
      [sharedPhoto.originalKey]: 2000,
      [sharedPhoto.processedKey]: 800,
      [sharedPhoto.thumbKey!]: 400,
      [g1VaultKey]: 150,
      [g2VaultKey]: 250,
      [extPhoto.originalKey]: 700,
      [extPhoto.processedKey]: 300,
      [extPhoto.thumbKey!]: 100,
    })

    const soloGrant = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: {
        photoId: soloPhoto.id,
        sceneId: 'soft-focus',
        slot: 'reference_1',
        ownerRef: 'kyc:solo',
        evidenceRef: `r2://peach-uploads-dev/${soloVaultKey}`,
        verificationMethod: 'verified_identity',
        owner18VerifiedAt: t0.toISOString(),
        requester18VerifiedAt: t0.toISOString(),
        likenessGrantedAt: t0.toISOString(),
        expiresAt: day(5).toISOString(),
        purgeAfter: day(10).toISOString(),
      },
    })
    const extGrant = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: {
        photoId: extPhoto.id,
        sceneId: 'soft-focus',
        slot: 'reference_1',
        ownerRef: 'kyc:ext',
        evidenceRef: `external-vault:kyc-${randomUUID()}`,
        verificationMethod: 'verified_identity',
        owner18VerifiedAt: t0.toISOString(),
        requester18VerifiedAt: t0.toISOString(),
        likenessGrantedAt: t0.toISOString(),
        expiresAt: day(5).toISOString(),
        purgeAfter: day(10).toISOString(),
      },
    })
    const g1 = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: {
        photoId: sharedPhoto.id,
        sceneId: 'soft-focus',
        slot: 'reference_1',
        ownerRef: 'kyc:shared',
        evidenceRef: `r2://peach-uploads-dev/${g1VaultKey}`,
        verificationMethod: 'verified_identity',
        owner18VerifiedAt: t0.toISOString(),
        requester18VerifiedAt: t0.toISOString(),
        likenessGrantedAt: t0.toISOString(),
        expiresAt: day(10).toISOString(),
        purgeAfter: day(15).toISOString(),
      },
    })
    const g2 = await createConsentGrant({
      executor,
      actor: operatorId,
      now: t0,
      body: {
        photoId: sharedPhoto.id,
        sceneId: 'somewhere-together',
        slot: 'reference_1',
        ownerRef: 'kyc:shared',
        evidenceRef: `r2://peach-uploads-dev/${g2VaultKey}`,
        verificationMethod: 'verified_identity',
        owner18VerifiedAt: t0.toISOString(),
        requester18VerifiedAt: t0.toISOString(),
        likenessGrantedAt: t0.toISOString(),
        expiresAt: day(30).toISOString(),
        purgeAfter: day(35).toISOString(),
      },
    })
    if (soloGrant.status !== 201 || extGrant.status !== 201 || g1.status !== 201 || g2.status !== 201) {
      throw new Error('Failed to seed purge grants')
    }

    // Dry-run on Day 11 previews solo + ext without modifying R2 or DB
    const dry = await runConsentPurge(executor, { r2: mockStorage.r2, now: day(11), dryRun: true })
    expect(dry.dryRun).toBe(true)
    expect(dry.purged).toBe(2)
    expect(mockStorage.deletedCalls).toHaveLength(0)

    // Execute purge on Day 11 via cron wrapper -> purges soloPhoto + soloVaultKey + extPhoto (keeps unrelated & shared)
    const run1 = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(11) })
    expect(run1.purged).toBe(2)
    expect(run1.deferred).toBe(0)
    expect(run1.bytesRemoved).toBe(2000 + 1100) // solo 1000+500+200+300 + ext 700+300+100
    expect(mockStorage.objects.has(soloPhoto.originalKey)).toBe(false)
    expect(mockStorage.objects.has(soloPhoto.processedKey)).toBe(false)
    expect(mockStorage.objects.has(soloPhoto.thumbKey!)).toBe(false)
    expect(mockStorage.objects.has(soloVaultKey)).toBe(false)
    expect(mockStorage.objects.has(extPhoto.originalKey)).toBe(false)
    expect(mockStorage.objects.has(unrelatedKey)).toBe(true)
    expect(mockStorage.objects.has(sharedPhoto.originalKey)).toBe(true)

    // Verify deletion evidence & photo status & audit event
    const soloDetail = await getConsentGrant({ executor, consentId: soloGrant.data.grant.id, now: day(11) })
    expect(soloDetail.status).toBe(200)
    if (soloDetail.status === 200) {
      expect(soloDetail.data.grant.purgedAt).toBe(day(11).toISOString())
      expect(soloDetail.data.grant.photoStatus).toBe('deleted')
      expect(soloDetail.data.grant.purgeEvidence).toMatchObject({
        status: 'purged',
        photoDeleted: true,
        vaultDeleted: true,
        vaultDisposition: 'deleted',
        bytesRemoved: 2000,
      })
      expect(soloDetail.data.events.some(e => e.action === 'purged')).toBe(true)
    }

    const extDetail = await getConsentGrant({ executor, consentId: extGrant.data.grant.id, now: day(11) })
    if (extDetail.status === 200) {
      expect(extDetail.data.grant.purgeEvidence).toMatchObject({
        status: 'purged',
        photoDeleted: true,
        vaultDeleted: false,
        vaultDisposition: 'external_ref_not_in_r2',
        bytesRemoved: 1100,
      })
    }

    // Re-running on Day 11 is completely idempotent (0 scanned, 0 deleted)
    const rerun1 = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(11) })
    expect(rerun1.scanned).toBe(0)
    expect(rerun1.purged).toBe(0)

    // Day 16: G1 is past purge_after (Day 15), but G2 is still active until Day 30!
    // G1's own vault key is purged, but sharedPhoto MUST remain intact & ready.
    const runDay16 = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(16) })
    expect(runDay16.deferred).toBe(1)
    expect(runDay16.purged).toBe(0)
    expect(mockStorage.objects.has(g1VaultKey)).toBe(false)
    expect(mockStorage.objects.has(sharedPhoto.originalKey)).toBe(true)
    expect(mockStorage.objects.has(sharedPhoto.processedKey)).toBe(true)
    expect(mockStorage.objects.has(g2VaultKey)).toBe(true)

    const g1After16 = await getConsentGrant({ executor, consentId: g1.data.grant.id, now: day(16) })
    if (g1After16.status === 200) {
      expect(g1After16.data.grant.purgedAt).toBeNull()
      expect(g1After16.data.grant.photoStatus).toBe('ready')
      expect(g1After16.data.grant.purgeEvidence).toMatchObject({
        status: 'deferred',
        reason: 'shared_active_grant',
        blockingGrantIds: [g2.data.grant.id],
        photoDeleted: false,
        vaultDeleted: true,
      })
      expect(g1After16.data.events.filter(e => e.action === 'purge_deferred')).toHaveLength(1)
    }

    // Day 17: still deferred -> does NOT spam duplicate purge_deferred events
    const runDay17 = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(17) })
    expect(runDay17.deferred).toBe(1)
    const g1After17 = await getConsentGrant({ executor, consentId: g1.data.grant.id, now: day(17) })
    if (g1After17.status === 200) {
      expect(g1After17.data.events.filter(e => e.action === 'purge_deferred')).toHaveLength(1)
    }

    // Add an active render referencing sharedPhoto and verify Day 31 defers for active_render!
    const activeRenderId = randomUUID()
    await db.query(
      `insert into public.renders (id, user_id, kind, source, scene_id, quality, status)
       values ($1, $2, 'video', 'scene', 'somewhere-together', '720p', 'rendering')`,
      [activeRenderId, memberId],
    )
    await db.query(
      `insert into public.render_inputs (render_id, role, photo_id) values ($1, 'reference_1', $2)`,
      [activeRenderId, sharedPhoto.id],
    )

    const runDay31Blocked = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(31) })
    expect(runDay31Blocked.deferred).toBe(1)
    expect(runDay31Blocked.results[0]).toMatchObject({ reason: 'active_render', blockingRenderIds: [activeRenderId] })
    expect(mockStorage.objects.has(sharedPhoto.originalKey)).toBe(true)

    // Complete the render -> now on Day 31 NO active grant and NO active render remain, and earliest purge_after (Day 15) passed!
    await db.query("update public.renders set status = 'ready' where id = $1", [activeRenderId])

    // Concurrent purge calls serialize cleanly via advisory lock + skip locked
    const [c1, c2] = await Promise.all([
      runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(31) }),
      runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(31) }),
    ])
    expect(c1.purged + c2.purged).toBe(1)
    expect(mockStorage.objects.has(sharedPhoto.originalKey)).toBe(false)
    expect(mockStorage.objects.has(sharedPhoto.processedKey)).toBe(false)
    expect(mockStorage.objects.has(sharedPhoto.thumbKey!)).toBe(false)
    // G2's vault key is NOT due until Day 35
    expect(mockStorage.objects.has(g2VaultKey)).toBe(true)

    // Day 36: G2 reaches its purge_after -> deletes G2's vault key, sees photo already deleted, stamps G2 purged
    const runDay36 = await runConsentPurgeCron(executor, { r2: mockStorage.r2, now: day(36) })
    expect(runDay36.purged).toBe(1)
    expect(mockStorage.objects.has(g2VaultKey)).toBe(false)
    const g2After36 = await getConsentGrant({ executor, consentId: g2.data.grant.id, now: day(36) })
    if (g2After36.status === 200) {
      expect(g2After36.data.grant.purgedAt).toBe(day(36).toISOString())
      expect(g2After36.data.grant.purgeEvidence).toMatchObject({
        status: 'purged',
        photoDeleted: true,
        photoAlreadyDeleted: true,
        vaultDeleted: true,
      })
    }

    // Unrelated object was NEVER touched
    expect(mockStorage.objects.has(unrelatedKey)).toBe(true)

    // Summary report reflects purged counts
    const summary = await getConsentSummaryReport({ executor, now: day(36) })
    expect(summary.counts.purged).toBeGreaterThanOrEqual(4)
  })

  it('enforces staff auth (503 demo, 401 anon, 403 member, 200/201 operator) on all /api/admin/consent routes', async () => {
    // 1. Demo mode -> 503
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    for (const res of [
      await adminConsentListGET(new NextRequest('http://localhost:3110/api/admin/consent')),
      await adminConsentCreatePOST(new NextRequest('http://localhost:3110/api/admin/consent', { method: 'POST', body: '{}' })),
      await adminConsentDetailGET(new NextRequest('http://localhost:3110/api/admin/consent/x'), { params: Promise.resolve({ id: 'x' }) }),
      await adminConsentUpdatePATCH(
        new NextRequest('http://localhost:3110/api/admin/consent/x', { method: 'PATCH', body: '{}' }),
        { params: Promise.resolve({ id: 'x' }) },
      ),
      await adminConsentRevokePOST(
        new NextRequest('http://localhost:3110/api/admin/consent/x/revoke', { method: 'POST', body: '{}' }),
        { params: Promise.resolve({ id: 'x' }) },
      ),
      await adminConsentPurgePOST(new NextRequest('http://localhost:3110/api/admin/consent/purge', { method: 'POST', body: '{}' })),
    ]) {
      expect(res.status).toBe(503)
    }

    enableSupabaseEnv()

    // 2. Unauthenticated -> 401
    mockGetUser.mockResolvedValue({ data: { user: null } })
    expect((await adminConsentListGET(new NextRequest('http://localhost:3110/api/admin/consent'))).status).toBe(401)
    expect(
      (await adminConsentPurgePOST(new NextRequest('http://localhost:3110/api/admin/consent/purge', { method: 'POST', body: '{}' })))
        .status,
    ).toBe(401)

    // 3. Regular user -> 403
    mockGetUser.mockResolvedValue({ data: { user: { id: memberId } } })
    expect((await adminConsentListGET(new NextRequest('http://localhost:3110/api/admin/consent'))).status).toBe(403)
    expect(
      (await adminConsentCreatePOST(new NextRequest('http://localhost:3110/api/admin/consent', { method: 'POST', body: '{}' }))).status,
    ).toBe(403)

    // 4. Staff operator -> full CRUD + revoke + dry-run purge
    mockGetUser.mockResolvedValue({ data: { user: { id: operatorId } } })
    const photo = await makePhoto(db, memberId)
    const pastIso = new Date(Date.now() - 60_000).toISOString()
    const expiresIso = new Date(Date.now() + 86_400_000).toISOString()
    const purgeIso = new Date(Date.now() + 2 * 86_400_000).toISOString()

    const createRes = await adminConsentCreatePOST(
      new NextRequest('http://localhost:3110/api/admin/consent', {
        method: 'POST',
        body: JSON.stringify({
          photoId: photo.id,
          sceneId: 'soft-focus',
          slot: 'reference_1',
          ownerRef: 'kyc:route-test',
          evidenceRef: `r2://peach-uploads-dev/vault/route-${randomUUID()}.json`,
          verificationMethod: 'owner_attested_synthetic',
          owner18VerifiedAt: pastIso,
          requester18VerifiedAt: pastIso,
          likenessGrantedAt: pastIso,
          expiresAt: expiresIso,
          purgeAfter: purgeIso,
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    expect(createRes.headers.get('cache-control')).toBe('no-store')
    const createdBody = (await createRes.json()) as { grant: { id: string } }
    const id = createdBody.grant.id

    const listRes = await adminConsentListGET(
      new NextRequest(`http://localhost:3110/api/admin/consent?photoId=${photo.id}&status=active`),
    )
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { items: Array<{ id: string }>; total: number }
    expect(listBody.total).toBe(1)
    expect(listBody.items[0].id).toBe(id)

    const patchRes = await adminConsentUpdatePATCH(
      new NextRequest(`http://localhost:3110/api/admin/consent/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ explicitGrantedAt: pastIso, reason: 'Added explicit scope' }),
      }),
      { params: Promise.resolve({ id }) },
    )
    expect(patchRes.status).toBe(200)

    const revokeRes = await adminConsentRevokePOST(
      new NextRequest(`http://localhost:3110/api/admin/consent/${id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Route revoke test' }),
      }),
      { params: Promise.resolve({ id }) },
    )
    expect(revokeRes.status).toBe(200)
    expect(await revokeRes.json()).toMatchObject({ replayed: false, grant: { id, revokedReason: 'Route revoke test' } })

    const detailRes = await adminConsentDetailGET(new NextRequest(`http://localhost:3110/api/admin/consent/${id}`), {
      params: Promise.resolve({ id }),
    })
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as { events: Array<{ action: string }> }
    expect(detailBody.events.map(e => e.action).reverse()).toEqual(['created', 'updated', 'revoked'])

    const dryPurgeRes = await adminConsentPurgePOST(
      new NextRequest('http://localhost:3110/api/admin/consent/purge', {
        method: 'POST',
        body: JSON.stringify({ dryRun: true, limit: 10 }),
      }),
    )
    expect(dryPurgeRes.status).toBe(200)
    expect(await dryPurgeRes.json()).toMatchObject({ dryRun: true })
  })

  it('resolves only safe private R2 vault/uploads keys from evidence_ref', () => {
    expect(resolveVaultUploadKey('r2://peach-uploads-dev/vault/benchmark/a.json', 'peach-uploads-dev')).toBe(
      'vault/benchmark/a.json',
    )
    expect(resolveVaultUploadKey('vault/consent/123.json', 'peach-uploads-dev')).toBe('vault/consent/123.json')
    expect(resolveVaultUploadKey('r2://other-bucket/vault/a.json', 'peach-uploads-dev')).toBeNull()
    expect(resolveVaultUploadKey('r2://peach-uploads-dev/vault/../secret.json', 'peach-uploads-dev')).toBeNull()
    expect(resolveVaultUploadKey('external-kyc:id-42', 'peach-uploads-dev')).toBeNull()
  })

  it('filters listConsentGrants by status and verificationMethod accurately', async () => {
    const res = await listConsentGrants({ executor, query: { verificationMethod: 'legacy', limit: 20 } })
    expect(res.status).toBe(200)
    if (res.status === 200) {
      expect(res.data.items.every(item => item.verificationMethod === null)).toBe(true)
    }
  })
})
