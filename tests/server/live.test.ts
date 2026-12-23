import { fallback, fallbackModel } from '@/lib/server/providers/fallback'
import type { R2Storage } from '@/lib/storage/r2'
import { expect, it, vi } from 'vitest'
import { BENCHMARK_MOTION_PROMPT, BENCHMARK_PORTRAIT_PROMPT, sogni, spicy, SPICY_STILL, SPICY_VIDEO, SOGNI_VIDEO, type LiveConfig } from '@/lib/server/providers/live'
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
