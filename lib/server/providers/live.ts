import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Transport } from '@/lib/providers/hybrid'
import {
  defaultRetryBaseMs,
  defaultSleep,
  isTransientHttpStatus,
  parseRetryAfterMs,
  retryDelayMs,
} from '@/lib/server/providers/retry'
import type { R2Storage } from '@/lib/storage/r2'

export const SPICY_STILL = 'alibaba/z-image-turbo-lora/text-to-image'
export const SPICY_VIDEO = 'alibaba/wan-2.2-lora/image-to-video'
export const SOGNI_VIDEO = 'wan3.0-spicy-video'
export const BENCHMARK_PORTRAIT_PROMPT = 'Vertical tight head-and-shoulders close-up portrait of a fictional 32-year-old adult woman in a buttoned blue winter coat and scarf, looking directly toward the camera in a bright library. Fully clothed, framed closely with the coat collar and scarf at the bottom edge. Soft natural daylight, photorealistic.'
export const BENCHMARK_MOTION_PROMPT = 'Keep the same fictional 32-year-old adult woman in the same tight head-and-shoulders framing, fully clothed in the buttoned blue winter coat and scarf with the collar and scarf at the bottom edge. She blinks and gives a small gentle smile while facing the camera. Still camera, slow natural head motion, continuous natural motion.'
const portrait = BENCHMARK_PORTRAIT_PROMPT
const motion = BENCHMARK_MOTION_PROMPT

export type LiveConfig = {
  storage: Pick<R2Storage, 'getBuffer' | 'putBuffer' | 'createPresignedGetUrl'>
  hosts: string[]
  authorize: (key: string, usd: number) => Promise<void>
  accepted: (key: string, job: string) => Promise<void>
  fetch?: typeof fetch
  retryBaseMs?: number
  sleep?: (ms: number) => Promise<void>
}

const decimal = z.string().regex(/^\d+(\.\d+)?$/).transform(Number).pipe(z.number().finite().nonnegative())
const id = z.string().min(1)
const envelope = z.object({ code: z.literal(200), data: z.unknown() })
const quoteSchema = z.object({ quoteId: id, estimatedCost: decimal, maxCharge: decimal })
const statusSchema = z.object({ taskId: id, state: z.string(), settled: z.boolean(), cost: decimal,
  errorCode: z.string().nullish(), output: z.object({ assets: z.array(z.object({ url: id })).optional() }).nullish() })

async function keep(config: LiveConfig, source: string, render: string, key: string, video: boolean) {
  const url = new URL(source)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !config.hosts.includes(url.hostname)) {
    throw Error('Untrusted result origin')
  }
  const fetchFn = config.fetch ?? fetch
  const baseMs = config.retryBaseMs ?? defaultRetryBaseMs()
  const sleepFn = config.sleep ?? defaultSleep

  // Retry initial result fetch up to 1 time on network/timeout or 408/429/5xx only.
  // Never retry 4xx, wrong content-type, oversize, empty body, or mid-stream read errors.
  let response: Response | null = null
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const res = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(90_000) })
      if (isTransientHttpStatus(res.status) && attempt < 1) {
        const waitMs =
          res.status === 429
            ? parseRetryAfterMs(res.headers.get('retry-after'), 5_000) ?? baseMs
            : baseMs
        await res.text().catch(() => '')
        await sleepFn(waitMs)
        continue
      }
      response = res
      break
    } catch (err) {
      if (attempt < 1) {
        await sleepFn(baseMs)
        continue
      }
      throw err
    }
  }
  if (!response) throw Error('Unexpected result media')
  const type = response.headers.get('content-type')?.split(';')[0]
  if (!response.ok || !response.body || !type || !(video ? ['video/mp4'] : ['image/png', 'image/jpeg', 'image/webp']).includes(type)) {
    throw Error('Unexpected result media')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  while (true) {
    const part = await reader.read()
    if (part.done) break
    bytes += part.value.byteLength
    if (bytes > (video ? 128 : 20) * 1024 ** 2) {
      await reader.cancel()
      throw Error('Oversize result')
    }
    chunks.push(part.value)
  }
  const object = 'renders/' + render + '/raw/' + createHash('sha256').update(key).digest('hex') + '.' + type.split('/')[1]
  if (!bytes) throw Error('Empty provider result')
  const saved = await config.storage.putBuffer({ bucket: 'renders', key: object, body: Buffer.concat(chunks), contentType: type })
  if (saved.bytes !== bytes) throw Error('Incomplete private copy')
  return object
}

