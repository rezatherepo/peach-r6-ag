'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizeNotifications, sanitizeRenders, seedNotifications, seedRenders, type Notice, type Render } from '@/lib/storage-sanitize'

export type { Notice, Render }
export { seedNotifications, seedRenders }

type Store = { renders: Render[]; notifications: Notice[]; setRenders: React.Dispatch<React.SetStateAction<Render[]>>; setNotifications: React.Dispatch<React.SetStateAction<Notice[]>>; addNotification: (notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => void; resetRenders: () => void; updateRender: (id: string, patch: Partial<Render>) => void }
const Context = createContext<Store | null>(null)
export function RendersProvider({ children }: { children: React.ReactNode }) {
  const [renders, setRenders] = useState(seedRenders)
  const [notifications, setNotifications] = useState(seedNotifications)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    try { const saved = localStorage.getItem('peach-studio-renders-v1'); if (saved) setRenders(sanitizeRenders(JSON.parse(saved))); const notices = localStorage.getItem('peach-studio-notifications-v1'); if (notices) setNotifications(sanitizeNotifications(JSON.parse(notices))) } catch { localStorage.removeItem('peach-studio-renders-v1'); localStorage.removeItem('peach-studio-notifications-v1') }
    const reset = () => { setRenders(seedRenders); setNotifications(seedNotifications) }
    window.addEventListener('peach-reset-demo', reset)
    setHydrated(true)
    return () => window.removeEventListener('peach-reset-demo', reset)
  }, [])
  useEffect(() => { if (hydrated) { localStorage.setItem('peach-studio-renders-v1', JSON.stringify(renders)); localStorage.setItem('peach-studio-notifications-v1', JSON.stringify(notifications)) } }, [renders, notifications, hydrated])
  const addNotification = useCallback((notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => setNotifications(current => [{ ...notice, id: `notice-${Date.now()}`, createdAt: new Date().toISOString(), read: false }, ...current]), [])
  const resetRenders = useCallback(() => { setRenders(seedRenders); setNotifications(seedNotifications) }, [])
  const updateRender = useCallback((id: string, patch: Partial<Render>) => setRenders(current => current.map(render => render.id === id ? { ...render, ...patch } : render)), [])
  const value = useMemo(() => ({ renders, notifications, setRenders, setNotifications, addNotification, resetRenders, updateRender }), [renders, notifications, addNotification, resetRenders, updateRender])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function useRenders() { const value = useContext(Context); if (!value) throw new Error('useRenders must be used within RendersProvider'); return value }
