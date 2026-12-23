import 'server-only'

import { z } from 'zod'
import { getServerEnv } from '@/lib/env'
import {
  getPackCatalogEntry,
  getPlanCatalogEntry,
  resolveStarsPriceForCents,
  type PackSku,
  type PlanSku,
} from '@/lib/server/catalog'
import { grantAllowance, grantPurchase, type SqlExecutor } from '@/lib/server/ledger'

export const starsCheckoutSchema = z.object({
  kind: z.enum(['plan', 'pack']),
  sku: z.string().trim().min(1).max(40),
  interval: z.enum(['monthly', 'annual']).optional(),
})

export type FetchLike = typeof fetch

const TELEGRAM_API_BASE = 'https://api.telegram.org'
const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function resolveStarsSku(input: { kind: 'plan' | 'pack'; sku: string; interval?: 'monthly' | 'annual' }) {
  if (input.kind === 'pack') {
    const pack = getPackCatalogEntry(input.sku)
    if (!pack) return null
    const stars = resolveStarsPriceForCents(pack.priceCents, pack.starsEnvVar)
    return {
      kind: 'pack' as const,
      sku: pack.sku as PackSku,
      title: `${pack.peaches.toLocaleString()} Peaches pack`,
      description: `${pack.peaches.toLocaleString()} non-expiring Peaches for Peach Studio.`,
      amountUsdCents: pack.priceCents,
      peaches: pack.peaches,
      stars,
      interval: null as null,
      subscriptionPeriodSeconds: undefined as number | undefined,
    }
  }

  const plan = getPlanCatalogEntry(input.sku)
  if (!plan) return null
  const interval = input.interval ?? 'monthly'
  const cents = interval === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents
  const stars = resolveStarsPriceForCents(cents, interval === 'monthly' ? plan.starsEnvVar : undefined)
  return {
    kind: 'plan' as const,
    sku: plan.sku as PlanSku,
    title: `Peach Studio ${plan.name} (${interval})`,
    description: `${plan.monthlyAllowance.toLocaleString()} Peaches per cycle on ${plan.name}.`,
    amountUsdCents: cents,
    peaches: plan.monthlyAllowance,
    stars,
    interval,
    subscriptionPeriodSeconds: interval === 'monthly' ? THIRTY_DAYS_SECONDS : undefined,
  }
}

