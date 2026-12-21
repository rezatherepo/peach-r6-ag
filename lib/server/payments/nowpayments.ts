import 'server-only'

import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { getServerEnv } from '@/lib/env'
import { getPackCatalogEntry, getPlanCatalogEntry } from '@/lib/server/catalog'
import { grantAllowance, grantPurchase, type SqlExecutor } from '@/lib/server/ledger'
import type { FetchLike } from './stars'

export const CRYPTO_CURRENCIES = ['USDT-TRC20', 'USDC-ERC20', 'ETH'] as const
export type CryptoCurrency = (typeof CRYPTO_CURRENCIES)[number]

const CURRENCY_CONFIG: Record<
  CryptoCurrency,
  { providerCode: string; payoutEnvKey: 'CRYPTO_PAYOUT_ADDRESS_USDT_TRC20' | 'CRYPTO_PAYOUT_ADDRESS_USDC_ERC20' | 'CRYPTO_PAYOUT_ADDRESS_ETH' }
> = {
  'USDT-TRC20': { providerCode: 'usdttrc20', payoutEnvKey: 'CRYPTO_PAYOUT_ADDRESS_USDT_TRC20' },
  'USDC-ERC20': { providerCode: 'usdcerc20', payoutEnvKey: 'CRYPTO_PAYOUT_ADDRESS_USDC_ERC20' },
  ETH: { providerCode: 'eth', payoutEnvKey: 'CRYPTO_PAYOUT_ADDRESS_ETH' },
}

export const cryptoCheckoutSchema = z.object({
  kind: z.enum(['plan', 'pack']),
  sku: z.string().trim().min(1).max(40),
  interval: z.enum(['monthly', 'annual']).optional(),
  currency: z.enum(CRYPTO_CURRENCIES),
})

