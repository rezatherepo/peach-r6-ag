import { bindFaces, MissingConsent } from './consent'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  cleanUnlockCost as computeCleanUnlockCost,
  freeformPlanLocked,
  freeformQuote,
  quoteFor,
  type FreeformQuality,
} from '@/lib/pricing'
import {
  holdForRenderInTx,
  InsufficientPeachesError,
  type SqlExecutor,
} from '@/lib/server/ledger'
import { concurrencyCapForPlan, priorityForPlan, QUEUES } from '@/lib/server/queue'
import { ACTIVE_RENDER_STATUSES, recordAnalyticsEvent } from '@/lib/server/renders/state-machine'
import {
  validateSwapPhotos,
  type SwapCast,
  type SwapPhotoRecord,
} from '@/lib/server/swap-photo-rules'
import {
  normalizeDurationKey,
  resolveTemplateForScene,
  TemplateUnavailableError,
  type CatalogMap,
} from '@/lib/server/templates'
import type { R2Storage } from '@/lib/storage/r2'

export const createRenderSchema = z
  .object({
    source: z.enum(['scene', 'freeform', 'photo']).default('scene'),
    kind: z.enum(['video', 'photo']).optional(),
    sceneSlug: z.string().trim().min(1).optional(),
    sceneId: z.string().trim().min(1).optional(),
    quality: z.enum(['480p', '720p', '1080p']).default('720p'),
    durationSeconds: z.number().int().min(5).max(30).optional(),
    prompt: z.string().trim().min(1).max(500).optional(),
    negativePrompt: z.string().trim().max(500).optional(),
    photoIds: z.array(z.string().uuid()).max(3).default([]),
    photoSlots: z.array(z.array(z.string().uuid()).min(1).max(2)).max(3).optional(),
    referenceVideoKey: z.string().trim().min(1).optional(),
    referenceVideoDurationSeconds: z.number().min(0).max(30).optional(),
    emailMeWhenReady: z.boolean().default(true),
    idempotencyKey: z.string().trim().min(1).max(128),
  })
  .strict()

export type CreateRenderInput = z.infer<typeof createRenderSchema>

export class RenderApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: Record<string, unknown>

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'RenderApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export interface CreateRenderResult {
  renderId: string
  shortId: string
  status: 'queued'
  peachesCost: number
  cleanUnlockCost: number
  balanceAfter: number
  replayed: boolean
  freeTrialUsedNow: boolean
  templateSlug?: string
  templateDuration?: string
}

type ProfileRow = {
  id: string
  plan: string
  free_trial_used: boolean
}

type SceneRow = {
  id: string
  slug: string
  title: string
  duration_seconds: number
  cast_type: string
  reference_count: number
  required_plan: string
  is_try_free: boolean
  status: string
}

type ScenePriceRow = {
  peaches_cost_720p: number
  peaches_cost_1080p: number
  clean_unlock_cost: number
}

type PhotoDbRow = {
  id: string
  user_id: string
  status: 'uploading' | 'processing' | 'ready' | 'rejected' | 'deleted'
  face_count: number | null
  reject_reason: string | null
  quality_score: string | number | null
  face_box: { x?: number; y?: number; w?: number; h?: number } | null
  consent_confirmed_at: string | Date | null
}

function castFromCount(count: number): SwapCast {
  if (count === 1) return 'Solo'
  if (count === 2) return 'Duo'
  return 'Trio'
}

function isPlanLocked(userPlan: string, requiredPlan: string): boolean {
  const rank: Record<string, number> = { free: 0, starter: 1, studio: 2, pro: 3 }
  const ur = rank[(userPlan ?? 'free').toLowerCase()] ?? 0
  const rr = rank[(requiredPlan ?? 'starter').toLowerCase()] ?? 1
  if (rr <= 1) return false // starter/free scenes allowed for all signed-in users
  return ur < rr
}

