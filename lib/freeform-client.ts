import type { FreeformQuality } from '@/lib/pricing'

export type FreeformMood = 'intimate' | 'editorial' | 'cinematic'

export type FreeformRuntimeConfig = {
  mode: 'demo' | 'supabase'
  freeformLive: boolean
}

export async function fetchFreeformRuntimeConfig(): Promise<FreeformRuntimeConfig> {
  const res = await fetch('/api/flags', { cache: 'no-store' })
  if (!res.ok) return { mode: 'supabase', freeformLive: false }
  const data = (await res.json()) as { flags?: { freeformLive?: boolean } }
  return {
    mode: 'supabase',
    freeformLive: Boolean(data.flags?.freeformLive),
  }
}

export async function requestPromptEnhance(params: {
  prompt: string
  kind: 'video' | 'photo'
  hasRefVideo: boolean
  hasPhoto: boolean
  mood: FreeformMood
}): Promise<{ ok: true; enhanced: string; tips: string[] } | { ok: false; error: string }> {
  const res = await fetch('/api/prompts/enhance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  const data = (await res.json().catch(() => ({}))) as {
    enhanced?: string
    tips?: string[]
    error?: string
  }
  if (!res.ok || !data.enhanced) {
    return { ok: false, error: data.error || 'Could not enhance prompt right now.' }
  }
  return { ok: true, enhanced: data.enhanced, tips: data.tips ?? [] }
}

export async function uploadReferenceVideoFile(file: File): Promise<
  | { ok: true; key: string; seconds: number }
  | { ok: false; error: string }
> {
  const presignRes = await fetch('/api/uploads/ref-video/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contentType: file.type || 'video/mp4',
      bytes: file.size,
      fileName: file.name,
    }),
  })
  const presigned = (await presignRes.json().catch(() => ({}))) as {
    uploadSessionId?: string
    uploadUrl?: string
    key?: string
    error?: string
  }
  if (!presignRes.ok || !presigned.uploadUrl || !presigned.uploadSessionId) {
    return { ok: false, error: presigned.error || 'Could not prepare reference video upload.' }
  }

  const putRes = await fetch(presigned.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'video/mp4' },
    body: file,
  })
  if (!putRes.ok) {
    return { ok: false, error: `Reference video upload failed (HTTP ${putRes.status}).` }
  }

  const finalRes = await fetch('/api/uploads/ref-video/finalize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadSessionId: presigned.uploadSessionId }),
  })
  const finalized = (await finalRes.json().catch(() => ({}))) as {
    key?: string
    durationMs?: number
    error?: string
  }
  if (!finalRes.ok || !finalized.key) {
    return { ok: false, error: finalized.error || 'Reference video failed validation (max 5s MP4/WebM/MOV).' }
  }
  const seconds = Math.max(1, Math.min(5, Math.round((finalized.durationMs ?? 3000) / 1000)))
  return { ok: true, key: finalized.key, seconds }
}

export async function fetchFreeformQuote(params: {
  source: 'freeform' | 'photo'
  kind: 'video' | 'photo'
  durationSeconds: number
  quality: FreeformQuality
  refVideoSeconds: number
  hasPhoto: boolean
}): Promise<{ peachesCost: number; locked: boolean; lockReason: string | null; canAfford: boolean } | null> {
  const res = await fetch('/api/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  if (!res.ok) return null
  return (await res.json()) as { peachesCost: number; locked: boolean; lockReason: string | null; canAfford: boolean }
}

export async function submitFreeformRender(params: {
  mode: 'video' | 'photo'
  prompt: string
  quality: FreeformQuality
  durationSeconds: number
  photoId?: string
  referenceVideoKey?: string
  referenceVideoDurationSeconds?: number
  idempotencyKey: string
}): Promise<{ ok: true; renderId: string } | { ok: false; code?: string; error: string }> {
  const res = await fetch('/api/renders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: params.mode === 'photo' ? 'photo' : 'freeform',
      kind: params.mode,
      prompt: params.prompt,
      quality: params.quality,
      ...(params.mode === 'video' ? { durationSeconds: params.durationSeconds } : {}),
      photoIds: params.photoId ? [params.photoId] : [],
      ...(params.mode === 'video' && params.referenceVideoKey
        ? {
            referenceVideoKey: params.referenceVideoKey,
            referenceVideoDurationSeconds: params.referenceVideoDurationSeconds,
          }
        : {}),
      emailMeWhenReady: true,
      idempotencyKey: params.idempotencyKey,
    }),
  })
  const data = (await res.json().catch(() => ({}))) as {
    renderId?: string
    code?: string
    error?: string
  }
  if (!res.ok || !data.renderId) {
    return { ok: false, code: data.code, error: data.error || `Could not start render (HTTP ${res.status}).` }
  }
  return { ok: true, renderId: data.renderId }
}
