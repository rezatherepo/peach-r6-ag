import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { buildCatalogSeedSql } from '@/lib/db/seed'
import { createPgliteExecutor, grantPurchase, type SqlExecutor } from '@/lib/server/ledger'
import {
  RealSwapProvider,
  buildRunpodSubmitPayload,
  getPollBudget,
  lockedSwapDefaultsForActors,
  PRESIGN_WORKER_TTL_SECONDS,
} from '@/lib/server/providers/swap'
import { createRenderJob } from '@/lib/server/renders/create'
import { runRenderReaper } from '@/lib/server/renders/crons'
import { transitionRender } from '@/lib/server/renders/state-machine'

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

describe('Provider contract v2 & timeout safety', () => {
  let db: PGlite
  let executor: SqlExecutor

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(sql0003)
    await db.exec(buildCatalogSeedSql())
    executor = createPgliteExecutor(db)
  }, 30_000)

  afterAll(async () => {
    await db.close()
  })

  it('builds exact v2 Runpod payload with presigned GET inputs & PUT outputs and locked defaults', () => {
    expect(PRESIGN_WORKER_TTL_SECONDS).toBeGreaterThanOrEqual(1800)
    expect(lockedSwapDefaultsForActors(1).mode).toBe('mask_crop')
    expect(lockedSwapDefaultsForActors(2).mode).toBe('mask_first')
    expect(lockedSwapDefaultsForActors(3).mode).toBe('mask_first')

    const job = {
      actorCount: 2,
      renderId: 'r-123',
      templateSlug: 'beta-duo',
      duration: '5s' as const,
      templateVideoPath: 'templates/beta-duo/5s/video.mp4',
      metadataPath: 'templates/beta-duo/5s/metadata.json',
      maskPaths: ['templates/beta-duo/5s/masks/actor_1.mp4', 'templates/beta-duo/5s/masks/actor_2.mp4'],
      templateVideoUrl: 'https://r2.example/get/video',
      metadataUrl: 'https://r2.example/get/meta',
      maskUrls: ['https://r2.example/get/m1', 'https://r2.example/get/m2'],
      audioUrl: null,
      photos: ['https://r2.example/get/p1', 'https://r2.example/get/p2'],
      quality: '720p' as const,
      outputs: {
        preview720Key: 'renders/r-123/preview_720.mp4',
        clean1080Key: 'renders/r-123/clean_1080.mp4',
        posterKey: 'renders/r-123/poster.jpg',
        preview720PutUrl: 'https://r2.example/put/720',
        clean1080PutUrl: 'https://r2.example/put/1080',
        posterPutUrl: 'https://r2.example/put/poster',
      },
    }
    for (const photos of [job.photos.slice(1), [...job.photos, 'third']]) {
      expect(() => buildRunpodSubmitPayload({ ...job, photos })).toThrow(/count/)
    }
    const payload = buildRunpodSubmitPayload(job)
    expect(payload.input.contract_version).toBe(2)
    expect(payload.input.produce_both_masters).toBe(true)
    expect(payload.input.upscale_path).toBe('path_e_real_esrgan_x2')
    expect(payload.input.swap_defaults).toEqual({
      mode: 'mask_first',
      variant: 'hyperswap_1c_256',
      pixel_boost: '512x512',
      photos_per_actor: 1,
    })
    expect(payload.input.output_put_urls).toEqual({
      preview_720: 'https://r2.example/put/720',
      clean_1080: 'https://r2.example/put/1080',
      poster: 'https://r2.example/put/poster',
    })
    expect(payload.input.mask_urls).toHaveLength(2)
  })

  it('fails incomplete completions and budgets a bounded poll window', async () => {
    const provider = new RealSwapProvider({ apiKey: 'test', endpointId: 'test' })
    try {
      vi.stubEnv('PIPELINE_POLL_MS', undefined)
      vi.stubEnv('PIPELINE_MAX_POLLS', undefined)
      expect(getPollBudget('runpod')).toEqual({ maxPolls: 360, pollIntervalMs: 3000, totalTimeoutSeconds: 1200 })
      const keys = { preview_720_key: 'p', clean_1080_key: 'c', poster_key: 'x' }
      for (const k of Object.keys(keys)) {
        vi.stubGlobal('fetch', async () => Response.json({ status: 'COMPLETED', output: { ...keys, [k]: ' ' } }))
        expect((await provider.poll('fixture')).status).toBe('failed')
      }
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it('reaper respects healthy in-progress runpod render within poll budget and fails genuinely stuck one', async () => {
    const budget = getPollBudget('runpod')
    expect(budget.pollIntervalMs).toBeGreaterThanOrEqual(500)
    expect(budget.maxPolls).toBeGreaterThanOrEqual(1)
    expect(budget.totalTimeoutSeconds).toBeGreaterThan(Math.ceil((budget.pollIntervalMs * budget.maxPolls) / 1000))

    const u = randomUUID()
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [u, `${u}@example.test`])
    await db.query(`update public.profiles set plan = 'studio', free_trial_used = true where id = $1`, [u])
    await grantPurchase(executor, { userId: u, amount: 1000, label: 'pack', providerPaymentId: `pay-${randomUUID()}` })

    const photoId = randomUUID()
    await db.query(
      `insert into public.photos (id, user_id, label, original_key, processed_key, status, face_count, quality_score, face_box, consent_confirmed_at)
       values ($1, $2, 'p', $3, $4, 'ready', 1, 0.9, ($5::text)::jsonb, now())`,
      [photoId, u, `uploads/${u}/${photoId}/o.jpg`, `uploads/${u}/${photoId}/p.webp`, JSON.stringify({ x: 10, y: 10, w: 200, h: 200 })],
    )

    const rHealthy = await createRenderJob({
      executor,
      userId: u,
      input: { source: 'scene', sceneSlug: 'soft-focus', quality: '720p', durationSeconds: 5, photoIds: [photoId], emailMeWhenReady: true, idempotencyKey: `idem-${randomUUID()}` },
    })
    await transitionRender(executor, { renderId: rHealthy.renderId, to: 'preprocessing' })
    await transitionRender(executor, {
      renderId: rHealthy.renderId,
      to: 'rendering',
      provider: 'runpod',
      providerJobId: 'rp-job-1',
    })

    // Inside default reaper budget (e.g. 5 min later): MUST NOT reap healthy in-progress render
    const fiveMinLater = new Date(Date.now() + 300_000)
    const notReaped = await runRenderReaper(executor, { now: fiveMinLater })
    expect(notReaped.renderIds).not.toContain(rHealthy.renderId)

    // Past the full poll + buffer timeout (e.g. 30 min later): MUST reap and refund
    const thirtyMinLater = new Date(Date.now() + 1800_000)
    const reaped = await runRenderReaper(executor, { now: thirtyMinLater })
    expect(reaped.renderIds).toContain(rHealthy.renderId)
  })
})
