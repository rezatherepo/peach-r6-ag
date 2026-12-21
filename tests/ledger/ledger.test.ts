import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { buildCatalogSeedSql } from '@/lib/db/seed'
import { BONUS_CATALOG, PACK_CATALOG, PLAN_CATALOG, planAllowanceFor, resolveStarsPriceForCents } from '@/lib/server/catalog'
import {
  InsufficientPeachesError,
  captureHold,
  createPgliteExecutor,
  expireLots,
  grantAllowance,
  grantFlash,
  grantPurchase,
  grantReferral,
  holdForRender,
  reconcile,
  releaseHold,
  spendInstant,
  type SqlExecutor,
} from '@/lib/server/ledger'

// Suppress unused helper lint while checking catalog constants cleanly
const _catalogImportCheck = typeof PACK_CATALOG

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

const U1 = 'a1000001-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const U2 = 'a1000002-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
const U3 = 'a1000003-aaaa-4aaa-8aaa-aaaaaaaaaaa3'
const U4 = 'a1000004-aaaa-4aaa-8aaa-aaaaaaaaaaa4'
const U5 = 'a1000005-aaaa-4aaa-8aaa-aaaaaaaaaaa5'

function seededRng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

describe('Phase 4 Peaches Ledger & Catalog (PGLite)', () => {
  let db: PGlite
  let ex: SqlExecutor

  beforeAll(async () => {
    expect(_catalogImportCheck).toBe('object')
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.exec(buildCatalogSeedSql())
    for (const [id, email] of [
      [U1, 'u1@example.com'],
      [U2, 'u2@example.com'],
      [U3, 'u3@example.com'],
      [U4, 'u4@example.com'],
      [U5, 'u5@example.com'],
    ]) {
      await db.query('insert into auth.users (id, email) values ($1, $2)', [id, email])
    }
    ex = createPgliteExecutor(db)
  }, 60000)

  afterAll(async () => {
    await db.close()
  })

  it('catalog defines exact cents pricing, allowances and Stars calculation', () => {
    expect(PLAN_CATALOG.starter).toMatchObject({ monthlyPriceCents: 999, monthlyAllowance: 1200 })
    expect(PLAN_CATALOG.studio).toMatchObject({ monthlyPriceCents: 2999, monthlyAllowance: 6000 })
    expect(PLAN_CATALOG.pro).toMatchObject({ monthlyPriceCents: 4999, monthlyAllowance: 12000 })
    expect(PACK_CATALOG.pack_500).toMatchObject({ peaches: 500, priceCents: 499 })
    expect(PACK_CATALOG.pack_1200).toMatchObject({ peaches: 1200, priceCents: 999 })
    expect(PACK_CATALOG.pack_3000).toMatchObject({ peaches: 3000, priceCents: 2499 })
    expect(planAllowanceFor('free')).toBe(0)
    expect(planAllowanceFor('studio')).toBe(6000)
    expect(BONUS_CATALOG.flashDefaultAmount).toBe(100)
    expect(resolveStarsPriceForCents(999)).toBe(500)
    expect(resolveStarsPriceForCents(2499)).toBe(1250)
  })

  it('never overdrafts or goes negative under 50 concurrent hold requests on 1,260 Peaches', async () => {
    const startNow = new Date('2026-12-21T10:00:00.000Z')
    await grantAllowance(ex, {
      userId: U1,
      amount: 1200,
      label: 'Starter allowance',
      referenceId: 'sub-1',
      expiresAt: new Date('2027-01-20T00:00:00.000Z'),
      idempotencyKey: 'conc:allow:1',
      now: startNow,
    })
    await grantPurchase(ex, {
      userId: U1,
      amount: 60,
      label: 'Welcome top-up',
      providerPaymentId: 'conc-topup-1',
      now: startNow,
    })

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) => {
        const rid = `11111111-1111-4111-8111-${String(idx).padStart(12, '0')}`
        return holdForRender(ex, U1, rid, 200, { now: startNow })
      }),
    )

    const fulfilled = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof holdForRender>>> => r.status === 'fulfilled')
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')

    expect(fulfilled).toHaveLength(6)
    expect(rejected).toHaveLength(44)
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(InsufficientPeachesError)
      const err = r.reason as InsufficientPeachesError
      expect(err.code).toBe('INSUFFICIENT_PEACHES')
      expect(err.required).toBe(200)
      expect(err.available).toBe(60)
    }

    const rep = await reconcile(ex, U1)
    expect(rep).toMatchObject({ balance: 60, heldSum: 1200, ledgerSum: 1260, lotSum: 60, ok: true })
  })

  it('captures once, refunds after capture, and releases pre-capture holds without ledger rows', async () => {
    const t0 = new Date('2026-12-21T10:00:00.000Z')
    await grantPurchase(ex, { userId: U2, amount: 500, label: 'Pack 500', providerPaymentId: 'u2-pack-1', now: t0 })

    const rPre = '22222222-2222-4222-8222-000000000001'
    const heldPre = await holdForRender(ex, U2, rPre, 200, { now: t0 })
    expect(heldPre.balance).toBe(300)

    // Pre-capture release restores balance and lots with zero ledger rows
    const relPre = await releaseHold(ex, rPre, 'Cancelled before GPU dispatch')
    expect(relPre.ledgerEntry).toBeNull()
    expect(relPre.balance).toBe(500)
    const ledPreCount = await db.query<{ n: number }>('select count(*)::int as n from public.peach_ledger where user_id = $1', [U2])
    expect(ledPreCount.rows[0].n).toBe(1) // only the initial pack_purchase

    // Hold -> Capture -> Replay Capture -> Release (refund) -> Replay Release
    const rCap = '22222222-2222-4222-8222-000000000002'
    await holdForRender(ex, U2, rCap, 400, { now: t0 })
    const cap1 = await captureHold(ex, rCap, { label: 'Scene render capture' })
    const cap2 = await captureHold(ex, rCap, { label: 'Scene render capture' })
    expect(cap1.replayed).toBe(false)
    expect(cap2.replayed).toBe(true)
    expect(cap1.ledgerEntry.id).toBe(cap2.ledgerEntry.id)
    expect(cap1.ledgerEntry.type).toBe('render_spend')
    expect(cap1.balance).toBe(100)

    const spendCount = await db.query<{ n: number }>(
      "select count(*)::int as n from public.peach_ledger where user_id = $1 and type = 'render_spend'",
      [U2],
    )
    expect(spendCount.rows[0].n).toBe(1)

    const refund1 = await releaseHold(ex, rCap, 'Render failed during encode')
    const refund2 = await releaseHold(ex, rCap, 'Render failed during encode')
    expect(refund1.replayed).toBe(false)
    expect(refund2.replayed).toBe(true)
    expect(refund1.ledgerEntry?.type).toBe('render_refund')
    expect(refund1.balance).toBe(500)

    const refundCount = await db.query<{ n: number }>(
      "select count(*)::int as n from public.peach_ledger where user_id = $1 and type = 'render_refund'",
      [U2],
    )
    expect(refundCount.rows[0].n).toBe(1)
    expect(await reconcile(ex, U2)).toMatchObject({ balance: 500, ledgerSum: 500, lotSum: 500, heldSum: 0, ok: true })
  })

  it('spends soonest-expiring lots before never-expiring lots and sweeps expired lots cleanly', async () => {
    const t0 = new Date('2026-12-21T10:00:00.000Z')
    const expSoon = new Date('2026-12-28T10:00:00.000Z')
    const expLater = new Date('2027-01-20T10:00:00.000Z')

    // Grant non-expiring first, then later-expiring, then soonest-expiring
    await grantPurchase(ex, { userId: U3, amount: 200, label: 'Never expires', providerPaymentId: 'u3-pack', now: t0 })
    const allow = await grantAllowance(ex, {
      userId: U3,
      amount: 100,
      label: 'Later expiring',
      referenceId: 'sub-3',
      expiresAt: expLater,
      idempotencyKey: 'u3-allow',
      now: t0,
    })
    const flash = await grantFlash(ex, {
      userId: U3,
      campaignId: 'camp-3',
      amount: 80,
      label: 'Flash soonest',
      expiresAt: expSoon,
      now: t0,
    })

    // Spend 120 -> must drain all 80 from flash + 40 from allowance (leaving pack untouched at 200!)
    await spendInstant(ex, U3, 120, 'clean_unlock_spend', {
      referenceType: 'render',
      referenceId: 'unlock-1',
      idempotencyKey: 'u3-unlock-1',
      now: t0,
    })

    const lots = await db.query<{ id: string; amount_remaining: string }>(
      'select id, amount_remaining from public.peach_lots where user_id = $1',
      [U3],
    )
    const byId = Object.fromEntries(lots.rows.map(r => [r.id, Number(r.amount_remaining)]))
    expect(byId[flash.lotId!]).toBe(0)
    expect(byId[allow.lotId!]).toBe(60)

    // Advance past expLater -> remaining 60 from allowance expires with 'expiry' row, pack 200 remains
    const swept = await expireLots(ex, new Date('2027-01-21T00:00:00.000Z'))
    expect(swept.totalExpired).toBe(60)
    expect(await reconcile(ex, U3)).toMatchObject({ balance: 200, ledgerSum: 200, lotSum: 200, heldSum: 0, ok: true })
  })

  it('handles idempotent grant/spend replays without duplicating rows', async () => {
    const t0 = new Date('2026-12-21T12:00:00.000Z')
    const g1 = await grantPurchase(ex, { userId: U4, amount: 300, label: 'Pack', providerPaymentId: 'pay-u4', now: t0 })
    const g2 = await grantPurchase(ex, { userId: U4, amount: 300, label: 'Pack', providerPaymentId: 'pay-u4', now: t0 })
    expect(g1.replayed).toBe(false)
    expect(g2.replayed).toBe(true)
    expect(g2.balance).toBe(300)

    const ref1 = await grantReferral(ex, { userId: U4, referralId: 'ref-1', amount: 100, label: 'Ref', idempotencyKey: 'ref:u4:1', now: t0 })
    const ref2 = await grantReferral(ex, { userId: U4, referralId: 'ref-1', amount: 100, label: 'Ref', idempotencyKey: 'ref:u4:1', now: t0 })
    expect(ref1.replayed).toBe(false)
    expect(ref2.replayed).toBe(true)
    expect(ref2.balance).toBe(400)

    const s1 = await spendInstant(ex, U4, 150, 'clean_unlock_spend', {
      referenceType: 'render',
      referenceId: 'r-u4',
      idempotencyKey: 'unlock:r-u4',
      now: t0,
    })
    const s2 = await spendInstant(ex, U4, 150, 'clean_unlock_spend', {
      referenceType: 'render',
      referenceId: 'r-u4',
      idempotencyKey: 'unlock:r-u4',
      now: t0,
    })
    expect(s1.replayed).toBe(false)
    expect(s2.replayed).toBe(true)
    expect(s2.balance).toBe(250)
  })

  it('maintains ledger sum == balance == open lots sum across a randomised sequence', async () => {
    const rng = seededRng(20261221)
    let nowMs = Date.parse('2026-12-21T00:00:00.000Z')
    const openHolds: string[] = []
    let seq = 0

    for (let step = 0; step < 40; step++) {
      seq++
      nowMs += Math.floor(rng() * 12) * 3_600_000
      const now = new Date(nowMs)
      const op = rng()

      if (op < 0.35) {
        const exp = rng() < 0.5 ? new Date(nowMs + 48 * 3_600_000) : null
        if (exp) {
          await grantAllowance(ex, {
            userId: U5,
            amount: 100 + Math.floor(rng() * 400),
            label: `Allow ${seq}`,
            referenceId: `sub-${seq}`,
            expiresAt: exp,
            idempotencyKey: `rand:allow:${seq}`,
            now,
          })
        } else {
          await grantPurchase(ex, {
            userId: U5,
            amount: 100 + Math.floor(rng() * 400),
            label: `Pack ${seq}`,
            providerPaymentId: `rand-pay-${seq}`,
            now,
          })
        }
      } else if (op < 0.55) {
        const rid = `55555555-5555-4555-8555-${String(seq).padStart(12, '0')}`
        const amt = 50 + Math.floor(rng() * 200)
        try {
          await holdForRender(ex, U5, rid, amt, { now })
          openHolds.push(rid)
        } catch (err) {
          if (!(err instanceof InsufficientPeachesError)) throw err
        }
      } else if (op < 0.72 && openHolds.length > 0) {
        const rid = openHolds.shift()!
        await captureHold(ex, rid, { label: `Capture ${rid}` })
        if (rng() < 0.4) {
          await releaseHold(ex, rid, `Post-capture refund ${rid}`)
        }
      } else if (op < 0.85 && openHolds.length > 0) {
        const rid = openHolds.shift()!
        await releaseHold(ex, rid, `Pre-capture cancel ${rid}`)
      } else if (op < 0.93) {
        try {
          await spendInstant(ex, U5, 60, 'clean_unlock_spend', {
            referenceType: 'render',
            referenceId: `inst-${seq}`,
            idempotencyKey: `rand:inst:${seq}`,
            now,
          })
        } catch (err) {
          if (!(err instanceof InsufficientPeachesError)) throw err
        }
      } else {
        await expireLots(ex, now)
      }

      const mid = await reconcile(ex, U5)
      expect(mid.ok).toBe(true)
    }

    // Drain any remaining held holds so heldSum == 0 and all three match strictly
    while (openHolds.length > 0) {
      const rid = openHolds.shift()!
      await releaseHold(ex, rid, 'Final cleanup release')
    }
    const finalReport = await reconcile(ex, U5)
    expect(finalReport.heldSum).toBe(0)
    expect(finalReport.ok).toBe(true)
    expect(finalReport.ledgerSum).toBe(finalReport.balance)
    expect(finalReport.lotSum).toBe(finalReport.balance)
  })
})
