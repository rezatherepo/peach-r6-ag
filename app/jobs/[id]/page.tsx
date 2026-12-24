'use client'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { ArrowDownToLine, ArrowLeft, Check, CircleX, Share2, ShieldAlert } from 'lucide-react'
import { Footer, Navbar, PeachCheckbox, PeachIcon, VideoPlaceholder } from '@/components/peach-ui'
import { findScene } from '@/lib/data'
import { cleanUnlockCost } from '@/lib/pricing'
import { useUser } from '@/lib/user-context'
import { useRenders } from '@/lib/renders-context'
import { track } from '@/lib/analytics'
import { Progress } from '@/components/ui/progress'
import { SignInRequired } from '@/components/sign-in-required'
import { downloadRenderPoster } from '@/lib/poster-download'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'

const stages = ['Uploading', 'Matching your photo', 'Rendering', 'Finishing']
const ACTIVE_STATUSES = new Set(['queued', 'preprocessing', 'rendering', 'postprocessing', 'moderating'])

type ApiOutput = {
  id: string
  kind: string
  url: string | null
  locked: boolean
  watermarked: boolean
}

type ApiRenderDetail = {
  id: string
  shortId: string
  kind: 'video' | 'photo'
  source: 'scene' | 'freeform' | 'photo'
  sceneId: string | null
  sceneSlug: string | null
  title: string | null
  quality: '480p' | '720p' | '1080p'
  status: 'queued' | 'preprocessing' | 'rendering' | 'postprocessing' | 'moderating' | 'ready' | 'failed' | 'blocked' | 'canceled'
  stage: string | null
  progress: number
  prompt: string | null
  durationSeconds: number | null
  peachesCost: number
  cleanUnlockCost: number
  unlocked: boolean
  peachesRefunded: boolean
  emailMeWhenReady: boolean
  error: { code: string; message: string } | null
  outputs: ApiOutput[]
}

