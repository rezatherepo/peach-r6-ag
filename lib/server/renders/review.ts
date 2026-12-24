import 'server-only'

import { z } from 'zod'
import type { SqlExecutor } from '@/lib/server/ledger'

const scoreAxis = z.coerce.number().finite().min(0).max(100)

export const reviewSubmissionSchema = z.object({
  renderId: z.string().uuid(),
  character: scoreAxis,
  motion: scoreAxis,
  temporal: scoreAxis,
  scene: scoreAxis,
  lighting: scoreAxis,
  decision: z.enum(['approved', 'rejected']),
  reviewerId: z.string().uuid().optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
})

export type ReviewSubmissionInput = z.infer<typeof reviewSubmissionSchema>

export type ReviewSubmissionResult = {
  id: string
  renderId: string
  assetKey: string
  jobId: string
  decision: 'approved' | 'rejected'
  weightedScore: number
  scores: {
    character: number
    motion: number
    temporal: number
    scene: number
    lighting: number
  }
  reviewerId: string | null
  notes: string | null
  decidedAt: string
}

export class ReviewApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ReviewApiError'
    this.status = status
    this.code = code
  }
}

export type ReviewListStatus = 'pending' | 'decided' | 'all'
export type ReviewDecision = 'pending' | 'approved' | 'rejected'
export type ReviewAssetMediaType = 'image' | 'video' | null

export type ReviewListItem = {
  id: string
  renderId: string
  shortId: string | null
  renderStatus: string | null
  sceneSlug: string | null
  sceneTitle: string | null
  reason: string | null
  decision: ReviewDecision
  scores: Record<string, unknown>
  notes: string | null
  reviewerId: string | null
  createdAt: string
  decidedAt: string | null
  needsScores: boolean
}

export type ReviewDecisionInput = {
  reviewId: string
  decision: 'approved' | 'rejected'
  character?: number
  motion?: number
  temporal?: number
  scene?: number
  lighting?: number
  notes?: string | null
  reviewerId?: string | null
  now?: Date
}