export async function createStarsInvoiceLink(params: {
  orderId: string
  userId: string
  resolved: NonNullable<ReturnType<typeof resolveStarsSku>>
  botToken?: string
  fetchFn?: FetchLike
}): Promise<{ invoiceUrl: string; stars: number; payload: string }> {
  const token = (params.botToken ?? getServerEnv().TELEGRAM_BOT_TOKEN ?? '').trim()
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured')
  }
  const fetchFn = params.fetchFn ?? fetch
  const payload = JSON.stringify({
    orderId: params.orderId,
    userId: params.userId,
    kind: params.resolved.kind,
    sku: params.resolved.sku,
    interval: params.resolved.interval,
  })

  const body: Record<string, unknown> = {
    title: params.resolved.title,
    description: params.resolved.description,
    payload,
    currency: 'XTR',
    prices: [{ label: params.resolved.title, amount: params.resolved.stars }],
  }
  if (params.resolved.subscriptionPeriodSeconds) {
    body.subscription_period = params.resolved.subscriptionPeriodSeconds
  }

  const res = await fetchFn(`${TELEGRAM_API_BASE}/bot${token}/createInvoiceLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = (await res.json()) as { ok?: boolean; result?: string; description?: string }
  if (!res.ok || !json.ok || typeof json.result !== 'string') {
    throw new Error(json.description || `Telegram createInvoiceLink failed (HTTP ${res.status})`)
  }
  return { invoiceUrl: json.result, stars: params.resolved.stars, payload }
}

export async function createStarsOrderAndInvoice(params: {
  executor: SqlExecutor
  userId: string
  body: unknown
  botToken?: string
  fetchFn?: FetchLike
}): Promise<
  | {
      status: 200
      orderId: string
      invoiceUrl: string
      stars: number
      amountUsdCents: number
      sku: string
      kind: 'plan' | 'pack'
    }
  | { status: 400 | 502 | 503; error: string }
> {
  const parsed = starsCheckoutSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message ?? 'Invalid checkout payload' }
  }
  const resolved = resolveStarsSku(parsed.data)
  if (!resolved) {
    return { status: 400, error: 'Unknown plan or pack SKU' }
  }

  const token = (params.botToken ?? getServerEnv().TELEGRAM_BOT_TOKEN ?? '').trim()
  if (!token) {
    return { status: 503, error: 'Telegram Stars payments are not configured' }
  }

  const inserted = await params.executor.query<{ id: string }>(
    `insert into public.orders (user_id, provider, kind, sku, pay_currency, pay_amount, amount_usd_cents, status)
     values ($1, 'telegram_stars', $2, $3, 'XTR', $4, $5, 'pending')
     returning id`,
    [params.userId, resolved.kind, resolved.sku, resolved.stars, resolved.amountUsdCents],
  )
  const orderId = inserted.rows[0].id

  try {
    const inv = await createStarsInvoiceLink({
      orderId,
      userId: params.userId,
      resolved,
      botToken: token,
      fetchFn: params.fetchFn,
    })
    await params.executor.query(
      `update public.orders
          set provider_invoice_id = $2,
              raw_payload = ($3::text)::jsonb
        where id = $1`,
      [orderId, inv.invoiceUrl, JSON.stringify({ invoiceUrl: inv.invoiceUrl, stars: inv.stars, interval: resolved.interval })],
    )
    return {
      status: 200,
      orderId,
      invoiceUrl: inv.invoiceUrl,
      stars: inv.stars,
      amountUsdCents: resolved.amountUsdCents,
      sku: resolved.sku,
      kind: resolved.kind,
    }
  } catch (err) {
    await params.executor.query(`update public.orders set status = 'failed' where id = $1`, [orderId]).catch(() => undefined)
    return { status: 502, error: err instanceof Error ? err.message : 'Unable to create Stars invoice' }
  }
}

export type TelegramPaymentUpdate = {
  update_id?: number
  pre_checkout_query?: {
    id: string
    currency?: string
    total_amount?: number
    invoice_payload?: string
  }
  message?: {
    text?: string
    from?: { id?: number; username?: string }
    successful_payment?: {
      currency?: string
      total_amount?: number
      invoice_payload?: string
      telegram_payment_charge_id?: string
      provider_payment_charge_id?: string
      subscription_expiration_date?: number
      is_recurring?: boolean
    }
  }
}

function parseInvoicePayload(raw: string | undefined): { orderId: string; userId: string; kind: 'plan' | 'pack'; sku: string; interval?: 'monthly' | 'annual' | null } | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    if (typeof data.orderId !== 'string' || typeof data.userId !== 'string' || typeof data.sku !== 'string') return null
    if (data.kind !== 'plan' && data.kind !== 'pack') return null
    return {
      orderId: data.orderId,
      userId: data.userId,
      kind: data.kind,
      sku: data.sku,
      interval: data.interval === 'annual' ? 'annual' : data.interval === 'monthly' ? 'monthly' : null,
    }
  } catch {
    return null
  }
}

async function answerPreCheckoutQuery(params: {
  queryId: string
  ok: boolean
  errorMessage?: string
  botToken?: string
  fetchFn?: FetchLike
}) {
  const token = (params.botToken ?? getServerEnv().TELEGRAM_BOT_TOKEN ?? '').trim()
  if (!token) return
  const fetchFn = params.fetchFn ?? fetch
  await fetchFn(`${TELEGRAM_API_BASE}/bot${token}/answerPreCheckoutQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pre_checkout_query_id: params.queryId,
      ok: params.ok,
      ...(params.errorMessage ? { error_message: params.errorMessage } : {}),
    }),
  })
}

export async function handleTelegramPaymentUpdate(params: {
  executor: SqlExecutor
  update: TelegramPaymentUpdate
  botToken?: string
  fetchFn?: FetchLike
}): Promise<
  | { handled: false }
  | { handled: true; type: 'pre_checkout_query'; ok: boolean; reason?: string }
  | { handled: true; type: 'successful_payment'; replayed: boolean; orderId: string; balance?: number; error?: string }
