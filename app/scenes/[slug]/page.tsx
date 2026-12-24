'use client'

import Link from 'next/link'
import { notFound, useParams } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Clock, LockKeyhole } from 'lucide-react'
import { Footer, Navbar, PriceTag, SceneCard, VideoPlaceholder } from '@/components/peach-ui'
import { findSceneOrNull, scenes } from '@/lib/data'
import catalogMap from '@/templates/beta/catalog_map.json'
import { cleanUnlockCost, quoteFor } from '@/lib/pricing'
import { useUser } from '@/lib/user-context'
import { track } from '@/lib/analytics'

type LiveSceneDetailResponse = {
  pricing?: { base720p: number; base1080p: number; cleanUnlock: number }
  template?: {
    templateSlug: string
    actorCount: 1 | 2 | 3
    availableDurations: Array<'5s' | '8s'>
    defaultDuration: '5s' | '8s'
  } | null
}

const INITIAL_BETA_CATALOG: Record<string, { hasTemplate?: boolean; defaultDuration?: '5s' | '8s' }> = (() => {
  const mappings = catalogMap.mappings as Record<string, { defaultDuration?: '5s' | '8s' } | undefined>
  const out: Record<string, { hasTemplate?: boolean; defaultDuration?: '5s' | '8s' }> = {}
  for (const item of scenes) {
    const m = mappings[item.slug]
    out[item.slug] = m ? { hasTemplate: true, defaultDuration: m.defaultDuration ?? '5s' } : { hasTemplate: false }
  }
  return out
})()

