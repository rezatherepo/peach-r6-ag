import { z } from 'zod'
import { measurements } from './quality'
import type { SqlQueryClient } from '@/lib/server/ledger'

// Ten diagnostic observations, plus worst cases over every decoded frame.
// No photos, embeddings, object URLs, user IDs or raw model outputs in this report.
export function sampleBenchmark(input: unknown) {
  const slots = measurements.parse(input)
  if (slots.length !== 1 || slots[0].length !== 193 || slots[0].some((f, i) => f.index !== i)) {
    throw Error('Expected one complete 193-frame slot')
  }
  const frames = slots[0]
  return {
    sampled: Array.from({ length: 10 }, (_, i) => frames[Math.round(i * (frames.length - 1) / 9)]),
    worst: {
      similarity: Math.min(...frames.map(f => f.arcfaceCosine)),
      margin: Math.min(...frames.map(f => f.arcfaceCosine - f.runnerUpCosine)),
      flicker: Math.max(...frames.map(f => f.flicker)),
      jitter: Math.max(...frames.map(f => f.jitter)),
      expressionRetention: Math.min(...frames.map(f => f.expressionRetention)),
      seam: Math.max(...frames.map(f => f.seam)),
      skinDelta: Math.max(...frames.map(f => f.skinDelta)),
    },
  }
}

export async function benchmarkSummary(db: SqlQueryClient, ids: string[]) {
  const unique = [...new Set(z.array(z.string().uuid()).min(1).parse(ids))]
  const params = unique.map((_, i) => '$' + (i + 1)).join(',')
  const { rows } = await db.query<{ render_id: string; status: string; provider: string; endpoint: string;
    usd: string | null; evidence: unknown; state: string; reconciled: boolean; charged_refusal: boolean }>(
    `select r.id render_id,r.status,c.provider,c.endpoint,c.cost_usd usd,c.invoice_ref is not null reconciled,c.charged_refusal,c.benchmark_frames evidence,c.status state
     from public.renders r join public.provider_calls c on c.render_id=r.id
     where r.id in (${params}) and r.duration_seconds=8 order by c.started_at`, unique)
  if (new Set(rows.map(r => r.render_id)).size !== unique.length || rows.some(r => r.provider === 'mock')) {
    throw Error('Expected only live eight-second benchmark IDs')
  }
  const accepted = unique.filter(id => rows.some(r => r.render_id === id && r.status === 'ready' && r.evidence)).length
  const unsettled = rows.filter(r => r.usd === null || r.state === 'pending').length
  const micros = rows.reduce((sum, r) => sum + Math.round(Number(r.usd) * 1e6), 0)
  const finished = rows.every(r => ['ready', 'failed', 'canceled'].includes(r.status))
  const unreconciled = rows.filter(r => !r.reconciled).length
  return { accepted, unsettled, unreconciled, qaValidation: 'provisional, unvalidated', knownUsd: micros / 1e6,
    costPerAcceptedClipUsd: accepted && !unsettled && !unreconciled && finished ? micros / 1e6 / accepted : null,
    calls: rows.map(({ provider, endpoint, usd, state, evidence, reconciled, charged_refusal }) => ({
      provider, endpoint, settledUsd: usd, chargedRefusal: charged_refusal, reconciled, state, evidence,
    })) }
}
