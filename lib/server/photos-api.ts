import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { getServerEnv } from '@/lib/env'
import type { SqlExecutor } from '@/lib/server/ledger'
import {
  extensionForMime,
  getR2Storage,
  photoOriginalKey,
  photoPrefix,
  photoProcessedKey,
  photoThumbKey,
  refVideoKey,
  type R2Storage,
} from '@/lib/storage/r2'
import {
  probeReferenceVideo,
  processPhotoBuffer,
  type ExecFileLike,
  type FaceDetector,
} from '@/lib/server/photo-process'

export const ALLOWED_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const
export const ALLOWED_REF_VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm'] as const

const ACTIVE_RENDER_STATUSES = ['queued', 'preprocessing', 'rendering', 'postprocessing', 'moderating'] as const

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const photoPresignSchema = z.object({
  contentType: z.enum(ALLOWED_PHOTO_MIMES),
  bytes: z.number().int().positive(),
  label: z.string().trim().max(80).optional(),
})

export const photoCreateSchema = z.object({
  label: z.string().trim().min(1).max(80),
  mime: z.enum(ALLOWED_PHOTO_MIMES).optional(),
  consentConfirmed: z.boolean().optional(),
})

export const photoConsentSchema = z.object({
  confirmed: z.boolean(),
})

export const refVideoPresignSchema = z.object({
  contentType: z.enum(ALLOWED_REF_VIDEO_MIMES),
  bytes: z.number().int().positive(),
})

export const refVideoFinalizeSchema = z.object({
  uploadSessionId: z.string().uuid(),
})

export type PhotoDto = {
  id: string
  label: string
  mime: string | null
  width: number | null
  height: number | null
  bytes: number | null
  status: string
  rejectReason: string | null
  faceCount: number | null
  faceBox: { x: number; y: number; w: number; h: number } | null
  faceScore: number | null
  qualityScore: number | null
  consentConfirmed: boolean
  consentConfirmedAt: string | null
  usedIn: number
  createdAt: string
}

type PhotoRow = {
  id: string
  user_id: string
  label: string
  original_key: string | null
  processed_key: string | null
  thumb_key: string | null
  mime: string | null
  width: number | null
  height: number | null
  bytes: string | number | null
  face_count: number | null
  face_box: { x: number; y: number; w: number; h: number } | null
  face_score: string | number | null
  quality_score: string | number | null
  status: string
  reject_reason: string | null
  consent_confirmed_at: string | Date | null
  used_in: number
  created_at: string | Date
  deleted_at: string | Date | null
}

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function mapPhotoRow(row: PhotoRow): PhotoDto {
  return {
    id: row.id,
    label: row.label,
    mime: row.mime,
    width: row.width,
    height: row.height,
    bytes: row.bytes === null ? null : Number(row.bytes),
    status: row.status,
    rejectReason: row.reject_reason,
    faceCount: row.face_count,
    faceBox: row.face_box,
    faceScore: row.face_score === null ? null : Number(row.face_score),
    qualityScore: row.quality_score === null ? null : Number(row.quality_score),
    consentConfirmed: Boolean(row.consent_confirmed_at),
    consentConfirmedAt: toIso(row.consent_confirmed_at),
    usedIn: Number(row.used_in ?? 0),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  }
}

export async function listUserPhotos(ex: SqlExecutor, userId: string): Promise<PhotoDto[]> {
  const res = await ex.query<PhotoRow>(
    `select id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
            face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
            used_in, created_at, deleted_at
       from public.photos
      where user_id = $1 and deleted_at is null and status <> 'deleted'
      order by created_at desc
      limit 100`,
    [userId],
  )
  return res.rows.map(mapPhotoRow)
}

export async function createPhotoRecord(
  ex: SqlExecutor,
  params: { userId: string; body: unknown },
): Promise<{ status: 201; photo: PhotoDto } | { status: 400; error: string }> {
  const parsed = photoCreateSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message ?? 'Invalid photo payload' }
  }
  const { label, mime, consentConfirmed } = parsed.data
  const res = await ex.query<PhotoRow>(
    `insert into public.photos (user_id, label, mime, status, consent_confirmed_at)
     values ($1, $2, $3, 'uploading', $4)
     returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
               face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
               used_in, created_at, deleted_at`,
    [params.userId, label, mime ?? null, consentConfirmed ? new Date().toISOString() : null],
  )
  return { status: 201, photo: mapPhotoRow(res.rows[0]) }
}

