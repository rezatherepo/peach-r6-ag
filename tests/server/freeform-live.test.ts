import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { grantPurchase, createPgliteExecutor, type SqlExecutor } from '@/lib/server/ledger'
import { enhancePrompt } from '@/lib/server/prompts/enhance'
import { createRenderJob } from '@/lib/server/renders/create'
import { selectFreeformModel } from '@/lib/server/renders/freeform'
import { orchestrateRender } from '@/lib/server/renders/orchestrator'
import { getRenderDetail } from '@/lib/server/renders/queries'
import type { SwapProvider } from '@/lib/server/providers/swap'

let pg: PGlite
let executor: SqlExecutor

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

async function applyMigrations() {
  const dir = path.resolve(process.cwd(), 'supabase/migrations')
  const files = (await fs.readdir(dir)).filter((f: string) => f.endsWith('.sql')).sort()
  for (const file of files) {
    const sql = await fs.readFile(path.join(dir, file), 'utf8')
    await pg.exec(sql)
  }
}

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SUPABASE_STUBS)
  await applyMigrations()
  executor = createPgliteExecutor(pg)
})

afterAll(async () => {
  await pg?.close()
})

const prevMock = process.env.PIPELINE_MOCK
const prevEndpoint = process.env.RUNPOD_ENDPOINT_ID
const prevFreeformLive = process.env.PEACH_ENABLE_FREEFORM_LIVE

afterEach(() => {
  process.env.PIPELINE_MOCK = prevMock
  process.env.RUNPOD_ENDPOINT_ID = prevEndpoint
  process.env.PEACH_ENABLE_FREEFORM_LIVE = prevFreeformLive
})

async function createUserWithPeaches(amount: number, plan: 'starter' | 'studio' = 'studio'): Promise<string> {
  const userId = randomUUID()
  await pg.query('insert into auth.users (id, email) values ($1, $2)', [userId, `${userId}@example.test`])
  await pg.query('update public.profiles set plan = $2 where id = $1', [userId, plan])
  await grantPurchase(executor, {
    userId,
    amount,
    label: 'Test pack',
    providerPaymentId: randomUUID(),
  })
  return userId
}

