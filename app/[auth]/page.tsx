'use client'
import Link from 'next/link'
import { notFound, useParams, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { Brand, Navbar, PeachCheckbox } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'
import { track } from '@/lib/analytics'
import { safeNextPath } from '@/lib/safe-next'
import { applyOtpKey, applyOtpPaste } from '@/lib/otp'
import { useLanguage } from '@/lib/i18n'
import { publicEnv } from '@/lib/env'

type TelegramWidgetUser = {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  photo_url?: string
  auth_date: number
  hash: string
}

declare global {
  interface Window {
    onPeachTelegramAuth?: (user: TelegramWidgetUser) => void
  }
}

export default function AuthPage() {
  const { auth } = useParams<{ auth: string }>()
  const signup = auth === 'signup'
  const router = useRouter()
  const query = useSearchParams()
  const { name: storedName, signedIn, hydrated, mode, signIn, refreshMe } = useUser()
  const { t } = useLanguage()
  const [step, setStep] = useState(false)
  const [signInMethod, setSignInMethod] = useState<'password' | 'otp'>('password')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [consent18, setConsent18] = useState(false)
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [resend, setResend] = useState(30)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [authError, setAuthError] = useState('')
  const boxRefs = useRef<(HTMLInputElement | null)[]>([])
  const tgContainerRef = useRef<HTMLDivElement | null>(null)
  const botUsername = publicEnv.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || ''

  useEffect(() => {
    if (hydrated && signedIn) router.replace(safeNextPath(query.get('next')))
  }, [hydrated, signedIn, router, query])

  useEffect(() => {
    const err = query.get('error')
    if (err === 'oauth_failed' || err === 'oauth_unconfigured') {
      const msg =
        err === 'oauth_unconfigured'
          ? 'Google OAuth is not configured yet'
          : 'Google sign-in could not be completed. Please try again.'
      const id = window.setTimeout(() => setToast(msg), 0)
      return () => window.clearTimeout(id)
    }
  }, [query])

  useEffect(() => {
    if (!step || resend <= 0) return
    const timer = setTimeout(() => setResend(resend - 1), 1000)
    return () => clearTimeout(timer)
  }, [step, resend])

  useEffect(() => {
    if (mode !== 'supabase' || !botUsername || step || !tgContainerRef.current) return
    const targetNext = safeNextPath(query.get('next'))
    window.onPeachTelegramAuth = async tgUser => {
      setBusy(true)
      try {
        const res = await fetch('/api/auth/telegram/widget', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(tgUser),
        })
        const payload = (await res.json()) as { error?: string }
        if (!res.ok) {
          setToast(payload.error || 'Telegram verification failed')
          setBusy(false)
          return
        }
        await refreshMe()
        router.push(targetNext)
        router.refresh()
      } catch {
        setToast('Unable to verify Telegram sign-in')
        setBusy(false)
      }
    }
    const host = tgContainerRef.current
    host.innerHTML = ''
    const script = document.createElement('script')
    script.src = 'https://telegram.org/js/telegram-widget.js?22'
    script.async = true
    script.setAttribute('data-telegram-login', botUsername)
    script.setAttribute('data-size', 'large')
    script.setAttribute('data-onauth', 'onPeachTelegramAuth(user)')
    script.setAttribute('data-request-access', 'write')
    host.appendChild(script)
    return () => {
      delete window.onPeachTelegramAuth
      host.innerHTML = ''
    }
  }, [mode, botUsername, step, query, refreshMe, router])

  const code = digits.join('')
  const targetNext = safeNextPath(query.get('next'))

  const completeDemoLogin = () => {
    const cleanName = name.trim()
    track(signup ? 'signup' : 'signin')
    signIn({ ...(signup || cleanName ? { name: cleanName || 'Alex' } : {}), ...(email ? { email } : {}) })
    const greetName = signup ? cleanName || 'Alex' : cleanName || storedName || 'friend'
    sessionStorage.setItem('peach-welcome-toast', `Welcome back, ${greetName}.`)
    router.push(targetNext)
  }

  const startGoogle = () => {
    if (mode === 'demo') {
      completeDemoLogin()
    }
  }

  const startTelegram = () => {
    if (mode === 'demo') {
      setToast(t('Telegram confirmation sent'))
      completeDemoLogin()
      return
    }
    setToast('Configure NEXT_PUBLIC_TELEGRAM_BOT_USERNAME to enable Telegram Login')
  }

  const signInWithPassword = async (event: React.FormEvent) => {
    event.preventDefault()
    setAuthError('')
    if (mode === 'demo') {
      completeDemoLogin()
      return
    }
    if (!email.trim() || !password) {
      setAuthError('Enter your email and password')
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        const msg = payload.error || 'Invalid email or password'
        setAuthError(msg)
        setToast(msg)
        return
      }
      track('signin')
      await refreshMe()
      const greetName = storedName || 'friend'
      sessionStorage.setItem('peach-welcome-toast', `Welcome back, ${greetName}.`)
      router.push(targetNext)
      router.refresh()
    } catch {
      const msg = 'Unable to sign in right now'
      setAuthError(msg)
      setToast(msg)
    } finally {
      setBusy(false)
    }
  }

  const sendOtp = async (event: React.FormEvent) => {
    event.preventDefault()
    setAuthError('')
    if (mode === 'demo') {
      setStep(true)
      return
    }
    if (signup && !consent18) {
      const msg = t('Confirm you are 18 or older to continue')
      setAuthError(msg)
      setToast(msg)
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          mode: signup ? 'signup' : 'signin',
          ...(signup ? { name: name.trim(), acceptedTerms: consent18 } : {}),
        }),
      })
      const payload = (await res.json()) as { error?: string; retryAfter?: number }
      if (!res.ok) {
        if (payload.retryAfter) setResend(payload.retryAfter)
        const msg = payload.error || 'Could not send sign-in code'
        setAuthError(msg)
        setToast(msg)
        return
      }
      setResend(60)
      setStep(true)
    } catch {
      setAuthError('Could not send sign-in code')
      setToast('Could not send sign-in code')
    } finally {
      setBusy(false)
    }
  }

  const resendOtp = async () => {
    if (mode === 'demo') {
      setResend(30)
      setToast(t('A new code is on its way'))
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          mode: signup ? 'signup' : 'signin',
          ...(signup ? { name: name.trim(), acceptedTerms: consent18 } : {}),
        }),
      })
      const payload = (await res.json()) as { error?: string; retryAfter?: number }
      if (!res.ok) {
        if (payload.retryAfter) setResend(payload.retryAfter)
        setToast(payload.error || 'Please wait before requesting another code')
        return
      }
      setResend(60)
      setToast(t('A new code is on its way'))
    } catch {
      setToast('Could not resend code')
    } finally {
      setBusy(false)
    }
  }

  const finish = async () => {
    if (!/^\d{6}$/.test(code)) {
      setToast(t('Enter the 6-digit code we sent you'))
      return
    }
    if (mode === 'demo') {
      completeDemoLogin()
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          token: code,
          mode: signup ? 'signup' : 'signin',
          ...(signup ? { name: name.trim(), password, acceptedTerms: consent18 } : {}),
          ...(typeof localStorage !== 'undefined' && localStorage.getItem('peach-age-confirmed-at')
            ? { ageConfirmedAt: localStorage.getItem('peach-age-confirmed-at') }
            : {}),
        }),
      })
      const payload = (await res.json()) as { error?: string }
      if (!res.ok) {
        setToast(payload.error || 'Invalid or expired 6-digit code')
        return
      }
      track(signup ? 'signup' : 'signin')
      await refreshMe()
      const greetName = (signup ? name.trim() : '') || storedName || 'friend'
      sessionStorage.setItem('peach-welcome-toast', `Welcome back, ${greetName}.`)
      router.push(targetNext)
      router.refresh()
    } catch {
      setToast('Unable to verify code')
    } finally {
      setBusy(false)
    }
  }

  if (auth !== 'signup' && auth !== 'signin') notFound()
  if (hydrated && signedIn) return null

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="grid min-h-[90vh] place-items-center px-4 py-24">
        <div className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-sm sm:p-9">
          <Brand />
          <h1 className="mt-8 text-3xl font-semibold tracking-tight">
            {signup ? t('Create your studio.') : t('Welcome back.')}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {signup ? t('A little more you, in a scene worth remembering.') : t('Pick up right where you left off.')}
          </p>
          {!step ? (
            <>
              <div className="mt-6 grid gap-3">
                {mode === 'supabase' ? (
                  <a
                    href={`/api/auth/oauth/google?next=${encodeURIComponent(targetNext)}`}
                    className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-border py-3 text-sm font-medium hover:bg-muted"
                  >
                    {t('Continue with Google')}
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={startGoogle}
                    className="min-h-11 w-full rounded-full border border-border py-3 text-sm font-medium hover:bg-muted disabled:opacity-60"
                  >
                    {t('Continue with Google')}
                  </button>
                )}
                {mode === 'supabase' && botUsername ? (
                  <div ref={tgContainerRef} className="flex min-h-11 items-center justify-center" />
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={startTelegram}
                    className="min-h-11 w-full rounded-full border border-border py-3 text-sm font-medium hover:bg-muted disabled:opacity-60"
                  >
                    {t('Continue with Telegram')}
                  </button>
                )}
                <p className="text-center text-xs text-muted-foreground">
                  {t("We'll send the confirmation to your Telegram.")}
                </p>
              </div>
              <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                {t('or')}
                <span className="h-px flex-1 bg-border" />
              </div>
              {!signup && (
                <div role="tablist" aria-label="Email sign-in method" className="mb-4 flex rounded-full bg-muted p-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={signInMethod === 'password'}
                    onClick={() => {
                      setSignInMethod('password')
                      setAuthError('')
                    }}
                    className={`min-h-11 flex-1 rounded-full px-3 py-2 text-xs font-medium ${
                      signInMethod === 'password' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('Password')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={signInMethod === 'otp'}
                    onClick={() => {
                      setSignInMethod('otp')
                      setAuthError('')
                    }}
                    className={`min-h-11 flex-1 rounded-full px-3 py-2 text-xs font-medium ${
                      signInMethod === 'otp' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('Email code')}
                  </button>
                </div>
              )}
              <form onSubmit={!signup && signInMethod === 'password' ? signInWithPassword : sendOtp} className="flex flex-col gap-3">
                {signup && (
                  <label className="text-sm">
                    {t('First name')}
                    <input
                      required
                      maxLength={60}
                      autoComplete="given-name"
                      value={name}
                      onChange={e => setName(e.target.value)}
                      className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"
                    />
                  </label>
                )}
                <label className="text-sm">
                  {t('Email')}
                  <input
                    type="email"
                    required
                    spellCheck={false}
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"
                  />
                </label>
                {(signup || signInMethod === 'password') && (
                  <label className="text-sm">
                    {t('Password')}
                    <input
                      type="password"
                      required
                      minLength={signup ? 8 : 1}
                      autoComplete={signup ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"
                    />
                  </label>
                )}
                {signup && (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs leading-5 text-muted-foreground">
                    <PeachCheckbox
                      checked={consent18}
                      required
                      onChange={e => setConsent18(e.target.checked)}
                      ariaLabel={t('I confirm I am 18 or older and accept the Terms and Privacy.')}
                    />
                    <span>{t('I confirm I am 18 or older and accept the Terms and Privacy.')}</span>
                  </label>
                )}
                {authError && (
                  <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {authError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-11 rounded-full bg-primary py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
                >
                  {signup
                    ? (busy ? 'Sending code…' : t('Create account'))
                    : signInMethod === 'password'
                      ? (busy ? 'Signing in…' : t('Sign in'))
                      : (busy ? 'Sending code…' : t('Send sign-in code'))}
                </button>
              </form>
              {signup && (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  {mode === 'supabase' ? t('One free 5-second preview included.') : t('One free 8-second preview included.')}
                </p>
              )}
            </>
          ) : (
            <div className="mt-7 flex flex-col gap-4">
              <p className="text-sm">
                {t('We sent a 6-digit code to')} {email}.
              </p>
              <fieldset>
                <legend className="text-sm">{t('6-digit code')}</legend>
                <div className="mt-2 grid grid-cols-6 gap-2">
                  {digits.map((digit, i) => (
                    <input
                      key={i}
                      ref={el => {
                        boxRefs.current[i] = el
                      }}
                      aria-label={`Code digit ${i + 1}`}
                      inputMode="numeric"
                      spellCheck={false}
                      autoComplete={i === 0 ? 'one-time-code' : 'off'}
                      value={digit}
                      onFocus={e => e.currentTarget.select()}
                      onChange={e => {
                        const cleaned = e.target.value.replace(/\D/g, '')
                        if (!cleaned) {
                          setDigits(current => current.map((d, j) => (j === i ? '' : d)))
                          return
                        }
                        if (cleaned.length > 1) {
                          const pasted = applyOtpPaste(digits, i, cleaned)
                          setDigits(pasted.next)
                          boxRefs.current[pasted.focusIndex]?.focus()
                          return
                        }
                        setDigits(current => current.map((d, j) => (j === i ? cleaned : d)))
                        if (i < 5) boxRefs.current[i + 1]?.focus()
                      }}
                      onKeyDown={e => {
                        if (e.key !== 'Backspace' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                        e.preventDefault()
                        const res = applyOtpKey(digits, i, e.key)
                        if (res.next) setDigits(res.next)
                        boxRefs.current[res.focusIndex]?.focus()
                      }}
                      onPaste={e => {
                        const raw = e.clipboardData.getData('text')
                        if (!raw.replace(/\D/g, '')) return
                        e.preventDefault()
                        const pasted = applyOtpPaste(digits, i, raw)
                        setDigits(pasted.next)
                        boxRefs.current[pasted.focusIndex]?.focus()
                      }}
                      className="h-12 w-full rounded-xl border border-border bg-background text-center font-mono text-xl"
                    />
                  ))}
                </div>
              </fieldset>
              <button
                type="button"
                disabled={busy}
                onClick={finish}
                className="min-h-11 rounded-full bg-primary py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-60"
              >
                {t('Verify')}
              </button>
              <div className="flex justify-between text-xs">
                <button
                  type="button"
                  onClick={() => setStep(false)}
                  className="inline-flex min-h-11 items-center underline"
                >
                  {t('Use a different email')}
                </button>
                <button
                  type="button"
                  disabled={resend > 0 || busy}
                  onClick={resendOtp}
                  className="inline-flex min-h-11 items-center underline disabled:no-underline disabled:opacity-50"
                >
                  {resend > 0 ? `${t('Resend code in')} ${resend}s` : t('Resend code')}
                </button>
              </div>
            </div>
          )}
          <p className="mt-7 text-center text-xs leading-5 text-muted-foreground">
            {t("By continuing you confirm you're 18 or older.")}{' '}
            <Link className="inline-flex min-h-11 min-w-11 items-center justify-center px-1 underline" href="/terms">
              {t('Terms')}
            </Link>{' '}
            ·{' '}
            <Link className="inline-flex min-h-11 min-w-11 items-center justify-center px-1 underline" href="/privacy">
              {t('Privacy')}
            </Link>
          </p>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            {signup ? `${t('Already have an account?')} ` : `${t('New to Peach Studio?')} `}
            <Link
              className="inline-flex min-h-11 items-center px-1 font-medium text-foreground underline"
              href={signup ? '/signin' : '/signup'}
            >
              {signup ? t('Sign in') : t('Create an account')}
            </Link>
          </p>
        </div>
      </section>
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          {toast}
        </div>
      )}
    </main>
  )
}