export async function presignPhotoUpload(
  ex: SqlExecutor,
  params: { userId: string; body: unknown; r2?: R2Storage },
): Promise<
  | { status: 200; photoId: string; uploadUrl: string; key: string; expiresIn: number; maxBytes: number }
  | { status: 400; error: string }
> {
  const parsed = photoPresignSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: 'Unsupported photo type or size. Allowed: JPEG, PNG, WebP, HEIC.' }
  }

  const maxBytes = getServerEnv().PHOTO_MAX_BYTES
  if (parsed.data.bytes > maxBytes) {
    return {
      status: 400,
      error: `Photo exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    }
  }

  const r2 = params.r2 ?? getR2Storage()
  const photoId = randomUUID()
  const ext = extensionForMime(parsed.data.contentType)
  const key = photoOriginalKey(params.userId, photoId, ext)
  const label = parsed.data.label || 'Uploaded photo'

  await ex.query(
    `insert into public.photos (id, user_id, label, original_key, mime, bytes, status)
     values ($1, $2, $3, $4, $5, $6, 'uploading')`,
    [photoId, params.userId, label, key, parsed.data.contentType, parsed.data.bytes],
  )

  await ex.query(
    `insert into public.upload_sessions (user_id, purpose, r2_key, content_type, max_bytes)
     values ($1, 'photo', $2, $3, $4)`,
    [params.userId, key, parsed.data.contentType, maxBytes],
  )

  const signed = await r2.createPresignedPutUrl({
    bucket: 'uploads',
    key,
    contentType: parsed.data.contentType,
    contentLength: parsed.data.bytes,
  })

  return {
    status: 200,
    photoId,
    uploadUrl: signed.url,
    key,
    expiresIn: signed.expiresIn,
    maxBytes,
  }
}

export async function finalizePhotoUpload(
  ex: SqlExecutor,
  params: {
    userId: string
    photoId: string
    r2?: R2Storage
    detector?: FaceDetector
    minFacePixels?: number
  },
): Promise<
  | {
      status: 200
      photo: PhotoDto
      faceStatus: 'ready' | 'rejected' | 'model_unavailable'
      warning?: string | null
      modelUnavailableReason?: string
    }
  | { status: 400 | 403 | 404 | 422; error: string; code?: string; photo?: PhotoDto }
> {
  if (!UUID_RE.test(params.photoId)) {
    return { status: 404, error: 'Photo not found' }
  }

  const found = await ex.query<PhotoRow>(
    `select id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
            face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
            used_in, created_at, deleted_at
       from public.photos
      where id = $1 and deleted_at is null`,
    [params.photoId],
  )

  const row = found.rows[0]
  if (!row || row.status === 'deleted') {
    return { status: 404, error: 'Photo not found' }
  }
  if (row.user_id !== params.userId) {
    return { status: 403, error: 'Forbidden' }
  }
  if (!row.original_key) {
    return { status: 400, error: 'Photo has no uploaded object key' }
  }

  const r2 = params.r2 ?? getR2Storage()
  const headInfo = await r2.head({ bucket: 'uploads', key: row.original_key })
  if (!headInfo.exists) {
    return { status: 400, error: 'Uploaded file not found in storage yet' }
  }

  const maxBytes = getServerEnv().PHOTO_MAX_BYTES
  if (typeof headInfo.contentLength === 'number' && headInfo.contentLength > maxBytes) {
    await r2.delete({ bucket: 'uploads', key: row.original_key }).catch(() => undefined)
    await ex.query(`update public.photos set status = 'rejected', reject_reason = 'file_too_large' where id = $1`, [row.id])
    return { status: 422, code: 'file_too_large', error: 'Uploaded file exceeds the 15 MB limit.' }
  }

  await ex.query(`update public.photos set status = 'processing' where id = $1`, [row.id])

  const originalBuffer = await r2.getBuffer({ bucket: 'uploads', key: row.original_key })
  const processed = await processPhotoBuffer(originalBuffer, {
    detector: params.detector,
    minFacePixels: params.minFacePixels,
  })

  if (!processed.ok) {
    const rejected = await ex.query<PhotoRow>(
      `update public.photos
          set status = 'rejected', reject_reason = $2
        where id = $1
      returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
                face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
                used_in, created_at, deleted_at`,
      [row.id, processed.code],
    )
    return {
      status: 422,
      code: processed.code,
      error: processed.message,
      photo: mapPhotoRow(rejected.rows[0]),
    }
  }

  const processedKey = photoProcessedKey(params.userId, row.id)
  const thumbKey = photoThumbKey(params.userId, row.id)

  await Promise.all([
    r2.putBuffer({
      bucket: 'uploads',
      key: processedKey,
      body: processed.processedBuffer,
      contentType: 'image/webp',
      cacheControl: 'private, max-age=31536000, immutable',
    }),
    r2.putBuffer({
      bucket: 'uploads',
      key: thumbKey,
      body: processed.thumbBuffer,
      contentType: 'image/webp',
      cacheControl: 'private, max-age=31536000, immutable',
    }),
  ])

  await ex.query(
    `update public.upload_sessions set completed_at = now() where user_id = $1 and r2_key = $2 and completed_at is null`,
    [params.userId, row.original_key],
  )

  if (processed.face.status === 'rejected') {
    const updated = await ex.query<PhotoRow>(
      `update public.photos
          set processed_key = $2,
              thumb_key = $3,
              width = $4,
              height = $5,
              bytes = $6,
              face_count = $7,
              face_box = ($8::text)::jsonb,
              face_score = $9,
              quality_score = $10,
              status = 'rejected',
              reject_reason = $11
        where id = $1
      returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
                face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
                used_in, created_at, deleted_at`,
      [
        row.id,
        processedKey,
        thumbKey,
        processed.width,
        processed.height,
        processed.bytes,
        processed.face.faceCount,
        processed.face.faceBox ? JSON.stringify(processed.face.faceBox) : null,
        processed.face.faceScore,
        processed.face.qualityScore,
        processed.face.rejectReason,
      ],
    )

    return {
      status: 200,
      photo: mapPhotoRow(updated.rows[0]),
      faceStatus: 'rejected',
    }
  }

  if (processed.face.status === 'model_unavailable') {
    const updated = await ex.query<PhotoRow>(
      `update public.photos
          set processed_key = $2,
              thumb_key = $3,
              width = $4,
              height = $5,
              bytes = $6,
              face_count = null,
              face_box = null,
              face_score = null,
              quality_score = null,
              status = 'ready',
              reject_reason = null
        where id = $1
      returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
                face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
                used_in, created_at, deleted_at`,
      [row.id, processedKey, thumbKey, processed.width, processed.height, processed.bytes],
    )

    return {
      status: 200,
      photo: mapPhotoRow(updated.rows[0]),
      faceStatus: 'model_unavailable',
      modelUnavailableReason: processed.face.reason,
    }
  }

  const updated = await ex.query<PhotoRow>(
    `update public.photos
        set processed_key = $2,
            thumb_key = $3,
            width = $4,
            height = $5,
            bytes = $6,
            face_count = $7,
            face_box = ($8::text)::jsonb,
            face_score = $9,
            quality_score = $10,
            status = 'ready',
            reject_reason = null
      where id = $1
    returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
              face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
              used_in, created_at, deleted_at`,
    [
      row.id,
      processedKey,
      thumbKey,
      processed.width,
      processed.height,
      processed.bytes,
      processed.face.faceCount,
      JSON.stringify(processed.face.faceBox),
      processed.face.faceScore,
      processed.face.qualityScore,
    ],
  )

  return {
    status: 200,
    photo: mapPhotoRow(updated.rows[0]),
    faceStatus: 'ready',
    warning: processed.face.warning,
  }
}

export async function getPhotoSignedUrl(
  ex: SqlExecutor,
  params: { userId: string; photoId: string; kind?: 'processed' | 'thumb' | 'original'; r2?: R2Storage },
): Promise<{ status: 200; url: string; key: string; expiresIn: number } | { status: 403 | 404; error: string }> {
  if (!UUID_RE.test(params.photoId)) {
    return { status: 404, error: 'Photo not found' }
  }

  const found = await ex.query<Pick<PhotoRow, 'id' | 'user_id' | 'original_key' | 'processed_key' | 'thumb_key' | 'status' | 'deleted_at'>>(
    `select id, user_id, original_key, processed_key, thumb_key, status, deleted_at
       from public.photos
      where id = $1 and deleted_at is null`,
    [params.photoId],
  )
  const row = found.rows[0]
  if (!row || row.status === 'deleted') {
    return { status: 404, error: 'Photo not found' }
  }
  if (row.user_id !== params.userId) {
    return { status: 403, error: 'Forbidden' }
  }

  const kind = params.kind ?? 'processed'
  const key =
    kind === 'thumb'
      ? row.thumb_key ?? row.processed_key ?? row.original_key
      : kind === 'original'
        ? row.original_key
        : row.processed_key ?? row.original_key

  if (!key) {
    return { status: 404, error: 'Photo asset not available' }
  }

  const r2 = params.r2 ?? getR2Storage()
  const signed = await r2.createPresignedGetUrl({ bucket: 'uploads', key })
  return { status: 200, url: signed.url, key: signed.key, expiresIn: signed.expiresIn }
}

export async function updatePhotoConsent(
  ex: SqlExecutor,
  params: { userId: string; photoId: string; body: unknown },
): Promise<{ status: 200; photo: PhotoDto } | { status: 400 | 403 | 404; error: string }> {
  if (!UUID_RE.test(params.photoId)) {
    return { status: 404, error: 'Photo not found' }
  }

  const parsed = photoConsentSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: 'Expected { confirmed: boolean }' }
  }

  const found = await ex.query<Pick<PhotoRow, 'id' | 'user_id' | 'status' | 'deleted_at'>>(
    `select id, user_id, status, deleted_at from public.photos where id = $1 and deleted_at is null`,
    [params.photoId],
  )
  const row = found.rows[0]
  if (!row || row.status === 'deleted') {
    return { status: 404, error: 'Photo not found' }
  }
  if (row.user_id !== params.userId) {
    return { status: 403, error: 'Forbidden' }
  }

  const updated = await ex.query<PhotoRow>(
    `update public.photos
        set consent_confirmed_at = $2
      where id = $1
    returning id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes,
              face_count, face_box, face_score, quality_score, status, reject_reason, consent_confirmed_at,
              used_in, created_at, deleted_at`,
    [row.id, parsed.data.confirmed ? new Date().toISOString() : null],
  )
  return { status: 200, photo: mapPhotoRow(updated.rows[0]) }
}

export async function deleteUserPhoto(
  ex: SqlExecutor,
  params: { userId: string; photoId: string; r2?: R2Storage },
): Promise<{ status: 200; deleted: true; objectsRemoved: number } | { status: 403 | 404 | 409; error: string }> {
  if (!UUID_RE.test(params.photoId)) {
    return { status: 404, error: 'Photo not found' }
  }

  const found = await ex.query<Pick<PhotoRow, 'id' | 'user_id' | 'status' | 'deleted_at'>>(
    `select id, user_id, status, deleted_at from public.photos where id = $1 and deleted_at is null`,
    [params.photoId],
  )
  const row = found.rows[0]
  if (!row || row.status === 'deleted') {
    return { status: 404, error: 'Photo not found' }
  }
  if (row.user_id !== params.userId) {
    return { status: 403, error: 'Forbidden' }
  }

  // Block deletion if an active render currently references this photo
  const active = await ex.query<{ count: string | number }>(
    `select count(*) as count
       from public.render_inputs ri
       join public.renders r on r.id = ri.render_id
      where ri.photo_id = $1
        and r.status = any($2::text[])`,
    [row.id, [...ACTIVE_RENDER_STATUSES]],
  )
  if (Number(active.rows[0]?.count ?? 0) > 0) {
    return {
      status: 409,
      error: 'This photo is being used by an active render. Wait for the render to finish before deleting.',
    }
  }

  await ex.query(
    `update public.photos
        set status = 'deleted', deleted_at = now()
      where id = $1`,
    [row.id],
  )

  const r2 = params.r2 ?? getR2Storage()
  const removed = await r2.deletePrefix({ bucket: 'uploads', prefix: photoPrefix(params.userId, row.id) })
  return { status: 200, deleted: true, objectsRemoved: removed.deleted }
}

/* -------------------------------------------------------------------------- */
/* Reference video presign & ffprobe finalize (Phase 3.3)                      */
/* -------------------------------------------------------------------------- */

export async function presignRefVideoUpload(
  ex: SqlExecutor,
  params: { userId: string; body: unknown; r2?: R2Storage },
): Promise<
  | { status: 200; uploadSessionId: string; refVideoId: string; uploadUrl: string; key: string; expiresIn: number; maxBytes: number }
  | { status: 400; error: string }
> {
  const parsed = refVideoPresignSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: 'Unsupported video type or size. Allowed: MP4, MOV (QuickTime), WebM.' }
  }

  const maxBytes = getServerEnv().REFVIDEO_MAX_BYTES
  if (parsed.data.bytes > maxBytes) {
    return {
      status: 400,
      error: `Reference clip exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    }
  }

  const r2 = params.r2 ?? getR2Storage()
  const refVideoId = randomUUID()
  const ext = extensionForMime(parsed.data.contentType)
  const key = refVideoKey(params.userId, refVideoId, ext)

  const inserted = await ex.query<{ id: string }>(
    `insert into public.upload_sessions (user_id, purpose, r2_key, content_type, max_bytes)
     values ($1, 'ref_video', $2, $3, $4)
     returning id`,
    [params.userId, key, parsed.data.contentType, maxBytes],
  )

  const signed = await r2.createPresignedPutUrl({
    bucket: 'uploads',
    key,
    contentType: parsed.data.contentType,
    contentLength: parsed.data.bytes,
  })

  return {
    status: 200,
    uploadSessionId: inserted.rows[0].id,
    refVideoId,
    uploadUrl: signed.url,
    key,
    expiresIn: signed.expiresIn,
    maxBytes,
  }
}

