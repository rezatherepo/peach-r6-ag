'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react'
import { Footer, Navbar } from '@/components/peach-ui'
import { SignInRequired } from '@/components/sign-in-required'
import { useUser } from '@/lib/user-context'
import type { SpendDashboardReport } from '@/lib/server/renders/spend'

function formatUsd(value: number | null, digits = 4): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(digits)}`
}

function formatPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—'
  return `${(ratio * 100).toFixed(1)}%`
}

function formatLatency(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

export default function AdminSpendPage() {
  const { mode, role, signedIn } = useUser()
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [report, setReport] = useState<SpendDashboardReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [forbidden, setForbidden] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isStaff = role === 'operator' || role === 'admin'

  const loadSpend = useCallback(async () => {
    if (mode !== 'supabase' || !signedIn || !isStaff) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/spend?days=${days}&limit=50`, { cache: 'no-store' })
      if (res.status === 403) {
        setForbidden(true)
        setLoading(false)
        return
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        setError(body.error ?? `Failed to load spend telemetry (${res.status})`)
        setLoading(false)
        return
      }
      const data = (await res.json()) as SpendDashboardReport
      setForbidden(false)
      setError(null)
      setReport(data)
    } catch {
      setError('Network error while loading spend dashboard.')
    } finally {
      setLoading(false)
    }
  }, [days, isStaff, mode, signedIn])

  useEffect(() => {
    void loadSpend()
  }, [loadSpend])

  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to continue"
        note="Sign in with an operator account to inspect provider spend and unit economics."
      />
    )
  }

  if (!isStaff || forbidden) {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Operators only</h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              Provider spend and accepted-clip economics are limited to Peach Studio operators.
            </p>
            <Link
              href="/library"
              className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
            >
              Back to Library
            </Link>
          </div>
        </section>
        <Footer />
      </main>
    )
  }

  const summary = report?.summary
  const budget = report?.budget

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1360px] px-5 pb-16 pt-28 md:px-8 md:pt-32">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
          <div>
            <Link
              href="/admin"
              className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Operator console
            </Link>
            <h1 className="mt-1 text-balance text-3xl font-semibold tracking-tight text-foreground">
              Spend &amp; unit economics
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Live provider spend, accepted-clip cost, refusal waste, and invoice reconciliation.
            </p>
          </div>

          {mode === 'supabase' && (
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Spend time window" className="inline-flex rounded-full border border-border bg-card p-1">
                {([7, 30, 90] as const).map(windowDays => (
                  <button
                    key={windowDays}
                    type="button"
                    role="tab"
                    aria-selected={days === windowDays}
                    onClick={() => setDays(windowDays)}
                    className={`min-h-11 rounded-full px-4 text-sm tabular-nums ${
                      days === windowDays
                        ? 'bg-primary font-medium text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {windowDays}d
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void loadSpend()}
                className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:bg-muted"
              >
                <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </button>
            </div>
          )}
        </header>

        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {error}
          </div>
        )}

        {mode !== 'supabase' ? (
          <section className="mt-8 rounded-2xl border border-border bg-card p-8">
            <h2 className="text-lg font-semibold">Demo mode active</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              Provider spend telemetry reads metered call history from Postgres when Supabase mode is active.
            </p>
            <Link
              href="/admin"
              className="mt-5 inline-flex min-h-11 items-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
            >
              Return to operator console
            </Link>
          </section>
        ) : loading && !report ? (
          <p className="mt-8 text-sm text-muted-foreground">Loading spend metrics…</p>
        ) : report && summary && budget ? (
          <div className="mt-6 space-y-8">
            {/* Unit economics strip */}
            <section aria-label="Unit economics summary" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-border bg-card p-5">
                <p className="text-sm text-muted-foreground">Total live spend</p>
                <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
                  {formatUsd(summary.totalSpendUsd)}
                </p>
                <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                  {summary.totalCalls} live calls ({summary.reconciledCalls} invoiced, {summary.unreconciledCalls}{' '}
                  unreconciled)
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-5">
                <p className="text-sm text-muted-foreground">Cost per accepted clip</p>
                <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
                  {summary.costPerAcceptedClipUsd !== null
                    ? formatUsd(summary.costPerAcceptedClipUsd)
                    : summary.knownCostPerAcceptedClipUsd !== null
                      ? `${formatUsd(summary.knownCostPerAcceptedClipUsd)}*`
                      : '—'}
                </p>
                <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                  {summary.acceptedRenderCount} accepted of {summary.totalRenderCount} live renders
                  {summary.unpricedCalls > 0 ? ` · *${summary.unpricedCalls} unpriced call(s)` : ''}
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-5">
                <p className="text-sm text-muted-foreground">Failure &amp; refusal waste</p>
                <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
                  {formatPct(summary.failureWasteRatio)}
                </p>
                <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                  {formatUsd(summary.failedSpendUsd)} non-accepted · {formatUsd(summary.chargedRefusalUsd)} charged
                  refusals ({summary.chargedRefusalCount})
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-5">
                <p className="text-sm text-muted-foreground">Configured budget cap</p>
                <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
                  {budget.benchmarkCapUsd !== null ? formatUsd(budget.benchmarkCapUsd, 2) : 'Unset'}
                </p>
                {budget.benchmarkCapUsd !== null ? (
                  <>
                    <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={`h-full rounded-full ${
                          (budget.utilizationPct ?? 0) >= 85 ? 'bg-destructive' : 'bg-primary'
                        }`}
                        style={{ width: `${Math.min(100, budget.utilizationPct ?? 0)}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                      {budget.utilizationPct?.toFixed(1)}% used · {formatUsd(budget.remainingCapUsd, 4)} remaining
                    </p>
                  </>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">Set PEACH_BENCHMARK_USD to track cap.</p>
                )}
              </div>
            </section>

            {/* Provider & Endpoint breakdown */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="overflow-hidden rounded-2xl border border-border bg-card">
                <div className="border-b border-border px-5 py-4">
                  <h2 className="text-base font-semibold text-foreground">By provider</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Mock calls are shown for visibility and excluded from live unit economics.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">Provider</th>
                        <th className="px-4 py-3 text-right font-medium">Calls</th>
                        <th className="px-4 py-3 text-right font-medium">Fail / Pend</th>
                        <th className="px-4 py-3 text-right font-medium">Avg latency</th>
                        <th className="px-4 py-3 text-right font-medium">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {report.byProvider.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                            No provider calls recorded yet.
                          </td>
                        </tr>
                      ) : (
                        report.byProvider.map(row => (
                          <tr key={row.provider}>
                            <td className="px-4 py-3 font-medium text-foreground">
                              {row.provider}
                              {row.provider === 'mock' && (
                                <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                                  non-billing
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-mono">{row.totalCalls}</td>
                            <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                              {row.failedCalls + row.refusedCalls} / {row.pendingCalls}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                              {formatLatency(row.avgLatencyMs)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-medium text-foreground">
                              {formatUsd(row.spendUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="overflow-hidden rounded-2xl border border-border bg-card">
                <div className="border-b border-border px-5 py-4">
                  <h2 className="text-base font-semibold text-foreground">By model / endpoint</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Grouped by provider and target endpoint or FaceFusion variant.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">Endpoint</th>
                        <th className="px-4 py-3 text-right font-medium">OK / Total</th>
                        <th className="px-4 py-3 text-right font-medium">Latency</th>
                        <th className="px-4 py-3 text-right font-medium">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {report.byEndpoint.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">
                            No endpoints recorded yet.
                          </td>
                        </tr>
                      ) : (
                        report.byEndpoint.map(row => (
                          <tr key={`${row.provider}:${row.endpoint}`}>
                            <td className="px-4 py-3">
                              <div className="font-mono text-xs text-foreground">{row.endpoint}</div>
                              <div className="text-xs text-muted-foreground">{row.provider}</div>
                            </td>
                            <td className="px-4 py-3 text-right font-mono">
                              {row.successCalls} / {row.totalCalls}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                              {formatLatency(row.avgLatencyMs)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-medium text-foreground">
                              {formatUsd(row.spendUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>

            {/* Daily breakdown & Recent renders */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="overflow-hidden rounded-2xl border border-border bg-card">
                <div className="border-b border-border px-5 py-4">
                  <h2 className="text-base font-semibold text-foreground">Daily live spend ({days}d)</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">UTC day</th>
                        <th className="px-4 py-3 text-right font-medium">Calls</th>
                        <th className="px-4 py-3 text-right font-medium">Accepted</th>
                        <th className="px-4 py-3 text-right font-medium">Waste</th>
                        <th className="px-4 py-3 text-right font-medium">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {report.daily.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                            No live spend in the last {days} days.
                          </td>
                        </tr>
                      ) : (
                        report.daily.map(row => (
                          <tr key={row.day}>
                            <td className="px-4 py-3 font-mono text-xs text-foreground">{row.day}</td>
                            <td className="px-4 py-3 text-right font-mono">{row.callCount}</td>
                            <td className="px-4 py-3 text-right font-mono text-success">{row.acceptedClips}</td>
                            <td className="px-4 py-3 text-right font-mono text-muted-foreground">
                              {formatUsd(row.failedSpendUsd)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-medium text-foreground">
                              {formatUsd(row.spendUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="overflow-hidden rounded-2xl border border-border bg-card">
                <div className="border-b border-border px-5 py-4">
                  <h2 className="text-base font-semibold text-foreground">Recent live renders</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">Render</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 text-right font-medium">Calls</th>
                        <th className="px-4 py-3 text-right font-medium">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {report.recentRenders.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">
                            No live renders recorded.
                          </td>
                        </tr>
                      ) : (
                        report.recentRenders.map(row => (
                          <tr key={row.renderId}>
                            <td className="px-4 py-3">
                              <Link
                                href={`/jobs/${row.renderId}`}
                                className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
                              >
                                {row.shortId ?? row.renderId.slice(0, 8)}
                                <ExternalLink className="size-3" aria-hidden="true" />
                              </Link>
                              <div className="text-xs text-muted-foreground">
                                {row.sceneSlug ?? 'freeform'} · {row.quality}
                                {row.durationSeconds ? ` · ${row.durationSeconds}s` : ''}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                  row.status === 'ready'
                                    ? 'bg-success-soft text-success-foreground'
                                    : row.status === 'failed'
                                      ? 'bg-destructive/10 text-destructive'
                                      : 'bg-warning-soft text-warning'
                                }`}
                              >
                                {row.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right font-mono">{row.callCount}</td>
                            <td className="px-4 py-3 text-right font-mono font-medium">
                              {formatUsd(row.spendUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>

            {/* Recent call ledger */}
            <section className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="border-b border-border px-5 py-4">
                <h2 className="text-base font-semibold text-foreground">Recent provider call ledger</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Latest {report.recentCalls.length} metered calls across all providers.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[880px] text-left text-sm">
                  <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium">Started</th>
                      <th className="px-4 py-3 font-medium">Render</th>
                      <th className="px-4 py-3 font-medium">Provider &amp; endpoint</th>
                      <th className="px-4 py-3 font-medium">Shot/Take</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 text-right font-medium">Latency</th>
                      <th className="px-4 py-3 text-right font-medium">Cost USD</th>
                      <th className="px-4 py-3 font-medium">Invoice ref</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {report.recentCalls.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-muted-foreground">
                          No provider calls recorded yet.
                        </td>
                      </tr>
                    ) : (
                      report.recentCalls.map(call => (
                        <tr key={call.idempotencyKey}>
                          <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                            {new Date(call.startedAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3">
                            <Link
                              href={`/jobs/${call.renderId}`}
                              className="font-mono text-xs text-primary hover:underline"
                            >
                              {call.shortId ?? call.renderId.slice(0, 8)}
                            </Link>
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-xs font-medium text-foreground">{call.provider}</div>
                            <div className="max-w-[240px] truncate font-mono text-xs text-muted-foreground" title={call.endpoint}>
                              {call.endpoint}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                            s{call.shot} · t{call.take}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                call.status === 'success'
                                  ? 'bg-success-soft text-success-foreground'
                                  : call.status === 'pending'
                                    ? 'bg-warning-soft text-warning'
                                    : 'bg-destructive/10 text-destructive'
                              }`}
                            >
                              {call.status}
                            </span>
                            {call.chargedRefusal && (
                              <span className="ml-1.5 rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
                                charged refusal
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs text-muted-foreground">
                            {formatLatency(call.latencyMs)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs font-medium text-foreground">
                            {formatUsd(call.costUsd, 6)}
                          </td>
                          <td className="max-w-[200px] truncate px-4 py-3 font-mono text-xs text-muted-foreground" title={call.invoiceRef ?? ''}>
                            {call.invoiceRef ?? 'pending'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : null}
      </div>
      <Footer />
    </main>
  )
}
