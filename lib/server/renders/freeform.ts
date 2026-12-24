import 'server-only'

import { candidates, type Endpoint } from '@/lib/providers/hybrid'
import type { HostedResult } from '@/lib/providers/types'
import { metered } from '@/lib/server/renders/calls'
import {
  spicy,
  SPICY_SEEDANCE20_FAST_SPICY,
  SPICY_SEEDANCE25_SPICY,
  SPICY_SEEDREAM55_EDIT,
  SPICY_STILL,
  SPICY_WAN3_REF_VIDEO,
  SPICY_WAN3_VIDEO,
  type LiveConfig,
} from '@/lib/server/providers/live'
import type { SqlExecutor } from '@/lib/server/ledger'
import type { R2Storage } from '@/lib/storage/r2'

export const DEFAULT_FREEFORM_BUDGET_USD = Number(process.env.PEACH_FREEFORM_MAX_USD ?? 2.5)

export type FreeformExecutionParams = {
  renderId: string
  source: 'freeform' | 'photo'
  kind: 'video' | 'photo'
  quality: '480p' | '720p' | '1080p'
  durationSeconds: number
  prompt: string
  assetKey?: string | null
  referenceVideoKey?: string | null
  qualityTier?: 'value' | 'flagship'
}

export type FreeformOutputs = {
  preview720Key: string
  clean1080Key: string
  posterKey?: string
  audioKey?: string | null
  bytes?: { preview720?: number; clean1080?: number; poster?: number }
  provider: string
  callKey: string
  costUsd?: number
}

export type FreeformRunner = (params: {
  executor: SqlExecutor
  storage: Pick<R2Storage, 'createPresignedGetUrl' | 'getBuffer' | 'putBuffer'> | null
  input: FreeformExecutionParams
  attemptCount: number
}) => Promise<FreeformOutputs>

function resolveSpicyHosts(): string[] {
  const raw = process.env.PEACH_RESULT_HOSTS ?? 'files.spicyapi.ai,tempfile.aiquickdraw.com,cdn.spicyapi.org'
  return raw
    .split(',')
    .map(h => h.trim())
    .filter(Boolean)
}

export function selectFreeformModel(input: FreeformExecutionParams): {
  endpoint: Endpoint
  task: 'video' | 'still'
} {
  if (input.source === 'photo' || input.kind === 'photo') {
    const model = input.assetKey?.trim() ? SPICY_SEEDREAM55_EDIT : SPICY_STILL
    const match =
      candidates.find(e => e.provider === 'spicyapi' && e.model === model) ??
      (model === SPICY_STILL
        ? {
            provider: 'spicyapi' as const,
            task: 'still' as const,
            tier: 'value' as const,
            model: SPICY_STILL,
            content_label: 'uncensored' as const,
            verified: true,
          }
        : undefined)
    if (!match) throw Error(`Missing still endpoint (${model}) in hybrid catalog`)
    return { endpoint: match, task: 'still' }
  }

  if (input.referenceVideoKey) {
    const match = candidates.find(e => e.provider === 'spicyapi' && e.model === SPICY_WAN3_REF_VIDEO)
    if (!match) throw Error('Missing Wan 3.0 reference-to-video endpoint in hybrid catalog')
    return { endpoint: match, task: 'video' }
  }

  const desiredModel =
    input.qualityTier === 'flagship' || input.quality === '1080p'
      ? SPICY_SEEDANCE25_SPICY
      : input.durationSeconds > 8
        ? SPICY_WAN3_VIDEO
        : SPICY_SEEDANCE20_FAST_SPICY

  const match =
    candidates.find(e => e.provider === 'spicyapi' && e.model === desiredModel) ??
    candidates.find(e => e.provider === 'spicyapi' && e.model === SPICY_WAN3_VIDEO)
  if (!match) throw Error(`Missing SpicyAPI freeform endpoint for ${desiredModel}`)
  return { endpoint: match, task: 'video' }
}

/**
 * Live runner for `freeform_video`, `freeform_video_ref`, and `photo_still` using SpicyAPI.
 * Uses `metered()` (`reserveCall` / `settleCall`) so every SpicyAPI attempt is tracked
 * in `public.provider_calls` with atomic per-render USD budget ceiling enforcement.
 */