export default function JobPage() {
  const { id } = useParams<{ id: string }>()
  const { renders, updateRender } = useRenders()
  const { peaches, signedIn, mode, unlockClean, addNotice, refreshMe } = useUser()
  const isLive = mode === 'supabase' && signedIn

  const [liveRender, setLiveRender] = useState<ApiRenderDetail | null>(null)
  const [liveLoading, setLiveLoading] = useState(isLive)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [email, setEmail] = useState(true)
  const [busy, setBusy] = useState(false)

  const demoRender = renders.find(r => r.id === id)
  const [percent, setPercent] = useState(demoRender?.progress || 0)

  const notify = (s: string) => {
    setToast(s)
    setTimeout(() => setToast(''), 2200)
  }

  const fetchLiveRender = useCallback(async () => {
    try {
      const res = await fetch(`/api/renders/${encodeURIComponent(id)}`, { cache: 'no-store' })
      if (!res.ok) {
        setLiveError(res.status === 404 ? 'not_found' : 'error')
        setLiveRender(null)
        return
      }
      const data = (await res.json()) as ApiRenderDetail
      setLiveRender(data)
      setEmail(data.emailMeWhenReady)
      setLiveError(null)
    } catch {
      setLiveError('error')
    } finally {
      setLiveLoading(false)
    }
  }, [id])

  // Supabase mode: fetch + Realtime subscription + 3 s polling fallback
  useEffect(() => {
    if (!isLive) return
    void fetchLiveRender()

    const supabase = createSupabaseBrowserClient()
    const channel = supabase
      .channel(`render-job-${id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'renders', filter: `id=eq.${id}` },
        () => { void fetchLiveRender() },
      )
      .subscribe()

    const poll = window.setInterval(() => {
      void fetchLiveRender()
    }, 3000)

    return () => {
      window.clearInterval(poll)
      void supabase.removeChannel(channel)
    }
  }, [isLive, id, fetchLiveRender])

  // Demo mode: keep existing localStorage simulation untouched
  useEffect(() => {
    if (isLive || !signedIn || !demoRender || demoRender.status !== 'processing') return
    const demoScene = demoRender.sceneId ? findScene(demoRender.sceneId) : findScene('last-light')
    const start = Date.now()
    const timer = setInterval(() => {
      const next = Math.min(100, demoRender.progress + (Date.now() - start) / 40)
      setPercent(next)
      updateRender(id, { progress: Math.round(next) })
      if (next >= 100) {
        clearInterval(timer)
        updateRender(id, { status: 'ready', progress: 100 })
        track('render_completed', { id })
        addNotice({
          type: 'render_ready',
          title: `“${demoRender.title || demoScene.title}” is ready`,
          body: 'Your private render is ready in your Library.',
          href: `/jobs/${id}`,
        })
      }
    }, 150)
    return () => clearInterval(timer)
  }, [isLive, id, signedIn, demoRender?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to view this render"
        note="Sign in to check your render progress and unlock or download your files."
      />
    )
  }

  const active = isLive ? liveRender : null
  const displayStatus = isLive
    ? (active ? (ACTIVE_STATUSES.has(active.status) ? 'processing' : active.status) : null)
    : demoRender?.status ?? null
  const displayProgress = isLive ? (active?.progress ?? 0) : percent
  const displayTitle = isLive
    ? (active?.title || (active?.sceneSlug ? findScene(active.sceneSlug).title : 'Custom scene'))
    : (demoRender?.title || (demoRender?.sceneId ? findScene(demoRender.sceneId).title : 'Last light'))
  const scene = findScene((isLive ? active?.sceneSlug || active?.sceneId : demoRender?.sceneId) || 'last-light')
  const displayKind = isLive ? (active?.kind ?? 'video') : (demoRender?.kind ?? 'video')
  const displaySource = isLive ? (active?.source ?? 'scene') : (demoRender?.source ?? 'scene')
  const displayQuality = isLive ? (active?.quality ?? '720p') : (demoRender?.quality ?? '720p')
  const displayUnlocked = isLive ? Boolean(active?.unlocked) : Boolean(demoRender?.unlocked)
  const displayRefunded = isLive ? Boolean(active?.peachesRefunded) : Boolean(demoRender?.refunded)
  const displayCost = isLive ? (active?.peachesCost ?? 0) : (demoRender?.peachesCost ?? 0)
  const displayPrompt = isLive ? active?.prompt : demoRender?.prompt
  const displayId = isLive ? (active?.shortId ?? id) : (demoRender?.id ?? id)
  const unlockCost = isLive
    ? (active?.cleanUnlockCost ?? 0)
    : demoRender?.source === 'scene'
      ? cleanUnlockCost(scene)
      : demoRender?.kind === 'photo'
        ? 30
        : Math.max(0, (demoRender?.durationSeconds || 0) * (demoRender?.quality === '480p' ? 38 : demoRender?.quality === '720p' ? 25 : 0))

  const previewVideoUrl = active?.outputs.find(o => o.kind === 'preview_720')?.url ?? null
  const cleanVideoUrl = active?.outputs.find(o => o.kind === 'clean_1080' && !o.locked)?.url ?? null
  const playbackUrl = (displayUnlocked || displayQuality === '1080p') ? (cleanVideoUrl ?? previewVideoUrl) : previewVideoUrl

  const handleUnlock = async () => {
    if (isLive) {
      if (!active || active.unlocked || busy) return
      setBusy(true)
      try {
        const res = await fetch(`/api/renders/${encodeURIComponent(active.id)}/unlock`, { method: 'POST' })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          notify(body.error || 'Could not unlock clean 1080p')
          return
        }
        track('unlock_clicked', { id: active.id, amount: unlockCost })
        await fetchLiveRender()
        await refreshMe()
        notify('Clean 1080p unlocked')
      } finally {
        setBusy(false)
      }
      return
    }
    if (!demoRender || demoRender.unlocked || peaches < unlockCost) return
    track('unlock_clicked', { id, amount: unlockCost })
    if (unlockClean(unlockCost)) {
      updateRender(id, { unlocked: true, quality: '1080p' })
      window.setTimeout(() => notify('Clean 1080p unlocked'), 0)
    }
  }

  const handleCancelQueued = async () => {
    if (!active || active.status !== 'queued' || busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/renders/${encodeURIComponent(active.id)}`, { method: 'DELETE' })
      if (!res.ok) {
        notify('Could not cancel render')
        return
      }
      await fetchLiveRender()
      await refreshMe()
      notify('Render canceled · Peaches returned')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleEmail = async (checked: boolean) => {
    setEmail(checked)
    if (isLive && active) {
      await fetch(`/api/renders/${encodeURIComponent(active.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emailMeWhenReady: checked }),
      }).catch(() => undefined)
    }
    notify(checked ? 'Email notification enabled' : 'Email notification paused')
  }

  const copy = () => {
    const url = `${window.location.origin}/jobs/${id}`
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(() => notify('Link copied'), () => notify(`Share link: ${url}`))
    } else {
      notify(`Share link: ${url}`)
    }
  }

  const notFound = isLive ? (!liveLoading && (!active || liveError === 'not_found')) : !demoRender

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1120px] px-5 pb-20 pt-28 md:px-8">
        <Link href="/library" className="mb-8 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" />Library
        </Link>
        {isLive && liveLoading ? (
          <section className="mx-auto max-w-[670px] rounded-3xl border border-border bg-card p-8 text-sm text-muted-foreground">
            Loading render status…
          </section>
        ) : notFound ? (
          <section className="rounded-3xl border border-border p-8">
            <h1 className="text-2xl font-semibold">Render not found</h1>
            <Link href="/library" className="mt-4 inline-flex min-h-11 items-center underline">Return to Library</Link>
          </section>
        ) : displayStatus === 'failed' || displayStatus === 'canceled' ? (
          <section className="mx-auto max-w-[670px] rounded-3xl border border-border bg-card p-8">
            <CircleX className="size-8 text-destructive" />
            <h1 className="mt-5 text-2xl font-semibold">{displayStatus === 'canceled' ? 'This render was canceled' : 'This render stopped'}</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {displayRefunded ? `${displayCost} Peaches returned.` : `${displayCost} Peaches were charged. Please try again.`}
            </p>
            <Link
              href={displaySource === 'scene' ? `/create/${scene.id}` : '/create/freeform'}
              className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm text-primary-foreground hover:bg-primary-hover"
            >
              Try again
            </Link>
          </section>
        ) : displayStatus === 'blocked' ? (
          <section className="mx-auto max-w-[670px] rounded-3xl border border-border bg-card p-8">
            <ShieldAlert className="size-8 text-warning" />
            <h1 className="mt-5 text-2xl font-semibold">This render is on hold</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              It&apos;s waiting for a quick review before your preview appears. {displayRefunded ? `${displayCost} Peaches returned.` : `${displayCost} Peaches are held until the review finishes.`}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link href="/support" className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm text-primary-foreground hover:bg-primary-hover">Contact support</Link>
              <Link href="/library" className="inline-flex min-h-11 items-center rounded-full border border-border px-5 py-3 text-sm hover:bg-muted">Back to Library</Link>
            </div>
          </section>
        ) : displayStatus === 'processing' ? (
          <div className="mx-auto max-w-[670px] rounded-3xl border border-border bg-card p-7 sm:p-10">
            <p className="text-center text-xs uppercase tracking-widest text-accent-foreground">Your {displayKind} is in the works</p>
            <h1 className="mt-3 text-center text-3xl font-semibold">A little patience, a lot of you.</h1>
            <p className="mt-2 text-center text-sm text-muted-foreground">We’re bringing “{displayTitle}” to life.</p>
            <div className="mt-8">
              <Progress value={displayProgress} aria-label={`Render progress ${Math.round(displayProgress)} percent`} />
              <p className="mt-2 text-right text-xs">{Math.round(displayProgress)}%{isLive && active?.stage ? ` · ${active.stage}` : ''}</p>
            </div>
            <ol className="mt-6 flex flex-col gap-3">
              {stages.map((stage, index) => (
                <li key={stage} className="flex items-center gap-3 text-sm">
                  <span className="grid size-6 place-items-center rounded-full border">
                    {displayProgress >= (index + 1) * 25 ? <Check className="size-4" /> : <span className="size-1.5 rounded-full bg-current" />}
                  </span>
                  {stage}
                </li>
              ))}
            </ol>
            {isLive && active?.status === 'queued' && (
              <button
                disabled={busy}
                onClick={handleCancelQueued}
                className="mt-6 min-h-11 w-full rounded-full border border-border px-4 py-3 text-sm hover:bg-muted disabled:opacity-50"
              >
                Cancel queued render
              </button>
            )}
            <label className="mt-6 flex min-h-11 cursor-pointer items-center justify-between border-t border-border pt-5 text-sm">
              <span>Email me when it&apos;s ready</span>
              <PeachCheckbox checked={email} onChange={e => void handleToggleEmail(e.target.checked)} ariaLabel="Email me when it's ready" />
            </label>
          </div>
        ) : (
          <div className="grid items-start gap-8 lg:grid-cols-[1.1fr_.9fr]">
            <div>
              {displayKind === 'photo' ? (
                playbackUrl ? (
                  <div className="relative overflow-hidden rounded-3xl bg-black">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={playbackUrl}
                      alt={displayPrompt || `${displayTitle} still render`}
                      width={1080}
                      height={1920}
                      className="aspect-[9/16] max-h-[640px] w-full object-contain"
                    />
                    <span className="absolute left-4 top-4 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white">Still</span>
                  </div>
                ) : (
                  <div className="relative aspect-video overflow-hidden rounded-3xl bg-gradient-to-br from-accent via-secondary to-muted">
                    <span className="absolute left-4 top-4 rounded-full bg-background/90 px-3 py-1.5 text-xs">Still</span>
                  </div>
                )
              ) : playbackUrl ? (
                <div className="relative overflow-hidden rounded-3xl bg-black">
                  <video src={playbackUrl} controls playsInline className="aspect-[9/16] max-h-[640px] w-full object-contain" />
                  <span className="absolute left-4 top-4 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white">
                    {displayUnlocked || displayQuality === '1080p' ? 'Clean 1080p' : 'Watermarked preview'}
                  </span>
                </div>
              ) : (
                <div className="relative">
                  <VideoPlaceholder scene={scene} className="rounded-3xl" />
                  <span className="absolute left-4 top-4 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white">
                    {displayUnlocked || displayQuality === '1080p' ? 'Clean 1080p' : 'Watermarked preview'}
                  </span>
                </div>
              )}
              <h1 className="mt-5 text-3xl font-semibold">
                {displaySource === 'freeform' ? 'Your custom scene is ready.' : displayKind === 'photo' ? 'Your custom photo is ready.' : `${displayTitle} is ready.`}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">Your personalized {displayKind === 'photo' ? 'still' : 'preview'} is ready to review.</p>
              {displayPrompt && <p className="mt-4 rounded-2xl border border-border bg-card p-4 text-sm leading-6 text-muted-foreground">{displayPrompt}</p>}
            </div>
            <section className="rounded-3xl border border-border bg-card p-6">
              <p className="text-sm font-medium">Your render</p>
              <p className="mt-1 text-xs text-muted-foreground">{displayId}</p>
              <div className="mt-5 rounded-2xl bg-muted/50 p-4">
                <p className="text-xs text-muted-foreground">Current balance</p>
                <p className="mt-1 flex items-center gap-2 text-lg font-semibold"><PeachIcon />{peaches.toLocaleString()} Peaches</p>
              </div>
              {displayKind === 'photo' ? null : (displayUnlocked || displayQuality === '1080p') ? (
                <p className="mt-5 flex items-center gap-2 rounded-2xl bg-success-soft p-4 text-sm text-success-foreground">
                  <Check className="size-4" />{displayUnlocked ? 'Clean 1080p unlocked' : 'Clean 1080p ready'}
                </p>
              ) : (
                <div className="mt-5">
                  <p className="text-sm font-medium">Unlock clean 1080p — {unlockCost} Peaches</p>
                  <p className="mt-1 text-xs text-muted-foreground">Unlock the clean full-resolution file after reviewing your preview.</p>
                  <button
                    disabled={busy || peaches < unlockCost}
                    onClick={() => void handleUnlock()}
                    className="mt-4 min-h-11 w-full rounded-full bg-primary px-4 py-3 text-sm text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Unlock clean 1080p
                  </button>
                  {peaches < unlockCost && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Not enough Peaches — top up on the <Link href="/peaches" className="inline-flex min-h-11 items-center underline">Peaches page</Link>.
                    </p>
                  )}
                </div>
              )}
              <div className="mt-5 flex flex-col gap-2">
                {playbackUrl ? (
                  <a href={playbackUrl} download className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-border px-4 py-3 text-sm hover:bg-muted">
                    <ArrowDownToLine className="size-4" />Download
                  </a>
                ) : (
                  <button
                    onClick={() => { downloadRenderPoster(displayId, displayTitle); notify('Poster download started') }}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-border px-4 py-3 text-sm hover:bg-muted"
                  >
                    <ArrowDownToLine className="size-4" />Download
                  </button>
                )}
                <button onClick={copy} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-border px-4 py-3 text-sm hover:bg-muted">
                  <Share2 className="size-4" />Share render
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
      {toast && <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}
      <Footer />
    </main>
  )
}
