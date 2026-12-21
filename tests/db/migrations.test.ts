import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildCatalogSeedSql, buildDemoSeedSql, seedCategories, seedSceneCategories, seedScenes } from '@/lib/db/seed'

const ALEX = '11111111-1111-4111-8111-111111111111'
const BEA = '22222222-2222-4222-8222-222222222222'

// Minimal stand-ins for the Supabase-managed pieces the migration references.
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

const migrationSql = readFileSync(fileURLToPath(new URL('../../supabase/migrations/0001_init.sql', import.meta.url)), 'utf8')
const migration0002Sql = readFileSync(
  fileURLToPath(new URL('../../supabase/migrations/0002_phase4_and_trio_inputs.sql', import.meta.url)),
  'utf8',
)

describe('0001_init.sql + 0002 + seed on a real Postgres engine (PGLite)', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(migrationSql)
    await db.exec(migration0002Sql)
    await db.exec(buildCatalogSeedSql())
  }, 60000)

  afterAll(async () => {
    await db.close()
  })

  it('applies cleanly and is idempotent for the catalog seed', async () => {
    await db.exec(buildCatalogSeedSql())
    const one = async (query: string) => (await db.query<{ n: number }>(query)).rows[0].n
    expect(await one('select count(*)::int as n from public.categories')).toBe(seedCategories.length)
    expect(await one('select count(*)::int as n from public.scenes')).toBe(48)
    expect(await one('select count(*)::int as n from public.scene_categories')).toBe(seedSceneCategories.length)
    expect(await one('select count(*)::int as n from public.feature_flags')).toBe(6)
    expect(await one('select count(*)::int as n from public.flash_campaigns')).toBe(1)
    expect(await one("select count(*)::int as n from public.scenes where is_try_free")).toBe(1)
  })

  it('has RLS enabled on every user-facing table', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(`
      select c.relname, c.relrowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
    `)
    expect(rows.length).toBeGreaterThanOrEqual(29)
    expect(rows.filter(r => !r.relrowsecurity)).toEqual([])
  })

  it('creates a profile automatically for a new auth user', async () => {
    await db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)', [
      ALEX,
      'alex@example.com',
      JSON.stringify({ display_name: 'Alex' }),
    ])
    await db.query('insert into auth.users (id, email) values ($1, $2)', [BEA, 'bea@example.com'])
    const { rows } = await db.query<{ display_name: string; email: string; role: string; plan: string; referral_code: string }>(
      'select display_name, email, role, plan, referral_code from public.profiles where id = $1',
      [ALEX],
    )
    expect(rows[0]).toMatchObject({ display_name: 'Alex', email: 'alex@example.com', role: 'user', plan: 'free' })
    expect(rows[0].referral_code).toMatch(/^PS[0-9A-F]{8}$/)
  })

  it('accepts the demo seed and generates friendly references', async () => {
    await db.exec(buildDemoSeedSql(ALEX))
    const balance = await db.query<{ balance: number }>('select balance::int as balance from public.peach_balances where user_id = $1', [ALEX])
    expect(balance.rows[0].balance).toBe(1260)
    const lots = await db.query<{ source_type: string; amount_remaining: number; expires_at: string | null }>(
      'select source_type, amount_remaining::int, expires_at from public.peach_lots where user_id = $1 order by created_at',
      [ALEX],
    )
    expect(lots.rows.map(l => l.source_type)).toEqual(['plan_allowance', 'pack_purchase'])
    expect(lots.rows[1].expires_at).toBeNull()

    const renders = await db.query<{ short_id: string; status: string }>('select short_id, status from public.renders where user_id = $1 order by short_id', [ALEX])
    expect(renders.rows).toHaveLength(5)
    expect(renders.rows[0].short_id).toBe('render-4822')
    expect(renders.rows.map(r => r.status).sort()).toEqual(['blocked', 'failed', 'ready', 'ready', 'rendering'])

    const ticket = await db.query<{ reference: string }>(
      "insert into public.support_tickets (email, body) values ('bea@example.com', 'hello') returning reference",
    )
    expect(ticket.rows[0].reference).toMatch(/^PS-\d{5}$/)
  })

  it('enforces money and state invariants in the database', async () => {
    await expect(
      db.query('update public.peach_balances set balance = -1 where user_id = $1', [ALEX]),
    ).rejects.toThrow()
    await expect(
      db.query(
        "insert into public.peach_ledger (user_id, type, amount, balance_after, idempotency_key) values ($1, 'adjustment', 5, 1265, 'demo:allowance:' || $1)",
        [ALEX],
      ),
    ).rejects.toThrow()
    await expect(
      db.query(
        "insert into public.renders (user_id, kind, source, quality, status) values ($1, 'video', 'scene', '720p', 'exploded')",
        [ALEX],
      ),
    ).rejects.toThrow()
    await expect(
      db.query("insert into public.renders (user_id, kind, source, quality) values ($1, 'video', 'freeform', '720p')", [BEA]),
    ).resolves.toBeTruthy()
  })

  it('allows only one active scene_version per scene', async () => {
    await db.query("insert into public.scene_versions (scene_id, version, status) values ('last-light', 1, 'active')")
    await expect(
      db.query("insert into public.scene_versions (scene_id, version, status) values ('last-light', 2, 'active')"),
    ).rejects.toThrow()
  })

  it('enforces RLS: a signed-in user reads only their own rows, anon reads published catalog', async () => {
    await db.exec('set role authenticated')
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [BEA])

    const beaRenders = await db.query<{ n: number }>("select count(*)::int as n from public.renders where user_id = $1", [ALEX])
    expect(beaRenders.rows[0].n).toBe(0)
    const visible = await db.query<{ n: number }>('select count(*)::int as n from public.renders')
    expect(visible.rows[0].n).toBe(1) // only Bea's own render

    const ledger = await db.query<{ n: number }>('select count(*)::int as n from public.peach_ledger')
    expect(ledger.rows[0].n).toBe(0)

    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ALEX])
    const alexLedger = await db.query<{ n: number }>('select count(*)::int as n from public.peach_ledger')
    expect(alexLedger.rows[0].n).toBe(2)

    await db.exec('reset role; set role anon')
    const catalogue = await db.query<{ n: number }>('select count(*)::int as n from public.scenes')
    expect(catalogue.rows[0].n).toBe(48)
    await expect(db.query('select count(*) from public.renders')).rejects.toThrow()
    await db.exec('reset role')
  })

  it('allows 3 render_inputs rows (reference_1..reference_3) for Trio renders after 0002 and rejects reference_4', async () => {
    const trioRender = await db.query<{ id: string }>(
      "insert into public.renders (user_id, kind, source, scene_id, quality) values ($1, 'video', 'scene', 'holiday-at-home', '720p') returning id",
      [ALEX],
    )
    const renderId = trioRender.rows[0].id
    await db.query(
      "insert into public.render_inputs (render_id, role, photo_id) values ($1, 'reference_1', $2), ($1, 'reference_2', $3), ($1, 'reference_3', $4)",
      [renderId, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000003'],
    )
    const count = await db.query<{ n: number }>('select count(*)::int as n from public.render_inputs where render_id = $1', [renderId])
    expect(count.rows[0].n).toBe(3)
    await expect(
      db.query("insert into public.render_inputs (render_id, role) values ($1, 'reference_4')", [renderId]),
    ).rejects.toThrow()
  })

  it('seed covers every catalog category used by the scenes', () => {
    const ids = new Set(seedCategories.map(category => category.id))
    const missing = seedSceneCategories.filter(link => !ids.has(link.categoryId))
    expect(missing).toEqual([])
    expect(seedScenes.every(scene => ['starter', 'studio'].includes(scene.requiredPlan) && ['solo', 'duo', 'trio'].includes(scene.cast))).toBe(true)
  })
})