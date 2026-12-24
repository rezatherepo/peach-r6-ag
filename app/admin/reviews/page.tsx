'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CircleX,
  Clock,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-react'
import { Footer, Navbar } from '@/components/peach-ui'
import { SignInRequired } from '@/components/sign-in-required'
import { useUser } from '@/lib/user-context'

type ReviewFilter = 'pending' | 'decided' | 'all'

type ReviewQueueItem = {
  id: string
  renderId: string
  shortId: string | null
  renderStatus: string | null
  sceneSlug: string | null
  sceneTitle: string | null
  reason: string | null
  decision: 'pending' | 'approved' | 'rejected'
  scores: Record<string, unknown>
  notes: string | null
  reviewerId: string | null
  createdAt: string
  decidedAt: string | null
  needsScores: boolean
  assetPreviewUrl: string | null
  assetMediaType: 'image' | 'video' | null
}

type AxisKey = 'character' | 'motion' | 'temporal' | 'scene' | 'lighting'

const AXES: Array<{ key: AxisKey; label: string; weight: number; hint: string }> = [
  { key: 'character', label: 'Character likeness', weight: 30, hint: 'Identity match and facial structure' },
  { key: 'motion', label: 'Natural motion', weight: 25, hint: 'Expression, blinks, head turn fluidity' },
  { key: 'temporal', label: 'Temporal stability', weight: 20, hint: 'Absence of flicker, pop, or jitter' },
  { key: 'scene', label: 'Scene integration', weight: 15, hint: 'Neck seam, occlusions, background coherence' },
  { key: 'lighting', label: 'Lighting & skin tone', weight: 10, hint: 'Color match, highlights, shadows' },
]

const EMPTY_AXES: Record<AxisKey, string> = {
  character: '',
  motion: '',
  temporal: '',
  scene: '',
  lighting: '',
}

function formatAge(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return new Date(iso).toLocaleDateString()
}

function parseAxisValue(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0 || num > 100) return null
  return num
}

