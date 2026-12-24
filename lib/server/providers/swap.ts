import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { TemplateDuration } from '@/lib/server/templates'
import {
  defaultRetryBaseMs,
  defaultSleep,
  isTransientHttpStatus,
  parseRetryAfterMs,
  retryDelayMs,
  sleepWithSignal,
} from '@/lib/server/providers/retry'
import { getR2Storage, isR2Configured, type R2Storage } from '@/lib/storage/r2'

const execFileAsync = promisify(execFile)

export type SwapMode = 'mask_crop' | 'mask_first'

export interface SwapDefaults {
  mode: SwapMode
  variant: 'hyperswap_1c_256'
  pixelBoost: '512x512'
  photosPerActor: 1 | 2
}

/** Minimum TTL (seconds) for presigned template GET & output PUT URLs sent to GPU workers. */
export const PRESIGN_WORKER_TTL_SECONDS = 1800

/**
 * Locked Gate 1 / TEMPLATE-PIPELINE.md swap defaults:
 * - Solo (1 actor): mask_crop, hyperswap_1c_256, 512x512, 1-2 photos per actor
 * - Duo / Trio (2-3 actors): mask_first, hyperswap_1c_256, 512x512, 1-2 photos per actor
 */
export function lockedSwapDefaultsForActors(actorCount: number, photosPerActor: 1 | 2 = 1): SwapDefaults {
  return {
    mode: actorCount === 1 ? 'mask_crop' : 'mask_first',
    variant: 'hyperswap_1c_256',
    pixelBoost: '512x512',
    photosPerActor,
  }
}

export interface SwapOutputTargets {
  preview720Key: string
  clean1080Key: string
  posterKey: string
  preview720PutUrl?: string
  clean1080PutUrl?: string
  posterPutUrl?: string
}

export type SwapDuration = TemplateDuration | '4s'

/** Provider Contract v2: presigned GET inputs + presigned PUT outputs. */
export interface SwapJobInput {
  renderId: string
  actorCount: number
  faceMap?: { slot: number; actor: string; frame: number; position: number }[]
  templateSlug: string
  duration: SwapDuration
  templateVideoPath: string
  metadataPath: string
  maskPaths: string[]
  audioPath?: string | null
  templateVideoUrl?: string
  metadataUrl?: string
  maskUrls?: string[]
  audioUrl?: string | null
  photos: Array<string | string[]>
  quality: '480p' | '720p' | '1080p'
  defaults?: SwapDefaults
  outputs?: SwapOutputTargets
}

export interface SwapPollResult {
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  outputs?: {
    preview720Key: string
    clean1080Key: string
    posterKey?: string
    audioKey?: string | null
    bytes?: {
      preview720?: number
      clean1080?: number
      poster?: number
    }
  }
  error?: string
  costUsd?: number
  wallS?: number
  frameMetrics?: unknown
  arcfaceMean?: number | null
}

export interface SwapProvider {
  readonly name: string
  submit(job: SwapJobInput): Promise<{ jobId: string }>
  poll(jobId: string, signal?: AbortSignal): Promise<SwapPollResult>
}

export function renderPreview720Key(renderId: string): string {
  return `renders/${renderId}/preview_720.mp4`
}

export function renderClean1080Key(renderId: string): string {
  return `renders/${renderId}/clean_1080.mp4`
}

export function renderPosterKey(renderId: string): string {
  return `renders/${renderId}/poster.jpg`
}

export function getPollBudget(providerName: string): {
  pollIntervalMs: number
  maxPolls: number
  totalTimeoutSeconds: number
} {
  if (providerName === 'mock') {
    const mockMs = Math.max(0, Number(process.env.PIPELINE_MOCK_MS ?? 10000) || 10000)
    const pollIntervalMs = Math.max(100, Math.round(mockMs / 8))
    const maxPolls = 120
    return {
      pollIntervalMs,
      maxPolls,
      totalTimeoutSeconds: Math.max(120, Math.ceil((pollIntervalMs * maxPolls) / 1000) + 60),
    }
  }
  const pollIntervalMs = Math.max(500, Number(process.env.PIPELINE_POLL_MS ?? 3000) || 3000)
  const maxPolls = Math.max(1, Number(process.env.PIPELINE_MAX_POLLS ?? 360) || 360)
  const totalTimeoutSeconds = Math.ceil((pollIntervalMs * maxPolls) / 1000) + 120
  return { pollIntervalMs, maxPolls, totalTimeoutSeconds }
}

