import 'server-only'

import postgres from 'postgres'

export interface SqlQueryResult<Row = Record<string, unknown>> {
  rows: Row[]
}

export interface SqlQueryClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sqlText: string,
    params?: readonly unknown[],
  ): Promise<SqlQueryResult<Row>>
}

export interface SqlExecutor extends SqlQueryClient {
  transaction<T>(fn: (tx: SqlQueryClient) => Promise<T>): Promise<T>
}

export class InsufficientPeachesError extends Error {
  readonly code = 'INSUFFICIENT_PEACHES' as const
  readonly required: number
  readonly available: number

  constructor(required: number, available: number) {
    super(`Insufficient Peaches: need ${required}, available ${available}`)
    this.name = 'InsufficientPeachesError'
    this.required = required
    this.available = available
  }
}

export class HoldNotFoundError extends Error {
  readonly code = 'HOLD_NOT_FOUND' as const
  constructor(renderId: string) {
    super(`No Peach hold found for render ${renderId}`)
    this.name = 'HoldNotFoundError'
  }
}

export class InvalidHoldStateError extends Error {
  readonly code = 'INVALID_HOLD_STATE' as const
  constructor(message: string) {
    super(message)
    this.name = 'InvalidHoldStateError'
  }
}

export class InvalidLedgerAmountError extends Error {
  readonly code = 'INVALID_AMOUNT' as const
  constructor(amount: number) {
    super(`Peach ledger amounts must be positive safe integers (got ${String(amount)})`)
    this.name = 'InvalidLedgerAmountError'
  }
}

export function assertNoNegativeBalance(balance: number): number {
  if (!Number.isSafeInteger(balance) || balance < 0) {
    throw new Error(`Ledger invariant violation: negative or invalid balance ${String(balance)}`)
  }
  return balance
}

function assertPositiveInt(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new InvalidLedgerAmountError(amount)
  }
  return amount
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

function parseAllocations(raw: unknown): Array<{ lotId: string; amount: number }> {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter(
      (item): item is { lotId: string; amount: number } =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as { lotId?: unknown }).lotId === 'string' &&
        typeof (item as { amount?: unknown }).amount === 'number' &&
        Number.isFinite((item as { amount: number }).amount) &&
        (item as { amount: number }).amount > 0,
    )
    .map(item => ({ lotId: item.lotId, amount: Math.trunc(item.amount) }))
}

type RawLedgerRow = {
  id: string
  user_id: string
  type: string
  amount: string | number
  balance_after: string | number
  label: string
  reference_type: string | null
  reference_id: string | null
  expires_at: string | Date | null
  idempotency_key: string
  created_at: string | Date
}

export type LedgerRecord = {
  id: string
  userId: string
  type: string
  amount: number
  balanceAfter: number
  label: string
  referenceType: string | null
  referenceId: string | null
  expiresAt: string | null
  idempotencyKey: string
  createdAt: string
}

function mapLedgerRow(row: RawLedgerRow): LedgerRecord {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    amount: Number(row.amount),
    balanceAfter: Number(row.balance_after),
    label: row.label,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    expiresAt: toNullableIso(row.expires_at),
    idempotencyKey: row.idempotency_key,
    createdAt: toIso(row.created_at),
  }
}

type RawHoldRow = {
  id: string
  user_id: string
  render_id: string
  amount: string | number
  status: 'held' | 'captured' | 'released'
  lot_allocations: unknown
  hold_idempotency_key: string | null
  ledger_capture_id: string | null
  ledger_release_id: string | null
  created_at: string | Date
  resolved_at: string | Date | null
}

export type HoldRecord = {
  id: string
  userId: string
  renderId: string
  amount: number
  status: 'held' | 'captured' | 'released'
  lotAllocations: Array<{ lotId: string; amount: number }>
  holdIdempotencyKey: string | null
  ledgerCaptureId: string | null
  ledgerReleaseId: string | null
  createdAt: string
  resolvedAt: string | null
}

