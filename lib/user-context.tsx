'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizeUserState, seedUserState, type Notice, type PeachesEntry, type UserRole, type UserState } from '@/lib/storage-sanitize'

export type { PeachesEntry, UserRole, UserState }

type UserContextValue = UserState & {
  hydrated: boolean
  spend: (amount: number, label?: string) => boolean
  add: (amount: number, label?: string, expiresAt?: string) => void
  claimFreeTrial: () => boolean
  unlockClean: (amount: number) => boolean
  setPlan: (plan: UserState['plan']) => void
  signIn: (profile?: { name?: string; email?: string }) => void
  signOut: () => void
  markAllRead: () => void
  addNotice: (notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => void
  resetDemo: () => void
  deleteAccount: () => void
}
const seed = seedUserState
const UserContext = createContext<UserContextValue | null>(null)
const STORAGE_KEY = 'peach-studio-user-v1'
export function UserProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState(seed)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    try { const stored = localStorage.getItem(STORAGE_KEY); if (stored) setUser(sanitizeUserState(JSON.parse(stored))) } catch { localStorage.removeItem(STORAGE_KEY) }
    setHydrated(true)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || event.newValue === null) return
      try { setUser(sanitizeUserState(JSON.parse(event.newValue))) } catch {}
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  useEffect(() => { if (hydrated) localStorage.setItem(STORAGE_KEY, JSON.stringify(user)) }, [user, hydrated])
  const addNotice = useCallback((notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => setUser(current => ({ ...current, notifications: [{ ...notice, id: `notice-${Date.now()}-${Math.random().toString(36).slice(2)}`, createdAt: new Date().toISOString(), read: false }, ...current.notifications] })), [])
  const spend = useCallback((amount: number, label = 'Render') => { if (!Number.isFinite(amount) || amount < 0 || user.peaches < amount) return false; setUser(current => { if (current.peaches < amount) return current; const entry: PeachesEntry[] = amount > 0 ? [{ id: `ledger-${Date.now()}-${Math.random().toString(36).slice(2)}`, amount: -amount, label, createdAt: new Date().toISOString() }] : []; return { ...current, peaches: current.peaches - amount, ledger: [...entry, ...current.ledger] } }); return true }, [user.peaches])
  const add = useCallback((amount: number, label = 'Peaches added', expiresAt?: string) => { const value = Math.max(0, amount); if (!Number.isFinite(value) || value === 0) return; const entry: PeachesEntry = { id: `ledger-${Date.now()}-${Math.random().toString(36).slice(2)}`, amount: value, label, createdAt: new Date().toISOString(), ...(expiresAt ? { expiresAt } : {}) }; setUser(current => ({ ...current, peaches: current.peaches + value, ledger: [entry, ...current.ledger] })); addNotice({ type: 'peaches_added', title: label, body: `${value.toLocaleString()} Peaches added to your balance.`, href: '/peaches' }) }, [addNotice])
  const claimFreeTrial = useCallback(() => { if (user.freeTrialUsed) return false; setUser(current => ({ ...current, freeTrialUsed: true })); return true }, [user.freeTrialUsed])
  const unlockClean = useCallback((amount: number) => spend(amount, 'Clean 1080p unlock'), [spend])
  const setPlan = useCallback((plan: UserState['plan']) => { const allowance = plan === 'Starter' ? 1200 : plan === 'Studio' ? 6000 : 12000; const createdAt = new Date().toISOString(); setUser(current => ({ ...current, plan, peaches: current.peaches + allowance, ledger: [{ id: `ledger-${Date.now()}`, amount: allowance, label: `${plan} plan allowance`, createdAt }, ...current.ledger] })); addNotice({ type: 'plan', title: `You’re on ${plan}`, body: `Your ${plan} plan is now active.`, href: '/peaches' }); addNotice({ type: 'peaches_added', title: `${plan} plan allowance`, body: `${allowance.toLocaleString()} Peaches added to your balance.`, href: '/peaches' }) }, [addNotice])
  const signIn = useCallback((profile?: { name?: string; email?: string }) => setUser(current => ({ ...current, signedIn: true, ...(profile?.name ? { name: profile.name } : {}), ...(profile?.email ? { email: profile.email } : {}) })), [])
  const signOut = useCallback(() => setUser(current => ({ ...current, signedIn: false })), [])
  const markAllRead = useCallback(() => setUser(current => ({ ...current, notifications: current.notifications.map(item => ({ ...item, read: true })) })), [])
  const resetDemo = useCallback(() => { setUser(seed); window.dispatchEvent(new Event('peach-reset-demo')) }, [])
  const deleteAccount = useCallback(() => {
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
  }, [])
  const value = useMemo(() => ({ ...user, hydrated, spend, add, claimFreeTrial, unlockClean, setPlan, signIn, signOut, markAllRead, addNotice, resetDemo, deleteAccount }), [user, hydrated, spend, add, claimFreeTrial, unlockClean, setPlan, signIn, signOut, markAllRead, addNotice, resetDemo, deleteAccount])
  return <UserContext.Provider value={value}>{children}</UserContext.Provider>
}
export function useUser() { const value = useContext(UserContext); if (!value) throw new Error('useUser must be used within UserProvider'); return value }
