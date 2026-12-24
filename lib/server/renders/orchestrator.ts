import { selectGenerationStrategy } from '@/lib/providers/mode-b'
import { sampleBenchmark } from './benchmark'
import { executeLiveFreeformSpicy, type FreeformRunner } from './freeform'
import {
  assembleSwappedShots,
  startHostedSession,
  type HostedGeneration,
  type SwappedShotArtifact,
} from './hosted'
import { requireFaces } from './consent'
import { rejectReason, type Review } from './quality'
import { reserveCall, settleCall } from './calls'
import crypto from 'node:crypto'
import type { PgBoss } from 'pg-boss'
import {
  captureHoldInTx,
  grantReferral,
  releaseHold,
  type SqlExecutor,
} from '@/lib/server/ledger'
import {
  createDefaultSwapProvider,
  getPollBudget,
  lockedSwapDefaultsForActors,
  PRESIGN_WORKER_TTL_SECONDS,
  renderClean1080Key,
  renderPosterKey,
  renderPreview720Key,
  type SwapDuration,
  type SwapProvider,
} from '@/lib/server/providers/swap'
import {
  insertNotification,
  recordAnalyticsEvent,
  restoreFreeTrialInTx,
  transitionRenderInTx,
  type RenderStatus,
} from '@/lib/server/renders/state-machine'
import { resolveTemplateForScene } from '@/lib/server/templates'
import { getR2Storage, isR2Configured, type R2Storage } from '@/lib/storage/r2'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export interface ClaimedOutboxRow {
  id: string
  queue: string
  render_id: string | null
  payload: Record<string, unknown>
  priority: number
  attempts: number
  lease_owner: string
  lease_until: string
}

export interface ClaimOutboxOptions {
  now?: Date
  leaseSeconds?: number
  owner?: string
  limit?: number
}

/**
 * Claim up to `limit` due rows from `public.render_outbox` under a timed lease.
 * Rows with `dispatched_at is null` and expired/null `lease_until` are claimed
 * atomically via `FOR UPDATE SKIP LOCKED` and have `attempts` incremented.
 */
export async function claimRenderOutbox(
  executor: SqlExecutor,
  opts?: ClaimOutboxOptions,
): Promise<ClaimedOutboxRow[]> {
  const now = opts?.now ?? new Date()
  const envLease = Number(process.env.OUTBOX_LEASE_SECONDS ?? 30)
  const defaultLease = Number.isFinite(envLease) && envLease > 0 ? envLease : 30
  const leaseSeconds = Math.max(1, Math.round(opts?.leaseSeconds ?? defaultLease))
  const nowIso = now.toISOString()
  const leaseUntilIso = new Date(now.getTime() + leaseSeconds * 1000).toISOString()
  const owner = opts?.owner ?? `worker:${process.pid}:${crypto.randomUUID().slice(0, 8)}`
  const limit = Math.max(1, Math.min(200, Math.round(opts?.limit ?? 50)))

  return executor.transaction(async tx => {
    const due = await tx.query<{
      id: string
      queue: string
      render_id: string | null
      payload: Record<string, unknown>
      priority: number
      attempts: number
    }>(
      `select id, queue, render_id, payload, priority, attempts
       from public.render_outbox
       where dispatched_at is null
         and (lease_until is null or lease_until <= $1::timestamptz)
       order by priority desc, created_at asc
       limit $2
       for update skip locked`,
      [nowIso, limit],
    )
    if (due.rows.length === 0) return []
    const ids = due.rows.map(r => r.id)
    const placeholders = ids.map((_, i) => `$${i + 3}`).join(', ')
    await tx.query(
      `update public.render_outbox
       set lease_owner = $1,
           lease_until = $2::timestamptz,
           attempts = attempts + 1
       where id in (${placeholders})`,
      [owner, leaseUntilIso, ...ids],
    )
    return due.rows.map(r => ({
      ...r,
      attempts: Number(r.attempts ?? 0) + 1,
      lease_owner: owner,
      lease_until: leaseUntilIso,
    }))
  })
}

/**
 * Drain unpublished rows from `public.render_outbox` into pg-boss using timed leases.
 * Sends each claimed row with deterministic `id: row.id`, stamps `dispatched_at` per
 * row ONLY after `boss.send` succeeds, and releases failed rows individually without
 * stranding the rest of the batch.
 */
export async function drainRenderOutbox(
  executor: SqlExecutor,
  boss: Pick<PgBoss, 'send'>,
  opts?: ClaimOutboxOptions,
): Promise<number> {
  const claimed = await claimRenderOutbox(executor, opts)

  let dispatched = 0
  const errors: Error[] = []
  for (const row of claimed) {
    try {
      await boss.send(row.queue, row.payload, {
        id: row.id,
        priority: Number(row.priority ?? 0),
        singletonKey: row.render_id ? `${row.queue}:${row.render_id}` : undefined,
      })
      await executor.query(
        `update public.render_outbox
         set dispatched_at = now(),
             lease_owner = null,
             lease_until = null,
             last_error = null
         where id = $1`,
        [row.id],
      )
      dispatched++
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      await executor
        .query(
          `update public.render_outbox
           set lease_until = null,
               lease_owner = null,
               last_error = $2
           where id = $1`,
          [row.id, message],
        )
        .catch(() => undefined)
      errors.push(err instanceof Error ? err : new Error(message))
    }
  }
  if (errors.length > 0) {
    throw errors[0]
  }
  return dispatched
}

/**
 * Idempotent referral first-render reward:
 * When the invitee completes their FIRST render, grant 100 Peaches to inviter
 * and 100 Peaches to invitee as `referral_bonus` lots, and mark `rewarded`.
 */
