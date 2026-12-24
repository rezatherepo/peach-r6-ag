import 'server-only'

import { z } from 'zod'
import { STUDIO_EVENTS } from '@/lib/analytics'
import { cleanUnlockCost, quoteFor } from '@/lib/pricing'
import { filterAndSortScenes, type CatalogSceneItem, type SceneListFilter } from '@/lib/scenes-query'
import type { SqlExecutor } from '@/lib/server/ledger'
import { getMappedTemplateEntry, loadCatalogMap } from '@/lib/server/templates'

export const eventTrackSchema = z.object({
  event: z.enum(STUDIO_EVENTS),
  props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  path: z.string().trim().max(300).optional(),
  anonId: z.string().trim().min(1).max(120).optional(),
})

type RawSceneRow = {
  id: string
  slug: string
  title: string
  tagline: string
  description: string
  duration_seconds: number
  cast_type: string
  reference_count: number
  required_plan: string
  is_new: boolean
  is_try_free: boolean
  popularity: number
  tint: { from?: string; to?: string; accent?: string } | null
}

function buildPublicAssetUrl(r2Key: string | undefined): string | null {
  if (!r2Key) return null
  const base = process.env.R2_PUBLIC_SCENES_URL?.trim()
  if (!base) return null
  return `${base.replace(/\/$/, '')}/${r2Key.replace(/^\//, '')}`
}

function formatCast(castType: string): 'Solo' | 'Duo' | 'Trio' {
  const c = castType.trim().toLowerCase()
  if (c === 'duo') return 'Duo'
  if (c === 'trio') return 'Trio'
  return 'Solo'
}

function formatPlan(plan: string): 'Starter' | 'Studio' {
  return plan.trim().toLowerCase() === 'studio' ? 'Studio' : 'Starter'
}

async function fetchPublishedSceneRows(executor: SqlExecutor): Promise<CatalogSceneItem[]> {
  const [scenesRes, catRes, assetRes] = await Promise.all([
    executor.query<RawSceneRow>(
      `select id, slug, title, tagline, description, duration_seconds, cast_type, reference_count,
              required_plan, is_new, is_try_free, popularity, tint
       from public.scenes
       where status = 'published'
       order by popularity desc`,
    ),
    executor.query<{ scene_id: string; label: string }>(
      `select sc.scene_id, c.label
       from public.scene_categories sc
       join public.categories c on c.id = sc.category_id
       order by c.sort_order asc`,
    ),
    executor.query<{ scene_id: string; kind: string; r2_key: string }>(
      `select scene_id, kind, r2_key
       from public.scene_assets
       where kind in ('poster', 'preview_mp4')`,
    ),
  ])

  const catMap = new Map<string, string[]>()
  for (const row of catRes.rows) {
    const arr = catMap.get(row.scene_id) ?? []
    arr.push(row.label)
    catMap.set(row.scene_id, arr)
  }

  const assetMap = new Map<string, { poster?: string; preview_mp4?: string }>()
  for (const row of assetRes.rows) {
    const entry = assetMap.get(row.scene_id) ?? {}
    if (row.kind === 'poster' && !entry.poster) entry.poster = row.r2_key
    if (row.kind === 'preview_mp4' && !entry.preview_mp4) entry.preview_mp4 = row.r2_key
    assetMap.set(row.scene_id, entry)
  }

  let catalogMap: ReturnType<typeof loadCatalogMap> | null = null
  try {
    catalogMap = loadCatalogMap()
  } catch {
    catalogMap = null
  }

  return scenesRes.rows.map(row => {
    const assets = assetMap.get(row.id)
    const refCount = row.reference_count === 3 ? 3 : row.reference_count === 2 ? 2 : 1
    const tpl = catalogMap ? getMappedTemplateEntry(row.slug, catalogMap) : null
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      tagline: row.tagline,
      description: row.description,
      durationSeconds: (row.duration_seconds === 15 ? 15 : 8) as 8 | 15,
      cast: formatCast(row.cast_type),
      referenceCount: refCount,
      requiredPlan: formatPlan(row.required_plan),
      isNew: Boolean(row.is_new),
      isTryFree: Boolean(row.is_try_free),
      popularity: Number(row.popularity) || 0,
      categories: catMap.get(row.id) ?? [],
      tint: row.tint && typeof row.tint === 'object' ? row.tint : {},
      posterUrl: buildPublicAssetUrl(assets?.poster),
      previewUrl: buildPublicAssetUrl(assets?.preview_mp4),
      hasTemplate: Boolean(tpl),
      availableDurations: tpl?.availableDurations ?? [],
      defaultDuration: tpl?.defaultDuration ?? null,
    }
  })
}

