import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { scenes as staticScenes } from '@/lib/data'
import { buildCatalogSeedSql } from '@/lib/db/seed'
import { filterAndSortScenes, type CatalogSceneItem } from '@/lib/scenes-query'

vi.mock('server-only', () => ({}))

const mockGetUser = vi.fn()
const mockApplyCookies = vi.fn((res: Response) => res)
let activeTestExecutor: unknown = null

vi.mock('@/lib/supabase/route', () => ({
  createRouteHandlerSupabaseClient: () => ({
    supabase: { auth: { getUser: mockGetUser } },
    applyCookies: mockApplyCookies,
  }),
}))

vi.mock('@/lib/server/ledger', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/ledger')>('@/lib/server/ledger')
  return {
    ...actual,
    createPostgresExecutor: () => activeTestExecutor,
  }
})

import { GET as scenesGET } from '@/app/api/scenes/route'
import { GET as sceneBySlugGET } from '@/app/api/scenes/[slug]/route'
import { GET as flagsGET } from '@/app/api/flags/route'
import { POST as eventsPOST } from '@/app/api/events/route'
import { createPgliteExecutor } from '@/lib/server/ledger'

const SUPABASE_STUBS = `
  create schema if not exists auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create or replace function auth.uid()
  returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create role anon;
  create role authenticated;
  create role service_role;
`

const sql0001 = readFileSync(fileURLToPath(new URL('../../supabase/migrations/0001_init.sql', import.meta.url)), 'utf8')
const sql0002 = readFileSync(
  fileURLToPath(new URL('../../supabase/migrations/0002_phase4_and_trio_inputs.sql', import.meta.url)),
  'utf8',
)

const VIEWER = 'c1000001-cccc-4ccc-8ccc-ccccccccccc1'

const pureSampleItems: CatalogSceneItem[] = staticScenes.map(s => ({
  id: s.id,
  slug: s.slug,
  title: s.title,
  tagline: s.tagline,
  description: s.description,
  durationSeconds: s.durationSeconds,
  cast: s.cast,
  referenceCount: s.referenceCount,
  requiredPlan: s.requiredPlan,
  isNew: s.isNew,
  isTryFree: s.isTryFree,
  popularity: s.popularity,
  categories: s.categories,
  tint: s.tint,
  posterUrl: null,
  previewUrl: null,
}))

