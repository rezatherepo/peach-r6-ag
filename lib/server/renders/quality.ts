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
  inspect: (key: string, references: string[]) => Promise<unknown>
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