export async function applyReferralFirstRenderReward(
  executor: SqlExecutor,
  inviteeUserId: string,
  renderId: string,
): Promise<{ rewarded: boolean; referralId?: string }> {
  const refRes = await executor.query<{
    id: string
    inviter_id: string
    invitee_id: string
    status: string
  }>(
    `select id, inviter_id, invitee_id, status
     from public.referrals
     where invitee_id = $1 and status in ('joined', 'first_render_done')
     limit 1`,
    [inviteeUserId],
  )
  const ref = refRes.rows[0]
  if (!ref) return { rewarded: false }

  const inviterCredit = await grantReferral(executor, {
    userId: ref.inviter_id,
    referralId: ref.id,
    amount: 100,
    label: 'Referral bonus (friend first render)',
    idempotencyKey: `referral:${ref.id}:inviter`,
  })
  const inviteeCredit = await grantReferral(executor, {
    userId: ref.invitee_id,
    referralId: ref.id,
    amount: 100,
    label: 'Referral bonus (first render)',
    idempotencyKey: `referral:${ref.id}:invitee`,
  })

  await executor.transaction(async tx => {
    await tx.query(
      `update public.referrals
       set status = 'rewarded',
           inviter_ledger_id = $2,
           invitee_ledger_id = $3,
           rewarded_at = coalesce(rewarded_at, now())
       where id = $1`,
      [ref.id, inviterCredit.ledgerEntry.id, inviteeCredit.ledgerEntry.id],
    )
    if (!inviterCredit.replayed) {
      await insertNotification(tx, {
        userId: ref.inviter_id,
        type: 'referral',
        title: '100 Peaches added',
        body: 'Your friend finished their first render — you both earned 100 Peaches.',
        href: '/invite',
      })
    }
    if (!inviteeCredit.replayed) {
      await insertNotification(tx, {
        userId: ref.invitee_id,
        type: 'referral',
        title: '100 Peaches added',
        body: 'Thanks for completing your first render — enjoy your 100 Peach bonus.',
        href: '/peaches',
      })
    }
    await recordAnalyticsEvent(tx, {
      userId: inviteeUserId,
      event: 'referral_rewarded',
      props: { referralId: ref.id, renderId },
    })
  })

  return { rewarded: true, referralId: ref.id }
}

function completeOutputs(outputs: { preview720Key: string; clean1080Key: string; posterKey?: string }) {
  return [outputs.preview720Key, outputs.clean1080Key, outputs.posterKey]
    .every(key => typeof key === 'string' && key.trim())
}

async function finalizeRenderSuccess(params: {
  executor: SqlExecutor
  renderId: string
  checkConsent: boolean
  references: string[]
  provider: string
  callKey: string
  shotCallKeys?: string[]
  benchmark: boolean
  outputs: {
    preview720Key: string
    clean1080Key: string
    posterKey?: string
    audioKey?: string | null
    bytes?: { preview720?: number; clean1080?: number; poster?: number }
  }
  costUsd?: number
}): Promise<{ finalStatus: 'ready' }> {
  const { executor, renderId, outputs } = params
  const rRes = await executor.query<{
    id: string
    user_id: string
    kind: 'video' | 'photo'
    peaches_cost: number
    duration_seconds: number | null
    status: RenderStatus
    scene_title: string | null
  }>(
    `select r.id, r.user_id, r.kind, r.peaches_cost, r.duration_seconds, r.status, s.title as scene_title
     from public.renders r
     left join public.scenes s on s.id = r.scene_id
     where r.id = $1
     limit 1`,
    [renderId],
  )
  const render = rRes.rows[0]
  if (!render) throw new Error(`Render not found: ${renderId}`)
  if (render.status === 'ready') return { finalStatus: 'ready' }

  if (!completeOutputs(outputs)) throw new Error('Missing render outputs')
  const isStill = render.kind === 'photo'
  const durMs = isStill ? null : render.duration_seconds ? Number(render.duration_seconds) * 1000 : null

  const delivered = await executor.transaction(async tx => {
    const locked = await tx.query<{ status: RenderStatus }>(
      'select status from public.renders where id = $1 for update', [renderId],
    )
    if (locked.rows[0]?.status === 'ready') return false
    if (params.checkConsent) await requireFaces(tx, renderId, params.references)
    if (Number(render.peaches_cost) > 0) {
      await captureHoldInTx(tx, renderId, {
        label: render.scene_title ? `Render: ${render.scene_title}` : 'Render spend',
      })
    }
    const outRows: Array<{
      kind: 'preview_480' | 'preview_720' | 'clean_1080' | 'poster'
      key: string
      width: number
      height: number
      bytes: number | null
      watermarked: boolean
      codec: string
    }> = params.benchmark ? [{
      kind: 'preview_480', key: outputs.preview720Key, width: 480, height: 854,
      bytes: outputs.bytes?.preview720 ?? null, watermarked: true, codec: 'h264',
    }] : [
      {
        kind: 'preview_720',
        key: outputs.preview720Key,
        width: 720,
        height: 1280,
        bytes: outputs.bytes?.preview720 ?? null,
        watermarked: !isStill,
        codec: isStill ? 'jpeg' : 'h264',
      },
      {
        kind: 'clean_1080',
        key: outputs.clean1080Key,
        width: 1080,
        height: 1920,
        bytes: outputs.bytes?.clean1080 ?? null,
        watermarked: false,
        codec: isStill ? 'jpeg' : 'h264',
      },
    ]
    if (outputs.posterKey) {
      outRows.push({
        kind: 'poster',
        key: outputs.posterKey,
        width: params.benchmark ? 480 : 720,
        height: params.benchmark ? 854 : 1280,
        bytes: outputs.bytes?.poster ?? null,
        watermarked: false,
        codec: 'jpeg',
      })
    }

    for (const o of outRows) {
      await tx.query(
        `insert into public.render_outputs (render_id, kind, r2_key, width, height, bytes, duration_ms, watermarked, codec, provenance)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, ($10::text)::jsonb)
         on conflict (render_id, kind) do update set
           provenance = excluded.provenance,
           r2_key = excluded.r2_key,
           bytes = excluded.bytes,
           duration_ms = excluded.duration_ms`,
        [renderId, o.kind, o.key, o.width, o.height, o.bytes, o.kind === 'poster' ? null : durMs, o.watermarked, o.codec,
          JSON.stringify({
            disclosure: 'AI-generated',
            provider: params.provider,
            callKey: params.callKey,
            ...(params.shotCallKeys ? { shotCallKeys: params.shotCallKeys } : {}),
          })],
      )
    }

    await transitionRenderInTx(tx, {
      renderId,
      to: 'ready',
      stage: 'ready',
      progress: 100,
      message: 'Render complete',
      outputKeyPreview: outputs.preview720Key,
      outputKeyClean: params.benchmark ? null : outputs.clean1080Key,
      posterKey: outputs.posterKey ?? null,
      providerCostUsd: params.costUsd ?? null,
      data: outputs.audioKey ? { audio_key: outputs.audioKey } : null,
    })

    if (params.benchmark) return true
    await insertNotification(tx, {
      userId: render.user_id,
      type: 'render_ready',
      title: render.scene_title ? `“${render.scene_title}” is ready` : 'Your render is ready',
      body: 'Your private render is ready to preview in your Library.',
      href: `/jobs/${renderId}`,
    })

    await recordAnalyticsEvent(tx, {
      userId: render.user_id,
      event: 'render_completed',
      props: { renderId, peachesCost: Number(render.peaches_cost) },
    })
    return true
  })

  if (delivered && !params.benchmark) await applyReferralFirstRenderReward(executor, render.user_id, renderId)
  return { finalStatus: 'ready' }
}

