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
export const SPICY_SEEDREAM55_T2I = 'bytedance/seedream-5.5/text-to-image'
export const SPICY_VIDEO = 'alibaba/wan-2.2-lora/image-to-video'
export const SPICY_WAN22_SPICY_VIDEO = 'alibaba/wan-2.2-spicy-lora/image-to-video'
export const SPICY_HEAD_SWAP_V2 = 'spicyapi/head-swap-video-v2/video-edit'
export const SPICY_TOPAZ_INTERP = 'topaz/video-ai/frame-interpolation'
export const SPICY_WAN3_VIDEO = 'alibaba/wan-3.0/image-to-video'
export const SPICY_WAN3_REF_VIDEO = 'alibaba/wan-3.0/reference-to-video'
export const SPICY_SEEDANCE25_SPICY = 'bytedance/seedance-2.5-spicy/image-to-video'
export const SPICY_SEEDANCE20_SPICY = 'bytedance/seedance-2.0-spicy/image-to-video'
export const SPICY_SEEDANCE20_FAST_SPICY = 'bytedance/seedance-2.0-fast-spicy/image-to-video'
export const SPICY_SEEDREAM55_EDIT = 'bytedance/seedream-5.5/edit'
export const SOGNI_VIDEO = 'wan3.0-spicy-video'

export const SPICY_SUPPORTED_VIDEO_MODELS = new Set([
  SPICY_VIDEO,
  SPICY_WAN22_SPICY_VIDEO,
  SPICY_HEAD_SWAP_V2,
  SPICY_TOPAZ_INTERP,
  SPICY_WAN3_VIDEO,
  SPICY_WAN3_REF_VIDEO,
  SPICY_SEEDANCE25_SPICY,
  SPICY_SEEDANCE20_SPICY,
  SPICY_SEEDANCE20_FAST_SPICY,
])

export const SPICY_SUPPORTED_STILL_MODELS = new Set([
  SPICY_STILL,
  SPICY_SEEDREAM55_T2I,
  SPICY_SEEDREAM55_EDIT,
])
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

