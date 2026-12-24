import type { SqlQueryClient, SqlExecutor } from '@/lib/server/ledger'

export const RENDER_STATUSES = [
  'queued',
  'preprocessing',
  'rendering',
  'postprocessing',
  'moderating',
  'ready',
  'failed',
  'blocked',
  'canceled',
] as const

export type RenderStatus = (typeof RENDER_STATUSES)[number]

export const TERMINAL_RENDER_STATUSES: ReadonlySet<RenderStatus> = new Set([
  'ready',
  'failed',
  'canceled',
])

export const ACTIVE_RENDER_STATUSES: ReadonlyArray<RenderStatus> = [
  'queued',
  'preprocessing',
  'rendering',
  'postprocessing',
  'moderating',
]

export const STAGE_WEIGHTS: Record<RenderStatus, { min: number; max: number }> = {
  queued: { min: 0, max: 0 },
  preprocessing: { min: 0, max: 15 },
  rendering: { min: 15, max: 80 },
  postprocessing: { min: 80, max: 92 },
  moderating: { min: 92, max: 97 },
  ready: { min: 100, max: 100 },
  failed: { min: 0, max: 100 },
  blocked: { min: 92, max: 97 },
  canceled: { min: 0, max: 100 },
}

export const ALLOWED_TRANSITIONS: Record<RenderStatus, ReadonlyArray<RenderStatus>> = {
  queued: ['preprocessing', 'failed', 'canceled'],
  preprocessing: ['rendering', 'failed', 'canceled'],
  rendering: ['postprocessing', 'failed', 'blocked'],
  postprocessing: ['moderating', 'ready', 'failed', 'blocked'],
  moderating: ['ready', 'blocked', 'failed'],
  blocked: ['ready', 'failed', 'canceled'], // non-terminal: awaiting review decision
  ready: [], // terminal
  failed: [], // terminal (retry uses explicit re-queue path that increments attempt_count)
  canceled: [], // terminal
}

export class InvalidRenderTransitionError extends Error {
  readonly code = 'INVALID_RENDER_TRANSITION' as const
  readonly from: RenderStatus
  readonly to: RenderStatus

  constructor(from: RenderStatus, to: RenderStatus) {
    super(`Invalid render transition: ${from} -> ${to}`)
    this.name = 'InvalidRenderTransitionError'
    this.from = from
    this.to = to
  }
}

export function isTerminalStatus(status: RenderStatus): boolean {
  return TERMINAL_RENDER_STATUSES.has(status)
}

export function canTransition(from: RenderStatus, to: RenderStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false
}

export function clampProgressForStage(status: RenderStatus, rawProgress?: number): number {
  const bounds = STAGE_WEIGHTS[status]
  if (status === 'ready') return 100
  if (status === 'queued') return 0
  if (rawProgress === undefined) return bounds.min
  const rounded = Math.round(rawProgress)
  return Math.max(bounds.min, Math.min(bounds.max, rounded))
}

export interface TransitionParams {
  renderId: string
  to: RenderStatus
  stage?: string
  progress?: number
  message?: string
  data?: Record<string, unknown> | null
  errorCode?: string | null
  errorMessage?: string | null
  provider?: string | null
  providerJobId?: string | null
  providerCostUsd?: number | null
  outputKeyClean?: string | null
  outputKeyPreview?: string | null
  posterKey?: string | null
  peachesRefunded?: boolean
  refundLedgerId?: string | null
  allowSameStatusProgress?: boolean
}

export interface TransitionResult {
  renderId: string
  from: RenderStatus
  to: RenderStatus
  progress: number
  stage: string
}