export async function finalizeRenderFailure(params: {
  executor: SqlExecutor
  renderId: string
  errorCode: string
  errorMessage: string
}): Promise<{ finalStatus: 'failed'; refunded: boolean; freeTrialRestored: boolean }> {
  const { executor, renderId, errorCode, errorMessage } = params
  const rRes = await executor.query<{
    id: string
    user_id: string
    peaches_cost: number
    status: RenderStatus
  }>('select id, user_id, peaches_cost, status from public.renders where id = $1 limit 1', [renderId])
  const render = rRes.rows[0]
  if (!render) throw new Error(`Render not found: ${renderId}`)
  if (render.status === 'failed' || render.status === 'canceled' || render.status === 'ready') {
    return { finalStatus: 'failed', refunded: false, freeTrialRestored: false }
  }

  let refundLedgerId: string | null = null
  let refunded = false
  if (Number(render.peaches_cost) > 0) {
    try {
      const rel = await releaseHold(executor, renderId, `Refund: ${errorCode}`)
      refundLedgerId = rel.ledgerEntry?.id ?? null
      refunded = true
    } catch {
      refunded = false
    }
  }

  const outcome = await executor.transaction(async tx => {
    const lockedRes = await tx.query<{
      id: string
      user_id: string
      peaches_cost: number
      status: RenderStatus
      peaches_refunded: boolean
    }>(
      'select id, user_id, peaches_cost, status, peaches_refunded from public.renders where id = $1 for update',
      [renderId],
    )
    const locked = lockedRes.rows[0]
    if (!locked || locked.status === 'failed' || locked.status === 'canceled' || locked.status === 'ready') {
      return { refunded: false, freeTrialRestored: false }
    }

    let freeTrialRestored = false
    if (!refunded && Number(locked.peaches_cost) === 0 && !locked.peaches_refunded) {
      freeTrialRestored = await restoreFreeTrialInTx(tx, {
        userId: locked.user_id,
        renderId,
      })
    }

    await transitionRenderInTx(tx, {
      renderId,
      to: 'failed',
      stage: 'failed',
      message: errorMessage,
      errorCode,
      errorMessage,
      peachesRefunded: refunded || freeTrialRestored,
      refundLedgerId,
      data: freeTrialRestored ? { freeTrialRestored: true } : undefined,
    })

    await insertNotification(tx, {
      userId: locked.user_id,
      type: 'refund',
      title: refunded
        ? 'Render failed · Peaches returned'
        : freeTrialRestored
          ? 'Render failed · Free trial restored'
          : 'Render failed',
      body: refunded
        ? `${locked.peaches_cost} Peaches were returned to your balance.`
        : freeTrialRestored
          ? 'Your free trial render was restored so you can try again.'
          : errorMessage,
      href: `/jobs/${renderId}`,
    })

    await recordAnalyticsEvent(tx, {
      userId: locked.user_id,
      event: 'render_failed',
      props: { renderId, errorCode, ...(freeTrialRestored ? { freeTrialRestored: true } : {}) },
    })

    return { refunded, freeTrialRestored }
  })

  return { finalStatus: 'failed', refunded: outcome.refunded, freeTrialRestored: outcome.freeTrialRestored }
}

/**
 * Main orchestrator for `render.orchestrate` queue jobs.
 * Drives preprocessing -> rendering -> postprocessing -> moderating -> ready
 * using a SwapProvider (MockSwapProvider in Phase 7, RealSwapProvider in Gate 5).
 */
