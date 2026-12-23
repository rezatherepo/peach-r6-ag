'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { track } from '@/lib/analytics'
import { Navbar, Footer, PeachIcon } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'
import { CRYPTO_COINS, type CryptoCoinId } from '@/lib/crypto'
import { starsForUsd } from '@/lib/stars-pricing'
import { flags } from '@/lib/flags'
import { useFocusTrap } from '@/lib/use-focus-trap'
import { SignInRequired } from '@/components/sign-in-required'
import {
  fetchSupabaseFlashStatus,
  isSimulatedCheckoutAllowed,
  submitSupabaseFlashClaim,
  SUPABASE_CHECKOUT_DISABLED_MESSAGE,
} from '@/lib/peaches-client'

const plans = [
  { name: 'Starter', price: 9.99, peaches: '1,200', features: ['Every scene', '8-second watermarked previews', 'One free trial'] },
  { name: 'Studio', price: 29.99, peaches: '6,000', features: ['Clean 1080p and 15-second scenes', 'Priority queue'] },
  { name: 'Pro', price: 49.99, peaches: '12,000', features: ['Everything in Studio', 'Early access to new scenes'] },
]

const packs = [
  { n: 500, p: 4.99 },
  { n: 1200, p: 9.99 },
  { n: 3000, p: 24.99 },
]