export async function finalizeRefVideoUpload(
  ex: SqlExecutor,
  params: {
    userId: string
    body: unknown
    r2?: R2Storage
    execFileFn?: ExecFileLike
    ffprobePath?: string
  },
): Promise<
  | { status: 200; uploadSessionId: string; key: string; durationMs: number; width: number; height: number; codec: string }
  | { status: 400 | 403 | 404 | 422 | 503; error: string; code?: string }
> {
  const parsed = refVideoFinalizeSchema.safeParse(params.body)
  if (!parsed.success) {
    return { status: 400, error: 'Expected a valid uploadSessionId' }
  }

  const found = await ex.query<{
    id: string
    user_id: string
    purpose: string
    r2_key: string
    max_bytes: number | null
    completed_at: string | Date | null
  }>(
    `select id, user_id, purpose, r2_key, max_bytes, completed_at
       from public.upload_sessions
      where id = $1 and purpose = 'ref_video'`,
    [parsed.data.uploadSessionId],
  )

  const session = found.rows[0]
  if (!session) {
    return { status: 404, error: 'Upload session not found' }
  }
  if (session.user_id !== params.userId) {
    return { status: 403, error: 'Forbidden' }
  }

  const r2 = params.r2 ?? getR2Storage()
  const headInfo = await r2.head({ bucket: 'uploads', key: session.r2_key })
  if (!headInfo.exists) {
    return { status: 400, error: 'Uploaded video not found in storage yet' }
  }

  const maxBytes = session.max_bytes ?? getServerEnv().REFVIDEO_MAX_BYTES
  if (typeof headInfo.contentLength === 'number' && headInfo.contentLength > maxBytes) {
    await r2.delete({ bucket: 'uploads', key: session.r2_key }).catch(() => undefined)
    return { status: 422, code: 'file_too_large', error: 'Reference clip exceeds maximum allowed size.' }
  }

  const signedGet = await r2.createPresignedGetUrl({ bucket: 'uploads', key: session.r2_key, expiresIn: 120 })
  const probe = await probeReferenceVideo(signedGet.url, {
    execFileFn: params.execFileFn,
    ffprobePath: params.ffprobePath,
  })

  if (!probe.ok) {
    if (probe.status === 422) {
      await r2.delete({ bucket: 'uploads', key: session.r2_key }).catch(() => undefined)
    }
    return { status: probe.status, code: probe.code, error: probe.message }
  }

  await ex.query(
    `update public.upload_sessions
        set duration_ms = $2, completed_at = now()
      where id = $1`,
    [session.id, probe.durationMs],
  )

  return {
    status: 200,
    uploadSessionId: session.id,
    key: session.r2_key,
    durationMs: probe.durationMs,
    width: probe.width,
    height: probe.height,
    codec: probe.codec,
  }
}