> {
  const { executor, update } = params

  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query
    const payload = parseInvoicePayload(q.invoice_payload)
    if (!payload || !UUID_RE.test(payload.orderId) || !UUID_RE.test(payload.userId) || q.currency !== 'XTR') {
      await answerPreCheckoutQuery({
        queryId: q.id,
        ok: false,
        errorMessage: 'Invalid Peach Studio order payload.',
        botToken: params.botToken,
        fetchFn: params.fetchFn,
      })
      return { handled: true, type: 'pre_checkout_query', ok: false, reason: 'invalid_payload' }
    }

    const found = await executor.query<{ id: string; user_id: string; status: string; pay_amount: string | number | null }>(
      `select id, user_id, status, pay_amount from public.orders where id = $1 limit 1`,
      [payload.orderId],
    )
    const order = found.rows[0]
    const expectedStars = Number(order?.pay_amount ?? -1)
    const valid = Boolean(order && order.user_id === payload.userId && order.status === 'pending' && q.total_amount === expectedStars)

    await answerPreCheckoutQuery({
      queryId: q.id,
      ok: valid,
      errorMessage: valid ? undefined : 'Order is no longer available or price changed.',
      botToken: params.botToken,
      fetchFn: params.fetchFn,
    })
    return { handled: true, type: 'pre_checkout_query', ok: valid, ...(valid ? {} : { reason: 'order_mismatch' }) }
  }

  const sp = update.message?.successful_payment
  if (!sp) return { handled: false }

  const chargeId = (sp.telegram_payment_charge_id ?? '').trim()
  const payload = parseInvoicePayload(sp.invoice_payload)
  if (!chargeId || !payload || !UUID_RE.test(payload.orderId) || !UUID_RE.test(payload.userId) || sp.currency !== 'XTR') {
    return { handled: true, type: 'successful_payment', replayed: false, orderId: payload?.orderId ?? '', error: 'invalid_payment' }
  }

  const transition = await executor.transaction(async tx => {
    const orderRes = await tx.query<{
      id: string
      user_id: string
      kind: 'plan' | 'pack'
      sku: string
      status: string
      pay_amount: string | number | null
    }>(
      `select id, user_id, kind, sku, status, pay_amount
       from public.orders
       where id = $1 and provider = 'telegram_stars'
       for update`,
      [payload.orderId],
    )
    const order = orderRes.rows[0]
    if (!order || order.user_id !== payload.userId) {
      return { kind: 'error' as const, replayed: false, orderId: payload.orderId, error: 'order_not_found' }
    }

    // Record webhook event idempotently
    const eventRes = await tx.query<{ id: string }>(
      `insert into public.payment_events (provider, provider_event_id, order_id, payload)
       values ('telegram_stars', $1, $2, ($3::text)::jsonb)
       on conflict (provider, provider_event_id) do nothing
       returning id`,
      [chargeId, order.id, JSON.stringify(update)],
    )
    const isDuplicateEvent = eventRes.rows.length === 0

    if (order.status === 'paid') {
      return { kind: 'replayed' as const, orderId: order.id }
    }

    if (order.status !== 'pending') {
      return { kind: 'error' as const, replayed: isDuplicateEvent, orderId: order.id, error: 'order_not_pending' }
    }

    const expectedStars = order.pay_amount === null ? null : Number(order.pay_amount)
    if (expectedStars !== null && sp.total_amount !== expectedStars) {
      return { kind: 'error' as const, replayed: isDuplicateEvent, orderId: order.id, error: 'amount_mismatch' }
    }

    await tx.query(
      `update public.orders
          set status = 'paid',
              provider_payment_id = coalesce(provider_payment_id, $2),
              paid_at = coalesce(paid_at, now())
        where id = $1`,
      [order.id, chargeId],
    )
    return { kind: 'credit' as const, order, isDuplicateEvent }
  })

  if (transition.kind === 'error') {
    return { handled: true, type: 'successful_payment', replayed: transition.replayed, orderId: transition.orderId, error: transition.error }
  }
  if (transition.kind === 'replayed') {
    return { handled: true, type: 'successful_payment', replayed: true, orderId: transition.orderId }
  }
  const { order, isDuplicateEvent } = transition

  let grantResult: { balance: number; replayed: boolean }
  if (order.kind === 'pack') {
    const pack = getPackCatalogEntry(order.sku)
    if (!pack) {
      return { handled: true, type: 'successful_payment', replayed: false, orderId: order.id, error: 'unknown_pack' }
    }
    grantResult = await grantPurchase(executor, {
      userId: order.user_id,
      amount: pack.peaches,
      label: `${pack.peaches.toLocaleString()} Peaches pack (Telegram Stars)`,
      providerPaymentId: chargeId,
      referenceId: order.id,
    })
  } else {
    const plan = getPlanCatalogEntry(order.sku)
    if (!plan) {
      return { handled: true, type: 'successful_payment', replayed: false, orderId: order.id, error: 'unknown_plan' }
    }
    const interval = payload.interval === 'annual' ? 'annual' : 'monthly'
    const periodDays = interval === 'annual' ? 365 : 30
    const periodEnd = sp.subscription_expiration_date
      ? new Date(sp.subscription_expiration_date * 1000)
      : new Date(Date.now() + periodDays * 24 * 60 * 60 * 1000)

    grantResult = await grantAllowance(executor, {
      userId: order.user_id,
      amount: plan.monthlyAllowance,
      label: `${plan.name} monthly allowance (Telegram Stars)`,
      referenceId: order.id,
      expiresAt: periodEnd,
      idempotencyKey: `order:${chargeId}`,
    })

    await executor.query(
      `insert into public.subscriptions (user_id, provider, provider_subscription_id, plan, billing_interval, status, current_period_start, current_period_end)
       values ($1, 'telegram_stars', $2, $3, $4, 'active', now(), $5::timestamptz)
       on conflict (provider_subscription_id) do update
         set status = 'active',
             current_period_end = excluded.current_period_end`,
      [order.user_id, `tg_sub_${order.user_id}_${plan.sku}`, plan.sku, interval, periodEnd.toISOString()],
    )

    await executor.query(
      `update public.profiles
          set plan = $2,
              plan_status = 'active',
              plan_expires_at = $3::timestamptz
        where id = $1`,
      [order.user_id, plan.sku, periodEnd.toISOString()],
    )
  }

  await executor.query(
    `update public.payment_events set processed_at = now() where provider = 'telegram_stars' and provider_event_id = $1`,
    [chargeId],
  )

  return {
    handled: true,
    type: 'successful_payment',
    replayed: isDuplicateEvent || grantResult.replayed,
    orderId: order.id,
    balance: grantResult.balance,
  }
}
