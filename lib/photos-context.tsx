'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

export type SavedPhoto = { id: string; name: string; tint: string; addedAt: string; consentConfirmed: boolean; usedIn: number }
const seeds: SavedPhoto[] = [
  { id: 'photo-portrait-one', name: 'Portrait one', tint: '#e8c1ad', addedAt: '2026-12-18T10:00:00.000Z', consentConfirmed: true, usedIn: 3 },
  { id: 'photo-portrait-two', name: 'Portrait two', tint: '#c5d1cb', addedAt: '2026-12-19T10:00:00.000Z', consentConfirmed: true, usedIn: 1 },
  { id: 'photo-portrait-three', name: 'Portrait three', tint: '#ddcadd', addedAt: '2026-12-20T10:00:00.000Z', consentConfirmed: true, usedIn: 0 },
]
type PhotoStore = { photos: SavedPhoto[]; addPhoto: (name: string, tint?: string) => SavedPhoto; removePhoto: (id: string) => void; markUsed: (id: string) => void; confirmPhoto: (id: string) => void }
const Context = createContext<PhotoStore | null>(null)
export function PhotosProvider({ children }: { children: React.ReactNode }) {
  const [photos, setPhotos] = useState(seeds)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => { try { const saved = localStorage.getItem('peach-studio-photos-v1'); if (saved) { const parsed = JSON.parse(saved); if (Array.isArray(parsed)) setPhotos(parsed) } } catch { localStorage.removeItem('peach-studio-photos-v1') } setHydrated(true) }, [])
  useEffect(() => { if (hydrated) localStorage.setItem('peach-studio-photos-v1', JSON.stringify(photos)) }, [photos, hydrated])
  const addPhoto = useCallback((name: string, tint = '#e8c1ad') => { const photo: SavedPhoto = { id: `photo-${Date.now()}`, name: name.trim() || 'My photo', tint, addedAt: new Date().toISOString(), consentConfirmed: false, usedIn: 0 }; setPhotos(current => [photo, ...current]); return photo }, [])
  const removePhoto = useCallback((id: string) => setPhotos(current => current.filter(photo => photo.id !== id)), [])
  const markUsed = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, usedIn: photo.usedIn + 1, consentConfirmed: true } : photo)), [])
  const confirmPhoto = useCallback((id: string) => setPhotos(current => current.map(photo => photo.id === id ? { ...photo, consentConfirmed: true } : photo)), [])
  const value = useMemo(() => ({ photos, addPhoto, removePhoto, markUsed, confirmPhoto }), [photos, addPhoto, removePhoto, markUsed, confirmPhoto])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function usePhotos() { const value = useContext(Context); if (!value) throw new Error('usePhotos must be used within PhotosProvider'); return value }