/**
 * Exact wire payload sent to Runpod Serverless (`RealSwapProvider.submit`),
 * documented verbatim in `docs/plan/GATE5-SERVERLESS-CONTRACT.md`.
 */
function hasInvalidPhotoSlot(photos: Array<string | string[]>): boolean {
  return photos.some(slot =>
    Array.isArray(slot)
      ? slot.length === 0 || slot.some(url => typeof url !== 'string' || !url.trim())
      : typeof slot !== 'string' || !slot.trim(),
  )
}

export function buildRunpodSubmitPayload(job: SwapJobInput) {
  if (![1, 2, 3].includes(job.actorCount) || job.photos.length !== job.actorCount ||
      job.maskPaths.length !== job.actorCount || job.maskUrls?.length !== job.actorCount ||
      hasInvalidPhotoSlot(job.photos)) {
    throw new Error('Photo and mask counts must match the template actor count')
  }
  if (![job.templateVideoUrl, job.metadataUrl, ...job.maskUrls, job.outputs?.preview720PutUrl,
    job.outputs?.clean1080PutUrl, job.outputs?.posterPutUrl].every(url => url?.trim())) {
    throw new Error('Missing signed worker URL')
  }
  const hasMultiPhoto = job.photos.some(slot => Array.isArray(slot) && slot.length > 1)
  const defaults = job.defaults ?? lockedSwapDefaultsForActors(Math.max(1, job.photos.length), hasMultiPhoto ? 2 : 1)
  const trial = job.quality === '480p' && job.templateSlug === 'benchmark-solo'
  const out = job.outputs ?? {
    preview720Key: renderPreview720Key(job.renderId),
    clean1080Key: renderClean1080Key(job.renderId),
    posterKey: renderPosterKey(job.renderId),
  }
  return {
    input: {
      contract_version: 2 as const,
      face_map: job.faceMap,
      render_id: job.renderId,
      template_slug: job.templateSlug,
      duration: job.duration,
      template_video_url: job.templateVideoUrl ?? job.templateVideoPath,
      metadata_url: job.metadataUrl ?? job.metadataPath,
      mask_urls: job.maskUrls ?? job.maskPaths,
      audio_url: job.audioUrl ?? null,
      photos: job.photos,
      quality: job.quality,
      produce_both_masters: !trial,
      upscale_path: trial ? null : 'path_e_real_esrgan_x2',
      swap_defaults: {
        mode: defaults.mode,
        variant: defaults.variant,
        pixel_boost: defaults.pixelBoost,
        photos_per_actor: defaults.photosPerActor,
      },
      output_keys: trial ? { preview_480: out.preview720Key, poster: out.posterKey } : {
        preview_720: out.preview720Key,
        clean_1080: out.clean1080Key,
        poster: out.posterKey,
      },
      output_put_urls: trial ? { preview_480: out.preview720PutUrl, poster: out.posterPutUrl } : {
        preview_720: out.preview720PutUrl ?? null,
        clean_1080: out.clean1080PutUrl ?? null,
        poster: out.posterPutUrl ?? null,
      },
    },
  }
}