export async function orchestrateRender(params: {
  executor: SqlExecutor
  renderId: string
  hosted?: HostedGeneration
  freeform?: FreeformRunner
  review?: Review
  provider?: SwapProvider
  r2?: Pick<R2Storage, 'createPresignedGetUrl' | 'createPresignedPutUrl' | 'getBuffer' | 'head'> &
    Partial<Pick<R2Storage, 'putBuffer' | 'copy'>>
  pollIntervalMs?: number
  maxPolls?: number
  repoRoot?: string
}): Promise<{ status: 'ready' | 'failed' | 'skipped' }> {
  const { executor, renderId } = params
  const provider = params.provider ?? createDefaultSwapProvider()
  const budget = getPollBudget(provider.name)
  const pollIntervalMs = params.pollIntervalMs ?? budget.pollIntervalMs
  const maxPolls = params.maxPolls ?? budget.maxPolls

  const rRes = await executor.query<{
    id: string
    user_id: string
    kind: 'video' | 'photo'
    source: string
    quality: '480p' | '720p' | '1080p'
    status: RenderStatus
    prompt: string | null
    reference_video_key: string | null
    duration_seconds: number | null
    idempotency_key: string | null
    attempt_count: number
    scene_slug: string | null
  }>(
    `select r.id, r.user_id, r.kind, r.idempotency_key, r.attempt_count, r.source, r.quality, r.status,
            r.prompt, r.reference_video_key, r.duration_seconds, s.slug as scene_slug
     from public.renders r
     left join public.scenes s on s.id = r.scene_id
     where r.id = $1
     limit 1`,
    [renderId],
  )
  const render = rRes.rows[0]
  if (!render || render.status === 'ready' || render.status === 'failed' || render.status === 'canceled') {
    return { status: 'skipped' }
  }

  try {
    // Stage 1: preprocessing (0 -> 15)
    if (render.status === 'queued') {
      await executor.transaction(tx =>
        transitionRenderInTx(tx, {
          renderId,
          to: 'preprocessing',
          stage: 'preprocessing',
          progress: 5,
          message: 'Preparing template and photos',
          provider: provider.name,
        }),
      )
    }

    // Resolve template contract (fallback to beta-explicit-solo/5s for freeform mock)
    const benchmark = params.hosted?.benchmark
    if (Boolean(benchmark) !== (render.idempotency_key === 'benchmark:' + renderId)) throw Error('Benchmark configuration mismatch')
    if (benchmark && (benchmark.renderId !== renderId || render.duration_seconds !== 8 || render.quality !== '480p' ||
      render.source !== 'scene' || provider.name !== 'runpod')) throw Error('Invalid staged benchmark')
    const base = benchmark ? {
      metadata: { actor_count: 1 }, templateSlug: 'benchmark-solo', duration: '8s' as const,
      videoKey: 'benchmark-portrait-v1', metadataKey: '', maskKeys: [] as string[], audioKey: null,
    } :
      render.source === 'scene' && render.scene_slug
        ? params.hosted && render.duration_seconds === 8
          ? {
              ...(await resolveTemplateForScene({
                sceneSlug: render.scene_slug,
                durationSeconds: 5,
                r2: params.r2,
                repoRoot: params.repoRoot,
              })),
              duration: '8s' as const,
            }
          : await resolveTemplateForScene({
              sceneSlug: render.scene_slug,
              durationSeconds: render.duration_seconds,
              r2: params.r2,
              repoRoot: params.repoRoot,
            })
        : {
            metadata: { actor_count: 1 },
            templateSlug: 'beta-explicit-solo',
            duration: (render.duration_seconds === 8 ? '8s' : '5s') as '5s' | '8s',
            videoKey: 'templates/beta-explicit-solo/5s/video.mp4',
            metadataKey: 'templates/beta-explicit-solo/5s/metadata.json',
            maskKeys: ['templates/beta-explicit-solo/5s/masks/actor_1.mp4'],
            audioKey: null as string | null,
          }

    // Load photo input keys
    const inRes = await executor.query<{ photo_id: string; role: string; processed_key: string | null; original_key: string | null }>(
      `select ri.photo_id, ri.role, p.processed_key, p.original_key
       from public.render_inputs ri
       left join public.photos p on p.id = ri.photo_id
       where ri.render_id = $1
       order by ri.role asc`,
      [renderId],
    )
    const actorCount = base.metadata.actor_count
    if (render.source === 'scene' && inRes.rows.length !== actorCount) {
      throw new Error('Missing or extra photo slots')
    }
    const photoKeys = inRes.rows.map((row, index) => {
      const key = row.processed_key?.trim() || row.original_key?.trim()
      if (row.role !== `reference_${index + 1}` || !key) throw new Error('Invalid ordered photo slot')
      return key
    })
    if ((params.hosted || provider.name !== 'mock') && render.source === 'scene' && !params.review) {
      throw Error('Calibrated QA unavailable')
    }
    const references = inRes.rows.map(row => row.photo_id)
    if (provider.name !== 'mock' && (render.source === 'scene' || references.length > 0)) {
      await requireFaces(executor, renderId, references)
    }
    if (!params.hosted && render.source === 'scene' && provider.name !== 'mock' && (!('shot_rules' in base.metadata) || !base.metadata.shot_rules)) {
      throw Error('Template shot review required')
    }
    const canSign = Boolean(params.r2 || isR2Configured())
    const storage = canSign ? (params.r2 ?? getR2Storage()) : null

    if (provider.name !== 'mock' && render.source !== 'scene') {
      if (!params.freeform && process.env.PEACH_ENABLE_FREEFORM_LIVE !== 'true') {
        throw Error('Freeform live generation is disabled')
      }
      await executor.transaction(tx =>
        transitionRenderInTx(tx, {
          renderId,
          to: 'rendering',
          stage: 'rendering',
          progress: 25,
          message: render.kind === 'photo' ? 'Generating custom portrait still' : 'Generating custom video scene',
          provider: 'spicyapi',
        }),
      )
      const runner = params.freeform ?? executeLiveFreeformSpicy
      const freeformStorage = storage && typeof storage.putBuffer === 'function'
        ? (storage as Pick<R2Storage, 'createPresignedGetUrl' | 'getBuffer' | 'putBuffer'>)
        : null
      const out = await runner({
        executor,
        storage: freeformStorage,
        attemptCount: render.attempt_count,
        input: {
          renderId,
          source: render.source === 'photo' ? 'photo' : 'freeform',
          kind: render.kind === 'photo' ? 'photo' : 'video',
          quality: render.quality,
          durationSeconds: render.duration_seconds ?? 8,
          prompt: render.prompt ?? '',
          assetKey: photoKeys[0] ?? null,
          referenceVideoKey: render.reference_video_key ?? null,
        },
      })
      await executor.transaction(tx =>
        transitionRenderInTx(tx, {
          renderId,
          to: 'postprocessing',
          stage: 'postprocessing',
          progress: 86,
          message: 'Finalizing custom output masters',
        }),
      )
      await executor.transaction(tx =>
        transitionRenderInTx(tx, {
          renderId,
          to: 'moderating',
          stage: 'moderating',
          progress: 95,
          message: 'Running safety checks',
        }),
      )
      await finalizeRenderSuccess({
        executor,
        renderId,
        benchmark: false,
        checkConsent: references.length > 0,
        references,
        provider: out.provider,
        callKey: out.callKey,
        outputs: out,
        costUsd: out.costUsd,
      })
      return { status: 'ready' }
    }
    const secondaryEventRes = await executor.query<{ data: { secondaryPhotoIds?: string[][] } | null }>(
      `select data from public.render_events
       where render_id = $1 and status = 'queued'
       order by id asc limit 1`,
      [renderId],
    )
    const secondaryPhotoIds = Array.isArray(secondaryEventRes.rows[0]?.data?.secondaryPhotoIds)
      ? secondaryEventRes.rows[0]!.data!.secondaryPhotoIds!
      : []
    const extraSlotKeys: string[][] = await Promise.all(
      photoKeys.map(async (_primaryKey, slotIdx) => {
        const extraIds = Array.isArray(secondaryPhotoIds[slotIdx]) ? secondaryPhotoIds[slotIdx] : []
        if (!extraIds.length) return []
        const keys: string[] = []
        for (const extraId of extraIds) {
          if (provider.name !== 'mock') {
            const cRes = await executor.query<{ id: string }>(
              `select c.id from public.consent c
               where c.photo_id = $1 and c.slot = $2
                 and c.revoked_at is null and c.purged_at is null
                 and (c.expires_at is null or c.expires_at > now())
                 and c.owner_18_verified_at <= now()
                 and c.requester_18_verified_at <= now()
                 and c.likeness_granted_at <= now()
               limit 1`,
              [extraId, `reference_${slotIdx + 1}`],
            )
            if (!cRes.rows[0]) throw new Error('Secondary slot photo lacks active verified adult consent')
          }
          const extraRes = await executor.query<{ processed_key: string | null; original_key: string | null }>(
            `select processed_key, original_key
             from public.photos
             where id = $1 and user_id = $2 and status = 'ready' and deleted_at is null and consent_confirmed_at is not null
             limit 1`,
            [extraId, render.user_id],
          )
          const extraKey = extraRes.rows[0]?.processed_key?.trim() || extraRes.rows[0]?.original_key?.trim()
          if (extraKey) keys.push(extraKey)
        }
        return keys
      }),
    )
    const hasSecondaryPhotos = extraSlotKeys.some(list => list.length > 0)

    const signPhotos = async (): Promise<Array<string | string[]>> => {
      const signKey = async (key: string) => {
        if (!storage) {
          if (provider.name === 'runpod') throw new Error('Worker storage unavailable')
          return key
        }
        return (await storage.createPresignedGetUrl({
          bucket: 'uploads', key, expiresIn: PRESIGN_WORKER_TTL_SECONDS,
        })).url
      }
      return Promise.all(
        photoKeys.map(async (primaryKey, i) => {
          const primaryUrl = await signKey(primaryKey)
          const extras = extraSlotKeys[i]
          if (!extras.length) return primaryUrl
          const extraUrls = await Promise.all(extras.map(signKey))
          return [primaryUrl, ...extraUrls]
        }),
      )
    }

    const hostedSession = params.hosted
      ? await startHostedSession(executor, params.hosted, renderId, references, base.videoKey, base.duration === '8s' ? 8 : 5)
      : null
    const shotPlans = hostedSession
      ? hostedSession.plan
      : [{ shot: 0, seconds: base.duration === '8s' ? 8 : 5, approvedFrameKey: '' }]
    const multiShot = shotPlans.length > 1
    const defaults = lockedSwapDefaultsForActors(Math.max(1, photoKeys.length), hasSecondaryPhotos ? 2 : 1)
    const sceneYawProxy =
      'shot_rules' in base.metadata && base.metadata.shot_rules
        ? Number(((base.metadata.shot_rules.maxYawDegrees ?? 0) / 90).toFixed(4))
        : 0
    const sceneStrategy = selectGenerationStrategy({
      source: 'scene',
      kind: 'video',
      quality: render.quality,
      durationSeconds: base.duration === '8s' ? 8 : 5,
      maxActorYaw: sceneYawProxy,
      heavyOcclusion:
        'authoring_warnings' in base.metadata && Array.isArray(base.metadata.authoring_warnings)
          ? base.metadata.authoring_warnings.length > 0
          : false,
    })
    const acceptedShots: SwappedShotArtifact[] = []
    let hasEnteredRendering = false

    for (const shotPlan of shotPlans) {
      let shotAccepted = false
      for (const take of [0, 1, 2] as const) {
        const preparedShot = hostedSession ? await hostedSession.prepareShot(shotPlan.shot, take) : null
        const shotDuration: SwapDuration = preparedShot
          ? (`${preparedShot.seconds}s` as SwapDuration)
          : base.duration
        const templateInfo = preparedShot ? { ...base, ...preparedShot, duration: shotDuration } : { ...base, duration: shotDuration }
        const faceMap = 'actors' in templateInfo.metadata ? templateInfo.metadata.actors.map((actor, slot) => ({
          slot, actor: actor.actor_id, frame: actor.ref_frame, position: actor.ref_pos,
        })) : undefined
        const outputId = multiShot
          ? `${renderId}/shots/${shotPlan.shot}/take-${take}`
          : (take ? renderId + '/take-' + take : renderId)
        // Contract v2: presign template GET URLs (scenes bucket) and output PUT URLs (renders bucket)
        // The v2 internal preview/master fields alias one private asset in 480p trials.
        const preview720Key = benchmark ? 'renders/' + outputId + '/preview_480.mp4' : renderPreview720Key(outputId)
        const clean1080Key = benchmark ? preview720Key : renderClean1080Key(outputId)
        const posterKey = renderPosterKey(outputId)
        let templateVideoUrl: string | undefined
        let metadataUrl: string | undefined
        let maskUrls: string[] | undefined
        let audioUrl: string | null = null
        let preview720PutUrl: string | undefined
        let clean1080PutUrl: string | undefined
        let posterPutUrl: string | undefined

        if (storage) {
          try {
            templateVideoUrl = (
              await storage.createPresignedGetUrl({
                bucket: hostedSession ? 'renders' : 'scenes',
                key: templateInfo.videoKey,
                expiresIn: PRESIGN_WORKER_TTL_SECONDS,
              })
            ).url
            metadataUrl = (
              await storage.createPresignedGetUrl({
                bucket: hostedSession ? 'renders' : 'scenes',
                key: templateInfo.metadataKey,
                expiresIn: PRESIGN_WORKER_TTL_SECONDS,
              })
            ).url
            maskUrls = await Promise.all(
              templateInfo.maskKeys.map(
                async k =>
                  (
                    await storage.createPresignedGetUrl({
                      bucket: hostedSession ? 'renders' : 'scenes',
                      key: k,
                      expiresIn: PRESIGN_WORKER_TTL_SECONDS,
                    })
                  ).url,
              ),
            )
            if (templateInfo.audioKey) {
              audioUrl = (
                await storage.createPresignedGetUrl({
                  bucket: hostedSession ? 'renders' : 'scenes',
                  key: templateInfo.audioKey,
                  expiresIn: PRESIGN_WORKER_TTL_SECONDS,
                })
              ).url
            }
            preview720PutUrl = (
              await storage.createPresignedPutUrl({
                bucket: 'renders',
                key: preview720Key,
                contentType: 'video/mp4',
                expiresIn: PRESIGN_WORKER_TTL_SECONDS,
              })
            ).url
            clean1080PutUrl = benchmark ? preview720PutUrl : (
              await storage.createPresignedPutUrl({
                bucket: 'renders',
                key: clean1080Key,
                contentType: 'video/mp4',
                expiresIn: PRESIGN_WORKER_TTL_SECONDS,
              })
            ).url
            posterPutUrl = (
              await storage.createPresignedPutUrl({
                bucket: 'renders',
                key: posterKey,
                contentType: 'image/jpeg',
                expiresIn: PRESIGN_WORKER_TTL_SECONDS,
              })
            ).url
          } catch (error) {
            if (provider.name === 'runpod') throw error
            // Leave undefined when running against a minimal mock storage in unit tests
          }
        }

        if (params.hosted || provider.name !== 'mock') await requireFaces(executor, renderId, references)
        const callKey = multiShot
          ? JSON.stringify([renderId, 'swap', render.attempt_count, shotPlan.shot, take])
          : JSON.stringify([renderId, 'swap', render.attempt_count, take])
        const reserved = await reserveCall(executor, callKey, {
          renderId, shot: shotPlan.shot, take, seconds: shotPlan.seconds, loras: [],
          provider: provider.name, model: defaults.variant, label: 'internal',
          payload: [templateInfo.videoKey, photoKeys, render.quality, defaults],
        })
        let submitted: { jobId: string }
        let resumed = false
        if (!reserved) {
          const existingRes = await executor.query<{ status: string; external_id: string | null }>(
            'select status, external_id from public.provider_calls where idempotency_key = $1 limit 1',
            [callKey],
          )
          const existing = existingRes.rows[0]
          if (existing && existing.status === 'pending' && existing.external_id) {
            submitted = { jobId: existing.external_id }
            resumed = true
          } else {
            return { status: 'skipped' }
          }
        } else {
          const photos = await signPhotos()
          submitted = await provider.submit({
            renderId,
            actorCount,
            faceMap,
            templateSlug: templateInfo.templateSlug,
            duration: templateInfo.duration,
            templateVideoPath: templateInfo.videoKey,
            metadataPath: templateInfo.metadataKey,
            maskPaths: templateInfo.maskKeys,
            audioPath: templateInfo.audioKey,
            templateVideoUrl,
            metadataUrl,
            maskUrls,
            audioUrl,
            photos,
            quality: render.quality,
            defaults,
            outputs: {
              preview720Key,
              clean1080Key,
              posterKey,
              preview720PutUrl,
              clean1080PutUrl,
              posterPutUrl,
            },
          })

          if (benchmark) await benchmark.accepted(callKey, submitted.jobId)
          else if (submitted.jobId) {
            await executor.query('update public.provider_calls set external_id=$2 where idempotency_key=$1', [callKey, submitted.jobId])
          }
        }

        // Stage 2: rendering (15 -> 80)
        const shotBaseProgress = multiShot
          ? Math.min(72, 20 + Math.floor((shotPlan.shot / shotPlans.length) * 52))
          : 20
        await executor.transaction(tx =>
          transitionRenderInTx(tx, {
            renderId,
            to: 'rendering',
            stage: 'rendering',
            progress: shotBaseProgress,
            message: resumed
              ? (multiShot ? `Resuming face swap (shot ${shotPlan.shot + 1}/${shotPlans.length})` : 'Resuming face swap')
              : (multiShot ? `Running face swap (shot ${shotPlan.shot + 1}/${shotPlans.length}, take ${take + 1})` : 'Running face swap'),
            provider: provider.name,
            providerJobId: submitted.jobId,
            allowSameStatusProgress: hasEnteredRendering || take > 0 || resumed,
            data: {
              swapDefaults: defaults,
              strategy: sceneStrategy.mode,
              strategyModel: sceneStrategy.model,
              shot: shotPlan.shot,
              totalShots: shotPlans.length,
              take,
              ...(resumed ? { resumed: true } : {}),
            },
          }),
        )
        hasEnteredRendering = true

        const deadline = Date.now() + budget.totalTimeoutSeconds * 1000
        const envPollErrLimit = Number(process.env.PIPELINE_POLL_ERROR_LIMIT ?? 5)
        const pollErrorLimit = Math.max(1, Number.isFinite(envPollErrLimit) ? Math.floor(envPollErrLimit) : 5)
        const poll = async () => {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw new Error('Provider deadline exceeded')
          const signal = AbortSignal.timeout(remaining)
          const result = await Promise.race([
            provider.poll(submitted.jobId, signal),
            new Promise<never>((_, reject) => signal.addEventListener('abort',
              () => reject(new Error('Provider deadline exceeded')), { once: true })),
          ])
          if (Date.now() >= deadline) throw new Error('Provider deadline exceeded')
          return result
        }
        let consecutivePollErrors = 0
        const safePoll = async () => {
          while (true) {
            try {
              const result = await poll()
              consecutivePollErrors = 0
              return result
            } catch (err) {
              consecutivePollErrors++
              const msg = err instanceof Error ? err.message : String(err)
              console.warn(
                `[worker] poll transient error (render=${renderId}, job=${submitted.jobId}, attempt=${consecutivePollErrors}/${pollErrorLimit}): ${msg}`,
              )
              const remaining = deadline - Date.now()
              if (consecutivePollErrors >= pollErrorLimit || remaining <= 0) {
                throw err
              }
              if (pollIntervalMs > 0) {
                await sleep(Math.min(pollIntervalMs, remaining))
              }
              if (Date.now() >= deadline) {
                throw err
              }
            }
          }
        }
        let pollRes = await safePoll()
        let polls = 0
        while ((pollRes.status === 'queued' || pollRes.status === 'running') && polls < maxPolls) {
          polls++
          const pct = Math.min(78, shotBaseProgress + polls * 6)
          await executor.transaction(tx =>
            transitionRenderInTx(tx, {
              renderId,
              to: 'rendering',
              stage: 'rendering',
              progress: pct,
              message: pollRes.status === 'queued' ? 'Waiting for GPU worker' : 'Rendering frames',
              allowSameStatusProgress: true,
            }),
          )
          if (pollIntervalMs > 0) await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())))
          pollRes = await safePoll()
        }

        if (pollRes.status === 'failed') await settleCall(executor, callKey, 'failed', pollRes.costUsd)
        if (pollRes.status !== 'succeeded' || !pollRes.outputs || !completeOutputs(pollRes.outputs)) {
          await finalizeRenderFailure({
            executor,
            renderId,
            errorCode: 'PROVIDER_FAILED',
            errorMessage: pollRes.error ?? 'Render provider timed out or failed.',
          })
          return { status: 'failed' }
        }

        if (provider.name === 'runpod') {
          if (!storage) throw new Error('Missing output storage')
          const out = pollRes.outputs
          for (const [expected, actual, bytes] of [
            [preview720Key, out.preview720Key, out.bytes?.preview720],
            [clean1080Key, out.clean1080Key, out.bytes?.clean1080],
            [posterKey, out.posterKey, out.bytes?.poster],
          ] as const) {
            if (expected !== actual || !bytes || bytes <= 0) throw new Error('Invalid worker delivery')
            const head = await storage.head({ bucket: 'renders', key: expected })
            if (!head.exists || head.contentLength !== bytes) throw new Error('R2 output length mismatch')
          }
        }

        await settleCall(executor, callKey, 'success', benchmark ? undefined : pollRes.costUsd, pollRes.outputs.clean1080Key)

        if (benchmark) {
          const evidence = sampleBenchmark(pollRes.frameMetrics)
          await executor.query('update public.provider_calls set benchmark_frames=($2::text)::jsonb where idempotency_key=$1',
            [callKey, JSON.stringify(evidence)])
        }
        if (params.review) {
          let rejectionReason: string | null = null
          try {
            const report = await params.review.inspect(pollRes.outputs.clean1080Key, [...references], pollRes.frameMetrics, submitted.jobId)
            const frames = 'frame_count' in templateInfo.metadata ? templateInfo.metadata.frame_count : 0
            rejectionReason = rejectReason(report, params.review.limits, references, frames)
          } catch (reviewErr) {
            const msg = reviewErr instanceof Error ? reviewErr.message : String(reviewErr)
            if (!benchmark && take < 2 && /rejected/i.test(msg)) {
              rejectionReason = 'review_rejected'
            } else {
              throw reviewErr
            }
          }
          if (rejectionReason) {
            if (benchmark || take === 2 || rejectionReason === 'coverage') {
              throw Error('QA rejection: ' + rejectionReason)
            }
            await executor.transaction(tx =>
              transitionRenderInTx(tx, {
                renderId,
                to: 'rendering',
                stage: 'rendering',
                progress: shotBaseProgress,
                message: `Retaking shot ${shotPlan.shot + 1} (${rejectionReason})`,
                allowSameStatusProgress: true,
                data: { shot: shotPlan.shot, take, retryReason: rejectionReason },
              }),
            )
            continue
          }
        }

        acceptedShots.push({
          shot: shotPlan.shot,
          take,
          seconds: shotPlan.seconds,
          callKey,
          jobId: submitted.jobId,
          costUsd: benchmark ? undefined : pollRes.costUsd,
          outputs: pollRes.outputs,
        })
        shotAccepted = true
        break
      }

      if (!shotAccepted) {
        throw Error(`Retakes exhausted for shot ${shotPlan.shot}`)
      }
    }

    // Stage 3: postprocessing (80 -> 92)
    await executor.transaction(tx =>
      transitionRenderInTx(tx, {
        renderId,
        to: 'postprocessing',
        stage: 'postprocessing',
        progress: 86,
        message: benchmark
          ? 'Finalizing 480p benchmark'
          : multiShot
            ? `Assembling ${acceptedShots.length} shots into final masters`
            : 'Finalizing preview and clean 1080p masters',
        data: multiShot
          ? {
              shots: acceptedShots.map(s => ({ shot: s.shot, take: s.take, jobId: s.jobId })),
            }
          : undefined,
      }),
    )

    const finalOutputs = multiShot
      ? await assembleSwappedShots({
          renderId,
          shots: acceptedShots,
          targets: {
            preview720Key: renderPreview720Key(renderId),
            clean1080Key: renderClean1080Key(renderId),
            posterKey: renderPosterKey(renderId),
          },
          customAssemble: params.hosted?.assemble,
          storage,
          providerName: provider.name,
        })
      : acceptedShots[0].outputs

    const knownShotCosts = acceptedShots
      .map(s => s.costUsd)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const totalSwapCost = benchmark
      ? undefined
      : knownShotCosts.length === acceptedShots.length
        ? knownShotCosts.reduce((sum, v) => sum + v, 0)
        : undefined

    // Stage 4: moderating (92 -> 97)
    await executor.transaction(tx =>
      transitionRenderInTx(tx, {
        renderId,
        to: 'moderating',
        stage: 'moderating',
        progress: 95,
        message: 'Running safety checks',
      }),
    )

    // Stage 5: ready (100) + captureHold + outputs + notification + referral reward
    await finalizeRenderSuccess({
      executor,
      renderId,
      benchmark: Boolean(benchmark),
      checkConsent: Boolean(params.hosted) || provider.name !== 'mock',
      references,
      provider: provider.name,
      callKey: acceptedShots[acceptedShots.length - 1].callKey,
      shotCallKeys: multiShot ? acceptedShots.map(s => s.callKey) : undefined,
      outputs: finalOutputs,
      costUsd: totalSwapCost,
    })
    return { status: 'ready' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await finalizeRenderFailure({
      executor,
      renderId,
      errorCode: 'ORCHESTRATION_ERROR',
      errorMessage: params.hosted?.benchmark
        ? 'Staged benchmark stopped. Reconcile provider calls and review evidence.'
        : message.slice(0, 500),
    }).catch(() => undefined)
    return { status: 'failed' }
  }
}

