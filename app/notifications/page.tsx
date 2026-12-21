'use client'
import Link from 'next/link'
import { Navbar, Footer } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'
import { SignInRequired } from '@/components/sign-in-required'
export default function NotificationsPage() {
  const { notifications, markAllRead, signedIn } = useUser()
  if (!signedIn) return <SignInRequired title="Sign in for updates" note="Render alerts and studio updates appear here once you sign in."/>
  // eslint-disable-next-line react-hooks/purity -- prototype localStorage layer is replaced by the notifications API in Phase 11
  const now = Date.now()
  const today = notifications.filter(n => now - new Date(n.createdAt).getTime() < 86400000)
  const earlier = notifications.filter(n => !today.includes(n))
  return <main className="min-h-screen bg-background"><Navbar/><section className="mx-auto max-w-3xl px-5 pb-20 pt-28"><div className="flex items-end justify-between"><div><p className="text-xs text-muted-foreground">Your studio</p><h1 className="mt-1 text-4xl font-semibold">Notifications</h1></div><button onClick={markAllRead} className="inline-flex min-h-11 items-center px-2 text-sm underline">Mark all as read</button></div>{notifications.length === 0 ? <div className="mt-8 rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">You&apos;re all caught up. New updates will appear here.</div> : <div className="mt-8 flex flex-col gap-7">{([['Today', today], ['Earlier', earlier]] as const).filter(([, list]) => list.length > 0).map(([heading, list]) => <section key={heading}><h2 className="mb-2 text-sm font-semibold">{heading}</h2>{list.map(n => <Link key={n.id} href={n.href || (n.type === 'render_ready' ? '/library' : '/peaches')} className={`flex min-h-11 gap-3 border-t border-border px-3 py-4 ${n.read ? '' : 'bg-accent'}`}><span className={`mt-2 size-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : 'bg-primary'}`}/><span><strong className="block text-sm">{n.title}</strong><span className="text-sm text-muted-foreground">{n.body}</span><time className="mt-1 block text-xs text-muted-foreground">{new Date(n.createdAt).toLocaleString()}</time></span></Link>)}</section>)}</div>}</section><Footer/></main>
}
