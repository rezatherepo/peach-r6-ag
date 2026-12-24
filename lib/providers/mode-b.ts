export type GenerationMode = 'mode_a_faceswap' | 'mode_b_lora' | 'freeform_value' | 'freeform_flagship' | 'photo_still'

export type StrategyInput = {
  source: 'scene' | 'freeform' | 'photo'
  kind: 'video' | 'photo'
  quality: '480p' | '720p' | '1080p'
  durationSeconds?: number
  hasRefVideo?: boolean
  hasPhoto?: boolean
  maxActorYaw?: number
  heavyOcclusion?: boolean
  loraUrl?: string | null
  tierPreference?: 'value' | 'flagship'
}

export type GenerationStrategy = {
  mode: GenerationMode
  provider: 'runpod' | 'spicyapi'
  model: string
  reason: string
  estimatedUsdPerSecond: number
  loraUrls?: Array<{ url: string; scale: number }>
  postPolish: 'facefusion_v2' | 'none'
}

export const MODE_B_YAW_THRESHOLD = 0.35

/**
 * Selects optimal generation strategy across Mode A (RunPod FaceFusion 3.7.1 v2),
 * Mode B (SpicyAPI Wan 2.2 LoRA / Stand-In identity generation), and Freeform Flagship/Value.
 */
export function selectGenerationStrategy(input: StrategyInput): GenerationStrategy {
  if (input.source === 'photo' || input.kind === 'photo') {
    if (input.hasPhoto) {
      return {
        mode: 'photo_still',
        provider: 'spicyapi',
        model: 'bytedance/seedream-5.5/edit',
        reason: 'User portrait edit with Seedream 5.5 for lifelike skin and composition.',
        estimatedUsdPerSecond: 0.02,
        postPolish: 'none',
      }
    }
    return {
      mode: 'photo_still',
      provider: 'spicyapi',
      model: 'alibaba/z-image-turbo-lora/text-to-image',
      reason: 'Fast text-to-image still generation without a user face upload.',
      estimatedUsdPerSecond: 0.012,
      postPolish: 'none',
    }
  }

  if (input.source === 'freeform') {
    if (input.hasRefVideo) {
      return {
        mode: 'freeform_flagship',
        provider: 'spicyapi',
        model: 'alibaba/wan-3.0/reference-to-video',
        reason: 'Reference clip supplied; Wan 3.0 Reference-to-Video transfers camera & body motion.',
        estimatedUsdPerSecond: 0.12,
        postPolish: 'none',
      }
    }
    if (input.tierPreference === 'flagship' || input.quality === '1080p') {
      return {
        mode: 'freeform_flagship',
        provider: 'spicyapi',
        model: 'bytedance/seedance-2.5-spicy/image-to-video',
        reason: 'Flagship motion & temporal realism via Seedance 2.5 Spicy.',
        estimatedUsdPerSecond: 0.16,
        postPolish: 'none',
      }
    }
    const useWan3 = (input.durationSeconds ?? 8) > 8
    return {
      mode: 'freeform_value',
      provider: 'spicyapi',
      model: useWan3 ? 'alibaba/wan-3.0/image-to-video' : 'bytedance/seedance-2.0-fast-spicy/image-to-video',
      reason: 'Balanced cost & speed value routing via SpicyAPI.',
      estimatedUsdPerSecond: 0.06,
      postPolish: 'none',
    }
  }

  // Preset Scene: Mode B when strong profile turn (>0.35 yaw) or heavy occlusion
  const extremePose = (input.maxActorYaw ?? 0) > MODE_B_YAW_THRESHOLD || Boolean(input.heavyOcclusion)
  if (extremePose && input.loraUrl?.trim()) {
    return {
      mode: 'mode_b_lora',
      provider: 'spicyapi',
      model: 'alibaba/wan-2.2-lora/image-to-video',
      reason: 'Side profile / heavy occlusion exceeds 35 deg yaw; routing to Mode B Wan 2.2 Identity LoRA + FaceFusion polish.',
      estimatedUsdPerSecond: 0.0204,
      loraUrls: [{ url: input.loraUrl.trim(), scale: 0.9 }],
      postPolish: 'facefusion_v2',
    }
  }
  if (extremePose) {
    return {
      mode: 'mode_b_lora',
      provider: 'spicyapi',
      model: 'spicyapi/head-swap-video-v2/video-edit',
      reason: 'Extreme yaw (>35 deg) without pre-trained LoRA; routing to Mode B 3D Head-Swap v2.',
      estimatedUsdPerSecond: 0.1,
      postPolish: 'facefusion_v2',
    }
  }

  return {
    mode: 'mode_a_faceswap',
    provider: 'runpod',
    model: 'hyperswap_1b_256',
    reason: 'Preset template within frontal yaw bounds; Mode A RunPod FaceFusion 3.7.1 + LivePortrait restorer.',
    estimatedUsdPerSecond: 0.007,
    postPolish: 'facefusion_v2',
  }
}
