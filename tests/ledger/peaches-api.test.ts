import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanUnlockCost, freeformPlanLocked, freeformQuote, quoteFor, type FreeformQuality } from '@/lib/pricing'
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

import { POST as quotePOST } from '@/app/api/quote/route'
import { GET as mePeachesGET } from '@/app/api/me/peaches/route'
import { GET as flashGET } from '@/app/api/flash/route'
import { POST as flashClaimPOST } from '@/app/api/flash/claim/route'
import { GET as referralGET } from '@/app/api/referral/route'
import { POST as adminGrantPOST } from '@/app/api/admin/users/[id]/peaches/route'
import { POST as adminRefundPOST } from '@/app/api/admin/renders/[id]/refund/route'
import { createPgliteExecutor, grantPurchase, holdForRender, captureHold } from '@/lib/server/ledger'
import { computeQuote } from '@/lib/server/peaches-api'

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

const MEMBER = 'b1000001-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
const STAFF = 'b2000002-bbbb-4bbb-8bbb-bbbbbbbbbbb2'

describe('Phase 4 Peaches API routes (demo 503 + live SQL matrix)', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(buildCatalogSeedSql())
    await db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)', [
      MEMBER,
      'member@example.com',
      JSON.stringify({ display_name: 'Sam Member' }),
    ])
    await db.query('insert into auth.users (id, email) values ($1, $2)', [STAFF, 'op@example.com'])
    await db.query("update public.profiles set role = 'operator' where id = $1", [STAFF])

    const ex = createPgliteExecutor(db)
    activeTestExecutor = ex
    await grantPurchase(ex, { userId: MEMBER, amount: 500, label: 'Initial pack', providerPaymentId: 'init-member' })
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

  it('returns 503 in demo mode for every Phase 4 endpoint', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

    const rQuote = await quotePOST(new NextRequest('http://localhost:3110/api/quote', { method: 'POST', body: '{}' }))
    const rMe = await mePeachesGET(new NextRequest('http://localhost:3110/api/me/peaches'))
    const rFlash = await flashGET(new NextRequest('http://localhost:3110/api/flash'))
    const rClaim = await flashClaimPOST(new NextRequest('http://localhost:3110/api/flash/claim', { method: 'POST' }))
    const rRef = await referralGET(new NextRequest('http://localhost:3110/api/referral'))
    const rGrant = await adminGrantPOST(new NextRequest(`http://localhost:3110/api/admin/users/${MEMBER}/peaches`, { method: 'POST', body: '{}' }), {
      params: Promise.resolve({ id: MEMBER }),
    })
    const rRefund = await adminRefundPOST(new NextRequest('http://localhost:3110/api/admin/renders/x/refund', { method: 'POST' }), {
      params: Promise.resolve({ id: 'x' }),
    })

    for (const res of [rQuote, rMe, rFlash, rClaim, rRef, rGrant, rRefund]) {
      expect(res.status).toBe(503)
    }
  })

  it('/api/quote matches lib/pricing.ts across every matrix combination', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: { id: MEMBER } } })

    const ex = createPgliteExecutor(db)
    const plans: Array<'free' | 'starter' | 'studio' | 'pro'> = ['free', 'starter', 'studio', 'pro']
    const qualities: FreeformQuality[] = ['480p', '720p', '1080p']
    const durations = [5, 8, 12, 30]
    const refSecs = [0, 3, 5, 9]

    for (const plan of plans) {
      await db.query('update public.profiles set plan = $2 where id = $1', [MEMBER, plan])

      // Scene matrix
      for (const sceneSlug of ['soft-focus', 'last-light'] as const) {
        const dur = sceneSlug === 'soft-focus' ? 8 : 15
        for (const quality of ['720p', '1080p'] as const) {
          const res = await computeQuote({ executor: ex, userId: MEMBER, body: { source: 'scene', sceneId: sceneSlug, quality } })
          expect(res.status).toBe(200)
          if (res.status === 200) {
            expect(res.data.peachesCost).toBe(quoteFor({ durationSeconds: dur }, quality))
            expect(res.data.cleanUnlockCost).toBe(cleanUnlockCost({ durationSeconds: dur }))
            const expectedLock = (plan === 'free' || plan === 'starter') && (sceneSlug === 'last-light' || quality === '1080p')
            expect(res.data.locked).toBe(expectedLock)
            expect(res.data.trialAvailable).toBe(sceneSlug === 'soft-focus' && quality === '720p')
          }
        }
      }

      // Freeform + Photo matrix
      for (const quality of qualities) {
        for (const kind of ['video', 'photo'] as const) {
          for (const durationSeconds of durations) {
            for (const hasPhoto of [false, true]) {
              for (const refVideoSeconds of refSecs) {
                const res = await computeQuote({
                  executor: ex,
                  userId: MEMBER,
                  body: { source: 'freeform', quality, kind, durationSeconds, refVideoSeconds, hasPhoto },
                })
                expect(res.status).toBe(200)
                if (res.status === 200) {
                  expect(res.data.peachesCost).toBe(freeformQuote({ durationSeconds, quality, refVideoSeconds, kind, hasPhoto }))
                  expect(res.data.locked).toBe(freeformPlanLocked(plan, durationSeconds, quality, kind))
                }
              }
            }
          }
        }
      }
    }

    // Also verify HTTP route POST /api/quote returns 200 with full shape
    await db.query("update public.profiles set plan = 'free' where id = $1", [MEMBER])
    const httpRes = await quotePOST(
      new NextRequest('http://localhost:3110/api/quote', {
        method: 'POST',
        body: JSON.stringify({ source: 'freeform', kind: 'video', durationSeconds: 8, quality: '720p', hasPhoto: true, refVideoSeconds: 2 }),
      }),
    )
    expect(httpRes.status).toBe(200)
    const json = (await httpRes.json()) as { peachesCost: number; locked: boolean; canAfford: boolean }
    expect(json).toMatchObject({ peachesCost: 8 * 25 + 2 * 110 + 30, locked: false, canAfford: true })
  })

  it('serves /api/me/peaches, /api/flash + /claim (idempotent) and /api/referral', async () => {
    enableSupabaseEnv()
    mockGetUser.mockResolvedValue({ data: { user: { id: MEMBER } } })

    const flash0 = await flashGET(new NextRequest('http://localhost:3110/api/flash'))
    expect(flash0.status).toBe(200)
    expect(await flash0.json()).toMatchObject({ active: true, claimed: false, amount: 100 })

    const claim1 = await flashClaimPOST(new NextRequest('http://localhost:3110/api/flash/claim', { method: 'POST' }))
    expect(claim1.status).toBe(200)
    const c1Json = (await claim1.json()) as { amount: number; balance: number; alreadyClaimed: boolean }
    expect(c1Json).toMatchObject({ amount: 100, balance: 600, alreadyClaimed: false })

    const claim2 = await flashClaimPOST(new NextRequest('http://localhost:3110/api/flash/claim', { method: 'POST' }))
    expect(claim2.status).toBe(200)
    expect(await claim2.json()).toMatchObject({ balance: 600, alreadyClaimed: true })

    const meRes = await mePeachesGET(new NextRequest('http://localhost:3110/api/me/peaches'))
    expect(meRes.status).toBe(200)
    const meJson = (await meRes.json()) as { balance: number; lots: unknown[]; ledger: unknown[]; allowance: number }
    expect(meJson.balance).toBe(600)
    expect(meJson.lots.length).toBeGreaterThanOrEqual(2)
    expect(meJson.ledger.length).toBeGreaterThanOrEqual(2)

    const refRes = await referralGET(new NextRequest('http://localhost:3110/api/referral'))
    expect(refRes.status).toBe(200)
    const refJson = (await refRes.json()) as { code: string; url: string; counts: { invited: number } }
    expect(refJson.code).toMatch(/^PS[0-9A-F]{8}$/)
    expect(refJson.url).toContain(`/invite/${refJson.code}`)
  })

  it('enforces operator role on admin grant & refund endpoints and writes audit logs', async () => {
    enableSupabaseEnv()
    const ex = createPgliteExecutor(db)

    // Non-operator rejected with 403
    mockGetUser.mockResolvedValue({ data: { user: { id: MEMBER } } })
    const forbidden = await adminGrantPOST(
      new NextRequest(`http://localhost:3110/api/admin/users/${MEMBER}/peaches`, {
        method: 'POST',
        body: JSON.stringify({ amount: 100, label: 'Nope', type: 'admin_grant' }),
      }),
      { params: Promise.resolve({ id: MEMBER }) },
    )
    expect(forbidden.status).toBe(403)

    // Operator grants Peaches
    mockGetUser.mockResolvedValue({ data: { user: { id: STAFF } } })
    const okGrant = await adminGrantPOST(
      new NextRequest(`http://localhost:3110/api/admin/users/${MEMBER}/peaches`, {
        method: 'POST',
        body: JSON.stringify({ amount: 250, label: 'Support compensation', type: 'admin_grant' }),
      }),
      { params: Promise.resolve({ id: MEMBER }) },
    )
    expect(okGrant.status).toBe(200)
    expect(await okGrant.json()).toMatchObject({ ok: true, balance: 850 })

    // Create a failed captured render to refund
    const renderRes = await db.query<{ id: string }>(
      `insert into public.renders (user_id, kind, source, scene_id, quality, status, peaches_cost)
       values ($1, 'video', 'scene', 'soft-focus', '720p', 'failed', 200) returning id`,
      [MEMBER],
    )
    const renderId = renderRes.rows[0].id
    await holdForRender(ex, MEMBER, renderId, 200)
    await captureHold(ex, renderId, { label: 'Charged render' })

    const refundOk = await adminRefundPOST(
      new NextRequest(`http://localhost:3110/api/admin/renders/${renderId}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'GPU node timed out' }),
      }),
      { params: Promise.resolve({ id: renderId }) },
    )
    expect(refundOk.status).toBe(200)
    expect(await refundOk.json()).toMatchObject({ ok: true, refundedAmount: 200, balance: 850 })

    // Re-refund returns 409
    const refundDup = await adminRefundPOST(
      new NextRequest(`http://localhost:3110/api/admin/renders/${renderId}/refund`, { method: 'POST' }),
      { params: Promise.resolve({ id: renderId }) },
    )
    expect(refundDup.status).toBe(409)

    const auditCount = await db.query<{ n: number }>('select count(*)::int as n from public.admin_audit_log')
    expect(auditCount.rows[0].n).toBe(2)
  })
})
