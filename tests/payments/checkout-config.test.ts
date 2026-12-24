import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { GET as peachesConfigGET } from '@/app/api/peaches/config/route'
import {
  fetchCheckoutCapabilities,
  submitCryptoCheckout,
  submitStarsCheckout,
} from '@/lib/peaches-client'
import { getCheckoutCapabilities } from '@/lib/server/payments/config'
import { createCryptoOrderAndPayment } from '@/lib/server/payments/nowpayments'
import type { SqlExecutor } from '@/lib/server/ledger'

describe('Milestone 4 checkout capability & wiring', () => {
  const savedEnv = { ...process.env }

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key]
    }
    Object.assign(process.env, savedEnv)
  })

  it('reports checkoutEnabled=false when payment secrets are unconfigured and enables per provider when set', () => {
    const empty = getCheckoutCapabilities({})
    expect(empty).toEqual({
      checkoutEnabled: false,
      starsEnabled: false,
      cryptoEnabled: false,
      cryptoCurrencies: [],
    })

    const starsOnly = getCheckoutCapabilities({
      TELEGRAM_BOT_TOKEN: 'bot-token',
      TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
    })
    expect(starsOnly).toEqual({
      checkoutEnabled: true,
      starsEnabled: true,
      cryptoEnabled: false,
      cryptoCurrencies: [],
    })

    const cryptoPartial = getCheckoutCapabilities({
      NOWPAYMENTS_API_KEY: 'np-key',
      NOWPAYMENTS_IPN_SECRET: 'np-ipn',
      CRYPTO_PAYOUT_ADDRESS_USDT_TRC20: 'TAddress',
    })
    expect(cryptoPartial).toEqual({
      checkoutEnabled: true,
      starsEnabled: false,
      cryptoEnabled: true,
      cryptoCurrencies: ['USDT-TRC20'],
    })
  })

  it('exposes non-secret capabilities via GET /api/peaches/config with Cache-Control: no-store', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    const demoRes = await peachesConfigGET()
    expect(demoRes.status).toBe(200)
    expect(demoRes.headers.get('cache-control')).toBe('no-store')
    expect(await demoRes.json()).toMatchObject({ mode: 'demo', checkoutEnabled: false })

    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token'
    process.env.TELEGRAM_WEBHOOK_SECRET = 'hook-secret'
    delete process.env.NOWPAYMENTS_API_KEY

    const liveRes = await peachesConfigGET()
    expect(liveRes.status).toBe(200)
    const liveBody = await liveRes.json()
    expect(liveBody).toEqual({
      mode: 'supabase',
      checkoutEnabled: true,
      starsEnabled: true,
      cryptoEnabled: false,
      cryptoCurrencies: [],
    })
  })

  it('wires client helpers cleanly to /api/peaches/config, /api/checkout/stars, and /api/checkout/crypto', async () => {
    const cap = await fetchCheckoutCapabilities(
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            checkoutEnabled: true,
            starsEnabled: true,
            cryptoEnabled: true,
            cryptoCurrencies: ['USDT-TRC20'],
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch,
    )
    expect(cap).toEqual({
      checkoutEnabled: true,
      starsEnabled: true,
      cryptoEnabled: true,
      cryptoCurrencies: ['USDT-TRC20'],
    })

    const starsRes = await submitStarsCheckout(
      { kind: 'pack', sku: 'pack_500' },
      vi.fn(async () =>
        new Response(
          JSON.stringify({ orderId: 'ord-1', invoiceUrl: 'https://t.me/$invoice1', stars: 250 }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch,
    )
    expect(starsRes).toEqual({
      ok: true,
      orderId: 'ord-1',
      invoiceUrl: 'https://t.me/$invoice1',
      stars: 250,
    })

    const cryptoRes = await submitCryptoCheckout(
      { kind: 'plan', sku: 'studio', interval: 'monthly', currency: 'USDT-TRC20' },
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            orderId: 'ord-2',
            paymentId: 'np-99',
            payAddress: 'TRealDerivedAddr',
            payAmount: 29.99,
            payCurrency: 'usdttrc20',
            expiresAt: '2026-12-25T00:00:00Z',
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch,
    )
    expect(cryptoRes).toMatchObject({
      ok: true,
      orderId: 'ord-2',
      payAddress: 'TRealDerivedAddr',
      payAmount: 29.99,
    })
  })

  it('normalizes trailing /v1 on NOWPAYMENTS_API_URL so requests never double /v1/v1/payment', async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://api.nowpayments.io/v1/payment')
      return new Response(
        JSON.stringify({
          payment_id: 'pay-123',
          pay_address: 'TNormalizedAddr',
          pay_amount: 4.99,
          expiration_estimate_date: '2026-12-25T00:00:00Z',
        }),
        { status: 200 },
      )
    })

    const executor: SqlExecutor = {
      query: vi.fn(async sql => {
        if (sql.includes('insert into public.orders')) {
          return { rows: [{ id: '11111111-1111-4111-8111-111111111111' }] }
        }
        return { rows: [] }
      }) as SqlExecutor['query'],
      transaction: vi.fn() as SqlExecutor['transaction'],
    }

    const res = await createCryptoOrderAndPayment({
      executor,
      userId: '22222222-2222-4222-8222-222222222222',
      body: { kind: 'pack', sku: 'pack_500', currency: 'USDT-TRC20' },
      callbackUrl: 'https://peach.example/api/webhooks/nowpayments',
      apiKey: 'np-key',
      apiUrl: 'https://api.nowpayments.io/v1/',
      payoutAddresses: { 'USDT-TRC20': 'TPayoutAddr' },
      fetchFn: mockFetch as unknown as typeof fetch,
    })
    expect(res.status).toBe(200)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})
