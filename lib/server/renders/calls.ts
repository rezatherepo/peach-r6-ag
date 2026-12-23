import { createHash } from 'node:crypto'
import type { Transport } from '@/lib/providers/hybrid'
import type { SqlQueryClient } from '@/lib/server/ledger'

type Call = {
  renderId: string; shot: number; take: number; seconds: number; loras: string[]
  provider: string; model: string; label: string; payload: unknown
}

export async function reserveCall(db: SqlQueryClient, key: string, call: Call) {
  const hash = createHash('sha256').update(JSON.stringify(call)).digest('hex')
  const result = await db.query(
    `insert into public.provider_calls
      (idempotency_key, render_id, shot, take, provider, endpoint, content_label, seconds, loras, request_hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,($9::text)::jsonb,$10)
     on conflict do nothing returning idempotency_key`,
    [key, call.renderId, call.shot, call.take, call.provider, call.model, call.label,
      call.seconds, JSON.stringify(call.loras), hash],
  )
  return result.rows.length === 1
}

export async function settleCall(db: SqlQueryClient, key: string, status: 'success' | 'refused' | 'failed',
  cost?: number, rawAsset?: string, chargedRefusal = false) {
  if (rawAsset && /[:?#]/.test(rawAsset)) throw Error('Expected private object key')
  await db.query(
    `update public.provider_calls set status=$2, cost_usd=$3, raw_asset=$4, charged_refusal=$5,
      latency_ms=greatest(0, extract(epoch from clock_timestamp()-started_at)*1000)::bigint
     where idempotency_key=$1 and status='pending'`, [key, status, cost ?? null, rawAsset ?? null, chargedRefusal])
}

export function metered(db: SqlQueryClient, send: Transport): Transport {
  return async (endpoint, request, key) => {
    const reserved = await reserveCall(db, key, { ...request, provider: endpoint.provider,
      model: endpoint.model, label: endpoint.content_label, payload: request.assetKey })
    if (!reserved) throw Error('Reconcile existing submission')
    const result = await send(endpoint, request, key)
    await settleCall(db, key, result.status, result.costUsd, result.status === 'success' ? result.rawAsset : undefined,
      result.status === 'failed' && result.chargedRefusal === true)
    return result
  }
}

// Include wasted spend. Unknown costs and an empty denominator are not zero.
export async function costPerAcceptedClip(db: SqlQueryClient) {
  const result = await db.query<{ usd: string | null }>(
    `select case when count(*)=count(c.cost_usd) then
       sum(c.cost_usd) / nullif(count(distinct r.id) filter (where r.status='ready'),0)
     end as usd from public.provider_calls c join public.renders r on r.id=c.render_id`)
  return result.rows[0].usd === null ? null : Number(result.rows[0].usd)
}
