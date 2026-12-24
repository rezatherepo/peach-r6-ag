'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { sanitizePhotos, seedPhotos, type SavedPhoto } from '@/lib/storage-sanitize'
import { getAuthMode } from '@/lib/supabase/mode'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'

export type { SavedPhoto }

export type ApiPhotoMeta = {
  id: string
  label: string
  status: string
  rejectReason: string | null
  faceCount: number | null
  faceScore: number | null
  qualityScore: number | null
  consentConfirmed: boolean
  usedIn: number
  createdAt: string
}

export type PhotoUploadResult =
  | { ok: true; photo: SavedPhoto; faceStatus: string; warning?: string | null }
  | { ok: false; status: number; code?: string; error: string }

const seeds = seedPhotos
const STORAGE_KEY = 'peach-studio-photos-v1'
const TINT_PALETTE = ['#e8c1ad', '#d4b8c8', '#c6d1c2', '#e4cfa8', '#c5cadb']

function tintForId(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return TINT_PALETTE[h % TINT_PALETTE.length]
}

function mapApiPhoto(row: ApiPhotoMeta): SavedPhoto {
  return {
    id: row.id,
    name: row.label || 'Uploaded photo',
    tint: tintForId(row.id),
    addedAt: row.createdAt,
    consentConfirmed: Boolean(row.consentConfirmed),
    usedIn: Number(row.usedIn ?? 0),
  }
}

type PhotoStore = {
  photos: SavedPhoto[]
  apiPhotos: ApiPhotoMeta[]
  hydrated: boolean
  loading: boolean
  addPhoto: (name: string, tint?: string) => SavedPhoto
  removePhoto: (id: string) => void
  markUsed: (id: string) => void
  confirmPhoto: (id: string, confirmed?: boolean) => void
  refreshPhotos: () => Promise<void>
  uploadPhotoFile: (file: File, label?: string) => Promise<PhotoUploadResult>
}

const Context = createContext<PhotoStore | null>(null)

