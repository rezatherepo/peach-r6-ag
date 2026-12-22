'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, CloudUpload, ImagePlus } from 'lucide-react'
import { usePhotos } from '@/lib/photos-context'
import { PeachCheckbox } from '@/components/peach-ui'
import { getAuthMode } from '@/lib/supabase/mode'

type PhotoPickerProps = {
  label?: string
  selectedId: string | null
  onSelect: (photo: { id: string; name: string; tint: string; saved: boolean } | null) => void
  onConsentChange?: (confirmed: boolean) => void
}

export function PhotoPicker({
  label = 'Photo (optional, recommended)',
  selectedId,
  onSelect,
  onConsentChange,
}: PhotoPickerProps) {
  const mode = getAuthMode()
  const isLive = mode === 'supabase'
  const { photos, apiPhotos, hydrated, addPhoto, confirmPhoto, uploadPhotoFile } = usePhotos()
  const inputRef = useRef<HTMLInputElement>(null)
  const userToggledTab = useRef(false)
  const appliedDefault = useRef(false)
  const [tab, setTab] = useState<'upload' | 'saved'>(() =>
    photos.some(photo => photo.consentConfirmed) ? 'saved' : 'upload',
  )
  const [quality, setQuality] = useState<'idle' | 'uploading' | 'low' | 'ready' | 'error'>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [consent, setConsent] = useState(false)
  const [saveLater, setSaveLater] = useState(true)
  const [uploadName, setUploadName] = useState('')
  const [uploaded, setUploaded] = useState<{ id: string; name: string; tint: string; saved: boolean } | null>(null)

  useEffect(() => {
    if (!hydrated || appliedDefault.current || userToggledTab.current) return
    appliedDefault.current = true
    setTab(photos.some(photo => photo.consentConfirmed) ? 'saved' : 'upload')
  }, [hydrated, photos])

  const selectedPhoto = uploaded?.id === selectedId ? uploaded : photos.find(photo => photo.id === selectedId)
  const selected = selectedPhoto
    ? { id: selectedPhoto.id, name: selectedPhoto.name, tint: selectedPhoto.tint, saved: 'saved' in selectedPhoto ? selectedPhoto.saved : true }
    : null
  const selectedMeta = isLive && selected ? apiPhotos.find(p => p.id === selected.id) : null

  const chooseSaved = (photo: (typeof photos)[number]) => {
    setUploaded(null)
    setErrorMsg(null)
    onSelect({ id: photo.id, name: photo.name, tint: photo.tint, saved: true })
    setQuality('ready')
    const initialConsent = isLive ? Boolean(photo.consentConfirmed) : false
    setConsent(initialConsent)
    onConsentChange?.(initialConsent)
  }

  const upload = async (file?: File, options?: { sample?: boolean }) => {
    if (!file || !file.type.startsWith('image/')) return
    setUploadName(file.name)
    setErrorMsg(null)

    if (isLive) {
      setQuality('uploading')
      onSelect(null)
      setConsent(false)
      onConsentChange?.(false)
      const res = await uploadPhotoFile(file)
      if (!res.ok) {
        setQuality('error')
        setErrorMsg(res.error)
        return
      }
      setQuality('ready')
      setUploaded(null)
      onSelect({ id: res.photo.id, name: res.photo.name, tint: res.photo.tint, saved: true })
      setConsent(false)
      onConsentChange?.(false)
      return
    }

    // Demo mode (unchanged)
    setQuality(options?.sample ? 'ready' : file.size < 12000 ? 'low' : 'ready')
    const photo = saveLater
      ? addPhoto(file.name.replace(/\.[^.]+$/, ''))
      : { id: `upload-${Date.now()}`, name: file.name, tint: 'var(--accent)', saved: false }
    setUploaded(saveLater ? null : { id: photo.id, name: photo.name, tint: photo.tint, saved: false })
    onSelect({ id: photo.id, name: photo.name, tint: photo.tint, saved: saveLater })
    setConsent(false)
    onConsentChange?.(false)
  }

  const loadSamplePhoto = async () => {
    try {
      const response = await fetch('/samples/sample-portrait.jpg')
      if (response.ok) {
        const blob = await response.blob()
        await upload(new File([blob], 'Sample portrait.jpg', { type: 'image/jpeg' }), { sample: true })
        return
      }
    } catch {
      // Fallback below if running in an offline test harness without static asset server
    }
    await upload(new File([new Uint8Array(16384)], 'Sample portrait.jpg', { type: 'image/jpeg' }), { sample: true })
  }

  const savedCandidates = isLive ? photos : photos.filter(photo => photo.consentConfirmed)

  return (
    <section className="rounded-[20px] border border-border bg-background p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{label}</h3>
          <p className="mt-1 text-xs text-muted-foreground">Use a clear photo of an adult who has given permission.</p>
        </div>
        {selected && (
          <button
            type="button"
            onClick={() => {
              onSelect(null)
              setConsent(false)
              setQuality('idle')
              setErrorMsg(null)
              onConsentChange?.(false)
            }}
            className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-xs text-muted-foreground underline"
          >
            Remove
          </button>
        )}
      </div>

      <div role="tablist" aria-label="Photo source" className="mt-4 flex rounded-full bg-muted p-1">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'upload'}
          onClick={() => {
            userToggledTab.current = true
            setTab('upload')
          }}
          className={`min-h-11 flex-1 rounded-full px-3 py-2 text-sm ${tab === 'upload' ? 'bg-background shadow-sm' : ''}`}
        >
          Upload
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'saved'}
          onClick={() => {
            userToggledTab.current = true
            setTab('saved')
          }}
          className={`min-h-11 flex-1 rounded-full px-3 py-2 text-sm ${tab === 'saved' ? 'bg-background shadow-sm' : ''}`}
        >
          Saved photos
        </button>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={event => {
          void upload(event.target.files?.[0])
          event.target.value = ''
        }}
      />

      {tab === 'upload' ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
              event.preventDefault()
              void upload(event.dataTransfer.files[0])
            }}
            disabled={quality === 'uploading'}
            className="flex min-h-11 w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-muted/20 px-4 py-6 text-center hover:bg-muted/40 disabled:opacity-60"
          >
            <CloudUpload className="size-5 text-muted-foreground" />
            <span className="text-sm font-medium">
              {quality === 'uploading' ? 'Uploading & checking face…' : 'Drop a photo here or browse'}
            </span>
            <span className="text-xs text-muted-foreground">JPG or PNG · sample photo available</span>
          </button>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={quality === 'uploading'}
              onClick={() => {
                void loadSamplePhoto()
              }}
              className="inline-flex min-h-11 items-center px-2 text-xs underline disabled:opacity-60"
            >
              Use sample photo
            </button>
            {!isLive && (
              <label className="flex min-h-11 cursor-pointer items-center gap-1 text-xs text-muted-foreground">
                <PeachCheckbox checked={saveLater} onChange={e => setSaveLater(e.target.checked)} ariaLabel="Save this photo for later" />
                <span>Save this photo for later</span>
              </label>
            )}
          </div>

          {uploadName && quality === 'uploading' && (
            <p className="mt-3 text-xs text-muted-foreground">{uploadName} · Checking photo…</p>
          )}
          {uploadName && quality === 'low' && (
            <p className="mt-3 text-xs text-muted-foreground">{uploadName} · Low quality — try a larger photo</p>
          )}
          {errorMsg && (
            <p role="alert" className="mt-3 text-xs text-destructive">
              {errorMsg}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {savedCandidates.map(photo => (
            <button
              key={photo.id}
              type="button"
              onClick={() => chooseSaved(photo)}
              aria-pressed={selectedId === photo.id}
              className={`relative flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border p-2 text-center ${
                selectedId === photo.id ? 'border-primary bg-accent' : 'border-border hover:bg-muted/40'
              }`}
            >
              <span className="grid size-14 place-items-center rounded-full text-xs font-medium" style={{ backgroundColor: photo.tint }}>
                {photo.name.slice(0, 1)}
              </span>
              <span className="w-full truncate text-xs">{photo.name}</span>
              {selectedId === photo.id && <Check className="absolute right-2 top-2 size-4" />}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              userToggledTab.current = true
              setTab('upload')
              inputRef.current?.click()
            }}
            className="flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border text-xs text-muted-foreground"
          >
            <ImagePlus className="size-4" />Upload new
          </button>
        </div>
      )}

      {selected && (
        <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Check className="size-3.5 text-success" />
          Face detected · {selected.name}
          {selectedMeta?.faceScore !== null && selectedMeta?.faceScore !== undefined
            ? ` (${Math.round(Number(selectedMeta.faceScore) * 100)}%)`
            : ''}
        </p>
      )}
      {selected && (
        <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-1 text-xs leading-5 text-muted-foreground">
          <PeachCheckbox
            checked={consent}
            onChange={event => {
              const ok = event.target.checked
              setConsent(ok)
              if (selected?.saved) confirmPhoto(selected.id, ok)
              onConsentChange?.(ok)
            }}
          />
          <span>I confirm this is an adult and I have permission to use this photo.</span>
        </label>
      )}
    </section>
  )
}
