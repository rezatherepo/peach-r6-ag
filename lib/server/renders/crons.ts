import { runConsentPurge, type PurgeR2Storage } from '@/lib/server/consent-api'
import { expireLots, reconcile, type SqlExecutor } from '@/lib/server/ledger'
import { createDefaultSwapProvider, getPollBudget, type SwapProvider } from '@/lib/server/providers/swap'
import { finalizeRenderFailure } from '@/lib/server/renders/orchestrator'
import { reconcilePendingProviderCalls } from '@/lib/server/renders/recovery'
import { ACTIVE_RENDER_STATUSES } from '@/lib/server/renders/state-machine'

/**
 * Reaps renders stuck in an active state longer than `timeoutSeconds`.
 * Reconciles pending provider calls first (best-effort; poll errors are logged and
 * do not abort reaping), then marks them `failed` (`timeout`) and refunds held Peaches.
 */
export async function runRenderReaper(
  executor: SqlExecutor,
  options?: {
    timeoutSeconds?: number
    now?: Date
    provider?: Pick<SwapProvider, 'name' | 'poll'>
    graceSeconds?: number
  },
): Promise<{ reaped: number; renderIds: string[] }> {
  const runpodBudget = getPollBudget('runpod')
  const envTimeout = Number(process.env.RENDER_TIMEOUT_SECONDS ?? 1320)
  const defaultTimeout = Math.max(1320, envTimeout, runpodBudget.totalTimeoutSeconds + 120)
  const timeoutSeconds = options?.timeoutSeconds ?? defaultTimeout
  const now = options?.now ?? new Date()
  const cutoffIso = new Date(now.getTime() - timeoutSeconds * 1000).toISOString()

  const placeholders = ACTIVE_RENDER_STATUSES.map((_, i) => `$${i + 2}`).join(', ')
  const staleRes = await executor.query<{ id: string; status: string; provider_job_id: string | null }>(
    `select id, status, provider_job_id
     from public.renders
     where updated_at < $1::timestamptz
       and status in (${placeholders})
     limit 100`,
    [cutoffIso, ...ACTIVE_RENDER_STATUSES],
  )

  const provider = staleRes.rows.length > 0 ? (options?.provider ?? createDefaultSwapProvider()) : null
  const renderIds: string[] = []
  for (const row of staleRes.rows) {
    if (provider) {
      try {
        await reconcilePendingProviderCalls(executor, {
          renderId: row.id,
          provider,
          now,
          graceSeconds: options?.graceSeconds,
        })
      } catch (err) {
        console.error(`[render.reaper] reconcile failed for render=${row.id}:`, err)
      }
    }
    await finalizeRenderFailure({
      executor,
      renderId: row.id,
      errorCode: 'timeout',
      errorMessage: `Render exceeded stage timeout (${timeoutSeconds}s). Peaches returned.`,
    })
    renderIds.push(row.id)
  }

  return { reaped: renderIds.length, renderIds }
}

/** Hourly cron: expires overdue promotional Peach lots. */
export async function runLedgerExpire(executor: SqlExecutor, now: Date = new Date()) {
  return expireLots(executor, now)
}

/** Hourly cron: deletes private R2 objects for consent grants past purge_after and records deletion evidence. */
export async function runConsentPurgeCron(
  executor: SqlExecutor,
  options?: { r2?: PurgeR2Storage | null; now?: Date; limit?: number; dryRun?: boolean },
) {
  return runConsentPurge(executor, {
    r2: options?.r2,
    now: options?.now,
    limit: options?.limit,
    dryRun: options?.dryRun,
    actor: 'cron:consent.purge',
    route: 'cron:consent.purge',
  })
}

/** Daily cron: reconciles every user with ledger or hold activity. */
export async function runReconcileDaily(executor: SqlExecutor): Promise<{
  checked: number
  mismatches: Array<{ userId: string; balance: number; ledgerSum: number; lotSum: number; heldSum: number }>
  staleHoldsTotal: number
  ok: boolean
}> {
  const usersRes = await executor.query<{ user_id: string }>(
    `select distinct user_id from (
       select user_id from public.peach_balances
       union
       select user_id from public.peach_ledger
       union
       select user_id from public.peach_holds where status = 'held'
     ) u`,
  )
  const mismatches: Array<{ userId: string; balance: number; ledgerSum: number; lotSum: number; heldSum: number }> = []
  let staleHoldsTotal = 0

  for (const row of usersRes.rows) {
    const report = await reconcile(executor, row.user_id)
    staleHoldsTotal += report.staleHolds
    if (!report.ok) {
      mismatches.push({
        userId: row.user_id,
        balance: report.balance,
        ledgerSum: report.ledgerSum,
        lotSum: report.lotSum,
        heldSum: report.heldSum,
      })
      console.warn('[reconcile.daily] MISMATCH:', JSON.stringify(report))
    }
    if (report.staleHolds > 0) {
      console.warn('[reconcile.daily] stale holds (>24h):', row.user_id, report.staleHolds)
    }
  }

  return {
    checked: usersRes.rows.length,
    mismatches,
    staleHoldsTotal,
    ok: mismatches.length === 0,
  }
}

/** Consumer stub for `notify.send` (real email/Telegram wiring lands in Phase 10). */
export async function processNotifySend(payload: Record<string, unknown>): Promise<{ sent: boolean; channel: string }> {
  console.log('[notify.send] stub delivery:', JSON.stringify(payload))
  return { sent: true, channel: 'log' }
}