export async function transitionRenderInTx(
  tx: SqlQueryClient,
  params: TransitionParams,
): Promise<TransitionResult> {
  const curRes = await tx.query<{
    id: string
    status: RenderStatus
    progress: number
    stage: string | null
    started_at: string | Date | null
  }>('select id, status, progress, stage, started_at from public.renders where id = $1 for update', [
    params.renderId,
  ])
  const current = curRes.rows[0]
  if (!current) {
    throw new Error(`Render not found: ${params.renderId}`)
  }

  const from = current.status
  const to = params.to
  const isProgressUpdate = params.allowSameStatusProgress && from === to && !isTerminalStatus(from)
  if (!isProgressUpdate && !canTransition(from, to)) {
    throw new InvalidRenderTransitionError(from, to)
  }

  const stage = params.stage ?? to
  const progress =
    params.progress !== undefined
      ? Math.max(0, Math.min(100, Math.round(params.progress)))
      : clampProgressForStage(to, current.progress)

  const sets: string[] = [
    'status = $2',
    'stage = $3',
    'progress = $4',
    'updated_at = now()',
  ]
  const values: unknown[] = [params.renderId, to, stage, progress]
  let idx = 5

  if (to === 'preprocessing' && !current.started_at) {
    sets.push('started_at = now()')
  }
  if (isTerminalStatus(to)) {
    sets.push('completed_at = now()')
  }
  if (params.errorCode !== undefined) {
    sets.push(`error_code = $${idx++}`)
    values.push(params.errorCode)
  }
  if (params.errorMessage !== undefined) {
    sets.push(`error_message = $${idx++}`)
    values.push(params.errorMessage)
  }
  if (params.provider !== undefined) {
    sets.push(`provider = $${idx++}`)
    values.push(params.provider)
  }
  if (params.providerJobId !== undefined) {
    sets.push(`provider_job_id = $${idx++}`)
    values.push(params.providerJobId)
  }
  if (params.providerCostUsd !== undefined) {
    sets.push(`provider_cost_usd = $${idx++}`)
    values.push(params.providerCostUsd)
  }
  if (params.outputKeyClean !== undefined) {
    sets.push(`output_key_clean = $${idx++}`)
    values.push(params.outputKeyClean)
  }
  if (params.outputKeyPreview !== undefined) {
    sets.push(`output_key_preview = $${idx++}`)
    values.push(params.outputKeyPreview)
  }
  if (params.posterKey !== undefined) {
    sets.push(`poster_key = $${idx++}`)
    values.push(params.posterKey)
  }
  if (params.peachesRefunded !== undefined) {
    sets.push(`peaches_refunded = $${idx++}`)
    values.push(params.peachesRefunded)
  }
  if (params.refundLedgerId !== undefined) {
    sets.push(`refund_ledger_id = $${idx++}`)
    values.push(params.refundLedgerId)
  }

  await tx.query(`update public.renders set ${sets.join(', ')} where id = $1`, values)

  await tx.query(
    `insert into public.render_events (render_id, stage, status, progress, message, data)
     values ($1, $2, $3, $4, $5, ($6::text)::jsonb)`,
    [
      params.renderId,
      stage,
      to,
      progress,
      params.message ?? `${from} -> ${to}`,
      params.data ? JSON.stringify(params.data) : null,
    ],
  )

  return { renderId: params.renderId, from, to, progress, stage }
}

export function transitionRender(
  executor: SqlExecutor,
  params: TransitionParams,
): Promise<TransitionResult> {
  return executor.transaction(tx => transitionRenderInTx(tx, params))
}

export async function recordAnalyticsEvent(
  tx: SqlQueryClient,
  params: { userId: string; event: string; props?: Record<string, unknown> },
): Promise<void> {
  await tx.query(
    `insert into public.analytics_events (user_id, event, props)
     values ($1, $2, ($3::text)::jsonb)`,
    [params.userId, params.event, JSON.stringify(params.props ?? {})],
  )
}

export async function insertNotification(
  tx: SqlQueryClient,
  params: { userId: string; type: string; title: string; body: string; href?: string },
): Promise<void> {
  await tx.query(
    `insert into public.notifications (user_id, type, title, body, href)
     values ($1, $2, $3, $4, $5)`,
    [params.userId, params.type, params.title, params.body, params.href ?? null],
  )
}

/**
 * Atomically restores `profiles.free_trial_used = false` when a free-trial render
 * fails or is canceled before delivery. Must be called inside the same transaction
 * that locks the render row and verifies non-terminal -> failed/canceled transition.
 */
export async function restoreFreeTrialInTx(
  tx: SqlQueryClient,
  params: { userId: string; renderId: string },
): Promise<boolean> {
  const evRes = await tx.query<{ is_free_trial: boolean }>(
    `select exists (
       select 1
       from public.render_events
       where render_id = $1
         and (data->>'freeTrial') = 'true'
     ) as is_free_trial`,
    [params.renderId],
  )
  if (!evRes.rows[0]?.is_free_trial) return false

  await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [params.userId])

  const otherRes = await tx.query<{ has_other: boolean }>(
    `select exists (
       select 1
       from public.renders r
       join public.render_events re on re.render_id = r.id
       where r.user_id = $1
         and r.id <> $2
         and r.status not in ('failed', 'canceled')
         and (re.data->>'freeTrial') = 'true'
     ) as has_other`,
    [params.userId, params.renderId],
  )
  if (otherRes.rows[0]?.has_other) return false

  const upd = await tx.query<{ id: string }>(
    `update public.profiles
     set free_trial_used = false
     where id = $1 and free_trial_used = true
     returning id`,
    [params.userId],
  )
  return Boolean(upd.rows[0])
}