export const executeLiveFreeformSpicy: FreeformRunner = async ({
  executor,
  storage,
  input,
  attemptCount,
}) => {
  const apiKey = process.env.SPICYAPI_KEY?.trim()
  if (!apiKey) throw Error('SPICYAPI_KEY is required for live Freeform generation')
  if (!storage) throw Error('R2 storage is required for live Freeform generation')

  const hosts = resolveSpicyHosts()
  if (!hosts.length) throw Error('PEACH_RESULT_HOSTS must specify trusted provider hosts')

  let reservedUsd = 0
  const config: LiveConfig = {
    fetch,
    storage,
    hosts,
    authorize: async (_key, maxChargeUsd) => {
      const res = await executor.query<{ spent: string | number }>(
        `select coalesce(sum(coalesce(cost_usd, 0)), 0)::float8 as spent
         from public.provider_calls
         where render_id = $1`,
        [input.renderId],
      )
      const spent = Number(res.rows[0]?.spent ?? 0) + reservedUsd
      if (spent + maxChargeUsd > DEFAULT_FREEFORM_BUDGET_USD) {
        throw Error(
          `Freeform budget ceiling ($${DEFAULT_FREEFORM_BUDGET_USD.toFixed(2)}) reached at $${spent.toFixed(2)}`,
        )
      }
      reservedUsd += maxChargeUsd
    },
    accepted: async (key, jobId) => {
      await executor.query(
        'update public.provider_calls set external_id = $2 where idempotency_key = $1',
        [key, jobId],
      )
    },
  }

  const send = metered(executor, spicy(config, apiKey, { benchmarkOnly: false }))
  const selection = selectFreeformModel(input)
  const clampedTake = (attemptCount <= 0 ? 0 : attemptCount === 1 ? 1 : 2) as 0 | 1 | 2

  let openingAssetKey = input.assetKey?.trim() || ''
  let keyframeCost = 0
  if (selection.task === 'video' && !openingAssetKey && !input.referenceVideoKey) {
    const stillEndpoint: Endpoint = {
      provider: 'spicyapi',
      task: 'still',
      tier: 'value',
      model: SPICY_STILL,
      content_label: 'uncensored',
      verified: true,
    }
    const frameKey = JSON.stringify([input.renderId, 'freeform-keyframe', attemptCount])
    const frameRes: HostedResult = await send(
      stillEndpoint,
      {
        renderId: input.renderId,
        task: 'still',
        shot: 0,
        take: clampedTake,
        seconds: 0,
        loras: [],
        assetKey: '',
        prompt: input.prompt,
        quality: input.quality,
        aspectRatio: '9:16',
      },
      frameKey,
    )
    if (frameRes.status !== 'success' || !frameRes.rawAsset) {
      throw Error(`Opening still generation ended with status=${frameRes.status}`)
    }
    openingAssetKey = frameRes.rawAsset
    keyframeCost = frameRes.costUsd ?? 0
  }

  const callKey = JSON.stringify([input.renderId, selection.task, attemptCount])
  const res: HostedResult = await send(
    { ...selection.endpoint, content_label: 'uncensored', verified: true },
    {
      renderId: input.renderId,
      task: selection.task,
      shot: 0,
      take: clampedTake,
      seconds: selection.task === 'still' ? 0 : input.durationSeconds,
      loras: [],
      assetKey: openingAssetKey,
      referenceVideoKey: input.referenceVideoKey ?? undefined,
      prompt: input.prompt,
      quality: input.quality,
      aspectRatio: '9:16',
      generateAudio: selection.task === 'video',
    },
    callKey,
  )

  if (res.status !== 'success' || !res.rawAsset) {
    throw Error(`SpicyAPI freeform generation failed with status=${res.status}`)
  }

  const ext = selection.task === 'still' ? 'jpg' : 'mp4'
  const contentType = selection.task === 'still' ? 'image/jpeg' : 'video/mp4'
  const previewKey = `renders/${input.renderId}/preview_720.${ext}`
  const cleanKey = `renders/${input.renderId}/clean_1080.${ext}`
  const posterKey = `renders/${input.renderId}/poster.jpg`

  const masterBuf = await storage.getBuffer({ bucket: 'renders', key: res.rawAsset })
  const [previewPut, cleanPut] = await Promise.all([
    storage.putBuffer({ bucket: 'renders', key: previewKey, body: masterBuf, contentType }),
    storage.putBuffer({ bucket: 'renders', key: cleanKey, body: masterBuf, contentType }),
  ])

  let posterBytes: number | undefined
  if (selection.task === 'still') {
    const posterPut = await storage.putBuffer({
      bucket: 'renders',
      key: posterKey,
      body: masterBuf,
      contentType: 'image/jpeg',
    })
    posterBytes = posterPut.bytes
  } else if (openingAssetKey.startsWith(`renders/${input.renderId}/`)) {
    const posterBuf = await storage.getBuffer({ bucket: 'renders', key: openingAssetKey }).catch(() => null)
    if (posterBuf) {
      const posterPut = await storage.putBuffer({
        bucket: 'renders',
        key: posterKey,
        body: posterBuf,
        contentType: 'image/jpeg',
      })
      posterBytes = posterPut.bytes
    }
  }

  const totalCost =
    typeof res.costUsd === 'number'
      ? Number((res.costUsd + keyframeCost).toFixed(6))
      : undefined

  return {
    preview720Key: previewKey,
    clean1080Key: cleanKey,
    ...(posterBytes ? { posterKey } : {}),
    bytes: {
      preview720: previewPut.bytes,
      clean1080: cleanPut.bytes,
      ...(posterBytes ? { poster: posterBytes } : {}),
    },
    provider: 'spicyapi',
    callKey,
    costUsd: totalCost,
  }
}