export default function AdminReviewsPage() {
  const { mode, role, signedIn } = useUser()
  const [filter, setFilter] = useState<ReviewFilter>('pending')
  const [reviews, setReviews] = useState<ReviewQueueItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [polling, setPolling] = useState(true)
  const [forbidden, setForbidden] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [axes, setAxes] = useState<Record<AxisKey, string>>(EMPTY_AXES)
  const [notes, setNotes] = useState('')

  const isStaff = role === 'operator' || role === 'admin'

  const loadQueue = useCallback(
    async (silent = false) => {
      if (mode !== 'supabase' || !signedIn || !isStaff) {
        setLoading(false)
        return
      }
      if (!silent) setLoading(true)
      try {
        const res = await fetch(`/api/admin/reviews?status=${filter}`, { cache: 'no-store' })
        if (res.status === 403) {
          setForbidden(true)
          setLoading(false)
          return
        }
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string }
          setFetchError(payload.error ?? `Failed to load queue (${res.status})`)
          setLoading(false)
          return
        }
        const data = (await res.json()) as { reviews?: ReviewQueueItem[] }
        const list = Array.isArray(data.reviews) ? data.reviews : []
        setForbidden(false)
        setFetchError(null)
        setReviews(list)
        setSelectedId(prev => {
          if (prev && list.some(item => item.id === prev)) return prev
          return list[0]?.id ?? null
        })
      } catch {
        setFetchError('Network error while loading approval queue.')
      } finally {
        setLoading(false)
      }
    },
    [filter, isStaff, mode, signedIn],
  )

  useEffect(() => {
    void loadQueue(false)
  }, [loadQueue])

  useEffect(() => {
    if (mode !== 'supabase' || !signedIn || !isStaff || !polling) return
    const timer = window.setInterval(() => {
      void loadQueue(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [isStaff, loadQueue, mode, polling, signedIn])

  const selected = useMemo(
    () => reviews.find(item => item.id === selectedId) ?? reviews[0] ?? null,
    [reviews, selectedId],
  )

  useEffect(() => {
    setSubmitError(null)
    if (!selected) {
      setAxes(EMPTY_AXES)
      setNotes('')
      return
    }
    setAxes({
      character: typeof selected.scores.character === 'number' ? String(selected.scores.character) : '',
      motion: typeof selected.scores.motion === 'number' ? String(selected.scores.motion) : '',
      temporal: typeof selected.scores.temporal === 'number' ? String(selected.scores.temporal) : '',
      scene: typeof selected.scores.scene === 'number' ? String(selected.scores.scene) : '',
      lighting: typeof selected.scores.lighting === 'number' ? String(selected.scores.lighting) : '',
    })
    setNotes(selected.notes ?? '')
  }, [selected?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const parsedAxes = useMemo(() => {
    const values: Partial<Record<AxisKey, number>> = {}
    let complete = true
    let anyInvalid = false
    for (const axis of AXES) {
      const raw = axes[axis.key].trim()
      if (!raw) {
        complete = false
        continue
      }
      const parsed = parseAxisValue(raw)
      if (parsed === null) {
        complete = false
        anyInvalid = true
      } else {
        values[axis.key] = parsed
      }
    }
    const weighted =
      complete &&
      values.character !== undefined &&
      values.motion !== undefined &&
      values.temporal !== undefined &&
      values.scene !== undefined &&
      values.lighting !== undefined
        ? (30 * values.character +
            25 * values.motion +
            20 * values.temporal +
            15 * values.scene +
            10 * values.lighting) /
          100
        : null
    return { values, complete, anyInvalid, weighted }
  }, [axes])

  const handleDecision = async (decision: 'approved' | 'rejected') => {
    if (!selected || submitting) return
    setSubmitError(null)
    setStatusMessage(null)

    if (selected.needsScores) {
      if (!parsedAxes.complete || parsedAxes.weighted === null) {
        setSubmitError('Enter all five 0–100 quality scores before submitting.')
        return
      }
      if (decision === 'approved' && parsedAxes.weighted < 85) {
        setSubmitError(
          `Weighted score ${parsedAxes.weighted.toFixed(2)} is below the required 85.00 approval threshold.`,
        )
        return
      }
    } else if (parsedAxes.anyInvalid) {
      setSubmitError('Any provided quality score must be a number between 0 and 100.')
      return
    }

    setSubmitting(true)
    try {
      const body: Record<string, unknown> = {
        decision,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...parsedAxes.values,
      }
      const res = await fetch(`/api/admin/reviews/${selected.id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string
        weightedScore?: number | null
        replayed?: boolean
      }
      if (!res.ok) {
        setSubmitError(payload.error ?? `Decision failed (${res.status})`)
        return
      }
      const label = decision === 'approved' ? 'Approved' : 'Rejected'
      const scoreSuffix =
        typeof payload.weightedScore === 'number' ? ` (${payload.weightedScore.toFixed(2)} / 100)` : ''
      setStatusMessage(`${label} ${selected.shortId ?? selected.renderId.slice(0, 8)}${scoreSuffix}`)
      await loadQueue(true)
    } catch {
      setSubmitError('Network error while submitting decision.')
    } finally {
      setSubmitting(false)
    }
  }

  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to continue"
        note="Sign in with an operator account to inspect pending approvals."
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
              This approval queue is restricted to Peach Studio operators.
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

  const assetKey = typeof selected?.scores?.assetKey === 'string' ? selected.scores.assetKey : null
  const jobId = typeof selected?.scores?.jobId === 'string' ? selected.scores.jobId : null
  const belowThreshold =
    Boolean(selected?.needsScores) && parsedAxes.weighted !== null && parsedAxes.weighted < 85
  const approveBlocked =
    submitting ||
    !selected ||
    selected.decision !== 'pending' ||
    (selected.needsScores && (!parsedAxes.complete || belowThreshold))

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
            <h1 className="mt-1 text-balance text-3xl font-semibold tracking-tight text-foreground">Approval queue</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Inspect live frames and swapped renders before worker approval windows expire.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Filter reviews" className="inline-flex rounded-full border border-border bg-card p-1">
              {(['pending', 'decided', 'all'] as const).map(tab => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab}
                  onClick={() => setFilter(tab)}
                  className={`min-h-11 rounded-full px-4 text-sm capitalize transition-colors ${
                    filter === tab
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {mode === 'supabase' && (
              <>
                <button
                  type="button"
                  onClick={() => setPolling(prev => !prev)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:bg-muted"
                >
                  {polling ? (
                    <>
                      <Pause className="size-4 text-success" aria-hidden="true" />
                      Live 2s
                    </>
                  ) : (
                    <>
                      <Play className="size-4 text-muted-foreground" aria-hidden="true" />
                      Paused
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void loadQueue(false)}
                  aria-label="Refresh review queue"
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:bg-muted"
                >
                  <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Refresh
                </button>
              </>
            )}
          </div>
        </header>

        {statusMessage && (
          <div
            role="status"
            aria-live="polite"
            className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success-foreground"
          >
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="text-xs underline underline-offset-2"
            >
              Dismiss
            </button>
          </div>
        )}

        {fetchError && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {fetchError}
          </div>
        )}

        {mode !== 'supabase' ? (
          <section className="mt-8 rounded-2xl border border-border bg-card p-8">
            <h2 className="text-lg font-semibold">Demo mode active</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              The persistent operator approval queue reads from Postgres and signs R2 asset previews when Supabase
              mode is configured. Return to the main admin page to test local demo moderation.
            </p>
            <Link
              href="/admin"
              className="mt-5 inline-flex min-h-11 items-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
            >
              Return to operator console
            </Link>
          </section>
        ) : (
          <div className="mt-6 grid gap-6 lg:grid-cols-[350px_minmax(0,1fr)]">
            <aside aria-label="Review queue list" className="rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">
                  {filter === 'pending' ? 'Oldest waiting first' : filter === 'decided' ? 'Recently decided' : 'All reviews'}
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">{reviews.length}</span>
              </div>

              {loading && reviews.length === 0 ? (
                <p className="p-5 text-sm text-muted-foreground">Loading review queue…</p>
              ) : reviews.length === 0 ? (
                <div className="p-6 text-sm text-muted-foreground">
                  {filter === 'pending'
                    ? 'No pending gates. New approvals appear automatically within two seconds.'
                    : 'No reviews match this filter.'}
                </div>
              ) : (
                <ul className="divide-y divide-border">
                  {reviews.map(item => {
                    const active = selected?.id === item.id
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(item.id)}
                          aria-current={active ? 'true' : undefined}
                          className={`block w-full px-4 py-3.5 text-left transition-colors ${
                            active ? 'bg-accent/70' : 'hover:bg-muted/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-xs font-semibold text-foreground">
                              {item.shortId ?? item.renderId.slice(0, 8)}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                item.decision === 'pending'
                                  ? 'bg-warning-soft text-warning'
                                  : item.decision === 'approved'
                                    ? 'bg-success-soft text-success-foreground'
                                    : 'bg-destructive/10 text-destructive'
                              }`}
                            >
                              {item.decision}
                            </span>
                          </div>
                          <p className="mt-1 truncate text-sm font-medium text-foreground">
                            {item.reason ?? 'Manual review'}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="truncate">{item.sceneSlug ?? 'freeform'}</span>
                            <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                              <Clock className="size-3" aria-hidden="true" />
                              {formatAge(item.createdAt)}
                            </span>
                          </div>
                          <div className="mt-2 flex items-center gap-2 text-xs">
                            <span className="rounded-md border border-border bg-background px-2 py-0.5 text-muted-foreground">
                              {item.needsScores ? '5-axis quality gate' : 'Gate approval'}
                            </span>
                            {item.assetMediaType && (
                              <span className="inline-flex items-center gap-1 text-muted-foreground">
                                {item.assetMediaType === 'video' ? (
                                  <Film className="size-3" aria-hidden="true" />
                                ) : (
                                  <ImageIcon className="size-3" aria-hidden="true" />
                                )}
                                {item.assetMediaType}
                              </span>
                            )}
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </aside>

            <section aria-label="Review inspection" className="min-w-0 rounded-2xl border border-border bg-card p-6">
              {!selected ? (
                <div className="grid min-h-[380px] place-items-center text-center">
                  <div className="max-w-sm">
                    <p className="text-base font-medium text-foreground">Select a review from the queue</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      Asset previews and gate controls will open here as soon as a render reaches an approval step.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-semibold text-foreground">
                          {selected.reason ?? 'Operator review'}
                        </h2>
                        <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs text-foreground">
                          {selected.needsScores ? 'Quality review' : 'Gate approval'}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <Link
                          href={`/jobs/${selected.renderId}`}
                          className="inline-flex items-center gap-1 font-mono text-primary underline-offset-2 hover:underline"
                        >
                          {selected.shortId ?? selected.renderId}
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </Link>
                        <span>Scene: {selected.sceneTitle ?? selected.sceneSlug ?? 'Unassigned'}</span>
                        <span>Render status: {selected.renderStatus ?? 'unknown'}</span>
                        <span>Opened: {new Date(selected.createdAt).toLocaleString()}</span>
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(300px,0.9fr)]">
                    <div className="space-y-3">
                      <div className="overflow-hidden rounded-xl border border-border bg-dark-band">
                        {selected.assetPreviewUrl && selected.assetMediaType === 'video' ? (
                          <video
                            key={selected.assetPreviewUrl}
                            src={selected.assetPreviewUrl}
                            controls
                            playsInline
                            preload="metadata"
                            className="mx-auto max-h-[540px] w-full object-contain"
                          />
                        ) : selected.assetPreviewUrl && selected.assetMediaType === 'image' ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={selected.assetPreviewUrl}
                            alt={`Preview for ${selected.shortId ?? selected.renderId}`}
                            width={720}
                            height={1280}
                            className="mx-auto max-h-[540px] h-auto w-full object-contain"
                          />
                        ) : (
                          <div className="grid min-h-[280px] place-items-center p-6 text-center text-sm text-dark-band-foreground/80">
                            <div>
                              <p className="font-medium">No R2 media preview available</p>
                              <p className="mt-1 text-xs text-dark-band-foreground/60">
                                {assetKey
                                  ? 'R2 signing is unavailable or the asset key is outside the renders bucket.'
                                  : 'This review row does not reference an R2 asset key.'}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>

                      <dl className="grid gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
                        <div className="flex justify-between gap-4">
                          <dt className="text-muted-foreground">Review ID</dt>
                          <dd className="truncate font-mono text-foreground">{selected.id}</dd>
                        </div>
                        {assetKey && (
                          <div className="flex justify-between gap-4">
                            <dt className="text-muted-foreground">Asset key</dt>
                            <dd className="truncate font-mono text-foreground" title={assetKey}>
                              {assetKey}
                            </dd>
                          </div>
                        )}
                        {jobId && (
                          <div className="flex justify-between gap-4">
                            <dt className="text-muted-foreground">Provider job</dt>
                            <dd className="truncate font-mono text-foreground">{jobId}</dd>
                          </div>
                        )}
                      </dl>
                    </div>

                    <div className="space-y-5">
                      {selected.needsScores ? (
                        <div className="rounded-xl border border-border bg-background p-4">
                          <div className="flex items-baseline justify-between gap-3">
                            <h3 className="text-sm font-semibold text-foreground">Five-axis rubric</h3>
                            <div className="text-right">
                              <span
                                className={`font-mono text-2xl font-semibold tabular-nums ${
                                  parsedAxes.weighted === null
                                    ? 'text-muted-foreground'
                                    : parsedAxes.weighted >= 85
                                      ? 'text-success'
                                      : 'text-destructive'
                                }`}
                              >
                                {parsedAxes.weighted === null ? '—' : parsedAxes.weighted.toFixed(2)}
                              </span>
                              <span className="ml-1 font-mono text-xs text-muted-foreground">/ 100</span>
                            </div>
                          </div>

                          <div className="mt-3 space-y-3">
                            {AXES.map(axis => {
                              const inputId = `review-axis-${axis.key}`
                              return (
                                <div key={axis.key} className="grid grid-cols-[1fr_92px] items-center gap-3">
                                  <div>
                                    <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
                                      {axis.label}{' '}
                                      <span className="font-mono text-xs text-muted-foreground">({axis.weight}%)</span>
                                    </label>
                                    <p className="text-xs text-muted-foreground">{axis.hint}</p>
                                  </div>
                                  <input
                                    id={inputId}
                                    name={axis.key}
                                    type="number"
                                    inputMode="decimal"
                                    autoComplete="off"
                                    min={0}
                                    max={100}
                                    step="1"
                                    disabled={selected.decision !== 'pending' || submitting}
                                    value={axes[axis.key]}
                                    onChange={e =>
                                      setAxes(prev => ({
                                        ...prev,
                                        [axis.key]: e.target.value,
                                      }))
                                    }
                                    placeholder="0–100"
                                    className="min-h-11 w-full rounded-lg border border-input bg-card px-3 font-mono text-sm tabular-nums text-foreground disabled:opacity-60"
                                  />
                                </div>
                              )
                            })}
                          </div>

                          {belowThreshold && (
                            <div
                              role="alert"
                              className="mt-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs text-warning"
                            >
                              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                              <span>
                                Weighted score {parsedAxes.weighted?.toFixed(2)} is below 85.00. Approval is disabled;
                                reject the clip or adjust scores if misentered.
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-border bg-background p-4 text-sm text-muted-foreground">
                          <p className="font-medium text-foreground">Gate confirmation</p>
                          <p className="mt-1 leading-6">
                            Verify the frame or prepared template meets cast, framing, and safety rules before letting
                            the worker proceed.
                          </p>
                        </div>
                      )}

                      <div>
                        <label htmlFor="review-notes" className="block text-sm font-medium text-foreground">
                          Operator notes
                        </label>
                        <textarea
                          id="review-notes"
                          rows={3}
                          maxLength={1000}
                          disabled={selected.decision !== 'pending' || submitting}
                          value={notes}
                          onChange={e => setNotes(e.target.value)}
                          placeholder="Optional rationale, artifacts noticed, or retake guidance…"
                          className="mt-1.5 w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-60"
                        />
                      </div>

                      {submitError && (
                        <div
                          role="alert"
                          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
                        >
                          {submitError}
                        </div>
                      )}

                      {selected.decision === 'pending' ? (
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            disabled={approveBlocked}
                            onClick={() => void handleDecision('approved')}
                            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Check className="size-4" aria-hidden="true" />
                            {submitting ? 'Saving…' : 'Approve'}
                          </button>
                          <button
                            type="button"
                            disabled={submitting || (selected.needsScores && !parsedAxes.complete)}
                            onClick={() => void handleDecision('rejected')}
                            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full border border-destructive/40 bg-background px-5 text-sm font-medium text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <CircleX className="size-4" aria-hidden="true" />
                            {submitting ? 'Saving…' : 'Reject'}
                          </button>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-border bg-muted/60 px-4 py-3 text-sm text-muted-foreground">
                          Decided as <strong className="text-foreground">{selected.decision}</strong>
                          {selected.decidedAt ? ` on ${new Date(selected.decidedAt).toLocaleString()}` : ''}.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
      <Footer />
    </main>
  )
}