describe('Phase 5 pure scenes query helper + catalog/flags/events API routes', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(buildCatalogSeedSql())
    await db.query('insert into auth.users (id, email) values ($1, $2)', [VIEWER, 'viewer@example.com'])
    await db.query(
      "insert into public.scene_versions (scene_id, version, status, capability, provider, workflow_key) values ('soft-focus', 1, 'active', 'scene_video', 'runpod', 'wan22_remix_v3_scene_video')",
    )
    activeTestExecutor = createPgliteExecutor(db)
  }, 60000)

  afterEach(() => {
    vi.clearAllMocks()
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  afterAll(async () => {
    await db.close()
  })

  function enableSupabaseEnv() {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
  }

  it('filters by category, length, cast, plan, sorts cleanly, and paginates cursors without gaps', () => {
    const trio = filterAndSortScenes(pureSampleItems, { cast: 'Trio' })
    expect(trio.total).toBe(3)
    expect(trio.items.every(s => s.cast === 'Trio' && s.referenceCount === 3)).toBe(true)

    const starter8s = filterAndSortScenes(pureSampleItems, { includedForPlan: 'starter', sort: 'price_asc' })
    expect(starter8s.items.every(s => s.requiredPlan === 'Starter')).toBe(true)

    const closeUp = filterAndSortScenes(pureSampleItems, { category: 'close-up', length: '8' })
    expect(closeUp.items.every(s => s.categories.includes('Close-up') && s.durationSeconds === 8)).toBe(true)

    // Iterate cursor pages of 10 until exhausted -> all 48 unique scenes
    const collected: string[] = []
    let cursor: string | null = null
    do {
      const page = filterAndSortScenes(pureSampleItems, { limit: 10, cursor })
      collected.push(...page.items.map(s => s.id))
      cursor = page.nextCursor
    } while (cursor)

    expect(collected).toHaveLength(48)
    expect(new Set(collected).size).toBe(48)
  })

  it('returns 503 in demo mode across /api/scenes, /api/scenes/[slug], /api/flags, and /api/events', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

    expect((await scenesGET(new NextRequest('http://localhost:3110/api/scenes'))).status).toBe(503)
    expect(
      (
        await sceneBySlugGET(new NextRequest('http://localhost:3110/api/scenes/soft-focus'), {
          params: Promise.resolve({ slug: 'soft-focus' }),
        })
      ).status,
    ).toBe(503)
    expect((await flagsGET()).status).toBe(503)
    expect(
      (
        await eventsPOST(
          new NextRequest('http://localhost:3110/api/events', {
            method: 'POST',
            body: JSON.stringify({ event: 'scene_viewed' }),
          }),
        )
      ).status,
    ).toBe(503)
  })

  it('serves published scenes list, slug detail (with 404 unknown), feature flags and analytics events against PGLite', async () => {
    enableSupabaseEnv()

    const listRes = await scenesGET(new NextRequest('http://localhost:3110/api/scenes?cast=Trio&limit=2'))
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { items: CatalogSceneItem[]; nextCursor: string | null; total: number }
    expect(listJson.total).toBe(3)
    expect(listJson.items).toHaveLength(2)
    expect(listJson.nextCursor).toBeTruthy()
    expect(listJson.items[0].referenceCount).toBe(3)

    const detailRes = await sceneBySlugGET(new NextRequest('http://localhost:3110/api/scenes/soft-focus'), {
      params: Promise.resolve({ slug: 'soft-focus' }),
    })
    expect(detailRes.status).toBe(200)
    const detailJson = (await detailRes.json()) as {
      scene: CatalogSceneItem
      activeVersion: { capability: string; workflowKey: string } | null
      pricing: { base720p: number; base1080p: number; cleanUnlock: number }
      related: CatalogSceneItem[]
    }
    expect(detailJson.scene.slug).toBe('soft-focus')
    expect(detailJson.scene.hasTemplate).toBe(true)
    expect(detailJson.scene.defaultDuration).toBe('5s')
    expect(detailJson.scene.availableDurations).toEqual(['5s', '8s'])
    expect(detailJson.activeVersion).toMatchObject({ capability: 'scene_video', workflowKey: 'wan22_remix_v3_scene_video' })
    expect(detailJson.pricing).toEqual({ base720p: 200, base1080p: 400, cleanUnlock: 200 })
    expect(detailJson.related).toHaveLength(4)

    const missingRes = await sceneBySlugGET(new NextRequest('http://localhost:3110/api/scenes/does-not-exist'), {
      params: Promise.resolve({ slug: 'does-not-exist' }),
    })
    expect(missingRes.status).toBe(404)

    const flagsRes = await flagsGET()
    expect(flagsRes.status).toBe(200)
    const flagsJson = (await flagsRes.json()) as { flags: Record<string, boolean>; items: unknown[] }
    expect(flagsJson.flags).toMatchObject({ freeform: true, photoMode: true, flashClaim: true })
    expect(flagsJson.items).toHaveLength(6)

    // Analytics events: signed-out w/ anonId + validation error on invalid event
    mockGetUser.mockResolvedValueOnce({ data: { user: null } })
    const badEv = await eventsPOST(
      new NextRequest('http://localhost:3110/api/events', {
        method: 'POST',
        body: JSON.stringify({ event: 'not_a_real_event' }),
      }),
    )
    expect(badEv.status).toBe(400)

    mockGetUser.mockResolvedValueOnce({ data: { user: { id: VIEWER } } })
    const okEv = await eventsPOST(
      new NextRequest('http://localhost:3110/api/events', {
        method: 'POST',
        body: JSON.stringify({ event: 'scene_viewed', props: { slug: 'soft-focus' }, path: '/scenes/soft-focus', anonId: 'anon-1' }),
      }),
    )
    expect(okEv.status).toBe(201)
    const evRows = await db.query<{ event: string; user_id: string }>(
      'select event, user_id from public.analytics_events order by id desc limit 1',
    )
    expect(evRows.rows[0]).toEqual({ event: 'scene_viewed', user_id: VIEWER })
  })
})