export type ReviewDecisionResult = ReviewListItem & {
  weightedScore: number | null
  replayed: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AXIS_KEYS = ['character', 'motion', 'temporal', 'scene', 'lighting'] as const
type AxisKey = (typeof AXIS_KEYS)[number]

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function toRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

export function reviewNeedsScores(scores: Record<string, unknown>): boolean {
  const assetKey = scores.assetKey
  const jobId = scores.jobId
  return typeof assetKey === 'string' && assetKey.length > 0 && typeof jobId === 'string' && jobId.length > 0
}

export function isSafeRenderAssetKey(key: unknown): key is string {
  if (typeof key !== 'string' || !key.startsWith('renders/')) return false
  if (key.length > 512) return false
  if (key.trim() !== key) return false
  if (/[:?#\\]/.test(key)) return false
  if (/[\x00-\x1f\x7f]/.test(key)) return false
  const segments = key.split('/')
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) return false
  return true
}

export function detectAssetMediaType(key: string): ReviewAssetMediaType {
  const lower = key.toLowerCase()
  if (/\.(jpe?g|png|webp)$/.test(lower)) return 'image'
  if (/\.(mp4|webm|mov)$/.test(lower)) return 'video'
  return null
}

function isValidAxisValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

function extractStoredWeightedScore(scores: Record<string, unknown>): number | null {
  if (!AXIS_KEYS.every(key => isValidAxisValue(scores[key]))) return null
  return Number(
    computeWeightedReviewScore({
      character: scores.character as number,
      motion: scores.motion as number,
      temporal: scores.temporal as number,
      scene: scores.scene as number,
      lighting: scores.lighting as number,
    }).toFixed(4),
  )
}

export function computeWeightedReviewScore(scores: {
  character: number
  motion: number
  temporal: number
  scene: number
  lighting: number
}): number {
  return (
    30 * scores.character +
    25 * scores.motion +
    20 * scores.temporal +
    15 * scores.scene +
    10 * scores.lighting
  ) / 100
}

type ReviewJoinedRow = {
  id: string
  render_id: string
  short_id: string | null
  render_status: string | null
  scene_slug: string | null
  scene_title: string | null
  reason: string | null
  decision: ReviewDecision
  scores: unknown
  notes: string | null
  reviewer_id: string | null
  created_at: string | Date
  decided_at: string | Date | null
}

function mapReviewRow(row: ReviewJoinedRow): ReviewListItem {
  const scores = toRecord(row.scores)
  return {
    id: row.id,
    renderId: row.render_id,
    shortId: row.short_id ?? null,
    renderStatus: row.render_status ?? null,
    sceneSlug: row.scene_slug ?? null,
    sceneTitle: row.scene_title ?? null,
    reason: row.reason ?? null,
    decision: row.decision,
    scores,
    notes: row.notes ?? null,
    reviewerId: row.reviewer_id ?? null,
    createdAt: toIso(row.created_at),
    decidedAt: row.decided_at ? toIso(row.decided_at) : null,
    needsScores: reviewNeedsScores(scores),
  }
}

export async function listReviews(
  executor: SqlExecutor,
  options: {
    status?: ReviewListStatus
    renderId?: string
    limit?: number
  } = {},
): Promise<ReviewListItem[]> {
  const status = options.status ?? 'pending'
  if (status !== 'pending' && status !== 'decided' && status !== 'all') {
    throw new ReviewApiError(400, 'INVALID_STATUS', 'status must be pending, decided, or all')
  }

  const renderId = options.renderId?.trim() || undefined
  if (renderId && !UUID_RE.test(renderId)) {
    throw new ReviewApiError(400, 'INVALID_RENDER_ID', 'renderId must be a valid UUID')
  }

  const rawLimit = options.limit ?? 50
  if (!Number.isFinite(rawLimit) || rawLimit < 1) {
    throw new ReviewApiError(400, 'INVALID_LIMIT', 'limit must be a positive integer')
  }
  const limit = Math.min(100, Math.floor(rawLimit))

  const conditions: string[] = []
  const params: unknown[] = []

  if (status === 'pending') {
    conditions.push(`m.decision = 'pending'`)
  } else if (status === 'decided') {
    conditions.push(`m.decision in ('approved', 'rejected')`)
  }

  if (renderId) {
    params.push(renderId)
    conditions.push(`m.render_id = $${params.length}::uuid`)
  }

  params.push(limit)
  const limitParam = `$${params.length}`
  const whereClause = conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''
  const orderClause =
    status === 'pending'
      ? 'order by m.created_at asc, m.id asc'
      : status === 'decided'
        ? 'order by m.decided_at desc nulls last, m.created_at desc, m.id desc'
        : `order by (case when m.decision = 'pending' then 0 else 1 end) asc,
           (case when m.decision = 'pending' then m.created_at end) asc nulls last,
           m.decided_at desc nulls last,
           m.created_at desc,
           m.id desc`

  const res = await executor.query<ReviewJoinedRow>(
    `select m.id,
            m.render_id,
            r.short_id,
            r.status as render_status,
            s.slug as scene_slug,
            s.title as scene_title,
            m.reason,
            m.decision,
            m.scores,
            m.notes,
            m.reviewer_id,
            m.created_at,
            m.decided_at
     from public.moderation_reviews m
     left join public.renders r on r.id = m.render_id
     left join public.scenes s on s.id = r.scene_id
     ${whereClause}
     ${orderClause}
     limit ${limitParam}`,
    params,
  )

  return res.rows.map(mapReviewRow)
}

export async function decideReview(
  executor: SqlExecutor,
  input: ReviewDecisionInput,
): Promise<ReviewDecisionResult> {
  if (!input.reviewId || !UUID_RE.test(input.reviewId)) {
    throw new ReviewApiError(400, 'INVALID_REVIEW_ID', 'reviewId must be a valid UUID')
  }
  if (input.decision !== 'approved' && input.decision !== 'rejected') {
    throw new ReviewApiError(400, 'INVALID_DECISION', 'decision must be approved or rejected')
  }
  if (input.reviewerId !== undefined && input.reviewerId !== null && !UUID_RE.test(input.reviewerId)) {
    throw new ReviewApiError(400, 'INVALID_REVIEWER_ID', 'reviewerId must be a valid UUID')
  }
  let normalizedNotes: string | null = null
  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== 'string') {
      throw new ReviewApiError(400, 'INVALID_NOTES', 'notes must be a string')
    }
    const trimmed = input.notes.trim()
    if (trimmed.length > 1000) {
      throw new ReviewApiError(400, 'INVALID_NOTES', 'notes must be 1000 characters or fewer')
    }
    normalizedNotes = trimmed.length > 0 ? trimmed : null
  }

  const nowIso = (input.now ?? new Date()).toISOString()

  return executor.transaction(async tx => {
    const lockedRes = await tx.query<{
      id: string
      render_id: string
      reason: string | null
      decision: ReviewDecision
      scores: unknown
      notes: string | null
      reviewer_id: string | null
      created_at: string | Date
      decided_at: string | Date | null
    }>(
      `select id, render_id, reason, decision, scores, notes, reviewer_id, created_at, decided_at
       from public.moderation_reviews
       where id = $1::uuid
       for update`,
      [input.reviewId],
    )

    const existing = lockedRes.rows[0]
    if (!existing) {
      throw new ReviewApiError(404, 'REVIEW_NOT_FOUND', `Review ${input.reviewId} not found`)
    }

    const metaRes = await tx.query<{
      short_id: string | null
      render_status: string | null
      scene_slug: string | null
      scene_title: string | null
    }>(
      `select r.short_id,
              r.status as render_status,
              s.slug as scene_slug,
              s.title as scene_title
       from public.renders r
       left join public.scenes s on s.id = r.scene_id
       where r.id = $1::uuid
       limit 1`,
      [existing.render_id],
    )
    const meta = metaRes.rows[0] ?? {
      short_id: null,
      render_status: null,
      scene_slug: null,
      scene_title: null,
    }

    const existingScores = toRecord(existing.scores)

    if (existing.decision !== 'pending') {
      if (existing.decision === input.decision) {
        const item = mapReviewRow({ ...existing, ...meta })
        return {
          ...item,
          weightedScore: extractStoredWeightedScore(existingScores),
          replayed: true,
        }
      }
      throw new ReviewApiError(
        409,
        'REVIEW_ALREADY_DECIDED',
        `Review ${input.reviewId} was already ${existing.decision}`,
      )
    }

    const needsScores = reviewNeedsScores(existingScores)
    const providedAxes: Partial<Record<AxisKey, number>> = {}
    for (const key of AXIS_KEYS) {
      const value = input[key]
      if (value !== undefined) {
        if (!isValidAxisValue(value)) {
          throw new ReviewApiError(400, 'REVIEW_AXES_INVALID', `${key} score must be a finite number between 0 and 100`)
        }
        providedAxes[key] = value
      }
    }

    let weightedScore: number | null = null
    if (needsScores) {
      for (const key of AXIS_KEYS) {
        if (providedAxes[key] === undefined) {
          throw new ReviewApiError(
            400,
            'REVIEW_AXES_INVALID',
            'All five quality axes (character, motion, temporal, scene, lighting) are required for scored reviews',
          )
        }
      }
      weightedScore = Number(
        computeWeightedReviewScore({
          character: providedAxes.character!,
          motion: providedAxes.motion!,
          temporal: providedAxes.temporal!,
          scene: providedAxes.scene!,
          lighting: providedAxes.lighting!,
        }).toFixed(4),
      )
      if (input.decision === 'approved' && weightedScore < 85) {
        throw new ReviewApiError(
          422,
          'REVIEW_SCORE_BELOW_THRESHOLD',
          `Refusing approval: weighted score ${weightedScore.toFixed(2)} is below the required 85.00 threshold`,
        )
      }
    } else if (AXIS_KEYS.every(key => providedAxes[key] !== undefined)) {
      weightedScore = Number(
        computeWeightedReviewScore({
          character: providedAxes.character!,
          motion: providedAxes.motion!,
          temporal: providedAxes.temporal!,
          scene: providedAxes.scene!,
          lighting: providedAxes.lighting!,
        }).toFixed(4),
      )
    }

    const hasAxisPatch = Object.keys(providedAxes).length > 0
    const updatedRes = await tx.query<{
      id: string
      render_id: string
      reason: string | null
      decision: ReviewDecision
      scores: unknown
      notes: string | null
      reviewer_id: string | null
      created_at: string | Date
      decided_at: string | Date | null
    }>(
      `update public.moderation_reviews
       set decision = $2,
           decided_at = $3::timestamptz,
           scores = case when $4::boolean then coalesce(scores, '{}'::jsonb) || ($5::text)::jsonb else scores end,
           reviewer_id = coalesce($6::uuid, reviewer_id),
           notes = coalesce($7, notes)
       where id = $1::uuid
       returning id, render_id, reason, decision, scores, notes, reviewer_id, created_at, decided_at`,
      [
        existing.id,
        input.decision,
        nowIso,
        hasAxisPatch,
        JSON.stringify(providedAxes),
        input.reviewerId ?? null,
        normalizedNotes,
      ],
    )

    const updated = updatedRes.rows[0]
    const item = mapReviewRow({ ...updated, ...meta })
    return {
      ...item,
      weightedScore: weightedScore ?? extractStoredWeightedScore(item.scores),
      replayed: false,
    }
  })
}