function validateScopedAssetKey(renderId: string, key: string, allowUploads: boolean): 'renders' | 'uploads' {
  if (/[:?#]|\.\./.test(key)) throw Error('Unexpected reference asset')
  if (key.startsWith('renders/' + renderId + '/')) return 'renders'
  if (allowUploads && (key.startsWith('u/') || key.startsWith('uploads/'))) return 'uploads'
  throw Error('Unexpected reference asset')
}

export type SpicyTransportOptions = {
  benchmarkOnly?: boolean
}

export function spicy(config: LiveConfig, apiKey: string, options?: SpicyTransportOptions): Transport {
  const benchmarkOnly = options?.benchmarkOnly !== false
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
    if (benchmarkOnly) {
      if (video && (!request.assetKey.startsWith('renders/' + request.renderId + '/raw/') ||
        /[:?#]|\.\./.test(request.assetKey))) throw Error('Unexpected reference asset')
      if (!apiKey || !config.hosts.length || endpoint.model !== (video ? SPICY_VIDEO : SPICY_STILL) ||
        (video && ![5, 8].includes(request.seconds)) || request.loras.length) throw Error('Invalid benchmark configuration')
    } else {
      if (!apiKey || !config.hosts.length) throw Error('Invalid provider configuration')
      const allowedSet = video ? SPICY_SUPPORTED_VIDEO_MODELS : SPICY_SUPPORTED_STILL_MODELS
      if (!allowedSet.has(endpoint.model)) throw Error(`Unsupported SpicyAPI model: ${endpoint.model}`)
      if (video && (request.seconds < 2 || request.seconds > 30)) {
        throw Error('Video duration must be between 2 and 30 seconds')
      }
    }

    const presignAsset = async (assetKey: string) => {
      const bucket = validateScopedAssetKey(request.renderId, assetKey, !benchmarkOnly)
      return (await config.storage.createPresignedGetUrl({ bucket, key: assetKey, expiresIn: 1200 })).url
    }

    let input: Record<string, unknown>
    if (benchmarkOnly) {
      input = video
        ? {
            prompt: motion,
            resolution: '480p',
            duration_seconds: request.seconds,
            image_url: await presignAsset(request.assetKey),
          }
        : { prompt: portrait, aspect_ratio: '9:16' }
    } else if (!video) {
      const promptText = request.prompt?.trim() || portrait
      if (endpoint.model === SPICY_SEEDREAM55_EDIT) {
        const imageUrl = request.assetKey.trim() ? await presignAsset(request.assetKey) : undefined
        input = {
          prompt: promptText,
          aspect_ratio: request.aspectRatio ?? '9:16',
          ...(imageUrl ? { image_urls: [imageUrl] } : {}),
        }
      } else {
        input = { prompt: promptText, aspect_ratio: request.aspectRatio ?? '9:16' }
      }
    } else {
      const promptText = request.prompt?.trim() || motion
      const resTier = request.quality ?? '720p'
      const audioOn = request.generateAudio ?? false

      if (endpoint.model === SPICY_WAN3_REF_VIDEO) {
        const refImg = request.assetKey.trim() ? await presignAsset(request.assetKey) : undefined
        const refVid = request.referenceVideoKey?.trim() ? await presignAsset(request.referenceVideoKey) : undefined
        if (!refImg && !refVid) throw Error('Wan 3.0 reference-to-video requires a reference image or video')
        input = {
          prompt: promptText,
          resolution: resTier,
          duration_seconds: Math.max(2, Math.min(30, Math.round(request.seconds))),
          aspect_ratio: request.aspectRatio ?? '9:16',
          generate_audio: audioOn,
          enable_prompt_expansion: false,
          ...(refImg ? { reference_image_urls: [refImg] } : {}),
          ...(refVid ? { reference_video_urls: [refVid] } : {}),
        }
      } else if (endpoint.model === SPICY_WAN3_VIDEO) {
        if (!request.assetKey.trim()) throw Error('Wan 3.0 image-to-video requires assetKey')
        const lastImg = request.lastAssetKey?.trim() ? await presignAsset(request.lastAssetKey) : undefined
        input = {
          prompt: promptText,
          resolution: resTier,
          duration_seconds: Math.max(2, Math.min(30, Math.round(request.seconds))),
          aspect_ratio: request.aspectRatio ?? '9:16',
          generate_audio: audioOn,
          enable_prompt_expansion: false,
          image_url: await presignAsset(request.assetKey),
          ...(lastImg ? { last_image_url: lastImg } : {}),
        }
      } else if (
        endpoint.model === SPICY_SEEDANCE25_SPICY ||
        endpoint.model === SPICY_SEEDANCE20_SPICY ||
        endpoint.model === SPICY_SEEDANCE20_FAST_SPICY
      ) {
        if (!request.assetKey.trim()) throw Error(`${endpoint.model} requires opening image assetKey`)
        const lastImg = request.lastAssetKey?.trim() ? await presignAsset(request.lastAssetKey) : undefined
        input = {
          prompt: promptText,
          resolution: resTier,
          duration_seconds: Math.max(4, Math.min(30, Math.round(request.seconds))),
          generate_audio: audioOn,
          image_url: await presignAsset(request.assetKey),
          ...(lastImg ? { last_image_url: lastImg } : {}),
        }
      } else if (endpoint.model === SPICY_HEAD_SWAP_V2) {
        if (!request.assetKey.trim() || !request.referenceVideoKey?.trim()) {
          throw Error('Head Swap v2 requires both reference image assetKey and source video referenceVideoKey')
        }
        const swapRes = resTier === '480p' ? '480p' : '720p'
        input = {
          reference_image_url: await presignAsset(request.assetKey),
          video_url: await presignAsset(request.referenceVideoKey),
          resolution: swapRes,
        }
      } else if (endpoint.model === SPICY_TOPAZ_INTERP) {
        if (!request.referenceVideoKey?.trim() && !request.assetKey.trim()) {
          throw Error('Topaz frame interpolation requires video key')
        }
        const srcVidKey = request.referenceVideoKey?.trim() || request.assetKey.trim()
        input = {
          video_url: await presignAsset(srcVidKey),
          fps: 48,
          preset: 'aion',
          resolution: resTier === '1080p' ? '1080p' : '720p',
          slow_motion: 1,
        }
      } else {
        // alibaba/wan-2.2-lora or alibaba/wan-2.2-spicy-lora (5 or 8s, 480p or 720p, optional Mode B LoRAs)
        const wanRes = resTier === '1080p' ? '720p' : resTier
        const loraEntries =
          request.loraUrls?.length
            ? request.loraUrls.slice(0, 3).map(l => ({ url: l.url, strength: Math.max(0, Math.min(4, l.scale)) }))
            : request.loras.slice(0, 3).map(url => ({ url, strength: 1 }))
        input = {
          prompt: promptText,
          resolution: wanRes,
          duration_seconds: request.seconds <= 5 ? 5 : 8,
          image_url: await presignAsset(request.assetKey),
          ...(loraEntries.length ? { loras: loraEntries } : {}),
        }
      }
    }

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
