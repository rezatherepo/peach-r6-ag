'use client'

import Link from 'next/link'
import { notFound, useParams, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Footer, Navbar, PeachIcon, VideoPlaceholder } from '@/components/peach-ui'
import { PhotoPicker } from '@/components/photo-picker'
import { findSceneOrNull } from '@/lib/data'
import { quoteFor, type Quality } from '@/lib/pricing'
import { useUser } from '@/lib/user-context'
import { useRenders } from '@/lib/renders-context'
import { usePhotos } from '@/lib/photos-context'
import { track } from '@/lib/analytics'
import { SignInRequired } from '@/components/sign-in-required'

type Picked = { id: string; name: string; tint: string; saved: boolean } | null

type TemplateInfo = {
  templateSlug: string
  actorCount: 1 | 2 | 3
  availableDurations: Array<'5s' | '8s'>
  defaultDuration: '5s' | '8s'
}

type QuoteData = {
  peachesCost: number
  cleanUnlockCost: number
  locked: boolean
  lockReason: string | null
  trialAvailable: boolean
  canAfford: boolean
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ui-${crypto.randomUUID()}`
  }
  return `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export default function CreatePage() {
  const params = useParams<{ sceneId: string }>()
  const router = useRouter()
  const fallbackScene = findSceneOrNull(params.sceneId)
  const { peaches, plan, planTier, freeTrialUsed, signedIn, mode, spend, claimFreeTrial, refreshMe } = useUser()
  const isLive = mode === 'supabase' && signedIn
  const { setRenders } = useRenders()
  const { markUsed } = usePhotos()

  const [liveScene, setLiveScene] = useState<typeof fallbackScene | null>(null)
  const [liveTemplate, setLiveTemplate] = useState<TemplateInfo | null>(null)
  const [loadedSceneSlug, setLoadedSceneSlug] = useState<string | null>(null)
  const [liveQuote, setLiveQuote] = useState<QuoteData | null>(null)
  const [selectedDuration, setSelectedDuration] = useState<'5s' | '8s'>('5s')
  const [quality, setQuality] = useState<Quality>('720p')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const idemKeyRef = useRef<string>(makeIdempotencyKey())

  const scene = isLive ? (liveScene ?? fallbackScene) : fallbackScene
  const count = isLive ? (liveTemplate?.actorCount ?? scene?.referenceCount ?? 1) : (scene?.referenceCount ?? 1)

  const [photos, setPhotos] = useState<Picked[]>(() => Array.from({ length: count }, () => null))
  const [secondaryPhotos, setSecondaryPhotos] = useState<Picked[]>(() => Array.from({ length: count }, () => null))
  const [showSecondary, setShowSecondary] = useState<boolean[]>(() => Array.from({ length: count }, () => false))
  const [consented, setConsented] = useState<boolean[]>(() => Array.from({ length: count }, () => false))
  const [secondaryConsented, setSecondaryConsented] = useState<boolean[]>(() => Array.from({ length: count }, () => false))
  const sizedPhotos = photos.length === count ? photos : Array.from({ length: count }, (_, i) => photos[i] ?? null)
  const sizedSecondary = secondaryPhotos.length === count ? secondaryPhotos : Array.from({ length: count }, (_, i) => secondaryPhotos[i] ?? null)
  const sizedShowSecondary = showSecondary.length === count ? showSecondary : Array.from({ length: count }, (_, i) => showSecondary[i] ?? false)
  const sizedConsented = consented.length === count ? consented : Array.from({ length: count }, (_, i) => consented[i] ?? false)
  const sizedSecondaryConsented = secondaryConsented.length === count ? secondaryConsented : Array.from({ length: count }, (_, i) => secondaryConsented[i] ?? false)

  const trackedCreate = useRef<string | null>(null)
  useEffect(() => {
    if (!signedIn || !scene || trackedCreate.current === scene.slug) return
    trackedCreate.current = scene.slug
    track('create_started', { scene: scene.slug })
  }, [scene, signedIn])

  // Load real scene + template availability in supabase mode
  useEffect(() => {
    if (!isLive) return
    let cancelled = false
    const run = async () => {
      try {
        const res = await fetch(`/api/scenes/${encodeURIComponent(params.sceneId)}`, { cache: 'no-store' })
        if (!res.ok) {
          if (!cancelled) setLoadedSceneSlug(params.sceneId)
          return
        }
        const data = (await res.json()) as {
          scene?: typeof fallbackScene
          template?: TemplateInfo | null
        }
        if (cancelled) return
        if (data.scene) setLiveScene(data.scene)
        setLiveTemplate(data.template ?? null)
        if (data.template?.defaultDuration) {
          setSelectedDuration(data.template.defaultDuration)
        }
      } finally {
        if (!cancelled) setLoadedSceneSlug(params.sceneId)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [isLive, params.sceneId])

  // Server-authoritative pricing via POST /api/quote in supabase mode
  useEffect(() => {
    if (!isLive || !scene) return
    let cancelled = false
    const run = async () => {
      const durationSeconds = selectedDuration === '8s' ? 8 : 5
      const res = await fetch('/api/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'scene', sceneId: scene.slug, quality, durationSeconds }),
      })
      if (!res.ok || cancelled) return
      const data = (await res.json()) as QuoteData
      if (!cancelled) setLiveQuote(data)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [isLive, scene, quality, selectedDuration])

  // Reset idempotency key when user changes render inputs (never during submit)
  useEffect(() => {
    if (!submitting) idemKeyRef.current = makeIdempotencyKey()
  }, [quality, selectedDuration, photos.map(p => p?.id ?? '').join(','), secondaryPhotos.map(p => p?.id ?? '').join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!scene) notFound()
  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to create a video"
        note="Sign in to pick your photo, review pricing, and start rendering this scene."
      />
    )
  }

  const liveLoaded = !isLive || loadedSceneSlug === params.sceneId
  const templateMissing = isLive && liveLoaded && !liveTemplate
  const locked = isLive
    ? Boolean(liveQuote?.locked)
    : scene.requiredPlan === 'Studio' && plan === 'Starter'
  const canTrial = isLive
    ? Boolean(liveQuote?.trialAvailable)
    : scene.isTryFree && !freeTrialUsed && quality === '720p'
  const cost = isLive
    ? (canTrial ? 0 : (liveQuote?.peachesCost ?? 0))
    : (canTrial ? 0 : quoteFor(scene, quality))
  const canAfford = isLive ? (canTrial || Boolean(liveQuote?.canAfford ?? peaches >= cost)) : (canTrial || peaches >= cost)
  const ready = sizedPhotos.length === count && sizedPhotos.every(Boolean)
  const allConsented =
    sizedConsented.length === count &&
    sizedConsented.every(Boolean) &&
    sizedSecondary.every((sec, i) => !sec || sizedSecondaryConsented[i])
  const canGenerate = !submitting && !templateMissing && !locked && ready && allConsented && canAfford && (!isLive || Boolean(liveQuote))

  const generate = async () => {
    if (!canGenerate) return
    setSubmitError(null)

    if (isLive) {
      setSubmitting(true)
      try {
        const durationSeconds = selectedDuration === '8s' ? 8 : 5
        const hasAnySecondary = sizedSecondary.some((sec, i) => Boolean(sec && sizedPhotos[i] && sec.id !== sizedPhotos[i]?.id))
        const photoSlots = hasAnySecondary
          ? sizedPhotos.map((p, i) => {
              const sec = sizedSecondary[i]
              return sec && sec.id !== p!.id ? [p!.id, sec.id] : [p!.id]
            })
          : undefined
        const res = await fetch('/api/renders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'scene',
            sceneSlug: scene.slug,
            photoIds: sizedPhotos.map(p => p!.id),
            ...(photoSlots ? { photoSlots } : {}),
            quality,
            durationSeconds,
            emailMeWhenReady: true,
            idempotencyKey: idemKeyRef.current,
          }),
        })
        const data = (await res.json().catch(() => ({}))) as {
          renderId?: string
          code?: string
          error?: string
          required?: number
          available?: number
        }
        if (!res.ok || !data.renderId) {
          const msg =
            data.code === 'INSUFFICIENT_PEACHES'
              ? `Not enough Peaches — need ${data.required ?? cost}, have ${data.available ?? peaches}.`
              : data.code === 'PLAN_LOCKED'
                ? data.error || 'This option requires the Studio plan.'
                : data.code === 'TEMPLATE_UNAVAILABLE'
                  ? data.error || 'This scene template is not available yet.'
                  : data.code === 'TOO_MANY_ACTIVE_RENDERS'
                    ? data.error || 'You already have an active render. Wait for it to finish.'
                    : data.error || `Could not start render (HTTP ${res.status}).`
          setSubmitError(msg)
          setToast(msg)
          window.setTimeout(() => setToast(''), 3500)
          return
        }
        track(canTrial ? 'free_preview_started' : 'render_started', { scene: scene.slug, quality })
        await refreshMe()
        router.push(`/jobs/${data.renderId}`)
      } finally {
        setSubmitting(false)
      }
      return
    }

    // Demo mode (unchanged)
    if (canTrial) track('free_preview_started', { scene: scene.slug })
    const success = canTrial ? claimFreeTrial() : spend(cost, 'Scene render')
    if (!success) {
      setToast('Not enough Peaches')
      window.setTimeout(() => setToast(''), 2200)
      return
    }
    sizedPhotos.forEach(photo => {
      if (photo?.saved) markUsed(photo.id)
    })
    const id = `render-${Date.now()}`
    track('render_started', { scene: scene.slug, quality })
    setRenders(current => [
      {
        id,
        sceneId: scene.id,
        quality,
        status: 'processing',
        progress: 0,
        peachesCost: cost,
        unlocked: false,
        refunded: false,
        createdAt: new Date().toISOString(),
        kind: 'video',
        title: scene.title,
        source: 'scene',
      },
      ...current,
    ])
    router.push(`/jobs/${id}`)
  }

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1180px] px-5 pb-16 pt-28 md:px-8 md:pt-32">
        <Link href={`/scenes/${scene.slug}`} className="mb-7 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />Back to scene
        </Link>
        <div className="grid items-start gap-8 lg:grid-cols-[1.05fr_.95fr]">
          <div className="lg:sticky lg:top-28">
            <VideoPlaceholder scene={scene} className="rounded-[26px] shadow-sm" />
            <p className="mt-5 text-xs text-accent-foreground">
              {scene.categories.join(' · ')} · {isLive && liveTemplate ? `${selectedDuration.replace('s', '')} seconds` : `${scene.durationSeconds} seconds`}
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-.05em]">Create “{scene.title}”</h1>
            <p className="mt-2 text-sm text-muted-foreground">{scene.tagline}</p>
            {templateMissing && (
              <div role="alert" className="mt-4 rounded-2xl border border-warning bg-card p-4 text-xs leading-5 text-foreground">
                This scene does not have a rendered Beta template yet. Pick{' '}
                <Link href="/create/soft-focus" className="font-semibold underline">Soft focus</Link> (Solo),{' '}
                <Link href="/create/somewhere-together" className="font-semibold underline">Somewhere together</Link> (Duo), or{' '}
                <Link href="/create/holiday-at-home" className="font-semibold underline">Holiday at home</Link> (Trio).
              </div>
            )}
            <div className="mt-6 flex items-start gap-3 rounded-2xl border border-border bg-muted p-4">
              <ShieldCheck className="size-5 shrink-0 text-primary" />
              <p className="text-xs leading-5 text-muted-foreground">Only upload photos of adults who have given you permission. Photos are used only to create your video.</p>
            </div>
          </div>

          <div className="flex flex-col gap-5">
            {sizedPhotos.map((photo, index) => (
              <div key={index} className="flex flex-col gap-2">
                <PhotoPicker
                  label={count > 1 ? `Photo ${index + 1}` : 'Your photo'}
                  selectedId={photo?.id ?? null}
                  onSelect={next => {
                    setSubmitError(null)
                    setPhotos(current => {
                      const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? null)
                      return base.map((item, i) => (i === index ? next : item))
                    })
                    if (!next) {
                      setConsented(current => {
                        const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? false)
                        return base.map((value, i) => (i === index ? false : value))
                      })
                    }
                  }}
                  onConsentChange={ok =>
                    setConsented(current => {
                      const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? false)
                      return base.map((value, i) => (i === index ? ok : value))
                    })
                  }
                />
                {photo && !sizedShowSecondary[index] && (
                  <button
                    type="button"
                    onClick={() =>
                      setShowSecondary(current => {
                        const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? false)
                        return base.map((v, i) => (i === index ? true : v))
                      })
                    }
                    className="inline-flex min-h-11 self-start items-center rounded-full border border-border bg-card px-4 text-xs font-medium text-muted-foreground hover:border-primary hover:text-foreground"
                  >
                    + Add 2nd angle photo (optional realism boost)
                  </button>
                )}
                {photo && sizedShowSecondary[index] && (
                  <div className="flex flex-col gap-2 pl-2 border-l-2 border-border">
                    <PhotoPicker
                      label={count > 1 ? `Photo ${index + 1} · 2nd angle (optional)` : '2nd angle photo (optional)'}
                      selectedId={sizedSecondary[index]?.id ?? null}
                      onSelect={next => {
                        setSubmitError(null)
                        setSecondaryPhotos(current => {
                          const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? null)
                          return base.map((item, i) => (i === index ? next : item))
                        })
                        if (!next) {
                          setSecondaryConsented(current => {
                            const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? false)
                            return base.map((value, i) => (i === index ? false : value))
                          })
                        }
                      }}
                      onConsentChange={ok =>
                        setSecondaryConsented(current => {
                          const base = current.length === count ? current : Array.from({ length: count }, (_, i) => current[i] ?? false)
                          return base.map((value, i) => (i === index ? ok : value))
                        })
                      }
                    />
                  </div>
                )}
              </div>
            ))}

            {isLive && liveTemplate && (
              <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
                <h2 className="font-semibold">Template length</h2>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  {(['5s', '8s'] as const).map(dur => {
                    const available = liveTemplate.availableDurations.includes(dur)
                    return (
                      <button
                        key={dur}
                        type="button"
                        disabled={!available}
                        onClick={() => setSelectedDuration(dur)}
                        aria-pressed={selectedDuration === dur}
                        className={`min-h-11 rounded-2xl border p-4 text-left ${
                          selectedDuration === dur ? 'border-primary bg-accent' : 'border-border hover:bg-muted/40'
                        } disabled:cursor-not-allowed disabled:opacity-50`}
                      >
                        <span className="block text-sm font-medium">{dur === '5s' ? '5 seconds' : '8 seconds'}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {available ? (dur === '5s' ? 'Beta default' : 'Extended cut') : 'Coming soon'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
              <h2 className="font-semibold">Video quality</h2>
              <div className="mt-4 grid grid-cols-2 gap-3">
                {(['720p', '1080p'] as const).map(option => {
                  const isLocked = option === '1080p' && (isLive ? (planTier === 'free' || planTier === 'starter') : plan === 'Starter')
                  return (
                    <button
                      key={option}
                      type="button"
                      title={isLocked ? 'Studio' : ''}
                      onClick={() => {
                        if (!isLocked) setQuality(option)
                        else setToast('Studio quality is available on the Peaches page')
                      }}
                      aria-pressed={quality === option}
                      className={`min-h-11 rounded-2xl border p-4 text-left ${quality === option ? 'border-primary bg-accent' : 'border-border hover:bg-muted/40'}`}
                    >
                      <span className="block text-sm font-medium">
                        {option === '720p' ? 'Preview · watermarked' : 'Clean · no watermark'}
                        {isLocked && (
                          <span className="ml-2 inline-flex items-center gap-1 text-xs">
                            <LockKeyhole aria-hidden="true" className="size-3" />Studio
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {option === '720p' ? 'Ready to review' : 'Full-resolution export'}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
              <h2 className="font-semibold">Your summary</h2>
              <div className="mt-4 flex flex-col gap-3 border-b border-border pb-4 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Length</span>
                  <span>{isLive && liveTemplate ? `${selectedDuration.replace('s', '')} seconds` : `${scene.durationSeconds} seconds`}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Quality</span>
                  <span>{quality}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Render cost</span>
                  {canTrial ? (
                    <span>Free · 1 of 1</span>
                  ) : (
                    <span className="inline-flex items-center gap-1"><PeachIcon />{cost} Peaches</span>
                  )}
                </div>
              </div>
              <div className="flex justify-between pt-4 text-sm font-medium">
                <span>Balance after render</span>
                <span>{Math.max(0, peaches - cost).toLocaleString()} Peaches</span>
              </div>
              {!canTrial && peaches < cost && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Short by {(cost - peaches).toLocaleString()} Peaches —{' '}
                  <Link href="/peaches" className="inline-flex min-h-11 items-center underline">top up on the Peaches page</Link>
                </p>
              )}
              {submitError && (
                <p role="alert" className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {submitError}
                </p>
              )}
              <button
                type="button"
                disabled={!canGenerate}
                onClick={() => void generate()}
                className="mt-5 min-h-11 w-full rounded-full bg-primary px-5 py-3.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:bg-secondary disabled:text-muted-foreground"
              >
                {submitting ? 'Starting render…' : canTrial ? 'Create free preview' : `Generate · ${cost} Peaches`}
              </button>
              {!canGenerate && !submitting && (
                <p className="mt-3 text-center text-xs leading-5 text-muted-foreground">
                  {templateMissing ? (
                    <>This scene template is not ready yet.</>
                  ) : locked ? (
                    <>This scene needs the Studio plan. <Link href="/#pricing" className="inline-flex min-h-11 items-center underline">See plans</Link></>
                  ) : !ready ? (
                    'Add a photo — or pick a saved one — to continue.'
                  ) : !allConsented ? (
                    'Confirm you have permission to use each photo.'
                  ) : (
                    <>Not enough Peaches for this render. <Link href="/peaches" className="inline-flex min-h-11 items-center underline">Top up on the Peaches page</Link></>
                  )}
                </p>
              )}
            </section>
          </div>
        </div>
      </div>
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          {toast} · <Link href="/peaches" className="inline-flex min-h-11 items-center underline">Peaches</Link>
        </div>
      )}
      <Footer />
    </main>
  )
}
