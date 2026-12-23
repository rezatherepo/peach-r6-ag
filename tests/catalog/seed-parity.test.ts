import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { categories as uiCategories, scenes as uiScenes } from '@/lib/data'
import { buildCatalogSeedSql, seedCategories, seedSceneCategories, seedScenes } from '@/lib/db/seed'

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

describe('Phase 5 seed-parity: lib/data.ts vs lib/db/seed.ts & Postgres SQL rows', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(buildCatalogSeedSql())
  }, 60000)

  afterAll(async () => {
    await db.close()
  })

  it('produces identical ids, slugs, casts and attributes between lib/data.ts, seedScenes, and SQL scenes table', async () => {
    expect(seedScenes).toHaveLength(uiScenes.length)

    const dbScenes = await db.query<{
      id: string
      slug: string
      duration_seconds: number
      cast_type: string
      reference_count: number
      required_plan: string
      is_new: boolean
      is_try_free: boolean
      popularity: number
      status: string
    }>(
      'select id, slug, duration_seconds, cast_type, reference_count, required_plan, is_new, is_try_free, popularity, status from public.scenes order by popularity desc',
    )

    expect(dbScenes.rows).toHaveLength(48)
    expect(dbScenes.rows.map(r => r.id)).toEqual(uiScenes.map(s => s.id))
    expect(dbScenes.rows.map(r => r.slug)).toEqual(uiScenes.map(s => s.slug))

    for (let i = 0; i < uiScenes.length; i++) {
      const ui = uiScenes[i]
      const row = dbScenes.rows[i]
      expect(row.status).toBe('published')
      expect(row.duration_seconds).toBe(ui.durationSeconds)
      expect(row.cast_type).toBe(ui.cast.toLowerCase())
      expect(row.reference_count).toBe(ui.referenceCount)
      expect(row.required_plan).toBe(ui.requiredPlan.toLowerCase())
      expect(row.is_new).toBe(ui.isNew)
      expect(row.is_try_free).toBe(ui.isTryFree)
      expect(row.popularity).toBe(ui.popularity)
    }
  })

  it('matches exact scene counts per category between lib/data.ts and buildCatalogSeedSql() / DB rows', async () => {
    const dbCounts = await db.query<{ label: string; n: number }>(
      `select c.label, count(sc.scene_id)::int as n
       from public.categories c
       left join public.scene_categories sc on sc.category_id = c.id
       group by c.id, c.label, c.sort_order
       order by c.sort_order asc`,
    )

    expect(dbCounts.rows).toHaveLength(seedCategories.length)
    expect(seedSceneCategories).toHaveLength(uiScenes.reduce((sum, s) => sum + s.categories.length, 0))

    for (const row of dbCounts.rows) {
      const uiCount = uiScenes.filter(s => s.categories.includes(row.label)).length
      expect(row.n).toBe(uiCount)
    }

    // Cast filter tags (Solo/Duo/Trio) come from scenes.cast === 'Trio' or category tags as in UI
    for (const chip of uiCategories) {
      if (chip === 'All') continue
      if (chip === 'New') {
        const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.scenes where is_new = true')
        expect(rows[0].n).toBe(uiScenes.filter(s => s.isNew).length)
      } else if (chip === 'Try free') {
        const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.scenes where is_try_free = true')
        expect(rows[0].n).toBe(uiScenes.filter(s => s.isTryFree).length)
      } else if (chip === 'Solo' || chip === 'Duo' || chip === 'Trio') {
        const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.scenes where cast_type = $1', [
          chip.toLowerCase(),
        ])
        expect(rows[0].n).toBe(uiScenes.filter(s => s.cast === chip).length)
      }
    }
  })

  it('idempotently re-arms an ended or inactive Launch flash bonus campaign for 30 days', async () => {
    await db.query(
      `update public.flash_campaigns
       set ends_at = now() - interval '1 day', active = false
       where name = 'Launch flash bonus'`,
    )
    await db.exec(buildCatalogSeedSql())

    const { rows } = await db.query<{
      name: string
      amount: number
      active: boolean
      expires_in_days: number
      per_user_limit: number
      is_live: boolean
    }>(
      `select name, amount, active, expires_in_days, per_user_limit,
              (starts_at <= now() and ends_at > now() + interval '29 days') as is_live
       from public.flash_campaigns
       where name = 'Launch flash bonus'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toEqual({
      name: 'Launch flash bonus',
      amount: 100,
      active: true,
      expires_in_days: 7,
      per_user_limit: 1,
      is_live: true,
    })
  })
})