export function mapHoldRow(row: RawHoldRow): HoldRecord {
  return {
    id: row.id,
    userId: row.user_id,
    renderId: row.render_id,
    amount: Number(row.amount),
    status: row.status,
    lotAllocations: parseAllocations(row.lot_allocations),
    holdIdempotencyKey: row.hold_idempotency_key,
    ledgerCaptureId: row.ledger_capture_id,
    ledgerReleaseId: row.ledger_release_id,
    createdAt: toIso(row.created_at),
    resolvedAt: toNullableIso(row.resolved_at),
  }
}

let cachedPgSql: postgres.Sql | null = null

function getSharedPgSql(): postgres.Sql {
  if (!cachedPgSql) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set')
    cachedPgSql = postgres(url, { max: 5, prepare: false })
  }
  return cachedPgSql
}

type PgUnsafeRunner = {
  unsafe: (query: string, parameters?: unknown[]) => PromiseLike<Iterable<unknown>>
}

async function runPgQuery<Row extends Record<string, unknown>>(
  runner: PgUnsafeRunner,
  sqlText: string,
  params: readonly unknown[] = [],
): Promise<SqlQueryResult<Row>> {
  const result = await runner.unsafe(sqlText, [...params])
  return { rows: Array.from(result) as Row[] }
}

/** Creates a transactional executor backed by postgres.js (`DATABASE_URL`). */
export function createPostgresExecutor(sql?: postgres.Sql): SqlExecutor {
  const instance = sql ?? getSharedPgSql()
  return {
    query: (text, params) => runPgQuery(instance as unknown as PgUnsafeRunner, text, params),
    transaction: async <T>(fn: (tx: SqlQueryClient) => Promise<T>): Promise<T> => {
      let out!: T
      await instance.begin(async trx => {
        out = await fn({
          query: (text, params) => runPgQuery(trx as unknown as PgUnsafeRunner, text, params),
        })
      })
      return out
    },
  }
}

/** Adapter for `@electric-sql/pglite` or compatible test Postgres drivers. */
export function createPgliteExecutor(db: {
  query: <Row = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: Row[] }>
  transaction: <T>(fn: (tx: { query: <Row = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: Row[] }> }) => Promise<T>) => Promise<T>
}): SqlExecutor {
  return {
    query: <Row extends Record<string, unknown>>(text: string, params?: readonly unknown[]) =>
      db.query<Row>(text, params ? [...params] : undefined),
    transaction: fn =>
      db.transaction(tx =>
        fn({
          query: <Row extends Record<string, unknown>>(text: string, params?: readonly unknown[]) =>
            tx.query<Row>(text, params ? [...params] : undefined),
        }),
      ),
  }
}

async function lockUserAndBalance(tx: SqlQueryClient, userId: string): Promise<number> {
  // Single lock ordering across all operations avoids cross-row deadlocks under concurrent spends.
  await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [userId])
  await tx.query(
    'insert into public.peach_balances (user_id, balance) values ($1, 0) on conflict (user_id) do nothing',
    [userId],
  )
  const balRes = await tx.query<{ balance: string | number }>(
    'select balance from public.peach_balances where user_id = $1 for update',
    [userId],
  )
  if (!balRes.rows[0]) {
    throw new Error(`Profile balance row missing for ${userId}`)
  }
  return assertNoNegativeBalance(Number(balRes.rows[0].balance))
}

async function findLedgerByKey(tx: SqlQueryClient, idempotencyKey: string): Promise<LedgerRecord | null> {
  const existing = await tx.query<RawLedgerRow>(
    'select * from public.peach_ledger where idempotency_key = $1',
    [idempotencyKey],
  )
  return existing.rows[0] ? mapLedgerRow(existing.rows[0]) : null
}

