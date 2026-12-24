import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildCatalogSeedSql } from '@/lib/db/seed'

vi.mock('server-only', () => ({}))

import { candidates } from '@/lib/providers/hybrid'
import { createPgliteExecutor, grantPurchase, reconcile, type SqlExecutor } from '@/lib/server/ledger'
import { MockSwapProvider, type SwapJobInput, type SwapProvider } from '@/lib/server/providers/swap'
import { bindFaces } from '@/lib/server/renders/consent'
import { createRenderJob } from '@/lib/server/renders/create'
import { finalizeRenderFailure, orchestrateRender } from '@/lib/server/renders/orchestrator'
import { deleteOrCancelRender, getRenderDetail, retryRender } from '@/lib/server/renders/queries'
import { resolveTemplateForScene } from '@/lib/server/templates'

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

const PASSING_LIMITS = {
  similarity: 0.6,
  margin: 0.1,
  flicker: 1,
  jitter: 1,
  seam: 1,
  skinDelta: 1,
  expressionRetention: 0.5,
}

function makeShotMetadata(frameCount: number) {
  return {
    width: 720,
    height: 1280,
    actor_count: 1 as const,
    fps: 24,
    frame_count: frameCount,
    duration_seconds: Number((frameCount / 24).toFixed(3)),
    authoring_warnings: [],
    acceptance: { status: 'pass' },
    shot_rules: { maxYawDegrees: 25, slowHeadMotion: true, facesVisible: true, handsClear: true },
    actors: [
      {
        actor_id: 'actor_1',
        ref_frame: 0,
        ref_pos: 0,
        bbox: [180, 120, 360, 420] as [number, number, number, number],
        face_size_px: 260,
        mask_video_path: 'masks/actor_1.mp4',
      },
    ],
  }
}

function makeFrames(count: number, referenceId: string, cosine = 0.9, flicker = 0.01) {
  return [
    Array.from({ length: count }, (_, index) => ({
      index,
      referenceId,
      arcfaceCosine: cosine,
      runnerUpCosine: 0.2,
      flicker,
      jitter: 0.002,
      seam: 0.005,
      skinDelta: 0.01,
      expressionRetention: 0.92,
    })),
  ]
}

async function makeUser(db: PGlite, plan: 'free' | 'studio' = 'free'): Promise<string> {
  const id = randomUUID()
  await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${id}@example.test`])
  await db.query('update public.profiles set plan = $2 where id = $1', [id, plan])
  return id
}

async function makeReadyPhoto(db: PGlite, userId: string): Promise<string> {
  const id = randomUUID()
  await db.query(
    `insert into public.photos (id, user_id, label, original_key, processed_key, status, face_count, quality_score, consent_confirmed_at)
     values ($1, $2, 'portrait', $3, $4, 'ready', 1, 0.95, now())`,
    [id, userId, `uploads/${userId}/${id}/original.jpg`, `uploads/${userId}/${id}/processed.webp`],
  )
  return id
}

async function grantExplicitConsent(db: PGlite, photoId: string, renderId: string): Promise<void> {
  await db.query(
    `insert into public.consent (
       photo_id, scene_id, slot, owner_ref, evidence_ref,
       owner_18_verified_at, requester_18_verified_at, likeness_granted_at, explicit_granted_at
     )
     select $1, r.scene_id, 'reference_1', 'owner-shot-test', $3, now(), now(), now(), now()
     from public.renders r where r.id = $2`,
    [photoId, renderId, `vault://shot-test/${randomUUID()}`],
  )
}

