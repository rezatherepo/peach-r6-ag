import 'server-only'

import { z } from 'zod'
import {
  cleanUnlockCost as calcCleanUnlockCost,
  freeformLockReason,
  freeformPlanLocked,
  freeformQuote,
  quoteFor,
  type FreeformQuality,
  type Quality,
} from '@/lib/pricing'
import { planAllowanceFor } from '@/lib/server/catalog'
import {
  assertNoNegativeBalance,
  creditPeachesInTx,
  grantAdmin,
  mapHoldRow,
  releaseHoldInTx,
  type SqlExecutor,
} from '@/lib/server/ledger'

export const quoteRequestSchema = z.object({
  source: z.enum(['scene', 'freeform', 'photo']),
  sceneId: z.string().trim().min(1).max(120).optional(),
  durationSeconds: z.coerce.number().int().min(5).max(30).optional(),
  quality: z.enum(['480p', '720p', '1080p']).default('720p'),
  kind: z.enum(['video', 'photo']).optional(),
  refVideoSeconds: z.coerce.number().min(0).max(60).optional(),
  hasPhoto: z.boolean().optional(),
})

export const adminUserPeachesSchema = z.object({
  amount: z.number().int().positive().max(1_000_000),
  label: z.string().trim().min(1).max(200),
  type: z.enum(['admin_grant', 'admin_refund']).default('admin_grant'),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
})

export const adminRenderRefundSchema = z
  .object({
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .default({})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function toNullableIso(value: unknown): string | null {
  return value === null || value === undefined ? null : toIso(value)
}

function maskDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'Friend'
  if (parts.length === 1) return parts[0]
  return `${parts[0]} ${parts[1][0]?.toUpperCase() ?? ''}.`
}

export async function computeQuote(params: {
  executor: SqlExecutor
  userId: string
  body: unknown
}): Promise<
  | {
      status: 200
      data: {
        peachesCost: number
        cleanUnlockCost: number
        locked: boolean
        lockReason: string | null
        trialAvailable: boolean
        canAfford: boolean
      }
    }
  | { status: 400 | 404; error: string }
> {
  const parsed = quoteRequestSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message || 'Invalid quote request' }
  }
  const input = parsed.data

  const [profileRes, balRes] = await Promise.all([
    params.executor.query<{ plan: string; free_trial_used: boolean }>(
      'select plan, free_trial_used from public.profiles where id = $1 and deleted_at is null limit 1',
      [params.userId],
    ),
    params.executor.query<{ balance: string | number }>(
      'select balance from public.peach_balances where user_id = $1 limit 1',
      [params.userId],
    ),
  ])

  const plan = profileRes.rows[0]?.plan ?? 'free'
  const freeTrialUsed = Boolean(profileRes.rows[0]?.free_trial_used)
  const balance = Math.max(0, Number(balRes.rows[0]?.balance ?? 0) || 0)
  const isStarterTier = plan === 'free' || plan === 'starter'

  if (input.source === 'scene') {
    if (!input.sceneId) {
      return { status: 400, error: 'sceneId is required for scene quotes' }
    }
    if (input.quality !== '720p' && input.quality !== '1080p') {
      return { status: 400, error: 'Preset scenes support 720p or 1080p quality' }
    }

    const sceneRes = await params.executor.query<{
      id: string
      duration_seconds: number
      required_plan: string
      is_try_free: boolean
      peaches_cost_720p: number | null
      peaches_cost_1080p: number | null
      clean_unlock_cost: number | null
    }>(
      `select s.id, s.duration_seconds, s.required_plan, s.is_try_free,
              sp.peaches_cost_720p, sp.peaches_cost_1080p, sp.clean_unlock_cost
       from public.scenes s
       left join public.scene_prices sp on sp.scene_id = s.id
       where (s.id = $1 or s.slug = $1) and s.status = 'published'
       limit 1`,
      [input.sceneId],
    )
    const scene = sceneRes.rows[0]
    if (!scene) {
      return { status: 404, error: 'Scene not found' }
    }

    const duration = (scene.duration_seconds === 15 ? 15 : 8) as 8 | 15
    const quality: Quality = input.quality
    const peachesCost =
      quality === '1080p'
        ? (scene.peaches_cost_1080p ?? quoteFor({ durationSeconds: duration }, '1080p'))
        : (scene.peaches_cost_720p ?? quoteFor({ durationSeconds: duration }, '720p'))
    const cleanUnlockCost = scene.clean_unlock_cost ?? calcCleanUnlockCost({ durationSeconds: duration })

    const lockedByScene = scene.required_plan === 'studio' && isStarterTier
    const lockedByQuality = quality === '1080p' && isStarterTier
    const locked = lockedByScene || lockedByQuality
    const lockReason = lockedByScene
      ? 'This scene requires the Studio plan.'
      : lockedByQuality
        ? 'Studio plan required for 1080p output.'
        : null

    const trialAvailable = !freeTrialUsed && Boolean(scene.is_try_free) && quality === '720p' && duration === 8
    const canAfford = !locked && (trialAvailable || balance >= peachesCost)

    return {
      status: 200,
      data: { peachesCost, cleanUnlockCost, locked, lockReason, trialAvailable, canAfford },
    }
  }

  const kind: 'video' | 'photo' = input.source === 'photo' ? 'photo' : (input.kind ?? 'video')
  const durationSeconds = input.durationSeconds ?? 8
  const quality: FreeformQuality = input.quality
  const refVideoSeconds = kind === 'video' ? (input.refVideoSeconds ?? 0) : 0
  const hasPhoto = Boolean(input.hasPhoto)

  const peachesCost = freeformQuote({ durationSeconds, quality, refVideoSeconds, kind, hasPhoto })
  const locked = freeformPlanLocked(plan, durationSeconds, quality, kind)
  const lockReason = freeformLockReason(plan, durationSeconds, quality, kind)

  return {
    status: 200,
    data: {
      peachesCost,
      cleanUnlockCost: 0,
      locked,
      lockReason,
      trialAvailable: false,
      canAfford: !locked && balance >= peachesCost,
    },
  }
}

