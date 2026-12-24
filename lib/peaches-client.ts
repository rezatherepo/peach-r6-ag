import type { CryptoCoinId } from '@/lib/crypto'
import type { AuthMode } from '@/lib/supabase/mode'

export type FlashStatusPayload = {
  active: boolean
  claimed: boolean
  endsAt: string | null
  amount: number
}

export type FlashClaimOutcome =
  | {
      ok: true
      amount: number
      balance: number
      alreadyClaimed: boolean
      expiresAt: string | null
    }
  | {
      ok: false
      status: number
      error: string
    }

export type CheckoutCapabilities = {
  checkoutEnabled: boolean
  starsEnabled: boolean
  cryptoEnabled: boolean
  cryptoCurrencies: CryptoCoinId[]
}

export type StarsCheckoutOutcome =
  | {
      ok: true
      orderId: string
      invoiceUrl: string
      stars: number
    }
  | {
      ok: false
      status: number
      error: string
    }

export type CryptoCheckoutOutcome =
  | {
      ok: true
      orderId: string
      paymentId: string
      payAddress: string
      payAmount: number
      payCurrency: string
      expiresAt: string | null
    }
  | {
      ok: false
      status: number
      error: string
    }

export const SUPABASE_CHECKOUT_DISABLED_MESSAGE =
  'Checkout coming soon — claim your 100 free Peaches above'

export function isSimulatedCheckoutAllowed(mode: AuthMode): boolean {
  return mode === 'demo'
}

export async function fetchCheckoutCapabilities(
  fetchFn: typeof fetch = fetch,
): Promise<CheckoutCapabilities> {
  try {
    const res = await fetchFn('/api/peaches/config', { cache: 'no-store' })
    if (!res.ok) {
      return { checkoutEnabled: false, starsEnabled: false, cryptoEnabled: false, cryptoCurrencies: [] }
    }
    const data = (await res.json()) as Partial<CheckoutCapabilities>
    const cryptoCurrencies = Array.isArray(data.cryptoCurrencies)
      ? (data.cryptoCurrencies.filter(c => typeof c === 'string') as CryptoCoinId[])
      : []
    const starsEnabled = Boolean(data.starsEnabled)
    const cryptoEnabled = Boolean(data.cryptoEnabled) && cryptoCurrencies.length > 0
    return {
      checkoutEnabled: Boolean(data.checkoutEnabled) && (starsEnabled || cryptoEnabled),
      starsEnabled,
      cryptoEnabled,
      cryptoCurrencies,
    }
  } catch {
    return { checkoutEnabled: false, starsEnabled: false, cryptoEnabled: false, cryptoCurrencies: [] }
  }
}

export async function submitStarsCheckout(
  input: { kind: 'plan' | 'pack'; sku: string; interval?: 'monthly' | 'annual' },
  fetchFn: typeof fetch = fetch,
): Promise<StarsCheckoutOutcome> {
  try {
    const res = await fetchFn('/api/checkout/stars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
    })
    const data = (await res.json().catch(() => ({}))) as {
      orderId?: string
      invoiceUrl?: string
      stars?: number
      error?: string
    }
    if (!res.ok || !data.invoiceUrl || !data.orderId) {
      return {
        ok: false,
        status: res.status,
        error: data.error || 'Telegram Stars checkout is currently unavailable.',
      }
    }
    return {
      ok: true,
      orderId: data.orderId,
      invoiceUrl: data.invoiceUrl,
      stars: Number(data.stars ?? 0) || 0,
    }
  } catch {
    return { ok: false, status: 0, error: 'Network error while creating Telegram Stars invoice.' }
  }
}

export async function submitCryptoCheckout(
  input: { kind: 'plan' | 'pack'; sku: string; interval?: 'monthly' | 'annual'; currency: CryptoCoinId },
  fetchFn: typeof fetch = fetch,
): Promise<CryptoCheckoutOutcome> {
  try {
    const res = await fetchFn('/api/checkout/crypto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
    })
    const data = (await res.json().catch(() => ({}))) as {
      orderId?: string
      paymentId?: string
      payAddress?: string
      payAmount?: number
      payCurrency?: string
      expiresAt?: string | null
      error?: string
    }
    if (!res.ok || !data.payAddress || !data.orderId) {
      return {
        ok: false,
        status: res.status,
        error: data.error || 'Crypto checkout is currently unavailable.',
      }
    }
    return {
      ok: true,
      orderId: data.orderId,
      paymentId: String(data.paymentId ?? ''),
      payAddress: data.payAddress,
      payAmount: Number(data.payAmount ?? 0) || 0,
      payCurrency: data.payCurrency ?? input.currency,
      expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    }
  } catch {
    return { ok: false, status: 0, error: 'Network error while creating crypto payment order.' }
  }
}

export async function fetchSupabaseFlashStatus(
  fetchFn: typeof fetch = fetch,
): Promise<FlashStatusPayload | null> {
  try {
    const res = await fetchFn('/api/flash', { cache: 'no-store' })
    if (!res.ok) return null
    const data = (await res.json()) as Partial<FlashStatusPayload>
    return {
      active: Boolean(data.active),
      claimed: Boolean(data.claimed),
      endsAt: typeof data.endsAt === 'string' ? data.endsAt : null,
      amount: Number(data.amount ?? 0) || 0,
    }
  } catch {
    return null
  }
}

export async function submitSupabaseFlashClaim(
  fetchFn: typeof fetch = fetch,
): Promise<FlashClaimOutcome> {
  try {
    const res = await fetchFn('/api/flash/claim', {
      method: 'POST',
      headers: { Accept: 'application/json' },
    })
    const data = (await res.json().catch(() => ({}))) as {
      amount?: number
      balance?: number
      alreadyClaimed?: boolean
      expiresAt?: string
      error?: string
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          data.error ||
          (res.status === 404
            ? 'No active flash bonus campaign right now.'
            : res.status === 429
              ? 'Too many requests — please try again shortly.'
              : 'Unable to claim flash bonus right now.'),
      }
    }
    return {
      ok: true,
      amount: Number(data.amount ?? 100) || 100,
      balance: Number(data.balance ?? 0) || 0,
      alreadyClaimed: Boolean(data.alreadyClaimed),
      expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    }
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Network error while claiming flash bonus.',
    }
  }
}
