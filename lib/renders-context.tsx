'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizeRenders, seedRenders, type Notice, type Render } from '@/lib/storage-sanitize'

export type { Notice, Render }
export { seedRenders }

type Store = { renders: Render[]; setRenders: React.Dispatch<React.SetStateAction<Render[]>>; resetRenders: () => void; updateRender: (id: string, patch: Partial<Render>) => void }
const STORAGE_KEY = 'peach-studio-renders-v1'
const Context = createContext<Store | null>(null)
export function RendersProvider({ children }: { children: React.ReactNode }) {
  const [renders, setRenders] = useState(seedRenders)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) setRenders(sanitizeRenders(JSON.parse(saved))) } catch { localStorage.removeItem(STORAGE_KEY) }
    const reset = () => setRenders(seedRenders)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || event.newValue === null) return
      try { setRenders(sanitizeRenders(JSON.parse(event.newValue))) } catch {}
    }
    window.addEventListener('peach-reset-demo', reset)
    window.addEventListener('storage', onStorage)
    setHydrated(true)
    return () => { window.removeEventListener('peach-reset-demo', reset); window.removeEventListener('storage', onStorage) }
  }, [])
  useEffect(() => { if (hydrated) localStorage.setItem(STORAGE_KEY, JSON.stringify(renders)) }, [renders, hydrated])
  const resetRenders = useCallback(() => setRenders(seedRenders), [])
  const updateRender = useCallback((id: string, patch: Partial<Render>) => setRenders(current => current.map(render => render.id === id ? { ...render, ...patch } : render)), [])
  const value = useMemo(() => ({ renders, setRenders, resetRenders, updateRender }), [renders, resetRenders, updateRender])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function useRenders() { const value = useContext(Context); if (!value) throw new Error('useRenders must be used within RendersProvider'); return value }
