import { describe, expect, it } from 'vitest'
import { MODE_B_YAW_THRESHOLD, selectGenerationStrategy } from '@/lib/providers/mode-b'

describe('Mode B & cost-routing generation strategy', () => {
  it('routes frontal preset scenes to Mode A RunPod FaceFusion v2', () => {
    const strategy = selectGenerationStrategy({
      source: 'scene',
      kind: 'video',
      quality: '720p',
      durationSeconds: 5,
      maxActorYaw: 0.18,
      loraUrl: 'https://cdn.example/loras/actor.safetensors',
    })
    expect(strategy.mode).toBe('mode_a_faceswap')
    expect(strategy.provider).toBe('runpod')
    expect(strategy.model).toBe('hyperswap_1b_256')
  })

  it('routes >0.35 yaw or heavily occluded scenes with an actor LoRA to Mode B Wan 2.2 LoRA', () => {
    const strategy = selectGenerationStrategy({
      source: 'scene',
      kind: 'video',
      quality: '720p',
      durationSeconds: 8,
      maxActorYaw: MODE_B_YAW_THRESHOLD + 0.1,
      heavyOcclusion: true,
      loraUrl: 'https://cdn.example/loras/actor.safetensors',
    })
    expect(strategy.mode).toBe('mode_b_lora')
    expect(strategy.provider).toBe('spicyapi')
    expect(strategy.model).toBe('alibaba/wan-2.2-lora/image-to-video')
    expect(strategy.loraUrls).toEqual([{ url: 'https://cdn.example/loras/actor.safetensors', scale: 0.9 }])
    expect(strategy.postPolish).toBe('facefusion_v2')
  })

  it('routes >0.35 yaw without custom LoRA to Mode B Head-Swap v2 fallback', () => {
    const strategy = selectGenerationStrategy({
      source: 'scene',
      kind: 'video',
      quality: '720p',
      durationSeconds: 5,
      maxActorYaw: 0.45,
    })
    expect(strategy.mode).toBe('mode_b_lora')
    expect(strategy.provider).toBe('spicyapi')
    expect(strategy.model).toBe('spicyapi/head-swap-video-v2/video-edit')
    expect(strategy.postPolish).toBe('facefusion_v2')
  })

  it('routes Freeform Value, Flagship, Ref-Video, and Seedream 5.5 Still cleanly', () => {
    expect(
      selectGenerationStrategy({ source: 'freeform', kind: 'video', quality: '720p', durationSeconds: 5 }).mode,
    ).toBe('freeform_value')
    expect(
      selectGenerationStrategy({ source: 'freeform', kind: 'video', quality: '1080p', durationSeconds: 8 }).model,
    ).toBe('bytedance/seedance-2.5-spicy/image-to-video')
    expect(
      selectGenerationStrategy({ source: 'freeform', kind: 'video', quality: '720p', hasRefVideo: true }).model,
    ).toBe('alibaba/wan-3.0/reference-to-video')
    expect(
      selectGenerationStrategy({ source: 'photo', kind: 'photo', quality: '1080p', hasPhoto: true }).model,
    ).toBe('bytedance/seedream-5.5/edit')
  })
})