async function muxAudioIfPresent(videoBuf: Buffer, audioPath: string): Promise<Buffer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'peach-mux-'))
  const inVideo = path.join(tmpDir, 'in.mp4')
  const outVideo = path.join(tmpDir, 'out.mp4')
  try {
    fs.writeFileSync(inVideo, videoBuf)
    await execFileAsync(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      inVideo,
      '-i',
      audioPath,
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest',
      '-movflags',
      '+faststart',
      outVideo,
    ])
    return fs.readFileSync(outVideo)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function putToSignedUrl(url: string, body: Buffer, contentType: string): Promise<void> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: new Uint8Array(body),
  })
  if (!res.ok) {
    throw new Error(`Signed PUT failed (${res.status}) for ${contentType}`)
  }
}

interface MockJobState {
  job: SwapJobInput
  submittedAt: number
  durationMs: number
  uploaded: boolean
  result?: SwapPollResult
  error?: string
}

/**
 * MockSwapProvider (Phase 7 / 8A local / $0 GPU):
 * - Supports contract v2 (PUTs to presigned output URLs when present, otherwise writes via R2 client).
 * - Advances queued -> running -> succeeded over `durationMs` (~10 s default, 3 s in QA).
 * - Produces preview_720.mp4, clean_1080.mp4, and poster.jpg.
 */
export class MockSwapProvider implements SwapProvider {
  readonly name = 'mock'
  private readonly jobs = new Map<string, MockJobState>()
  private readonly durationMs: number
  private readonly repoRoot: string
  private readonly r2Override?: Pick<R2Storage, 'putBuffer' | 'copy' | 'getBuffer' | 'head'>
  private readonly skipR2: boolean

  constructor(options?: {
    durationMs?: number
    repoRoot?: string
    r2?: Pick<R2Storage, 'putBuffer' | 'copy' | 'getBuffer' | 'head'>
    skipR2?: boolean
  }) {
    const envMs = Number(process.env.PIPELINE_MOCK_MS ?? 10000)
    this.durationMs = options?.durationMs ?? (Number.isFinite(envMs) && envMs >= 0 ? envMs : 10000)
    this.repoRoot = options?.repoRoot ?? process.cwd()
    this.r2Override = options?.r2
    this.skipR2 = options?.skipR2 ?? false
  }

  async submit(job: SwapJobInput): Promise<{ jobId: string }> {
    const jobId = `mock_${randomUUID()}`
    const defaults = job.defaults ?? lockedSwapDefaultsForActors(Math.max(1, job.photos.length))
    this.jobs.set(jobId, {
      job: { ...job, defaults },
      submittedAt: Date.now(),
      durationMs: this.durationMs,
      uploaded: false,
    })
    return { jobId }
  }

