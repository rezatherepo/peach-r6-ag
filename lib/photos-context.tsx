'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizePhotos, seedPhotos, type SavedPhoto } from '@/lib/storage-sanitize'
import { getAuthMode } from '@/lib/supabase/mode'

export type { SavedPhoto }

const seeds = seedPhotos
const STORAGE_KEY = 'peach-studio-photos-v1'
type PhotoStore = { photos: SavedPhoto[]; hydrated: boolean; addPhoto: (name: string, tint?: string) => SavedPhoto; removePhoto: (id: string) => void; markUsed: (id: string) => void; confirmPhoto: (id: string) => void }
const Context = createContext<PhotoStore | null>(null)
export function PhotosProvider({ children }: { children: React.ReactNode }) {
  const mode = getAuthMode()
  const [photos, setPhotos] = useState<SavedPhoto[]>(() => (mode === 'demo' ? seeds : []))
  const [hydrated, setHydrated] = useState(() => mode !== 'demo')
  useEffect(() => {
    if (mode !== 'demo') return
    try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) setPhotos(sanitizePhotos(JSON.parse(saved))) } catch { localStorage.removeItem(STORAGE_KEY) }
    const reset = () => setPhotos(seeds)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || event.newValue === null) return
      try { setPhotos(sanitizePhotos(JSON.parse(event.newValue))) } catch {}
    }
    window.addEventListener('peach-reset-demo', reset)
    window.addEventListener('storage', onStorage)
    setHydrated(true)
    return () => { window.removeEventListener('peach-reset-demo', reset); window.removeEventListener('storage', onStorage) }
  }, [mode])
  useEffect(() => { if (mode === 'demo' && hydrated) localStorage.setItem(STORAGE_KEY, JSON.stringify(photos)) }, [mode, photos, hydrated])
  const addPhoto = useCallback((name: string, tint = '#e8c1ad') => { const photo: SavedPhoto = { id: `photo-${Date.now()}`, name: name.trim() || 'My photo', tint, addedAt: new Date().toISOString(), consentConfirmed: false, usedIn: 0 }; setPhotos(current => [photo, ...current]); return photo }, [])
  const removePhoto = useCallback((id: string) => setPhotos(current => current.filter(photo => photo.id !== id)), [])
  const markUsed = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, usedIn: photo.usedIn + 1, consentConfirmed: true } : photo)), [])
  const confirmPhoto = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, consentConfirmed: true } : photo)), [])
  const value = useMemo(() => ({ photos, hydrated, addPhoto, removePhoto, markUsed, confirmPhoto }), [photos, hydrated, addPhoto, removePhoto, markUsed, confirmPhoto])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function usePhotos() { const value = useContext(Context); if (!value) throw new Error('usePhotos must be used within PhotosProvider'); return value }
