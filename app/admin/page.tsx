'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Activity, ArrowLeft, Check, Clapperboard, CircleX, RotateCcw, Settings2, Video } from 'lucide-react'
import { Footer, Navbar, PeachIcon } from '@/components/peach-ui'
import { scenes } from '@/lib/data'
import { useUser } from '@/lib/user-context'
import { useRenders } from '@/lib/renders-context'
import { readEvents } from '@/lib/analytics'
import { SignInRequired } from '@/components/sign-in-required'

const sections = ['Overview', 'Scenes', 'Jobs', 'Events', 'Moderation', 'Settings'] as const
export default function Admin() {
  const [section, setSection] = useState<(typeof sections)[number]>('Overview')
  const [events, setEvents] = useState<ReturnType<typeof readEvents>>([])
  const [toast, setToast] = useState('')
  const { name, peaches, plan, role, signedIn, add } = useUser()
  const { renders, updateRender } = useRenders()
  useEffect(() => setEvents(readEvents().reverse()), [])
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 2200) }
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
  if (!signedIn) return <SignInRequired title="Sign in to continue" note="Sign in with an operator account to access the operator console." />
  if (role !== 'operator' && role !== 'admin') {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Operators only</h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">This console is limited to Peach Studio operators.</p>
            <Link href="/library" className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover">Back to Library</Link>
          </div>
        </section>
        <Footer />
      </main>
    )
  }
  return <main className="min-h-screen bg-background"><Navbar/><div className="mx-auto max-w-[1280px] px-5 pb-16 pt-28 md:px-8 md:pt-32"><div className="flex flex-col gap-8 md:flex-row"><aside className="md:w-56 md:shrink-0"><p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">Workspace</p><nav aria-label="Operator sections" className="mt-3 flex gap-2 overflow-x-auto md:flex-col">{sections.map((label, index) => { const Icon = [Activity, Clapperboard, Video, Activity, RotateCcw, Settings2][index]; return <button key={label} aria-pressed={section === label} onClick={() => setSection(label)} className={`flex shrink-0 items-center gap-2 min-h-11 rounded-xl px-3 py-2.5 text-left text-sm ${section === label ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-muted'}`}><Icon className="size-4"/>{label}</button> })}</nav><Link href="/" className="mt-5 inline-flex min-h-11 items-center gap-2 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5"/>Back to studio</Link></aside><section className="min-w-0 flex-1"><div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs text-muted-foreground">Peach Studio · Operator console</p><h1 className="mt-1 text-3xl font-semibold tracking-[-.05em]">{section}</h1></div><span className="rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground">Operator view</span></div>
    {section === 'Overview' && <div className="mt-7 grid gap-4 sm:grid-cols-3">{[['Active renders', String(renders.filter(item => item.status === 'processing').length)], ['Scenes available', String(scenes.length)], ['Peaches issued', '24,000']].map(([label, value]) => <div key={label} className="rounded-2xl border border-border bg-card p-5"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-3 text-3xl font-semibold">{value}</p></div>)}</div>}
    {section === 'Scenes' && <div className="mt-7 rounded-2xl border border-border bg-card p-5"><h2 className="font-medium">Scene library</h2><p className="mt-1 text-sm text-muted-foreground">{scenes.length} scenes · all 16 categories represented.</p><div className="mt-5 grid gap-3 sm:grid-cols-2">{scenes.slice(0, 8).map(scene => <div key={scene.id} className="flex items-center justify-between rounded-xl border border-border p-3"><div><p className="text-sm font-medium">{scene.title}</p><p className="text-xs text-muted-foreground">{scene.durationSeconds}s · {scene.requiredPlan}</p></div><span className="text-xs text-muted-foreground">{scene.isNew ? 'New' : 'Active'}</span></div>)}</div></div>}
    {section === 'Jobs' && <div className="mt-7 overflow-x-auto rounded-2xl border border-border bg-card"><div className="grid min-w-[900px] grid-cols-[1.3fr_.6fr_.7fr_.7fr_.8fr_.8fr_1fr] gap-3 border-b border-border p-4 text-xs font-medium text-muted-foreground"><span>Render</span><span>Kind</span><span>Source</span><span>Owner</span><span>Status</span><span>Created</span><span>Action</span></div>{renders.map(render => <div key={render.id} className="grid min-w-[900px] grid-cols-[1.3fr_.6fr_.7fr_.7fr_.8fr_.8fr_1fr] items-center gap-3 border-b border-border p-4 text-sm last:border-0"><span>{render.title}</span><span className="capitalize">{render.kind}</span><span className="capitalize">{render.source}</span><span>{name}</span><span className="capitalize">{render.status}</span><time className="text-xs text-muted-foreground">{new Date(render.createdAt).toLocaleDateString()}</time>{render.status === 'failed' ? <button disabled={render.refunded} onClick={() => refund(render.id, render.peachesCost)} className="min-h-11 w-fit rounded-full border border-border px-3 py-2 text-xs hover:bg-muted disabled:opacity-50">{render.refunded ? 'Refunded' : 'Refund'}</button> : <span className="text-xs text-muted-foreground">—</span>}</div>)}</div>}
    {section === 'Events' && <div className="mt-7 overflow-x-auto rounded-2xl border border-border bg-card"><div className="flex items-center justify-between gap-3 border-b border-border p-4"><h2 className="font-medium">Analytics event buffer</h2><button onClick={() => setEvents(readEvents().reverse())} className="min-h-11 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted">Refresh</button></div><div className="grid min-w-[640px] grid-cols-[1fr_1.5fr_1fr] gap-3 border-b border-border px-4 py-3 text-xs font-medium text-muted-foreground"><span>Event</span><span>Props</span><span>Time</span></div>{events.length ? events.map((event, index) => <div key={`${event.time}-${index}`} className="grid min-w-[640px] grid-cols-[1fr_1.5fr_1fr] gap-3 border-b border-border px-4 py-3 text-sm last:border-0"><span className="font-medium">{event.event}</span><code className="truncate text-xs text-muted-foreground">{JSON.stringify(event.props || {})}</code><time className="text-xs text-muted-foreground">{new Date(event.time).toLocaleString()}</time></div>) : <p className="p-6 text-sm text-muted-foreground">No events recorded yet.</p>}</div>}
    {section === 'Moderation' && <div className="mt-7 rounded-2xl border border-border bg-card p-5"><h2 className="font-medium">Blocked renders</h2><p className="mt-1 text-sm text-muted-foreground">Review the held queue to approve, reject with refund, or restore to the queue.</p><div className="mt-5 flex flex-col gap-3">{renders.filter(render => render.status === 'blocked').length ? renders.filter(render => render.status === 'blocked').map(render => <article key={render.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4"><div><p className="font-medium">{render.title}</p><p className="mt-1 text-xs text-muted-foreground">{render.id} · {new Date(render.createdAt).toLocaleDateString()}</p></div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-medium text-destructive">Blocked</span><button onClick={() => approve(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted"><Check className="size-3.5"/>Approve</button><button onClick={() => reject(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs text-destructive hover:bg-muted"><CircleX className="size-3.5"/>Reject</button><button onClick={() => restore(render.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-xs hover:bg-muted"><RotateCcw className="size-3.5"/>Restore</button></div></article>) : <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No blocked renders.</p>}</div></div>}
    {section === 'Settings' && <div className="mt-7 rounded-2xl border border-border bg-card p-5"><h2 className="font-medium">Account</h2><p className="mt-2 text-sm text-muted-foreground">{plan} plan · <span className="inline-flex items-center gap-1"><PeachIcon className="size-3.5"/>{peaches.toLocaleString()} Peaches</span></p><p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground"><Check className="size-4 text-success"/>All systems operational</p></div>}
  </section></div></div><Footer/>{toast && <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}</main>
}