describe('Prompt Director & Freeform / Photo Still live pipeline', () => {
  it('enhances prompts cleanly with 9:16 framing within 500 chars', () => {
    const res = enhancePrompt({
      prompt: 'She pauses beside warm linen curtains...',
      kind: 'video',
      hasRefVideo: true,
      hasPhoto: true,
      mood: 'cinematic',
    })
    expect(res.targetAspectRatio).toBe('9:16')
    expect(res.enhanced.length).toBeLessThanOrEqual(500)
    expect(res.enhanced).toContain('9:16')
    expect(res.tips.length).toBeGreaterThanOrEqual(1)
  })

  it('selects optimal SpicyAPI flagship endpoints for freeform video, ref-video, and stills', () => {
    expect(
      selectFreeformModel({
        renderId: 'r1',
        source: 'photo',
        kind: 'photo',
        quality: '1080p',
        durationSeconds: 0,
        prompt: 'Portrait',
        assetKey: 'u/u1/p/face.webp',
      }).endpoint.model,
    ).toBe('bytedance/seedream-5.5/edit')

    expect(
      selectFreeformModel({
        renderId: 'r1b',
        source: 'photo',
        kind: 'photo',
        quality: '720p',
        durationSeconds: 0,
        prompt: 'Portrait without photo upload',
      }).endpoint.model,
    ).toBe('alibaba/z-image-turbo-lora/text-to-image')

    expect(
      selectFreeformModel({
        renderId: 'r2',
        source: 'freeform',
        kind: 'video',
        quality: '720p',
        durationSeconds: 5,
        prompt: 'Walk',
        referenceVideoKey: 'u/u1/ref/clip.mp4',
      }).endpoint.model,
    ).toBe('alibaba/wan-3.0/reference-to-video')

    expect(
      selectFreeformModel({
        renderId: 'r3',
        source: 'freeform',
        kind: 'video',
        quality: '1080p',
        durationSeconds: 8,
        prompt: 'Look',
      }).endpoint.model,
    ).toBe('bytedance/seedance-2.5-spicy/image-to-video')
  })

  it('unlocks live freeform video and photo still creation + orchestration when PEACH_ENABLE_FREEFORM_LIVE=true', async () => {
    const userId = await createUserWithPeaches(1000, 'studio')
    process.env.PIPELINE_MOCK = 'false'
    process.env.RUNPOD_ENDPOINT_ID = 'ep-live-test'
    process.env.PEACH_ENABLE_FREEFORM_LIVE = 'true'

    const refKey = `uploads/${userId}/${randomUUID()}/ref.mp4`
    const created = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'freeform',
        kind: 'video',
        prompt: 'Soft morning light by the window',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [],
        referenceVideoKey: refKey,
        referenceVideoDurationSeconds: 3,
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    expect(created.status).toBe('queued')

    const fakeProvider: SwapProvider = {
      name: 'runpod',
      submit: async () => ({ jobId: 'unused' }),
      poll: async () => ({ status: 'failed' }),
    }
    const orch = await orchestrateRender({
      executor,
      renderId: created.renderId,
      provider: fakeProvider,
      freeform: async ({ input }) => ({
        preview720Key: `renders/${input.renderId}/preview_720.mp4`,
        clean1080Key: `renders/${input.renderId}/clean_1080.mp4`,
        posterKey: `renders/${input.renderId}/poster.jpg`,
        bytes: { preview720: 1024, clean1080: 2048, poster: 512 },
        provider: 'spicyapi',
        callKey: `call-${input.renderId}`,
        costUsd: 0.42,
      }),
    })
    expect(orch.status).toBe('ready')

    const detail = await getRenderDetail({
      executor,
      userId,
      renderId: created.renderId,
      r2: { createPresignedGetUrl: async ({ bucket, key }) => ({ bucket, key, url: `https://signed.example/${key}`, expiresIn: 120 }) },
    })
    expect(detail.status).toBe('ready')
    expect(detail.outputs.some(o => o.kind === 'preview_720' && o.url?.includes('preview_720.mp4'))).toBe(true)

    // Still creation + JPG delivery
    const stillJob = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'photo',
        kind: 'photo',
        prompt: 'Warm editorial portrait',
        quality: '1080p',
        photoIds: [],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    const stillOrch = await orchestrateRender({
      executor,
      renderId: stillJob.renderId,
      provider: fakeProvider,
      freeform: async ({ input }) => ({
        preview720Key: `renders/${input.renderId}/preview_720.jpg`,
        clean1080Key: `renders/${input.renderId}/clean_1080.jpg`,
        posterKey: `renders/${input.renderId}/poster.jpg`,
        bytes: { preview720: 800, clean1080: 1600, poster: 800 },
        provider: 'spicyapi',
        callKey: `call-${input.renderId}`,
        costUsd: 0.02,
      }),
    })
    expect(stillOrch.status).toBe('ready')
    const stillDetail = await getRenderDetail({
      executor,
      userId,
      renderId: stillJob.renderId,
      r2: { createPresignedGetUrl: async ({ bucket, key }) => ({ bucket, key, url: `https://signed.example/${key}`, expiresIn: 120 }) },
    })
    expect(stillDetail.outputs.some(o => o.kind === 'clean_1080' && o.url?.includes('clean_1080.jpg'))).toBe(true)
  })

  it('still requires verified adult consent in public.consent when a user face photo is attached in Freeform live mode', async () => {
    const userId = await createUserWithPeaches(1000, 'studio')
    const photoId = randomUUID()
    await pg.query(
      `insert into public.photos (id, user_id, label, original_key, processed_key, status, face_count, quality_score, face_box, consent_confirmed_at)
       values ($1, $2, 'Test face', $3, $4, 'ready', 1, 0.9, '{"x":100,"y":100,"w":220,"h":220}'::jsonb, now())`,
      [photoId, userId, `u/${userId}/orig.jpg`, `u/${userId}/proc.webp`],
    )

    process.env.PIPELINE_MOCK = 'false'
    process.env.RUNPOD_ENDPOINT_ID = 'ep-live-test'
    process.env.PEACH_ENABLE_FREEFORM_LIVE = 'true'

    await expect(
      createRenderJob({
        executor,
        userId,
        input: {
          source: 'freeform',
          kind: 'video',
          prompt: 'Portrait with unverified face photo',
          durationSeconds: 5,
          quality: '720p',
          photoIds: [photoId],
          emailMeWhenReady: false,
          idempotencyKey: randomUUID(),
        },
      }),
    ).rejects.toMatchObject({ status: 403, code: 'CONSENT_REQUIRED' })
  })
})