export function sortObjectKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeysDeep)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortObjectKeysDeep((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

export function computeNowpaymentsSignature(payload: Record<string, unknown>, ipnSecret: string): string {
  const canonical = JSON.stringify(sortObjectKeysDeep(payload))
  return createHmac('sha512', ipnSecret).update(canonical, 'utf8').digest('hex')
}

export function verifyNowpaymentsSignature(
  payload: Record<string, unknown>,
  signatureHeader: string | null | undefined,
  ipnSecret: string,
): boolean {
  if (!signatureHeader || !ipnSecret) return false
  const received = signatureHeader.trim().toLowerCase()
  const expected = computeNowpaymentsSignature(payload, ipnSecret).toLowerCase()
  if (received.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(received, 'utf8'), Buffer.from(expected, 'utf8'))
}

export type InternalOrderStatus = 'pending' | 'confirming' | 'paid' | 'partial' | 'expired' | 'refunded' | 'failed'

export function mapNowpaymentsStatus(providerStatus: string | null | undefined): InternalOrderStatus {
  switch ((providerStatus ?? '').trim().toLowerCase()) {
    case 'waiting':
      return 'pending'
    case 'confirming':
    case 'sending':
      return 'confirming'
    case 'confirmed':
    case 'finished':
      return 'paid'
    case 'partially_paid':
      return 'partial'
    case 'expired':
      return 'expired'
    case 'refunded':
      return 'refunded'
    default:
      return 'failed'
  }
}

export async function createCryptoOrderAndPayment(params: {
  executor: SqlExecutor
  userId: string
  body: unknown
  callbackUrl: string
  apiKey?: string
  apiUrl?: string
  payoutAddresses?: Partial<Record<CryptoCurrency, string>>
  fetchFn?: FetchLike
}): Promise<
  | {
      status: 200
      orderId: string
      paymentId: string
      payAddress: string
      payAmount: number
      payCurrency: CryptoCurrency
      amountUsdCents: number
      expiresAt: string | null
    }
  | { status: 400 | 502 | 503; error: string }
> {
  const parsed = cryptoCheckoutSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message ?? 'Invalid crypto checkout payload' }
  }

  const env = getServerEnv()
  const apiKey = (params.apiKey ?? env.NOWPAYMENTS_API_KEY ?? '').trim()
  if (!apiKey) {
    return { status: 503, error: 'Crypto payments (NOWPayments) are not configured' }
  }

  const currencyCfg = CURRENCY_CONFIG[parsed.data.currency]
  const payoutAddress = (params.payoutAddresses?.[parsed.data.currency] ?? env[currencyCfg.payoutEnvKey] ?? '').trim()
  if (!payoutAddress) {
    return { status: 503, error: `Payout address not configured for ${parsed.data.currency}` }
  }

  let amountUsdCents = 0
  let description = ''
  let resolvedSku = ''
  let interval: 'monthly' | 'annual' | null = null

  if (parsed.data.kind === 'pack') {
    const pack = getPackCatalogEntry(parsed.data.sku)
    if (!pack) return { status: 400, error: 'Unknown pack SKU' }
    amountUsdCents = pack.priceCents
    resolvedSku = pack.sku
    description = `${pack.peaches.toLocaleString()} Peaches pack`
  } else {
    const plan = getPlanCatalogEntry(parsed.data.sku)
    if (!plan) return { status: 400, error: 'Unknown plan SKU' }
    interval = parsed.data.interval ?? 'monthly'
    amountUsdCents = interval === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents
    resolvedSku = plan.sku
    description = `Peach Studio ${plan.name} (${interval})`
  }

  const inserted = await params.executor.query<{ id: string }>(
    `insert into public.orders (user_id, provider, kind, sku, pay_currency, amount_usd_cents, status)
     values ($1, 'nowpayments', $2, $3, $4, $5, 'pending')
     returning id`,
    [params.userId, parsed.data.kind, resolvedSku, parsed.data.currency, amountUsdCents],
  )
  const orderId = inserted.rows[0].id

  const baseApi = (params.apiUrl ?? env.NOWPAYMENTS_API_URL ?? 'https://api.nowpayments.io').replace(/\/+$/, '')
  const fetchFn = params.fetchFn ?? fetch

  try {
    const res = await fetchFn(`${baseApi}/v1/payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        price_amount: Number((amountUsdCents / 100).toFixed(2)),
        price_currency: 'usd',
        pay_currency: currencyCfg.providerCode,
        order_id: orderId,
        order_description: description,
        ipn_callback_url: params.callbackUrl,
        payout_address: payoutAddress,
      }),
    })
    const json = (await res.json()) as {
      payment_id?: string | number
      pay_address?: string
      pay_amount?: number | string
      expiration_estimate_date?: string
      message?: string
    }
    if (!res.ok || !json.payment_id || !json.pay_address) {
      throw new Error(json.message || `NOWPayments error (HTTP ${res.status})`)
    }

    const paymentId = String(json.payment_id)
    const payAmount = Number(json.pay_amount ?? 0)
    const expiresAt = json.expiration_estimate_date ?? null

    await params.executor.query(
      `update public.orders
          set provider_invoice_id = $2,
              pay_amount = $3,
              raw_payload = ($4::text)::jsonb
        where id = $1`,
      [orderId, paymentId, payAmount, JSON.stringify({ ...json, interval })],
    )

    return {
      status: 200,
      orderId,
      paymentId,
      payAddress: json.pay_address,
      payAmount,
      payCurrency: parsed.data.currency,
      amountUsdCents,
      expiresAt,
    }
  } catch (err) {
    await params.executor.query(`update public.orders set status = 'failed' where id = $1`, [orderId]).catch(() => undefined)
    return { status: 502, error: err instanceof Error ? err.message : 'Unable to create crypto payment' }
  }
}

export async function handleNowpaymentsIpn(params: {
  executor: SqlExecutor
  payload: Record<string, unknown>
  signature: string | null | undefined
  ipnSecret?: string
}): Promise<
  | { status: 400 | 403 | 404 | 503; error: string }
  | { status: 200; ok: true; orderId: string; orderStatus: InternalOrderStatus; credited: boolean; replayed: boolean; balance?: number }
> {
  const secret = (params.ipnSecret ?? getServerEnv().NOWPAYMENTS_IPN_SECRET ?? '').trim()
  if (!secret) {
    return { status: 503, error: 'NOWPayments IPN secret is not configured' }
  }

  if (!verifyNowpaymentsSignature(params.payload, params.signature, secret)) {
    return { status: 403, error: 'Invalid IPN signature' }
  }

  const orderId = typeof params.payload.order_id === 'string' ? params.payload.order_id.trim() : ''
  const paymentId = params.payload.payment_id !== undefined ? String(params.payload.payment_id).trim() : ''
  const rawStatus = typeof params.payload.payment_status === 'string' ? params.payload.payment_status : ''

  if (!orderId || !paymentId) {
    return { status: 400, error: 'Missing order_id or payment_id' }
  }

  const mappedStatus = mapNowpaymentsStatus(rawStatus)
  const eventKey = `${paymentId}:${rawStatus.trim().toLowerCase()}`

  const eventRes = await params.executor.query<{ id: string }>(
    `insert into public.payment_events (provider, provider_event_id, order_id, payload)
     values ('nowpayments', $1, $2, ($3::text)::jsonb)
     on conflict (provider, provider_event_id) do nothing
     returning id`,
    [eventKey, orderId, JSON.stringify(params.payload)],
  )
  const isDuplicateEvent = eventRes.rows.length === 0

  const orderRes = await params.executor.query<{
    id: string
    user_id: string
    kind: 'plan' | 'pack'
    sku: string
    status: InternalOrderStatus
    raw_payload: Record<string, unknown> | null
  }>(
    `select id, user_id, kind, sku, status, raw_payload from public.orders where id = $1 limit 1`,
    [orderId],
  )
  const order = orderRes.rows[0]
  if (!order) {
    return { status: 404, error: 'Order not found' }
  }

  // Never downgrade an already paid order on late/duplicate waiting IPNs
  if (order.status === 'paid') {
    return { status: 200, ok: true, orderId: order.id, orderStatus: 'paid', credited: false, replayed: true }
  }

  await params.executor.query(
    `update public.orders
        set status = $2,
            provider_payment_id = coalesce(provider_payment_id, $3),
            paid_at = case when $2 = 'paid' then coalesce(paid_at, now()) else paid_at end
      where id = $1`,
    [order.id, mappedStatus, paymentId],
  )

  if (mappedStatus !== 'paid') {
    await params.executor.query(
      `update public.payment_events set processed_at = now() where provider = 'nowpayments' and provider_event_id = $1`,
      [eventKey],
    )
    return { status: 200, ok: true, orderId: order.id, orderStatus: mappedStatus, credited: false, replayed: isDuplicateEvent }
  }

  // Credit exclusively on confirmed/finished -> idempotent via order:{paymentId}
  let balance = 0
  let replayed = false
  if (order.kind === 'pack') {
    const pack = getPackCatalogEntry(order.sku)
    if (!pack) return { status: 400, error: 'Unknown pack SKU on order' }
    const g = await grantPurchase(params.executor, {
      userId: order.user_id,
      amount: pack.peaches,
      label: `${pack.peaches.toLocaleString()} Peaches pack (crypto)`,
      providerPaymentId: paymentId,
      referenceId: order.id,
    })
    balance = g.balance
    replayed = g.replayed
  } else {
    const plan = getPlanCatalogEntry(order.sku)
    if (!plan) return { status: 400, error: 'Unknown plan SKU on order' }
    const rawInterval = order.raw_payload && typeof order.raw_payload === 'object' ? order.raw_payload.interval : null
    const interval = rawInterval === 'annual' ? 'annual' : 'monthly'
    const periodEnd = new Date(Date.now() + (interval === 'annual' ? 365 : 30) * 24 * 60 * 60 * 1000)

    const g = await grantAllowance(params.executor, {
      userId: order.user_id,
      amount: plan.monthlyAllowance,
      label: `${plan.name} allowance (crypto)`,
      referenceId: order.id,
      expiresAt: periodEnd,
      idempotencyKey: `order:${paymentId}`,
    })
    balance = g.balance
    replayed = g.replayed

    await params.executor.query(
      `insert into public.subscriptions (user_id, provider, provider_subscription_id, plan, billing_interval, status, current_period_start, current_period_end)
       values ($1, 'nowpayments', $2, $3, $4, 'active', now(), $5::timestamptz)
       on conflict (provider_subscription_id) do update
         set status = 'active',
             current_period_end = excluded.current_period_end`,
      [order.user_id, `np_sub_${order.user_id}_${plan.sku}`, plan.sku, interval, periodEnd.toISOString()],
    )

    await params.executor.query(
      `update public.profiles
          set plan = $2,
              plan_status = 'active',
              plan_expires_at = $3::timestamptz
        where id = $1`,
      [order.user_id, plan.sku, periodEnd.toISOString()],
    )
  }

  await params.executor.query(
    `update public.payment_events set processed_at = now() where provider = 'nowpayments' and provider_event_id = $1`,
    [eventKey],
  )

  return {
    status: 200,
    ok: true,
    orderId: order.id,
    orderStatus: 'paid',
    credited: !replayed,
    replayed: isDuplicateEvent || replayed,
    balance,
  }
}
