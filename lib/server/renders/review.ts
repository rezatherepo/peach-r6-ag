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