  async poll(jobId: string): Promise<SwapPollResult> {
    const state = this.jobs.get(jobId)
    if (!state) return { status: 'failed', error: `Unknown mock jobId: ${jobId}` }
    if (state.error) return { status: 'failed', error: state.error }
    if (state.result) return state.result

    const elapsed = Date.now() - state.submittedAt
    if (elapsed < state.durationMs * 0.25) return { status: 'queued' }
    if (elapsed < state.durationMs) return { status: 'running' }

    if (!state.uploaded) {
      try {
        const previewKey = state.job.outputs?.preview720Key ?? renderPreview720Key(state.job.renderId)
        const cleanKey = state.job.outputs?.clean1080Key ?? renderClean1080Key(state.job.renderId)
        const posterKey = state.job.outputs?.posterKey ?? renderPosterKey(state.job.renderId)
        let bytes720 = 0
        let bytes1080 = 0
        let bytesPoster = 0
        let audioKey: string | null = null

        const localTemplateVideo = path.join(
          this.repoRoot,
          'templates',
          'beta',
          state.job.templateSlug,
          state.job.duration,
          'video.mp4',
        )
        const localPoster = path.join(
          this.repoRoot,
          'templates',
          'beta',
          state.job.templateSlug,
          state.job.duration,
          'poster.jpg',
        )
        const localAudio =
          state.job.audioPath ??
          path.join(
            this.repoRoot,
            'templates',
            'beta',
            state.job.templateSlug,
            state.job.duration,
            'audio.mp4',
          )

        if (!this.skipR2 && (state.job.outputs?.preview720PutUrl || this.r2Override || isR2Configured())) {
          const r2 = this.r2Override ?? (isR2Configured() ? getR2Storage() : null)
          const hasAudio = fs.existsSync(localAudio)
          let videoBuf: Buffer
          if (fs.existsSync(localTemplateVideo)) {
            videoBuf = fs.readFileSync(localTemplateVideo)
          } else if (state.job.templateVideoUrl && /^https?:\/\//.test(state.job.templateVideoUrl)) {
            const resp = await fetch(state.job.templateVideoUrl)
            if (!resp.ok) throw new Error(`Failed fetching template video URL (${resp.status})`)
            videoBuf = Buffer.from(await resp.arrayBuffer())
          } else if (r2) {
            videoBuf = await r2.getBuffer({ bucket: 'scenes', key: state.job.templateVideoPath })
          } else {
            throw new Error('No template video source available for MockSwapProvider')
          }

          if (hasAudio) {
            videoBuf = await muxAudioIfPresent(videoBuf, localAudio)
            audioKey = state.job.templateVideoPath.replace(/video\.mp4$/, 'audio.mp4')
          }

          if (state.job.outputs?.preview720PutUrl) {
            await putToSignedUrl(state.job.outputs.preview720PutUrl, videoBuf, 'video/mp4')
            bytes720 = videoBuf.length
          } else if (r2) {
            bytes720 = (await r2.putBuffer({ bucket: 'renders', key: previewKey, body: videoBuf, contentType: 'video/mp4' })).bytes
          }

          if (state.job.outputs?.clean1080PutUrl) {
            await putToSignedUrl(state.job.outputs.clean1080PutUrl, videoBuf, 'video/mp4')
            bytes1080 = videoBuf.length
          } else if (r2) {
            bytes1080 = (await r2.putBuffer({ bucket: 'renders', key: cleanKey, body: videoBuf, contentType: 'video/mp4' })).bytes
          }

          if (fs.existsSync(localPoster)) {
            const posterBuf = fs.readFileSync(localPoster)
            if (state.job.outputs?.posterPutUrl) {
              await putToSignedUrl(state.job.outputs.posterPutUrl, posterBuf, 'image/jpeg')
              bytesPoster = posterBuf.length
            } else if (r2) {
              bytesPoster = (await r2.putBuffer({ bucket: 'renders', key: posterKey, body: posterBuf, contentType: 'image/jpeg' })).bytes
            }
          }
        }

        state.uploaded = true
        state.result = {
          status: 'succeeded',
          outputs: {
            preview720Key: previewKey,
            clean1080Key: cleanKey,
            posterKey: this.skipR2 || bytesPoster > 0 ? posterKey : undefined,
            audioKey,
            bytes: {
              preview720: bytes720 || undefined,
              clean1080: bytes1080 || undefined,
              poster: bytesPoster || undefined,
            },
          },
          costUsd: 0,
          wallS: Math.round((Date.now() - state.submittedAt) / 100) / 10,
          arcfaceMean: null,
        }
        return state.result
      } catch (err) {
        state.error = err instanceof Error ? err.message : String(err)
        return { status: 'failed', error: state.error }
      }
    }

    return state.result ?? { status: 'failed', error: 'Mock provider lost result' }
  }
}

/**
 * RealSwapProvider (Gate 5 / Phase 8):
 * Calls Runpod serverless endpoint using RUNPOD_API_KEY + RUNPOD_ENDPOINT_ID
 * with Provider Contract v2 (presigned GET inputs + presigned PUT outputs).
 */
export interface RealSwapProviderOptions {
  apiKey?: string
  endpointId?: string
  fetch?: typeof fetch
  submitTimeoutMs?: number
  retryBaseMs?: number
  sleep?: (ms: number) => Promise<void>
}

const DEFAULT_RUNPOD_SUBMIT_TIMEOUT_MS = 30_000

