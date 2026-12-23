import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { buildCatalogSeedSql } from '@/lib/db/seed'
import type { Endpoint } from '@/lib/providers/hybrid'
import { createPgliteExecutor, type SqlExecutor } from '@/lib/server/ledger'
import { spicy, SPICY_VIDEO, type LiveConfig } from '@/lib/server/providers/live'
import { RealSwapProvider, type SwapJobInput, type SwapProvider } from '@/lib/server/providers/swap'
import { bindFaces } from '@/lib/server/renders/consent'
import { createRenderJob } from '@/lib/server/renders/create'
import { orchestrateRender } from '@/lib/server/renders/orchestrator'
import { reconcilePendingProviderCalls } from '@/lib/server/renders/recovery'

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
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
`

const MIGRATIONS = [
  'supabase/migrations/0001_init.sql',
  'supabase/migrations/0002_phase4_and_trio_inputs.sql',
  'supabase/migrations/0003_phase7_renders_templates_realtime.sql',
  'supabase/migrations/0004_provider_calls.sql',
  'supabase/migrations/0005_face_consent.sql',
  'supabase/migrations/0006_live_benchmark.sql',
  'supabase/migrations/0007_consent_lifecycle.sql',
  'supabase/migrations/0008_benchmark_delivery.sql',
  'supabase/migrations/0009_consent_lifecycle.sql',
  'supabase/migrations/0010_security_hardening.sql',
  'supabase/migrations/0011_render_crash_recovery.sql',
] as const

const noopSleep = async () => {}

const sampleSwapJob: SwapJobInput = {
  renderId: 'render-resilience-1',
  actorCount: 1,
  templateSlug: 'beta-explicit-solo',
  duration: '5s',
  templateVideoPath: 'templates/beta-explicit-solo/5s/video.mp4',
  metadataPath: 'templates/beta-explicit-solo/5s/metadata.json',
  maskPaths: ['templates/beta-explicit-solo/5s/masks/actor_1.mp4'],
  templateVideoUrl: 'https://r2.example/video',
  metadataUrl: 'https://r2.example/meta',
  maskUrls: ['https://r2.example/mask1'],
  audioUrl: null,
  photos: ['https://r2.example/photo1'],
  quality: '720p',
  outputs: {
    preview720Key: 'renders/render-resilience-1/preview_720.mp4',
    clean1080Key: 'renders/render-resilience-1/clean_1080.mp4',
    posterKey: 'renders/render-resilience-1/poster.jpg',
    preview720PutUrl: 'https://r2.example/put/720',
    clean1080PutUrl: 'https://r2.example/put/1080',
    posterPutUrl: 'https://r2.example/put/poster',
  },
}

describe('Gap #1 provider resilience (RealSwapProvider, orchestrator poll tolerance, SpicyAPI)', () => {
  describe('1) RealSwapProvider.submit', () => {
    it('retries 429 with Retry-After / backoff and returns jobId', async () => {
      const sleeps: number[] = []
      const fetchMock = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'Retry-After': '1' } }))
        .mockResolvedValueOnce(Response.json({ id: 'rp-job-429-ok' }))
      const provider = new RealSwapProvider({
        apiKey: 'k',
        endpointId: 'ep',
        fetch: fetchMock,
        retryBaseMs: 5,
        sleep: async ms => { sleeps.push(ms) },
      })

      const res = await provider.submit(sampleSwapJob)
      expect(res).toEqual({ jobId: 'rp-job-429-ok' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(sleeps).toEqual([1000])
    })

    it('throws without retry on 400, 503, and network errors (no ambiguous /run resubmission)', async () => {
      for (const mode of ['400', '503', 'network'] as const) {
        const fetchMock = vi.fn<typeof fetch>()
        if (mode === '400') fetchMock.mockResolvedValueOnce(new Response('bad request', { status: 400 }))
        if (mode === '503') fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
        if (mode === 'network') fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'))

        const provider = new RealSwapProvider({
          apiKey: 'k',
          endpointId: 'ep',
          fetch: fetchMock,
          retryBaseMs: 1,
          sleep: noopSleep,
        })

        await expect(provider.submit(sampleSwapJob)).rejects.toThrow()
        expect(fetchMock).toHaveBeenCalledTimes(1)
      }
    })
  })

  describe('2) RealSwapProvider.poll', () => {
    it('retries 502 and invalid JSON transiently, throws when exhausted, and maps terminal states accurately', async () => {
      // 502 then 200 IN_PROGRESS -> running, 2 calls
      const f1 = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
        .mockResolvedValueOnce(Response.json({ status: 'IN_PROGRESS' }))
      const p1 = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: f1, retryBaseMs: 1, sleep: noopSleep })
      expect(await p1.poll('job-1')).toEqual({ status: 'running' })
      expect(f1).toHaveBeenCalledTimes(2)

      // Always 502 -> retries 2x (3 calls total) then throws 'Runpod status transient (502)'
      const f2 = vi.fn<typeof fetch>().mockImplementation(async () => new Response('bad gateway', { status: 502 }))
      const p2 = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: f2, retryBaseMs: 1, sleep: noopSleep })
      await expect(p2.poll('job-2')).rejects.toThrow('Runpod status transient (502)')
      expect(f2).toHaveBeenCalledTimes(3)

      // 404 -> terminal failed without retry
      const f3 = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('not found', { status: 404 }))
      const p3 = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: f3, retryBaseMs: 1, sleep: noopSleep })
      expect(await p3.poll('job-3')).toEqual({ status: 'failed', error: 'Runpod job not found (404)' })
      expect(f3).toHaveBeenCalledTimes(1)

      // FAILED / CANCELLED / TIMED_OUT -> terminal failed
      for (const state of ['FAILED', 'CANCELLED', 'TIMED_OUT'] as const) {
        const fs = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: state }))
        const ps = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: fs, retryBaseMs: 1, sleep: noopSleep })
        expect(await ps.poll(`job-${state}`)).toEqual({ status: 'failed', error: `Runpod job ${state}` })
        expect(fs).toHaveBeenCalledTimes(1)
      }

      // Invalid JSON then valid COMPLETED -> succeeds
      const f4 = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('not-json{{{', { status: 200 }))
        .mockResolvedValueOnce(
          Response.json({
            status: 'COMPLETED',
            output: {
              disclosure: 'AI-generated',
              preview_720_key: 'renders/r/preview_720.mp4',
              clean_1080_key: 'renders/r/clean_1080.mp4',
              poster_key: 'renders/r/poster.jpg',
              output_bytes: { preview_720: 100, clean_1080: 200, poster: 50 },
              cost_usd: 0.04,
            },
          }),
        )
      const p4 = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: f4, retryBaseMs: 1, sleep: noopSleep })
      expect(await p4.poll('job-4')).toMatchObject({ status: 'succeeded', costUsd: 0.04 })
      expect(f4).toHaveBeenCalledTimes(2)

      // 401 -> throws immediately with 1 call
      const f5 = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      const p5 = new RealSwapProvider({ apiKey: 'k', endpointId: 'ep', fetch: f5, retryBaseMs: 1, sleep: noopSleep })
      await expect(p5.poll('job-5')).rejects.toThrow('Runpod status unauthorized (401)')
      expect(f5).toHaveBeenCalledTimes(1)
    })
  })

  describe('3) Orchestrator poll tolerance + Gap #7 reconciliation handoff', () => {
    let db: PGlite
    let executor: SqlExecutor

    beforeAll(async () => {
      db = new PGlite()
      await db.exec(SUPABASE_STUBS)
      for (const file of MIGRATIONS) {
        await db.exec(readFileSync(file, 'utf8'))
        if (file.endsWith('0004_provider_calls.sql')) {
          await db.exec(buildCatalogSeedSql())
        }
      }
      executor = createPgliteExecutor(db)
    }, 45_000)

    afterAll(async () => {
      await db.close()
    })

    async function setupRender() {
      const userId = randomUUID()
      await db.query('insert into auth.users (id, email) values ($1, $2)', [userId, `res-${userId.slice(0, 8)}@example.test`])
      const photoId = randomUUID()
      await db.query(
        `insert into public.photos
          (id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes, status, face_count, quality_score, face_box, consent_confirmed_at)
         values ($1, $2, 'Ref', $3, $4, $5, 'image/webp', 1024, 1536, 50000, 'ready', 1, 0.95, '{"x":200,"y":200,"w":400,"h":450}'::jsonb, now())`,
        [photoId, userId, `u/${userId}/p/${photoId}/orig.jpg`, `u/${userId}/p/${photoId}/proc.webp`, `u/${userId}/p/${photoId}/thumb.webp`],
      )
      const consentId = randomUUID()
      await db.query(
        `insert into public.consent
          (id, photo_id, scene_id, slot, owner_ref, evidence_ref, verification_method,
           owner_18_verified_at, requester_18_verified_at, likeness_granted_at, explicit_granted_at,
           expires_at, purge_after)
         select $1, $2, id, 'reference_1', 'test:owner', $3, 'owner_attested_synthetic',
                now(), now(), now(), now(), now() + interval '30 days', now() + interval '37 days'
         from public.scenes where slug = 'soft-focus'`,
        [consentId, photoId, `r2://peach-uploads-dev/vault/test/${consentId}.json`],
      )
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
      await executor.transaction(tx => bindFaces(tx, renderId))
      return { userId, photoId, renderId }
    }

    const metaBuf = readFileSync('templates/beta/beta-explicit-solo/5s/metadata.json')
    function makeFakeR2(renderId: string) {
      const previewKey = `renders/${renderId}/preview_720.mp4`
      const cleanKey = `renders/${renderId}/clean_1080.mp4`
      const posterKey = `renders/${renderId}/poster.jpg`
      return {
        previewKey,
        cleanKey,
        posterKey,
        r2: {
          createPresignedGetUrl: async ({ key }: { key: string }) => ({ url: `https://r2.local/${key}`, bucket: 'b', key, expiresIn: 1800 }),
          createPresignedPutUrl: async ({ key }: { key: string }) => ({ url: `https://r2.local/${key}`, bucket: 'b', key, expiresIn: 1800 }),
          getBuffer: async ({ key }: { key: string }) => (key.endsWith('metadata.json') ? metaBuf : Buffer.alloc(0)),
          head: async ({ key }: { key: string }) => ({
            exists: true,
            contentLength: key === previewKey ? 1000 : key === cleanKey ? 2000 : 500,
          }),
        },
      }
    }

    function makePassingReview(photoId: string) {
      const sampleMetrics = [
        Array.from({ length: 121 }, (_, index) => ({
          index,
          referenceId: photoId,
          arcfaceCosine: 0.82,
          runnerUpCosine: 0.25,
          flicker: 0.01,
          jitter: 0.002,
          seam: 0.01,
          skinDelta: 0.01,
          expressionRetention: 0.9,
        })),
      ]
      return {
        limits: { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 },
        inspect: vi.fn(async () => ({ score: 92, slots: sampleMetrics })),
      }
    }

    it('survives 2 transient poll throws then running -> succeeded and settles 1 call as success', async () => {
      const { photoId, renderId } = await setupRender()
      const { previewKey, cleanKey, posterKey, r2 } = makeFakeR2(renderId)

      const submit = vi.fn(async () => ({ jobId: 'rp-transient-recover-1' }))
      const poll = vi.fn()
        .mockRejectedValueOnce(new Error('Runpod status transient (502)'))
        .mockRejectedValueOnce(new Error('Runpod status transient (503)'))
        .mockResolvedValueOnce({ status: 'running' as const })
        .mockResolvedValueOnce({
          status: 'succeeded' as const,
          costUsd: 0.04,
          outputs: {
            preview720Key: previewKey,
            clean1080Key: cleanKey,
            posterKey,
            bytes: { preview720: 1000, clean1080: 2000, poster: 500 },
          },
        })
      const provider: SwapProvider = { name: 'runpod', submit, poll }

      const res = await orchestrateRender({
        executor,
        renderId,
        provider,
        review: makePassingReview(photoId),
        r2,
        pollIntervalMs: 0,
      })

      expect(res.status).toBe('ready')
      expect(submit).toHaveBeenCalledTimes(1)
      expect(poll).toHaveBeenCalledTimes(4)
      const calls = (
        await db.query<{ status: string; external_id: string | null; raw_asset: string | null }>(
          'select status, external_id, raw_asset from public.provider_calls where render_id = $1',
          [renderId],
        )
      ).rows
      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({ status: 'success', external_id: 'rp-transient-recover-1', raw_asset: cleanKey })
    })

    it('fails with ORCHESTRATION_ERROR when poll throws exceed limit, leaves call pending with external_id, and Gap #7 reconciles it', async () => {
      const prevLimit = process.env.PIPELINE_POLL_ERROR_LIMIT
      process.env.PIPELINE_POLL_ERROR_LIMIT = '3'
      try {
        const { photoId, renderId } = await setupRender()
        const { r2 } = makeFakeR2(renderId)

        const submit = vi.fn(async () => ({ jobId: 'rp-always-throw-1' }))
        const poll = vi.fn().mockRejectedValue(new Error('Runpod status transient (502)'))
        const provider: SwapProvider = { name: 'runpod', submit, poll }

        const res = await orchestrateRender({
          executor,
          renderId,
          provider,
          review: makePassingReview(photoId),
          r2,
          pollIntervalMs: 0,
        })

        expect(res.status).toBe('failed')
        expect(submit).toHaveBeenCalledTimes(1)
        expect(poll).toHaveBeenCalledTimes(3)

        const renderRow = (await db.query<{ status: string; error_code: string | null }>('select status, error_code from public.renders where id = $1', [renderId])).rows[0]
        expect(renderRow).toEqual({ status: 'failed', error_code: 'ORCHESTRATION_ERROR' })

        const pendingBefore = (
          await db.query<{ status: string; external_id: string | null }>(
            'select status, external_id from public.provider_calls where render_id = $1',
            [renderId],
          )
        ).rows
        expect(pendingBefore).toEqual([{ status: 'pending', external_id: 'rp-always-throw-1' }])

        // Gap #7 reconciler later observes completed remote job -> settles success without a second submit
        const rec = await reconcilePendingProviderCalls(executor, {
          renderId,
          provider: {
            name: 'runpod',
            poll: vi.fn(async () => ({ status: 'succeeded' as const, costUsd: 0.045 })),
          },
        })
        expect(rec.unresolved).toEqual([])
        expect(rec.settled).toHaveLength(1)
        expect(rec.settled[0]).toMatchObject({ external_id: 'rp-always-throw-1', status: 'success', cost_usd: 0.045 })
        expect(submit).toHaveBeenCalledTimes(1)
      } finally {
        if (prevLimit === undefined) delete process.env.PIPELINE_POLL_ERROR_LIMIT
        else process.env.PIPELINE_POLL_ERROR_LIMIT = prevLimit
      }
    })
  })

  describe('4) SpicyAPI transport retries & Idempotency-Key preservation', () => {
    const endpoint: Endpoint = {
      provider: 'spicyapi',
      task: 'video',
      tier: 'value',
      model: SPICY_VIDEO,
      verified: true,
      content_label: 'uncensored',
    }
    const req = {
      renderId: 'render',
      task: 'video' as const,
      shot: 0,
      take: 0 as const,
      seconds: 8,
      loras: [],
      assetKey: 'renders/render/raw/approved.png',
    }
    const source = 'https://results.example/output'
    const okEnv = (data: unknown) => Response.json({ code: 200, data })
    const makeCfg = (fetchMock: typeof fetch): LiveConfig => ({
      hosts: ['results.example'],
      authorize: vi.fn().mockResolvedValue(undefined),
      accepted: vi.fn().mockResolvedValue(undefined),
      fetch: fetchMock,
      retryBaseMs: 0,
      sleep: noopSleep,
      storage: {
        createPresignedGetUrl: vi.fn().mockResolvedValue({ url: 'https://private.example/frame' }),
        getBuffer: vi.fn().mockResolvedValue(Buffer.from('frame')),
        putBuffer: vi.fn().mockResolvedValue({ bytes: 5 }),
      },
    })

    it('retries quote 503, createTask 429 (same Idempotency-Key, 1 authorize), recordInfo 502, and result download 503', async () => {
      const fetchMock = vi.fn<typeof fetch>()
        // quote: 503 -> 200
        .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
        .mockResolvedValueOnce(okEnv({ quoteId: 'q1', estimatedCost: '0.20', maxCharge: '0.25' }))
        // createTask: 429 -> 200
        .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
        .mockResolvedValueOnce(okEnv({ taskId: 'task-1' }))
        // recordInfo: 502 -> 200
        .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
        .mockResolvedValueOnce(
          okEnv({ taskId: 'task-1', settled: true, state: 'succeeded', cost: '0.20', output: { assets: [{ url: source }] } }),
        )
        // keep download: 503 -> 200
        .mockResolvedValueOnce(new Response('cdn blip', { status: 503 }))
        .mockResolvedValueOnce(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }))

      const cfg = makeCfg(fetchMock)
      const result = await spicy(cfg, 'secret-key')(endpoint, req, 'idem-key-1')
      expect(result).toMatchObject({ status: 'success', costUsd: 0.2 })
      expect(fetchMock).toHaveBeenCalledTimes(8)
      expect(cfg.authorize).toHaveBeenCalledTimes(1)
      expect(cfg.accepted).toHaveBeenCalledWith('idem-key-1', 'task-1')

      // createTask attempts (calls index 2 and 3) carried the identical Idempotency-Key header
      const hdr2 = fetchMock.mock.calls[2][1]?.headers as Record<string, string>
      const hdr3 = fetchMock.mock.calls[3][1]?.headers as Record<string, string>
      expect(hdr2['Idempotency-Key']).toBeTruthy()
      expect(hdr3['Idempotency-Key']).toBe(hdr2['Idempotency-Key'])
    })

    it('does not retry quote 400 or result download 404', async () => {
      const f400 = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('bad', { status: 400 }))
      await expect(spicy(makeCfg(f400), 'k')(endpoint, req, 'k1')).rejects.toThrow('SpicyAPI request failed: 400')
      expect(f400).toHaveBeenCalledTimes(1)

      const f404 = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(okEnv({ quoteId: 'q2', estimatedCost: '0.20', maxCharge: '0.25' }))
        .mockResolvedValueOnce(okEnv({ taskId: 'task-2' }))
        .mockResolvedValueOnce(
          okEnv({ taskId: 'task-2', settled: true, state: 'succeeded', cost: '0.20', output: { assets: [{ url: source }] } }),
        )
        .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      await expect(spicy(makeCfg(f404), 'k')(endpoint, req, 'k2')).rejects.toThrow('Unexpected result media')
      expect(f404).toHaveBeenCalledTimes(4)
    })
  })
})
