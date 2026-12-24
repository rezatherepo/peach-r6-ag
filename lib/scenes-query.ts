export type CatalogSceneItem = {
  id: string
  slug: string
  title: string
  tagline: string
  description: string
  durationSeconds: 8 | 15
  cast: 'Solo' | 'Duo' | 'Trio'
  referenceCount: 1 | 2 | 3
  requiredPlan: 'Starter' | 'Studio'
  isNew: boolean
  isTryFree: boolean
  popularity: number
  categories: string[]
  tint: { from?: string; to?: string; accent?: string }
  posterUrl: string | null
  previewUrl: string | null
  hasTemplate?: boolean
  availableDurations?: Array<'5s' | '8s'>
  defaultDuration?: '5s' | '8s' | null
}

export type SceneListFilter = {
  category?: string | null
  length?: number | string | null
  cast?: string | null
  sort?: string | null
  includedForPlan?: string | null
  limit?: number | string | null
  cursor?: string | null
}

export type SceneListPage = {
  items: CatalogSceneItem[]
  nextCursor: string | null
  total: number
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export function encodeSceneCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url')
}

export function decodeSceneCursor(cursor: string | null | undefined): number {
  if (!cursor) return 0
  const trimmed = cursor.trim()
  if (/^\d+$/.test(trimmed)) return Math.max(0, Number.parseInt(trimmed, 10))
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, 'base64url').toString('utf8')) as { offset?: unknown }
    if (typeof parsed.offset === 'number' && Number.isInteger(parsed.offset) && parsed.offset >= 0) {
      return parsed.offset
    }
  } catch {
    return 0
  }
  return 0
}

export function filterAndSortScenes(list: readonly CatalogSceneItem[], query: SceneListFilter): SceneListPage {
  const category = (query.category ?? '').trim()
  const catToken = normalizeToken(category)
  const lengthRaw = query.length !== null && query.length !== undefined ? String(query.length).trim() : ''
  const lengthNum = lengthRaw === '8' || lengthRaw === '15' ? Number(lengthRaw) : null
  const castNorm = (query.cast ?? '').trim().toLowerCase()
  const planNorm = (query.includedForPlan ?? '').trim().toLowerCase()
  const restrictStarter = planNorm === 'free' || planNorm === 'starter'

  const filtered = list.filter(scene => {
    if (category && catToken !== 'all') {
      if (catToken === 'new') {
        if (!scene.isNew) return false
      } else if (catToken === 'try-free') {
        if (!scene.isTryFree) return false
      } else {
        const matchesCat = scene.categories.some(c => normalizeToken(c) === catToken)
        const matchesCast = scene.cast.toLowerCase() === catToken
        if (!matchesCat && !matchesCast) return false
      }
    }

    if (lengthNum !== null && scene.durationSeconds !== lengthNum) {
      return false
    }

    if (castNorm && castNorm !== 'all' && scene.cast.toLowerCase() !== castNorm) {
      return false
    }

    if (restrictStarter && scene.requiredPlan !== 'Starter') {
      return false
    }

    return true
  })

  const sortNorm = (query.sort ?? 'popular').trim().toLowerCase()
  const sorted = [...filtered].sort((a, b) => {
    if (sortNorm === 'newest') {
      const diff = Number(b.isNew) - Number(a.isNew)
      return diff !== 0 ? diff : b.popularity - a.popularity
    }
    if (sortNorm === 'price_asc' || sortNorm === 'price low to high') {
      const priceA = a.durationSeconds === 8 ? 200 : 400
      const priceB = b.durationSeconds === 8 ? 200 : 400
      const diff = priceA - priceB
      return diff !== 0 ? diff : b.popularity - a.popularity
    }
    return b.popularity - a.popularity
  })

  const rawLimit = typeof query.limit === 'string' ? Number.parseInt(query.limit, 10) : (query.limit ?? 48)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(48, Math.trunc(rawLimit)) : 48
  const offset = decodeSceneCursor(query.cursor)
  const items = sorted.slice(offset, offset + limit)
  const nextOffset = offset + items.length
  const nextCursor = nextOffset < sorted.length ? encodeSceneCursor(nextOffset) : null

  return {
    items,
    nextCursor,
    total: sorted.length,
  }
}
