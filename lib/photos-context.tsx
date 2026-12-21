'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizePhotos, seedPhotos, type SavedPhoto } from '@/lib/storage-sanitize'

export type { SavedPhoto }

const seeds = seedPhotos
type PhotoStore = { photos: SavedPhoto[]; addPhoto: (name: string, tint?: string) => SavedPhoto; removePhoto: (id: string) => void; markUsed: (id: string) => void; confirmPhoto: (id: string) => void }
const Context = createContext<PhotoStore | null>(null)
export function PhotosProvider({ children }: { children: React.ReactNode }) {
  const [photos, setPhotos] = useState(seeds)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    try { const saved = localStorage.getItem('peach-studio-photos-v1'); if (saved) setPhotos(sanitizePhotos(JSON.parse(saved))) } catch { localStorage.removeItem('peach-studio-photos-v1') }
    const reset = () => setPhotos(seeds)
    window.addEventListener('peach-reset-demo', reset)
    setHydrated(true)
    return () => window.removeEventListener('peach-reset-demo', reset)
  }, [])
  useEffect(() => { if (hydrated) localStorage.setItem('peach-studio-photos-v1', JSON.stringify(photos)) }, [photos, hydrated])
  const addPhoto = useCallback((name: string, tint = '#e8c1ad') => { const photo: SavedPhoto = { id: `photo-${Date.now()}`, name: name.trim() || 'My photo', tint, addedAt: new Date().toISOString(), consentConfirmed: false, usedIn: 0 }; setPhotos(current => [photo, ...current]); return photo }, [])
  const removePhoto = useCallback((id: string) => setPhotos(current => current.filter(photo => photo.id !== id)), [])
  const markUsed = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, usedIn: photo.usedIn + 1, consentConfirmed: true } : photo)), [])
  const confirmPhoto = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, consentConfirmed: true } : photo)), [])
  const value = useMemo(() => ({ photos, addPhoto, removePhoto, markUsed, confirmPhoto }), [photos, addPhoto, removePhoto, markUsed, confirmPhoto])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function usePhotos() { const value = useContext(Context); if (!value) throw new Error('usePhotos must be used within PhotosProvider'); return value }