export function verifyWebhookSignature(rawBody: string, signatureHeader: string | null, secret: string): boolean {
  if (!secret || !signatureHeader) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  const provided = signatureHeader.replace(/^sha256=/i, '').trim()
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(provided, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export async function handleProviderWebhook(params: {
  executor: SqlExecutor
  provider: string
  providerJobId: string
  status: 'succeeded' | 'failed'
  outputs?: {
    preview720Key: string
    clean1080Key: string
    posterKey?: string
    audioKey?: string | null
    bytes?: { preview720?: number; clean1080?: number; poster?: number }
  }
  error?: string
  costUsd?: number
}): Promise<{ handled: boolean; renderId?: string }> {
  const res = await params.executor.query<{ id: string }>(
    "select id from public.renders where provider = $1 and provider_job_id = $2 and status='rendering' limit 1",
    [params.provider, params.providerJobId],
  )
  const row = res.rows[0]
  if (!row) return { handled: false }

  // Only the polling worker can verify storage, slot QA and consent before capture.
  if (params.status === 'failed') {
    await finalizeRenderFailure({
      executor: params.executor,
      renderId: row.id,
      errorCode: 'PROVIDER_WEBHOOK_FAILED',
      errorMessage: 'Provider reported failure.',
    })
  }
  return { handled: true, renderId: row.id }
}
