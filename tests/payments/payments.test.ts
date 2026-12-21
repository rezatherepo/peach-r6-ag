import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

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

import { POST as starsCheckoutPOST } from '@/app/api/checkout/stars/route'
import { POST as cryptoCheckoutPOST } from '@/app/api/checkout/crypto/route'
import { POST as telegramWebhookPOST } from '@/app/api/webhooks/telegram/route'
import { POST as nowpaymentsWebhookPOST } from '@/app/api/webhooks/nowpayments/route'
import { createPgliteExecutor, reconcile } from '@/lib/server/ledger'
import { createStarsOrderAndInvoice, handleTelegramPaymentUpdate } from '@/lib/server/payments/stars'
import {
  computeNowpaymentsSignature,
  createCryptoOrderAndPayment,
  handleNowpaymentsIpn,
  mapNowpaymentsStatus,
  verifyNowpaymentsSignature,
} from '@/lib/server/payments/nowpayments'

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

const BUYER = 'd1000001-dddd-4ddd-8ddd-ddddddddddd1'
const IPN_SECRET = 'test-ipn-secret-xyz'
const BOT_TOKEN = '123456:TEST-BOT-TOKEN'

describe('Phase 6 Payments — Telegram Stars & NOWPayments (Track A)', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    await db.exec(sql0001)
    await db.exec(sql0002)
    await db.query('insert into auth.users (id, email) values ($1, $2)', [BUYER, 'buyer@example.com'])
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

  it('returns 503 in demo mode on checkout and webhook routes', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

    expect((await starsCheckoutPOST(new NextRequest('http://localhost:3110/api/checkout/stars', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await cryptoCheckoutPOST(new NextRequest('http://localhost:3110/api/checkout/crypto', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await telegramWebhookPOST(new NextRequest('http://localhost:3110/api/webhooks/telegram', { method: 'POST', body: '{}' }))).status).toBe(503)
    expect((await nowpaymentsWebhookPOST(new NextRequest('http://localhost:3110/api/webhooks/nowpayments', { method: 'POST', body: '{}' }))).status).toBe(503)
  })

  it('handles Telegram Stars pack invoice creation, pre_checkout_query, and idempotent successful_payment', async () => {
    const ex = createPgliteExecutor(db)
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.includes('/createInvoiceLink')) {
        const body = JSON.parse(String(init?.body)) as { currency: string; prices: Array<{ amount: number }> }
        expect(body.currency).toBe('XTR')
        expect(body.prices[0].amount).toBe(500) // $9.99 -> 500 Stars
        return new Response(JSON.stringify({ ok: true, result: 'https://t.me/$mock-invoice-1200' }), { status: 200 })
      }
      if (target.includes('/answerPreCheckoutQuery')) {
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${target}`)
    })

    const created = await createStarsOrderAndInvoice({
      executor: ex,
      userId: BUYER,
      body: { kind: 'pack', sku: 'pack_1200' },
      botToken: BOT_TOKEN,
      fetchFn: fetchMock as typeof fetch,
    })
    expect(created.status).toBe(200)
    if (created.status !== 200) return
    expect(created.stars).toBe(500)
    expect(created.invoiceUrl).toContain('t.me/$mock-invoice')

    const payload = JSON.stringify({ orderId: created.orderId, userId: BUYER, kind: 'pack', sku: 'pack_1200', interval: null })
    const preOk = await handleTelegramPaymentUpdate({
      executor: ex,
      update: { pre_checkout_query: { id: 'pcq-1', currency: 'XTR', total_amount: 500, invoice_payload: payload } },
      botToken: BOT_TOKEN,
      fetchFn: fetchMock as typeof fetch,
    })
    expect(preOk).toEqual({ handled: true, type: 'pre_checkout_query', ok: true })

    const preBad = await handleTelegramPaymentUpdate({
      executor: ex,
      update: { pre_checkout_query: { id: 'pcq-2', currency: 'XTR', total_amount: 1, invoice_payload: payload } },
      botToken: BOT_TOKEN,
      fetchFn: fetchMock as typeof fetch,
    })
    expect(preBad).toEqual({ handled: true, type: 'pre_checkout_query', ok: false, reason: 'order_mismatch' })

    const paidUpdate = {
      message: {
        successful_payment: {
          currency: 'XTR',
          total_amount: 500,
          invoice_payload: payload,
          telegram_payment_charge_id: 'tg_charge_001',
        },
      },
    }
    const p1 = await handleTelegramPaymentUpdate({ executor: ex, update: paidUpdate, botToken: BOT_TOKEN, fetchFn: fetchMock as typeof fetch })
    const p2 = await handleTelegramPaymentUpdate({ executor: ex, update: paidUpdate, botToken: BOT_TOKEN, fetchFn: fetchMock as typeof fetch })
    expect(p1.handled && p1.type === 'successful_payment' && !p1.replayed && p1.balance === 1200).toBe(true)
    expect(p2.handled && p2.type === 'successful_payment' && p2.replayed).toBe(true)

    const rec = await reconcile(ex, BUYER)
    expect(rec.balance).toBe(1200)
    expect(rec.ok).toBe(true)
  })

  it('handles Telegram Stars recurring plan subscription grant and updates profile plan', async () => {
    const ex = createPgliteExecutor(db)
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.includes('/createInvoiceLink')) {
        const body = JSON.parse(String(init?.body)) as { subscription_period?: number; prices: Array<{ amount: number }> }
        expect(body.subscription_period).toBe(30 * 24 * 60 * 60)
        expect(body.prices[0].amount).toBe(1500) // $29.99 -> 1500 Stars
        return new Response(JSON.stringify({ ok: true, result: 'https://t.me/$mock-studio' }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const created = await createStarsOrderAndInvoice({
      executor: ex,
      userId: BUYER,
      body: { kind: 'plan', sku: 'studio', interval: 'monthly' },
      botToken: BOT_TOKEN,
      fetchFn: fetchMock as typeof fetch,
    })
    expect(created.status).toBe(200)
    if (created.status !== 200) return

    const payload = JSON.stringify({ orderId: created.orderId, userId: BUYER, kind: 'plan', sku: 'studio', interval: 'monthly' })
    const paid = await handleTelegramPaymentUpdate({
      executor: ex,
      update: {
        message: {
          successful_payment: {
            currency: 'XTR',
            total_amount: 1500,
            invoice_payload: payload,
            telegram_payment_charge_id: 'tg_sub_charge_001',
            is_recurring: true,
          },
        },
      },
      botToken: BOT_TOKEN,
      fetchFn: fetchMock as typeof fetch,
    })
    expect(paid.handled && paid.type === 'successful_payment' && !paid.replayed && paid.balance === 7200).toBe(true)

    const prof = await db.query<{ plan: string; plan_status: string }>('select plan, plan_status from public.profiles where id = $1', [BUYER])
    expect(prof.rows[0]).toEqual({ plan: 'studio', plan_status: 'active' })
  })

  it('verifies NOWPayments HMAC-SHA512 signatures and status mapping', () => {
    const body = { payment_id: '99', order_id: 'ord-1', payment_status: 'finished', pay_amount: 9.99 }
    const sig = computeNowpaymentsSignature(body, IPN_SECRET)
    // Order-independent canonical JSON
    expect(verifyNowpaymentsSignature({ pay_amount: 9.99, payment_status: 'finished', order_id: 'ord-1', payment_id: '99' }, sig, IPN_SECRET)).toBe(true)
    expect(verifyNowpaymentsSignature({ ...body, pay_amount: 0.01 }, sig, IPN_SECRET)).toBe(false)
    expect(verifyNowpaymentsSignature(body, 'deadbeef', IPN_SECRET)).toBe(false)

    expect(mapNowpaymentsStatus('waiting')).toBe('pending')
    expect(mapNowpaymentsStatus('confirming')).toBe('confirming')
    expect(mapNowpaymentsStatus('sending')).toBe('confirming')
    expect(mapNowpaymentsStatus('confirmed')).toBe('paid')
    expect(mapNowpaymentsStatus('finished')).toBe('paid')
    expect(mapNowpaymentsStatus('partially_paid')).toBe('partial')
    expect(mapNowpaymentsStatus('expired')).toBe('expired')
  })

  it('creates derived-address crypto payments and credits only on confirmed/finished IPN (never waiting/partial/duplicate)', async () => {
    const ex = createPgliteExecutor(db)
    const sentBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>
      sentBodies.push(parsed)
      return new Response(
        JSON.stringify({
          payment_id: 'np-pay-500',
          pay_address: 'TDerivedUsdtAddress123',
          pay_amount: 4.99,
          expiration_estimate_date: '2026-12-22T00:00:00Z',
        }),
        { status: 200 },
      )
    })

    const created = await createCryptoOrderAndPayment({
      executor: ex,
      userId: BUYER,
      body: { kind: 'pack', sku: 'pack_500', currency: 'USDT-TRC20' },
      callbackUrl: 'https://peach.example.com/api/webhooks/nowpayments',
      apiKey: 'np-test-key',
      payoutAddresses: { 'USDT-TRC20': 'TOwnerUsdtTrc20Wallet' },
      fetchFn: fetchMock as typeof fetch,
    })
    expect(created.status).toBe(200)
    if (created.status !== 200) return
    expect(created.payAddress).toBe('TDerivedUsdtAddress123')
    expect(sentBodies[0].pay_currency).toBe('usdttrc20')
    expect(sentBodies[0].payout_address).toBe('TOwnerUsdtTrc20Wallet')

    // Tampered signature rejected
    const badIpn = await handleNowpaymentsIpn({
      executor: ex,
      payload: { payment_id: 'np-pay-500', order_id: created.orderId, payment_status: 'finished' },
      signature: 'bad-sig',
      ipnSecret: IPN_SECRET,
    })
    expect(badIpn.status).toBe(403)

    // waiting -> pending, NO credit
    const waitPayload = { payment_id: 'np-pay-500', order_id: created.orderId, payment_status: 'waiting' }
    const waitRes = await handleNowpaymentsIpn({
      executor: ex,
      payload: waitPayload,
      signature: computeNowpaymentsSignature(waitPayload, IPN_SECRET),
      ipnSecret: IPN_SECRET,
    })
    expect(waitRes.status === 200 && waitRes.orderStatus === 'pending' && !waitRes.credited).toBe(true)

    // partially_paid -> partial, NO auto credit
    const partialPayload = { payment_id: 'np-pay-500', order_id: created.orderId, payment_status: 'partially_paid' }
    const partialRes = await handleNowpaymentsIpn({
      executor: ex,
      payload: partialPayload,
      signature: computeNowpaymentsSignature(partialPayload, IPN_SECRET),
      ipnSecret: IPN_SECRET,
    })
    expect(partialRes.status === 200 && partialRes.orderStatus === 'partial' && !partialRes.credited).toBe(true)

    // finished -> paid, credits +500 once (7200 + 500 = 7700)
    const finPayload = { payment_id: 'np-pay-500', order_id: created.orderId, payment_status: 'finished' }
    const finSig = computeNowpaymentsSignature(finPayload, IPN_SECRET)
    const fin1 = await handleNowpaymentsIpn({ executor: ex, payload: finPayload, signature: finSig, ipnSecret: IPN_SECRET })
    const fin2 = await handleNowpaymentsIpn({ executor: ex, payload: finPayload, signature: finSig, ipnSecret: IPN_SECRET })
    expect(fin1.status === 200 && fin1.credited && fin1.balance === 7700).toBe(true)
    expect(fin2.status === 200 && !fin2.credited && fin2.replayed).toBe(true)

    const rec = await reconcile(ex, BUYER)
    expect(rec.balance).toBe(7700)
    expect(rec.ok).toBe(true)
  })
})