async function expireOverdueLotsInTx(
  tx: SqlQueryClient,
  userId: string,
  now: Date,
  startingBalance: number,
): Promise<{ balance: number; expiredCount: number; expiredAmount: number }> {
  const overdue = await tx.query<{ id: string; amount_remaining: string | number }>(
    `select id, amount_remaining
     from public.peach_lots
     where user_id = $1
       and amount_remaining > 0
       and expires_at is not null
       and expires_at <= $2::timestamptz
     order by expires_at asc, created_at asc, id asc
     for update`,
    [userId, now.toISOString()],
  )

  let balance = startingBalance
  let expiredCount = 0
  let expiredAmount = 0

  for (const lot of overdue.rows) {
    const remaining = Number(lot.amount_remaining)
    if (remaining <= 0) continue

    const idemKey = `expiry:${lot.id}`
    const existing = await findLedgerByKey(tx, idemKey)
    if (existing) {
      await tx.query('update public.peach_lots set amount_remaining = 0 where id = $1', [lot.id])
      continue
    }

    balance = assertNoNegativeBalance(balance - remaining)
    await tx.query(
      `insert into public.peach_ledger
        (user_id, type, amount, balance_after, label, reference_type, reference_id, idempotency_key, created_at)
       values ($1, 'expiry', $2, $3, 'Peaches expired', 'lot', $4, $5, $6::timestamptz)`,
      [userId, -remaining, balance, lot.id, idemKey, now.toISOString()],
    )
    await tx.query('update public.peach_lots set amount_remaining = 0 where id = $1', [lot.id])
    expiredCount++
    expiredAmount += remaining
  }

  if (expiredAmount > 0) {
    await tx.query('update public.peach_balances set balance = $2 where user_id = $1', [userId, balance])
  }

  return { balance, expiredCount, expiredAmount }
}

async function deductFifoLotsInTx(
  tx: SqlQueryClient,
  userId: string,
  amount: number,
  now: Date,
  currentBalance: number,
): Promise<{ allocations: Array<{ lotId: string; amount: number }>; newBalance: number }> {
  if (currentBalance < amount) {
    throw new InsufficientPeachesError(amount, currentBalance)
  }

  const lotRes = await tx.query<{ id: string; amount_remaining: string | number }>(
    `select id, amount_remaining
     from public.peach_lots
     where user_id = $1
       and amount_remaining > 0
       and (expires_at is null or expires_at > $2::timestamptz)
     order by expires_at asc nulls last, created_at asc, id asc
     for update`,
    [userId, now.toISOString()],
  )

  let left = amount
  const allocations: Array<{ lotId: string; amount: number }> = []

  for (const lot of lotRes.rows) {
    if (left <= 0) break
    const avail = Number(lot.amount_remaining)
    if (avail <= 0) continue
    const take = Math.min(avail, left)
    await tx.query(
      'update public.peach_lots set amount_remaining = amount_remaining - $2 where id = $1',
      [lot.id, take],
    )
    allocations.push({ lotId: lot.id, amount: take })
    left -= take
  }

  if (left > 0) {
    throw new InsufficientPeachesError(amount, amount - left)
  }

  const newBalance = assertNoNegativeBalance(currentBalance - amount)
  await tx.query('update public.peach_balances set balance = $2 where user_id = $1', [userId, newBalance])
  return { allocations, newBalance }
}

export type CreditSourceType =
  | 'plan_allowance'
  | 'pack_purchase'
  | 'flash_bonus'
  | 'referral_bonus'
  | 'admin_grant'
  | 'admin_refund'
  | 'render_refund'
  | 'adjustment'

export async function creditPeachesInTx(
  tx: SqlQueryClient,
  params: {
    userId: string
    amount: number
    type: CreditSourceType
    label: string
    referenceType: string | null
    referenceId: string | null
    expiresAt: Date | null
    idempotencyKey: string
    now?: Date
  },
): Promise<{ ledgerEntry: LedgerRecord; lotId: string | null; balance: number; replayed: boolean }> {
  const amount = assertPositiveInt(params.amount)
  const now = params.now ?? new Date()
  const startBalance = await lockUserAndBalance(tx, params.userId)

  const existing = await findLedgerByKey(tx, params.idempotencyKey)
  if (existing) {
    const existingLot = await tx.query<{ id: string }>('select id from public.peach_lots where ledger_entry_id = $1 limit 1', [existing.id])
    return {
      ledgerEntry: existing,
      lotId: existingLot.rows[0]?.id ?? null,
      balance: startBalance,
      replayed: true,
    }
  }

  const settled = await expireOverdueLotsInTx(tx, params.userId, now, startBalance)
  const newBalance = assertNoNegativeBalance(settled.balance + amount)
  const expIso = params.expiresAt ? params.expiresAt.toISOString() : null

  const ledRes = await tx.query<RawLedgerRow>(
    `insert into public.peach_ledger
      (user_id, type, amount, balance_after, label, reference_type, reference_id, expires_at, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9)
     returning *`,
    [params.userId, params.type, amount, newBalance, params.label, params.referenceType, params.referenceId, expIso, params.idempotencyKey],
  )
  const ledgerEntry = mapLedgerRow(ledRes.rows[0])

  const lotRes = await tx.query<{ id: string }>(
    `insert into public.peach_lots
      (user_id, ledger_entry_id, source_type, amount_granted, amount_remaining, expires_at)
     values ($1, $2, $3, $4, $4, $5::timestamptz)
     returning id`,
    [params.userId, ledgerEntry.id, params.type, amount, expIso],
  )

  await tx.query('update public.peach_balances set balance = $2 where user_id = $1', [params.userId, newBalance])
  return {
    ledgerEntry,
    lotId: lotRes.rows[0].id,
    balance: newBalance,
    replayed: false,
  }
}

