import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { TemplateDuration } from '@/lib/server/templates'
import { getR2Storage, isR2Configured, type R2Storage } from '@/lib/storage/r2'

const execFileAsync = promisify(execFile)

export type SwapMode = 'mask_crop' | 'mask_first'

export interface SwapDefaults {
  mode: SwapMode
  variant: 'hyperswap_1c_256'
  pixelBoost: '512x512'
  photosPerActor: 1
}

/**
 * Locked Gate 1 / TEMPLATE-PIPELINE.md swap defaults:
 * - Solo (1 actor): mask_crop, hyperswap_1c_256, 512x512, 1 photo per actor
 * - Duo / Trio (2-3 actors): mask_first, hyperswap_1c_256, 512x512, 1 photo per actor
 */
export function lockedSwapDefaultsForActors(actorCount: number): SwapDefaults {
  return {
    mode: actorCount === 1 ? 'mask_crop' : 'mask_first',
    variant: 'hyperswap_1c_256',
    pixelBoost: '512x512',
    photosPerActor: 1,
  }
}

export interface SwapJobInput {
  renderId: string
  templateSlug: string
  duration: TemplateDuration
  templateVideoPath: string
  metadataPath: string
  maskPaths: string[]
  photos: string[]
  quality: '480p' | '720p' | '1080p'
  audioPath?: string | null
  defaults?: SwapDefaults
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
}

export interface SwapProvider {
  readonly name: string
  submit(job: SwapJobInput): Promise<{ jobId: string }>
  poll(jobId: string): Promise<SwapPollResult>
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

interface MockJobState {
  job: SwapJobInput
  submittedAt: number
  durationMs: number
  uploaded: boolean
  result?: SwapPollResult
  error?: string
}

/**
 * MockSwapProvider (Phase 7 local / $0 GPU):
 * - Advances queued -> running -> succeeded over `durationMs` (~10 s default).
 * - Writes real objects into R2_BUCKET_RENDERS under:
 *     renders/<renderId>/preview_720.mp4
 *     renders/<renderId>/clean_1080.mp4
 *     renders/<renderId>/poster.jpg (when local poster exists)
 * - Copies the corresponding beta template video (or muxes audio.mp4 if present).
 * - Both 720p and 1080p jobs produce BOTH masters so unlock never re-renders.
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
    const defaults = job.defaults ?? lockedSwapDefaultsForActors(job.photos.length)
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
    if (!state) {
      return { status: 'failed', error: `Unknown mock jobId: ${jobId}` }
    }
    if (state.error) return { status: 'failed', error: state.error }
    if (state.result) return state.result

    const elapsed = Date.now() - state.submittedAt
    if (elapsed < state.durationMs * 0.25) {
      return { status: 'queued' }
    }
    if (elapsed < state.durationMs) {
      return { status: 'running' }
    }

    if (!state.uploaded) {
      try {
        const previewKey = renderPreview720Key(state.job.renderId)
        const cleanKey = renderClean1080Key(state.job.renderId)
        const posterKey = renderPosterKey(state.job.renderId)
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

        if (!this.skipR2 && (this.r2Override || isR2Configured())) {
          const r2 = this.r2Override ?? getR2Storage()
          const hasAudio = fs.existsSync(localAudio)
          let videoBuf: Buffer
          if (fs.existsSync(localTemplateVideo)) {
            videoBuf = fs.readFileSync(localTemplateVideo)
          } else {
            videoBuf = await r2.getBuffer({
              bucket: 'scenes',
              key: state.job.templateVideoPath,
            })
          }
          if (hasAudio) {
            videoBuf = await muxAudioIfPresent(videoBuf, localAudio)
            audioKey = state.job.templateVideoPath.replace(/video\.mp4$/, 'audio.mp4')
          }

          const p1 = await r2.putBuffer({
            bucket: 'renders',
            key: previewKey,
            body: videoBuf,
            contentType: 'video/mp4',
          })
          const p2 = await r2.putBuffer({
            bucket: 'renders',
            key: cleanKey,
            body: videoBuf,
            contentType: 'video/mp4',
          })
          bytes720 = p1.bytes
          bytes1080 = p2.bytes

          if (fs.existsSync(localPoster)) {
            const p3 = await r2.putBuffer({
              bucket: 'renders',
              key: posterKey,
              body: fs.readFileSync(localPoster),
              contentType: 'image/jpeg',
            })
            bytesPoster = p3.bytes
          }
        }

        state.uploaded = true
        state.result = {
          status: 'succeeded',
          outputs: {
            preview720Key: previewKey,
            clean1080Key: cleanKey,
            posterKey: bytesPoster > 0 ? posterKey : undefined,
            audioKey,
            bytes: {
              preview720: bytes720 || undefined,
              clean1080: bytes1080 || undefined,
              poster: bytesPoster || undefined,
            },
          },
          costUsd: 0,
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
 * RealSwapProvider stub (Gate 5 / Phase 8):
 * Calls Runpod serverless endpoint using RUNPOD_API_KEY + RUNPOD_ENDPOINT_ID.
 * Passes locked defaults (Solo mask_crop, Duo/Trio mask_first, hyperswap_1c_256,
 * 512x512, 1 photo/actor) and produces both 720p preview & Path E clean 1080p masters.
 */
export class RealSwapProvider implements SwapProvider {
  readonly name = 'runpod'
  private readonly apiKey: string
  private readonly endpointId: string