export async function getMePeaches(params: { executor: SqlExecutor; userId: string }) {
  const { executor, userId } = params

  const [profileRes, balRes, subRes, latestAllowRes, lotsRes, ledgerRes] = await Promise.all([
    executor.query<{ plan: string; plan_expires_at: string | Date | null }>(
      'select plan, plan_expires_at from public.profiles where id = $1 and deleted_at is null limit 1',
      [userId],
    ),
    executor.query<{ balance: string | number }>('select balance from public.peach_balances where user_id = $1 limit 1', [userId]),
    executor.query<{ current_period_start: string | Date | null; current_period_end: string | Date | null }>(
      `select current_period_start, current_period_end
       from public.subscriptions
       where user_id = $1 and status in ('active', 'past_due')
       order by created_at desc
       limit 1`,
      [userId],
    ),
    executor.query<{ created_at: string | Date; expires_at: string | Date | null }>(
      `select created_at, expires_at
       from public.peach_ledger
       where user_id = $1 and type = 'plan_allowance'
       order by created_at desc
       limit 1`,
      [userId],
    ),
    executor.query<{
      id: string
      source_type: string
      amount_granted: string | number
      amount_remaining: string | number
      expires_at: string | Date | null
      created_at: string | Date
    }>(
      `select id, source_type, amount_granted, amount_remaining, expires_at, created_at
       from public.peach_lots
       where user_id = $1 and amount_remaining > 0
       order by expires_at asc nulls last, created_at asc`,
      [userId],
    ),
    executor.query<{
      id: string
      type: string
      amount: string | number
      balance_after: string | number
      label: string
      reference_type: string | null
      reference_id: string | null
      expires_at: string | Date | null
      created_at: string | Date
    }>(
      `select id, type, amount, balance_after, label, reference_type, reference_id, expires_at, created_at
       from public.peach_ledger
       where user_id = $1
       order by created_at desc
       limit 50`,
      [userId],
    ),
  ])

  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))

  const sub = subRes.rows[0]
  const latestAllow = latestAllowRes.rows[0]
  const planExpiresAt = profileRes.rows[0]?.plan_expires_at ?? null
  const cycleStart = sub?.current_period_start
    ? toIso(sub.current_period_start)
    : latestAllow?.created_at
      ? toIso(latestAllow.created_at)
      : monthStart.toISOString()
  const cycleEnd = sub?.current_period_end
    ? toIso(sub.current_period_end)
    : latestAllow?.expires_at
      ? toIso(latestAllow.expires_at)
      : planExpiresAt
        ? toIso(planExpiresAt)
        : nextMonthStart.toISOString()

  const spendRes = await executor.query<{ used: string | number }>(
    `select coalesce(sum(abs(amount)), 0)::bigint as used
     from public.peach_ledger
     where user_id = $1
       and type in ('render_spend', 'clean_unlock_spend')
       and created_at >= $2::timestamptz`,
    [userId, cycleStart],
  )

  return {
    balance: Math.max(0, Number(balRes.rows[0]?.balance ?? 0) || 0),
    allowance: planAllowanceFor(profileRes.rows[0]?.plan),
    usedThisCycle: Number(spendRes.rows[0]?.used ?? 0) || 0,
    cycleStart,
    cycleEnd,
    lots: lotsRes.rows.map(r => ({
      id: r.id,
      sourceType: r.source_type,
      amountGranted: Number(r.amount_granted),
      amountRemaining: Number(r.amount_remaining),
      expiresAt: toNullableIso(r.expires_at),
      createdAt: toIso(r.created_at),
    })),
    ledger: ledgerRes.rows.map(r => ({
      id: r.id,
      type: r.type,
      amount: Number(r.amount),
      balanceAfter: Number(r.balance_after),
      label: r.label,
      referenceType: r.reference_type,
      referenceId: r.reference_id,
      expiresAt: toNullableIso(r.expires_at),
      createdAt: toIso(r.created_at),
    })),
  }
}

