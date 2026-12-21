'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Check, Copy, Gift, Mail, MessageCircle } from 'lucide-react'
import { Footer, Navbar } from '@/components/peach-ui'
import { flags } from '@/lib/flags'
import { track } from '@/lib/analytics'
import { useUser } from '@/lib/user-context'
import { SignInRequired } from '@/components/sign-in-required'

const invited = [
  { name: 'Jamie R.', status: 'First render', earned: true },
  { name: 'Morgan L.', status: 'Joined', earned: true },
  { name: 'Taylor K.', status: 'Invited', earned: false },
]
export default function InvitePage() {
  const { signedIn } = useUser()
  const [copied, setCopied] = useState(false)
  const [toast, setToast] = useState('')
  if (!signedIn) return <SignInRequired title="Sign in to invite friends" note="Sign in to see your referral link and bonus Peaches." />
  if (!flags.inviteProgram) return <main><Navbar/><section className="mx-auto max-w-2xl px-5 py-40 text-center"><h1 className="text-3xl font-semibold">Invites are taking a break</h1><Link href="/" className="mt-5 inline-block underline">Back to Explore</Link></section><Footer/></main>
  const referral = 'https://peach.studio/invite/ALEX100'
  const copy = async () => { await navigator.clipboard?.writeText(referral); setCopied(true); setToast('Referral link copied'); track('invite_copied'); window.setTimeout(() => { setCopied(false); setToast('') }, 2200) }
  return <main className="min-h-screen bg-background"><Navbar/><section className="mx-auto max-w-5xl px-5 pb-20 pt-32 md:px-8"><div className="mx-auto max-w-3xl text-center"><span className="mx-auto grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground"><Gift className="size-7"/></span><p className="mt-6 text-xs font-semibold uppercase tracking-[.16em] text-accent-foreground">Peach Studio referrals</p><h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">Give 100 Peaches,<br/>get 100 Peaches.</h1><p className="mx-auto mt-4 max-w-lg text-sm leading-6 text-muted-foreground">Share a little inspiration. When a friend joins Peach Studio, you both get 100 Peaches to make something new.</p></div><div className="mx-auto mt-9 max-w-2xl rounded-3xl border border-border bg-card p-5 sm:p-7"><label htmlFor="referral" className="text-sm font-medium">Your referral link</label><div className="mt-3 flex gap-2"><input id="referral" readOnly value={referral} className="min-w-0 flex-1 rounded-full border border-border bg-background px-4 py-3 text-sm"/><button onClick={copy} className="inline-flex shrink-0 items-center gap-2 rounded-full bg-primary px-4 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring">{copied?<Check className="size-4"/>:<Copy className="size-4"/>}<span className="hidden sm:inline">{copied?'Copied':'Copy link'}</span></button></div><div className="mt-4 flex flex-wrap gap-2"><a target="_blank" rel="noreferrer" href={`https://twitter.com/intent/tweet?text=${encodeURIComponent('Join me on Peach Studio and get 100 bonus Peaches!')}&url=${encodeURIComponent(referral)}`} className="inline-flex min-h-11 items-center rounded-full border border-border px-4 py-2.5 text-sm hover:bg-muted">Share on X</a><a target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`Join me on Peach Studio: ${referral}`)}`} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-4 py-2.5 text-sm hover:bg-muted"><MessageCircle className="size-4"/>WhatsApp</a><a href={`mailto:?subject=${encodeURIComponent('100 Peaches for you')}&body=${encodeURIComponent(`Join me on Peach Studio: ${referral}`)}`} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-4 py-2.5 text-sm hover:bg-muted"><Mail className="size-4"/>Email</a></div></div><div className="mt-8 grid gap-3 sm:grid-cols-3">{[['Invited','3'],['Joined','2'],['Earned','200 Peaches']].map(([label,value])=><article key={label} className="rounded-2xl border border-border bg-card p-5"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p></article>)}</div><div className="mt-8 rounded-2xl border border-border bg-card p-5 sm:p-6"><h2 className="text-lg font-semibold">Your invited friends</h2><ul className="mt-4 divide-y divide-border">{invited.map(friend=><li key={friend.name} className="flex items-center justify-between gap-3 py-3"><span className="text-sm font-medium">{friend.name}</span><span className={`rounded-full px-3 py-1 text-xs ${friend.earned?'bg-success-soft text-success-foreground':'bg-muted text-muted-foreground'}`}>{friend.status}</span></li>)}</ul><p className="mt-3 text-xs text-muted-foreground">Rewards are added when a friend joins and completes their first render.</p></div><p className="mt-8 text-center text-sm text-muted-foreground">Want to explore first? <Link href="/" className="underline">Browse scenes</Link></p></section><Footer/>{toast&&<div role="status" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}</main>
}
