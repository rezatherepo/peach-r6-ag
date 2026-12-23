import type { SqlQueryClient } from '@/lib/server/ledger'
import { z } from 'zod'

const cosine = z.number().min(-1).max(1)
const magnitude = z.number().finite().nonnegative()
const frame = z.object({
  index: z.number().int().nonnegative(),
  referenceId: z.string().min(1),
  arcfaceCosine: cosine,
  runnerUpCosine: cosine,
  flicker: magnitude, jitter: magnitude, seam: magnitude, skinDelta: magnitude,
  expressionRetention: z.number().min(0).max(1),
})
const policy = z.object({
  similarity: cosine, margin: magnitude.positive(), flicker: magnitude, jitter: magnitude,
  seam: magnitude, skinDelta: magnitude, expressionRetention: z.number().positive().max(1),
})
const report = z.object({
  score: z.number().min(0).max(100),
  slots: z.array(z.array(frame)),
})

export type QualityPolicy = z.infer<typeof policy>
export type Review = {
  limits: QualityPolicy
  inspect: (key: string, references: string[], metrics: unknown, jobId: string) => Promise<unknown>
}
export function rejectReason(input: unknown, limits: QualityPolicy, references: string[], frames: number) {
  const parsed = report.safeParse(input)
  const p = policy.parse(limits)
  if (!parsed.success || !Number.isInteger(frames) || frames <= 0 || !references.length ||
    parsed.data.slots.length !== references.length) return 'coverage'
  for (const [slot, samples] of parsed.data.slots.entries()) {
    if (samples.length !== frames) return 'coverage'
    for (const [index, f] of samples.entries()) {
      if (f.index !== index || f.referenceId !== references[slot]) return 'coverage'
      if (f.arcfaceCosine <= p.similarity || f.arcfaceCosine - f.runnerUpCosine < p.margin) return 'identity'
      if (f.flicker > p.flicker || f.jitter > p.jitter) return 'motion'
      if (f.seam > p.seam || f.skinDelta > p.skinDelta) return 'boundary'
      if (f.expressionRetention < p.expressionRetention) return 'expression'
    }
  }
  return parsed.data.score < 85 ? 'score' : null
}

const dimension = z.number().min(0).max(100)
const dimensions = z.object({
  character: dimension, motion: dimension, temporal: dimension, scene: dimension, lighting: dimension,
})
export const measurements = z.array(z.array(frame.omit({ referenceId: true })))

// An independent trusted reviewer supplies the five normalized scores for this take.
// Never derive a passing quality score from the provider's average similarity.
export function configuredReview(db: SqlQueryClient, renderId: string, calibration: string, waitMs = 0): Review {
  const limits = policy.parse(JSON.parse(calibration))
  return {
    limits,
    async inspect(key, references, input, jobId) {
      const slots = measurements.parse(input).map((samples, i) =>
        samples.map(sample => ({ ...sample, referenceId: references[i] })))
      // A failed mandatory check cannot be rescued by the independent grade.
      const ungraded = { slots, score: 0 }
      if (rejectReason(ungraded, limits, references, slots[0]?.length ?? 0) !== 'score') return ungraded
      const deadline = Date.now() + waitMs
      const read = () => db.query<{ decision: string; scores: unknown }>(
        `select decision, scores from public.moderation_reviews
         where render_id=$1 and scores->>'assetKey'=$2 and scores->>'jobId'=$3
         order by created_at desc limit 1`, [renderId, key, jobId])
      let review = (await read()).rows[0]
      if (waitMs && !review) {
        await db.query(`insert into public.moderation_reviews (render_id, reason, scores)
          values ($1,'Hybrid quality review',($2::text)::jsonb)`, [renderId, JSON.stringify({ assetKey: key, jobId })])
      }
      while ((!review || review.decision === 'pending') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000))
        review = (await read()).rows[0]
      }
      if (review?.decision !== 'approved') throw Error('Independent review unavailable or rejected')
      const d = dimensions.parse(review.scores)
      const score = (30*d.character + 25*d.motion + 20*d.temporal + 15*d.scene + 10*d.lighting) / 100
      return { slots, score }
    },
  }
}
