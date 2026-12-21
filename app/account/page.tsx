'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Navbar, Footer, PeachCheckbox } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'
import { usePhotos } from '@/lib/photos-context'
import { useRenders } from '@/lib/renders-context'
import { flags } from '@/lib/flags'
import { languages, useLanguage } from '@/lib/i18n'
import { SignInRequired } from '@/components/sign-in-required'
import { uiLanguageToDbLocale } from '@/lib/server/me-schema'

export default function AccountPage() {
  const router = useRouter()
  const u = useUser()
  const { photos, addPhoto, removePhoto, confirmPhoto } = usePhotos()
  const { renders } = useRenders()
  const { language, setLanguage } = useLanguage()
  const [telegramConnected, setTelegramConnected] = useState(false)
  const [tgLink, setTgLink] = useState<{ token: string; deepLink: string | null; botUsername: string | null } | null>(null)
  const [edit, setEdit] = useState(false)
  const [name, setName] = useState(u.name)
  const [nameError, setNameError] = useState('')
  const [toast, setToast] = useState('')
  const [preferences, setPreferences] = useState([true, false, true])
  const [prefsOverride, setPrefsOverride] = useState<boolean[] | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [ageConfirmedAt, setAgeConfirmedAt] = useState('')
  const isTelegramConnected = u.mode === 'supabase' ? u.telegramUserId !== null : telegramConnected
  const resolvedPreferences =
    prefsOverride ??
    (u.mode === 'supabase'
      ? [u.notificationPrefs.email, u.notificationPrefs.product, preferences[2]]
      : preferences)

  useEffect(() => {
    const formatDate = (raw: string | null) => {
      if (!raw) return ''
      const parsed = new Date(raw)
      if (Number.isNaN(parsed.getTime())) return ''
      return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    }
    const syncAgeDate = () => {
      const formatted = formatDate(u.ageConfirmedAt || localStorage.getItem('peach-age-confirmed-at'))
      if (formatted) setAgeConfirmedAt(formatted)
    }
    const timer = window.setTimeout(() => {
      try {
        const savedPreferences = JSON.parse(localStorage.getItem('peach-account-preferences-v1') || 'null')
        if (Array.isArray(savedPreferences) && savedPreferences.length === 3) {
          setPreferences(savedPreferences)
        }
        if (u.mode === 'demo') {
          setTelegramConnected(localStorage.getItem('peach-telegram-connected') === 'yes')
        }
        syncAgeDate()
      } catch {}
    }, 0)
    window.addEventListener('peach-age-confirmed', syncAgeDate)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('peach-age-confirmed', syncAgeDate)
    }
  }, [u.mode, u.ageConfirmedAt])

  const notify = (s: string) => {
    setToast(s)
    setTimeout(() => setToast(''), 2200)
  }

  const handlePhotoUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      notify('Please choose an image file')
      return
    }
    const photo = addPhoto(file.name.split('.').slice(0, -1).join('.') || file.name)
    confirmPhoto(photo.id)
    notify('Photo saved — permission confirmed')
  }

  const exportData = async () => {
    let payload: unknown
    if (u.mode === 'supabase') {
      try {
        const res = await fetch('/api/me/export', { cache: 'no-store' })
        if (!res.ok) {
          notify('Unable to export data')
          return
        }
        payload = await res.json()
      } catch {
        notify('Unable to export data')
        return
      }
    } else {
      payload = {
        exportedAt: new Date().toISOString(),
        profile: { name: u.name, email: u.email, plan: u.plan, role: u.role, peaches: u.peaches, freeTrialUsed: u.freeTrialUsed },
        ledger: u.ledger,
        renders,
        savedPhotos: photos,
        notifications: u.notifications,
      }
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'peach-studio-data.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify('Export ready — peach-studio-data.json')
  }

  const handleTelegramToggle = async () => {
    if (u.mode === 'demo') {
      const next = !telegramConnected
      setTelegramConnected(next)
      localStorage.setItem('peach-telegram-connected', next ? 'yes' : 'no')
      notify(next ? 'Telegram connected' : 'Telegram disconnected')
      return
    }
    if (isTelegramConnected) {
      const res = await fetch('/api/auth/telegram/link', { method: 'DELETE' })
      if (res.ok) {
        setTgLink(null)
        await u.refreshMe()
        notify('Telegram disconnected')
      } else {
        notify('Unable to disconnect Telegram')
      }
      return
    }
    const res = await fetch('/api/auth/telegram/link', { method: 'POST' })
    if (!res.ok) {
      notify('Unable to create Telegram link')
      return
    }
    const data = (await res.json()) as { token: string; deepLink: string | null; botUsername: string | null }
    setTgLink(data)
    notify('Open Telegram and press Start to link')
  }

  const saveName = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError('Enter your name')
      return
    }
    setNameError('')
    const res = await u.updateProfile({ displayName: trimmed })
    if (!res.ok) {
      setNameError(res.error || 'Unable to update profile')
      return
    }
    setName(trimmed)
    setEdit(false)
    notify('Profile updated')
  }

  if (!u.signedIn) {
    return (
      <SignInRequired
        title="Sign in to your studio"
        note="Manage your profile, saved photos, and privacy settings once you sign in."
      />
    )
  }

  const telegramDescription =
    u.mode === 'supabase'
      ? isTelegramConnected
        ? `Connected${u.telegramUsername ? ` as @${u.telegramUsername}` : ''}.`
        : 'Get a message when a render is ready.'
      : isTelegramConnected
        ? 'Connected to @PeachStudioBot.'
        : 'Get a message when a render is ready.'

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-8 px-5 pb-20 pt-28 md:grid-cols-[190px_minmax(0,1fr)] md:px-8">
        <aside className="h-fit min-w-0 max-w-full md:sticky md:top-24">
          <h1 className="text-3xl font-semibold">Account</h1>
          <nav aria-label="Account sections" className="mt-5 flex w-full min-w-0 max-w-full gap-4 overflow-x-auto text-sm md:flex-col">
            {['Profile', 'Plan & Peaches', 'Saved photos', 'Privacy & data', '18+ confirmation'].map(s => (
              <a
                key={s}
                href={`#${s.toLowerCase().replaceAll(' ', '-').replace('&-','')}`}
                className="inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap px-1 text-muted-foreground hover:text-foreground md:justify-start"
              >
                {s}
              </a>
            ))}
          </nav>
        </aside>
        <div className="flex min-w-0 flex-col gap-6">
          <section id="profile" className="min-w-0 rounded-2xl border border-border bg-card p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">Profile</h2>
              <button
                onClick={() => {
                  if (!edit) {
                    setName(u.name)
                    setNameError('')
                  }
                  setEdit(!edit)
                }}
                className="inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-sm underline"
              >
                {edit ? 'Cancel' : 'Edit'}
              </button>
            </div>
            {edit ? (
              <form onSubmit={saveName} className="mt-5">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    aria-label="Name"
                    maxLength={60}
                    value={name}
                    onChange={e => {
                      setName(e.target.value)
                      if (nameError) setNameError('')
                    }}
                    className="min-h-11 rounded-xl border border-border bg-background px-3 py-2"
                  />
                  <button className="min-h-11 rounded-full bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary-hover">
                    Save
                  </button>
                </div>
                {nameError && (
                  <p role="alert" className="mt-2 text-xs text-destructive">
                    {nameError}
                  </p>
                )}
              </form>
            ) : (
              <div className="mt-5 flex min-w-0 items-center gap-4">
                <div className="grid size-12 shrink-0 place-items-center rounded-full bg-accent font-semibold text-accent-foreground">
                  {u.name.trim()[0]?.toUpperCase() || 'P'}
                </div>
                <div className="min-w-0">
                  <p className="font-medium break-words [overflow-wrap:anywhere]">{u.name}</p>
                  <p className="break-words text-sm text-muted-foreground">{u.email} · Member since Dec 2026</p>
                </div>
              </div>
            )}
          </section>
          {flags.inviteProgram && (
            <section className="rounded-2xl border border-border bg-card p-6">
              <h2 className="text-lg font-semibold">Make more together</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Invite a friend and you both earn 100 Peaches after their first render.
              </p>
              <div className="mt-4 flex flex-wrap gap-4">
                <Link href="/invite" className="inline-flex min-h-11 items-center text-sm font-medium underline">
                  Invite a friend
                </Link>
                <button
                  onClick={() => window.dispatchEvent(new Event('peach-replay-welcome'))}
                  className="inline-flex min-h-11 items-center text-sm underline"
                >
                  Replay welcome tour
                </button>
              </div>
            </section>
          )}
          {flags.telegramBot && (
            <section className="rounded-2xl border border-border bg-card p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold">Render alerts on Telegram</h2>
                  <p className="mt-2 text-sm text-muted-foreground">{telegramDescription}</p>
                </div>
                <button
                  onClick={handleTelegramToggle}
                  className="min-h-11 rounded-full border border-border bg-card px-4 py-2.5 text-sm font-medium hover:bg-muted"
                >
                  {u.mode === 'supabase' ? (isTelegramConnected ? 'Disconnect' : 'Connect') : isTelegramConnected ? 'Connected' : 'Connect'}
                </button>
              </div>
              {tgLink && !isTelegramConnected && (
                <div className="mt-4 rounded-xl border border-border bg-muted/40 p-4 text-xs">
                  {tgLink.deepLink ? (
                    <a
                      href={tgLink.deepLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-11 items-center font-medium text-primary underline"
                    >
                      Open Telegram to connect ({`/start ${tgLink.token}`})
                    </a>
                  ) : (
                    <p className="text-muted-foreground">
                      Send <code>/start {tgLink.token}</code> to your Peach Studio bot to complete linking.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(`/start ${tgLink.token}`)
                        notify('Command copied')
                      }}
                      className="inline-flex min-h-11 items-center rounded-full border border-border px-3 py-1.5 text-xs hover:bg-muted"
                    >
                      Copy /start command
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await u.refreshMe()
                        notify('Checked Telegram status')
                      }}
                      className="inline-flex min-h-11 items-center rounded-full border border-border px-3 py-1.5 text-xs hover:bg-muted"
                    >
                      Refresh status
                    </button>
                  </div>
                </div>
              )}
              <p className="mt-3 text-xs text-muted-foreground">Messages from @PeachStudioBot</p>
            </section>
          )}
          <section id="plan-peaches" className="rounded-2xl border border-border bg-card p-6">
            <h2 className="text-xl font-semibold">Plan & Peaches</h2>
            <p className="mt-3 break-words text-sm">
              {u.mode === 'supabase' && u.planTier === 'free' ? 'Free' : u.plan} plan · {u.peaches.toLocaleString()} Peaches · Next refill 20 Jan 2027
            </p>
            <Link href="/peaches" className="mt-3 inline-flex min-h-11 items-center text-sm underline">
              Manage plan and balance →
            </Link>
          </section>
          <section id="saved-photos" className="rounded-2xl border border-border bg-card p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">Saved photos</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Photos you have permission to use in any create flow.
                </p>
              </div>
              <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">
                Add a photo
                <input type="file" accept="image/*" className="sr-only" onChange={handlePhotoUpload} />
              </label>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {photos
                .filter(photo => photo.consentConfirmed)
                .map(photo => (
                  <article key={photo.id} className="rounded-2xl border border-border p-4">
                    <div className="flex items-center gap-3">
                      <span
                        className="grid size-14 shrink-0 place-items-center rounded-full text-sm font-medium"
                        style={{ backgroundColor: photo.tint }}
                      >
                        {photo.name.slice(0, 1)}
                      </span>
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-medium">{photo.name}</h3>
                        <span className="mt-1 inline-flex rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">
                          Adult · permission confirmed
                        </span>
                      </div>
                    </div>
                    <p className="mt-4 text-xs text-muted-foreground">Used in {photo.usedIn} renders</p>
                    <button
                      onClick={() => {
                        removePhoto(photo.id)
                        notify('Saved photo removed')
                      }}
                      className="mt-3 inline-flex min-h-11 items-center text-xs underline"
                    >
                      Remove
                    </button>
                  </article>
                ))}
              <label className="grid min-h-36 cursor-pointer place-items-center rounded-2xl border border-dashed border-border text-sm text-muted-foreground hover:bg-muted/30">
                + Add a photo
                <input type="file" accept="image/*" className="sr-only" onChange={handlePhotoUpload} />
              </label>
            </div>
          </section>
          <section id="privacy-data" className="rounded-2xl border border-border bg-card p-6">
            <h2 className="text-xl font-semibold">Privacy & data</h2>
            {['Email me when a render finishes', 'Browser notifications', 'Usage analytics'].map((label, i) => (
              <label
                key={label}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-4 border-b border-border py-2 text-sm"
              >
                <span>{label}</span>
                <PeachCheckbox
                  checked={resolvedPreferences[i]}
                  onChange={event => {
                    const next = resolvedPreferences.map((value, index) => (index === i ? event.target.checked : value))
                    setPreferences(next)
                    setPrefsOverride(next)
                    localStorage.setItem('peach-account-preferences-v1', JSON.stringify(next))
                    window.dispatchEvent(new Event('peach-analytics-preference-changed'))
                    if (u.mode === 'supabase' && i < 2) {
                      void u.updateProfile({
                        notificationPrefs: {
                          email: next[0],
                          product: next[1],
                          marketing: u.notificationPrefs.marketing,
                        },
                      })
                    }
                  }}
                  ariaLabel={label}
                />
              </label>
            ))}
            <div className="mt-5 flex flex-wrap gap-3">
              <button onClick={exportData} className="min-h-11 rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">
                Export my data
              </button>
              <button
                onClick={async () => {
                  await u.signOut('global')
                  router.push('/')
                  router.refresh()
                }}
                className="min-h-11 rounded-full border border-border px-4 py-2 text-sm hover:bg-muted"
              >
                Sign out of all devices
              </button>
              {confirmDelete ? (
                <>
                  <button
                    onClick={async () => {
                      await u.deleteAccount()
                      router.push('/')
                    }}
                    className="min-h-11 rounded-full bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:bg-destructive/90"
                  >
                    Yes, delete my account
                  </button>
                  <button
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-11 rounded-full border border-border px-4 py-2 text-sm hover:bg-muted"
                  >
                    Keep account
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-11 rounded-full border border-destructive px-4 py-2 text-sm text-destructive hover:bg-destructive/10"
                >
                  Delete account
                </button>
              )}
            </div>
          </section>
          <section className="rounded-2xl border border-border bg-card p-6">
            <h2 className="text-lg font-semibold">Language</h2>
            <label className="mt-3 flex max-w-xs items-center justify-between gap-4 text-sm text-muted-foreground">
              Display language
              <select
                aria-label="Display language"
                value={language}
                onChange={event => {
                  const nextLang = event.target.value as typeof language
                  setLanguage(nextLang)
                  if (u.mode === 'supabase') {
                    void u.updateProfile({ locale: uiLanguageToDbLocale(nextLang) })
                  }
                }}
                className="min-h-11 rounded-full border border-border bg-background px-3 py-2 text-foreground"
              >
                {languages.map(item => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
          </section>
          <section id="18+-confirmation" className="rounded-2xl border border-border bg-card p-6">
            <h2 className="text-xl font-semibold">18+ confirmation</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {ageConfirmedAt ? `Confirmed ${ageConfirmedAt}` : 'Confirmed on this device'}
            </p>
            <button
              onClick={() => window.dispatchEvent(new Event('peach-open-age-gate'))}
              className="mt-3 inline-flex min-h-11 items-center text-sm underline"
            >
              Review
            </button>
          </section>
        </div>
      </div>
      <Footer />
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">
          {toast}
        </div>
      )}
    </main>
  )
}
