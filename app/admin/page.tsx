'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleX,
  Clapperboard,
  DollarSign,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Video,
} from 'lucide-react'
import { Footer, Navbar, PeachIcon } from '@/components/peach-ui'
import { SignInRequired } from '@/components/sign-in-required'
import { readEvents } from '@/lib/analytics'
import { scenes } from '@/lib/data'
import { useRenders } from '@/lib/renders-context'
import { useUser } from '@/lib/user-context'

const demoSections = ['Overview', 'Scenes', 'Jobs', 'Events', 'Moderation', 'Settings'] as const

type OpsSummary = {
  pendingReviews: number
  recentPending: Array<{ id: string; renderId: string; shortId: string | null; reason: string | null; createdAt: string }>
  totalSpendUsd: number | null
  acceptedClips: number | null
  costPerAcceptedClipUsd: number | null
  budgetCapUsd: number | null
  consentTotal: number | null
  consentActive: number | null
  consentPendingPurge: number | null
}

function SupabaseStaffHub() {
  const [ops, setOps] = useState<OpsSummary>({
    pendingReviews: 0,
    recentPending: [],
    totalSpendUsd: null,
    acceptedClips: null,
    costPerAcceptedClipUsd: null,
    budgetCapUsd: null,
    consentTotal: null,
    consentActive: null,
    consentPendingPurge: null,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadHub = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [revRes, spendRes, consentRes] = await Promise.all([
        fetch('/api/admin/reviews?status=pending&limit=5', { cache: 'no-store' }),
        fetch('/api/admin/spend?days=30&limit=5', { cache: 'no-store' }),
        fetch('/api/admin/consent?limit=50', { cache: 'no-store' }),
      ])

      if (revRes.status === 403 || spendRes.status === 403 || consentRes.status === 403) {
        setError('Staff permissions are required to load live operator telemetry.')
        setLoading(false)
        return
      }

      const next: OpsSummary = {
        pendingReviews: 0,
        recentPending: [],
        totalSpendUsd: null,
        acceptedClips: null,
        costPerAcceptedClipUsd: null,
        budgetCapUsd: null,
        consentTotal: null,
        consentActive: null,
        consentPendingPurge: null,
      }

      if (revRes.ok) {
        const revJson = (await revRes.json()) as {
          count?: number
          reviews?: Array<{ id: string; renderId: string; shortId: string | null; reason: string | null; createdAt: string }>
        }
        next.pendingReviews = Number(revJson.count ?? revJson.reviews?.length ?? 0)
        next.recentPending = Array.isArray(revJson.reviews) ? revJson.reviews.slice(0, 5) : []
      }

      if (spendRes.ok) {
        const spendJson = (await spendRes.json()) as {
          summary?: {
            totalSpendUsd?: number
            acceptedRenderCount?: number
            costPerAcceptedClipUsd?: number | null
            knownCostPerAcceptedClipUsd?: number | null
          }
          budget?: { benchmarkCapUsd?: number | null }
        }
        next.totalSpendUsd = spendJson.summary?.totalSpendUsd ?? null
        next.acceptedClips = spendJson.summary?.acceptedRenderCount ?? null
        next.costPerAcceptedClipUsd =
          spendJson.summary?.costPerAcceptedClipUsd ?? spendJson.summary?.knownCostPerAcceptedClipUsd ?? null
        next.budgetCapUsd = spendJson.budget?.benchmarkCapUsd ?? null
      }

      if (consentRes.ok) {
        const consentJson = (await consentRes.json()) as {
          grants?: Array<{ lifecycleState?: string }>
        }
        const grants = Array.isArray(consentJson.grants) ? consentJson.grants : []
        next.consentTotal = grants.length
        next.consentActive = grants.filter(g => g.lifecycleState === 'active').length
        next.consentPendingPurge = grants.filter(g => g.lifecycleState === 'purge_due').length
      }

      setOps(next)
    } catch {
      setError('Unable to reach live operator endpoints.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadHub()
  }, [loadHub])

  return (
    <div className="mx-auto max-w-[1280px] px-5 pb-16 pt-28 md:px-8 md:pt-32">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Back to studio
          </Link>
          <h1 className="mt-1 text-balance text-3xl font-semibold tracking-tight text-foreground">Staff operations</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live Postgres and R2 controls for approval gates, provider unit economics, and consent compliance.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHub()}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:bg-muted"
        >
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh telemetry
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      <div className="mt-8 grid gap-5 lg:grid-cols-3">
        <Link
          href="/admin/reviews"
          className="group flex flex-col justify-between rounded-2xl border border-border bg-card p-6 hover:border-primary"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                <Check className="size-5" aria-hidden="true" />
              </span>
              <ArrowUpRight className="size-4 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-foreground">Approval queue</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              Review pending first-frame stills, prepared templates, and five-axis swapped video gates.
            </p>
          </div>
          <div className="mt-6 flex items-baseline justify-between border-t border-border pt-4">
            <span className="text-xs text-muted-foreground">Waiting now</span>
            <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
              {loading ? '—' : ops.pendingReviews}
            </span>
          </div>
        </Link>

        <Link
          href="/admin/spend"
          className="group flex flex-col justify-between rounded-2xl border border-border bg-card p-6 hover:border-primary"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                <DollarSign className="size-5" aria-hidden="true" />
              </span>
              <ArrowUpRight className="size-4 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-foreground">Spend &amp; profitability</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              Track SpicyAPI, Sogni, Wiro, and RunPod spend, refusal waste, and cost per accepted clip.
            </p>
          </div>
          <div className="mt-6 flex items-baseline justify-between border-t border-border pt-4">
            <span className="text-xs text-muted-foreground">
              {ops.acceptedClips !== null ? `${ops.acceptedClips} accepted clip(s)` : 'Live spend'}
            </span>
            <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
              {ops.totalSpendUsd !== null ? `$${ops.totalSpendUsd.toFixed(4)}` : '—'}
            </span>
          </div>
        </Link>

        <div className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                <ShieldCheck className="size-5" aria-hidden="true" />
              </span>
              <span className="rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success-foreground">
                Server-only API
              </span>
            </div>
            <h2 className="mt-4 text-lg font-semibold text-foreground">Consent &amp; retention</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              Manage verified adult consent grants via <code className="font-mono text-xs">/api/admin/consent</code> or{' '}
              <code className="font-mono text-xs">scripts/consent.ts</code>. Hourly purge removes expired private assets.
            </p>
          </div>
          <div className="mt-6 flex items-baseline justify-between border-t border-border pt-4 tabular-nums">
            <span className="text-xs text-muted-foreground">
              {ops.consentPendingPurge ? `${ops.consentPendingPurge} purge due` : 'Active grants'}
            </span>
            <span className="font-mono text-2xl font-semibold text-foreground">
              {ops.consentActive !== null ? `${ops.consentActive} / ${ops.consentTotal}` : '—'}
            </span>
          </div>
        </div>
      </div>

      <section className="mt-8 rounded-2xl border border-border bg-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">Oldest waiting approvals</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Pending gates have tight worker timeouts; open the review queue to inspect and score.
            </p>
          </div>
          <Link
            href="/admin/reviews"
            className="inline-flex min-h-11 items-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
          >
            Open approval queue
          </Link>
        </div>

        {ops.recentPending.length === 0 ? (
          <p className="mt-5 rounded-xl bg-muted/60 px-4 py-3 text-sm text-muted-foreground">
            No pending approvals right now.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-border">
            {ops.recentPending.map(item => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div>
                  <span className="font-mono text-xs font-semibold text-foreground">
                    {item.shortId ?? item.renderId.slice(0, 8)}
                  </span>
                  <span className="ml-3 text-foreground">{item.reason ?? 'Manual review'}</span>
                </div>
                <time className="font-mono text-xs text-muted-foreground">
                  {new Date(item.createdAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default function Admin() {
  const [section, setSection] = useState<(typeof demoSections)[number]>('Overview')
  const [events, setEvents] = useState<ReturnType<typeof readEvents>>([])
  const [toast, setToast] = useState('')
  const { mode, name, peaches, plan, role, signedIn, add } = useUser()
  const { renders, updateRender } = useRenders()
  useEffect(() => {
    if (mode === 'demo') setEvents(readEvents().reverse())
  }, [mode])

  const notify = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }
  const refund = (id: string, amount: number) => {
    const render = renders.find(item => item.id === id)
    if (!render || render.status !== 'failed' || render.refunded) return
    updateRender(id, { refunded: true })
    add(amount, `Refund for ${render.title}`)
    notify(`${amount.toLocaleString()} Peaches refunded`)
  }
  const restore = (id: string) => {
    updateRender(id, { status: 'processing', progress: 0 })
    notify('Render restored to the queue')
  }
  const approve = (id: string) => {
    updateRender(id, { status: 'ready', progress: 100 })
    notify('Render approved')
  }
  const reject = (id: string) => {
    updateRender(id, { status: 'failed', progress: 0, refunded: true })
    notify('Render rejected and refunded')
  }

  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to continue"
        note="Sign in with an operator account to access the operator console."
      />
    )
  }
  if (role !== 'operator' && role !== 'admin') {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Operators only</h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              This console is limited to Peach Studio operators.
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

  if (mode === 'supabase') {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <SupabaseStaffHub />
        <Footer />
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1280px] px-5 pb-16 pt-28 md:px-8 md:pt-32">
        <div className="flex flex-col gap-8 md:flex-row">
          <aside className="md:w-56 md:shrink-0">
            <p className="text-xs font-medium text-muted-foreground">Demo workspace</p>
            <nav aria-label="Operator sections" className="mt-3 flex gap-2 overflow-x-auto md:flex-col">
              {demoSections.map((label, index) => {
                const Icon = [Activity, Clapperboard, Video, Activity, RotateCcw, Settings2][index]
                return (
                  <button
                    key={label}
                    aria-pressed={section === label}
                    onClick={() => setSection(label)}
                    className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm ${
                      section === label ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    {label}
                  </button>
                )
              })}
            </nav>
            <div className="mt-5 space-y-1 border-t border-border pt-4">
              <Link href="/admin/reviews" className="flex min-h-11 items-center justify-between rounded-xl px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
                <span>Approval queue</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
              <Link href="/admin/spend" className="flex min-h-11 items-center justify-between rounded-xl px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
                <span>Spend dashboard</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
            </div>
            <Link href="/" className="mt-4 inline-flex min-h-11 items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back to studio
            </Link>
          </aside>
          <section className="min-w-0 flex-1">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs text-muted-foreground">Peach Studio · Demo operator console</p>
                <h1 className="mt-1 text-3xl font-semibold tracking-tight">{section}</h1>
              </div>
              <span className="rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground">Demo view</span>
            </div>
            {section === 'Overview' && (
              <div className="mt-7 grid gap-4 sm:grid-cols-3">
                {[
                  ['Active renders', String(renders.filter(item => item.status === 'processing').length)],
                  ['Scenes available', String(scenes.length)],
                  ['Peaches issued', '24,000'],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-2xl border border-border bg-card p-5">
                    <p className="text-sm text-muted-foreground">{label}</p>
                    <p className="mt-3 text-3xl font-semibold tabular-nums">{value}</p>
                  </div>
                ))}
              </div>
            )}
            {section === 'Scenes' && (
              <div className="mt-7 rounded-2xl border border-border bg-card p-5">
                <h2 className="font-medium">Scene library</h2>
                <p className="mt-1 text-sm text-muted-foreground">{scenes.length} scenes · all 16 categories represented.</p>
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  {scenes.slice(0, 8).map(scene => (
                    <div key={scene.id} className="flex items-center justify-between rounded-xl border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">{scene.title}</p>
                        <p className="text-xs text-muted-foreground">
                          {scene.durationSeconds}s · {scene.requiredPlan}
                        </p>
                      </div>
                      <span className="text-xs text-muted-foreground">{scene.isNew ? 'New' : 'Active'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {section === 'Jobs' && (
              <div className="mt-7 overflow-x-auto rounded-2xl border border-border bg-card">
                <div className="grid min-w-[900px] grid-cols-[1.3fr_.6fr_.7fr_.7fr_.8fr_.8fr_1fr] gap-3 border-b border-border p-4 text-xs font-medium text-muted-foreground">
                  <span>Render</span><span>Kind</span><span>Source</span><span>Owner</span><span>Status</span><span>Created</span><span>Action</span>
                </div>
                {renders.map(render => (
                  <div key={render.id} className="grid min-w-[900px] grid-cols-[1.3fr_.6fr_.7fr_.7fr_.8fr_.8fr_1fr] items-center gap-3 border-b border-border p-4 text-sm last:border-0">
                    <span>{render.title}</span>
                    <span className="capitalize">{render.kind}</span>
                    <span className="capitalize">{render.source}</span>
                    <span>{name}</span>
                    <span className="capitalize">{render.status}</span>
                    <time className="text-xs text-muted-foreground">{new Date(render.createdAt).toLocaleDateString()}</time>
                    {render.status === 'failed' ? (
                      <button
                        disabled={render.refunded}
                        onClick={() => refund(render.id, render.peachesCost)}
                        className="min-h-11 w-fit rounded-full border border-border px-3 py-2 text-xs hover:bg-muted disabled:opacity-50"
                      >
                        {render.refunded ? 'Refunded' : 'Refund'}
                      </button>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </div>
                ))}
              </div>
            )}
            {section === 'Events' && (
              <div className="mt-7 overflow-x-auto rounded-2xl border border-border bg-card">
                <div className="flex items-center justify-between gap-3 border-b border-border p-4">
                  <h2 className="font-medium">Analytics event buffer</h2>
                  <button onClick={() => setEvents(readEvents().reverse())} className="min-h-11 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted">
                    Refresh
                  </button>
                </div>
                <div className="grid min-w-[640px] grid-cols-[1fr_1.5fr_1fr] gap-3 border-b border-border px-4 py-3 text-xs font-medium text-muted-foreground">
                  <span>Event</span><span>Props</span><span>Time</span>
                </div>
                {events.length ? (
                  events.map((event, index) => (
                    <div key={`${event.time}-${index}`} className="grid min-w-[640px] grid-cols-[1fr_1.5fr_1fr] gap-3 border-b border-border px-4 py-3 text-sm last:border-0">
                      <span className="font-medium">{event.event}</span>
                      <code className="truncate text-xs text-muted-foreground">{JSON.stringify(event.props || {})}</code>
                      <time className="text-xs text-muted-foreground">{new Date(event.time).toLocaleString()}</time>
                    </div>
                  ))
                ) : (
                  <p className="p-6 text-sm text-muted-foreground">No events recorded yet.</p>
                )}
              </div>
            )}
            {section === 'Moderation' && (
              <div className="mt-7 rounded-2xl border border-border bg-card p-5">
                <h2 className="font-medium">Blocked renders</h2>
                <p className="mt-1 text-sm text-muted-foreground">Review the held queue to approve, reject with refund, or restore to the queue.</p>
                <div className="mt-5 flex flex-col gap-3">
                  {renders.filter(render => render.status === 'blocked').length ? (
                    renders
                      .filter(render => render.status === 'blocked')
                      .map(render => (
                        <article key={render.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
                          <div>
                            <p className="font-medium">{render.title}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {render.id} · {new Date(render.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-medium text-destructive">Blocked</span>
                            <button onClick={() => approve(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted">
                              <Check className="size-3.5" aria-hidden="true" />Approve
                            </button>
                            <button onClick={() => reject(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs text-destructive hover:bg-muted">
                              <CircleX className="size-3.5" aria-hidden="true" />Reject
                            </button>
                            <button onClick={() => restore(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted">
                              <RotateCcw className="size-3.5" aria-hidden="true" />Restore
                            </button>
                          </div>
                        </article>
                      ))
                  ) : (
                    <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No blocked renders.</p>
                  )}
                </div>
              </div>
            )}
            {section === 'Settings' && (
              <div className="mt-7 rounded-2xl border border-border bg-card p-5">
                <h2 className="font-medium">Account</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {plan} plan ·{' '}
                  <span className="inline-flex items-center gap-1">
                    <PeachIcon className="size-3.5" />
                    {peaches.toLocaleString()} Peaches
                  </span>
                </p>
                <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <Check className="size-4 text-success" aria-hidden="true" />All systems operational
                </p>
              </div>
            )}
          </section>
        </div>
      </div>
      <Footer />
      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          {toast}
        </div>
      )}
    </main>
  )
}