export async function getFlashStatus(params: { executor: SqlExecutor; userId: string; now?: Date }) {
  const nowIso = (params.now ?? new Date()).toISOString()
  const campaignRes = await params.executor.query<{
    id: string
    name: string
    amount: number
    ends_at: string | Date
  }>(
    `select id, name, amount, ends_at
     from public.flash_campaigns
     where active = true and starts_at <= $1::timestamptz and ends_at > $1::timestamptz
     order by created_at desc
     limit 1`,
    [nowIso],
  )

  const campaign = campaignRes.rows[0]
  if (!campaign) {
    return { active: false, claimed: false, endsAt: null, amount: 0 }
  }

  const claimRes = await params.executor.query<{ id: string }>(
    'select id from public.flash_claims where campaign_id = $1 and user_id = $2 limit 1',
    [campaign.id, params.userId],
  )

  return {
    active: true,
    claimed: Boolean(claimRes.rows[0]),
    endsAt: toIso(campaign.ends_at),
    amount: Number(campaign.amount),
  }
}

export async function claimFlashBonus(params: {
  executor: SqlExecutor
  userId: string
  now?: Date
}): Promise<
  | { status: 200; data: { ok: true; claimed: true; alreadyClaimed: boolean; amount: number; balance: number; expiresAt: string } }
  | { status: 404; error: string }
> {
  const now = params.now ?? new Date()
  const nowIso = now.toISOString()

  return params.executor.transaction(async tx => {
    const campaignRes = await tx.query<{
      id: string
      name: string
      amount: number
      expires_in_days: number
    }>(
      `select id, name, amount, expires_in_days
       from public.flash_campaigns
       where active = true and starts_at <= $1::timestamptz and ends_at > $1::timestamptz
       order by created_at desc
       limit 1`,
      [nowIso],
    )
    const campaign = campaignRes.rows[0]
    if (!campaign) {
      return { status: 404 as const, error: 'No active flash bonus campaign' }
    }

    const existingClaim = await tx.query<{ ledger_entry_id: string | null }>(
      'select ledger_entry_id from public.flash_claims where campaign_id = $1 and user_id = $2 limit 1',
      [campaign.id, params.userId],
    )

    const expiresAt = new Date(now.getTime() + Number(campaign.expires_in_days) * 86_400_000)

    const credited = await creditPeachesInTx(tx, {
      userId: params.userId,
      amount: Number(campaign.amount),
      type: 'flash_bonus',
      label: campaign.name || 'Flash bonus claimed',
      referenceType: 'flash',
      referenceId: campaign.id,
      expiresAt,
      idempotencyKey: `flash:${campaign.id}:${params.userId}`,
      now,
    })

    if (!existingClaim.rows[0]) {
      await tx.query(
        `insert into public.flash_claims (campaign_id, user_id, ledger_entry_id)
         values ($1, $2, $3)
         on conflict (campaign_id, user_id) do nothing`,
        [campaign.id, params.userId, credited.ledgerEntry.id],
      )
    }

    return {
      status: 200 as const,
      data: {
        ok: true,
        claimed: true,
        alreadyClaimed: Boolean(existingClaim.rows[0]) || credited.replayed,
        amount: Number(campaign.amount),
        balance: credited.balance,
        expiresAt: credited.ledgerEntry.expiresAt ?? expiresAt.toISOString(),
      },
    }
  })
}

