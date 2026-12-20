'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { scenes } from '@/lib/data'

export type Render = { id: string; sceneId: string | null; quality: string; status: 'processing' | 'ready' | 'failed' | 'blocked'; progress: number; peachesCost: number; unlocked: boolean; refunded: boolean; createdAt: string; kind: 'video' | 'photo'; title: string; prompt?: string; source: 'scene' | 'freeform' | 'photo'; durationSeconds?: number; referenceVideoSeconds?: number; hasPhoto?: boolean }
export type Notice = { id: string; type: 'render_ready' | 'refund' | 'peaches_added' | 'plan'; title: string; body: string; createdAt: string; read: boolean }
const seededAt = '2026-12-19T10:42:00.000Z'
export const seedRenders: Render[] = [
  { id: 'render-4821', sceneId: scenes[0].id, quality: '720p', status: 'ready', progress: 100, peachesCost: 400, unlocked: false, refunded: false, createdAt: seededAt, kind: 'video', title: scenes[0].title, source: 'scene' },
  { id: 'render-4820', sceneId: scenes[3].id, quality: '720p', status: 'processing', progress: 58, peachesCost: 400, unlocked: false, refunded: false, createdAt: '2026-12-19T10:38:00.000Z', kind: 'video', title: scenes[3].title, source: 'scene' },
  { id: 'render-4819', sceneId: scenes[5].id, quality: '720p', status: 'failed', progress: 0, peachesCost: 200, unlocked: false, refunded: false, createdAt: '2026-12-19T16:16:00.000Z', kind: 'video', title: scenes[5].title, source: 'scene' },
  { id: 'render-4817', sceneId: scenes[6].id, quality: '720p', status: 'blocked', progress: 0, peachesCost: 400, unlocked: false, refunded: false, createdAt: '2026-12-17T16:16:00.000Z', kind: 'video', title: scenes[6].title, source: 'scene' },
  { id: 'render-4818', sceneId: scenes[1].id, quality: '720p', status: 'ready', progress: 100, peachesCost: 200, unlocked: false, refunded: false, createdAt: '2026-12-18T12:00:00.000Z', kind: 'video', title: scenes[1].title, source: 'scene' },
]
export const seedNotifications: Notice[] = [
  { id: 'notice-welcome', type: 'plan', title: 'Welcome to Peach Studio', body: 'Your studio is ready whenever you are.', createdAt: '2026-12-20T09:00:00.000Z', read: false },
  { id: 'notice-preview', type: 'render_ready', title: 'Your free preview is ready', body: 'Your first scene is waiting in your Library.', createdAt: '2026-12-20T09:02:00.000Z', read: false },
  { id: 'notice-plan', type: 'plan', title: 'Starter plan active', body: '1,200 Peaches have been added to your balance.', createdAt: '2026-12-20T09:05:00.000Z', read: true },
]
type Store = { renders: Render[]; notifications: Notice[]; setRenders: React.Dispatch<React.SetStateAction<Render[]>>; setNotifications: React.Dispatch<React.SetStateAction<Notice[]>>; addNotification: (notice: Omit<Notice, 'id' | 'createdAt' | 'read'>) => void; resetRenders: () => void; updateRender: (id: string, patch: Partial<Render>) => void }
const Context = createContext<Store | null>(null)
export function RendersProvider({ children }: { children: React.ReactNode }) {
  const [renders, setRenders] = useState(seedRenders)
  const [notifications, setNotifications] = useState(seedNotifications)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    try { const saved = localStorage.getItem('peach-studio-renders-v1'); if (saved) { const parsed = JSON.parse(saved); if (Array.isArray(parsed)) setRenders(parsed.map(render => { const scene = render.sceneId ? scenes.find(item => item.id === render.sceneId) : undefined; return { ...render, kind: render.kind || 'video', source: render.source || 'scene', title: render.title || scene?.title || 'Custom scene' } })) } const notices = localStorage.getItem('peach-studio-notifications-v1'); if (notices) setNotifications(JSON.parse(notices)) } catch { localStorage.removeItem('peach-studio-renders-v1'); localStorage.removeItem('peach-studio-notifications-v1') }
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
