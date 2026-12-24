'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { sanitizeUserState, seedUserState, type Notice, type PeachesEntry, type UserRole, type UserState } from '@/lib/storage-sanitize'
import { getAuthMode, type AuthMode } from '@/lib/supabase/mode'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'
import { PRIVACY_VERSION, TERMS_VERSION } from '@/lib/legal'
import type { DbLocale, DbPlanTier, MeApiPayload } from '@/lib/server/me-schema'

export type { PeachesEntry, UserRole, UserState }

export type NotificationPrefs = { product: boolean; email: boolean; marketing: boolean }

export type ProfilePatchInput = {
  displayName?: string
  locale?: DbLocale
  notificationPrefs?: NotificationPrefs
  ageConfirmedAt?: string
  termsVersion?: string
  privacyVersion?: string
}

type ExtraUserState = {
  mode: AuthMode
  planTier: DbPlanTier
  planStatus: string
  planExpiresAt: string | null
  telegramUserId: number | null
  telegramUsername: string | null
  notificationPrefs: NotificationPrefs
  ageConfirmedAt: string | null
  termsVersion: string | null
  privacyVersion: string | null
}

type UserContextValue = UserState &
  ExtraUserState & {
    hydrated: boolean
    spend: (amount: number, label?: string) => boolean
    add: (amount: number, label?: string, expiresAt?: string) => void
    claimFreeTrial: () => boolean
    unlockClean: (amount: number) => boolean
    setPlan: (plan: UserState['plan']) => void
    signIn: (profile?: { name?: string; email?: string }) => void
    signOut: (scope?: 'local' | 'global') => void | Promise<void>
    markAllRead: () => void
    addNotice: (notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => void
    resetDemo: () => void
    deleteAccount: () => void | Promise<void>
    refreshMe: () => Promise<void>
    updateProfile: (patch: ProfilePatchInput) => Promise<{ ok: boolean; error?: string }>
  }

const seed = seedUserState
const emptySupabaseUser: UserState = {
  name: '',
  email: '',
  plan: 'Starter',
  role: 'user',
  peaches: 0,
  freeTrialUsed: false,
  signedIn: false,
  notifications: [],
  ledger: [],
}

const defaultExtra = (mode: AuthMode): ExtraUserState => ({
  mode,
  planTier: mode === 'demo' ? 'starter' : 'free',
  planStatus: 'active',
  planExpiresAt: null,
  telegramUserId: null,
  telegramUsername: null,
  notificationPrefs: { product: true, email: true, marketing: false },
  ageConfirmedAt: null,
  termsVersion: null,
  privacyVersion: null,
})

const UserContext = createContext<UserContextValue | null>(null)
const STORAGE_KEY = 'peach-studio-user-v1'

export function UserProvider({ children }: { children: React.ReactNode }) {
  const mode = getAuthMode()
  const [user, setUser] = useState<UserState>(() => (mode === 'demo' ? seed : emptySupabaseUser))
  const [extra, setExtra] = useState<ExtraUserState>(() => defaultExtra(mode))
  const [hydrated, setHydrated] = useState(false)
  const syncedLocalAgeRef = useRef(false)

  const refreshMe = useCallback(async () => {
    if (mode !== 'supabase') return
    try {
      const response = await fetch('/api/me', { cache: 'no-store' })
      if (!response.ok) {
        setUser(emptySupabaseUser)
        setExtra(defaultExtra('supabase'))
        setHydrated(true)
        return
      }
      const data = (await response.json()) as MeApiPayload
      const me = data.user
      setUser({
        name: me.name,
        email: me.email,
        plan: me.plan,
        role: me.role,
        peaches: me.peaches,
        freeTrialUsed: me.freeTrialUsed,
        signedIn: true,
        notifications: me.notifications,
        ledger: me.ledger,
      })
      setExtra({
        mode: 'supabase',
        planTier: me.planTier,
        planStatus: me.planStatus,
        planExpiresAt: me.planExpiresAt,
        telegramUserId: me.telegramUserId,
        telegramUsername: me.telegramUsername,
        notificationPrefs: me.notificationPrefs,
        ageConfirmedAt: me.ageConfirmedAt,
        termsVersion: me.termsVersion,
        privacyVersion: me.privacyVersion,
      })
      setHydrated(true)

      if (me.ageConfirmedAt) {
        try {
          localStorage.setItem('peach-age-confirmed', 'yes')
          localStorage.setItem('peach-age-confirmed-at', me.ageConfirmedAt)
        } catch {}
      } else if (!syncedLocalAgeRef.current && localStorage.getItem('peach-age-confirmed') === 'yes') {
        syncedLocalAgeRef.current = true
        const confirmedAt = localStorage.getItem('peach-age-confirmed-at') || new Date().toISOString()
        void fetch('/api/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ageConfirmedAt: confirmedAt,
            termsVersion: TERMS_VERSION,
            privacyVersion: PRIVACY_VERSION,
          }),
        }).then(res => {
          if (!res.ok) return
          setExtra(current => ({
            ...current,
            ageConfirmedAt: confirmedAt,
            termsVersion: TERMS_VERSION,
            privacyVersion: PRIVACY_VERSION,
          }))
        })
      }
    } catch {
      setUser(emptySupabaseUser)
      setExtra(defaultExtra('supabase'))
      setHydrated(true)
    }
  }, [mode])

  useEffect(() => {
    if (mode === 'demo') {
      try {
        const stored = localStorage.getItem(STORAGE_KEY)
        if (stored) setUser(sanitizeUserState(JSON.parse(stored)))
      } catch {
        localStorage.removeItem(STORAGE_KEY)
      }
      setHydrated(true)
      const onStorage = (event: StorageEvent) => {
        if (event.key !== STORAGE_KEY || event.newValue === null) return
        try {
          setUser(sanitizeUserState(JSON.parse(event.newValue)))
        } catch {}
      }
      window.addEventListener('storage', onStorage)
      return () => window.removeEventListener('storage', onStorage)
    }

    const supabase = createSupabaseBrowserClient()
    let cancelled = false
    const timer = window.setTimeout(async () => {
      if (cancelled) return
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (cancelled) return
      if (session) {
        await refreshMe()
      } else {
        setUser(emptySupabaseUser)
        setExtra(defaultExtra('supabase'))
        setHydrated(true)
      }
    }, 0)

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return
      if (session) {
        void refreshMe()
      } else {
        setUser(emptySupabaseUser)
        setExtra(defaultExtra('supabase'))
        setHydrated(true)
      }
    })

    const onAgeConfirmed = () => {
      if (cancelled) return
      void supabase.auth.getSession().then(({ data: { session } }) => {
        if (cancelled || !session) return
        const at = localStorage.getItem('peach-age-confirmed-at') || new Date().toISOString()
        void fetch('/api/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ageConfirmedAt: at,
            termsVersion: TERMS_VERSION,
            privacyVersion: PRIVACY_VERSION,
          }),
        }).then(res => {
          if (res.ok && !cancelled) {
            setExtra(current => ({
              ...current,
              ageConfirmedAt: at,
              termsVersion: TERMS_VERSION,
              privacyVersion: PRIVACY_VERSION,
            }))
          }
        })
      })
    }
    window.addEventListener('peach-age-confirmed', onAgeConfirmed)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      subscription.unsubscribe()
      window.removeEventListener('peach-age-confirmed', onAgeConfirmed)
    }
  }, [mode, refreshMe])

  useEffect(() => {
    if (mode === 'demo' && hydrated) localStorage.setItem(STORAGE_KEY, JSON.stringify(user))
  }, [mode, user, hydrated])

  const addNotice = useCallback(
    (notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => {
      if (mode !== 'demo') return
      setUser(current => ({
        ...current,
        notifications: [
          { ...notice, id: `notice-${Date.now()}-${Math.random().toString(36).slice(2)}`, createdAt: new Date().toISOString(), read: false },
          ...current.notifications,
        ],
      }))
    },
    [mode],
  )

  const spend = useCallback(
    (amount: number, label = 'Render') => {
      if (mode !== 'demo') return false
      if (!Number.isFinite(amount) || amount < 0 || user.peaches < amount) return false
      setUser(current => {
        if (current.peaches < amount) return current
        const entry: PeachesEntry[] =
          amount > 0 ? [{ id: `ledger-${Date.now()}-${Math.random().toString(36).slice(2)}`, amount: -amount, label, createdAt: new Date().toISOString() }] : []
        return { ...current, peaches: current.peaches - amount, ledger: [...entry, ...current.ledger] }
      })
      return true
    },
    [mode, user.peaches],
  )

  const add = useCallback(
    (amount: number, label = 'Peaches added', expiresAt?: string) => {
      if (mode !== 'demo') return
      const value = Math.max(0, amount)
      if (!Number.isFinite(value) || value === 0) return
      const entry: PeachesEntry = {
        id: `ledger-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        amount: value,
        label,
        createdAt: new Date().toISOString(),
        ...(expiresAt ? { expiresAt } : {}),
      }
      setUser(current => ({ ...current, peaches: current.peaches + value, ledger: [entry, ...current.ledger] }))
      addNotice({ type: 'peaches_added', title: label, body: `${value.toLocaleString()} Peaches added to your balance.`, href: '/peaches' })
    },
    [mode, addNotice],
  )

  const claimFreeTrial = useCallback(() => {
    if (mode !== 'demo' || user.freeTrialUsed) return false
    setUser(current => ({ ...current, freeTrialUsed: true }))
    return true
  }, [mode, user.freeTrialUsed])

  const unlockClean = useCallback((amount: number) => spend(amount, 'Clean 1080p unlock'), [spend])

  const setPlan = useCallback(
    (plan: UserState['plan']) => {
      if (mode !== 'demo') return
      const allowance = plan === 'Starter' ? 1200 : plan === 'Studio' ? 6000 : 12000
      const createdAt = new Date().toISOString()
      setUser(current => ({
        ...current,
        plan,
        peaches: current.peaches + allowance,
        ledger: [{ id: `ledger-${Date.now()}`, amount: allowance, label: `${plan} plan allowance`, createdAt }, ...current.ledger],
      }))
      addNotice({ type: 'plan', title: `You’re on ${plan}`, body: `Your ${plan} plan is now active.`, href: '/peaches' })
      addNotice({ type: 'peaches_added', title: `${plan} plan allowance`, body: `${allowance.toLocaleString()} Peaches added to your balance.`, href: '/peaches' })
    },
    [mode, addNotice],
  )

  const signIn = useCallback(
    (profile?: { name?: string; email?: string }) => {
      if (mode !== 'demo') return
      setUser(current => ({
        ...current,
        signedIn: true,
        ...(profile?.name ? { name: profile.name } : {}),
        ...(profile?.email ? { email: profile.email } : {}),
      }))
    },
    [mode],
  )

  const signOut = useCallback(
    async (scope: 'local' | 'global' = 'local') => {
      if (mode === 'demo') {
        setUser(current => ({ ...current, signedIn: false }))
        return
      }
      await fetch('/api/auth/signout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      }).catch(() => undefined)
      setUser(emptySupabaseUser)
      setExtra(defaultExtra('supabase'))
    },
    [mode],
  )

  const markAllRead = useCallback(() => {
    setUser(current => ({ ...current, notifications: current.notifications.map(item => ({ ...item, read: true })) }))
  }, [])

  const resetDemo = useCallback(() => {
    if (mode !== 'demo') return
    setUser(seed)
    window.dispatchEvent(new Event('peach-reset-demo'))
  }, [mode])

  const deleteAccount = useCallback(async () => {
    if (mode === 'supabase') {
      await fetch('/api/me', { method: 'DELETE' }).catch(() => undefined)
      try {
        localStorage.removeItem('peach-age-confirmed-at')
      } catch {}
      setUser(emptySupabaseUser)
      setExtra(defaultExtra('supabase'))
      return
    }
    const wiped: UserState = { ...seed, signedIn: false, notifications: [], ledger: [], peaches: 0, freeTrialUsed: false }
    try {
      localStorage.removeItem('peach-studio-renders-v1')
      localStorage.removeItem('peach-studio-photos-v1')
      localStorage.removeItem('peach-studio-notifications-v1')
      localStorage.removeItem('peach-studio-analytics-v1')
      localStorage.removeItem(STORAGE_KEY)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(wiped))
    } catch {}
    setUser(wiped)
    window.dispatchEvent(new Event('peach-reset-demo'))
  }, [mode])

  const updateProfile = useCallback(
    async (patch: ProfilePatchInput): Promise<{ ok: boolean; error?: string }> => {
      if (mode === 'demo') {
        if (patch.displayName) signIn({ name: patch.displayName })
        if (patch.notificationPrefs) setExtra(current => ({ ...current, notificationPrefs: patch.notificationPrefs! }))
        return { ok: true }
      }
      try {
        const res = await fetch('/api/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        })
        const payload = (await res.json()) as {
          error?: string
          profile?: {
            name?: string
            notificationPrefs?: NotificationPrefs
            ageConfirmedAt?: string | null
            termsVersion?: string | null
            privacyVersion?: string | null
          }
        }
        if (!res.ok) return { ok: false, error: payload.error || 'Unable to update profile' }
        if (payload.profile?.name) {
          setUser(current => ({ ...current, name: payload.profile!.name! }))
        }
        setExtra(current => ({
          ...current,
          ...(payload.profile?.notificationPrefs ? { notificationPrefs: payload.profile.notificationPrefs } : {}),
          ...(payload.profile?.ageConfirmedAt !== undefined ? { ageConfirmedAt: payload.profile.ageConfirmedAt } : {}),
          ...(payload.profile?.termsVersion !== undefined ? { termsVersion: payload.profile.termsVersion } : {}),
          ...(payload.profile?.privacyVersion !== undefined ? { privacyVersion: payload.profile.privacyVersion } : {}),
        }))
        return { ok: true }
      } catch {
        return { ok: false, error: 'Unable to update profile' }
      }
    },
    [mode, signIn],
  )

  const value = useMemo(
    () => ({
      ...user,
      ...extra,
      hydrated,
      spend,
      add,
      claimFreeTrial,
      unlockClean,
      setPlan,
      signIn,
      signOut,
      markAllRead,
      addNotice,
      resetDemo,
      deleteAccount,
      refreshMe,
      updateProfile,
    }),
    [
      user,
      extra,
      hydrated,
      spend,
      add,
      claimFreeTrial,
      unlockClean,
      setPlan,
      signIn,
      signOut,
      markAllRead,
      addNotice,
      resetDemo,
      deleteAccount,
      refreshMe,
      updateProfile,
    ],
  )

  return <UserContext.Provider value={value}>{children}</UserContext.Provider>
}

export function useUser() {
  const value = useContext(UserContext)
  if (!value) throw new Error('useUser must be used within UserProvider')
  return value
}