export async function submitQualityReview(
  executor: SqlExecutor,
  rawInput: unknown,
): Promise<ReviewSubmissionResult> {
  const input = reviewSubmissionSchema.parse(rawInput)
  const axes = {
    character: input.character,
    motion: input.motion,
    temporal: input.temporal,
    scene: input.scene,
    lighting: input.lighting,
  }
  const weightedScore = computeWeightedReviewScore(axes)

  if (input.decision === 'approved' && weightedScore < 85) {
    throw new Error(
      `Refusing approval: weighted score ${weightedScore.toFixed(2)} is below the required 85.00 threshold.`,
    )
  }

  return executor.transaction(async tx => {
    const pendingRes = await tx.query<{
      id: string
      render_id: string
      asset_key: string
      job_id: string
    }>(
      `select id, render_id, scores->>'assetKey' as asset_key, scores->>'jobId' as job_id
       from public.moderation_reviews
       where render_id = $1
         and decision = 'pending'
         and scores ? 'assetKey'
         and scores ? 'jobId'
       order by created_at desc
       limit 1
       for update`,
      [input.renderId],
    )

    const pending = pendingRes.rows[0]
    if (!pending) {
      throw new Error(`No pending quality review row (with assetKey and jobId) found for render ${input.renderId}.`)
    }

    const updatedRes = await tx.query<{
      id: string
      render_id: string
      decision: 'approved' | 'rejected'
      reviewer_id: string | null
      notes: string | null
      decided_at: string | Date
    }>(
      `update public.moderation_reviews
       set decision = $2,
           decided_at = now(),
           scores = coalesce(scores, '{}'::jsonb) || ($3::text)::jsonb,
           reviewer_id = coalesce($4::uuid, reviewer_id),
           notes = coalesce($5, notes)
       where id = $1
       returning id, render_id, decision, reviewer_id, notes, decided_at`,
      [
        pending.id,
        input.decision,
        JSON.stringify(axes),
        input.reviewerId ?? null,
        input.notes ?? null,
      ],
    )
    const row = updatedRes.rows[0]
    return {
      id: row.id,
      renderId: row.render_id,
      assetKey: pending.asset_key,
      jobId: pending.job_id,
      decision: row.decision,
      weightedScore: Number(weightedScore.toFixed(4)),
      scores: axes,
      reviewerId: row.reviewer_id ?? null,
      notes: row.notes ?? null,
      decidedAt: row.decided_at instanceof Date ? row.decided_at.toISOString() : String(row.decided_at),
    }
  })
}
