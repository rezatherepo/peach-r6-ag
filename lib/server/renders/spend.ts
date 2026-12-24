import 'server-only'

import type { SqlExecutor } from '@/lib/server/ledger'

export type SpendProviderBreakdown = {
  provider: string
  totalCalls: number
  successCalls: number
  failedCalls: number
  pendingCalls: number
  refusedCalls: number
  unpricedCalls: number
  spendUsd: number
  chargedRefusalUsd: number
  avgLatencyMs: number | null
}

export type SpendEndpointBreakdown = {
  provider: string
  endpoint: string
  totalCalls: number
  successCalls: number
  failedCalls: number
  pendingCalls: number
  refusedCalls: number
  spendUsd: number
  chargedRefusalUsd: number
  avgLatencyMs: number | null
}

export type SpendStatusBreakdown = {
  status: string
  callCount: number
  spendUsd: number
}

export type SpendDailyPoint = {
  day: string
  callCount: number
  spendUsd: number
  failedSpendUsd: number
  acceptedClips: number
}

export type SpendRecentRender = {
  renderId: string
  shortId: string | null
  status: string
  sceneSlug: string | null
  quality: string
  durationSeconds: number | null
  callCount: number
  spendUsd: number
  unpricedCalls: number
  createdAt: string
}

export type SpendRecentCall = {
  idempotencyKey: string
  renderId: string
  shortId: string | null
  renderStatus: string | null
  provider: string
  endpoint: string
  shot: number
  take: number
  seconds: number
  status: string
  costUsd: number | null
  authorizedUsd: number | null
  chargedRefusal: boolean
  invoiceRef: string | null
  externalId: string | null
  latencyMs: number | null
  startedAt: string
}

export type SpendDashboardReport = {
  generatedAt: string
  windowDays: number
  summary: {
    totalCalls: number
    mockCalls: number
    successCalls: number
    failedCalls: number
    pendingCalls: number
    refusedCalls: number
    unpricedCalls: number
    reconciledCalls: number
    unreconciledCalls: number
    totalSpendUsd: number
    failedSpendUsd: number
    chargedRefusalUsd: number
    chargedRefusalCount: number
    failureWasteRatio: number | null
    acceptedRenderCount: number
    totalRenderCount: number
    costPerAcceptedClipUsd: number | null
    knownCostPerAcceptedClipUsd: number | null
  }
  budget: {
    benchmarkCapUsd: number | null
    swapReserveUsd: number | null
    priorSpendUsd: number
    recordedLiveSpendUsd: number
    remainingCapUsd: number | null
    utilizationPct: number | null
  }
  byProvider: SpendProviderBreakdown[]
  byEndpoint: SpendEndpointBreakdown[]
  byStatus: SpendStatusBreakdown[]
  daily: SpendDailyPoint[]
  recentRenders: SpendRecentRender[]
  recentCalls: SpendRecentCall[]
}

function roundUsd(value: number): number {
  return Number(value.toFixed(6))
}

