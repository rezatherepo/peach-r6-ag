import type { Capability, ProviderId } from '@/lib/providers/types'

/**
 * Ordered provider chain per capability. The first provider is the default;
 * the orchestrator walks the list when a job fails or times out before the first byte.
 */
export const ROUTING_TABLE: Record<Capability, readonly ProviderId[]> = {
  scene_video: ['runpod', 'spicyapi'],
  freeform_video: ['runpod', 'spicyapi'],
  freeform_video_ref: ['runpod', 'spicyapi'],
  photo_still: ['runpod', 'spicyapi'],
  face_swap: ['runpod'],
  upscale_1080p: ['runpod'],
  interpolate: ['runpod'],
  watermark_preview: ['runpod'],
}

export function providersFor(capability: Capability, options: { includeMock?: boolean } = {}): ProviderId[] {
  const chain = [...ROUTING_TABLE[capability]]
  if (options.includeMock && !chain.includes('mock')) chain.push('mock')
  return chain
}

export function nextProvider(capability: Capability, failed: readonly ProviderId[]): ProviderId | null {
  return ROUTING_TABLE[capability].find(id => !failed.includes(id)) ?? null
}