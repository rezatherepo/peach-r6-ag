import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildCatalogSeedSql } from '@/lib/db/seed'

vi.mock('server-only', () => ({}))

import {
  isSimulatedCheckoutAllowed,
  submitSupabaseFlashClaim,
  SUPABASE_CHECKOUT_DISABLED_MESSAGE,
} from '@/lib/peaches-client'
import { createPgliteExecutor, grantPurchase, type SqlExecutor } from '@/lib/server/ledger'
import { claimFlashBonus, getFlashStatus } from '@/lib/server/peaches-api'
import { createRenderJob } from '@/lib/server/renders/create'
import { configuredReview } from '@/lib/server/renders/quality'
import { computeWeightedReviewScore, submitQualityReview } from '@/lib/server/renders/review'
import {
  loadCatalogMap,
  loadLocalTemplateMetadata,
  resolveTemplateForScene,
  shotRules,
  templateMetadataSchema,
} from '@/lib/server/templates'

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
] as const

describe('Normal live user happy path readiness (templates, Gate 3 review CLI, freeform guard, Peaches claim)', () => {
  const prevMock = process.env.PIPELINE_MOCK
  const prevEp = process.env.RUNPOD_ENDPOINT_ID
  let db: PGlite
  let executor: SqlExecutor
  let userId: string
  let reviewerId: string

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
    userId = randomUUID()
    reviewerId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
      userId,
      'happy-user@example.test',
      reviewerId,
      'reviewer@example.test',
    ])
    await db.query("update public.profiles set role = 'operator' where id = $1", [reviewerId])
  }, 60_000)

  afterEach(() => {
    if (prevMock === undefined) delete process.env.PIPELINE_MOCK
    else process.env.PIPELINE_MOCK = prevMock
    if (prevEp === undefined) delete process.env.RUNPOD_ENDPOINT_ID
    else process.env.RUNPOD_ENDPOINT_ID = prevEp
  })

  afterAll(async () => {
    await db.close()
  })

  it('resolves every catalog_map.json entry with valid shot_rules and passing 5s templateMetadataSchema', async () => {
    const catalogMap = loadCatalogMap()
    const entries = Object.entries(catalogMap.mappings)
    expect(entries.length).toBeGreaterThanOrEqual(3)

    for (const [sceneSlug, entry] of entries) {
      for (const dur of entry.availableDurations) {
        const rawMeta = loadLocalTemplateMetadata(entry.templateSlug, dur)
        expect(templateMetadataSchema.parse(rawMeta).actor_count).toBe(entry.actorCount)

        const resolved = await resolveTemplateForScene({ sceneSlug, durationSeconds: dur })
        expect(resolved.templateSlug).toBe(entry.templateSlug)
        expect(resolved.metadata.shot_rules).toBeDefined()
        const rules = shotRules.parse(resolved.metadata.shot_rules)
        expect(rules.maxYawDegrees).toBeLessThanOrEqual(45)
        expect(rules.slowHeadMotion).toBe(true)
        expect(rules.facesVisible).toBe(true)
        expect(rules.handsClear).toBe(true)
      }
    }
  })

  it('submits Gate 3 review via submitQualityReview, refuses <85 approval, supports rejection, and integrates with configuredReview', async () => {
    const renderId = randomUUID()
    const jobId = `rp-review-${randomUUID()}`
    const assetKey = `renders/${renderId}/clean_1080.mp4`
    await db.query(
      `insert into public.renders (id, user_id, kind, source, scene_id, quality, status)
       values ($1, $2, 'video', 'scene', 'soft-focus', '720p', 'rendering')`,
      [renderId, userId],
    )
    await db.query(
      `insert into public.moderation_reviews (render_id, reason, scores)
       values ($1, 'Hybrid quality review', ($2::text)::jsonb)`,
      [renderId, JSON.stringify({ assetKey, jobId })],
    )

    // Wrong render id errors cleanly
    await expect(
      submitQualityReview(executor, {
        renderId: randomUUID(),
        character: 90,
        motion: 90,
        temporal: 90,
        scene: 90,
        lighting: 90,
        decision: 'approved',
      }),
    ).rejects.toThrow('No pending quality review')

    // Weighted score < 85 cannot be approved
    expect(computeWeightedReviewScore({ character: 80, motion: 85, temporal: 85, scene: 85, lighting: 85 })).toBe(83.5)
    await expect(
      submitQualityReview(executor, {
        renderId,
        character: 80,
        motion: 85,
        temporal: 85,
        scene: 85,
        lighting: 85,
        decision: 'approved',
      }),
    ).rejects.toThrow('Refusing approval')

    // Approve with >= 85 updates the row and configuredReview parses the merged dimensions cleanly
    const approved = await submitQualityReview(executor, {
      renderId,
      character: 92,
      motion: 90,
      temporal: 91,
      scene: 94,
      lighting: 89,
      decision: 'approved',
      reviewerId,
      notes: 'Clean swap and stable lighting',
    })
    expect(approved).toMatchObject({
      renderId,
      assetKey,
      jobId,
      decision: 'approved',
      weightedScore: 91.3,
      reviewerId,
      notes: 'Clean swap and stable lighting',
    })

    const calibration = JSON.stringify({
      similarity: 0.6,
      margin: 0.1,
      flicker: 1,
      jitter: 1,
      seam: 1,
      skinDelta: 1,
      expressionRetention: 0.5,
    })
    const reviewer = configuredReview(executor, renderId, calibration, 0)
    const sampleFrames = [
      Array.from({ length: 121 }, (_, index) => ({
        index,
        arcfaceCosine: 0.85,
        runnerUpCosine: 0.2,
        flicker: 0.01,
        jitter: 0.005,
        seam: 0.01,
        skinDelta: 0.01,
        expressionRetention: 1,
      })),
    ]
    const inspected = (await reviewer.inspect(assetKey, ['photo-1'], sampleFrames, jobId)) as { score: number }
    expect(inspected.score).toBeCloseTo(91.3, 4)

    // Rejected decision works even when weighted < 85
    const rejectRenderId = randomUUID()
    await db.query(
      `insert into public.renders (id, user_id, kind, source, scene_id, quality, status)
       values ($1, $2, 'video', 'scene', 'soft-focus', '720p', 'rendering')`,
      [rejectRenderId, userId],
    )
    await db.query(
      `insert into public.moderation_reviews (render_id, reason, scores)
       values ($1, 'Hybrid quality review', ($2::text)::jsonb)`,
      [rejectRenderId, JSON.stringify({ assetKey: `renders/${rejectRenderId}/clean_1080.mp4`, jobId: 'rp-rej-1' })],
    )
    const rejected = await submitQualityReview(executor, {
      renderId: rejectRenderId,
      character: 60,
      motion: 70,
      temporal: 65,
      scene: 80,
      lighting: 75,
      decision: 'rejected',
      notes: 'Identity drift',
    })
    expect(rejected.decision).toBe('rejected')
    expect(rejected.weightedScore).toBe(68)
  })

  it('rejects live-mode freeform renders with 409 FREEFORM_LIVE_UNAVAILABLE while preserving mock freeform', async () => {
    const freeformUserId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2)', [freeformUserId, 'freeform-guard@example.test'])
    await grantPurchase(executor, { userId: freeformUserId, amount: 500, label: 'Freeform test pack', providerPaymentId: randomUUID() })

    // Live RunPod mode -> 409 FREEFORM_LIVE_UNAVAILABLE
    process.env.PIPELINE_MOCK = 'false'
    process.env.RUNPOD_ENDPOINT_ID = 'ep-live-test'
    await expect(
      createRenderJob({
        executor,
        userId: freeformUserId,
        input: {
          source: 'freeform',
          kind: 'video',
          prompt: 'Soft morning light through curtains',
          durationSeconds: 8,
          quality: '720p',
          photoIds: [],
          emailMeWhenReady: false,
          idempotencyKey: randomUUID(),
        },
      }),
    ).rejects.toMatchObject({ status: 409, code: 'FREEFORM_LIVE_UNAVAILABLE' })

    // Mock mode -> freeform still works
    process.env.PIPELINE_MOCK = 'true'
    const mockRes = await createRenderJob({
      executor,
      userId: freeformUserId,
      input: {
        source: 'freeform',
        kind: 'video',
        prompt: 'Soft morning light through curtains',
        durationSeconds: 8,
        quality: '720p',
        photoIds: [],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    expect(mockRes.status).toBe('queued')
  })

  it('grants +100 Peaches to a fresh 0-Peach user via flash claim and blocks simulated checkout in Supabase mode', async () => {
    const freshUserId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2)', [freshUserId, 'fresh-flash@example.test'])

    const before = await getFlashStatus({ executor, userId: freshUserId })
    expect(before.active).toBe(true)
    expect(before.claimed).toBe(false)
    expect(before.amount).toBe(100)

    const claimed = await claimFlashBonus({ executor, userId: freshUserId })
    expect(claimed.status).toBe(200)
    if (claimed.status === 200) {
      expect(claimed.data.amount).toBe(100)
      expect(claimed.data.balance).toBe(100)
      expect(claimed.data.alreadyClaimed).toBe(false)
    }

    // Client helper checks: Supabase claim wiring (200 / 404 / 429) & no-fake-checkout guard
    expect(isSimulatedCheckoutAllowed('demo')).toBe(true)
    expect(isSimulatedCheckoutAllowed('supabase')).toBe(false)
    expect(SUPABASE_CHECKOUT_DISABLED_MESSAGE).toContain('Checkout coming soon')

    const okFetch = vi.fn(async () =>
      Response.json({ ok: true, claimed: true, alreadyClaimed: false, amount: 100, balance: 100, expiresAt: '2027-01-01T00:00:00Z' }),
    )
    const okOutcome = await submitSupabaseFlashClaim(okFetch as unknown as typeof fetch)
    expect(okOutcome).toEqual({
      ok: true,
      amount: 100,
      balance: 100,
      alreadyClaimed: false,
      expiresAt: '2027-01-01T00:00:00Z',
    })

    const err404 = await submitSupabaseFlashClaim(
      (async () => Response.json({ error: 'No active flash bonus campaign' }, { status: 404 })) as unknown as typeof fetch,
    )
    expect(err404).toMatchObject({ ok: false, status: 404 })

    const err429 = await submitSupabaseFlashClaim(
      (async () => Response.json({}, { status: 429 })) as unknown as typeof fetch,
    )
    expect(err429).toMatchObject({ ok: false, status: 429 })
  })
})
