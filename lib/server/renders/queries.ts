import { requireFaces, MissingConsent } from './consent'
import {
  InsufficientPeachesError,
  releaseHoldInTx,
  spendInstant,
  type SqlExecutor,
  type SqlQueryClient,
} from '@/lib/server/ledger'
import { createDefaultSwapProvider, type SwapProvider } from '@/lib/server/providers/swap'
import { QUEUES } from '@/lib/server/queue'
import { RenderApiError } from '@/lib/server/renders/create'
import { reconcilePendingProviderCalls } from '@/lib/server/renders/recovery'
import {
  insertNotification,
  recordAnalyticsEvent,
  restoreFreeTrialInTx,
  transitionRenderInTx,
  type RenderStatus,
} from '@/lib/server/renders/state-machine'
import { getR2Storage, isR2Configured, type R2Storage } from '@/lib/storage/r2'

type RawRenderRow = {
  id: string
  short_id: string
  user_id: string
  kind: string
  source: string
  scene_id: string | null
  scene_slug?: string | null
  scene_title?: string | null
  quality: string
  status: RenderStatus
  stage: string | null
  progress: number
  prompt: string | null
  duration_seconds: number | null
  peaches_cost: number
  clean_unlock_cost: number
  unlocked: boolean
  unlocked_at: string | Date | null
  peaches_refunded: boolean
  email_me_when_ready: boolean
  output_key_clean: string | null
  output_key_preview: string | null
  poster_key: string | null
  provider: string | null
  provider_job_id: string | null
  attempt_count: number
  error_code: string | null
  error_message: string | null
  priority: number
  queued_at: string | Date
  started_at: string | Date | null
  completed_at: string | Date | null
  created_at: string | Date
  updated_at: string | Date
}

type RawOutputRow = {
  id: string
  kind: string
  r2_key: string
  width: number | null
  height: number | null
  bytes: string | number | null
  duration_ms: number | null
  watermarked: boolean
  provenance: unknown
  codec: string | null
}

function deliveryKey(renderId: string, kind: string, key: string) {
  const names =
    kind === 'preview_480'
      ? ['preview_480.mp4']
      : kind === 'preview_720'
        ? ['preview_720.mp4', 'preview_720.jpg']
        : kind === 'clean_1080'
          ? ['clean_1080.mp4', 'clean_1080.jpg']
          : kind === 'poster'
            ? ['poster.jpg']
            : null
  return Boolean(
    names &&
      ['', 'take-1/', 'take-2/'].some(prefix =>
        names.some(name => key === 'renders/' + renderId + '/' + prefix + name),
      ),
  )
}

function toIso(v: string | Date | null | undefined): string | null {
  if (!v) return null
  return v instanceof Date ? v.toISOString() : String(v)
}

async function authorizeDelivery(db: SqlQueryClient, row: RawRenderRow, now?: Date) {
  if (row.provider === 'mock') return
  if (row.source !== 'scene') {
    const inputs = await db.query<{ cnt: string | number }>(
      'select count(*)::int as cnt from public.render_inputs where render_id = $1',
      [row.id],
    )
    if (Number(inputs.rows[0]?.cnt ?? 0) === 0) return
  }
  try {
    await requireFaces(db, row.id, undefined, now)
  } catch (err) {
    if (err instanceof MissingConsent) throw new RenderApiError(403, 'CONSENT_REQUIRED', err.message)
    throw err
  }
}