function creditUser(
  executor: SqlExecutor,
  params: Parameters<typeof creditPeachesInTx>[1],
) {
  return executor.transaction(tx => creditPeachesInTx(tx, params))
}

export function grantAllowance(
  executor: SqlExecutor,
  params: { userId: string; amount: number; label: string; referenceId: string; expiresAt: Date; idempotencyKey: string; now?: Date },
) {
  return creditUser(executor, {
    userId: params.userId,
    amount: params.amount,
    type: 'plan_allowance',
    label: params.label,
    referenceType: 'subscription',
    referenceId: params.referenceId,
    expiresAt: params.expiresAt,
    idempotencyKey: params.idempotencyKey,
    now: params.now,
  })
}

export function grantPurchase(
  executor: SqlExecutor,
  params: { userId: string; amount: number; label: string; providerPaymentId: string; referenceId?: string; idempotencyKey?: string; now?: Date },
) {
  return creditUser(executor, {
    userId: params.userId,
    amount: params.amount,
    type: 'pack_purchase',
    label: params.label,
    referenceType: 'order',
    referenceId: params.referenceId ?? params.providerPaymentId,
    expiresAt: null,
    idempotencyKey: params.idempotencyKey ?? `order:${params.providerPaymentId}`,
    now: params.now,
  })
}

export function grantFlash(
  executor: SqlExecutor,
  params: { userId: string; campaignId: string; amount: number; label: string; expiresAt: Date; idempotencyKey?: string; now?: Date },
) {
  return creditUser(executor, {
    userId: params.userId,
    amount: params.amount,
    type: 'flash_bonus',
    label: params.label,
    referenceType: 'flash',
    referenceId: params.campaignId,
    expiresAt: params.expiresAt,
    idempotencyKey: params.idempotencyKey ?? `flash:${params.campaignId}:${params.userId}`,
    now: params.now,
  })
}

export function grantReferral(
  executor: SqlExecutor,
  params: { userId: string; referralId: string; amount: number; label: string; expiresAt?: Date | null; idempotencyKey: string; now?: Date },
) {
  return creditUser(executor, {
    userId: params.userId,
    amount: params.amount,
    type: 'referral_bonus',
    label: params.label,
    referenceType: 'referral',
    referenceId: params.referralId,
    expiresAt: params.expiresAt ?? null,
    idempotencyKey: params.idempotencyKey,
    now: params.now,
  })
}

export function grantAdmin(
  executor: SqlExecutor,
  params: {
    userId: string
    amount: number
    label: string
    referenceId: string
    type?: 'admin_grant' | 'admin_refund'
    expiresAt?: Date | null
    idempotencyKey: string
    now?: Date
  },
) {
  return creditUser(executor, {
    userId: params.userId,
    amount: params.amount,
    type: params.type ?? 'admin_grant',
    label: params.label,
    referenceType: 'admin',
    referenceId: params.referenceId,
    expiresAt: params.expiresAt ?? null,
    idempotencyKey: params.idempotencyKey,
    now: params.now,
  })
}

