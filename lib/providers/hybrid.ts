import type { HostedRequest, HostedResult, ProviderId } from './types'

type Tier = 'quality' | 'value' | 'premium'
export type Endpoint = {
  provider: Exclude<ProviderId, 'mock'>
  model: string
  task: HostedRequest['task']
  tier: Tier
  content_label: 'uncensored' | 'softened' | 'filtered'
  verified: boolean
}

// Logical catalog from the design brief. Deny by default pending per-endpoint review.
function candidate(provider: Endpoint['provider'], model: string, tier: Tier, task: Endpoint['task'] = 'video'): Endpoint {
  return { provider, model, tier, task, content_label: 'filtered', verified: false }
}
export const candidates = [
  candidate('sogni', 'wan3-uncensored', 'quality'),
  candidate('sogni', 'seedance-2-6-uncensored', 'premium'),
  candidate('sogni', 'minimax-h3', 'value'),
  candidate('sogni', 'happywan-uncensored', 'value'),
  candidate('spicyapi', 'wan-2.2-lora', 'value'),
  candidate('spicyapi', 'wan-3.0', 'quality'),
  candidate('spicyapi', 'qwen-image-2.1/edit', 'quality', 'still'),
  candidate('spicyapi', 'z-image-turbo-lora', 'value', 'still'),
  candidate('wiro', 'seedance-uncensored', 'premium'),
  candidate('runpod', 'wan22_remix_v3_scene_video', 'value'),
  candidate('spicyapi', 'bytedance/seedance-2.5-spicy/image-to-video', 'premium'),
  candidate('spicyapi', 'bytedance/seedance-2.0-spicy/image-to-video', 'quality'),
  candidate('spicyapi', 'bytedance/seedance-2.0-fast-spicy/image-to-video', 'value'),
  candidate('spicyapi', 'alibaba/wan-3.0/image-to-video', 'quality'),
  candidate('spicyapi', 'alibaba/wan-3.0/reference-to-video', 'quality'),
  candidate('spicyapi', 'alibaba/wan-2.2-spicy-lora/image-to-video', 'value'),
  candidate('spicyapi', 'spicyapi/head-swap-video-v2/video-edit', 'quality'),
  candidate('spicyapi', 'topaz/video-ai/frame-interpolation', 'value'),
  candidate('spicyapi', 'bytedance/seedream-5.5/edit', 'quality', 'still'),
  candidate('spicyapi', 'bytedance/seedream-5.5/text-to-image', 'quality', 'still'),
]

export type Transport = (endpoint: Endpoint, request: HostedRequest, key: string) => Promise<HostedResult>
export type Transports = Partial<Record<Endpoint['provider'], Transport>>
export async function routeHosted(request: HostedRequest, endpoints: readonly Endpoint[], adapters: Transports, valueFirst = false) {
  const seen = new Set<string>()
  const tiers = valueFirst ? ['value', 'quality', 'premium'] : ['quality', 'value', 'premium']
  for (const tier of tiers) {
    for (const endpoint of endpoints) {
      const { provider, model, task, verified, content_label } = endpoint
      const submit = adapters[provider]
      if (!submit || task !== request.task || tier !== endpoint.tier || !verified || content_label !== 'uncensored') continue
      const key = JSON.stringify([request.renderId, task, request.shot, request.take, provider, model])
      if (seen.has(key)) continue
      seen.add(key)
      // Only a definitive terminal response permits fallback. Transport errors propagate.
      const result = await submit(endpoint, request, key)
      if (result.status === 'success') return { endpoint, result }
      if (result.costUsd > 0) throw Error('Charged failure requires reconciliation')
      if (result.status !== 'refused' && result.status !== 'failed') throw Error('Unresolved provider submission')
    }
  }
  throw Error('No eligible provider succeeded')
}

export function planShots(seconds: 5 | 8, approvedFrameKey: string) {
  if (!approvedFrameKey.trim()) throw Error('First frame approval required')
  return (seconds === 8 ? [4, 4] : [5]).map((duration, shot) => ({ shot, seconds: duration, approvedFrameKey }))
}
