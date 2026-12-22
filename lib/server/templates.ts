import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { getServerEnv } from '@/lib/env'
import { getR2Storage, type R2Storage } from '@/lib/storage/r2'

export const templateDurationSchema = z.enum(['5s', '8s'])
export type TemplateDuration = z.infer<typeof templateDurationSchema>

export const catalogMapEntrySchema = z.object({
  templateSlug: z.string().min(1),
  cast: z.enum(['Solo', 'Duo', 'Trio']),
  actorCount: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  availableDurations: z.array(templateDurationSchema).min(1),
  defaultDuration: templateDurationSchema,
})

export const catalogMapSchema = z.object({
  bucket: z.string().min(1),
  mappings: z.record(z.string(), catalogMapEntrySchema),
})

export type CatalogMapEntry = z.infer<typeof catalogMapEntrySchema>
export type CatalogMap = z.infer<typeof catalogMapSchema>

export const templateActorSchema = z.object({
  actor_id: z.string().min(1),
  ref_frame: z.number().int().nonnegative(),
  ref_pos: z.number().int().nonnegative(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  face_size_px: z.number().positive(),
  gender_guess: z.string().optional(),
  best_hyperswap_variant: z.string().optional(),
  ref_face_distance: z.number().optional(),
  mask_video_path: z.string().min(1),
  mask_scale: z.number().optional(),
  z_order: z.number().int().nonnegative().optional(),
})

export const shotRules = z.object({
  maxYawDegrees: z.number().min(0).max(45),
  slowHeadMotion: z.literal(true),
  facesVisible: z.literal(true),
  handsClear: z.literal(true),
})

export const templateMetadataSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  frame_count: z.number().int().positive(),
  duration_seconds: z.number().positive(),
  actor_count: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  shot_rules: shotRules.optional(),
  authoring_warnings: z.array(z.string()).default([]),
  actors: z.array(templateActorSchema).min(1),
  acceptance: z
    .object({
      status: z.string(),
      waiver: z.string().optional(),
    })
    .optional(),
})

export type TemplateMetadata = z.infer<typeof templateMetadataSchema>

export class TemplateUnavailableError extends Error {
  readonly code = 'TEMPLATE_UNAVAILABLE' as const
  readonly status = 409 as const
  constructor(message: string) {
    super(message)
    this.name = 'TemplateUnavailableError'
  }
}

export interface ResolvedTemplate {
  sceneSlug: string
  templateSlug: string
  duration: TemplateDuration
  bucket: string
  videoKey: string
  metadataKey: string
  posterKey: string
  maskKeys: string[]
  audioKey: string | null
  metadata: TemplateMetadata
}

export function normalizeDurationKey(durationSeconds?: number | string | null): TemplateDuration | null {
  if (durationSeconds === 5 || durationSeconds === '5' || durationSeconds === '5s') return '5s'
  if (durationSeconds === 8 || durationSeconds === '8' || durationSeconds === '8s') return '8s'
  return null
}

export function templateKeyPrefix(templateSlug: string, duration: TemplateDuration): string {
  return `templates/${templateSlug}/${duration}`
}

export function getCatalogMapPath(repoRoot = process.cwd()): string {
  return path.join(repoRoot, 'templates', 'beta', 'catalog_map.json')
}

export function loadCatalogMap(repoRoot = process.cwd()): CatalogMap {
  const filePath = getCatalogMapPath(repoRoot)
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  return catalogMapSchema.parse(raw)
}

export function getMappedTemplateEntry(
  sceneSlug: string,
  catalogMap: CatalogMap = loadCatalogMap(),
): CatalogMapEntry | null {
  return catalogMap.mappings[sceneSlug] ?? null
}

export function loadLocalTemplateMetadata(
  templateSlug: string,
  duration: TemplateDuration,
  repoRoot = process.cwd(),
): TemplateMetadata {
  const metaPath = path.join(repoRoot, 'templates', 'beta', templateSlug, duration, 'metadata.json')
  if (!fs.existsSync(metaPath)) {
    throw new TemplateUnavailableError(`Template metadata missing for ${templateSlug}/${duration}`)
  }
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  return templateMetadataSchema.parse(raw)
}

export function resolveLocalAudioPath(
  templateSlug: string,
  duration: TemplateDuration,
  repoRoot = process.cwd(),
): string | null {
  const audioPath = path.join(repoRoot, 'templates', 'beta', templateSlug, duration, 'audio.mp4')
  return fs.existsSync(audioPath) ? audioPath : null
}

/**
 * Resolves a catalog scene + requested duration to the R2 template contract
 * defined in docs/plan/TEMPLATE-PIPELINE.md.
 *
 * Throws typed `TemplateUnavailableError` (HTTP 409 TEMPLATE_UNAVAILABLE)
 * if the scene has no mapped template or the requested duration is unavailable.
 */
