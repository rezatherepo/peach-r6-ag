import { BENCHMARK_APPROVAL_TIMEOUT_MS, liveBenchmark } from '@/lib/server/providers/benchmark'
import { SPICY_VIDEO, SPICY_STILL, SOGNI_VIDEO } from '@/lib/server/providers/live'
import { configuredReview } from '@/lib/server/renders/quality'
import type { R2Storage } from '@/lib/storage/r2'
import { stageBenchmark } from '@/lib/server/renders/stage'
import { benchmarkSummary } from '@/lib/server/renders/benchmark'
import { bindFaces, requireFaces } from '@/lib/server/renders/consent'
import { costPerAcceptedClip, metered } from '@/lib/server/renders/calls'
import { candidates } from '@/lib/providers/hybrid'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const route = vi.hoisted(() => ({ user: '', executor: vi.fn() }))
vi.mock('@/lib/supabase/api-auth', () => ({
  requireSupabaseConfigured: () => null,
  requireSupabaseRouteUser: () => ({ ok: true, user: { id: route.user }, applyCookies: (r: Response) => r }),
}))
vi.mock('@/lib/server/ledger', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/server/ledger')>(), createPostgresExecutor: route.executor,
}))
import { NextRequest } from 'next/server'
import { POST as providerCallback } from '@/app/api/webhooks/provider/[provider]/route'
import { GET as sceneGet } from '@/app/api/scenes/[slug]/route'
import { POST as renderPost } from '@/app/api/renders/route'

vi.mock('server-only', () => ({}))

import { buildCatalogSeedSql } from '@/lib/db/seed'
import { createPgliteExecutor, grantPurchase, reconcile, type SqlExecutor } from '@/lib/server/ledger'
import { MockSwapProvider, type SwapProvider } from '@/lib/server/providers/swap'
import { createRenderJob } from '@/lib/server/renders/create'
import { runLedgerExpire, runReconcileDaily, runRenderReaper } from '@/lib/server/renders/crons'
import {
  applyReferralFirstRenderReward,
  finalizeRenderFailure,
  handleProviderWebhook,
  orchestrateRender,
  verifyWebhookSignature,
} from '@/lib/server/renders/orchestrator'
import {
  deleteOrCancelRender,
  getRenderDetail,
  listRenders,
  retryRender,
  unlockRenderClean,
} from '@/lib/server/renders/queries'
import {
  canTransition,
  clampProgressForStage,
  InvalidRenderTransitionError,
  transitionRender,
} from '@/lib/server/renders/state-machine'
import { loadCatalogMap, resolveTemplateForScene, TemplateUnavailableError } from '@/lib/server/templates'
import crypto from 'node:crypto'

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
const sql0002 = readFileSync(fileURLToPath(new URL('../../supabase/migrations/0002_phase4_and_trio_inputs.sql', import.meta.url)), 'utf8')
const sql0003 = readFileSync(fileURLToPath(new URL('../../supabase/migrations/0003_phase7_renders_templates_realtime.sql', import.meta.url)), 'utf8')