export async function getUserReferrals(params: { executor: SqlExecutor; userId: string; appUrl?: string }) {
  const [profileRes, invitesRes] = await Promise.all([
    params.executor.query<{ referral_code: string | null }>('select referral_code from public.profiles where id = $1 limit 1', [params.userId]),
    params.executor.query<{
      id: string
      status: string
      display_name: string | null
      created_at: string | Date
      rewarded_at: string | Date | null
    }>(
      `select r.id, r.status, p.display_name, r.created_at, r.rewarded_at
       from public.referrals r
       left join public.profiles p on p.id = r.invitee_id
       where r.inviter_id = $1
       order by r.created_at desc`,
      [params.userId],
    ),
  ])

  const code =
    profileRes.rows[0]?.referral_code ||
    `PS${params.userId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
  const baseUrl = (params.appUrl || 'https://peach.studio').replace(/\/$/, '')

  const invites = invitesRes.rows.map(row => ({
    id: row.id,
    name: maskDisplayName(row.display_name ?? ''),
    status: row.status,
    earned: row.status === 'rewarded',
    createdAt: toIso(row.created_at),
    rewardedAt: toNullableIso(row.rewarded_at),
  }))

  const counts = {
    invited: invites.length,
    joined: invites.filter(i => i.status === 'joined' || i.status === 'first_render_done' || i.status === 'rewarded').length,
    firstRenderDone: invites.filter(i => i.status === 'first_render_done' || i.status === 'rewarded').length,
    rewarded: invites.filter(i => i.status === 'rewarded').length,
    earnedPeaches: invites.filter(i => i.status === 'rewarded').length * 100,
  }

  return {
    code,
    url: `${baseUrl}/invite/${code}`,
    invites,
    counts,
  }
}

export async function adminGrantUserPeaches(params: {
  executor: SqlExecutor
  actorUserId: string
  targetUserId: string
  body: unknown
}): Promise<{ status: 200; data: { ok: true; balance: number; ledgerEntryId: string } } | { status: 400 | 404; error: string }> {
  if (!UUID_RE.test(params.targetUserId)) {
    return { status: 400, error: 'Invalid user id' }
  }
  const parsed = adminUserPeachesSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message || 'Invalid grant payload' }
  }

  const userCheck = await params.executor.query<{ id: string }>(
    'select id from public.profiles where id = $1 and deleted_at is null limit 1',
    [params.targetUserId],
  )
  if (!userCheck.rows[0]) {
    return { status: 404, error: 'Target user not found' }
  }

  const idemKey =
    parsed.data.idempotencyKey ?? `admin:${parsed.data.type}:${params.targetUserId}:${crypto.randomUUID()}`

  const granted = await grantAdmin(params.executor, {
    userId: params.targetUserId,
    amount: parsed.data.amount,
    label: parsed.data.label,
    referenceId: params.actorUserId,
    type: parsed.data.type,
    idempotencyKey: idemKey,
  })

  await params.executor.query(
    `insert into public.admin_audit_log (actor_id, action, target_type, target_id, meta)
     values ($1, $2, 'user', $3, ($4::text)::jsonb)`,
    [
      params.actorUserId,
      parsed.data.type,
      params.targetUserId,
      JSON.stringify({ amount: parsed.data.amount, label: parsed.data.label, ledgerEntryId: granted.ledgerEntry.id }),
    ],
  )

  return {
    status: 200,
    data: { ok: true, balance: granted.balance, ledgerEntryId: granted.ledgerEntry.id },
  }
}

export async function adminRefundRender(params: {
  executor: SqlExecutor
  actorUserId: string
  renderIdOrShortId: string
  body: unknown
}): Promise<
  | { status: 200; data: { ok: true; renderId: string; refundedAmount: number; balance: number; ledgerEntryId: string | null } }
  | { status: 400 | 404 | 409; error: string }
> {
  const parsed = adminRenderRefundSchema.safeParse(params.body ?? {})
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message || 'Invalid refund payload' }
  }

  const lookupQuery = UUID_RE.test(params.renderIdOrShortId)
    ? 'select id from public.renders where id = $1 limit 1'
    : 'select id from public.renders where short_id = $1 limit 1'
  const lookup = await params.executor.query<{ id: string }>(lookupQuery, [params.renderIdOrShortId])
  const renderUuid = lookup.rows[0]?.id
  if (!renderUuid) {
    return { status: 404, error: 'Render not found' }
  }

  return params.executor.transaction(async tx => {
    const renderRes = await tx.query<{
      id: string
      short_id: string
      user_id: string
      status: string
      peaches_cost: number
      peaches_refunded: boolean
    }>('select id, short_id, user_id, status, peaches_cost, peaches_refunded from public.renders where id = $1 for update', [renderUuid])
    const render = renderRes.rows[0]
    if (!render) return { status: 404 as const, error: 'Render not found' }
    if (render.status !== 'failed') {
      return { status: 409 as const, error: 'Only failed renders can be refunded' }
    }
    if (render.peaches_refunded) {
      return { status: 409 as const, error: 'Render has already been refunded' }
    }

    await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [render.user_id])
    await tx.query('insert into public.peach_balances (user_id, balance) values ($1, 0) on conflict (user_id) do nothing', [render.user_id])
    const balRes = await tx.query<{ balance: string | number }>('select balance from public.peach_balances where user_id = $1 for update', [render.user_id])
    const currentBalance = assertNoNegativeBalance(Number(balRes.rows[0]?.balance ?? 0))

    const reason = parsed.data.reason ?? `Admin refund for ${render.short_id}`
    const holdRes = await tx.query<Parameters<typeof mapHoldRow>[0]>('select * from public.peach_holds where render_id = $1 for update', [render.id])

    let balance = currentBalance
    let ledgerEntryId: string | null = null
    let refundedAmount = 0

    const rawHold = holdRes.rows[0]
    if (rawHold && rawHold.status !== 'released') {
      const hold = mapHoldRow(rawHold)
      const released = await releaseHoldInTx(tx, hold, currentBalance, {
        reason,
        refundType: 'admin_refund',
        idempotencyKey: `refund:${render.id}`,
      })
      balance = released.balance
      ledgerEntryId = released.ledgerEntry?.id ?? null
      refundedAmount = hold.amount
    } else if (Number(render.peaches_cost) > 0) {
      const credited = await creditPeachesInTx(tx, {
        userId: render.user_id,
        amount: Number(render.peaches_cost),
        type: 'admin_refund',
        label: reason,
        referenceType: 'render',
        referenceId: render.id,
        expiresAt: null,
        idempotencyKey: `refund:${render.id}`,
      })
      balance = credited.balance
      ledgerEntryId = credited.ledgerEntry.id
      refundedAmount = Number(render.peaches_cost)
    }

    await tx.query(
      'update public.renders set peaches_refunded = true, refund_ledger_id = $2 where id = $1',
      [render.id, ledgerEntryId],
    )

    if (refundedAmount > 0) {
      await tx.query(
        `insert into public.notifications (user_id, type, title, body, href)
         values ($1, 'refund', $2, $3, $4)`,
        [
          render.user_id,
          `${refundedAmount.toLocaleString()} Peaches refunded`,
          reason,
          `/jobs/${render.short_id}`,
        ],
      )
    }

    await tx.query(
      `insert into public.admin_audit_log (actor_id, action, target_type, target_id, meta)
       values ($1, 'render_refund', 'render', $2, ($3::text)::jsonb)`,
      [
        params.actorUserId,
        render.id,
        JSON.stringify({ refundedAmount, ledgerEntryId, reason }),
      ],
    )

    return {
      status: 200 as const,
      data: { ok: true, renderId: render.id, refundedAmount, balance, ledgerEntryId },
    }
  })
}
