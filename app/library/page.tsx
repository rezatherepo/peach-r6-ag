'use client'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, Plus } from 'lucide-react'
import { Navbar, Footer, VideoPlaceholder } from '@/components/peach-ui'
import { findScene } from '@/lib/data'
import { useRenders } from '@/lib/renders-context'
import { useFocusTrap } from '@/lib/use-focus-trap'
import { useUser } from '@/lib/user-context'
import { SignInRequired } from '@/components/sign-in-required'
import { downloadRenderPoster } from '@/lib/poster-download'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'

type LiveRenderItem = {
  id: string
  shortId: string
  kind: 'video' | 'photo'
  source: 'scene' | 'freeform' | 'photo'
  sceneId: string | null
  sceneSlug: string | null
  title: string | null
  quality: string
  status: string
  progress: number
  peachesCost: number
  peachesRefunded: boolean
  createdAt: string
}

const ACTIVE_STATUSES = new Set(['queued', 'preprocessing', 'rendering', 'postprocessing', 'moderating'])

function normalizeStatus(status: string): string {
  return ACTIVE_STATUSES.has(status) ? 'processing' : status
}

export default function LibraryPage() {
  const { signedIn, mode } = useUser()
  const isLive = mode === 'supabase' && signedIn
  const { renders, setRenders } = useRenders()
  const [liveItems, setLiveItems] = useState<LiveRenderItem[]>([])
  const [filter, setFilter] = useState('All')
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(Boolean(confirm), dialogRef, () => setConfirm(null))
  const [menu, setMenu] = useState<string | null>(null)

  const notify = (s: string) => {
    setToast(s)
    setTimeout(() => setToast(''), 2200)
  }

  const fetchLive = useCallback(async () => {
    try {
      const res = await fetch('/api/renders?limit=100', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { items?: LiveRenderItem[] }
      if (Array.isArray(data.items)) setLiveItems(data.items)
    } catch {
      // ignore transient network error
    }
  }, [])

  useEffect(() => {
    if (!isLive) return
    void fetchLive()
    const supabase = createSupabaseBrowserClient()
    const channel = supabase
      .channel('library-renders')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'renders' }, () => {
        void fetchLive()
      })
      .subscribe()
    const poll = window.setInterval(() => {
      void fetchLive()
    }, 3000)
    return () => {
      window.clearInterval(poll)
      void supabase.removeChannel(channel)
    }
  }, [isLive, fetchLive])

  const displayList = useMemo(() => {
    if (isLive) {
      return liveItems.map(r => ({
        id: r.id,
        kind: r.kind,
        source: r.source,
        sceneId: r.sceneSlug || r.sceneId,
        title: r.title,
        quality: r.quality,
        status: normalizeStatus(r.status),
        progress: r.progress,
        peachesCost: r.peachesCost,
        refunded: r.peachesRefunded,
        createdAt: r.createdAt,
      }))
    }
    return renders.map(r => ({
      id: r.id,
      kind: r.kind,
      source: r.source,
      sceneId: r.sceneId || null,
      title: r.title || null,
      quality: r.quality,
      status: r.status,
      progress: r.progress,
      peachesCost: r.peachesCost,
      refunded: Boolean(r.refunded),
      createdAt: r.createdAt,
    }))
  }, [isLive, liveItems, renders])

  const filtered = useMemo(
    () =>
      displayList.filter(
        r =>
          (filter === 'All' || r.status === filter.toLowerCase()) &&
          (r.title || findScene(r.sceneId || '').title).toLowerCase().includes(search.toLowerCase()),
      ),
    [displayList, filter, search],
  )

  const shareRender = (id: string) => {
    const url = `${window.location.origin}/jobs/${id}`
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(() => notify('Share link copied'), () => notify(`Share link: ${url}`))
    } else {
      notify(`Share link: ${url}`)
    }
  }

  const handleConfirmDelete = async () => {
    if (!confirm) return
    const targetId = confirm
    setConfirm(null)
    if (isLive) {
      const res = await fetch(`/api/renders/${encodeURIComponent(targetId)}`, { method: 'DELETE' })
      if (!res.ok) {
        notify('Could not delete render')
        return
      }
      await fetchLive()
      notify('Render deleted')
      return
    }
    setRenders(rs => rs.filter(r => r.id !== targetId))
    notify('Render deleted')
  }

  useEffect(() => {
    const welcome = sessionStorage.getItem('peach-welcome-toast')
    if (welcome) {
      sessionStorage.removeItem('peach-welcome-toast')
      notify(welcome)
    }
  }, [])

  if (!signedIn) {
    return <SignInRequired title="Your library is waiting" note="Sign in to see your private renders and previews." />
  }

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="mx-auto max-w-[1280px] px-5 pb-20 pt-28 md:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs text-muted-foreground">Your private studio</p>
            <h1 className="mt-1 text-4xl font-semibold tracking-tight">Library</h1>
            <p className="mt-2 text-sm text-muted-foreground">Your private renders. Only you can see them.</p>
          </div>
          <Link href="/create/freeform" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm text-primary-foreground hover:bg-primary-hover">
            <Plus className="size-4" />Create a video
          </Link>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap gap-2">
            {['All', 'Ready', 'Processing', 'Failed', 'Blocked'].map(f => (
              <button key={f} onClick={() => setFilter(f)} className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 py-2 text-sm ${filter === f ? 'bg-primary text-primary-foreground' : 'border border-border text-muted-foreground hover:text-foreground'}`}>
                {f}{f === 'All' && <span>{displayList.length}</span>}
              </button>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-2 rounded-full border border-border px-3 py-2 text-sm">
            <Search className="size-4 text-muted-foreground" />
            <input aria-label="Search renders" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search renders" className="w-36 bg-transparent outline-none" />
          </label>
        </div>
        <div className="mt-5 flex gap-5 text-xs text-muted-foreground">
          <span>{displayList.filter(r => r.status === 'ready').length} ready</span>
          <span>{displayList.filter(r => r.status === 'processing').length} processing</span>
          <span>{displayList.filter(r => r.status === 'failed').length} failed</span>
          <span>{displayList.filter(r => r.status === 'blocked').length} blocked</span>
        </div>
        {filtered.length ? (
          <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map(r => {
              const scene = r.sceneId ? findScene(r.sceneId) : null
              return (
                <article key={r.id} className="overflow-hidden rounded-2xl border border-border bg-card">
                  <Link href={`/jobs/${r.id}`}>
                    <div className="relative">
                      {scene ? (
                        <VideoPlaceholder scene={scene} centerPlay={false} />
                      ) : (
                        <div className="relative aspect-video overflow-hidden rounded-[20px]" style={{ backgroundImage: 'linear-gradient(135deg,var(--accent),var(--secondary) 58%,var(--muted))' }} />
                      )}
                      {r.kind === 'photo' && <span className="absolute left-3 top-3 rounded-full bg-background/90 px-2.5 py-1 text-xs">Still</span>}
                      <span className="absolute right-3 top-3 rounded-full bg-background/90 px-2.5 py-1 text-xs">
                        {r.status === 'processing' ? `${r.progress}%` : r.status === 'failed' ? (r.refunded ? 'Failed · refunded' : 'Failed') : r.status === 'blocked' ? 'Blocked' : r.status === 'canceled' ? 'Canceled' : 'Ready'}
                      </span>
                    </div>
                  </Link>
                  <div className="p-4">
                    <div className="flex items-start justify-between">
                      <div>
                        <h2 className="font-medium">{r.title || scene?.title || 'Custom scene'}</h2>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {r.source === 'freeform' && <span className="rounded-full bg-muted px-2 py-0.5">Custom</span>}
                          {r.kind === 'photo' && <span className="rounded-full bg-muted px-2 py-0.5">Still</span>}
                          {scene && <span>{scene.cast}</span>}
                          <span>{new Date(r.createdAt).toLocaleDateString()} · {r.quality}</span>
                        </div>
                      </div>
                      <div className="relative">
                        <button aria-label={`More actions for ${r.title || scene?.title || 'render'}`} onClick={() => setMenu(menu === r.id ? null : r.id)} className="grid size-11 place-items-center rounded-full hover:bg-muted">⋯</button>
                        {menu === r.id && (
                          <div className="absolute right-0 z-10 mt-1 w-40 rounded-xl border border-border bg-popover p-1 shadow-lg">
                            <button onClick={() => { downloadRenderPoster(r.id, r.title || scene?.title || 'Custom scene'); notify('Poster download started'); setMenu(null) }} className="block min-h-11 w-full rounded-lg px-3 py-3 text-left text-sm hover:bg-muted">Download</button>
                            <button onClick={() => { shareRender(r.id); setMenu(null) }} className="block min-h-11 w-full rounded-lg px-3 py-3 text-left text-sm hover:bg-muted">Share render</button>
                            <button onClick={() => { setConfirm(r.id); setMenu(null) }} className="block min-h-11 w-full rounded-lg px-3 py-3 text-left text-sm text-destructive hover:bg-muted">Delete</button>
                          </div>
                        )}
                      </div>
                    </div>
                    {r.status === 'failed' && <p className="mt-2 text-xs text-muted-foreground">{r.refunded ? `${r.peachesCost} Peaches returned` : `${r.peachesCost} Peaches charged`}</p>}
                    <Link href={`/jobs/${r.id}`} className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary">Open render →</Link>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <>
            <div className="mt-8 grid gap-3 rounded-2xl border border-border bg-card p-5 sm:grid-cols-3">
              {[['Pick a scene', 'Choose a template that feels like you.'], ['Add a photo', 'Use a clear photo of an adult with permission.'], ['Get your video', 'Your render is saved here when it is ready.']].map(([title, copy], index) => (
                <div key={title} className="flex gap-3">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-xs font-medium text-accent-foreground">{index + 1}</span>
                  <div>
                    <p className="text-sm font-medium">{title}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-5 rounded-2xl border border-dashed border-border p-12 text-center">
              <h2 className="text-lg font-medium">No {filter === 'All' ? 'renders' : filter.toLowerCase() + ' renders'} yet</h2>
              <p className="mt-2 text-sm text-muted-foreground">Try another filter or make your first scene.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-4">
                <Link className="inline-flex min-h-11 items-center text-sm underline" href="/#scenes">Explore scenes</Link>
                <Link className="inline-flex min-h-11 items-center text-sm underline" href="/create/freeform">Create with Freeform →</Link>
              </div>
            </div>
          </>
        )}
      </section>
      <Footer />
      {confirm && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="delete-title" className="w-full max-w-sm rounded-2xl bg-background p-6">
            <h2 id="delete-title" className="text-lg font-semibold">Delete this render?</h2>
            <p className="mt-2 text-sm text-muted-foreground">This can&apos;t be undone.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setConfirm(null)} className="min-h-11 rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">Keep render</button>
              <button onClick={() => void handleConfirmDelete()} className="min-h-11 rounded-full bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:bg-destructive/90">Delete</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}
    </main>
  )
}