async function makeUser(db: PGlite, plan = 'starter'): Promise<string> {
  const id = randomUUID()
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@example.test`])
  await db.query(`update public.profiles set plan = $2 where id = $1`, [id, plan])
  return id
}

async function makeReadyPhoto(
  db: PGlite,
  userId: string,
  overrides: Partial<{
    status: string
    faceCount: number | null
    consent: boolean
    qualityScore: number
    faceBox: { x: number; y: number; w: number; h: number } | null
    rejectReason: string | null
  }> = {},
): Promise<string> {
  const id = randomUUID()
  const status = overrides.status ?? 'ready'
  const faceCount = overrides.faceCount === undefined ? 1 : overrides.faceCount
  const consent = overrides.consent ?? true
  const qualityScore = overrides.qualityScore ?? 0.9
  const faceBox = overrides.faceBox === undefined ? { x: 100, y: 100, w: 220, h: 260 } : overrides.faceBox
  await db.query(
    `insert into public.photos (
       id, user_id, label, original_key, processed_key, status, face_count,
       quality_score, face_box, reject_reason, consent_confirmed_at
     ) values ($1, $2, 'test', $3, $4, $5, $6, $7, ($8::text)::jsonb, $9, $10)`,
    [
      id,
      userId,
      `uploads/${userId}/${id}/original.jpg`,
      `uploads/${userId}/${id}/processed.webp`,
      status,
      faceCount,
      qualityScore,
      faceBox ? JSON.stringify(faceBox) : null,
      overrides.rejectReason ?? null,
      consent ? new Date().toISOString() : null,
    ],
  )
  return id
}

describe('Phase 7 render system (PGLite + MockSwapProvider)', () => {
  let db: PGlite
  let executor: SqlExecutor

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(sql0003)
    await db.exec(readFileSync('supabase/migrations/0004_provider_calls.sql', 'utf8'))
    await db.exec(buildCatalogSeedSql())
    await db.exec(readFileSync('supabase/migrations/0005_face_consent.sql', 'utf8'))
    await db.exec(readFileSync('supabase/migrations/0006_live_benchmark.sql', 'utf8'))
    await db.exec(readFileSync('supabase/migrations/0007_consent_lifecycle.sql', 'utf8'))
    await db.exec(readFileSync('supabase/migrations/0008_benchmark_delivery.sql', 'utf8'))
    await db.exec(readFileSync('supabase/migrations/0009_consent_lifecycle.sql', 'utf8'))
    executor = createPgliteExecutor(db)
  }, 30_000)

  afterAll(async () => {
    await db.close()
  })

  it('rejects unrelated webhook providers and unauthenticated RunPod callbacks', async () => {
    const invoke = (provider: string) => providerCallback(new NextRequest('http://localhost/api/webhooks/provider/' + provider,
      { method: 'POST', body: '{}' }), { params: Promise.resolve({ provider }) })
    expect((await invoke('sogni')).status).toBe(404)
    expect((await invoke('runpod')).status).toBe(401)
  })

  it('serves 8s on approved trio and rejects unmapped/needs_review scenes before creating a render or hold', async () => {
    route.executor.mockReturnValue(executor)
    route.user = await makeUser(db)
    const p1 = await makeReadyPhoto(db, route.user)
    const p2 = await makeReadyPhoto(db, route.user)
    await db.query('update public.profiles set free_trial_used = true where id=$1', [route.user])
    await grantPurchase(executor, { userId: route.user, amount: 1000, label: 'pack', providerPaymentId: randomUUID() })
    const soloDetail = await sceneGet(new NextRequest('http://localhost/api/scenes/soft-focus'),
      { params: Promise.resolve({ slug: 'soft-focus' }) })
    expect((await soloDetail.json()).template.availableDurations).toEqual(['5s', '8s'])
    const trioDetail = await sceneGet(new NextRequest('http://localhost/api/scenes/holiday-at-home'),
      { params: Promise.resolve({ slug: 'holiday-at-home' }) })
    expect((await trioDetail.json()).template.availableDurations).toEqual(['5s', '8s'])
    const response = await renderPost(new NextRequest('http://localhost/api/renders', {
      method: 'POST', body: JSON.stringify({ source: 'scene', sceneSlug: 'coffee-for-two', durationSeconds: 5,
        quality: '720p', photoIds: [p1, p2], emailMeWhenReady: false, idempotencyKey: randomUUID() }),
    }))
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('TEMPLATE_UNAVAILABLE')
    expect((await db.query('select id from public.renders where user_id=$1', [route.user])).rows).toHaveLength(0)
    expect((await reconcile(executor, route.user)).balance).toBe(1000)
  })

  it('fails closed on unapproved, malformed or mismatched remote metadata', async () => {
    const sceneSlug = 'soft-focus'
    const { metadata } = await resolveTemplateForScene({ sceneSlug })
    const catalogMap = loadCatalogMap()
    catalogMap.mappings[sceneSlug].templateSlug = 'remote-fixture'
    for (const change of [
      { acceptance: undefined }, { acceptance: { status: 'fail_haze' } },
      { acceptance: { status: 'pass_with_waiver', waiver: ' ' } },
      { actor_count: 2 }, { actors: [...metadata.actors, ...metadata.actors] },
      { actors: [{ ...metadata.actors[0], actor_id: 'actor_2' }] },
      { authoring_warnings: ['bad'] }, { fps: 30 }, { frame_count: 193 },
    ]) {
      const r2 = { getBuffer: async () => Buffer.from(JSON.stringify({ ...metadata, ...change })), head: vi.fn() }
      await expect(resolveTemplateForScene({ sceneSlug, catalogMap, r2 }))
        .rejects.toMatchObject({ status: 409, code: 'TEMPLATE_UNAVAILABLE' })
    }
  })

  it('meters approved hosted generation through swap, delivery and cost reporting', async () => {
    const userId = await makeUser(db)
    const photoId = await makeReadyPhoto(db, userId)
    const { renderId } = await createRenderJob({ executor, userId, input: { source: 'scene',
      sceneSlug: 'soft-focus', durationSeconds: 5, quality: '720p', photoIds: [photoId],
      emailMeWhenReady: false, idempotencyKey: randomUUID() } })
    await db.query(`insert into consent(photo_id,scene_id,slot,owner_ref,evidence_ref,owner_18_verified_at,
      requester_18_verified_at,likeness_granted_at,explicit_granted_at)
      select $1,scene_id,'reference_1','person','audit',now(),now(),now(),now() from renders where id=$2`, [photoId, renderId])
    await executor.transaction(tx => bindFaces(tx, renderId))
    const root = 'renders/' + renderId + '/'
    const metadata = JSON.parse(readFileSync('templates/beta/beta-explicit-solo/5s/metadata.json', 'utf8'))
    metadata.shot_rules = { maxYawDegrees: 30, slowHeadMotion: true, handsClear: true, facesVisible: true }
    const events: string[] = []
    const provider = new MockSwapProvider({ durationMs: 0, skipR2: true })
    const submit = vi.spyOn(provider, 'submit')
    const result = await orchestrateRender({ executor, renderId, provider, pollIntervalMs: 0, hosted: {
      endpoints: candidates.map(e => ({ ...e, verified: true, content_label: 'uncensored' })),
      loras: [], adapters: {
        spicyapi: async () => { events.push('still'); return { status: 'success', costUsd: 0.1, rawAsset: root + 'frame' } },
        sogni: async (_, request) => {
          events.push(request.assetKey)
          return { status: 'success', costUsd: 1, rawAsset: root + 'video' }
        },
      },
      approve: async () => { events.push('approve'); return true },
      prepare: async clips => ({ metadata, videoKey: clips[0], metadataKey: root + 'meta',
        maskKeys: [root + 'mask'], audioKey: null }),
    }, review: {
      limits: { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 },
      inspect: async () => ({ score: 90, slots: [Array.from({ length: 121 }, (_, index) => ({
        index, referenceId: photoId, arcfaceCosine: 0.9, runnerUpCosine: 0.2, flicker: 0, jitter: 0,
        seam: 0, skinDelta: 0, expressionRetention: 1,
      }))] }),
    } })
    expect(result.status).toBe('ready')
    expect(events).toEqual(['still', 'approve', root + 'frame'])
    expect(submit.mock.calls[0][0].templateVideoPath).toBe(root + 'video')
    expect((await db.query('select * from provider_calls where render_id=$1', [renderId])).rows).toHaveLength(3)
    const detail = await getRenderDetail({ executor, userId, renderId })
    expect(detail.outputs[0].provenance).toMatchObject({ disclosure: 'AI-generated' })
    const sign = vi.fn().mockResolvedValue({ url: 'https://private.example' })
    await db.query("update render_outputs set r2_key='renders/elsewhere/preview_720.mp4' where render_id=$1 and kind='preview_720'", [renderId])
    const redacted = await getRenderDetail({ executor, userId, renderId, r2: { createPresignedGetUrl: sign } })
    expect(redacted.outputs.find(o => o.kind === 'preview_720')).toMatchObject({ url: null, r2Key: null })
    expect(sign).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledWith({ bucket: 'renders', key: root + 'poster.jpg', expiresIn: 120 })
    const cost = (await db.query<{ usd: number }>('select sum(cost_usd)::float as usd from provider_calls')).rows[0]
    expect(await costPerAcceptedClip(executor)).toBeCloseTo(cost.usd)
  })

  it('keeps an unpriced GPU call out of the accepted price until settlement', async () => {
    const userId = await makeUser(db)
    const photoId = await makeReadyPhoto(db, userId)
    const { renderId } = await createRenderJob({ executor, userId, input: { source: 'scene',
      sceneSlug: 'soft-focus', durationSeconds: 5, quality: '720p', photoIds: [photoId],
      emailMeWhenReady: false, idempotencyKey: randomUUID() } })
    await db.exec('begin')
    try {
      await db.query("update renders set status='ready', duration_seconds=8 where id=$1", [renderId])
      await db.query(`insert into provider_calls(idempotency_key,render_id,provider,endpoint,shot,take,seconds,
        loras,request_hash,content_label,status,raw_asset,cost_usd,benchmark_frames) values
        ('fixture-gen',$1,'spicyapi','generation',0,0,8,'[]','x','uncensored','success','video',0.38,null),
        ('fixture-swap',$1,'runpod','swap',0,0,8,'[]','y','internal','success','delivery',null,'{}')`, [renderId])
      expect(await benchmarkSummary(executor, [renderId])).toMatchObject({
        accepted: 1, unsettled: 1, knownUsd: 0.38, costPerAcceptedClipUsd: null,
      })
      await db.query("update provider_calls set cost_usd=0.07 where idempotency_key='fixture-swap'")
      expect((await benchmarkSummary(executor, [renderId])).costPerAcceptedClipUsd).toBeNull()
      await db.query("update provider_calls set invoice_ref='fixture' where render_id=$1", [renderId])
      expect((await benchmarkSummary(executor, [renderId, renderId])).costPerAcceptedClipUsd).toBe(0.45)
    } finally { await db.exec('rollback') }
  })

  it('requires a bounded benchmark grant and prevents reactivation after photo withdrawal', async () => {
    const userId = await makeUser(db)
    const photo = await makeReadyPhoto(db, userId)
    const id = randomUUID(), grant = randomUUID()
    await db.query(`insert into consent(id,photo_id,scene_id,slot,owner_ref,evidence_ref,owner_18_verified_at,
      requester_18_verified_at,likeness_granted_at,explicit_granted_at)
      select $1,$2,id,'reference_1','owner','bounded',now(),now(),now(),now() from scenes where slug='soft-focus'`,
      [grant, photo])
    await expect(stageBenchmark(executor, id, grant)).rejects.toThrow('grant')
    await db.query(`update consent set benchmark_granted_at=now(), expires_at=now()+interval '1 day',
      purge_after=now()+interval '2 days' where id=$1`, [grant])
    await stageBenchmark(executor, id, grant)
    expect((await db.query('select duration_seconds from renders where id=$1', [id])).rows).toEqual([{ duration_seconds: 8 }])
    await requireFaces(executor, id, [photo])
    await db.query('update photos set consent_confirmed_at=null where id=$1', [photo])
    await db.query('update photos set consent_confirmed_at=now() where id=$1', [photo])
    await expect(requireFaces(executor, id, [photo])).rejects.toThrow('Verified adult')
    await expect(db.query('update consent set revoked_at=null where id=$1', [grant])).rejects.toThrow('reactivated')
  })

  it('requires verified per-slot explicit consent and honors revocation before submission', async () => {
    const userId = await makeUser(db)
    const photoId = await makeReadyPhoto(db, userId)
    const { renderId } = await createRenderJob({ executor, userId, input: { source: 'scene',
      sceneSlug: 'soft-focus', durationSeconds: 5, quality: '720p', photoIds: [photoId],
      emailMeWhenReady: false, idempotencyKey: randomUUID() } })
    const bind = () => executor.transaction(tx => bindFaces(tx, renderId))
    await expect(bind()).rejects.toThrow('Verified adult')
    await db.query(`insert into consent(photo_id,scene_id,slot,owner_ref,evidence_ref,owner_18_verified_at,
      requester_18_verified_at,likeness_granted_at)
      select $1,scene_id,'reference_1','owner','evidence',now(),now(),now() from renders where id=$2`, [photoId, renderId])
    await expect(bind()).rejects.toThrow('Verified adult')
    await db.query('update consent set explicit_granted_at=now() where photo_id=$1', [photoId])
    await bind()
    await requireFaces(executor, renderId, [photoId])
    await expect(requireFaces(executor, renderId, [randomUUID()])).rejects.toThrow('Verified adult')
    await db.query('update consent set revoked_at=now() where photo_id=$1', [photoId])
    const submit = vi.fn()
    const result = await orchestrateRender({ executor, renderId, provider: { name: 'runpod', submit, poll: vi.fn() },
      review: { inspect: vi.fn(), limits: { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1,
        seam: 1, skinDelta: 1, expressionRetention: 0.5 } } })
    expect(result.status).toBe('failed')
    expect((await db.query('select error_message from renders where id=$1', [renderId])).rows)
      .toEqual([{ error_message: 'Verified adult consent required for every reference' }])
    expect(submit).not.toHaveBeenCalled()
    await db.exec('set role authenticated')
    try {
      await expect(db.query('select * from consent')).rejects.toThrow()
      await expect(db.query('select * from faces')).rejects.toThrow()
      await expect(db.query('select * from provider_calls')).rejects.toThrow()
    }
    finally { await db.exec('reset role') }
  })

  it('refunds after two identity retakes and never accepts a success callback as QA', async () => {
    const userId = await makeUser(db, 'studio')
    await db.query('update public.profiles set free_trial_used=true where id=$1', [userId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'pack', providerPaymentId: randomUUID() })
    const referenceId = await makeReadyPhoto(db, userId)
    const { renderId } = await createRenderJob({ executor, userId, input: { source: 'scene',
      sceneSlug: 'soft-focus', durationSeconds: 5, quality: '720p', photoIds: [referenceId],
      emailMeWhenReady: false, idempotencyKey: randomUUID() } })
    const provider = new MockSwapProvider({ durationMs: 0, skipR2: true })
    const inspect = vi.fn(async () => {
      const { rows } = await db.query<{ provider_job_id: string }>('select provider_job_id from renders where id=$1', [renderId])
      await handleProviderWebhook({ executor, provider: 'mock', providerJobId: rows[0].provider_job_id,
        status: 'succeeded', outputs: { preview720Key: 'x', clean1080Key: 'y', posterKey: 'z' } })
      return { score: 100, slots: [Array.from({ length: 121 }, (_, index) => ({
        index, referenceId, arcfaceCosine: 0.2, runnerUpCosine: 0.1, flicker: 0, jitter: 0,
        seam: 0, skinDelta: 0, expressionRetention: 1,
      }))] }
    })
    const result = await orchestrateRender({ executor, renderId, provider, pollIntervalMs: 0, review: {
      inspect, limits: { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 },
    } })
    expect(result.status).toBe('failed')
    expect(inspect).toHaveBeenCalledTimes(3)
    expect((await reconcile(executor, userId)).balance).toBe(1000)
  })

  it.each(['slot', 'outputs', 'deadline', 'replay'])('protects paid render against %s', async scenario => {
    const userId = await makeUser(db, 'studio')
    await db.query('update public.profiles set free_trial_used = true where id=$1', [userId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'pack', providerPaymentId: randomUUID() })
    const photoIds = [await makeReadyPhoto(db, userId), await makeReadyPhoto(db, userId)]
    const { renderId, peachesCost } = await createRenderJob({ executor, userId,
      input: { source: 'scene', sceneSlug: 'somewhere-together', durationSeconds: 5, quality: '720p',
        photoIds, emailMeWhenReady: false, idempotencyKey: randomUUID() } })
    expect(peachesCost).toBeGreaterThan(0)
    if (scenario === 'slot') {
      await db.query("delete from public.render_inputs where render_id=$1 and role='reference_1'", [renderId])
    }
    const submit = vi.fn<SwapProvider['submit']>(async () => ({ jobId: randomUUID() }))
    const provider: SwapProvider = { name: 'mock', submit, async poll() {
      if (scenario === 'deadline') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600000)
      return { status: 'succeeded', outputs: { preview720Key: 'p', clean1080Key: 'c',
        posterKey: scenario === 'outputs' ? ' ' : 'x' } }
    } }
    const r2 = {
      head: vi.fn(), getBuffer: vi.fn(),
      createPresignedGetUrl: vi.fn(async ({ key, bucket, expiresIn }) => ({ key, bucket, expiresIn, url: 'https://test/' + key })),
      createPresignedPutUrl: vi.fn(async ({ key, bucket, expiresIn }) => ({ key, bucket, expiresIn, url: 'https://test/' + key })),
    }
    const call = () => orchestrateRender({ executor, renderId, provider, r2 })
    const success = scenario === 'replay'
    try {
      expect((await call()).status).toBe(success ? 'ready' : 'failed')
    } finally {
      vi.restoreAllMocks()
    }
    expect((await call()).status).toBe('skipped')
    expect(submit).toHaveBeenCalledTimes(scenario === 'slot' ? 0 : 1)
    if (success) {
      expect(submit.mock.calls[0][0].photos).toEqual(photoIds.map(p => `https://test/uploads/${userId}/${p}/processed.webp`))
      expect(r2.createPresignedGetUrl.mock.calls.filter(([x]) => x.bucket === 'uploads')
        .map(([x]) => x.expiresIn)).toEqual([1800, 1800])
    }
    expect((await reconcile(executor, userId)).balance).toBe(1000 - (success ? peachesCost : 0))
    expect((await db.query("select id from public.notifications where href=$1 and type='render_ready'", [`/jobs/${renderId}`])).rows)
      .toHaveLength(success ? 1 : 0)
    expect((await db.query("select id from public.peach_ledger where user_id=$1 and type='render_spend'", [userId])).rows)
      .toHaveLength(success ? 1 : 0)
  })

  it('enforces state-machine transitions and stage progress weights', () => {
    expect(canTransition('queued', 'preprocessing')).toBe(true)
    expect(canTransition('preprocessing', 'rendering')).toBe(true)
    expect(canTransition('rendering', 'postprocessing')).toBe(true)
    expect(canTransition('postprocessing', 'moderating')).toBe(true)
    expect(canTransition('moderating', 'ready')).toBe(true)
    expect(canTransition('blocked', 'ready')).toBe(true) // non-terminal
    expect(canTransition('ready', 'queued')).toBe(false) // terminal
    expect(canTransition('failed', 'rendering')).toBe(false) // terminal
    expect(canTransition('canceled', 'queued')).toBe(false) // terminal
    expect(canTransition('queued', 'ready')).toBe(false) // skipped stages
    expect(clampProgressForStage('rendering', 5)).toBe(15)
    expect(clampProgressForStage('rendering', 95)).toBe(80)
    expect(clampProgressForStage('ready', 42)).toBe(100)
  })

  it('resolves mapped beta templates and throws 409 TEMPLATE_UNAVAILABLE for unmapped scenes/durations', async () => {
    const solo5 = await resolveTemplateForScene({ sceneSlug: 'soft-focus', durationSeconds: 5 })
    expect(solo5.templateSlug).toBe('beta-explicit-solo')
    expect(solo5.duration).toBe('5s')
    expect(solo5.metadata.actor_count).toBe(1)
    expect(solo5.maskKeys).toEqual(['templates/beta-explicit-solo/5s/masks/actor_1.mp4'])

    const solo8 = await resolveTemplateForScene({ sceneSlug: 'soft-focus', durationSeconds: 8 })
    expect(solo8.templateSlug).toBe('beta-explicit-solo')
    expect(solo8.duration).toBe('8s')
    expect(solo8.metadata.frame_count).toBe(193)

    const duo8 = await resolveTemplateForScene({ sceneSlug: 'somewhere-together', durationSeconds: 8 })
    expect(duo8.templateSlug).toBe('beta-duo')
    expect(duo8.duration).toBe('8s')
    expect(duo8.metadata.actor_count).toBe(2)
    expect(duo8.metadata.frame_count).toBe(193)

    const trio = await resolveTemplateForScene({ sceneSlug: 'holiday-at-home', durationSeconds: 5 })
    expect(trio.templateSlug).toBe('beta-trio')
    expect(trio.metadata.actor_count).toBe(3)
    expect(trio.maskKeys).toHaveLength(3)

    const trio8 = await resolveTemplateForScene({ sceneSlug: 'holiday-at-home', durationSeconds: 8 })
    expect(trio8.templateSlug).toBe('beta-trio')
    expect(trio8.duration).toBe('8s')
    expect(trio8.metadata.actor_count).toBe(3)
    expect(trio8.metadata.frame_count).toBe(193)
    expect(trio8.maskKeys).toHaveLength(3)

    const lastLight5 = await resolveTemplateForScene({ sceneSlug: 'last-light', durationSeconds: 5 })
    expect(lastLight5.templateSlug).toBe('beta-last-light')
    expect(lastLight5.metadata.actor_count).toBe(1)

    await expect(
      resolveTemplateForScene({ sceneSlug: 'first-things', durationSeconds: 5 }),
    ).rejects.toBeInstanceOf(TemplateUnavailableError)

    await expect(
      resolveTemplateForScene({ sceneSlug: 'coffee-for-two', durationSeconds: 5 }),
    ).rejects.toMatchObject({ status: 409, code: 'TEMPLATE_UNAVAILABLE' })
  })

  it('validates photo rules, consent, template availability, plan locks, and insufficient Peaches', async () => {
    const u = await makeUser(db, 'starter')
    const pGood = await makeReadyPhoto(db, u)
    const pNoConsent = await makeReadyPhoto(db, u, { consent: false })
    const pMultiFace = await makeReadyPhoto(db, u, { faceCount: 2 })
    const pSmallFace = await makeReadyPhoto(db, u, { faceBox: { x: 0, y: 0, w: 96, h: 96 } })

    // Unmapped scene -> 409 TEMPLATE_UNAVAILABLE
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'first-things', quality: '720p', photoIds: [pGood], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 409, code: 'TEMPLATE_UNAVAILABLE' })

    // Wrong slot count for duo -> 422
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'somewhere-together', quality: '720p', photoIds: [pGood], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'SLOT_COUNT_MISMATCH' })

    // Missing consent -> 422
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', photoIds: [pNoConsent], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'CONSENT_REQUIRED' })

    // Multiple faces -> 422 MULTIPLE_FACES (validateSwapPhotos wired)
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', photoIds: [pMultiFace], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'MULTIPLE_FACES' })

    // Face < 128px -> 422 LOW_QUALITY
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', photoIds: [pSmallFace], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'LOW_QUALITY' })

    // Starter 1080p freeform -> 402 PLAN_LOCKED
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'freeform', quality: '1080p', durationSeconds: 8, prompt: 'test prompt', photoIds: [], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 402, code: 'PLAN_LOCKED' })

    // Ref video > 5s -> 422
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'freeform', quality: '720p', durationSeconds: 8, prompt: 'test prompt', referenceVideoDurationSeconds: 6, photoIds: [], emailMeWhenReady: true, idempotencyKey: `k-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'REF_VIDEO_TOO_LONG' })
  })

  it('handles free-trial single-use, idempotent double POST, concurrency cap 429, cancel refund, and orchestrator lifecycle', async () => {
    const u = await makeUser(db, 'starter')
    const other = await makeUser(db, 'starter')
    const photo = await makeReadyPhoto(db, u)
    await grantPurchase(executor, {
      userId: u,
      amount: 1000,
      label: 'Test pack',
      providerPaymentId: `pay-${randomUUID()}`,
    })

    // 1. Free trial: first is_try_free (soft-focus) 720p render costs 0
    const trialKey = `idem-${randomUUID()}`
    const r1 = await createRenderJob({
      executor,
      userId: u,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: trialKey },
    })
    expect(r1.peachesCost).toBe(0)
    expect(r1.freeTrialUsedNow).toBe(true)
    expect(r1.replayed).toBe(false)

    // 2. Idempotent double POST returns same renderId without creating a second render
    const r1Replay = await createRenderJob({
      executor,
      userId: u,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: trialKey },
    })
    expect(r1Replay.renderId).toBe(r1.renderId)
    expect(r1Replay.replayed).toBe(true)

    // 3. Concurrency cap: Starter allows 1 active render -> 429
    await expect(
      createRenderJob({
        executor,
        userId: u,
        input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_ACTIVE_RENDERS' })

    // 4. Cross-user isolation on GET
    await expect(getRenderDetail({ executor, userId: other, renderId: r1.renderId })).rejects.toMatchObject({ status: 403 })

    // 5. Invalid transition throws
    await expect(transitionRender(executor, { renderId: r1.renderId, to: 'ready' })).rejects.toBeInstanceOf(InvalidRenderTransitionError)

    // 6. Complete r1 via MockSwapProvider (skipR2 in unit test)
    const mock = new MockSwapProvider({ durationMs: 0, skipR2: true })
    const res1 = await orchestrateRender({ executor, renderId: r1.renderId, provider: mock, pollIntervalMs: 0 })
    expect(res1.status).toBe('ready')
    const submit = vi.fn(async () => ({ status: 'refused' as const, costUsd: 0 as const }))
    const send = metered(executor, submit)
    const request = { renderId: r1.renderId, shot: 0, take: 0 as const, seconds: 4,
      loras: [], task: 'video' as const, assetKey: 'approved' }
    await send(candidates[0], request, 'first')
    await expect(send(candidates[0], request, 'first')).rejects.toThrow('Reconcile')
    expect(submit).toHaveBeenCalledTimes(1)
    expect((await db.query("select status, cost_usd::float as usd from provider_calls where idempotency_key='first'")).rows)
      .toEqual([{ status: 'refused', usd: 0 }])
    await metered(executor, async () => ({ status: 'failed', costUsd: 2 }))(candidates[1], request, 'second')
    const costs = await db.query<{ usd: string | null }>('select cost_usd as usd from provider_calls where provider=$1', ['mock'])
    const metric = await costPerAcceptedClip(executor)
    if (costs.rows.some(row => row.usd === null)) expect(metric).toBeNull()
    else expect(metric).toBeCloseTo(2 + costs.rows.reduce((sum, row) => sum + Number(row.usd), 0))

    // 7. Second soft-focus render now costs normal (200 Peaches)
    const r2 = await createRenderJob({
      executor,
      userId: u,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    expect(r2.peachesCost).toBe(200)
    expect(r2.balanceAfter).toBe(800)

    // 8. Cancel while queued restores balance
    const cancelled = await deleteOrCancelRender({ executor, userId: u, renderId: r2.renderId })
    expect(cancelled.action).toBe('canceled')
    expect((await reconcile(executor, u)).balance).toBe(1000)
    expect((await reconcile(executor, u)).ok).toBe(true)

    // 9. List renders works
    const list = await listRenders({ executor, userId: u, status: 'all' })
    expect(list.total).toBe(2)

    // 10. Unlock r1 clean 1080p -> spends clean_unlock_cost (200), second unlock -> 409
    const unlocked = await unlockRenderClean({ executor, userId: u, renderId: r1.renderId })
    expect(unlocked.unlocked).toBe(true)
    expect(unlocked.peachesSpent).toBe(200)
    expect(unlocked.balanceAfter).toBe(800)
    await expect(unlockRenderClean({ executor, userId: u, renderId: r1.renderId })).rejects.toMatchObject({ status: 409, code: 'ALREADY_UNLOCKED' })

    // 11. Insufficient funds -> 402
    const poor = await makeUser(db, 'starter')
    const poorPhoto = await makeReadyPhoto(db, poor)
    await db.query('update public.profiles set free_trial_used = true where id = $1', [poor])
    await expect(
      createRenderJob({
        executor,
        userId: poor,
        input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [poorPhoto], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
      }),
    ).rejects.toMatchObject({ status: 402, code: 'INSUFFICIENT_PEACHES' })
  })

  it('refunds on failure, reaper timeout, and grants idempotent referral bonuses', async () => {
    const inviter = await makeUser(db, 'studio')
    const invitee = await makeUser(db, 'studio')
    const photo = await makeReadyPhoto(db, invitee)
    await grantPurchase(executor, {
      userId: invitee,
      amount: 1000,
      label: 'Test pack',
      providerPaymentId: `pay-${randomUUID()}`,
    })
    await db.query('update public.profiles set free_trial_used = true where id = $1', [invitee])

    const refId = randomUUID()
    await db.query(
      `insert into public.referrals (id, code, inviter_id, invitee_id, status)
       values ($1, $2, $3, $4, 'joined')`,
      [refId, `REF-${refId.slice(0, 8)}`, inviter, invitee],
    )

    // Failure refund
    const rFail = await createRenderJob({
      executor,
      userId: invitee,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    const failingProvider: SwapProvider = {
      name: 'mock-fail',
      async submit() {
        return { jobId: 'fail-1' }
      },
      async poll() {
        return { status: 'failed', error: 'Synthetic GPU error' }
      },
    }
    const failRes = await orchestrateRender({ executor, renderId: rFail.renderId, provider: failingProvider, pollIntervalMs: 0 })
    expect(failRes.status).toBe('failed')
    expect((await reconcile(executor, invitee)).balance).toBe(1000)

    // Retry blocked once refunded
    await expect(retryRender({ executor, userId: invitee, renderId: rFail.renderId })).rejects.toMatchObject({
      status: 409,
      code: 'RENDER_ALREADY_REFUNDED',
    })

    // Reaper timeout refund (use future `now` since renders_set_updated_at trigger resets updated_at on UPDATE)
    const rStale = await createRenderJob({
      executor,
      userId: invitee,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    const future = new Date(Date.now() + 120_000)
    const reaped = await runRenderReaper(executor, { timeoutSeconds: 60, now: future })
    expect(reaped.renderIds).toContain(rStale.renderId)
    expect((await reconcile(executor, invitee)).balance).toBe(1000)

    // Completed render triggers referral bonus once (+100 each)
    const rWin = await createRenderJob({
      executor,
      userId: invitee,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    await orchestrateRender({
      executor,
      renderId: rWin.renderId,
      provider: new MockSwapProvider({ durationMs: 0, skipR2: true }),
      pollIntervalMs: 0,
    })
    // Calling reward again is a no-op
    const secondCall = await applyReferralFirstRenderReward(executor, invitee, rWin.renderId)
    expect(secondCall.rewarded).toBe(false)
    expect((await reconcile(executor, inviter)).balance).toBe(100)
    expect((await reconcile(executor, invitee)).balance).toBe(900) // 1000 - 200 + 100

    // Crons run cleanly
    await runLedgerExpire(executor)
    const rec = await runReconcileDaily(executor)
    expect(rec.ok).toBe(true)

    // Deleting active render returns 409; finalizing failure is idempotent
    const rActive = await createRenderJob({
      executor,
      userId: invitee,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photo], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    await transitionRender(executor, { renderId: rActive.renderId, to: 'preprocessing' })
    await expect(deleteOrCancelRender({ executor, userId: invitee, renderId: rActive.renderId })).rejects.toMatchObject({ status: 409 })
    await finalizeRenderFailure({ executor, renderId: rActive.renderId, errorCode: 'test', errorMessage: 'test' })

    // HMAC webhook verification
    const secret = 'test-secret'
    const body = JSON.stringify({ jobId: 'abc', status: 'succeeded' })
    const sig = crypto.createHmac('sha256', secret).update(body).digest('hex')
    expect(verifyWebhookSignature(body, `sha256=${sig}`, secret)).toBe(true)
    expect(verifyWebhookSignature(body, 'sha256=deadbeef', secret)).toBe(false)
  })

  it.each([[9, 3.99, 0.02, 0, 0], [10, 0, 0.01, 0, 0],
    [9, 0, 0.01, 1, 0.012], [1, 3.98, 0.01, 1, 0.012], [0, 0, 0.51, 0, 0]])('blocks a quote beyond generation limits after %i calls',
    async (count, spend, next, priorCalls, priorUsd) => {
      const userId = await makeUser(db)
      const photoId = await makeReadyPhoto(db, userId)
      const { renderId } = await createRenderJob({ executor, userId, input: { source: 'scene',
        sceneSlug: 'soft-focus', durationSeconds: 5, quality: '720p', photoIds: [photoId],
        emailMeWhenReady: false, idempotencyKey: randomUUID() } })
      const key = randomUUID()
      await db.query(`insert into provider_calls(idempotency_key,render_id,provider,endpoint,shot,take,seconds,
        loras,request_hash,content_label,status,authorized_usd)
        select case when i=0 then $1 else $1||i::text end,$2,'spicyapi','generation',0,0,8,'[]','hash',
        'uncensored','pending',case when i=0 then null when i=1 then $4::numeric else 0 end
        from generate_series(0,$3::int) as i`, [key, renderId, count, spend])
      const hosted = liveBenchmark(executor, {} as R2Storage, { ...process.env, SPICYAPI_KEY: 'fixture',
        PEACH_BENCHMARK_RENDER_ID: renderId, PEACH_RESULT_HOSTS: 'assets.example', PEACH_BENCHMARK_USD: '5',
        PEACH_SWAP_RESERVE_USD: '0.50', PEACH_REVIEWED_MODELS: [SPICY_STILL, SPICY_VIDEO].join(','),
        PEACH_BENCHMARK_PRIOR_CALLS: String(priorCalls), PEACH_BENCHMARK_PRIOR_USD: String(priorUsd) })
      const fake = vi.fn().mockResolvedValue(Response.json({ code: 200, data: {
        quoteId: 'q', estimatedCost: String(next), maxCharge: String(next),
      } }))
      vi.stubGlobal('fetch', fake)
      try {
        await expect(hosted.adapters.spicyapi!(hosted.endpoints[0],
          { renderId, task: 'still', shot: 0, take: 0, seconds: 0, loras: [], assetKey: 'scene' }, key))
          .rejects.toThrow('budget')
        expect(fake).toHaveBeenCalledTimes(1)
      } finally { vi.unstubAllGlobals() }
    })

  it('exercises the eight-second staging worker through quote, copy, swap and full-frame review', async () => {
    const userId = await makeUser(db)
    const photo = await makeReadyPhoto(db, userId)
    const renderId = randomUUID(), grant = randomUUID()
    await db.query(`insert into consent(id,photo_id,scene_id,slot,owner_ref,evidence_ref,owner_18_verified_at,
      requester_18_verified_at,likeness_granted_at,explicit_granted_at,benchmark_granted_at,expires_at,purge_after)
      select $1,$2,id,'reference_1','fictional','fixture',now(),now(),now(),now(),now(),
      now()+interval '1 day',now()+interval '2 days' from scenes where slug='soft-focus'`, [grant, photo])
    await stageBenchmark(executor, renderId, grant)
    const root = 'renders/' + renderId + '/'
    const metadata = JSON.parse(readFileSync('templates/beta/beta-explicit-solo/5s/metadata.json', 'utf8'))
    metadata.width = 480
    metadata.height = 854
    metadata.frame_count = 193
    metadata.duration_seconds = 8
    metadata.shot_rules = { maxYawDegrees: 10, slowHeadMotion: true, handsClear: true, facesVisible: true }
    const sign = async ({ key }: { key: string }) => ({ url: 'https://private.example/' + key })
    const storage = {
      createPresignedGetUrl: sign, createPresignedPutUrl: sign,
      getBuffer: async () => Buffer.from(JSON.stringify(metadata)),
      putBuffer: async ({ key }: { key: string }) => { metadata.sourceKey = key; return { bytes: 5 } },
      head: async () => ({ exists: true, contentLength: 5 }),
    } as unknown as R2Storage
    const hosted = liveBenchmark(executor, storage, { ...process.env, SPICYAPI_KEY: 'test', SOGNI_API_KEY: 'test',
      PEACH_BENCHMARK_RENDER_ID: renderId, PEACH_RESULT_HOSTS: 'assets.example', PEACH_BENCHMARK_USD: '1',
      PEACH_SWAP_RESERVE_USD: '0.1', PEACH_REVIEWED_MODELS: [SPICY_STILL, SPICY_VIDEO, SOGNI_VIDEO].join(',') })
    expect(hosted.endpoints.map(e => e.model)).toEqual([SPICY_STILL, SPICY_VIDEO])
    expect(hosted.adapters.sogni).toBeUndefined()
    expect(hosted.adapters.runpod).toBeUndefined()
    const originalQuery = executor.query.bind(executor)
    const reviewer = vi.spyOn(executor, 'query').mockImplementation(async (sql, args) => {
      if (sql.startsWith('select decision from public.moderation_reviews')) return { rows: [{ decision: 'approved' }] }
      return originalQuery(sql, args)
    })
    const fake = vi.fn<typeof fetch>()
    for (const [taskId, type] of [['still', 'image/png'], ['video', 'video/mp4']]) {
      const response = (data: unknown) => Response.json({ code: 200, data })
      fake.mockResolvedValueOnce(response({ quoteId: 'q', estimatedCost: '0.20', maxCharge: '0.20' }))
        .mockResolvedValueOnce(response({ taskId }))
        .mockResolvedValueOnce(response({ taskId, state: 'succeeded', settled: true, cost: '0.18',
          output: { assets: [{ url: 'https://assets.example/file' }] } }))
        .mockResolvedValueOnce(new Response('bytes', { headers: { 'Content-Type': type } }))
    }
    vi.stubGlobal('fetch', fake)
    const clean1080Key = root + 'preview_480.mp4'
    const jobId = randomUUID()
    await db.query(`insert into moderation_reviews(render_id,decision,scores) values ($1,'approved',$2::jsonb)`,
      [renderId, JSON.stringify({ assetKey: clean1080Key, jobId, motion: 95, character: 95, scene: 95, lighting: 95, temporal: 95 })])
    const provider: SwapProvider = { name: 'runpod', submit: async () => ({ jobId }), poll: async () => ({
      status: 'succeeded', costUsd: 0.01,
      outputs: { preview720Key: root + 'preview_480.mp4', clean1080Key, posterKey: root + 'poster.jpg',
        bytes: { preview720: 5, clean1080: 5, poster: 5 } },
      frameMetrics: [Array.from({ length: 193 }, (_, index) => ({ index, arcfaceCosine: 0.9,
        runnerUpCosine: 0.1, flicker: 0, jitter: 0, seam: 0, skinDelta: 0, expressionRetention: 1 }))],
    }) }
    try {
      const review = configuredReview(executor, renderId, JSON.stringify({ similarity: 0.6, margin: 0.1, flicker: 1,
        jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 }))
      const result = await orchestrateRender({ executor, renderId, provider, hosted, review, r2: storage })
      const detail = (await db.query('select error_message from renders where id=$1', [renderId])).rows[0]
      expect(result.status, JSON.stringify(detail)).toBe('ready')
      expect((await db.query("select kind,width,height from render_outputs where render_id=$1 and kind<>'poster'", [renderId])).rows)
        .toEqual([{ kind: 'preview_480', width: 480, height: 854 }])
      expect(fake).toHaveBeenCalledTimes(8)
      expect(JSON.parse(String(fake.mock.calls[5][1]?.body)).input.duration_seconds).toBe(8)
      const report = await benchmarkSummary(executor, [renderId])
      expect(report).toMatchObject({ accepted: 1, unsettled: 1, knownUsd: 0.36, costPerAcceptedClipUsd: null })
      expect(report.calls[2].evidence).toHaveProperty('sampled.length', 10)
    } finally {
      reviewer.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('casts serialized JSONB string parameters through text for postgres.js compatibility', async () => {
    const bareJsonbParam = /\$\d+::jsonb\b/
    for (const relPath of [
      'lib/server/consent-api.ts',
      'lib/server/providers/benchmark.ts',
      'lib/server/renders/calls.ts',
      'lib/server/renders/orchestrator.ts',
      'lib/server/renders/quality.ts',
      'lib/server/renders/review.ts',
    ]) {
      const source = readFileSync(relPath, 'utf8')
      expect(source, `${relPath} must use ($N::text)::jsonb so postgres.js does not double-encode JSON strings`)
        .not.toMatch(bareJsonbParam)
    }
    expect(BENCHMARK_APPROVAL_TIMEOUT_MS.firstFrame).toBe(180_000)
    expect(BENCHMARK_APPROVAL_TIMEOUT_MS.preparedTemplate).toBe(600_000)
    expect(BENCHMARK_APPROVAL_TIMEOUT_MS.qualityReview).toBe(300_000)
  })
})
