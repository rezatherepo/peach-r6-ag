import { planShots, routeHosted, type Endpoint, type Transports } from '@/lib/providers/hybrid'
import type { SqlQueryClient } from '@/lib/server/ledger'
import { shotRules, templateMetadataSchema } from '@/lib/server/templates'
import { metered } from './calls'
import { requireFaces } from './consent'

export type HostedGeneration = {
  benchmark?: { renderId: string; accepted: (key: string, job: string) => Promise<void> }
  endpoints: readonly Endpoint[]
  adapters: Transports
  loras: string[]
  approve: (frameKey: string) => Promise<boolean>
  // Author fresh actor masks for the actual footage, even for a single shot.
  prepare: (shots: string[], take: number) => Promise<{
    videoKey: string; metadataKey: string; metadata: unknown; maskKeys: string[]; audioKey: string | null
  }>
}

export async function startHosted(db: SqlQueryClient, generation: HostedGeneration, renderId: string,
  references: string[], sceneKey: string, seconds: 5 | 8) {
  const { endpoints, adapters, loras } = generation
  const routes: Transports = {}
  for (const name of ['sogni', 'spicyapi', 'wiro', 'runpod'] as const) {
    const send = adapters[name]
    if (send) routes[name] = metered(db, async (endpoint, request, key) => {
      await requireFaces(db, renderId, references)
      const result = await send(endpoint, request, key)
      if (result.status === 'success' && (!result.rawAsset.startsWith('renders/' + renderId + '/') || /[:?#]|\.\./.test(result.rawAsset))) {
        throw Error('Provider did not persist the asset to the render namespace')
      }
      return result
    })
  }
  const still = await routeHosted({ task: 'still', renderId, seconds: 0, loras, shot: 0,
    take: 0, assetKey: sceneKey }, endpoints, routes)
  if (!await generation.approve(still.result.rawAsset)) throw Error('First frame rejected')
  const plan = generation.benchmark
    ? [{ shot: 0, seconds, approvedFrameKey: still.result.rawAsset }]
    : planShots(seconds, still.result.rawAsset)
  return async (take: 0 | 1 | 2) => {
    const clips: string[] = []
    for (const shot of plan) {
      const video = await routeHosted({ task: 'video', renderId, seconds: shot.seconds,
        loras, shot: shot.shot, take, assetKey: shot.approvedFrameKey }, endpoints, routes, Boolean(generation.benchmark))
      clips.push(video.result.rawAsset)
    }
    const assets = await generation.prepare(clips, take)
    const metadata = templateMetadataSchema.parse(assets.metadata)
    shotRules.parse(metadata.shot_rules)
    if (metadata.actor_count !== references.length || metadata.actors.length !== references.length ||
      assets.maskKeys.length !== references.length || metadata.acceptance?.status !== 'pass' ||
      metadata.authoring_warnings.length || metadata.fps !== 24 || metadata.frame_count !== seconds * 24 + 1 ||
      new Set(metadata.actors.map(a => a.ref_pos)).size !== references.length ||
      metadata.actors.some((a, i) => a.actor_id !== 'actor_' + (i + 1) || a.ref_pos >= references.length ||
        a.ref_frame >= metadata.frame_count || a.mask_video_path !== 'masks/actor_' + (i + 1) + '.mp4')) {
      throw Error('Invalid generated scene')
    }
    for (const key of [assets.videoKey, assets.metadataKey, ...assets.maskKeys, ...(assets.audioKey ? [assets.audioKey] : [])]) {
      if (!key.startsWith('renders/' + renderId + '/') || /[:?#]|\.\./.test(key)) throw Error('Invalid prepared asset')
    }
    return { ...assets, metadata }
  }
}