describe('Gap #3b independent shot retakes, 8s multi-shot assembly, fail_haze gating, and free-trial restore', () => {
  let db: PGlite
  let executor: SqlExecutor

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
  }, 60_000)

  afterAll(async () => {
    await db.close()
  })

  it('keeps curated 8s fail_haze templates strictly gated while allowing hosted 8s multi-shot selective retakes and assembly', async () => {
    // 1. Approved 8s solo + trio resolve cleanly while gated unapproved scene stays blocked
    const solo8 = await resolveTemplateForScene({ sceneSlug: 'soft-focus', durationSeconds: 8 })
    expect(solo8.metadata.frame_count).toBe(193)
    const trio8 = await resolveTemplateForScene({ sceneSlug: 'holiday-at-home', durationSeconds: 8 })
    expect(trio8.metadata.frame_count).toBe(193)
    await expect(
      resolveTemplateForScene({ sceneSlug: 'coffee-for-two', durationSeconds: 5 }),
    ).rejects.toMatchObject({ status: 409, code: 'TEMPLATE_UNAVAILABLE' })

    // 2. Hosted 8s multi-shot render (2 x 4s shots = 97 frames each)
    const userId = await makeUser(db, 'studio')
    await db.query('update public.profiles set free_trial_used = true where id = $1', [userId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'pack', providerPaymentId: randomUUID() })
    const photoId = await makeReadyPhoto(db, userId)

    // Create a scene render and switch its duration to 8s (hosted 8s multi-shot pipeline)
    const { renderId } = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await db.query('update public.renders set duration_seconds = 8 where id = $1', [renderId])
    await grantExplicitConsent(db, photoId, renderId)
    await executor.transaction(tx => bindFaces(tx, renderId))

    const root = `renders/${renderId}/`
    const videoCalls: Array<{ shot: number; take: number; seconds: number }> = []
    const swapCalls: Array<{ videoPath: string; duration: string }> = []
    const assembleSpy = vi.fn(
      async ({
        shots,
        targets,
      }: {
        shots: Array<{ shot: number; take: number }>
        targets: { preview720Key: string; clean1080Key: string; posterKey: string }
      }) => {
        expect(shots.map(s => ({ shot: s.shot, take: s.take }))).toEqual([
          { shot: 0, take: 0 },
          { shot: 1, take: 1 },
        ])
        return {
          preview720Key: targets.preview720Key,
          clean1080Key: targets.clean1080Key,
          posterKey: targets.posterKey,
          bytes: { preview720: 420_000, clean1080: 980_000, poster: 48_000 },
        }
      },
    )

    const provider = new MockSwapProvider({ durationMs: 0, skipR2: true })
    const submitSpy = vi.spyOn(provider, 'submit').mockImplementation(async job => {
      swapCalls.push({ videoPath: job.templateVideoPath, duration: job.duration })
      return MockSwapProvider.prototype.submit.call(provider, job)
    })

    // Shot 0 passes on take 0; Shot 1 fails identity QA on take 0, then passes on take 1 without re-running Shot 0!
    let shot1InspectCount = 0
    const inspect = vi.fn(async (key: string) => {
      if (key.includes('/shots/0/')) {
        return { score: 94, slots: makeFrames(97, photoId, 0.91) }
      }
      shot1InspectCount++
      if (shot1InspectCount === 1) {
        return { score: 92, slots: makeFrames(97, photoId, 0.35) } // identity fail on shot 1 take 0
      }
      return { score: 91, slots: makeFrames(97, photoId, 0.89) } // shot 1 take 1 passes
    })

    const result = await orchestrateRender({
      executor,
      renderId,
      provider,
      pollIntervalMs: 0,
      hosted: {
        endpoints: candidates.map(e => ({ ...e, verified: true, content_label: 'uncensored' })),
        loras: [],
        adapters: {
          spicyapi: async () => ({ status: 'success', costUsd: 0.02, rawAsset: `${root}still.jpg` }),
          sogni: async (_, req) => {
            videoCalls.push({ shot: req.shot, take: req.take, seconds: req.seconds })
            return {
              status: 'success',
              costUsd: 0.15,
              rawAsset: `${root}shots/${req.shot}/take-${req.take}/raw.mp4`,
            }
          },
        },
        approve: async () => true,
        prepare: async (clips, take, shot = 0) => ({
          metadata: makeShotMetadata(97),
          videoKey: clips[0],
          metadataKey: `${root}shots/${shot}/take-${take}/metadata.json`,
          maskKeys: [`${root}shots/${shot}/take-${take}/mask.mp4`],
          audioKey: null,
        }),
        assemble: assembleSpy,
      },
      review: {
        limits: PASSING_LIMITS,
        inspect,
      },
    })

    expect(result.status).toBe('ready')
    // Shot 0 ran ONCE (take 0); Shot 1 ran TWICE (take 0 failed QA -> take 1 succeeded)
    expect(videoCalls).toEqual([
      { shot: 0, take: 0, seconds: 4 },
      { shot: 1, take: 0, seconds: 4 },
      { shot: 1, take: 1, seconds: 4 },
    ])
    expect(submitSpy).toHaveBeenCalledTimes(3)
    expect(swapCalls.map(c => c.duration)).toEqual(['4s', '4s', '4s'])
    expect(assembleSpy).toHaveBeenCalledTimes(1)

    // Verify canonical delivery keys: preview/poster exposed; clean_1080 redacted on 720p detail until unlock, stored in render_outputs
    const detail = await getRenderDetail({ executor, userId, renderId })
    expect(detail.status).toBe('ready')
    expect(detail.outputs.find(o => o.kind === 'preview_720')?.r2Key).toBe(`${root}preview_720.mp4`)
    expect(detail.outputs.find(o => o.kind === 'clean_1080')?.r2Key).toBeNull()
    expect(detail.outputs.find(o => o.kind === 'poster')?.r2Key).toBe(`${root}poster.jpg`)
    const cleanOutRow = await db.query<{ r2_key: string }>(
      "select r2_key from public.render_outputs where render_id = $1 and kind = 'clean_1080'",
      [renderId],
    )
    expect(cleanOutRow.rows[0]?.r2_key).toBe(`${root}clean_1080.mp4`)
    expect(detail.outputs[0].provenance).toMatchObject({
      disclosure: 'AI-generated',
      shotCallKeys: [
        JSON.stringify([renderId, 'swap', 0, 0, 0]),
        JSON.stringify([renderId, 'swap', 0, 1, 1]),
      ],
    })

    // Provider calls: 1 still + 3 video generations + 3 swaps = 7 metered calls
    const callRows = await db.query<{ shot: number; take: number; endpoint: string }>(
      'select shot, take, endpoint from public.provider_calls where render_id = $1 order by started_at asc',
      [renderId],
    )
    expect(callRows.rows).toHaveLength(7)
    expect(callRows.rows.filter(r => r.shot === 0 && r.endpoint === 'wan3-uncensored')).toHaveLength(1)
    expect(callRows.rows.filter(r => r.shot === 1 && r.endpoint === 'wan3-uncensored')).toHaveLength(2)
  })

  it('exhausts max 2 retakes on a failing shot (or review rejection), fails the render, and refunds held Peaches', async () => {
    const userId = await makeUser(db, 'studio')
    await db.query('update public.profiles set free_trial_used = true where id = $1', [userId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'pack', providerPaymentId: randomUUID() })
    const photoId = await makeReadyPhoto(db, userId)

    const { renderId } = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await db.query('update public.renders set duration_seconds = 8 where id = $1', [renderId])
    await grantExplicitConsent(db, photoId, renderId)
    await executor.transaction(tx => bindFaces(tx, renderId))

    const root = `renders/${renderId}/`
    const shotAttempts: Array<{ shot: number; take: number }> = []
    const provider = new MockSwapProvider({ durationMs: 0, skipR2: true })

    // Shot 0 passes take 0; Shot 1 gets review rejected on takes 0, 1, 2 (max 2 retakes = 3 attempts total)
    const inspect = vi.fn(async (key: string) => {
      if (key.includes('/shots/0/')) return { score: 95, slots: makeFrames(97, photoId, 0.92) }
      throw new Error('Independent review unavailable or rejected')
    })

    const res = await orchestrateRender({
      executor,
      renderId,
      provider,
      pollIntervalMs: 0,
      hosted: {
        endpoints: candidates.map(e => ({ ...e, verified: true, content_label: 'uncensored' })),
        loras: [],
        adapters: {
          spicyapi: async () => ({ status: 'success', costUsd: 0.01, rawAsset: `${root}still.jpg` }),
          sogni: async (_, req) => {
            shotAttempts.push({ shot: req.shot, take: req.take })
            return {
              status: 'success',
              costUsd: 0.1,
              rawAsset: `${root}shots/${req.shot}/take-${req.take}/raw.mp4`,
            }
          },
        },
        approve: async () => true,
        prepare: async (clips, take, shot = 0) => ({
          metadata: makeShotMetadata(97),
          videoKey: clips[0],
          metadataKey: `${root}shots/${shot}/take-${take}/metadata.json`,
          maskKeys: [`${root}shots/${shot}/take-${take}/mask.mp4`],
          audioKey: null,
        }),
      },
      review: { limits: PASSING_LIMITS, inspect },
    })

    expect(res.status).toBe('failed')
    // Shot 0 only tried once; Shot 1 tried takes 0, 1, 2
    expect(shotAttempts).toEqual([
      { shot: 0, take: 0 },
      { shot: 1, take: 0 },
      { shot: 1, take: 1 },
      { shot: 1, take: 2 },
    ])
    // Full Peaches refund verified
    expect((await reconcile(executor, userId)).balance).toBe(1000)
  })

  it('restores free_trial_used transactionally and idempotently when a free-trial render fails or is canceled, while blocking retry double-dip', async () => {
    const userId = await makeUser(db, 'free')
    const photoId = await makeReadyPhoto(db, userId)

    // 1. Create free-trial render -> marks free_trial_used = true
    const created = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    expect(created.peachesCost).toBe(0)
    expect(created.freeTrialUsedNow).toBe(true)

    const p1 = await db.query<{ free_trial_used: boolean }>('select free_trial_used from public.profiles where id = $1', [userId])
    expect(p1.rows[0].free_trial_used).toBe(true)

    // 2. Fail the free-trial render -> restores free_trial_used = false
    const fail1 = await finalizeRenderFailure({
      executor,
      renderId: created.renderId,
      errorCode: 'PROVIDER_FAILED',
      errorMessage: 'Simulated worker failure',
    })
    expect(fail1).toMatchObject({ finalStatus: 'failed', refunded: false, freeTrialRestored: true })

    const p2 = await db.query<{ free_trial_used: boolean }>('select free_trial_used from public.profiles where id = $1', [userId])
    expect(p2.rows[0].free_trial_used).toBe(false)

    // 3. Duplicate failure call is idempotent
    const fail2 = await finalizeRenderFailure({
      executor,
      renderId: created.renderId,
      errorCode: 'PROVIDER_FAILED',
      errorMessage: 'Duplicate webhook failure',
    })
    expect(fail2).toMatchObject({ finalStatus: 'failed', refunded: false, freeTrialRestored: false })

    // 4. Retry on the restored free-trial render is blocked (no double-dip)
    await expect(
      retryRender({ executor, userId, renderId: created.renderId }),
    ).rejects.toMatchObject({ status: 409, code: 'RENDER_ALREADY_REFUNDED' })

    // 5. User can now create a fresh free-trial render!
    const created2 = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    expect(created2.peachesCost).toBe(0)
    expect(created2.freeTrialUsedNow).toBe(true)

    // 6. Canceling while queued also restores free_trial_used = false
    const canceled = await deleteOrCancelRender({ executor, userId, renderId: created2.renderId })
    expect(canceled).toMatchObject({ action: 'canceled', freeTrialRestored: true })
    const p3 = await db.query<{ free_trial_used: boolean }>('select free_trial_used from public.profiles where id = $1', [userId])
    expect(p3.rows[0].free_trial_used).toBe(false)
  })

  it('forwards 2-photo per actor slots cleanly to RunPod payload for identity averaging', async () => {
    const userId = await makeUser(db, 'studio')
    await grantPurchase(executor, { userId, amount: 1000, label: 'Test pack', providerPaymentId: randomUUID() })
    const p1 = await makeReadyPhoto(db, userId)
    const p2 = await makeReadyPhoto(db, userId)

    const created = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [p1],
        photoSlots: [[p1, p2]],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })

    const submittedJobs: SwapJobInput[] = []
    const mockProvider: SwapProvider = {
      name: 'mock',
      submit: async job => {
        submittedJobs.push(job)
        return { jobId: `job-${randomUUID()}` }
      },
      poll: async () => ({
        status: 'succeeded',
        outputs: {
          preview720Key: `renders/${created.renderId}/preview_720.mp4`,
          clean1080Key: `renders/${created.renderId}/clean_1080.mp4`,
          posterKey: `renders/${created.renderId}/poster.jpg`,
          bytes: { preview720: 100, clean1080: 200, poster: 50 },
        },
        costUsd: 0.04,
      }),
    }

    const res = await orchestrateRender({ executor, renderId: created.renderId, provider: mockProvider })
    expect(res.status).toBe('ready')
    expect(submittedJobs).toHaveLength(1)
    expect(Array.isArray(submittedJobs[0].photos[0])).toBe(true)
    expect(submittedJobs[0].photos[0]).toHaveLength(2)
    expect(submittedJobs[0].defaults?.photosPerActor).toBe(2)
  })
})