function mapSummary(row: RawRenderRow) {
  return {
    id: row.id,
    shortId: row.short_id,
    kind: row.kind,
    source: row.source,
    sceneId: row.scene_id,
    sceneSlug: row.scene_slug ?? null,
    title: row.scene_title ?? null,
    quality: row.quality,
    status: row.status,
    stage: row.stage,
    progress: Number(row.progress ?? 0),
    prompt: row.prompt,
    durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
    peachesCost: Number(row.peaches_cost ?? 0),
    cleanUnlockCost: Number(row.clean_unlock_cost ?? 0),
    unlocked: Boolean(row.unlocked),
    unlockedAt: toIso(row.unlocked_at),
    peachesRefunded: Boolean(row.peaches_refunded),
    emailMeWhenReady: Boolean(row.email_me_when_ready),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    provider: row.provider,
    attemptCount: Number(row.attempt_count ?? 0),
    queuedAt: toIso(row.queued_at),
    startedAt: toIso(row.started_at),
    completedAt: toIso(row.completed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export async function listRenders(params: {
  executor: SqlExecutor
  userId: string
  status?: string | null
  search?: string | null
  limit?: number
  offset?: number
}) {
  const limit = Math.max(1, Math.min(100, params.limit ?? 20))
  const offset = Math.max(0, params.offset ?? 0)
  const where: string[] = ['r.user_id = $1']
  const values: unknown[] = [params.userId]
  let idx = 2

  if (params.status && params.status !== 'all') {
    const normalized = params.status.toLowerCase()
    if (normalized === 'processing') {
      where.push(`r.status in ('queued', 'preprocessing', 'rendering', 'postprocessing', 'moderating')`)
    } else {
      where.push(`r.status = $${idx++}`)
      values.push(normalized)
    }
  }
  if (params.search && params.search.trim()) {
    where.push(`(coalesce(s.title, '') ilike $${idx} or coalesce(r.prompt, '') ilike $${idx} or r.short_id ilike $${idx})`)
    values.push(`%${params.search.trim()}%`)
    idx++
  }

  const clause = where.join(' and ')
  const [rowsRes, countRes] = await Promise.all([
    params.executor.query<RawRenderRow>(
      `select r.*, s.slug as scene_slug, s.title as scene_title
       from public.renders r
       left join public.scenes s on s.id = r.scene_id
       where ${clause}
       order by r.created_at desc
       limit $${idx} offset $${idx + 1}`,
      [...values, limit, offset],
    ),
    params.executor.query<{ cnt: string | number }>(
      `select count(*)::int as cnt
       from public.renders r
       left join public.scenes s on s.id = r.scene_id
       where ${clause}`,
      values,
    ),
  ])

  return {
    items: rowsRes.rows.map(mapSummary),
    total: Number(countRes.rows[0]?.cnt ?? 0),
    limit,
    offset,
  }
}

export async function getRenderDetail(params: {
  executor: SqlExecutor
  userId: string
  renderId: string
  r2?: Pick<R2Storage, 'createPresignedGetUrl'>
  now?: Date
}) {
  const res = await params.executor.query<RawRenderRow>(
    `select r.*, s.slug as scene_slug, s.title as scene_title
     from public.renders r
     left join public.scenes s on s.id = r.scene_id
     where (r.id::text = $1 or r.short_id = $1)
     limit 1`,
    [params.renderId],
  )
  const row = res.rows[0]
  if (!row) {
    throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
  }
  if (row.user_id !== params.userId) {
    throw new RenderApiError(403, 'FORBIDDEN', 'You do not have access to this render.')
  }

  if (row.status === 'ready') await authorizeDelivery(params.executor, row, params.now)
  const outRes = await params.executor.query<RawOutputRow>(
    'select id, kind, r2_key, width, height, bytes, duration_ms, watermarked, codec, provenance from public.render_outputs where render_id = $1 order by kind asc',
    [row.id],
  )

  const canSign = Boolean(params.r2 || isR2Configured())
  const storage = canSign ? (params.r2 ?? getR2Storage()) : null
  const outputs = await Promise.all(
    outRes.rows.map(async out => {
      const hiddenClean = out.kind === 'clean_1080' && !row.unlocked && row.quality !== '1080p'
      const allowed = row.status === 'ready' && !hiddenClean && deliveryKey(row.id, out.kind, out.r2_key)
      let signedUrl: string | null = null
      if (allowed && storage) {
        try {
          const signed = await storage.createPresignedGetUrl({
            bucket: 'renders',
            key: out.r2_key, expiresIn: 120,
          })
          signedUrl = signed.url
        } catch {
          signedUrl = null
        }
      }
      return {
        id: out.id,
        kind: out.kind,
        r2Key: allowed ? out.r2_key : null,
        width: out.width,
        height: out.height,
        bytes: out.bytes === null ? null : Number(out.bytes),
        durationMs: out.duration_ms,
        watermarked: out.watermarked,
        codec: out.codec,
        provenance: out.provenance,
        locked: hiddenClean,
        url: signedUrl,
      }
    }),
  )

  const summary = mapSummary(row)
  return {
    ...summary,
    error: row.error_code
      ? { code: row.error_code, message: row.error_message ?? row.error_code }
      : null,
    outputs,
  }
}

export async function deleteOrCancelRender(params: {
  executor: SqlExecutor
  userId: string
  renderId: string
  r2?: Pick<R2Storage, 'deletePrefix'>
}) {
  const outcome = await params.executor.transaction(async tx => {
    const res = await tx.query<RawRenderRow>(
      'select * from public.renders where (id::text = $1 or short_id = $1) for update',
      [params.renderId],
    )
    const row = res.rows[0]
    if (!row) throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
    if (row.user_id !== params.userId) throw new RenderApiError(403, 'FORBIDDEN', 'Forbidden.')

    if (row.status === 'queued') {
      let refundLedgerId: string | null = null
      let refunded = false
      const holdRes = await tx.query<{
        id: string
        user_id: string
        render_id: string
        amount: string | number
        status: string
        lot_allocations: unknown
        hold_idempotency_key: string | null
        ledger_capture_id: string | null
        ledger_release_id: string | null
        created_at: string | Date
        resolved_at: string | Date | null
      }>('select * from public.peach_holds where render_id = $1 for update', [row.id])
      if (holdRes.rows[0]) {
        await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [row.user_id])
        const balRes = await tx.query<{ balance: string | number }>(
          'select balance from public.peach_balances where user_id = $1 for update',
          [row.user_id],
        )
        const currentBal = Number(balRes.rows[0]?.balance ?? 0)
        const h = holdRes.rows[0]
        const rel = await releaseHoldInTx(
          tx,
          {
            id: h.id,
            userId: h.user_id,
            renderId: h.render_id,
            amount: Number(h.amount),
            status: h.status as 'held' | 'captured' | 'released',
            lotAllocations: Array.isArray(h.lot_allocations)
              ? (h.lot_allocations as Array<{ lotId: string; amount: number }>)
              : [],
            holdIdempotencyKey: h.hold_idempotency_key,
            ledgerCaptureId: h.ledger_capture_id,
            ledgerReleaseId: h.ledger_release_id,
            createdAt: h.created_at instanceof Date ? h.created_at.toISOString() : String(h.created_at),
            resolvedAt: h.resolved_at ? String(h.resolved_at) : null,
          },
          currentBal,
          { reason: 'Canceled while queued' },
        )
        refundLedgerId = rel.ledgerEntry?.id ?? null
        refunded = true
      }

      let freeTrialRestored = false
      if (!refunded && Number(row.peaches_cost) === 0 && !row.peaches_refunded) {
        freeTrialRestored = await restoreFreeTrialInTx(tx, {
          userId: row.user_id,
          renderId: row.id,
        })
      }

      await transitionRenderInTx(tx, {
        renderId: row.id,
        to: 'canceled',
        stage: 'canceled',
        progress: 0,
        message: 'Canceled by user while queued',
        peachesRefunded: refunded || freeTrialRestored,
        refundLedgerId,
        data: freeTrialRestored ? { freeTrialRestored: true } : undefined,
      })

      if (refunded && row.peaches_cost > 0) {
        await insertNotification(tx, {
          userId: row.user_id,
          type: 'refund',
          title: 'Render canceled · Peaches returned',
          body: `${row.peaches_cost} Peaches were returned to your balance.`,
          href: `/jobs/${row.id}`,
        })
      } else if (freeTrialRestored) {
        await insertNotification(tx, {
          userId: row.user_id,
          type: 'refund',
          title: 'Render canceled · Free trial restored',
          body: 'Your free trial render was restored so you can try again.',
          href: `/jobs/${row.id}`,
        })
      }
      return { action: 'canceled' as const, renderId: row.id, refunded, freeTrialRestored }
    }

    if (row.status === 'ready' || row.status === 'failed' || row.status === 'canceled') {
      await tx.query('delete from public.renders where id = $1', [row.id])
      return { action: 'deleted' as const, renderId: row.id, refunded: false }
    }

    throw new RenderApiError(
      409,
      'RENDER_IN_PROGRESS',
      `Cannot delete or cancel a render while in status "${row.status}".`,
    )
  })

  if (outcome.action === 'deleted' && (params.r2 || isR2Configured())) {
    const storage = params.r2 ?? getR2Storage()
    await storage.deletePrefix({ bucket: 'renders', prefix: `renders/${outcome.renderId}/` }).catch(() => undefined)
  }

  return outcome
}

export async function patchRender(params: {
  executor: SqlExecutor
  userId: string
  renderId: string
  emailMeWhenReady: boolean
}) {
  const res = await params.executor.query<{ id: string; user_id: string; email_me_when_ready: boolean }>(
    `update public.renders
     set email_me_when_ready = $3, updated_at = now()
     where (id::text = $1 or short_id = $1) and user_id = $2
     returning id, user_id, email_me_when_ready`,
    [params.renderId, params.userId, params.emailMeWhenReady],
  )
  if (!res.rows[0]) {
    throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
  }
  return {
    renderId: res.rows[0].id,
    emailMeWhenReady: Boolean(res.rows[0].email_me_when_ready),
  }
}

export async function retryRender(params: {
  executor: SqlExecutor
  userId: string
  renderId: string
  provider?: Pick<SwapProvider, 'name' | 'poll'>
  now?: Date
  graceSeconds?: number
}) {
  // Pre-check outside row-locking transaction so remote provider polling never holds DB row locks.
  const preRes = await params.executor.query<RawRenderRow>(
    'select * from public.renders where (id::text = $1 or short_id = $1) limit 1',
    [params.renderId],
  )
  const preRow = preRes.rows[0]
  if (!preRow) throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
  if (preRow.user_id !== params.userId) throw new RenderApiError(403, 'FORBIDDEN', 'Forbidden.')
  if (preRow.status !== 'failed') {
    throw new RenderApiError(409, 'RETRY_NOT_ALLOWED', 'Only failed renders can be retried.')
  }
  if (preRow.peaches_refunded) {
    throw new RenderApiError(
      409,
      'RENDER_ALREADY_REFUNDED',
      'This render was already refunded. Create a new render to try again.',
    )
  }
  await authorizeDelivery(params.executor, preRow, params.now)

  const prePending = await params.executor.query<{ cnt: string | number }>(
    `select count(*)::int as cnt from public.provider_calls where render_id = $1 and status = 'pending'`,
    [preRow.id],
  )
  if (Number(prePending.rows[0]?.cnt ?? 0) > 0) {
    await reconcilePendingProviderCalls(params.executor, {
      renderId: preRow.id,
      provider: params.provider ?? createDefaultSwapProvider(),
      now: params.now,
      graceSeconds: params.graceSeconds,
    })
  }

  return params.executor.transaction(async tx => {
    const res = await tx.query<RawRenderRow>(
      'select * from public.renders where (id::text = $1 or short_id = $1) for update',
      [params.renderId],
    )
    const row = res.rows[0]
    if (!row) throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
    if (row.user_id !== params.userId) throw new RenderApiError(403, 'FORBIDDEN', 'Forbidden.')
    if (row.status !== 'failed') {
      throw new RenderApiError(409, 'RETRY_NOT_ALLOWED', 'Only failed renders can be retried.')
    }
    if (row.peaches_refunded) {
      throw new RenderApiError(
        409,
        'RENDER_ALREADY_REFUNDED',
        'This render was already refunded. Create a new render to try again.',
      )
    }

    await authorizeDelivery(tx, row, params.now)

    const pendingRes = await tx.query<{ cnt: string | number }>(
      `select count(*)::int as cnt from public.provider_calls where render_id = $1 and status = 'pending'`,
      [row.id],
    )
    if (Number(pendingRes.rows[0]?.cnt ?? 0) > 0) {
      throw new RenderApiError(
        409,
        'PROVIDER_CALL_UNRESOLVED',
        'Previous provider job is still in flight or awaiting reconciliation. Please retry shortly.',
      )
    }

    await tx.query(
      `update public.renders
       set status = 'queued', stage = 'queued', progress = 0,
           error_code = null, error_message = null,
           attempt_count = attempt_count + 1,
           queued_at = now(), completed_at = null, updated_at = now()
       where id = $1`,
      [row.id],
    )
    await tx.query(
      `insert into public.render_events (render_id, stage, status, progress, message)
       values ($1, 'queued', 'queued', 0, 'Retried by user')`,
      [row.id],
    )
    await tx.query(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ($1, $2, ($3::text)::jsonb, $4)`,
      [QUEUES.RENDER_ORCHESTRATE, row.id, JSON.stringify({ renderId: row.id }), Number(row.priority ?? 0)],
    )
    return { renderId: row.id, status: 'queued' as const, attemptCount: Number(row.attempt_count) + 1 }
  })
}

export async function unlockRenderClean(params: {
  executor: SqlExecutor
  userId: string
  renderId: string
  r2?: Pick<R2Storage, 'createPresignedGetUrl'>
  now?: Date
}) {
  const rowRes = await params.executor.query<RawRenderRow>(
    'select * from public.renders where (id::text = $1 or short_id = $1) limit 1',
    [params.renderId],
  )
  const row = rowRes.rows[0]
  if (!row) throw new RenderApiError(404, 'RENDER_NOT_FOUND', 'Render not found.')
  if (row.user_id !== params.userId) throw new RenderApiError(403, 'FORBIDDEN', 'Forbidden.')
  if (row.status !== 'ready') {
    throw new RenderApiError(409, 'RENDER_NOT_READY', 'Only ready renders can be unlocked.')
  }
  await authorizeDelivery(params.executor, row, params.now)
  if (row.unlocked) {
    throw new RenderApiError(409, 'ALREADY_UNLOCKED', 'Clean 1080p is already unlocked for this render.')
  }

  const outRes = await params.executor.query<RawOutputRow>(
    `select id, kind, r2_key, width, height, bytes, duration_ms, watermarked, codec
     from public.render_outputs
     where render_id = $1 and kind = 'clean_1080'
     limit 1`,
    [row.id],
  )
  const cleanKey = outRes.rows[0]?.r2_key ?? row.output_key_clean
  if (!cleanKey || !deliveryKey(row.id, 'clean_1080', cleanKey)) {
    throw new RenderApiError(409, 'CLEAN_OUTPUT_MISSING', 'Clean 1080p master is not available.')
  }

  const cost = Number(row.clean_unlock_cost ?? 0)
  let balanceAfter = 0
  if (cost > 0) {
    try {
      const spend = await spendInstant(params.executor, params.userId, cost, 'clean_unlock_spend', {
        referenceType: 'render',
        referenceId: row.id,
        label: 'Unlock clean 1080p',
        idempotencyKey: `render:${row.id}:unlock`,
      })
      balanceAfter = spend.balance
    } catch (err) {
      if (err instanceof InsufficientPeachesError) {
        throw new RenderApiError(402, 'INSUFFICIENT_PEACHES', err.message, {
          required: err.required,
          available: err.available,
        })
      }
      throw err
    }
  } else {
    const balRes = await params.executor.query<{ balance: string | number }>(
      'select balance from public.peach_balances where user_id = $1',
      [params.userId],
    )
    balanceAfter = Number(balRes.rows[0]?.balance ?? 0)
  }

  await params.executor.transaction(async tx => {
    await tx.query(
      'update public.renders set unlocked = true, unlocked_at = now(), updated_at = now() where id = $1',
      [row.id],
    )
    await tx.query(
      `insert into public.render_events (render_id, stage, status, progress, message)
       values ($1, 'ready', 'ready', 100, 'Clean 1080p unlocked')`,
      [row.id],
    )
    await recordAnalyticsEvent(tx, {
      userId: params.userId,
      event: 'unlock_clicked',
      props: { renderId: row.id, cost },
    })
  })

  let url: string | null = null
  if (params.r2 || isR2Configured()) {
    const storage = params.r2 ?? getR2Storage()
    const signed = await storage.createPresignedGetUrl({
      bucket: 'renders',
      key: cleanKey, expiresIn: 120,
    })
    url = signed.url
  }

  return {
    renderId: row.id,
    unlocked: true,
    cleanKey,
    url,
    peachesSpent: cost,
    balanceAfter,
  }
}
