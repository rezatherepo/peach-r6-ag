import type { Scene } from './data'

export type Quality = '720p' | '1080p'
export function quoteFor(scene: Pick<Scene, 'durationSeconds'>, quality: Quality) {
  const base = scene.durationSeconds === 8 ? 200 : 400
  return quality === '1080p' ? base * 2 : base
}
export function cleanUnlockCost(scene: Pick<Scene, 'durationSeconds'>) {
  return scene.durationSeconds === 8 ? 200 : 400
}

export type FreeformQuality = '480p' | '720p' | '1080p'
export function freeformQuote({
  durationSeconds,
  quality,
  refVideoSeconds = 0,
  kind = 'video',
  hasPhoto = false,
}: {
  durationSeconds: number
  quality: FreeformQuality
  refVideoSeconds?: number
  kind?: 'video' | 'photo'
  hasPhoto?: boolean
}) {
  if (kind === 'photo') return quality === '1080p' ? 60 : 30
  const perSecond = quality === '480p' ? 12 : quality === '720p' ? 25 : 50
  const photoCost = hasPhoto ? 30 : 0
  return Math.round(durationSeconds * perSecond + Math.min(5, Math.max(0, refVideoSeconds)) * 110 + photoCost)
}

export function freeformPlanLocked(plan: string, durationSeconds: number, quality: FreeformQuality, kind: 'video' | 'photo' = 'video') {
  const normalized = plan.trim().toLowerCase()
  if (normalized !== 'starter' && normalized !== 'free') return false
  return quality === '1080p' || (kind === 'video' && durationSeconds > 8)
}

export function freeformLockReason(plan: string, durationSeconds: number, quality: FreeformQuality, kind: 'video' | 'photo' = 'video'): string | null {
  if (!freeformPlanLocked(plan, durationSeconds, quality, kind)) return null
  if (quality === '1080p') return 'Studio plan required for 1080p output.'
  return 'Studio plan required for videos longer than 8 seconds.'
}
