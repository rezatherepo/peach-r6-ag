import type { SqlExecutor } from '@/lib/server/ledger'
import type { SwapProvider } from '@/lib/server/providers/swap'
import { settleCall } from '@/lib/server/renders/calls'

export type ReconcileUnresolvedReason =
  | 'provider_mismatch'
  | 'provider_in_flight'
  | 'provider_poll_error'
  | 'awaiting_submit_evidence'

export interface ReconcileSettledItem {
  idempotency_key: string
  external_id: string | null
  status: 'success' | 'failed'
  cost_usd: number | null
}

export interface ReconcileUnresolvedItem {
  idempotency_key: string
  external_id: string | null
  reason: ReconcileUnresolvedReason
  detail?: string
}

export interface ReconcilePendingResult {
  settled: ReconcileSettledItem[]
  unresolved: ReconcileUnresolvedItem[]
}

const DEFAULT_RECONCILE_GRACE_SECONDS = 120
const RECONCILE_POLL_TIMEOUT_MS = 10_000

/**
 * Reconcile pending `public.provider_calls` rows for a render before retry or reaping.
 * Never deletes/re-reserves rows, never submits new work, fails closed on in-flight or
 * ambiguous calls within grace, and is idempotent on repeat runs.
 */
export async function reconcilePendingProviderCalls(
  executor: SqlExecutor,
  params: {
    renderId: string
    provider: Pick<SwapProvider, 'name' | 'poll'>
    now?: Date
    graceSeconds?: number
    signal?: AbortSignal
  },
): Promise<ReconcilePendingResult> {
  const now = params.now ?? new Date()
  const envGrace = Number(process.env.PROVIDER_RECONCILE_GRACE_SECONDS ?? DEFAULT_RECONCILE_GRACE_SECONDS)
  const defaultGrace = Number.isFinite(envGrace) && envGrace >= 0 ? envGrace : DEFAULT_RECONCILE_GRACE_SECONDS
  const graceSeconds = Math.max(0, params.graceSeconds ?? defaultGrace)

  const pendingRes = await executor.query<{
    idempotency_key: string
    provider: string
    external_id: string | null
    started_at: string | Date
  }>(
    `select idempotency_key, provider, external_id, started_at
     from public.provider_calls
     where render_id = $1 and status = 'pending'
     order by started_at asc`,
    [params.renderId],
  )

  const settled: ReconcileSettledItem[] = []
  const unresolved: ReconcileUnresolvedItem[] = []

  for (const row of pendingRes.rows) {
    if (row.provider !== params.provider.name) {
      unresolved.push({
        idempotency_key: row.idempotency_key,
        external_id: row.external_id,
        reason: 'provider_mismatch',
      })
      continue
    }

    if (row.external_id) {
      const timeoutSignal = AbortSignal.timeout(RECONCILE_POLL_TIMEOUT_MS)
      const pollSignal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal
      let pollRes
      try {
        pollRes = await params.provider.poll(row.external_id, pollSignal)
      } catch (err) {
        unresolved.push({
          idempotency_key: row.idempotency_key,
          external_id: row.external_id,
          reason: 'provider_poll_error',
          detail: err instanceof Error ? err.message : String(err),
        })
        continue
      }

      if (pollRes.status === 'succeeded') {
        const cost = typeof pollRes.costUsd === 'number' && Number.isFinite(pollRes.costUsd) ? pollRes.costUsd : undefined
        await settleCall(executor, row.idempotency_key, 'success', cost)
        settled.push({
          idempotency_key: row.idempotency_key,
          external_id: row.external_id,
          status: 'success',
          cost_usd: cost ?? null,
        })
      } else if (pollRes.status === 'failed') {
        const cost = typeof pollRes.costUsd === 'number' && Number.isFinite(pollRes.costUsd) ? pollRes.costUsd : undefined
        await settleCall(executor, row.idempotency_key, 'failed', cost)
        settled.push({
          idempotency_key: row.idempotency_key,
          external_id: row.external_id,
          status: 'failed',
          cost_usd: cost ?? null,
        })
      } else {
        unresolved.push({
          idempotency_key: row.idempotency_key,
          external_id: row.external_id,
          reason: 'provider_in_flight',
        })
      }
      continue
    }

    // external_id is null: ambiguous submit before acceptance evidence landed
    const startedMs = row.started_at instanceof Date ? row.started_at.getTime() : Date.parse(String(row.started_at))
    const ageSeconds = Number.isFinite(startedMs) ? (now.getTime() - startedMs) / 1000 : 0
    if (ageSeconds < graceSeconds) {
      unresolved.push({
        idempotency_key: row.idempotency_key,
        external_id: null,
        reason: 'awaiting_submit_evidence',
      })
    } else {
      // Ambiguous submit past grace -> settle as failed with cost = null (unknown spend is NOT 0)
      await settleCall(executor, row.idempotency_key, 'failed')
      settled.push({
        idempotency_key: row.idempotency_key,
        external_id: null,
        status: 'failed',
        cost_usd: null,
      })
    }
  }

  return { settled, unresolved }
}