export async function listPublishedScenes(executor: SqlExecutor, filter: SceneListFilter) {
  const all = await fetchPublishedSceneRows(executor)
  return filterAndSortScenes(all, filter)
}

export async function getPublishedSceneDetail(executor: SqlExecutor, slugOrId: string) {
  const all = await fetchPublishedSceneRows(executor)
  const target = all.find(s => s.slug === slugOrId || s.id === slugOrId)
  if (!target) return null

  const [versionRes, priceRes] = await Promise.all([
    executor.query<{ id: string; version: number; capability: string; provider: string | null; workflow_key: string | null }>(
      `select id, version, capability, provider, workflow_key
       from public.scene_versions
       where scene_id = $1 and status = 'active'
       limit 1`,
      [target.id],
    ),
    executor.query<{ peaches_cost_720p: number; peaches_cost_1080p: number; clean_unlock_cost: number }>(
      'select peaches_cost_720p, peaches_cost_1080p, clean_unlock_cost from public.scene_prices where scene_id = $1 limit 1',
      [target.id],
    ),
  ])

  const priceRow = priceRes.rows[0]
  const activeVersion = versionRes.rows[0]
    ? {
        id: versionRes.rows[0].id,
        version: Number(versionRes.rows[0].version),
        capability: versionRes.rows[0].capability,
        provider: versionRes.rows[0].provider,
        workflowKey: versionRes.rows[0].workflow_key,
      }
    : null

  const pricing = {
    base720p: priceRow?.peaches_cost_720p ?? quoteFor({ durationSeconds: target.durationSeconds }, '720p'),
    base1080p: priceRow?.peaches_cost_1080p ?? quoteFor({ durationSeconds: target.durationSeconds }, '1080p'),
    cleanUnlock: priceRow?.clean_unlock_cost ?? cleanUnlockCost({ durationSeconds: target.durationSeconds }),
  }

  const targetCats = new Set(target.categories)
  const related = all
    .filter(s => s.id !== target.id)
    .sort((a, b) => {
      const overlapA = a.categories.filter(c => targetCats.has(c)).length
      const overlapB = b.categories.filter(c => targetCats.has(c)).length
      if (overlapB !== overlapA) return overlapB - overlapA
      return b.popularity - a.popularity
    })
    .slice(0, 4)

  let template: {
    templateSlug: string
    actorCount: 1 | 2 | 3
    availableDurations: Array<'5s' | '8s'>
    defaultDuration: '5s' | '8s'
  } | null = null
  try {
    const entry = getMappedTemplateEntry(target.slug, loadCatalogMap())
    if (entry) {
      template = {
        templateSlug: entry.templateSlug,
        actorCount: entry.actorCount,
        availableDurations: entry.availableDurations,
        defaultDuration: entry.defaultDuration,
      }
    }
  } catch {
    template = null
  }

  return { scene: target, activeVersion, pricing, related, template }
}

export async function listFeatureFlags(executor: SqlExecutor) {
  const res = await executor.query<{ key: string; enabled: boolean; value: unknown; updated_at: string | Date }>(
    'select key, enabled, value, updated_at from public.feature_flags order by key asc',
  )
  const flags: Record<string, boolean> = {}
  const items = res.rows.map(row => {
    flags[row.key] = Boolean(row.enabled)
    return {
      key: row.key,
      enabled: Boolean(row.enabled),
      value: row.value ?? null,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    }
  })
  return { flags, items }
}

export async function recordAnalyticsEvent(params: {
  executor: SqlExecutor
  userId: string | null
  body: unknown
}): Promise<{ status: 201; id: number } | { status: 400; error: string }> {
  const parsed = eventTrackSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message || 'Invalid analytics event' }
  }

  const res = await params.executor.query<{ id: string | number }>(
    `insert into public.analytics_events (user_id, anon_id, event, props, path)
     values ($1, $2, $3, ($4::text)::jsonb, $5)
     returning id`,
    [
      params.userId,
      parsed.data.anonId ?? null,
      parsed.data.event,
      parsed.data.props ? JSON.stringify(parsed.data.props) : null,
      parsed.data.path ?? null,
    ],
  )

  return { status: 201, id: Number(res.rows[0].id) }
}