export function PhotosProvider({ children }: { children: React.ReactNode }) {
  const mode = getAuthMode()
  const [photos, setPhotos] = useState<SavedPhoto[]>(() => (mode === 'demo' ? seeds : []))
  const [apiPhotos, setApiPhotos] = useState<ApiPhotoMeta[]>([])
  const [hydrated, setHydrated] = useState(() => mode !== 'demo')
  const [loading, setLoading] = useState(false)

  const refreshPhotos = useCallback(async () => {
    if (mode !== 'supabase') return
    setLoading(true)
    try {
      const res = await fetch('/api/photos', { cache: 'no-store' })
      if (!res.ok) {
        if (res.status === 401) {
          setPhotos([])
          setApiPhotos([])
        }
        return
      }
      const data = (await res.json()) as { photos?: ApiPhotoMeta[] }
      const rows = Array.isArray(data.photos) ? data.photos : []
      setApiPhotos(rows)
      setPhotos(rows.filter(r => r.status === 'ready').map(mapApiPhoto))
    } finally {
      setLoading(false)
      setHydrated(true)
    }
  }, [mode])

  // Demo mode: localStorage persistence (untouched)
  useEffect(() => {
    if (mode !== 'demo') return
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) setPhotos(sanitizePhotos(JSON.parse(saved)))
    } catch {
      localStorage.removeItem(STORAGE_KEY)
    }
    const reset = () => setPhotos(seeds)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || event.newValue === null) return
      try {
        setPhotos(sanitizePhotos(JSON.parse(event.newValue)))
      } catch {}
    }
    window.addEventListener('peach-reset-demo', reset)
    window.addEventListener('storage', onStorage)
    setHydrated(true)
    return () => {
      window.removeEventListener('peach-reset-demo', reset)
      window.removeEventListener('storage', onStorage)
    }
  }, [mode])

  useEffect(() => {
    if (mode === 'demo' && hydrated) localStorage.setItem(STORAGE_KEY, JSON.stringify(photos))
  }, [mode, photos, hydrated])

  // Supabase mode: load real photos from GET /api/photos when an active session exists (avoid 401 noise when signed out)
  useEffect(() => {
    if (mode !== 'supabase') return
    let active = true
    const supabase = createSupabaseBrowserClient()
    const run = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!active) return
      if (session) {
        await refreshPhotos()
      } else {
        setPhotos([])
        setApiPhotos([])
        setHydrated(true)
      }
    }
    void run()
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      if (session) {
        void refreshPhotos()
      } else {
        setPhotos([])
        setApiPhotos([])
        setHydrated(true)
      }
    })
    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [mode, refreshPhotos])

  const addPhoto = useCallback((name: string, tint = '#e8c1ad') => {
    const photo: SavedPhoto = {
      id: `photo-${Date.now()}`,
      name: name.trim() || 'My photo',
      tint,
      addedAt: new Date().toISOString(),
      consentConfirmed: false,
      usedIn: 0,
    }
    setPhotos(current => [photo, ...current])
    return photo
  }, [])

  const uploadPhotoFile = useCallback(
    async (file: File, label?: string): Promise<PhotoUploadResult> => {
      if (mode !== 'supabase') {
        const p = addPhoto((label ?? file.name).replace(/\.[^.]+$/, ''))
        return { ok: true, photo: p, faceStatus: 'ready' }
      }
      const cleanLabel = (label ?? file.name).replace(/\.[^.]+$/, '').trim().slice(0, 80) || 'Uploaded photo'
      const contentType = file.type === 'image/jpg' ? 'image/jpeg' : file.type || 'image/jpeg'

      // 1. Presign upload
      const presignRes = await fetch('/api/photos/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentType, bytes: file.size, label: cleanLabel }),
      })
      const presignData = (await presignRes.json().catch(() => ({}))) as {
        photoId?: string
        uploadUrl?: string
        error?: string
        code?: string
      }
      if (!presignRes.ok || !presignData.photoId || !presignData.uploadUrl) {
        return {
          ok: false,
          status: presignRes.status,
          code: presignData.code,
          error: presignData.error || 'Could not start photo upload.',
        }
      }

      // 2. Direct PUT to R2
      const putRes = await fetch(presignData.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: file,
      })
      if (!putRes.ok) {
        return {
          ok: false,
          status: putRes.status,
          error: `Upload failed (HTTP ${putRes.status}).`,
        }
      }

      // 3. Finalize + server-side sharp/YuNet face processing
      const finRes = await fetch(`/api/photos/${encodeURIComponent(presignData.photoId)}/finalize`, {
        method: 'POST',
      })
      const finData = (await finRes.json().catch(() => ({}))) as {
        photo?: ApiPhotoMeta
        faceStatus?: string
        warning?: string | null
        code?: string
        error?: string
      }
      if (!finRes.ok) {
        return {
          ok: false,
          status: finRes.status,
          code: finData.code,
          error: finData.error || 'Photo processing failed.',
        }
      }
      if (finData.faceStatus === 'rejected' && finData.photo) {
        return {
          ok: false,
          status: 422,
          code: finData.photo.rejectReason ?? 'REJECTED',
          error: finData.error || `Photo rejected (${finData.photo.rejectReason ?? 'low_quality'}).`,
        }
      }

      await refreshPhotos()
      const saved = finData.photo ? mapApiPhoto(finData.photo) : {
        id: presignData.photoId,
        name: cleanLabel,
        tint: tintForId(presignData.photoId),
        addedAt: new Date().toISOString(),
        consentConfirmed: false,
        usedIn: 0,
      }
      return {
        ok: true,
        photo: saved,
        faceStatus: finData.faceStatus ?? 'ready',
        warning: finData.warning ?? null,
      }
    },
    [mode, addPhoto, refreshPhotos],
  )

  const removePhoto = useCallback(
    (id: string) => {
      setPhotos(current => current.filter(photo => photo.id !== id))
      setApiPhotos(current => current.filter(photo => photo.id !== id))
      if (mode === 'supabase') {
        void fetch(`/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(() => refreshPhotos())
      }
    },
    [mode, refreshPhotos],
  )

  const markUsed = useCallback((id: string) => {
    setPhotos(current =>
      current.map(photo => (photo.id === id ? { ...photo, usedIn: photo.usedIn + 1, consentConfirmed: true } : photo)),
    )
  }, [])

  const confirmPhoto = useCallback(
    (id: string, confirmed = true) => {
      setPhotos(current =>
        current.map(photo => (photo.id === id ? { ...photo, consentConfirmed: confirmed } : photo)),
      )
      setApiPhotos(current =>
        current.map(photo => (photo.id === id ? { ...photo, consentConfirmed: confirmed } : photo)),
      )
      if (mode === 'supabase') {
        void fetch(`/api/photos/${encodeURIComponent(id)}/consent`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed }),
        })
      }
    },
    [mode],
  )

  const value = useMemo(
    () => ({
      photos,
      apiPhotos,
      hydrated,
      loading,
      addPhoto,
      removePhoto,
      markUsed,
      confirmPhoto,
      refreshPhotos,
      uploadPhotoFile,
    }),
    [photos, apiPhotos, hydrated, loading, addPhoto, removePhoto, markUsed, confirmPhoto, refreshPhotos, uploadPhotoFile],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function usePhotos() {
  const value = useContext(Context)
  if (!value) throw new Error('usePhotos must be used within PhotosProvider')
  return value
}