export default function SceneDetailPage() {
  const { slug } = useParams<{ slug: string }>()
  const scene = findSceneOrNull(slug)
  const { mode, plan, planTier } = useUser()
  const isSupabase = mode === 'supabase'
  const trackedScene = useRef<string | null>(null)
  const [liveDetail, setLiveDetail] = useState<LiveSceneDetailResponse | null>(null)
  const [detailLoaded, setDetailLoaded] = useState(!isSupabase)
  const [liveCatalog, setLiveCatalog] = useState<Record<string, { hasTemplate?: boolean; defaultDuration?: '5s' | '8s' }>>(() =>
    isSupabase ? INITIAL_BETA_CATALOG : {},
  )

  useEffect(() => {
    if (!scene || trackedScene.current === scene.slug) return
    trackedScene.current = scene.slug
    track('scene_viewed', { scene: scene.slug })
  }, [scene])

  useEffect(() => {
    if (!isSupabase || !scene) return
    let active = true
    const loadDetail = async () => {
      try {
        const [detailRes, listRes] = await Promise.all([
          fetch(`/api/scenes/${encodeURIComponent(scene.slug)}`, { cache: 'no-store' }),
          fetch('/api/scenes?limit=48', { cache: 'no-store' }),
        ])
        if (detailRes.ok && active) {
          const data = (await detailRes.json()) as LiveSceneDetailResponse
          if (active) setLiveDetail(data)
        }
        if (listRes.ok && active) {
          const listData = (await listRes.json()) as {
            items?: Array<{ slug: string; hasTemplate?: boolean; defaultDuration?: '5s' | '8s' }>
          }
          if (active && listData.items) {
            const next: Record<string, { hasTemplate?: boolean; defaultDuration?: '5s' | '8s' }> = {}
            for (const item of listData.items) {
              next[item.slug] = { hasTemplate: item.hasTemplate, defaultDuration: item.defaultDuration }
            }
            setLiveCatalog(next)
          }
        }
      } catch {
        // fallback cleanly to static metadata if offline
      } finally {
        if (active) setDetailLoaded(true)
      }
    }
    void loadDetail()
    return () => {
      active = false
    }
  }, [isSupabase, scene])

  if (!scene) notFound()

  const fallbackTemplate = isSupabase
    ? ((catalogMap.mappings as Record<string, LiveSceneDetailResponse['template'] | undefined>)[scene.slug] ?? null)
    : null
  const template = isSupabase ? (detailLoaded ? (liveDetail?.template ?? null) : fallbackTemplate) : null
  const templateMissing = isSupabase && (detailLoaded ? !template : !fallbackTemplate)
  const displayDurationSec = isSupabase && template ? Number(template.defaultDuration.replace('s', '')) : scene.durationSeconds
  const displayRefCount = isSupabase && template ? template.actorCount : scene.referenceCount
  const previewCost = isSupabase && liveDetail?.pricing ? liveDetail.pricing.base720p : quoteFor(scene, '720p')
  const cleanCost = isSupabase && liveDetail?.pricing ? liveDetail.pricing.base1080p : quoteFor(scene, '1080p')
  const unlockCost = isSupabase && liveDetail?.pricing ? liveDetail.pricing.cleanUnlock : cleanUnlockCost(scene)

  const locked = isSupabase
    ? !scene.isTryFree && scene.requiredPlan === 'Studio' && (planTier === 'free' || planTier === 'starter')
    : scene.requiredPlan === 'Studio' && plan === 'Starter'

  const more = scenes
    .filter(item => item.id !== scene.id && item.categories.some(category => scene.categories.includes(category)))
    .slice(0, 4)

  const features = isSupabase
    ? [
        'AI-personalized facial likeness with natural lighting match',
        'A watermarked 720p preview before your clean 1080p export',
        'Your render saved privately in Library for easy access',
      ]
    : [
        'A polished, personalized scene with original audio',
        'A watermarked preview before your clean export',
        'Your render saved in Library for easy access',
      ]

  const displayScene =
    displayDurationSec !== scene.durationSeconds || displayRefCount !== scene.referenceCount
      ? { ...scene, durationSeconds: displayDurationSec as 8 | 15, referenceCount: displayRefCount as 1 | 2 | 3 }
      : scene

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto max-w-[1180px] px-5 pb-20 pt-28 md:px-8 md:pt-32">
        <div className="mb-7 flex items-center text-sm text-muted-foreground">
          <Link href="/" className="inline-flex min-h-11 items-center hover:text-foreground">
            Explore
          </Link>
          <span className="px-2">/</span>
          <span className="text-foreground">{scene.title}</span>
        </div>

        <div className="grid items-start gap-9 lg:grid-cols-[1.1fr_.9fr]">
          <div>
            <div className="relative">
              <VideoPlaceholder scene={displayScene} className="rounded-[26px] shadow-sm" />
              <div className="absolute left-4 top-4 flex gap-2">
                {scene.isNew && (
                  <span className="rounded-full bg-card/95 px-3 py-1.5 text-xs font-medium text-accent-foreground">
                    New
                  </span>
                )}
                {scene.isTryFree && (
                  <span className="rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">
                    Try free
                  </span>
                )}
                {templateMissing && (
                  <span className="rounded-full bg-card/95 px-3 py-1.5 text-xs font-medium text-muted-foreground">
                    Coming soon
                  </span>
                )}
              </div>
              <span className="absolute right-4 top-4 rounded-full bg-black/65 px-3 py-1.5 text-xs text-white">
                {displayDurationSec}s
              </span>
              <span className="absolute bottom-4 right-4 rounded-full bg-black/65 px-3 py-1.5 text-xs text-white">
                {displayRefCount} {displayRefCount === 1 ? 'photo' : 'photos'}
              </span>
            </div>

            <section className="mt-8">
              <h2 className="text-xl font-semibold tracking-tight">What you get</h2>
              <ul className="mt-4 flex flex-col gap-3 text-sm text-muted-foreground">
                {features.map(item => (
                  <li key={item} className="flex gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <div>
            <div className="flex flex-wrap gap-2">
              {scene.categories.map(category => (
                <span key={category} className="rounded-full bg-accent px-3 py-1.5 text-xs text-accent-foreground">
                  {category}
                </span>
              ))}
            </div>
            <h1 className="mt-4 text-balance text-4xl font-semibold tracking-[-.06em]">{scene.title}</h1>
            <p className="mt-2 text-lg text-muted-foreground">{scene.tagline}</p>
            <p className="mt-4 text-sm leading-7 text-muted-foreground">{scene.description}</p>

            <div className="mt-6 grid grid-cols-2 gap-3">
              {[
                ['Duration', isSupabase && template ? `${displayDurationSec} seconds (Beta)` : `${displayDurationSec} seconds`],
                ['Photos needed', `${displayRefCount} ${displayRefCount === 1 ? 'photo' : 'photos'}`],
                ['Best for', scene.cast],
                ['Output', isSupabase ? 'MP4 · 720p preview & 1080p master' : 'MP4 · original audio · watermarked preview'],
              ].map(([label, value]) => (
                <div key={label} className="rounded-2xl border border-border bg-card p-4">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="mt-1 text-sm font-medium">{value}</p>
                </div>
              ))}
            </div>

            {templateMissing && (
              <div role="status" className="mt-5 rounded-2xl border border-border bg-accent/60 p-4 text-xs leading-5 text-foreground">
                <p className="flex items-center gap-1.5 font-semibold">
                  <Clock className="size-4 text-primary" aria-hidden="true" />
                  Template coming soon in Beta
                </p>
                <p className="mt-1 text-muted-foreground">
                  This scene is part of our upcoming catalog. Try our active Beta templates now:{' '}
                  <Link href="/scenes/soft-focus" className="font-medium text-foreground underline">Soft focus</Link>,{' '}
                  <Link href="/scenes/somewhere-together" className="font-medium text-foreground underline">Somewhere together</Link>, or{' '}
                  <Link href="/scenes/holiday-at-home" className="font-medium text-foreground underline">Holiday at home</Link>.
                </p>
              </div>
            )}

            <div className="mt-6 rounded-2xl border border-border bg-card p-5">
              <div className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="text-muted-foreground">720p preview</span>
                {scene.isTryFree ? <span className="font-medium">Free with your trial</span> : <PriceTag amount={previewCost} />}
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-border py-3 text-sm">
                <span className="text-muted-foreground">Clean 1080p</span>
                {scene.isTryFree ? <span className="text-muted-foreground">After the preview</span> : <PriceTag amount={cleanCost} />}
              </div>
              {locked && (
                <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <LockKeyhole className="size-3.5" aria-hidden="true" />
                  Included in Studio ·{' '}
                  <Link href="/#pricing" className="inline-flex min-h-11 items-center text-primary underline">
                    See plans
                  </Link>
                </p>
              )}
              <p className="mt-2 border-t border-border pt-3 text-xs text-muted-foreground">
                Unlocking clean 1080p from a finished preview costs {unlockCost} Peaches.
              </p>
            </div>

            {templateMissing ? (
              <Link
                href="/create/soft-focus"
                className="mt-5 flex min-h-11 items-center justify-center rounded-full bg-secondary px-5 py-3.5 text-center text-sm font-medium text-foreground hover:bg-muted"
              >
                Coming soon — try Soft focus instead
              </Link>
            ) : (
              <Link
                href={locked ? '/peaches' : `/create/${scene.slug}`}
                className={`mt-5 flex min-h-11 items-center justify-center rounded-full px-5 py-3.5 text-center text-sm font-medium ${
                  locked ? 'bg-secondary text-foreground hover:bg-muted' : 'bg-primary text-primary-foreground hover:bg-primary-hover'
                }`}
              >
                {locked ? 'Studio plan required' : 'Create with this scene'}
              </Link>
            )}

            <Link
              href="/#scenes"
              className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-full border border-border px-5 py-3 text-sm hover:bg-muted"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back to explore
            </Link>
          </div>
        </div>

        <section className="mt-16">
          <h2 className="mb-6 text-2xl font-semibold tracking-tight">More like this</h2>
          <div className="grid gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
            {more.map((item, index) => {
              const live = liveCatalog[item.slug]
              return (
                <SceneCard
                  key={item.id}
                  scene={item}
                  index={index}
                  hasTemplate={isSupabase ? live?.hasTemplate : undefined}
                  durationOverride={isSupabase && live?.defaultDuration ? Number(live.defaultDuration.replace('s', '')) : undefined}
                />
              )
            })}
          </div>
        </section>
      </div>
      <Footer />
    </main>
  )
}