export async function holdForRenderInTx(
  tx: SqlQueryClient,
  userId: string,
  renderId: string,
  amountInput: number,
  options: { now?: Date; idempotencyKey?: string } = {},
): Promise<{ hold: HoldRecord; balance: number; replayed: boolean }> {
  const amount = assertPositiveInt(amountInput)
  const now = options.now ?? new Date()
  const holdKey = options.idempotencyKey ?? `render:${renderId}:hold`

  const startBalance = await lockUserAndBalance(tx, userId)

  const existing = await tx.query<RawHoldRow>(
    'select * from public.peach_holds where render_id = $1 or hold_idempotency_key = $2 limit 1',
    [renderId, holdKey],
  )
  if (existing.rows[0]) {
    return { hold: mapHoldRow(existing.rows[0]), balance: startBalance, replayed: true }
  }

  const settled = await expireOverdueLotsInTx(tx, userId, now, startBalance)
  const { allocations, newBalance } = await deductFifoLotsInTx(tx, userId, amount, now, settled.balance)

  const inserted = await tx.query<RawHoldRow>(
    `insert into public.peach_holds
      (user_id, render_id, amount, status, lot_allocations, hold_idempotency_key)
     values ($1, $2, $3, 'held', ($4::text)::jsonb, $5)
     returning *`,
    [userId, renderId, amount, JSON.stringify(allocations), holdKey],
  )

  return { hold: mapHoldRow(inserted.rows[0]), balance: newBalance, replayed: false }
}

export function holdForRender(
  executor: SqlExecutor,
  userId: string,
  renderId: string,
  amountInput: number,
  options: { now?: Date; idempotencyKey?: string } = {},
): Promise<{ hold: HoldRecord; balance: number; replayed: boolean }> {
  return executor.transaction(tx => holdForRenderInTx(tx, userId, renderId, amountInput, options))
}

export async function captureHold(
  executor: SqlExecutor,
  renderId: string,
  options: { label?: string; idempotencyKey?: string } = {},
): Promise<{ hold: HoldRecord; ledgerEntry: LedgerRecord; balance: number; replayed: boolean }> {
  return executor.transaction(tx => captureHoldInTx(tx, renderId, options))
}

export async function captureHoldInTx(
  tx: SqlQueryClient,
  renderId: string,
  options: { label?: string; idempotencyKey?: string } = {},
) {
  const ownerRes = await tx.query<{ user_id: string }>('select user_id from public.peach_holds where render_id = $1 limit 1', [renderId])
  const userId = ownerRes.rows[0]?.user_id
  if (!userId) throw new HoldNotFoundError(renderId)

  const captureKey = options.idempotencyKey ?? `render:${renderId}:capture`
  const label = options.label ?? 'Render spend'

  const currentBalance = await lockUserAndBalance(tx, userId)
  const holdRes = await tx.query<RawHoldRow>('select * from public.peach_holds where render_id = $1 for update', [renderId])
  const hold = holdRes.rows[0] ? mapHoldRow(holdRes.rows[0]) : null
  if (!hold) throw new HoldNotFoundError(renderId)

  const existingLedger = await findLedgerByKey(tx, captureKey)
  if (hold.status === 'captured' && existingLedger) {
    return { hold, ledgerEntry: existingLedger, balance: currentBalance, replayed: true }
  }
  if (hold.status !== 'held') {
    throw new InvalidHoldStateError(`Cannot capture hold for render ${renderId} in state ${hold.status}`)
  }

  const insertedLedger = await tx.query<RawLedgerRow>(
    `insert into public.peach_ledger
      (user_id, type, amount, balance_after, label, reference_type, reference_id, idempotency_key)
     values ($1, 'render_spend', $2, $3, $4, 'render', $5, $6)
     returning *`,
    [userId, -hold.amount, currentBalance, label, renderId, captureKey],
  )
  const ledgerEntry = mapLedgerRow(insertedLedger.rows[0])

  const updatedHold = await tx.query<RawHoldRow>(
    `update public.peach_holds
     set status = 'captured', ledger_capture_id = $2, resolved_at = now()
     where id = $1
     returning *`,
    [hold.id, ledgerEntry.id],
  )

  return {
    hold: mapHoldRow(updatedHold.rows[0]),
    ledgerEntry,
    balance: currentBalance,
    replayed: false,
  }
}