export class RealSwapProvider implements SwapProvider {
  readonly name = 'runpod'
  private readonly apiKey: string
  private readonly endpointId: string
  private readonly fetchImpl?: typeof fetch
  private readonly submitTimeoutMs?: number
  private readonly retryBaseMs?: number
  private readonly sleepImpl: (ms: number) => Promise<void>

  constructor(options?: RealSwapProviderOptions) {
    this.apiKey = options?.apiKey ?? process.env.RUNPOD_API_KEY ?? ''
    this.endpointId = options?.endpointId ?? process.env.RUNPOD_ENDPOINT_ID ?? ''
    this.fetchImpl = options?.fetch
    this.submitTimeoutMs = options?.submitTimeoutMs
    this.retryBaseMs = options?.retryBaseMs
    this.sleepImpl = options?.sleep ?? defaultSleep
  }

  private getSubmitTimeoutMs(): number {
    if (this.submitTimeoutMs !== undefined) return this.submitTimeoutMs
    const parsed = Number(process.env.RUNPOD_SUBMIT_TIMEOUT_MS ?? DEFAULT_RUNPOD_SUBMIT_TIMEOUT_MS)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RUNPOD_SUBMIT_TIMEOUT_MS
  }

  private getRetryBaseMs(): number {
    return this.retryBaseMs ?? defaultRetryBaseMs()
  }

  private assertConfigured(): void {
    if (!this.apiKey || !this.endpointId) {
      throw new Error(
        'RealSwapProvider requires RUNPOD_API_KEY and RUNPOD_ENDPOINT_ID (not configured until Gate 5).',
      )
    }
  }