  constructor(options?: { apiKey?: string; endpointId?: string }) {
    this.apiKey = options?.apiKey ?? process.env.RUNPOD_API_KEY ?? ''
    this.endpointId = options?.endpointId ?? process.env.RUNPOD_ENDPOINT_ID ?? ''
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
    const defaults = job.defaults ?? lockedSwapDefaultsForActors(job.photos.length)
    const res = await fetch(`https://api.runpod.ai/v2/${encodeURIComponent(this.endpointId)}/run`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        input: {
          render_id: job.renderId,
          template_slug: job.templateSlug,
          duration: job.duration,
          template_video_path: job.templateVideoPath,
          metadata_path: job.metadataPath,
          mask_paths: job.maskPaths,
          audio_path: job.audioPath ?? null,
          photos: job.photos,
          quality: job.quality,
          produce_both_masters: true,
          upscale_path: 'path_e_real_esrgan_x2',
          swap_defaults: {
            mode: defaults.mode,
            variant: defaults.variant,
            pixel_boost: defaults.pixelBoost,
            photos_per_actor: defaults.photosPerActor,
          },
          output_keys: {
            preview_720: renderPreview720Key(job.renderId),
            clean_1080: renderClean1080Key(job.renderId),
            poster: renderPosterKey(job.renderId),
          },
        },
      }),
    })
    if (!res.ok) {
      throw new Error(`Runpod submit failed (${res.status}): ${(await res.text()).slice(0, 400)}`)
    }
    const data = (await res.json()) as { id?: string }
    if (!data.id) throw new Error('Runpod submit response missing job id')
    return { jobId: data.id }
  }

  async poll(jobId: string): Promise<SwapPollResult> {
    this.assertConfigured()
    const res = await fetch(
      `https://api.runpod.ai/v2/${encodeURIComponent(this.endpointId)}/status/${encodeURIComponent(jobId)}`,
      { headers: { Authorization: `Bearer ${this.apiKey}` } },
    )
    if (!res.ok) {
      return { status: 'failed', error: `Runpod status failed (${res.status})` }
    }
    const data = (await res.json()) as {
      status?: string
      error?: string
      output?: { preview_720_key?: string; clean_1080_key?: string; poster_key?: string; cost_usd?: number }
    }
    switch (data.status) {
      case 'IN_QUEUE':
        return { status: 'queued' }
      case 'IN_PROGRESS':
        return { status: 'running' }
      case 'COMPLETED':
        return {
          status: 'succeeded',
          outputs: {
            preview720Key: data.output?.preview_720_key ?? '',
            clean1080Key: data.output?.clean_1080_key ?? '',
            posterKey: data.output?.poster_key,
          },
          costUsd: data.output?.cost_usd,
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
  if (process.env.PIPELINE_MOCK === 'true' || !process.env.RUNPOD_ENDPOINT_ID) {
    return new MockSwapProvider(options)
  }
  return new RealSwapProvider()
}