export async function releaseHoldInTx(
  tx: SqlQueryClient,
  hold: HoldRecord,
  currentBalance: number,
  options: { reason: string; refundType?: 'render_refund' | 'admin_refund'; now?: Date; idempotencyKey?: string },
): Promise<{ hold: HoldRecord; ledgerEntry: LedgerRecord | null; balance: number; replayed: boolean }> {
  if (hold.status === 'released') {
    let existingEntry: LedgerRecord | null = null
    if (hold.ledgerReleaseId) {
      const r = await tx.query<RawLedgerRow>('select * from public.peach_ledger where id = $1', [hold.ledgerReleaseId])
      existingEntry = r.rows[0] ? mapLedgerRow(r.rows[0]) : null
    }
    return { hold, ledgerEntry: existingEntry, balance: currentBalance, replayed: true }
  }

  if (hold.status === 'held') {
    for (const slice of hold.lotAllocations) {
      await tx.query(
        'update public.peach_lots set amount_remaining = amount_remaining + $2 where id = $1 and user_id = $3',
        [slice.lotId, slice.amount, hold.userId],
      )
    }
    const restoredBalance = assertNoNegativeBalance(currentBalance + hold.amount)
    await tx.query('update public.peach_balances set balance = $2 where user_id = $1', [hold.userId, restoredBalance])
    const updated = await tx.query<RawHoldRow>(
      `update public.peach_holds set status = 'released', resolved_at = now() where id = $1 returning *`,
      [hold.id],
    )
    return {
      hold: mapHoldRow(updated.rows[0]),
      ledgerEntry: null,
      balance: restoredBalance,
      replayed: false,
    }
  }

  // status === 'captured': append a refund ledger entry and create a spendable lot.
  const refundKey = options.idempotencyKey ?? `refund:${hold.renderId}`
  const refundType = options.refundType ?? 'render_refund'
  const existingRefund = await findLedgerByKey(tx, refundKey)
  if (existingRefund) {
    return { hold, ledgerEntry: existingRefund, balance: currentBalance, replayed: true }
  }

  const newBalance = assertNoNegativeBalance(currentBalance + hold.amount)
  const ledRes = await tx.query<RawLedgerRow>(
    `insert into public.peach_ledger
      (user_id, type, amount, balance_after, label, reference_type, reference_id, idempotency_key)
     values ($1, $2, $3, $4, $5, 'render', $6, $7)
     returning *`,
    [hold.userId, refundType, hold.amount, newBalance, options.reason, hold.renderId, refundKey],
  )
  const ledgerEntry = mapLedgerRow(ledRes.rows[0])

  await tx.query(
    `insert into public.peach_lots
      (user_id, ledger_entry_id, source_type, amount_granted, amount_remaining, expires_at)
     values ($1, $2, $3, $4, $4, null)`,
    [hold.userId, ledgerEntry.id, refundType, hold.amount],
  )
  await tx.query('update public.peach_balances set balance = $2 where user_id = $1', [hold.userId, newBalance])

  const updatedHold = await tx.query<RawHoldRow>(
    `update public.peach_holds
     set status = 'released', ledger_release_id = $2, resolved_at = now()
     where id = $1
     returning *`,
    [hold.id, ledgerEntry.id],
  )

  return {
    hold: mapHoldRow(updatedHold.rows[0]),
    ledgerEntry,
    balance: newBalance,
    replayed: false,
  }
}

export async function releaseHold(
  executor: SqlExecutor,
  renderId: string,
  reason: string,
  options: { refundType?: 'render_refund' | 'admin_refund'; now?: Date; idempotencyKey?: string } = {},
): Promise<{ hold: HoldRecord; ledgerEntry: LedgerRecord | null; balance: number; replayed: boolean }> {
  const ownerRes = await executor.query<{ user_id: string }>('select user_id from public.peach_holds where render_id = $1 limit 1', [renderId])
  const userId = ownerRes.rows[0]?.user_id
  if (!userId) throw new HoldNotFoundError(renderId)

  return executor.transaction(async tx => {
    const currentBalance = await lockUserAndBalance(tx, userId)
    const holdRes = await tx.query<RawHoldRow>('select * from public.peach_holds where render_id = $1 for update', [renderId])
    const hold = holdRes.rows[0] ? mapHoldRow(holdRes.rows[0]) : null
    if (!hold) throw new HoldNotFoundError(renderId)
    return releaseHoldInTx(tx, hold, currentBalance, {
      reason,
      refundType: options.refundType,
      now: options.now,
      idempotencyKey: options.idempotencyKey,
    })
  })
}