  async submit(job: SwapJobInput): Promise<{ jobId: string }> {
    this.assertConfigured()
    const payload = buildRunpodSubmitPayload(job)
    const fetchFn = this.fetchImpl ?? fetch
    const url = `https://api.runpod.ai/v2/${encodeURIComponent(this.endpointId)}/run`
    const body = JSON.stringify(payload)
    const timeoutMs = this.getSubmitTimeoutMs()
    const baseMs = this.getRetryBaseMs()

    // RunPod /run has no idempotency key: retry ONLY on 429 (explicitly not accepted).
    // Never retry 5xx, network errors, or timeouts (ambiguous -> Gap #7 reconciliation owns it).
    for (let attempt = 0; attempt <= 2; attempt++) {
      const res = await fetchFn(url, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
      })
      if (res.status === 429 && attempt < 2) {
        const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), 5_000) ?? retryDelayMs(attempt, baseMs)
        await res.text().catch(() => '')
        await this.sleepImpl(waitMs)
        continue
      }
      if (!res.ok) {
        throw new Error(`Runpod submit failed (${res.status}): ${(await res.text().catch(() => '')).slice(0, 400)}`)
      }
      const data = (await res.json()) as { id?: unknown }
      if (!data || typeof data !== 'object' || typeof data.id !== 'string' || !data.id.trim()) {
        throw new Error('Runpod submit response missing job id')
      }
      return { jobId: data.id }
    }
    throw new Error('Runpod submit failed (429): retry budget exhausted')
  }

  async poll(jobId: string, signal?: AbortSignal): Promise<SwapPollResult> {
    this.assertConfigured()
    const fetchFn = this.fetchImpl ?? fetch
    const url = `https://api.runpod.ai/v2/${encodeURIComponent(this.endpointId)}/status/${encodeURIComponent(jobId)}`
    const baseMs = this.getRetryBaseMs()

    type RunpodStatusPayload = {
      status?: string
      error?: string
      output?: {
        output_bytes?: { preview_480?: number; preview_720?: number; clean_1080?: number; poster: number }
        preview_480_key?: string
        preview_720_key?: string
        clean_1080_key?: string
        poster_key?: string
        cost_usd?: number
        wall_s?: number
        frame_metrics?: unknown
        disclosure?: string
        arcface_mean?: number | null
      }
    }
    let data: RunpodStatusPayload | null = null

    for (let attempt = 0; attempt <= 2; attempt++) {
      let res: Response
      try {
        res = await fetchFn(url, { signal, headers: { Authorization: `Bearer ${this.apiKey}` } })
      } catch (err) {
        if (signal?.aborted) throw err
        if (attempt < 2) {
          await sleepWithSignal(retryDelayMs(attempt, baseMs), this.sleepImpl, signal)
          continue
        }
        const msg = err instanceof Error ? err.message : String(err)
        throw new Error(`Runpod status transient (network): ${msg}`)
      }

      if (res.status === 404) {
        return { status: 'failed', error: 'Runpod job not found (404)' }
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Runpod status unauthorized (${res.status})`)
      }
      if (isTransientHttpStatus(res.status)) {
        const status = res.status
        const waitMs =
          status === 429
            ? parseRetryAfterMs(res.headers.get('retry-after'), 5_000) ?? retryDelayMs(attempt, baseMs)
            : retryDelayMs(attempt, baseMs)
        await res.text().catch(() => '')
        if (attempt < 2) {
          await sleepWithSignal(waitMs, this.sleepImpl, signal)
          continue
        }
        throw new Error(`Runpod status transient (${status})`)
      }
      if (!res.ok) {
        throw new Error(`Runpod status failed (${res.status})`)
      }

      try {
        const parsed: unknown = await res.json()
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Non-object JSON payload')
        }
        data = parsed as RunpodStatusPayload
        break
      } catch {
        if (attempt < 2) {
          await sleepWithSignal(retryDelayMs(attempt, baseMs), this.sleepImpl, signal)
          continue
        }
        throw new Error('Runpod status transient (invalid JSON)')
      }
    }

    if (!data) {
      throw new Error('Runpod status transient (empty)')
    }
    switch (data.status) {
      case 'IN_QUEUE':
        return { status: 'queued' }
      case 'IN_PROGRESS':
        return { status: 'running' }
      case 'COMPLETED':
        if (data.output?.disclosure !== 'AI-generated') return { status: 'failed', error: 'Missing AI disclosure' }
        if (data.output.preview_480_key && data.output.poster_key && !data.output.clean_1080_key && !data.output.preview_720_key) {
          const size = data.output.output_bytes?.preview_480
          return { status: 'succeeded', frameMetrics: data.output.frame_metrics, outputs: {
            preview720Key: data.output.preview_480_key, clean1080Key: data.output.preview_480_key,
            posterKey: data.output.poster_key, bytes: { preview720: size, clean1080: size, poster: data.output.output_bytes?.poster },
          } }
        }
        if (![data.output?.preview_720_key, data.output?.clean_1080_key, data.output?.poster_key]
          .every(key => typeof key === 'string' && key.trim())) {
          return { status: 'failed', error: 'Incomplete worker outputs' }
        }
        return {
          status: 'succeeded',
          outputs: {
            preview720Key: data.output?.preview_720_key ?? '',
            clean1080Key: data.output?.clean_1080_key ?? '',
            posterKey: data.output?.poster_key,
            bytes: {
              preview720: data.output?.output_bytes?.preview_720,
              clean1080: data.output?.output_bytes?.clean_1080,
              poster: data.output?.output_bytes?.poster,
            },
          },
          costUsd: data.output?.cost_usd,
          wallS: data.output?.wall_s,
          frameMetrics: data.output?.frame_metrics,
          arcfaceMean: data.output?.arcface_mean ?? null,
        }
      case 'FAILED':
      case 'CANCELLED':
      case 'TIMED_OUT':
        return { status: 'failed', error: data.error ?? `Runpod job ${data.status}` }
      default:
        return { status: 'running' }
    }
  }
}

export function createDefaultSwapProvider(options?: {
  durationMs?: number
  skipR2?: boolean
}): SwapProvider {
  if (process.env.PIPELINE_MOCK === 'true' || (!process.env.RUNPOD_ENDPOINT_ID && process.env.NODE_ENV !== 'production')) {
    return new MockSwapProvider(options)
  }
  return new RealSwapProvider()
}
