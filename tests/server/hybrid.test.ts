import { sampleBenchmark } from '@/lib/server/renders/benchmark'
import { expect, it, vi } from 'vitest'
import { candidates, planShots, routeHosted, type Transport } from '@/lib/providers/hybrid'
import type { HostedRequest } from '@/lib/providers/types'

vi.mock('server-only', () => ({}))

const req: HostedRequest = { renderId: 'r', task: 'video', shot: 0, seconds: 4, take: 0, loras: [], assetKey: 'frame' }
const routes = candidates.map(e => ({ ...e, verified: true, content_label: 'uncensored' as const }))
it('requires approval, rejects unverified endpoints and orders fallback without duplicate submissions', async () => {
  expect(() => planShots(8, '')).toThrow()
  expect(planShots(8, 'frame').map(s => s.seconds)).toEqual([4, 4])
  const send = vi.fn<Transport>(async e => e.tier === 'premium'
    ? { status: 'success', rawAsset: 'raw', costUsd: 1 } : { status: 'refused', costUsd: 0 })
  const adapters = { sogni: send, spicyapi: send, wiro: send }
  await expect(routeHosted(req, candidates, adapters)).rejects.toThrow()
  await routeHosted(req, [routes[1], routes[4], routes[0], routes[0], { ...routes[2], content_label: 'softened' }], adapters)
  expect(send.mock.calls.map(c => c[0].tier)).toEqual(['quality', 'value', 'premium'])
  send.mockClear().mockRejectedValueOnce(Error('timeout'))
  await expect(routeHosted(req, routes, adapters)).rejects.toThrow('timeout')
  expect(send).toHaveBeenCalledTimes(1)
})

import { configuredReview, rejectReason } from '@/lib/server/renders/quality'

const limits = { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 }
const good = { index: 0, referenceId: 'a', arcfaceCosine: 0.9, runnerUpCosine: 0.3,
  flicker: 0, jitter: 0, seam: 0, skinDelta: 0, expressionRetention: 1 }
it('checks every frame even at 100/100', () => {
  const check = (change: Partial<typeof good>) => rejectReason({
    score: 100, slots: [[good, { ...good, index: 1, ...change }]],
  }, limits, ['a'], 2)
  expect(check({})).toBeNull()
  expect(check({ arcfaceCosine: 0.4 })).toBe('identity')
  expect(check({ runnerUpCosine: 0.88 })).toBe('identity')
  expect(check({ referenceId: 'b' })).toBe('coverage')
  expect(check({ index: 0 })).toBe('coverage')
  expect(check({ flicker: 2 })).toBe('motion')
  expect(check({ jitter: 2 })).toBe('motion')
  expect(check({ seam: 2 })).toBe('boundary')
  expect(check({ skinDelta: 2 })).toBe('boundary')
  expect(check({ expressionRetention: 0 })).toBe('expression')
})

import { shotRules } from '@/lib/server/templates'

it('requires swap-friendly shot evidence', () => {
  const valid = { maxYawDegrees: 45, slowHeadMotion: true, handsClear: true, facesVisible: true }
  expect(shotRules.safeParse(valid).success).toBe(true)
  for (const bad of [{ maxYawDegrees: 46 }, { handsClear: false }, { facesVisible: false }, { slowHeadMotion: false }]) {
    expect(shotRules.safeParse({ ...valid, ...bad }).success).toBe(false)
  }
})

it('binds worker frames to ordered references and uses independent weighted scores', async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
    { decision: 'approved', scores: { character: 100, motion: 80, temporal: 100, scene: 100, lighting: 100 } },
  ] })
  const review = configuredReview({ query }, 'render', JSON.stringify(limits))
  const rejected = await review.inspect('file', ['a'], [[{ ...good, arcfaceCosine: 0.1 }]], 'job')
  expect(rejectReason(rejected, limits, ['a'], 1)).toBe('identity')
  expect(query).not.toHaveBeenCalled()
  await expect(review.inspect('file', ['a'], [[good]], 'job')).rejects.toThrow('review')
  const report = await review.inspect('file', ['b'], [[good]], 'job')
  expect(query.mock.calls[1][1]).toEqual(['render', 'file', 'job'])
  expect(report).toMatchObject({ score: 95, slots: [[{ referenceId: 'b' }]] })
  expect(rejectReason(report, limits, ['b'], 1)).toBeNull()
})

it('samples ten frames but catches a switch outside those ten', () => {
  const slot = Array.from({ length: 193 }, (_, index) => ({
    ...good, index, arcfaceCosine: index === 1 ? 0.1 : 0.9,
  }))
  const output = sampleBenchmark([slot])
  expect(output.sampled.map(f => f.index)).toEqual([0, 21, 43, 64, 85, 107, 128, 149, 171, 192])
  expect(output.worst.similarity).toBe(0.1)
  expect(output.worst.margin).toBeLessThan(0)
  expect(output.sampled[0]).not.toHaveProperty('referenceId')
  expect(() => sampleBenchmark([slot.slice(1)])).toThrow()
})