export function spendInstant(
  executor: SqlExecutor,
  userId: string,
  amountInput: number,
  type: 'render_spend' | 'clean_unlock_spend' | 'adjustment',
  ref: { referenceType: string; referenceId: string; label?: string; idempotencyKey: string; now?: Date },
): Promise<{ ledgerEntry: LedgerRecord; balance: number; replayed: boolean }> {
  const amount = assertPositiveInt(amountInput)
  const now = ref.now ?? new Date()

  return executor.transaction(async tx => {
    const startBalance = await lockUserAndBalance(tx, userId)
    const existing = await findLedgerByKey(tx, ref.idempotencyKey)
    if (existing) {
      return { ledgerEntry: existing, balance: startBalance, replayed: true }
    }

    const settled = await expireOverdueLotsInTx(tx, userId, now, startBalance)
    const { newBalance } = await deductFifoLotsInTx(tx, userId, amount, now, settled.balance)

    const inserted = await tx.query<RawLedgerRow>(
      `insert into public.peach_ledger
        (user_id, type, amount, balance_after, label, reference_type, reference_id, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning *`,
      [userId, type, -amount, newBalance, ref.label ?? type, ref.referenceType, ref.referenceId, ref.idempotencyKey],
    )

    return {
      ledgerEntry: mapLedgerRow(inserted.rows[0]),
      balance: newBalance,
      replayed: false,
    }
  })
}

export async function expireLots(
  executor: SqlExecutor,
  now: Date = new Date(),
): Promise<{ usersAffected: number; lotsExpired: number; totalExpired: number }> {
  const usersRes = await executor.query<{ user_id: string }>(
    `select distinct user_id
     from public.peach_lots
     where amount_remaining > 0
       and expires_at is not null
       and expires_at <= $1::timestamptz`,
    [now.toISOString()],
  )

  let usersAffected = 0
  let lotsExpired = 0
  let totalExpired = 0

  for (const row of usersRes.rows) {
    const res = await executor.transaction(async tx => {
      const balance = await lockUserAndBalance(tx, row.user_id)
      return expireOverdueLotsInTx(tx, row.user_id, now, balance)
    })
    if (res.expiredCount > 0) {
      usersAffected++
      lotsExpired += res.expiredCount
      totalExpired += res.expiredAmount
    }
  }

  return { usersAffected, lotsExpired, totalExpired }
}

export type ReconciliationReport = {
  userId: string
  balance: number
  ledgerSum: number
  lotSum: number
  heldSum: number
  staleHolds: number
  ok: boolean
}

export async function reconcile(executor: SqlExecutor, userId: string): Promise<ReconciliationReport> {
  return executor.transaction(async tx => {
    const balance = await lockUserAndBalance(tx, userId)
    const [ledRes, lotRes, holdRes] = await Promise.all([
      tx.query<{ s: string | number }>('select coalesce(sum(amount), 0)::bigint as s from public.peach_ledger where user_id = $1', [userId]),
      tx.query<{ s: string | number }>('select coalesce(sum(amount_remaining), 0)::bigint as s from public.peach_lots where user_id = $1 and amount_remaining > 0', [userId]),
      tx.query<{ s: string | number; stale: string | number }>(
        `select
           coalesce(sum(amount), 0)::bigint as s,
           count(*) filter (where created_at < now() - interval '24 hours')::int as stale
         from public.peach_holds
         where user_id = $1 and status = 'held'`,
        [userId],
      ),
    ])

    const ledgerSum = Number(ledRes.rows[0]?.s ?? 0)
    const lotSum = Number(lotRes.rows[0]?.s ?? 0)
    const heldSum = Number(holdRes.rows[0]?.s ?? 0)
    const staleHolds = Number(holdRes.rows[0]?.stale ?? 0)

    return {
      userId,
      balance,
      ledgerSum,
      lotSum,
      heldSum,
      staleHolds,
      ok: balance === lotSum && ledgerSum - heldSum === balance,
    }
  })
}