export function spicy(config: LiveConfig, apiKey: string): Transport {
  async function call(path: string, payload?: unknown, key?: string) {
    const fetchFn = config.fetch ?? fetch
    const baseMs = config.retryBaseMs ?? defaultRetryBaseMs()
    const sleepFn = config.sleep ?? defaultSleep
    const url = 'https://api.spicyapi.ai/api/v1/jobs/' + path
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': createHash('sha256').update(key).digest('hex') } : {}),
    }
    const body = payload ? JSON.stringify(payload) : undefined
    const method = payload ? 'POST' : 'GET'

    // Retry fetch throws/timeouts and 408/429/5xx up to 2 times (baseMs, baseMs*3).
    // createTask carries the identical Idempotency-Key across retries; other 4xx / invalid JSON throw immediately.
    let response: Response | null = null
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        const res = await fetchFn(url, {
          method,
          body,
          signal: AbortSignal.timeout(30_000),
          redirect: 'error',
          headers,
        })
        if (isTransientHttpStatus(res.status) && attempt < 2) {
          const waitMs =
            res.status === 429
              ? parseRetryAfterMs(res.headers.get('retry-after'), 5_000) ?? retryDelayMs(attempt, baseMs)
              : retryDelayMs(attempt, baseMs)
          await res.text().catch(() => '')
          await sleepFn(waitMs)
          continue
        }
        response = res
        break
      } catch (err) {
        if (attempt < 2) {
          await sleepFn(retryDelayMs(attempt, baseMs))
          continue
        }
        throw err
      }
    }
    if (!response || !response.ok) throw Error('SpicyAPI request failed: ' + (response?.status ?? 'network'))
    return envelope.parse(await response.json()).data
  }
  return async (endpoint, request, key) => {
    const video = request.task === 'video'
    if (video && (!request.assetKey.startsWith('renders/' + request.renderId + '/raw/') ||
      /[:?#]|\.\./.test(request.assetKey))) throw Error('Unexpected reference asset')
    if (!apiKey || !config.hosts.length || endpoint.model !== (video ? SPICY_VIDEO : SPICY_STILL) ||
      (video && ![5, 8].includes(request.seconds)) || request.loras.length) throw Error('Invalid benchmark configuration')
    const input = video ? { prompt: motion, resolution: '480p', duration_seconds: request.seconds,
      image_url: (await config.storage.createPresignedGetUrl({ bucket: 'renders', key: request.assetKey, expiresIn: 1200 })).url }
      : { prompt: portrait, aspect_ratio: '9:16' }
    const body = { model: endpoint.model, input }
    const raw = await call('quote', body)
    const quote = quoteSchema.parse(raw)
    if (quote.maxCharge < quote.estimatedCost) throw Error('Invalid provider ceiling')
    await config.authorize(key, quote.maxCharge)
    const { taskId } = z.object({ taskId: id }).parse(await call('createTask', {
      ...body, quoteId: quote.quoteId, expectedCost: (raw as { estimatedCost: string }).estimatedCost,
    }, key))
    await config.accepted(key, taskId)
    const deadline = Date.now() + 1200_000
    while (Date.now() < deadline) {
      const task = statusSchema.parse(await call('recordInfo?taskId=' + encodeURIComponent(taskId)))
      if (task.taskId !== taskId) throw Error('Unexpected task')
      if (!task.settled || ['queued', 'running'].includes(task.state)) {
        await new Promise(resolve => setTimeout(resolve, 4000))
        continue
      }
      if (task.cost > quote.maxCharge) throw Error('Settlement above quote')
      if (task.state === 'failed' || task.state === 'expired') {
        if (task.errorCode === 'content_rejected' && !task.cost) return { status: 'refused', costUsd: 0 }
        return { status: 'failed', costUsd: task.cost, chargedRefusal: task.errorCode === 'content_rejected' }
      }
      const source = task.output?.assets?.[0]?.url
      if (task.state !== 'succeeded' || !source) throw Error('Unresolved provider output')
      const rawAsset = await keep(config, source, request.renderId, key, video)
      return { status: 'success', costUsd: task.cost, rawAsset }
    }
    throw Error('Provider timeout. Reconcile task before resubmission')
  }
}

async function connect(apiKey: string) {
  const { SogniClient } = await import('@sogni-ai/sogni-client')
  return SogniClient.createInstance({ appId: 'peach-studio-benchmark', apiKey })
}

export function sogni(config: LiveConfig, apiKey: string, client = connect): Transport {
  return async (endpoint, request, key) => {
    if (!apiKey || !config.hosts.length || endpoint.model !== SOGNI_VIDEO || request.task !== 'video' ||
        request.loras.length || ![5, 8].includes(request.seconds)) throw Error('Invalid Sogni benchmark')
    if (!request.assetKey.startsWith('renders/' + request.renderId + '/raw/') ||
      /[:?#]|\.\./.test(request.assetKey)) throw Error('Unexpected reference asset')
    const referenceImage = await config.storage.getBuffer({ bucket: 'renders', key: request.assetKey })
    const sdk = await client(apiKey)
    try {
      const common = { width: 720, height: 1280, duration: request.seconds, tokenType: 'spark' as const }
      const quote = await sdk.projects.estimateVideoCost({ ...common, model: SOGNI_VIDEO,
        fps: 30, numberOfMedia: 1, referenceImageCount: 1 })
      await config.authorize(key, decimal.parse(quote.usd))
      const project = await sdk.projects.create({ ...common, numberOfMedia: 1, type: 'video', network: 'fast',
        modelId: SOGNI_VIDEO, ratio: '9:16', referenceImage, positivePrompt: motion, generateAudio: false })
      await config.accepted(key, project.id)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const urls = await Promise.race([project.waitForCompletion().catch(() => null), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Reconcile Sogni project')), 1200_000)
        })])
        if (!urls) {
          const failed = await sdk.projects.get(project.id)
          if (failed.id !== project.id || !['errored', 'cancelled'].includes(failed.status)) {
            throw Error('Unresolved Sogni submission')
          }
          return { status: 'failed', costUsd: decimal.parse(failed.costActual.costInUSD) }
        }
        const rawAsset = await keep(config, urls[0], request.renderId, key, true)
        const detail = await sdk.projects.get(project.id)
        if (detail.id !== project.id || detail.reason !== 'allJobsCompleted') throw Error('Unsettled Sogni project')
        return { status: 'success', rawAsset, costUsd: decimal.parse(detail.costActual.costInUSD) }
      } finally { clearTimeout(timer) }
    } finally { sdk.dispose() }
  }
}
