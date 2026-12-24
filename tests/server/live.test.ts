import { fallback, fallbackModel } from '@/lib/server/providers/fallback'
import type { R2Storage } from '@/lib/storage/r2'
import { expect, it, vi } from 'vitest'
import {
  BENCHMARK_MOTION_PROMPT,
  BENCHMARK_PORTRAIT_PROMPT,
  sogni,
  spicy,
  SPICY_HEAD_SWAP_V2,
  SPICY_SEEDANCE25_SPICY,
  SPICY_SEEDREAM55_EDIT,
  SPICY_SEEDREAM55_T2I,
  SPICY_STILL,
  SPICY_TOPAZ_INTERP,
  SPICY_VIDEO,
  SPICY_WAN3_REF_VIDEO,
  SPICY_WAN3_VIDEO,
  SOGNI_VIDEO,
  type LiveConfig,
} from '@/lib/server/providers/live'
import { routeHosted, type Endpoint } from '@/lib/providers/hybrid'

const endpoint: Endpoint = { provider: 'spicyapi', task: 'video', tier: 'value', model: SPICY_VIDEO, verified: true, content_label: 'uncensored' }
const request = { renderId: 'render', task: 'video' as const, shot: 0, take: 0 as const, seconds: 8, loras: [], assetKey: 'renders/render/raw/approved.png' }
const source = 'https://results.example/output'
function config() {
  const response = (data: unknown) => Response.json({ code: 200, data })
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(response({ quoteId: 'q', estimatedCost: '0.48', maxCharge: '0.48' }))
    .mockResolvedValueOnce(response({ taskId: 'job' }))
    .mockResolvedValueOnce(response({ taskId: 'job', settled: true, state: 'succeeded', cost: '0.43',
      output: { assets: [{ url: source }] } }))
    .mockResolvedValueOnce(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }))
  return { hosts: ['results.example'], authorize: vi.fn(), accepted: vi.fn(), fetch: send,
    storage: { createPresignedGetUrl: vi.fn().mockResolvedValue({ url: 'https://private.example/frame' }),
      getBuffer: vi.fn().mockResolvedValue(Buffer.from('frame')), putBuffer: vi.fn().mockResolvedValue({ bytes: 5 }) },
  } satisfies LiveConfig
}
it('quotes before creating a single eight-second task, journals its ID and copies only a settled result', async () => {
  const c = config()
  const result = await spicy(c, 'test')(endpoint, request, 'key')
  expect(result).toMatchObject({ status: 'success', costUsd: 0.43, rawAsset: expect.stringMatching(/^renders\/render\/raw\//) })
  expect(c.authorize).toHaveBeenCalledWith('key', 0.48)
  expect(c.accepted).toHaveBeenCalledWith('key', 'job')
  const payload = c.fetch.mock.calls[1][1]
  expect(JSON.parse(String(payload?.body))).toMatchObject({ quoteId: 'q', expectedCost: '0.48',
    input: { duration_seconds: 8, image_url: 'https://private.example/frame' } })
  expect(payload?.headers).toHaveProperty('Idempotency-Key')
  expect(c.fetch).toHaveBeenCalledTimes(4)
})
it('stops before still creation when the ceiling is exceeded', async () => {
  const c = config()
  c.authorize.mockRejectedValueOnce(Error('budget'))
  await expect(spicy(c, 'test')({ ...endpoint, task: 'still', model: SPICY_STILL },
    { ...request, task: 'still', seconds: 0 }, 'key')).rejects.toThrow('budget')
  expect(c.fetch).toHaveBeenCalledTimes(1)
})
it('uses the value route first and never falls through a charged failure', async () => {
  const quality = { ...endpoint, provider: 'sogni' as const, model: SOGNI_VIDEO, tier: 'quality' as const }
  const fallback = vi.fn()
  await expect(routeHosted(request, [quality, endpoint], {
    spicyapi: async () => ({ status: 'failed', costUsd: 0.4 }), sogni: fallback,
  }, true)).rejects.toThrow('Charged')
  expect(fallback).not.toHaveBeenCalled()
})
it('uses Sogni project actual cost and disposes the socket', async () => {
  const c = config()
  c.fetch.mockReset().mockResolvedValueOnce(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }))
  const client = { dispose: vi.fn(), projects: {
    estimateVideoCost: vi.fn().mockResolvedValue({ usd: '1.28' }),
    create: vi.fn().mockResolvedValue({ id: 's', waitForCompletion: async () => [source] }),
    get: vi.fn().mockResolvedValue({ id: 's', reason: 'allJobsCompleted', costActual: { costInUSD: '1.20' } }),
  } }
  const send = sogni(c, 'test', vi.fn().mockResolvedValue(client))
  expect(await send({ ...endpoint, model: SOGNI_VIDEO, provider: 'sogni' }, request, 'key')).toMatchObject({ costUsd: 1.2 })
  expect(client.projects.create).toHaveBeenCalledWith(expect.objectContaining({ numberOfMedia: 1, duration: 8, modelId: SOGNI_VIDEO }))
  expect(client.dispose).toHaveBeenCalledOnce()
})

it('uses the isolated generation endpoint last and leaves its invoice unknown', async () => {
  const c = config()
  let target = ''
  const storage = { ...c.storage,
    createPresignedPutUrl: async ({ key }: { key: string }) => { target = key; return { url: 'https://private.example/put' } },
    head: vi.fn().mockResolvedValue({ exists: true, contentLength: 1000 }),
  }
  c.fetch.mockReset().mockResolvedValueOnce(Response.json({ id: 'g' })).mockImplementationOnce(async () =>
    Response.json({ id: 'g', status: 'COMPLETED', output: { ok: true, outputKey: target } }))
  const runpod = fallback(c, storage as unknown as R2Storage, 'key', 'generation', 0.2)
  const routes: Endpoint[] = [{ ...endpoint, provider: 'runpod', tier: 'premium', model: fallbackModel },
    { ...endpoint, provider: 'sogni', tier: 'quality', model: SOGNI_VIDEO }, endpoint]
  const attempts: string[] = []
  const response = await routeHosted(request, routes, { runpod,
    sogni: async () => { attempts.push('quality'); return { status: 'failed', costUsd: 0 } },
    spicyapi: async () => { attempts.push('value'); return { status: 'refused', costUsd: 0 } },
  }, true)
  expect(attempts).toEqual(['value', 'quality'])
  expect(response.result.costUsd).toBeUndefined()
  expect(response.result.rawAsset).toBe(target)
  expect(c.fetch.mock.calls[0][0]).toBe('https://api.runpod.ai/v2/generation/run')
  expect(c.accepted).toHaveBeenCalledWith(expect.any(String), 'g')
})

it('distinguishes charged refusals from free rejections', async () => {
  for (const cost of ['0.00', '0.05']) {
    const c = config()
    const reply = (data: unknown) => Response.json({ code: 200, data })
    c.fetch.mockReset()
      .mockResolvedValueOnce(reply({ quoteId: 'q', estimatedCost: '0.05', maxCharge: '0.05' }))
      .mockResolvedValueOnce(reply({ taskId: 'job' }))
      .mockResolvedValueOnce(reply({ taskId: 'job', settled: true, state: 'failed', errorCode: 'content_rejected', cost }))
    const result = await spicy(c, 'test')(endpoint, request, 'key')
    expect(result).toEqual(cost === '0.00' ? { status: 'refused', costUsd: 0 }
      : { status: 'failed', chargedRefusal: true, costUsd: 0.05 })
    expect(c.storage.putBuffer).not.toHaveBeenCalled()
  }
})

it('requests a tight adult woman close-up without invoking hands tokens for benchmark still and motion', () => {
  expect(BENCHMARK_PORTRAIT_PROMPT).toMatch(/32-year-old adult woman/i)
  expect(BENCHMARK_PORTRAIT_PROMPT).toMatch(/fully clothed/i)
  expect(BENCHMARK_PORTRAIT_PROMPT).toMatch(/head-and-shoulders/i)
  expect(BENCHMARK_PORTRAIT_PROMPT).toMatch(/collar and scarf at the bottom edge/i)
  expect(BENCHMARK_PORTRAIT_PROMPT).not.toMatch(/\bhands?\b/i)
  expect(BENCHMARK_MOTION_PROMPT).toMatch(/woman/i)
  expect(BENCHMARK_MOTION_PROMPT).toMatch(/slow natural head motion/i)
  expect(BENCHMARK_MOTION_PROMPT).not.toMatch(/\bhands?\b/i)
})

it('supports flagship SpicyAPI Wan 3.0, Seedance 2.5 Spicy, Wan 2.2 LoRA, and Seedream 5.5 payloads when benchmarkOnly=false', async () => {
  const baseCfg = config()
  const flagshipCfg = {
    ...baseCfg,
    storage: {
      ...baseCfg.storage,
      putBuffer: vi.fn(async ({ bucket, key, body }: { bucket: string; key: string; body: Uint8Array | Buffer }) => ({
        bucket,
        key,
        bytes: Buffer.isBuffer(body) ? body.byteLength : body.byteLength,
      })),
    },
  }
  const send = spicy(
    {
      ...flagshipCfg,
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q1', estimatedCost: '0.45', maxCharge: '0.45' } }))
        .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'wan3-job' } }))
        .mockResolvedValueOnce(
          Response.json({
            code: 200,
            data: { taskId: 'wan3-job', settled: true, state: 'succeeded', cost: '0.45', output: { assets: [{ url: source }] } },
          }),
        )
        .mockResolvedValueOnce(new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } })),
    },
    'spicy-key',
    { benchmarkOnly: false },
  )

  const resWan3 = await send(
    { ...endpoint, tier: 'quality', model: SPICY_WAN3_VIDEO },
    {
      renderId: 'render',
      task: 'video',
      shot: 0,
      take: 0,
      seconds: 5,
      loras: [],
      assetKey: 'u/user-1/p/photo.webp',
      prompt: 'She turns toward soft morning light.',
      quality: '720p',
      aspectRatio: '9:16',
      generateAudio: true,
    },
    'k-wan3',
  )
  expect(resWan3).toMatchObject({ status: 'success', costUsd: 0.45 })

  const mockFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q2', estimatedCost: '0.35', maxCharge: '0.35' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'ref-job' } }))
    .mockResolvedValueOnce(
      Response.json({
        code: 200,
        data: { taskId: 'ref-job', settled: true, state: 'succeeded', cost: '0.35', output: { assets: [{ url: source }] } },
      }),
    )
    .mockResolvedValueOnce(new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q3', estimatedCost: '0.02', maxCharge: '0.02' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'still-job' } }))
    .mockResolvedValueOnce(
      Response.json({
        code: 200,
        data: { taskId: 'still-job', settled: true, state: 'succeeded', cost: '0.02', output: { assets: [{ url: source }] } },
      }),
    )
    .mockResolvedValueOnce(new Response('webp', { headers: { 'Content-Type': 'image/webp' } }))

  const send2 = spicy({ ...flagshipCfg, fetch: mockFetch }, 'spicy-key', { benchmarkOnly: false })

  await send2(
    { ...endpoint, tier: 'quality', model: SPICY_WAN3_REF_VIDEO },
    {
      renderId: 'render',
      task: 'video',
      shot: 0,
      take: 0,
      seconds: 5,
      loras: [],
      assetKey: 'u/user-1/p/photo.webp',
      referenceVideoKey: 'u/user-1/ref/motion.mp4',
      prompt: 'Match motion from Video 1',
      quality: '720p',
    },
    'k-ref',
  )
  const refCreatePayload = JSON.parse(String(mockFetch.mock.calls[1][1]?.body))
  expect(refCreatePayload.model).toBe(SPICY_WAN3_REF_VIDEO)
  expect(refCreatePayload.input).toMatchObject({
    resolution: '720p',
    enable_prompt_expansion: false,
    reference_image_urls: ['https://private.example/frame'],
    reference_video_urls: ['https://private.example/frame'],
  })

  const resStill = await send2(
    { ...endpoint, task: 'still', tier: 'quality', model: SPICY_SEEDREAM55_EDIT },
    {
      renderId: 'render',
      task: 'still',
      shot: 0,
      take: 0,
      seconds: 0,
      loras: [],
      assetKey: 'u/user-1/p/photo.webp',
      prompt: 'Editorial portrait in golden hour light',
    },
    'k-still',
  )
  expect(resStill).toMatchObject({ status: 'success', costUsd: 0.02 })
  expect(JSON.parse(String(mockFetch.mock.calls[5][1]?.body))).toMatchObject({
    model: SPICY_SEEDREAM55_EDIT,
    input: { image_urls: ['https://private.example/frame'] },
  })

  // Confirm Seedance 2.5 Spicy model constant matches SpicyAPI spec
  expect(SPICY_SEEDANCE25_SPICY).toBe('bytedance/seedance-2.5-spicy/image-to-video')

  // Confirm Mode B Head-Swap v2, Topaz 48fps interpolation, and Seedream 5.5 T2I payloads
  const mockFetchModeB = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q4', estimatedCost: '0.50', maxCharge: '0.50' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'hs-job' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'hs-job', settled: true, state: 'succeeded', cost: '0.50', output: { assets: [{ url: source }] } } }))
    .mockResolvedValueOnce(new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q5', estimatedCost: '0.01', maxCharge: '0.01' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'topaz-job' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 'topaz-job', settled: true, state: 'succeeded', cost: '0.01', output: { assets: [{ url: source }] } } }))
    .mockResolvedValueOnce(new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { quoteId: 'q6', estimatedCost: '0.035', maxCharge: '0.035' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 't2i-job' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: 't2i-job', settled: true, state: 'succeeded', cost: '0.035', output: { assets: [{ url: source }] } } }))
    .mockResolvedValueOnce(new Response('jpg', { headers: { 'Content-Type': 'image/jpeg' } }))

  const send3 = spicy({ ...flagshipCfg, fetch: mockFetchModeB }, 'spicy-key', { benchmarkOnly: false })
  const resHs = await send3(
    { ...endpoint, tier: 'quality', model: SPICY_HEAD_SWAP_V2 },
    { renderId: 'render', task: 'video', shot: 0, take: 0, seconds: 5, loras: [], assetKey: 'u/user-1/p/face.webp', referenceVideoKey: 'renders/render/base.mp4', quality: '720p' },
    'k-hs',
  )
  expect(resHs).toMatchObject({ status: 'success', costUsd: 0.5 })
  expect(JSON.parse(String(mockFetchModeB.mock.calls[1][1]?.body)).input).toEqual({
    reference_image_url: 'https://private.example/frame',
    video_url: 'https://private.example/frame',
    resolution: '720p',
  })

  const resTopaz = await send3(
    { ...endpoint, tier: 'value', model: SPICY_TOPAZ_INTERP },
    { renderId: 'render', task: 'video', shot: 0, take: 0, seconds: 5, loras: [], assetKey: 'renders/render/clean_1080.mp4', quality: '1080p' },
    'k-topaz',
  )
  expect(resTopaz).toMatchObject({ status: 'success', costUsd: 0.01 })
  expect(JSON.parse(String(mockFetchModeB.mock.calls[5][1]?.body)).input).toEqual({
    video_url: 'https://private.example/frame',
    fps: 48,
    preset: 'aion',
    resolution: '1080p',
    slow_motion: 1,
  })

  const resT2i = await send3(
    { ...endpoint, task: 'still', tier: 'quality', model: SPICY_SEEDREAM55_T2I },
    { renderId: 'render', task: 'still', shot: 0, take: 0, seconds: 0, loras: [], assetKey: '', prompt: 'Studio portrait' },
    'k-t2i',
  )
  expect(resT2i).toMatchObject({ status: 'success', costUsd: 0.035 })
})
