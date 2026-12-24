import { z } from 'zod'

export const CAPABILITIES = [
  'scene_video',
  'freeform_video',
  'freeform_video_ref',
  'photo_still',
  'face_swap',
  'upscale_1080p',
  'interpolate',
  'watermark_preview',
] as const
export type Capability = (typeof CAPABILITIES)[number]
export const capabilitySchema = z.enum(CAPABILITIES)

export const PROVIDER_IDS = ['runpod', 'spicyapi', 'sogni', 'wiro', 'mock'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]
export const providerIdSchema = z.enum(PROVIDER_IDS)

export const QUALITIES = ['480p', '720p', '1080p'] as const
export type ProviderQuality = (typeof QUALITIES)[number]
export const qualitySchema = z.enum(QUALITIES)

export const ORIENTATIONS = ['portrait', 'landscape'] as const
export type Orientation = (typeof ORIENTATIONS)[number]

/** Native Wan 2.2 playback rate. */
export const WAN_FPS = 16

/** Wan 2.2 latent length must be 4k + 1 frames; round to the nearest valid length. */
export function wanFrames(durationSeconds: number, fps: number = WAN_FPS): number {
  const raw = Math.max(1, Math.round(durationSeconds * fps)) + 1
  const k = Math.max(1, Math.round((raw - 1) / 4))
  return 4 * k + 1
}

const DIFFUSION_DIMENSIONS: Record<ProviderQuality, { short: number; long: number }> = {
  '480p': { short: 480, long: 848 },
  '720p': { short: 720, long: 1280 },
  '1080p': { short: 1088, long: 1920 },
}

const DELIVERY_DIMENSIONS: Record<ProviderQuality, { short: number; long: number }> = {
  '480p': { short: 480, long: 854 },
  '720p': { short: 720, long: 1280 },
  '1080p': { short: 1080, long: 1920 },
}

/**
 * Wan 2.2 diffusion dimensions (strictly divisible by 16 for VAE + patch stride):
 * 480p -> 480x848, 720p -> 720x1280, 1080p latent -> 1088x1920 (portrait; swapped for landscape).
 */
export function resolveDimensions(quality: ProviderQuality, orientation: Orientation): { width: number; height: number } {
  const { short, long } = DIFFUSION_DIMENSIONS[quality]
  return orientation === 'portrait' ? { width: short, height: long } : { width: long, height: short }
}

/** Final delivered container dimensions (mod-2 standard 9:16 / 16:9, e.g. 1080x1920 for 1080p clean output). */
export function resolveDeliveryDimensions(quality: ProviderQuality, orientation: Orientation): { width: number; height: number } {
  const { short, long } = DELIVERY_DIMENSIONS[quality]
  return orientation === 'portrait' ? { width: short, height: long } : { width: long, height: short }
}

export type RenderShape = { kind: 'video' | 'photo'; source: 'scene' | 'freeform' | 'photo'; hasRefVideo?: boolean }

export function capabilityForRender(shape: RenderShape): Capability {
  if (shape.kind === 'photo' || shape.source === 'photo') return 'photo_still'
  if (shape.source === 'freeform') return shape.hasRefVideo ? 'freeform_video_ref' : 'freeform_video'
  return 'scene_video'
}

/* -------------------------------------------------------------------------- */
/* RunPod worker contract (shared with worker/handler.py and worker/manifest.json) */
/* -------------------------------------------------------------------------- */

export const workerPhotoSchema = z.object({
  url: z.string().url(),
  role: z.enum(['identity', 'reference']).default('identity'),
})

export const workerConfigSchema = z.object({
  width: z.number().int().min(64).max(1920).optional(),
  height: z.number().int().min(64).max(1920).optional(),
  frames: z.number().int().min(5).max(1025).refine(n => (n - 1) % 4 === 0, 'Wan frame counts must be 4k + 1').optional(),
  fps: z.number().int().min(8).max(60).optional(),
  quality: qualitySchema.optional(),
  seed: z.number().int().min(0).max(4294967295).optional(),
  steps: z.number().int().min(1).max(50).optional(),
  cfg: z.number().min(0).max(20).optional(),
  shift: z.number().min(0).max(20).optional(),
  split_step: z.number().int().min(1).max(49).optional(),
  identity_weight: z.number().min(0).max(2).optional(),
  interp_multiplier: z.number().int().min(2).max(4).optional(),
  chunk_frames: z.number().int().min(1).max(256).optional(),
  skip_first_frames: z.number().int().min(0).optional(),
})

export const workerOutputTargetSchema = z.object({
  putUrl: z.string().url(),
  key: z.string().min(1),
  contentType: z.enum(['video/mp4', 'image/png', 'image/webp']).default('video/mp4'),
})

export const workerInputSchema = z.object({
  workflowKey: z.string().min(1),
  capability: capabilitySchema,
  inputs: z.object({
    photos: z.array(workerPhotoSchema).max(3),
    sourceClipUrl: z.string().url().optional(),
    refVideoUrl: z.string().url().optional(),
  }),
  prompt: z.string().max(2000).optional(),
  negativePrompt: z.string().max(2000).optional(),
  config: workerConfigSchema.default({}),
  output: workerOutputTargetSchema,
  callbackUrl: z.string().url().optional(),
})
export type WorkerInput = z.infer<typeof workerInputSchema>

export const workerErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
})
export type WorkerError = z.infer<typeof workerErrorSchema>

export const workerOutputSchema = z.object({
  ok: z.boolean(),
  outputKey: z.string().optional(),
  contentType: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  frames: z.number().int().optional(),
  fps: z.number().optional(),
  durationMs: z.number().int().optional(),
  comfyPromptId: z.string().optional(),
  workflowKey: z.string().optional(),
  error: workerErrorSchema.optional(),
})
export type WorkerOutput = z.infer<typeof workerOutputSchema>

/* -------------------------------------------------------------------------- */
/* Provider adapter interface (Phase 8.2)                                      */
/* -------------------------------------------------------------------------- */

export type ProviderJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export type GenerateResult = { providerJobId: string; provider: ProviderId; estimatedCostUsd: number }

export type PollResult = {
  status: ProviderJobStatus
  progress: number
  outputKey?: string
  error?: WorkerError
  costUsd?: number
}

export type WebhookEvent = {
  providerJobId: string
  status: ProviderJobStatus
  progress?: number
  outputKey?: string
  error?: WorkerError
}

export interface ProviderAdapter {
  readonly id: ProviderId
  supports(capability: Capability): boolean
  generate(input: WorkerInput): Promise<GenerateResult>
  poll(providerJobId: string): Promise<PollResult>
  parseWebhook(request: { headers: Record<string, string | undefined>; body: unknown }): WebhookEvent
  estimateCostUsd(input: WorkerInput): number
}
export type HostedRequest = {
  renderId: string
  task: 'still' | 'video'
  shot: number
  take: 0 | 1 | 2
  seconds: number
  loras: string[]
  assetKey: string
  prompt?: string
  quality?: ProviderQuality
  aspectRatio?: '9:16' | '16:9' | '1:1' | 'adaptive'
  lastAssetKey?: string
  referenceVideoKey?: string
  generateAudio?: boolean
  loraUrls?: Array<{ url: string; scale: number }>
}
export type HostedResult =
  | { status: 'success'; rawAsset: string; costUsd: number | undefined }
  | { status: 'refused'; costUsd: 0 }
  | { status: 'failed'; costUsd: number; chargedRefusal?: boolean }
