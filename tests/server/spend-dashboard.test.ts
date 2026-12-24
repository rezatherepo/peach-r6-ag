import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildCatalogSeedSql } from '@/lib/db/seed'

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

import { GET as adminSpendGET } from '@/app/api/admin/spend/route'
import { createPgliteExecutor, type SqlExecutor } from '@/lib/server/ledger'
import { getSpendDashboard } from '@/lib/server/renders/spend'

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

const MIGRATIONS = [
  '0001_init.sql',
  '0002_phase4_and_trio_inputs.sql',
  '0003_phase7_renders_templates_realtime.sql',
  '0004_provider_calls.sql',
  '0005_face_consent.sql',
  '0006_live_benchmark.sql',
  '0007_consent_lifecycle.sql',
  '0008_benchmark_delivery.sql',
  '0009_consent_lifecycle.sql',
  '0010_security_hardening.sql',
  '0011_render_crash_recovery.sql',
] as const

describe('Gap #4 spend & accepted-clip profitability dashboard', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const prevCap = process.env.PEACH_BENCHMARK_USD
  let db: PGlite
  let executor: SqlExecutor
  let memberId: string
  let operatorId: string

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    for (const file of MIGRATIONS) {
      const sql = readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), 'utf8')
      if (file === '0005_face_consent.sql') {
        await db.exec(buildCatalogSeedSql())
      }
      await db.exec(sql)
    }
    executor = createPgliteExecutor(db)
    activeTestExecutor = executor
    memberId = randomUUID()
    operatorId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
      memberId,
      'spend-member@example.test',
      operatorId,
      'spend-operator@example.test',
    ])
    await db.query("update public.profiles set role = 'operator' where id = $1", [operatorId])
  }, 60_000)

  afterEach(() => {
    mockGetUser.mockReset()
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
    if (prevCap === undefined) delete process.env.PEACH_BENCHMARK_USD
    else process.env.PEACH_BENCHMARK_USD = prevCap
  })

  afterAll(async () => {
    await db.close()
  })

  it('aggregates provider totals, charged refusal waste, strict vs known accepted-clip cost, and excludes mock from live KPIs', async () => {
    process.env.PEACH_BENCHMARK_USD = '5'
    const readyRender = randomUUID()
    const failedRender = randomUUID()
    const mockRender = randomUUID()

    await db.query(
      `insert into public.renders (id, user_id, scene_id, source, kind, quality, duration_seconds, status)
       values
         ($1, $4, 'soft-focus', 'scene', 'video', '480p', 8, 'ready'),
         ($2, $4, 'soft-focus', 'scene', 'video', '480p', 8, 'failed'),
         ($3, $4, 'soft-focus', 'scene', 'video', '720p', 5, 'ready')`,
      [readyRender, failedRender, mockRender, memberId],
    )

    await db.query(
      `insert into public.provider_calls
         (idempotency_key, render_id, shot, take, provider, endpoint, content_label, seconds, loras, request_hash, status, cost_usd, invoice_ref, charged_refusal, latency_ms)
       values
         ('sp-1', $1, 0, 0, 'spicyapi', 'wan-2.2-lora', 'uncensored', 8, '[]', 'h1', 'success', 0.20, 'inv-1', false, 60000),
         ('rp-1', $1, 0, 0, 'runpod', 'hyperswap', 'internal', 8, '[]', 'h2', 'success', 0.05, 'inv-2', false, 80000),
         ('sp-fail', $2, 0, 0, 'spicyapi', 'wan-2.2-lora', 'uncensored', 8, '[]', 'h3', 'failed', 0.15, 'inv-3', true, 12000),
         ('mk-1', $3, 0, 0, 'mock', 'mock-swap', 'internal', 5, '[]', 'h4', 'success', 9.99, null, false, 100)`,
      [readyRender, failedRender, mockRender],
    )

    const report = await getSpendDashboard(executor, { days: 30, recentLimit: 20 })
    expect(report.summary.totalCalls).toBe(3)
    expect(report.summary.mockCalls).toBe(1)
    expect(report.summary.totalSpendUsd).toBeCloseTo(0.4)
    expect(report.summary.failedSpendUsd).toBeCloseTo(0.15)
    expect(report.summary.chargedRefusalUsd).toBeCloseTo(0.15)
    expect(report.summary.chargedRefusalCount).toBe(1)
    expect(report.summary.failureWasteRatio).toBeCloseTo(0.375)
    expect(report.summary.acceptedRenderCount).toBe(1)
    expect(report.summary.costPerAcceptedClipUsd).toBeCloseTo(0.4)
    expect(report.summary.reconciledCalls).toBe(3)

    expect(report.budget.benchmarkCapUsd).toBe(5)
    expect(report.budget.remainingCapUsd).toBeCloseTo(4.6)
    expect(report.budget.utilizationPct).toBeCloseTo(8)

    expect(report.byProvider.map(p => p.provider)).toContain('spicyapi')
    expect(report.byProvider.map(p => p.provider)).toContain('runpod')
    expect(report.byProvider.map(p => p.provider)).toContain('mock')
    expect(report.byEndpoint.find(e => e.endpoint === 'wan-2.2-lora')?.spendUsd).toBeCloseTo(0.35)
    expect(report.daily.length).toBeGreaterThanOrEqual(1)
    expect(report.recentRenders.map(r => r.renderId)).toContain(readyRender)

    // Add an unpriced pending call -> strict costPerAcceptedClipUsd becomes null, knownCostPerAcceptedClipUsd stays populated
    await db.query(
      `insert into public.provider_calls
         (idempotency_key, render_id, shot, take, provider, endpoint, content_label, seconds, loras, request_hash, status, cost_usd)
       values ('rp-pending', $1, 0, 1, 'runpod', 'hyperswap', 'internal', 8, '[]', 'h5', 'pending', null)`,
      [failedRender],
    )
    const reportWithPending = await getSpendDashboard(executor)
    expect(reportWithPending.summary.unpricedCalls).toBe(1)
    expect(reportWithPending.summary.pendingCalls).toBe(1)
    expect(reportWithPending.summary.costPerAcceptedClipUsd).toBeNull()
    expect(reportWithPending.summary.knownCostPerAcceptedClipUsd).toBeCloseTo(0.4)
  })

  it('enforces staff authentication (401/403/200) and Cache-Control: no-store on GET /api/admin/spend', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    mockGetUser.mockResolvedValueOnce({ data: { user: null } })
    const res401 = await adminSpendGET(new NextRequest('http://localhost/api/admin/spend'))
    expect(res401.status).toBe(401)

    mockGetUser.mockResolvedValueOnce({ data: { user: { id: memberId } } })
    const res403 = await adminSpendGET(new NextRequest('http://localhost/api/admin/spend'))
    expect(res403.status).toBe(403)

    mockGetUser.mockResolvedValueOnce({ data: { user: { id: operatorId } } })
    const res400 = await adminSpendGET(new NextRequest('http://localhost/api/admin/spend?days=9999'))
    expect(res400.status).toBe(400)

    mockGetUser.mockResolvedValueOnce({ data: { user: { id: operatorId } } })
    const res200 = await adminSpendGET(new NextRequest('http://localhost/api/admin/spend?days=30&limit=10'))
    expect(res200.status).toBe(200)
    expect(res200.headers.get('cache-control')).toBe('no-store')
    const data = (await res200.json()) as { summary: { totalCalls: number } }
    expect(data.summary.totalCalls).toBeGreaterThanOrEqual(3)
  })
})