function toNum(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function toOptionalNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function readEnvUsd(key: string): number | null {
  const raw = process.env[key]?.trim()
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export async function getSpendDashboard(
  executor: SqlExecutor,
  options: { days?: number; recentLimit?: number } = {},
): Promise<SpendDashboardReport> {
  const days = Math.min(365, Math.max(1, Math.floor(options.days ?? 30)))
  const recentLimit = Math.min(200, Math.max(1, Math.floor(options.recentLimit ?? 50)))

  const [summaryRes, byProviderRes, byEndpointRes, byStatusRes, dailyRes, recentRendersRes, recentCallsRes] =
    await Promise.all([
      executor.query<{
        total_calls: string | number
        mock_calls: string | number
        success_calls: string | number
        failed_calls: string | number
        pending_calls: string | number
        refused_calls: string | number
        unpriced_calls: string | number
        reconciled_calls: string | number
        unreconciled_calls: string | number
        total_spend_usd: string | number
        failed_spend_usd: string | number
        charged_refusal_usd: string | number
        charged_refusal_count: string | number
        accepted_render_count: string | number
        total_render_count: string | number
      }>(
        `select
           count(*) filter (where c.provider <> 'mock')::int as total_calls,
           count(*) filter (where c.provider = 'mock')::int as mock_calls,
           count(*) filter (where c.provider <> 'mock' and c.status = 'success')::int as success_calls,
           count(*) filter (where c.provider <> 'mock' and c.status = 'failed')::int as failed_calls,
           count(*) filter (where c.provider <> 'mock' and c.status = 'pending')::int as pending_calls,
           count(*) filter (where c.provider <> 'mock' and c.status = 'refused')::int as refused_calls,
           count(*) filter (where c.provider <> 'mock' and c.cost_usd is null)::int as unpriced_calls,
           count(*) filter (where c.provider <> 'mock' and c.invoice_ref is not null)::int as reconciled_calls,
           count(*) filter (where c.provider <> 'mock' and c.invoice_ref is null)::int as unreconciled_calls,
           coalesce(sum(c.cost_usd) filter (where c.provider <> 'mock'), 0)::float8 as total_spend_usd,
           coalesce(sum(c.cost_usd) filter (
             where c.provider <> 'mock'
               and (c.status in ('failed', 'refused') or coalesce(r.status, '') <> 'ready')
           ), 0)::float8 as failed_spend_usd,
           coalesce(sum(c.cost_usd) filter (where c.provider <> 'mock' and c.charged_refusal = true), 0)::float8 as charged_refusal_usd,
           count(*) filter (where c.provider <> 'mock' and c.charged_refusal = true)::int as charged_refusal_count,
           count(distinct c.render_id) filter (where c.provider <> 'mock' and r.status = 'ready')::int as accepted_render_count,
           count(distinct c.render_id) filter (where c.provider <> 'mock')::int as total_render_count
         from public.provider_calls c
         left join public.renders r on r.id = c.render_id`,
      ),
      executor.query<{
        provider: string
        total_calls: string | number
        success_calls: string | number
        failed_calls: string | number
        pending_calls: string | number
        refused_calls: string | number
        unpriced_calls: string | number
        spend_usd: string | number
        charged_refusal_usd: string | number
        avg_latency_ms: string | number | null
      }>(
        `select
           c.provider,
           count(*)::int as total_calls,
           count(*) filter (where c.status = 'success')::int as success_calls,
           count(*) filter (where c.status = 'failed')::int as failed_calls,
           count(*) filter (where c.status = 'pending')::int as pending_calls,
           count(*) filter (where c.status = 'refused')::int as refused_calls,
           count(*) filter (where c.cost_usd is null)::int as unpriced_calls,
           coalesce(sum(c.cost_usd), 0)::float8 as spend_usd,
           coalesce(sum(c.cost_usd) filter (where c.charged_refusal = true), 0)::float8 as charged_refusal_usd,
           round(avg(c.latency_ms))::float8 as avg_latency_ms
         from public.provider_calls c
         group by c.provider
         order by spend_usd desc, total_calls desc, c.provider asc`,
      ),
      executor.query<{
        provider: string
        endpoint: string
        total_calls: string | number
        success_calls: string | number
        failed_calls: string | number
        pending_calls: string | number
        refused_calls: string | number
        spend_usd: string | number
        charged_refusal_usd: string | number
        avg_latency_ms: string | number | null
      }>(
        `select
           c.provider,
           c.endpoint,
           count(*)::int as total_calls,
           count(*) filter (where c.status = 'success')::int as success_calls,
           count(*) filter (where c.status = 'failed')::int as failed_calls,
           count(*) filter (where c.status = 'pending')::int as pending_calls,
           count(*) filter (where c.status = 'refused')::int as refused_calls,
           coalesce(sum(c.cost_usd), 0)::float8 as spend_usd,
           coalesce(sum(c.cost_usd) filter (where c.charged_refusal = true), 0)::float8 as charged_refusal_usd,
           round(avg(c.latency_ms))::float8 as avg_latency_ms
         from public.provider_calls c
         group by c.provider, c.endpoint
         order by spend_usd desc, total_calls desc, c.provider asc, c.endpoint asc`,
      ),
      executor.query<{
        status: string
        call_count: string | number
        spend_usd: string | number
      }>(
        `select
           c.status,
           count(*)::int as call_count,
           coalesce(sum(c.cost_usd), 0)::float8 as spend_usd
         from public.provider_calls c
         where c.provider <> 'mock'
         group by c.status
         order by call_count desc, c.status asc`,
      ),
      executor.query<{
        day: string
        call_count: string | number
        spend_usd: string | number
        failed_spend_usd: string | number
        accepted_clips: string | number
      }>(
        `select
           to_char(c.started_at at time zone 'UTC', 'YYYY-MM-DD') as day,
           count(*)::int as call_count,
           coalesce(sum(c.cost_usd), 0)::float8 as spend_usd,
           coalesce(sum(c.cost_usd) filter (
             where c.status in ('failed', 'refused') or coalesce(r.status, '') <> 'ready'
           ), 0)::float8 as failed_spend_usd,
           count(distinct c.render_id) filter (where r.status = 'ready')::int as accepted_clips
         from public.provider_calls c
         left join public.renders r on r.id = c.render_id
         where c.provider <> 'mock'
           and c.started_at >= now() - ($1::int * interval '1 day')
         group by 1
         order by 1 desc`,
        [days],
      ),
      executor.query<{
        render_id: string
        short_id: string | null
        status: string
        scene_slug: string | null
        quality: string
        duration_seconds: number | null
        call_count: string | number
        spend_usd: string | number
        unpriced_calls: string | number
        created_at: string | Date
      }>(
        `select
           r.id as render_id,
           r.short_id,
           r.status,
           s.slug as scene_slug,
           r.quality,
           r.duration_seconds,
           count(c.idempotency_key)::int as call_count,
           coalesce(sum(c.cost_usd), 0)::float8 as spend_usd,
           count(*) filter (where c.cost_usd is null)::int as unpriced_calls,
           r.created_at
         from public.renders r
         join public.provider_calls c on c.render_id = r.id
         left join public.scenes s on s.id = r.scene_id
         where c.provider <> 'mock'
         group by r.id, r.short_id, r.status, s.slug, r.quality, r.duration_seconds, r.created_at
         order by r.created_at desc
         limit 20`,
      ),
      executor.query<{
        idempotency_key: string
        render_id: string
        short_id: string | null
        render_status: string | null
        provider: string
        endpoint: string
        shot: number
        take: number
        seconds: number
        status: string
        cost_usd: string | number | null
        authorized_usd: string | number | null
        charged_refusal: boolean
        invoice_ref: string | null
        external_id: string | null
        latency_ms: string | number | null
        started_at: string | Date
      }>(
        `select
           c.idempotency_key,
           c.render_id,
           r.short_id,
           r.status as render_status,
           c.provider,
           c.endpoint,
           c.shot,
           c.take,
           c.seconds,
           c.status,
           c.cost_usd,
           c.authorized_usd,
           c.charged_refusal,
           c.invoice_ref,
           c.external_id,
           c.latency_ms,
           c.started_at
         from public.provider_calls c
         left join public.renders r on r.id = c.render_id
         order by c.started_at desc
         limit $1`,
        [recentLimit],
      ),
    ])

  const s = summaryRes.rows[0]
  const totalSpendUsd = roundUsd(toNum(s?.total_spend_usd))
  const failedSpendUsd = roundUsd(toNum(s?.failed_spend_usd))
  const chargedRefusalUsd = roundUsd(toNum(s?.charged_refusal_usd))
  const unpricedCalls = toNum(s?.unpriced_calls)
  const acceptedRenderCount = toNum(s?.accepted_render_count)
  const knownCostPerAcceptedClipUsd =
    acceptedRenderCount > 0 ? roundUsd(totalSpendUsd / acceptedRenderCount) : null
  const costPerAcceptedClipUsd =
    unpricedCalls === 0 && acceptedRenderCount > 0
      ? roundUsd(totalSpendUsd / acceptedRenderCount)
      : null
  const failureWasteRatio =
    totalSpendUsd > 0 ? Number((failedSpendUsd / totalSpendUsd).toFixed(4)) : null

  const benchmarkCapUsd = readEnvUsd('PEACH_BENCHMARK_USD')
  const swapReserveUsd = readEnvUsd('PEACH_SWAP_RESERVE_USD')
  const priorSpendUsd = readEnvUsd('PEACH_BENCHMARK_PRIOR_USD') ?? 0
  const remainingCapUsd =
    benchmarkCapUsd !== null ? roundUsd(Math.max(0, benchmarkCapUsd - totalSpendUsd)) : null
  const utilizationPct =
    benchmarkCapUsd !== null && benchmarkCapUsd > 0
      ? Number(((totalSpendUsd / benchmarkCapUsd) * 100).toFixed(2))
      : null

  return {
    generatedAt: new Date().toISOString(),
    windowDays: days,
    summary: {
      totalCalls: toNum(s?.total_calls),
      mockCalls: toNum(s?.mock_calls),
      successCalls: toNum(s?.success_calls),
      failedCalls: toNum(s?.failed_calls),
      pendingCalls: toNum(s?.pending_calls),
      refusedCalls: toNum(s?.refused_calls),
      unpricedCalls,
      reconciledCalls: toNum(s?.reconciled_calls),
      unreconciledCalls: toNum(s?.unreconciled_calls),
      totalSpendUsd,
      failedSpendUsd,
      chargedRefusalUsd,
      chargedRefusalCount: toNum(s?.charged_refusal_count),
      failureWasteRatio,
      acceptedRenderCount,
      totalRenderCount: toNum(s?.total_render_count),
      costPerAcceptedClipUsd,
      knownCostPerAcceptedClipUsd,
    },
    budget: {
      benchmarkCapUsd,
      swapReserveUsd,
      priorSpendUsd,
      recordedLiveSpendUsd: totalSpendUsd,
      remainingCapUsd,
      utilizationPct,
    },
    byProvider: byProviderRes.rows.map(row => ({
      provider: row.provider,
      totalCalls: toNum(row.total_calls),
      successCalls: toNum(row.success_calls),
      failedCalls: toNum(row.failed_calls),
      pendingCalls: toNum(row.pending_calls),
      refusedCalls: toNum(row.refused_calls),
      unpricedCalls: toNum(row.unpriced_calls),
      spendUsd: roundUsd(toNum(row.spend_usd)),
      chargedRefusalUsd: roundUsd(toNum(row.charged_refusal_usd)),
      avgLatencyMs: toOptionalNum(row.avg_latency_ms),
    })),
    byEndpoint: byEndpointRes.rows.map(row => ({
      provider: row.provider,
      endpoint: row.endpoint,
      totalCalls: toNum(row.total_calls),
      successCalls: toNum(row.success_calls),
      failedCalls: toNum(row.failed_calls),
      pendingCalls: toNum(row.pending_calls),
      refusedCalls: toNum(row.refused_calls),
      spendUsd: roundUsd(toNum(row.spend_usd)),
      chargedRefusalUsd: roundUsd(toNum(row.charged_refusal_usd)),
      avgLatencyMs: toOptionalNum(row.avg_latency_ms),
    })),
    byStatus: byStatusRes.rows.map(row => ({
      status: row.status,
      callCount: toNum(row.call_count),
      spendUsd: roundUsd(toNum(row.spend_usd)),
    })),
    daily: dailyRes.rows.map(row => ({
      day: row.day,
      callCount: toNum(row.call_count),
      spendUsd: roundUsd(toNum(row.spend_usd)),
      failedSpendUsd: roundUsd(toNum(row.failed_spend_usd)),
      acceptedClips: toNum(row.accepted_clips),
    })),
    recentRenders: recentRendersRes.rows.map(row => ({
      renderId: row.render_id,
      shortId: row.short_id ?? null,
      status: row.status,
      sceneSlug: row.scene_slug ?? null,
      quality: row.quality,
      durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
      callCount: toNum(row.call_count),
      spendUsd: roundUsd(toNum(row.spend_usd)),
      unpricedCalls: toNum(row.unpriced_calls),
      createdAt: toIso(row.created_at),
    })),
    recentCalls: recentCallsRes.rows.map(row => ({
      idempotencyKey: row.idempotency_key,
      renderId: row.render_id,
      shortId: row.short_id ?? null,
      renderStatus: row.render_status ?? null,
      provider: row.provider,
      endpoint: row.endpoint,
      shot: Number(row.shot),
      take: Number(row.take),
      seconds: Number(row.seconds),
      status: row.status,
      costUsd: toOptionalNum(row.cost_usd),
      authorizedUsd: toOptionalNum(row.authorized_usd),
      chargedRefusal: Boolean(row.charged_refusal),
      invoiceRef: row.invoice_ref ?? null,
      externalId: row.external_id ?? null,
      latencyMs: toOptionalNum(row.latency_ms),
      startedAt: toIso(row.started_at),
    })),
  }
}