export async function resolveTemplateForScene(params: {
  sceneSlug: string
  durationSeconds?: number | string | null
  catalogMap?: CatalogMap
  r2?: Pick<R2Storage, 'getBuffer' | 'head'>
  repoRoot?: string
}): Promise<ResolvedTemplate> {
  const repoRoot = params.repoRoot ?? process.cwd()
  const catalogMap = params.catalogMap ?? loadCatalogMap(repoRoot)
  const entry = catalogMap.mappings[params.sceneSlug]
  if (!entry) {
    throw new TemplateUnavailableError(
      `Scene "${params.sceneSlug}" does not have a rendered template yet.`,
    )
  }

  let duration: TemplateDuration
  if (params.durationSeconds === undefined || params.durationSeconds === null) {
    duration = entry.defaultDuration
  } else {
    const normalized = normalizeDurationKey(params.durationSeconds)
    if (!normalized || !entry.availableDurations.includes(normalized)) {
      throw new TemplateUnavailableError(
        `Duration ${String(params.durationSeconds)} is not available for scene "${params.sceneSlug}" (available: ${entry.availableDurations.join(', ')}).`,
      )
    }
    duration = normalized
  }

  const envBucket = (() => {
    try {
      return getServerEnv().R2_BUCKET_SCENES?.trim()
    } catch {
      return undefined
    }
  })()
  const bucket = envBucket || catalogMap.bucket || 'peach-scenes-public-dev'
  const prefix = templateKeyPrefix(entry.templateSlug, duration)
  const videoKey = `${prefix}/video.mp4`
  const metadataKey = `${prefix}/metadata.json`
  const posterKey = `${prefix}/poster.jpg`

  const localMetaPath = path.join(repoRoot, 'templates', 'beta', entry.templateSlug, duration, 'metadata.json')
  const raw = fs.existsSync(localMetaPath)
    ? fs.readFileSync(localMetaPath, 'utf8')
    : (await (params.r2 ?? getR2Storage()).getBuffer({ bucket, key: metadataKey })).toString('utf8')
  let metadata: TemplateMetadata
  try {
    metadata = templateMetadataSchema.parse(JSON.parse(raw))
  } catch {
    throw new TemplateUnavailableError('Invalid template metadata.')
  }
  const approval = metadata.acceptance
  const accepted = approval?.status === 'pass' ||
    (approval?.status === 'pass_with_waiver' && approval.waiver?.trim())
  if (!accepted || !entry.availableDurations.includes(duration) ||
      metadata.actor_count !== entry.actorCount || metadata.actors.length !== metadata.actor_count ||
      new Set(metadata.actors.map(a => a.ref_pos)).size !== metadata.actor_count ||
      metadata.actors.some((a, i) => a.actor_id !== `actor_${i + 1}` || a.ref_frame >= metadata.frame_count ||
        a.ref_pos >= metadata.actor_count || a.mask_video_path !== `masks/actor_${i + 1}.mp4`) ||
      metadata.authoring_warnings.length || metadata.fps !== 24 ||
      metadata.frame_count !== (duration === '5s' ? 121 : 193)) {
    throw new TemplateUnavailableError('Template has not passed release checks.')
  }

  const maskKeys = metadata.actors.map(a => `${prefix}/${a.mask_video_path.replace(/^\/+/, '')}`)

  let audioKey: string | null = null
  const candidateAudioKey = `${prefix}/audio.mp4`
  if (params.r2) {
    try {
      const headRes = await params.r2.head({ bucket, key: candidateAudioKey })
      if (headRes.exists) audioKey = candidateAudioKey
    } catch {
      audioKey = null
    }
  } else if (resolveLocalAudioPath(entry.templateSlug, duration, repoRoot)) {
    audioKey = candidateAudioKey
  }

  return {
    sceneSlug: params.sceneSlug,
    templateSlug: entry.templateSlug,
    duration,
    bucket,
    videoKey,
    metadataKey,
    posterKey,
    maskKeys,
    audioKey,
    metadata,
  }
}

export function buildTemplateSceneAssetRows(
  sceneId: string,
  entry: CatalogMapEntry,
  duration: TemplateDuration,
  repoRoot = process.cwd(),
): Array<{
  sceneId: string
  kind: 'template_video' | 'template_metadata' | 'template_mask' | 'poster'
  r2Key: string
  width: number | null
  height: number | null
  durationMs: number | null
  bytes: number | null
}> {
  const dir = path.join(repoRoot, 'templates', 'beta', entry.templateSlug, duration)
  const prefix = templateKeyPrefix(entry.templateSlug, duration)
  const metadata = loadLocalTemplateMetadata(entry.templateSlug, duration, repoRoot)
  const statBytes = (p: string) => (fs.existsSync(p) ? fs.statSync(p).size : null)

  const rows: Array<{
    sceneId: string
    kind: 'template_video' | 'template_metadata' | 'template_mask' | 'poster'
    r2Key: string
    width: number | null
    height: number | null
    durationMs: number | null
    bytes: number | null
  }> = [
    {
      sceneId,
      kind: 'template_video',
      r2Key: `${prefix}/video.mp4`,
      width: metadata.width,
      height: metadata.height,
      durationMs: Math.round(metadata.duration_seconds * 1000),
      bytes: statBytes(path.join(dir, 'video.mp4')),
    },
    {
      sceneId,
      kind: 'template_metadata',
      r2Key: `${prefix}/metadata.json`,
      width: null,
      height: null,
      durationMs: null,
      bytes: statBytes(path.join(dir, 'metadata.json')),
    },
    {
      sceneId,
      kind: 'poster',
      r2Key: `${prefix}/poster.jpg`,
      width: metadata.width,
      height: metadata.height,
      durationMs: null,
      bytes: statBytes(path.join(dir, 'poster.jpg')),
    },
  ]

  for (const actor of metadata.actors) {
    const relMask = actor.mask_video_path.replace(/^\/+/, '')
    rows.push({
      sceneId,
      kind: 'template_mask',
      r2Key: `${prefix}/${relMask}`,
      width: metadata.width,
      height: metadata.height,
      durationMs: Math.round(metadata.duration_seconds * 1000),
      bytes: statBytes(path.join(dir, relMask)),
    })
  }

  return rows
}