function formatCountdown(targetMs: number): string {
  const remaining = Math.max(0, targetMs - Date.now())
  const hours = Math.floor(remaining / 3600000)
  const minutes = Math.floor((remaining % 3600000) / 60000)
  const seconds = Math.floor((remaining % 60000) / 1000)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export default function PeachesPage() {
  const u = useUser()
  const isSupabase = u.mode === 'supabase'
  const checkoutAllowed = isSimulatedCheckoutAllowed(u.mode)

  const allowance = u.plan === 'Starter' ? 1200 : u.plan === 'Studio' ? 6000 : 12000
  const monthStart = new Date()
  monthStart.setDate(1)
  monthStart.setHours(0, 0, 0, 0)
  const latestPlanAllowance = u.ledger
    .filter(entry => entry.label === `${u.plan} plan allowance`)
    .reduce((latest, entry) => Math.max(latest, new Date(entry.createdAt).getTime()), monthStart.getTime())
  const cycleStart = Math.max(monthStart.getTime(), latestPlanAllowance)
  const usedThisMonth = u.ledger.reduce((total, entry) => {
    if (entry.amount >= 0) return total
    return new Date(entry.createdAt).getTime() >= cycleStart ? total + Math.abs(entry.amount) : total
  }, 0)
  const allowanceRemaining = Math.max(0, allowance - usedThisMonth)
  const sortedLedger = [...u.ledger].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

  const [annual, setAnnual] = useState(false)
  const [flashClaimed, setFlashClaimed] = useState(false)
  const [flashActive, setFlashActive] = useState(true)
  const [flashAmount, setFlashAmount] = useState(100)
  const [flashEndsAt, setFlashEndsAt] = useState<string | null>(null)
  const [flashClaiming, setFlashClaiming] = useState(false)
  const [flashError, setFlashError] = useState('')
  const [flashCountdown, setFlashCountdown] = useState('48:00:00')

  useEffect(() => {
    if (!isSupabase) {
      setFlashClaimed(localStorage.getItem(`peach-flash-claimed-${u.email}`) === 'yes')
      return
    }
    if (!u.signedIn) return
    let active = true
    void fetchSupabaseFlashStatus().then(status => {
      if (!active || !status) return
      setFlashActive(status.active)
      setFlashClaimed(status.claimed)
      setFlashEndsAt(status.endsAt)
      if (status.amount > 0) setFlashAmount(status.amount)
    })
    return () => {
      active = false
    }
  }, [isSupabase, u.email, u.signedIn])

  useEffect(() => {
    const update = () => {
      if (isSupabase) {
        if (!flashEndsAt) {
          setFlashCountdown('00:00:00')
          return
        }
        setFlashCountdown(formatCountdown(Date.parse(flashEndsAt)))
        return
      }
      let expiry = Number(localStorage.getItem('peach-flash-expiry'))
      if (!expiry) {
        expiry = Date.now() + 48 * 60 * 60 * 1000
        localStorage.setItem('peach-flash-expiry', String(expiry))
      }
      setFlashCountdown(formatCountdown(expiry))
    }
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [isSupabase, flashEndsAt])

  const [checkout, setCheckout] = useState<{ item: string; price: number; isPlan: boolean; amount?: number } | null>(null)
  const [method, setMethod] = useState('Crypto')
  const [coin, setCoin] = useState<CryptoCoinId>('USDT-TRC20')
  const selectedCoin = CRYPTO_COINS.find(item => item.id === coin) ?? CRYPTO_COINS[0]
  const [paying, setPaying] = useState(false)
  const [success, setSuccess] = useState(false)
  const [toast, setToast] = useState('')
  const [cancel, setCancel] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [copied, setCopied] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeModal = () => {
    setCheckout(null)
    setSuccess(false)
    setCopied(false)
    setCancel(false)
  }
  useFocusTrap(Boolean(checkout || cancel), dialogRef, closeModal)
  const stars = checkout ? starsForUsd(checkout.price) : 0
  const notify = (s: string) => {
    setToast(s)
    setTimeout(() => setToast(''), 3000)
  }

  const claimFlash = async () => {
    if (flashClaimed || flashClaiming || !u.signedIn || !flags.flashClaim) return
    setFlashError('')
    if (!isSupabase) {
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      localStorage.setItem(`peach-flash-claimed-${u.email}`, 'yes')
      u.add(100, 'Flash bonus claimed', expiresAt)
      setFlashClaimed(true)
      track('flash_bonus_claimed', { amount: 100 })
      notify('100 Peaches claimed')
      return
    }

    setFlashClaiming(true)
    try {
      const result = await submitSupabaseFlashClaim()
      if (!result.ok) {
        setFlashError(result.error)
        notify(result.error)
        return
      }
      setFlashClaimed(true)
      setFlashAmount(result.amount)
      await u.refreshMe()
      track('flash_bonus_claimed', { amount: result.amount })
      notify(
        result.alreadyClaimed
          ? `Already claimed · balance ${result.balance.toLocaleString()} Peaches`
          : `+${result.amount.toLocaleString()} Peaches claimed · balance ${result.balance.toLocaleString()}`,
      )
    } finally {
      setFlashClaiming(false)
    }
  }

  const pay = () => {
    if (!checkoutAllowed) return
    setPaying(true)
    setTimeout(() => {
      if (checkout?.isPlan) u.setPlan(checkout.item as 'Starter' | 'Studio' | 'Pro')
      else if (checkout?.amount) u.add(checkout.amount, 'Top-up purchased')
      track('checkout_completed', { item: checkout?.item || 'unknown' })
      setPaying(false)
      setSuccess(true)
    }, 1500)
  }

  if (!u.signedIn) {
    return (
      <SignInRequired
        title="Sign in to see your Peaches"
        note="Your balance, plan, and top-up history appear here once you sign in."
      />
    )
  }

  const showFlashBanner = flags.flashClaim && (!isSupabase || flashActive || flashClaimed)

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="mx-auto max-w-6xl px-5 pb-20 pt-28 md:px-8">
        <p className="text-xs font-semibold uppercase tracking-widest text-accent-foreground">Your studio balance</p>
        <h1 className="mt-2 text-4xl font-semibold tracking-tight">Peaches &amp; plans</h1>

        {showFlashBanner && (
          <section
            aria-labelledby="flash-bonus-title"
            className="mt-6 flex flex-col gap-4 rounded-2xl border border-primary/25 bg-accent p-5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <p id="flash-bonus-title" className="font-semibold">
                {flashClaimed ? 'Your bonus is in your balance' : `${flashAmount} bonus Peaches`}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {flashClaimed ? (
                  `${flashAmount} Peaches · this one-time reward expires in 7 days.`
                ) : (
                  <>
                    One claim per account · offer ends in{' '}
                    <time aria-label={`Offer ends in ${flashCountdown}`}>{flashCountdown}</time>.
                  </>
                )}
              </p>
              {flashError && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {flashError}
                </p>
              )}
            </div>
            <button
              disabled={flashClaimed || flashClaiming || !u.signedIn || (isSupabase && !flashActive)}
              onClick={() => void claimFlash()}
              className="min-h-11 shrink-0 rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {flashClaiming ? 'Claiming…' : flashClaimed ? 'Claimed' : u.signedIn ? 'Claim' : 'Sign in to claim'}
            </button>
          </section>
        )}

        <div className="mt-7 grid gap-6 rounded-3xl border border-border bg-card p-6 md:grid-cols-[1fr_1.2fr] md:p-8">
          <div>
            <p className="text-sm text-muted-foreground">Available Peaches</p>
            <p className="mt-2 flex items-center gap-3 text-5xl font-semibold">
              <PeachIcon className="size-9" />
              {u.peaches.toLocaleString()}
            </p>
            <span className="mt-4 inline-flex rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-foreground">
              {u.plan} plan
            </span>
            <p className="mt-3 text-sm text-muted-foreground">
              {cancelled ? 'Ends 20 Jan 2027' : 'Renews 20 Jan 2027'} · $
              {plans.find(p => p.name === u.plan)?.price.toFixed(2)}/mo
            </p>
          </div>
          <div>
            <div className="flex justify-between text-sm">
              <span>Monthly plan allowance</span>
              <span>
                {allowanceRemaining.toLocaleString()} of {allowance.toLocaleString()} left
              </span>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${allowance ? Math.min(100, (allowanceRemaining / allowance) * 100) : 0}%` }}
              />
            </div>
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => document.getElementById('plans')?.scrollIntoView({ behavior: 'smooth' })}
                className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 py-2.5 text-sm font-medium text-foreground hover:bg-muted"
              >
                Manage plan
              </button>
              <button
                onClick={() => setCancel(true)}
                className="inline-flex min-h-11 items-center rounded-full border border-border px-4 py-2.5 text-sm hover:bg-muted"
              >
                {cancelled ? 'Renewal cancelled' : 'Cancel renewal'}
              </button>
            </div>
          </div>
        </div>

        <div id="plans" className="mt-12">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-semibold">Choose your plan</h2>
              <p className="mt-1 text-sm text-muted-foreground">Every plan includes private, personal renders.</p>
            </div>
            <button
              aria-pressed={annual}
              onClick={() => setAnnual(!annual)}
              className="rounded-full border border-border p-1 text-xs"
            >
              <span className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 ${!annual ? 'bg-primary text-primary-foreground' : ''}`}>
                Monthly
              </span>
              <span className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 ${annual ? 'bg-primary text-primary-foreground' : ''}`}>
                Annual · −20%
              </span>
            </button>
          </div>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            {plans.map(p => (
              <article key={p.name} className="rounded-2xl border border-border bg-card p-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold">{p.name}</h3>
                  {u.plan === p.name && <span className="rounded-full bg-muted px-2.5 py-1 text-xs">Current plan</span>}
                </div>
                <p className="mt-4 text-3xl font-semibold">
                  ${(p.price * (annual ? 9.6 : 1)).toFixed(2)}
                  <span className="text-sm font-normal text-muted-foreground">/{annual ? 'year' : 'mo'}</span>
                </p>
                {annual && <p className="text-xs text-muted-foreground">${(p.price * 0.8).toFixed(2)}/mo, billed yearly</p>}
                <p className="mt-3 flex items-center gap-2 text-sm">
                  <PeachIcon />
                  {p.peaches} Peaches / month
                </p>
                <ul className="my-5 flex min-h-20 flex-col gap-2 text-sm text-muted-foreground">
                  {p.features.map(f => (
                    <li key={f}>✓ {f}</li>
                  ))}
                </ul>
                <button
                  disabled={u.plan === p.name}
                  onClick={() => {
                    track('upgrade_clicked', { plan: p.name })
                    setCheckout({ item: p.name, price: p.price * (annual ? 9.6 : 1), isPlan: true })
                    setCopied(false)
                  }}
                  className="min-h-11 w-full rounded-full border border-border py-2.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
                >
                  {u.plan === p.name ? 'Current plan' : `Switch to ${p.name}`}
                </button>
              </article>
            ))}
          </div>
        </div>

        <div className="mt-12">
          <h2 className="text-2xl font-semibold">Top up your balance</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {packs.map(p => (
              <button
                key={p.n}
                onClick={() => {
                  setCheckout({ item: `${p.n.toLocaleString()} Peaches`, price: p.p, isPlan: false, amount: p.n })
                  setCopied(false)
                }}
                className="rounded-2xl border border-border bg-card p-5 text-left hover:border-primary"
              >
                <strong className="text-xl">{p.n.toLocaleString()} Peaches</strong>
                <span className="mt-1 block text-sm text-muted-foreground">${p.p.toFixed(2)}</span>
              </button>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Top-ups are for active subscribers. Top-up Peaches never expire.</p>
        </div>

        <section className="mt-12 rounded-2xl border border-border p-6">
          <h2 className="text-xl font-semibold">Recent activity</h2>
          <div className="mt-4 divide-y divide-border text-sm">
            {sortedLedger.length ? (
              sortedLedger.map(entry => (
                <p key={entry.id} className="flex justify-between gap-4 py-3">
                  <span>
                    {entry.label}
                    <small className="block text-xs text-muted-foreground">
                      {new Date(entry.createdAt).toLocaleDateString()}
                      {entry.expiresAt ? ` · expires ${new Date(entry.expiresAt).toLocaleDateString()}` : ''}
                    </small>
                  </span>
                  <span className="shrink-0">
                    {entry.amount >= 0 ? `+${entry.amount.toLocaleString()}` : `-${Math.abs(entry.amount).toLocaleString()}`}
                  </span>
                </p>
              ))
            ) : (
              <p className="py-4 text-muted-foreground">No Peaches activity yet.</p>
            )}
          </div>
          <p className="mt-3 rounded-xl bg-muted p-4 text-xs text-muted-foreground">
            Peaches are used soonest-expiring first. Plan allowances expire at period end; top-up Peaches never expire.
          </p>
        </section>

        <p className="mt-8 text-center text-sm">
          <Link href="/#pricing" className="inline-flex min-h-11 items-center underline">
            See plan options on the homepage
          </Link>
        </p>
      </section>
      <Footer />

      {checkout && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/45 p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="checkout-title"
            className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-3xl overflow-y-auto overscroll-contain rounded-3xl bg-background p-5 shadow-2xl sm:p-7"
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs uppercase tracking-widest text-muted-foreground">Secure checkout</p>
                <h2 id="checkout-title" className="mt-1 text-2xl font-semibold">
                  {success ? (checkout.isPlan ? `You’re on ${checkout.item}` : 'Peaches added') : 'Complete your order'}
                </h2>
              </div>
              <button
                aria-label="Close checkout"
                onClick={() => {
                  setCheckout(null)
                  setSuccess(false)
                  setCopied(false)
                }}
                className="grid size-11 place-items-center rounded-full hover:bg-muted"
              >
                ×
              </button>
            </div>
            {success ? (
              <div className="py-12 text-center">
                <div className="mx-auto grid size-14 place-items-center rounded-full bg-accent text-2xl text-accent-foreground">✓</div>
                <p className="mt-4 text-muted-foreground">
                  {checkout.isPlan ? 'Your plan is now active.' : `${checkout.amount} Peaches are ready to use.`}
                </p>
                <button
                  onClick={() => {
                    setCheckout(null)
                    setSuccess(false)
                    setCopied(false)
                    notify('Payment complete')
                  }}
                  className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-6 py-3 text-primary-foreground hover:bg-primary-hover"
                >
                  Done
                </button>
              </div>
            ) : (
              <div className="mt-6 grid gap-6 md:grid-cols-2">
                <div className="min-w-0 rounded-2xl bg-muted p-5">
                  <h3 className="font-semibold">Order summary</h3>
                  <p className="mt-5 text-sm">
                    {checkout.item} · {checkout.isPlan ? (annual ? 'Annual' : 'Monthly') : 'one-time pack'}
                  </p>
                  <p className="mt-3 text-2xl font-semibold">${checkout.price.toFixed(2)}</p>
                  <p className="mt-3 text-xs text-muted-foreground">
                    {method === 'Crypto' ? `${selectedCoin.label} · ${selectedCoin.network}` : 'Telegram Stars'}
                  </p>
                  {checkoutAllowed && method === 'Crypto' && (
                    <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{selectedCoin.address}</p>
                  )}
                </div>
                <div>
                  <div role="tablist" aria-label="Payment method" className="flex gap-1 rounded-full bg-muted p-1">
                    {['Crypto', 'Telegram Stars'].map(m => (
                      <button
                        role="tab"
                        aria-selected={method === m}
                        key={m}
                        onClick={() => {
                          setMethod(m)
                          setCopied(false)
                        }}
                        className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-2 py-2 text-xs ${method === m ? 'bg-background shadow' : ''}`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  {!checkoutAllowed && (
                    <p role="note" className="mt-4 rounded-xl border border-primary/25 bg-accent p-3 text-xs text-foreground">
                      {SUPABASE_CHECKOUT_DISABLED_MESSAGE}
                    </p>
                  )}
                  {method === 'Crypto' ? (
                    <div className="mt-4 flex flex-col gap-3">
                      <select
                        aria-label="Crypto network"
                        value={coin}
                        onChange={e => {
                          setCoin(e.target.value as CryptoCoinId)
                          setCopied(false)
                        }}
                        className="min-h-11 min-w-0 rounded-xl border border-border bg-background px-3 py-3 text-base sm:text-sm"
                      >
                        {CRYPTO_COINS.map(item => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                      {checkoutAllowed && (
                        <>
                          <p className="text-xs text-muted-foreground">{selectedCoin.network} deposit address</p>
                          <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
                            <span className="truncate">{selectedCoin.address}</span>
                            <button
                              onClick={() => {
                                navigator.clipboard?.writeText(selectedCoin.address)
                                setCopied(true)
                              }}
                              className="inline-flex min-h-11 shrink-0 items-center underline"
                            >
                              {copied ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </>
                      )}
                      <button
                        disabled={!checkoutAllowed || paying}
                        onClick={pay}
                        className="min-h-11 rounded-full border border-border py-2 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        I&apos;ve sent it
                      </button>
                    </div>
                  ) : (
                    <div className="mt-5 rounded-xl border border-border bg-muted/40 p-4 text-sm">
                      {stars.toLocaleString()} Telegram Stars · ${checkout.price.toFixed(2)}
                    </div>
                  )}
                  <button
                    disabled={!checkoutAllowed || paying}
                    onClick={pay}
                    className="mt-4 min-h-11 w-full rounded-full bg-primary py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {!checkoutAllowed
                      ? 'Checkout coming soon'
                      : paying
                        ? 'Processing…'
                        : method === 'Telegram Stars'
                          ? `Pay ${stars.toLocaleString()} ★ ($${checkout.price.toFixed(2)})`
                          : `Pay $${checkout.price.toFixed(2)}`}
                  </button>
                  <p className="mt-2 text-center text-xs text-muted-foreground">Taxes included · Cancel renewal anytime.</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {cancel && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="cancel-renewal-title" className="w-full max-w-sm rounded-2xl bg-background p-6">
            <h2 id="cancel-renewal-title" className="text-lg font-semibold">Cancel renewal?</h2>
            <p className="mt-2 text-sm text-muted-foreground">Your plan benefits remain through the current period.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setCancel(false)} className="min-h-11 rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">
                Keep plan
              </button>
              <button
                onClick={() => {
                  setCancelled(true)
                  setCancel(false)
                  notify('Renewal cancelled. Ends 20 Jan 2027.')
                }}
                className="min-h-11 rounded-full bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary-hover"
              >
                Cancel renewal
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          {toast}
        </div>
      )}
    </main>
  )
}