export async function createRenderJob(params: {
  executor: SqlExecutor
  userId: string
  input: CreateRenderInput
  catalogMap?: CatalogMap
  r2?: Pick<R2Storage, 'getBuffer' | 'head'>
  repoRoot?: string
  now?: Date
}): Promise<CreateRenderResult> {
  const { executor, userId, input } = params
  const now = params.now ?? new Date()
  const kind: 'video' | 'photo' = input.source === 'photo' ? 'photo' : (input.kind ?? 'video')

  // Fast idempotency check before heavy validation
  const existingEarly = await executor.query<{
    id: string
    short_id: string
    user_id: string
    status: string
    peaches_cost: number
    clean_unlock_cost: number
  }>(
    `select id, short_id, user_id, status, peaches_cost, clean_unlock_cost
     from public.renders
     where idempotency_key = $1
     limit 1`,
    [input.idempotencyKey],
  )
  if (existingEarly.rows[0]) {
    const r = existingEarly.rows[0]
    if (r.user_id !== userId) {
      throw new RenderApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key already used.')
    }
    const balRes = await executor.query<{ balance: string | number }>(
      'select balance from public.peach_balances where user_id = $1',
      [userId],
    )
    return {
      renderId: r.id,
      shortId: r.short_id,
      status: 'queued',
      peachesCost: Number(r.peaches_cost),
      cleanUnlockCost: Number(r.clean_unlock_cost),
      balanceAfter: Number(balRes.rows[0]?.balance ?? 0),
      replayed: true,
      freeTrialUsedNow: false,
    }
  }

  const normalizedPrimaryPhotoIds =
    input.photoIds.length > 0
      ? input.photoIds
      : (input.photoSlots ?? []).map(slot => slot[0])
  const slotPhotoMatrix: string[][] = input.photoSlots?.length
    ? input.photoSlots.map((slot, idx) => {
        const primary = normalizedPrimaryPhotoIds[idx] ?? slot[0]
        const extras = slot.filter(id => id !== primary).slice(0, 1)
        return [primary, ...extras]
      })
    : normalizedPrimaryPhotoIds.map(id => [id])

  // Validate source-specific requirements outside tx
  let scene: SceneRow | null = null
  let templateSlug: string | undefined
  let templateDuration: '5s' | '8s' | undefined
  let requiredPhotoCount = 0
  let effectiveDurationSeconds: number | null = input.durationSeconds ?? null

  if (input.source === 'scene') {
    const lookup = input.sceneSlug ?? input.sceneId
    if (!lookup) {
      throw new RenderApiError(400, 'MISSING_SCENE', 'sceneSlug (or sceneId) is required for scene renders.')
    }
    if (input.quality === '480p') {
      throw new RenderApiError(400, 'INVALID_QUALITY', 'Scene renders support 720p or 1080p.')
    }
    const sceneRes = await executor.query<SceneRow>(
      `select id, slug, title, duration_seconds, cast_type, reference_count, required_plan, is_try_free, status
       from public.scenes
       where (slug = $1 or id = $1)
       limit 1`,
      [lookup],
    )
    scene = sceneRes.rows[0] ?? null
    if (!scene || scene.status !== 'published') {
      throw new RenderApiError(404, 'SCENE_NOT_FOUND', 'Published scene not found.')
    }

    // Amendment B: resolve template contract (throws 409 TEMPLATE_UNAVAILABLE if unmapped)
    let resolved
    try {
      resolved = await resolveTemplateForScene({
        sceneSlug: scene.slug,
        durationSeconds: input.durationSeconds,
        catalogMap: params.catalogMap,
        r2: params.r2,
        repoRoot: params.repoRoot,
      })
    } catch (err) {
      if (err instanceof TemplateUnavailableError) {
        throw new RenderApiError(409, 'TEMPLATE_UNAVAILABLE', err.message)
      }
      throw err
    }

    templateSlug = resolved.templateSlug
    templateDuration = resolved.duration
    requiredPhotoCount = resolved.metadata.actor_count
    effectiveDurationSeconds = Number(normalizeDurationKey(resolved.duration)?.replace('s', '') ?? scene.duration_seconds)

    if (normalizedPrimaryPhotoIds.length !== requiredPhotoCount) {
      throw new RenderApiError(
        422,
        'SLOT_COUNT_MISMATCH',
        `Scene requires exactly ${requiredPhotoCount} photo(s) matching template actor_count (got ${normalizedPrimaryPhotoIds.length}).`,
      )
    }
  } else {
    // Freeform live mode is gated by PEACH_ENABLE_FREEFORM_LIVE=true when targeting live RunPod.
    const freeformLiveEnabled = process.env.PEACH_ENABLE_FREEFORM_LIVE === 'true'
    if (
      !freeformLiveEnabled &&
      input.source !== 'photo' &&
      process.env.PIPELINE_MOCK !== 'true' &&
      Boolean(process.env.RUNPOD_ENDPOINT_ID?.trim())
    ) {
      throw new RenderApiError(
        409,
        'FREEFORM_LIVE_UNAVAILABLE',
        'Freeform live generation is coming soon',
      )
    }

    // Freeform or Photo mode
    if (!input.prompt || input.prompt.trim().length < 1 || input.prompt.length > 500) {
      throw new RenderApiError(400, 'INVALID_PROMPT', 'Prompt must be between 1 and 500 characters.')
    }
    if (input.referenceVideoKey) {
      const cleanedRefKey = input.referenceVideoKey.trim()
      if (
        /[:?#]|\.\./.test(cleanedRefKey) ||
        (cleanedRefKey.startsWith('u/') && !cleanedRefKey.startsWith(`u/${userId}/ref/`)) ||
        (cleanedRefKey.startsWith('uploads/') && !cleanedRefKey.startsWith(`uploads/${userId}/`))
      ) {
        throw new RenderApiError(403, 'FORBIDDEN_REF_VIDEO', 'Reference video does not belong to your upload session.')
      }
    }
    if (input.referenceVideoDurationSeconds !== undefined && input.referenceVideoDurationSeconds > 5) {
      throw new RenderApiError(422, 'REF_VIDEO_TOO_LONG', 'Reference video must be 5 seconds or shorter.')
    }
    if (kind === 'video') {
      effectiveDurationSeconds = input.durationSeconds ?? 8
      if (effectiveDurationSeconds < 5 || effectiveDurationSeconds > 30) {
        throw new RenderApiError(400, 'INVALID_DURATION', 'Freeform video duration must be between 5 and 30 seconds.')
      }
    } else {
      effectiveDurationSeconds = null
    }
    requiredPhotoCount = normalizedPrimaryPhotoIds.length
  }

  // Transaction: lock profile, re-check idempotency, concurrency cap, photos, pricing, hold, insert render, outbox
  return executor.transaction(async tx => {
    await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [userId])

    const dupRes = await tx.query<{
      id: string
      short_id: string
      user_id: string
      peaches_cost: number
      clean_unlock_cost: number
    }>(
      `select id, short_id, user_id, peaches_cost, clean_unlock_cost
       from public.renders
       where idempotency_key = $1
       limit 1`,
      [input.idempotencyKey],
    )
    if (dupRes.rows[0]) {
      const r = dupRes.rows[0]
      if (r.user_id !== userId) {
        throw new RenderApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key already used.')
      }
      const balRes = await tx.query<{ balance: string | number }>(
        'select balance from public.peach_balances where user_id = $1',
        [userId],
      )
      return {
        renderId: r.id,
        shortId: r.short_id,
        status: 'queued',
        peachesCost: Number(r.peaches_cost),
        cleanUnlockCost: Number(r.clean_unlock_cost),
        balanceAfter: Number(balRes.rows[0]?.balance ?? 0),
        replayed: true,
        freeTrialUsedNow: false,
        templateSlug,
        templateDuration,
      }
    }

    const profRes = await tx.query<ProfileRow>(
      'select id, plan, free_trial_used from public.profiles where id = $1 for update',
      [userId],
    )
    const profile = profRes.rows[0]
    if (!profile) {
      throw new RenderApiError(404, 'PROFILE_NOT_FOUND', 'User profile not found.')
    }

    // Plan entitlements
    if (scene && !scene.is_try_free && isPlanLocked(profile.plan, scene.required_plan)) {
      throw new RenderApiError(402, 'PLAN_LOCKED', `${scene.required_plan} plan required for this scene.`)
    }
    if (input.source !== 'scene') {
      if (freeformPlanLocked(profile.plan, effectiveDurationSeconds ?? 8, input.quality as FreeformQuality, kind)) {
        throw new RenderApiError(402, 'PLAN_LOCKED', 'Studio plan required for 1080p or videos longer than 8 seconds.')
      }
    }

    // Concurrency cap per plan (Starter/free=1, Studio=2, Pro=3)
    const cap = concurrencyCapForPlan(profile.plan)
    const activePlaceholders = ACTIVE_RENDER_STATUSES.map((_, i) => `$${i + 2}`).join(', ')
    const activeRes = await tx.query<{ cnt: string | number }>(
      `select count(*)::int as cnt
       from public.renders
       where user_id = $1 and status in (${activePlaceholders})`,
      [userId, ...ACTIVE_RENDER_STATUSES],
    )
    const activeCount = Number(activeRes.rows[0]?.cnt ?? 0)
    if (activeCount >= cap) {
      throw new RenderApiError(
        429,
        'TOO_MANY_ACTIVE_RENDERS',
        `Plan allows ${cap} active render${cap === 1 ? '' : 's'} at a time.`,
        { active: activeCount, limit: cap },
      )
    }

    // Validate owned, ready, consented photos + wire validateSwapPhotos() for scene renders
    const loadedPhotos: PhotoDbRow[] = []
    const secondaryPhotoRows: PhotoDbRow[][] = []
    const loadOwnedPhoto = async (pid: string): Promise<PhotoDbRow> => {
      const pRes = await tx.query<PhotoDbRow>(
        `select id, user_id, status, face_count, reject_reason, quality_score, face_box, consent_confirmed_at
         from public.photos
         where id = $1 and deleted_at is null
         limit 1`,
        [pid],
      )
      const p = pRes.rows[0]
      if (!p || p.user_id !== userId) {
        throw new RenderApiError(404, 'PHOTO_NOT_FOUND', `Photo ${pid} not found.`)
      }
      if (!p.consent_confirmed_at) {
        throw new RenderApiError(422, 'CONSENT_REQUIRED', `Consent must be confirmed for photo ${pid}.`, { photoId: pid })
      }
      return p
    }
    // Preserve submitted slot order through validation and reference_N insertion.
    for (let sIdx = 0; sIdx < slotPhotoMatrix.length; sIdx++) {
      const slotIds = slotPhotoMatrix[sIdx]
      const primary = await loadOwnedPhoto(slotIds[0])
      loadedPhotos.push(primary)
      const extras: PhotoDbRow[] = []
      for (const extraId of slotIds.slice(1)) {
        extras.push(await loadOwnedPhoto(extraId))
      }
      secondaryPhotoRows.push(extras)
    }

    if (input.source === 'scene') {
      const cast = castFromCount(requiredPhotoCount)
      const toRecord = (p: PhotoDbRow): SwapPhotoRecord => {
        const w = typeof p.face_box?.w === 'number' ? p.face_box.w : null
        const h = typeof p.face_box?.h === 'number' ? p.face_box.h : null
        const faceSizePx = w !== null && h !== null ? Math.min(w, h) : null
        return {
          id: p.id,
          status: p.status,
          faceCount: p.face_count,
          rejectReason: p.reject_reason,
          qualityScore: p.quality_score === null ? null : Number(p.quality_score),
          faceSizePx,
        }
      }
      const slots: SwapPhotoRecord[][] = loadedPhotos.map((p, i) => [
        toRecord(p),
        ...secondaryPhotoRows[i].map(toRecord),
      ])
      const check = validateSwapPhotos(cast, slots)
      if (!check.ok) {
        throw new RenderApiError(check.status, check.code, check.error, {
          slotIndex: check.slotIndex,
          photoId: check.photoId,
        })
      }
    } else if (loadedPhotos.some(p => p.status !== 'ready')) {
      throw new RenderApiError(422, 'PHOTO_NOT_READY', 'All selected photos must be ready before rendering.')
    }

    // Pricing snapshot via lib/pricing.ts (and optional scene_prices override)
    let peachesCost = 0
    let cleanUnlockCost = 0
    let freeTrialUsedNow = false

    if (scene) {
      const priceOverrideRes = await tx.query<ScenePriceRow>(
        'select peaches_cost_720p, peaches_cost_1080p, clean_unlock_cost from public.scene_prices where scene_id = $1',
        [scene.id],
      )
      const override = priceOverrideRes.rows[0]
      const pricingDuration = (scene.duration_seconds === 8 ? 8 : 15) as 8 | 15
      const q = input.quality === '1080p' ? '1080p' : '720p'
      peachesCost = override
        ? (q === '1080p' ? Number(override.peaches_cost_1080p) : Number(override.peaches_cost_720p))
        : quoteFor({ durationSeconds: pricingDuration }, q)
      cleanUnlockCost = override
        ? Number(override.clean_unlock_cost)
        : computeCleanUnlockCost({ durationSeconds: pricingDuration })

      // Atomic free-trial single-use: ONLY for is_try_free scenes at 720p
      if (scene.is_try_free && q === '720p' && !profile.free_trial_used) {
        const flipRes = await tx.query<{ id: string }>(
          'update public.profiles set free_trial_used = true where id = $1 and free_trial_used = false returning id',
          [userId],
        )
        if (flipRes.rows[0]) {
          peachesCost = 0
          freeTrialUsedNow = true
        }
      }
    } else {
      const fq = input.quality as FreeformQuality
      peachesCost = freeformQuote({
        durationSeconds: effectiveDurationSeconds ?? 8,
        quality: fq,
        refVideoSeconds: input.referenceVideoDurationSeconds ?? 0,
        kind,
        hasPhoto: loadedPhotos.length > 0,
      })
      cleanUnlockCost =
        kind === 'photo'
          ? 0
          : fq === '1080p'
            ? 0
            : Math.max(0, (effectiveDurationSeconds ?? 8) * (fq === '480p' ? 38 : 25))
    }

    const renderId = randomUUID()
    const priority = priorityForPlan(profile.plan)

    // Hold Peaches atomically (skip hold row when free trial costs 0)
    let balanceAfter = 0
    if (peachesCost > 0) {
      try {
        const held = await holdForRenderInTx(tx, userId, renderId, peachesCost, {
          now,
          idempotencyKey: `render:${renderId}:hold`,
        })
        balanceAfter = held.balance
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
      await tx.query(
        'insert into public.peach_balances (user_id, balance) values ($1, 0) on conflict (user_id) do nothing',
        [userId],
      )
      const balRes = await tx.query<{ balance: string | number }>(
        'select balance from public.peach_balances where user_id = $1',
        [userId],
      )
      balanceAfter = Number(balRes.rows[0]?.balance ?? 0)
    }

    const inserted = await tx.query<{ id: string; short_id: string }>(
      `insert into public.renders (
        id, user_id, kind, source, scene_id, quality, status, stage, progress,
        prompt, negative_prompt, duration_seconds, reference_video_key, has_photo,
        peaches_cost, clean_unlock_cost, email_me_when_ready, priority, idempotency_key,
        queued_at
      ) values (
        $1, $2, $3, $4, $5, $6, 'queued', 'queued', 0,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15, $16,
        now()
      ) returning id, short_id`,
      [
        renderId,
        userId,
        kind,
        input.source,
        scene?.id ?? null,
        input.quality,
        input.prompt ?? null,
        input.negativePrompt ?? null,
        effectiveDurationSeconds,
        input.referenceVideoKey ?? null,
        loadedPhotos.length > 0,
        peachesCost,
        cleanUnlockCost,
        input.emailMeWhenReady,
        priority,
        input.idempotencyKey,
      ],
    )

    // Render inputs + increment photos.used_in
    const secondaryPhotoIds = secondaryPhotoRows.map(list => list.map(p => p.id))
    const hasSecondaryPhotos = secondaryPhotoIds.some(list => list.length > 0)
    for (let i = 0; i < loadedPhotos.length; i++) {
      const p = loadedPhotos[i]
      const role = `reference_${i + 1}`
      await tx.query(
        `insert into public.render_inputs (render_id, role, photo_id, face_bbox)
         values ($1, $2, $3, ($4::text)::jsonb)`,
        [renderId, role, p.id, p.face_box ? JSON.stringify(p.face_box) : null],
      )
      await tx.query('update public.photos set used_in = used_in + 1 where id = $1', [p.id])
      for (const extra of secondaryPhotoRows[i]) {
        await tx.query('update public.photos set used_in = used_in + 1 where id = $1', [extra.id])
      }
    }

    if (
      process.env.PIPELINE_MOCK !== 'true' &&
      (process.env.RUNPOD_ENDPOINT_ID || process.env.NODE_ENV === 'production') &&
      (input.source === 'scene' || loadedPhotos.length > 0)
    ) {
      try {
        await bindFaces(tx, renderId)
        for (let i = 0; i < secondaryPhotoRows.length; i++) {
          const role = `reference_${i + 1}`
          for (const extra of secondaryPhotoRows[i]) {
            const cRes = await tx.query<{ id: string }>(
              `select c.id from public.consent c
               where c.photo_id = $1 and c.slot = $2
                 and c.revoked_at is null and c.purged_at is null
                 and (c.expires_at is null or c.expires_at > now())
                 and c.owner_18_verified_at <= now()
                 and c.requester_18_verified_at <= now()
                 and c.likeness_granted_at <= now()
                 ${scene ? 'and c.scene_id = $3' : ''}
               limit 1`,
              scene ? [extra.id, role, scene.id] : [extra.id, role],
            )
            if (!cRes.rows[0]) throw new MissingConsent()
          }
        }
      } catch (error) {
        if (error instanceof MissingConsent) throw new RenderApiError(403, 'CONSENT_REQUIRED', error.message)
        throw error
      }
    }

    // Initial render_events row
    await tx.query(
      `insert into public.render_events (render_id, stage, status, progress, message, data)
       values ($1, 'queued', 'queued', 0, $2, ($3::text)::jsonb)`,
      [
        renderId,
        freeTrialUsedNow ? 'Queued (free trial)' : 'Queued',
        JSON.stringify({
          templateSlug: templateSlug ?? null,
          templateDuration: templateDuration ?? null,
          freeTrial: freeTrialUsedNow,
          ...(hasSecondaryPhotos ? { secondaryPhotoIds } : {}),
        }),
      ],
    )

    // Transactional outbox enqueue (drained immediately & by worker loop)
    await tx.query(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ($1, $2, ($3::text)::jsonb, $4)`,
      [
        QUEUES.RENDER_ORCHESTRATE,
        renderId,
        JSON.stringify({
          renderId,
          templateSlug: templateSlug ?? null,
          templateDuration: templateDuration ?? null,
          ...(hasSecondaryPhotos ? { secondaryPhotoIds } : {}),
        }),
        priority,
      ],
    )

    await recordAnalyticsEvent(tx, {
      userId,
      event: freeTrialUsedNow ? 'free_preview_started' : 'render_started',
      props: {
        renderId,
        source: input.source,
        sceneSlug: scene?.slug ?? null,
        quality: input.quality,
        peachesCost,
      },
    })

    return {
      renderId: inserted.rows[0].id,
      shortId: inserted.rows[0].short_id,
      status: 'queued',
      peachesCost,
      cleanUnlockCost,
      balanceAfter,
      replayed: false,
      freeTrialUsedNow,
      templateSlug,
      templateDuration,
    }
  })
}
