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

export const SUPABASE_CHECKOUT_DISABLED_MESSAGE =
  'Checkout coming soon — claim your 100 free Peaches above'

export function isSimulatedCheckoutAllowed(mode: AuthMode): boolean {
  return mode === 'demo'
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
