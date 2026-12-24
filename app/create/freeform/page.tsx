'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Check, LockKeyhole, Play, Sparkles, X } from 'lucide-react'
import { Footer, Navbar, PeachIcon } from '@/components/peach-ui'
import { PhotoPicker } from '@/components/photo-picker'
import { usePhotos } from '@/lib/photos-context'
import { useRenders } from '@/lib/renders-context'
import { useUser } from '@/lib/user-context'
import { freeformPlanLocked, freeformQuote, type FreeformQuality } from '@/lib/pricing'
import {
  fetchFreeformQuote,
  fetchFreeformRuntimeConfig,
  requestPromptEnhance,
  submitFreeformRender,
  uploadReferenceVideoFile,
  type FreeformMood,
} from '@/lib/freeform-client'
import { track } from '@/lib/analytics'
import { flags } from '@/lib/flags'
import { SignInRequired } from '@/components/sign-in-required'

const qualities: FreeformQuality[] = ['480p', '720p', '1080p']
const moods: Array<{ id: FreeformMood; label: string }> = [
  { id: 'intimate', label: 'Intimate' },
  { id: 'editorial', label: 'Editorial' },
  { id: 'cinematic', label: 'Cinematic' },
]

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `freeform-${crypto.randomUUID()}`
  }
  return `freeform-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

const tintFor = (text: string, length: number) => {
  let hash = length * 19
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const hue = hash % 360
  return `linear-gradient(135deg,hsl(${hue} 32% 62%),hsl(${(hue + 38) % 360} 48% 82%) 58%,hsl(${(hue + 340) % 360} 40% 55%))`
}

export default function FreeformPage() {
  const router = useRouter()
  const fileRef = useRef<HTMLInputElement>(null)
  const userTouchedLength = useRef(false)
  const { peaches, plan, hydrated, signedIn, mode: authMode, spend, refreshMe } = useUser()
  const isLive = authMode === 'supabase' && signedIn
  const { setRenders } = useRenders()
  const { markUsed } = usePhotos()

  const [liveConfigState, setLiveConfigState] = useState<{ loaded: boolean; live: boolean }>({
    loaded: false,
    live: false,
  })
  const configLoaded = !isLive || liveConfigState.loaded
  const freeformLive = !isLive || liveConfigState.live
  const [mode, setMode] = useState<'video' | 'photo'>('video')
  const [mood, setMood] = useState<FreeformMood>('intimate')
  const [prompt, setPrompt] = useState('')
  const [length, setLength] = useState(8)
  const [quality, setQuality] = useState<FreeformQuality>('720p')
  const [photo, setPhoto] = useState<{ id: string; name: string; tint: string; saved: boolean } | null>(null)
  const [consent, setConsent] = useState(false)
  const [reference, setReference] = useState<{ name: string; seconds: number; r2Key?: string } | null>(null)
  const [refUploading, setRefUploading] = useState(false)
  const [refError, setRefError] = useState('')
  const [suggestion, setSuggestion] = useState('')
  const [tips, setTips] = useState<string[]>([])
  const [enhancing, setEnhancing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [liveQuote, setLiveQuote] = useState<{ peachesCost: number; locked: boolean; canAfford: boolean } | null>(null)
  const [upgrade, setUpgrade] = useState(false)
  const [toast, setToast] = useState('')
  const idemKeyRef = useRef<string>(makeIdempotencyKey())

  useEffect(() => {
    if (!hydrated || userTouchedLength.current) return
    setLength(plan === 'Starter' ? 8 : 12)
  }, [hydrated, plan])

  useEffect(() => {
    if (!isLive) return
    let cancelled = false
    fetchFreeformRuntimeConfig()
      .then(cfg => {
        if (!cancelled) {
          setLiveConfigState({ loaded: true, live: cfg.freeformLive })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLiveConfigState({ loaded: true, live: false })
        }
      })
    return () => {
      cancelled = true
    }
  }, [isLive])

  useEffect(() => {
    if (!isLive || !freeformLive) return
    let cancelled = false
    fetchFreeformQuote({
      source: mode === 'photo' ? 'photo' : 'freeform',
      kind: mode,
      durationSeconds: length,
      quality,
      refVideoSeconds: mode === 'video' ? reference?.seconds ?? 0 : 0,
      hasPhoto: Boolean(photo),
    }).then(q => {
      if (!cancelled && q) setLiveQuote(q)
    })
    return () => {
      cancelled = true
    }
  }, [isLive, freeformLive, mode, length, quality, reference?.seconds, photo])

  useEffect(() => {
    if (!submitting) idemKeyRef.current = makeIdempotencyKey()
  }, [mode, prompt, length, quality, photo?.id, reference?.r2Key]) // eslint-disable-line react-hooks/exhaustive-deps

  const tint = useMemo(() => tintFor(prompt, length), [prompt, length])
  const fallbackCost = freeformQuote({
    durationSeconds: length,
    quality,
    refVideoSeconds: mode === 'video' ? reference?.seconds ?? 0 : 0,
    kind: mode,
    hasPhoto: Boolean(photo),
  })
  const cost = isLive && liveQuote ? liveQuote.peachesCost : fallbackCost
  const locked = isLive && liveQuote ? liveQuote.locked : freeformPlanLocked(plan, length, quality, mode)
  const canAfford = isLive && liveQuote ? liveQuote.canAfford : peaches >= cost
  const hasPromptOrPhoto = mode === 'photo'
    ? flags.photoMode && Boolean(photo) && prompt.trim().length > 0
    : prompt.trim().length > 0
  const canGenerate = !submitting && !refUploading && !locked && hasPromptOrPhoto && (!photo || consent) && canAfford

  const selectQuality = (next: FreeformQuality) => {
    if (freeformPlanLocked(plan, length, next, mode)) {
      setUpgrade(true)
      return
    }
    setQuality(next)
  }

  const addReference = async (file?: File) => {
    if (!file) return
    setRefError('')
    const localCheck = await new Promise<{ ok: true; seconds: number } | { ok: false; error: string }>(resolve => {
      const video = document.createElement('video')
      video.preload = 'metadata'
      video.onloadedmetadata = () => {
        URL.revokeObjectURL(video.src)
        if (video.duration > 5) {
          resolve({ ok: false, error: 'Keep the reference video at 5 seconds or shorter.' })
        } else {
          resolve({ ok: true, seconds: Math.max(1, Math.round(video.duration)) })
        }
      }
      video.onerror = () => {
        URL.revokeObjectURL(video.src)
        resolve({ ok: false, error: 'Could not read that video file. Choose an MP4, WebM, or MOV clip.' })
      }
      video.src = URL.createObjectURL(file)
    })

    if (!localCheck.ok) {
      setRefError(localCheck.error)
      setReference(null)
      return
    }

    if (!isLive) {
      setReference({ name: file.name, seconds: localCheck.seconds })
      return
    }

    setRefUploading(true)
    try {
      const uploaded = await uploadReferenceVideoFile(file)
      if (!uploaded.ok) {
        setRefError(uploaded.error)
        setReference(null)
        return
      }
      setReference({ name: file.name, seconds: uploaded.seconds, r2Key: uploaded.key })
    } finally {
      setRefUploading(false)
    }
  }

  const enhance = async () => {
    if (!prompt.trim() || enhancing) return
    if (!isLive) {
      setSuggestion(
        `${prompt.trim().replace(/[.!?]+$/, '')}, vertical 9:16 portrait frame, gentle slow camera push with soft window light and lifelike movement.`,
      )
      return
    }
    setEnhancing(true)
    try {
      const res = await requestPromptEnhance({
        prompt: prompt.trim(),
        kind: mode,
        hasRefVideo: mode === 'video' && Boolean(reference),
        hasPhoto: Boolean(photo),
        mood,
      })
      if (res.ok) {
        setSuggestion(res.enhanced)
        setTips(res.tips)
      } else {
        setToast(res.error)
        window.setTimeout(() => setToast(''), 2500)
      }
    } finally {
      setEnhancing(false)
    }
  }

  const generate = async () => {
    if (!canGenerate) return
    setSubmitError('')

    if (isLive) {
      setSubmitting(true)
      try {
        const res = await submitFreeformRender({
          mode,
          prompt: prompt.trim(),
          quality,
          durationSeconds: length,
          photoId: photo?.id,
          referenceVideoKey: reference?.r2Key,
          referenceVideoDurationSeconds: reference?.seconds,
          idempotencyKey: idemKeyRef.current,
        })
        if (!res.ok) {
          setSubmitError(res.error)
          setToast(res.error)
          window.setTimeout(() => setToast(''), 3200)
          return
        }
        track(mode === 'photo' ? 'photo_mode_used' : 'freeform_used', { quality })
        track('render_started', { source: mode })
        await refreshMe()
        router.push(`/jobs/${res.renderId}`)
      } finally {
        setSubmitting(false)
      }
      return
    }

    track(mode === 'photo' ? 'photo_mode_used' : 'freeform_used', { quality })
    if (!spend(cost, mode === 'photo' ? 'Custom photo' : 'Custom video')) {
      setToast('Not enough Peaches')
      window.setTimeout(() => setToast(''), 2200)
      return
    }
    if (photo?.saved) markUsed(photo.id)
    const id = `render-${Date.now()}`
    const isPhoto = mode === 'photo'
    track('render_started', { source: mode })
    setRenders(current => [
      {
        id,
        sceneId: null,
        quality,
        status: 'processing',
        progress: 0,
        peachesCost: cost,
        unlocked: isPhoto || quality === '1080p',
        refunded: false,
        createdAt: new Date().toISOString(),
        kind: mode,
        title: isPhoto ? 'Custom photo' : 'Custom scene',
        prompt: prompt.trim() || undefined,
        source: isPhoto ? 'photo' : 'freeform',
        durationSeconds: isPhoto ? undefined : length,
        referenceVideoSeconds: reference?.seconds ?? 0,
        hasPhoto: Boolean(photo),
      },
      ...current,
    ])
    router.push(`/jobs/${id}`)
  }

  const disabledHint = mode === 'photo'
    ? !flags.photoMode
      ? 'Photo mode is currently unavailable.'
      : !photo
        ? 'Add a photo to continue.'
        : !prompt.trim()
          ? 'Describe your photo styling or lighting to continue.'
          : !consent
            ? 'Confirm you have permission to use this photo.'
            : ''
    : photo && !consent
      ? 'Confirm you have permission to use this photo.'
      : !prompt.trim()
        ? 'Describe your scene to continue.'
        : ''

  if (!signedIn) {
    return (
      <SignInRequired
        title="Sign in to use Freeform"
        note="Sign in to describe your scene, choose quality and duration, and create custom videos or stills."
      />
    )
  }

  if (isLive && !configLoaded) {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto max-w-xl px-5 py-40 text-center text-sm text-muted-foreground">
          Checking studio availability…
        </section>
        <Footer />
      </main>
    )
  }

  if (authMode === 'supabase' && !freeformLive) {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto max-w-xl px-5 py-40 text-center">
          <p className="text-xs font-semibold uppercase tracking-[.15em] text-accent-foreground">Beta notice</p>
          <h1 className="mt-2 text-3xl font-semibold">Freeform is coming soon</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Custom prompt and reference-video generation is not enabled in Beta yet. Pick one of our ready templates to create a video now.
          </p>
          <Link
            href="/#scenes"
            className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-6 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
          >
            Explore templates
          </Link>
        </section>
        <Footer />
      </main>
    )
  }

  if (!flags.freeform) {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto max-w-xl px-5 py-40 text-center">
          <h1 className="text-3xl font-semibold">Freeform is unavailable</h1>
          <Link href="/" className="mt-5 inline-flex min-h-11 items-center underline">Browse scenes</Link>
        </section>
        <Footer />
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1180px] px-5 pb-16 pt-28 md:px-8 md:pt-32">
        <Link href="/" className="mb-6 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" />Explore
        </Link>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.15em] text-accent-foreground">Make it yours</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-.05em] sm:text-4xl">Freeform studio</h1>
          </div>
          <div role="group" aria-label="Create mode" className="flex rounded-full border border-border bg-card p-1">
            <button
              type="button"
              onClick={() => setMode('video')}
              aria-pressed={mode === 'video'}
              className={`inline-flex min-h-11 items-center rounded-full px-5 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring ${mode === 'video' ? 'bg-primary text-primary-foreground' : ''}`}
            >
              Video
            </button>
            {flags.photoMode && (
              <button
                type="button"
                onClick={() => {
                  setMode('photo')
                  setQuality(current => (current === '480p' ? '720p' : current))
                }}
                aria-pressed={mode === 'photo'}
                className={`inline-flex min-h-11 items-center rounded-full px-5 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring ${mode === 'photo' ? 'bg-primary text-primary-foreground' : ''}`}
              >
                Photo
              </button>
            )}
          </div>
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[.82fr_1.18fr]">
          <aside className="order-2 lg:sticky lg:top-24 lg:order-1">
            <section className="rounded-[24px] border border-border bg-card p-4 sm:p-5">
              <div className="relative aspect-video overflow-hidden rounded-[18px]" style={{ backgroundImage: tint }}>
                <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-white/10" />
                <span className="absolute left-3 top-3 rounded-full bg-background/80 px-3 py-1 text-xs font-medium">
                  {mode === 'photo' ? 'Still preview' : 'Your preview'}
                </span>
                <span className="absolute left-1/2 top-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white/60 bg-white/25 text-white">
                  <Play aria-hidden="true" className="ml-0.5 size-4 fill-current" />
                </span>
              </div>
              <h2 className="mt-5 text-lg font-semibold">Your estimate</h2>
              <div className="mt-4 flex flex-col gap-3 border-b border-border pb-4 text-sm">
                {mode === 'video' && (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">
                      Output {length}s × {quality === '480p' ? 12 : quality === '720p' ? 25 : 50}
                    </span>
                    <span className="tabular-nums">{length * (quality === '480p' ? 12 : quality === '720p' ? 25 : 50)} Peaches</span>
                  </div>
                )}
                {reference && mode === 'video' && (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Reference video {reference.seconds}s × 110</span>
                    <span className="tabular-nums">{reference.seconds * 110} Peaches</span>
                  </div>
                )}
                {photo && (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Photo</span>
                    <span className="tabular-nums">{mode === 'photo' ? cost : 30} Peaches</span>
                  </div>
                )}
                {mode === 'photo' && !photo && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Photo · {quality} still</span>
                    <span className="tabular-nums">{cost} Peaches</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between py-4 text-sm font-semibold">
                <span>Total</span>
                <span className="inline-flex items-center gap-1.5 tabular-nums"><PeachIcon />{cost} Peaches</span>
              </div>
              <p className="flex justify-between text-xs text-muted-foreground">
                <span>Balance after</span>
                <span className="tabular-nums">{Math.max(0, peaches - cost).toLocaleString()} Peaches</span>
              </p>
              {submitError && (
                <p role="alert" className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {submitError}
                </p>
              )}
              <button
                type="button"
                onClick={() => void generate()}
                disabled={!canGenerate}
                className="mt-5 min-h-11 w-full rounded-full bg-primary px-5 py-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-secondary disabled:text-muted-foreground"
              >
                {submitting ? `Starting ${mode}…` : `Generate ${mode}`}
              </button>
              {!canGenerate && !locked && peaches >= cost && disabledHint && (
                <p className="mt-3 text-center text-xs text-muted-foreground">{disabledHint}</p>
              )}
              {peaches < cost && (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Not enough Peaches — <Link href="/peaches" className="inline-flex min-h-11 items-center underline">top up on the Peaches page</Link>
                </p>
              )}
              {locked && (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Studio plan required · <Link href="/peaches" className="inline-flex min-h-11 items-center underline">See upgrade options</Link>
                </p>
              )}
            </section>
          </aside>

          <div className="order-1 flex flex-col gap-5 lg:order-2">
            <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-semibold">{mode === 'video' ? 'Describe your scene' : 'Photo mode'}</h2>
                <div role="group" aria-label="Lighting mood" className="flex gap-1 rounded-full border border-border bg-background p-1">
                  {moods.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setMood(item.id)}
                      aria-pressed={mood === item.id}
                      className={`min-h-11 rounded-full px-3 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring ${mood === item.id ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {mode === 'video' ? (
                <>
                  <label htmlFor="scene-prompt" className="sr-only">Describe your scene</label>
                  <textarea
                    id="scene-prompt"
                    name="scenePrompt"
                    maxLength={500}
                    value={prompt}
                    onChange={e => setPrompt(e.target.value)}
                    placeholder="e.g. She turns toward the window, pauses, then looks back at the camera. The camera stays still…"
                    className="mt-4 min-h-36 w-full resize-y rounded-2xl border border-border bg-background p-4 text-sm leading-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                    <button
                      type="button"
                      onClick={() => void enhance()}
                      disabled={!prompt.trim() || enhancing}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    >
                      <Sparkles aria-hidden="true" className="size-4" />
                      {enhancing ? 'Enhancing…' : 'Enhance prompt'}
                    </button>
                    <span className="tabular-nums">{prompt.length}/500</span>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm text-muted-foreground">Create a single polished still from your photo.</p>
                  <label htmlFor="photo-prompt" className="mt-4 block text-sm font-medium">Describe your photo</label>
                  <textarea
                    id="photo-prompt"
                    name="photoPrompt"
                    maxLength={500}
                    value={prompt}
                    onChange={e => setPrompt(e.target.value)}
                    placeholder="Describe the look, lighting, or details you want in your still…"
                    className="mt-2 min-h-28 w-full resize-y rounded-2xl border border-border bg-background p-4 text-sm leading-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                    <button
                      type="button"
                      onClick={() => void enhance()}
                      disabled={!prompt.trim() || enhancing}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    >
                      <Sparkles aria-hidden="true" className="size-4" />
                      {enhancing ? 'Enhancing…' : 'Enhance prompt'}
                    </button>
                    <span className="tabular-nums">{prompt.length}/500</span>
                  </div>
                </>
              )}
              {suggestion && (
                <div className="mt-3 rounded-2xl border border-border bg-muted/30 p-4">
                  <p className="text-xs font-semibold">Prompt director suggestion</p>
                  <p className="mt-2 text-sm leading-6">{suggestion}</p>
                  {tips.length > 0 && (
                    <ul className="mt-2 list-disc pl-4 text-xs text-muted-foreground">
                      {tips.map(t => (
                        <li key={t}>{t}</li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPrompt(suggestion.slice(0, 500))
                        setSuggestion('')
                        setTips([])
                        setToast('Prompt enhanced')
                        window.setTimeout(() => setToast(''), 2200)
                      }}
                      className="inline-flex min-h-11 items-center rounded-full bg-primary px-4 py-2 text-xs text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Use this
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSuggestion('')
                        setTips([])
                      }}
                      className="inline-flex min-h-11 items-center rounded-full border border-border px-4 py-2 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Keep mine
                    </button>
                  </div>
                </div>
              )}
            </section>

            <PhotoPicker
              selectedId={photo?.id ?? null}
              onSelect={next => {
                setPhoto(next)
                if (!next) setConsent(false)
              }}
              onConsentChange={setConsent}
            />

            {mode === 'video' && (
              <>
                <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-semibold">
                        Reference video <span className="font-normal text-muted-foreground">(optional)</span>
                      </h2>
                      <p className="mt-1 text-xs text-muted-foreground">Adds 110 Peaches per second. Up to 5 seconds.</p>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime"
                      aria-label="Upload reference video"
                      onChange={e => void addReference(e.target.files?.[0])}
                      className="sr-only"
                    />
                  </div>
                  {reference ? (
                    <div className="mt-4 flex items-center justify-between rounded-xl bg-muted/50 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate">{reference.name} · {reference.seconds}s</span>
                      <button
                        type="button"
                        aria-label="Remove reference video"
                        onClick={() => setReference(null)}
                        className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <X aria-hidden="true" className="size-4" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={refUploading}
                      onClick={() => fileRef.current?.click()}
                      className="mt-4 min-h-11 w-full rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted-foreground hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    >
                      {refUploading ? 'Uploading reference clip…' : 'Add a short reference video'}
                    </button>
                  )}
                  {refError && <p role="alert" className="mt-2 text-xs text-destructive">{refError}</p>}
                </section>

                <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
                  <div className="flex items-end justify-between gap-4">
                    <h2 className="font-semibold">Length</h2>
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">{length}s</span>
                  </div>
                  <input
                    aria-label="Video length in seconds"
                    type="range"
                    min={5}
                    max={30}
                    step={1}
                    value={length}
                    onChange={e => {
                      userTouchedLength.current = true
                      setLength(Number(e.target.value))
                    }}
                    className="mt-5 min-h-11 w-full accent-primary"
                  />
                  <div className="relative mt-1 h-5 text-xs text-muted-foreground">
                    {(['5s', '8s', '15s', '30s'] as const).map(label => (
                      <span
                        key={label}
                        className="absolute top-0 inline-flex -translate-x-1/2 items-center gap-1 whitespace-nowrap first:translate-x-0 last:-translate-x-full"
                        style={{ left: `${((Number.parseInt(label, 10) - 5) / 25) * 100}%` }}
                      >
                        {label}
                        {label === '8s' && plan === 'Starter' && (
                          <LockKeyhole aria-label="Starter limit" className="size-3" />
                        )}
                      </span>
                    ))}
                  </div>
                </section>
              </>
            )}

            <section className="rounded-[24px] border border-border bg-card p-5 sm:p-6">
              <h2 className="font-semibold">Quality</h2>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {(mode === 'photo' ? (['720p', '1080p'] as FreeformQuality[]) : qualities).map(option => {
                  const isLocked = freeformPlanLocked(plan, length, option, mode)
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => selectQuality(option)}
                      aria-pressed={quality === option}
                      title={isLocked ? 'Studio' : ''}
                      className={`min-h-11 rounded-xl border p-3 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring ${quality === option ? 'border-primary bg-accent' : 'border-border'} ${isLocked ? 'opacity-70' : ''}`}
                    >
                      <span className="flex items-center gap-1.5">
                        {option}
                        {isLocked && <LockKeyhole aria-label="Studio" className="size-3" />}
                      </span>
                      {isLocked && <span className="text-xs text-muted-foreground">Studio</span>}
                    </button>
                  )
                })}
              </div>
              {upgrade && (
                <p className="mt-3 text-xs text-muted-foreground">
                  That option needs Studio.{' '}
                  <Link href="/peaches" className="inline-flex min-h-11 items-center underline">View upgrade options</Link>
                  <button type="button" onClick={() => setUpgrade(false)} className="ml-2 inline-flex min-h-11 items-center px-2 underline">
                    Dismiss
                  </button>
                </p>
              )}
            </section>
          </div>
        </div>
      </div>
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          <Check aria-hidden="true" className="mr-2 inline size-4" />{toast}
        </div>
      )}
      <Footer />
    </main>
  )
}
