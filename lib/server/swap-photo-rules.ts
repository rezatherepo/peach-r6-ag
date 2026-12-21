import { z } from 'zod'

/**
 * Strict photo validation for FaceFusion 3.7.1 swap jobs.
 *
 * FaceFusion's `extract_source_face()` silently takes the largest face when
 * multiple faces appear in a source image, and skips photos with zero faces.
 * Enforce exact slot counts (Solo=1, Duo=2, Trio=3), face_count===1, and
 * minimum quality/size before submitting a render job.
 *
 * TODO(Phase 8): wire validateSwapPhotos() into the render-submit route
 * (app/api/renders/route.ts) once created; currently unit-tested standalone.
 */

export type SwapCast = 'Solo' | 'Duo' | 'Trio'

/** Minimum accepted face quality score (0..1 detector/quality metric). */
export const LOW_QUALITY_MIN_SCORE = 0.5
/** Minimum accepted face shortest side in pixels for crisp HyperSwap results. */
export const LOW_QUALITY_MIN_FACE_PX = 128

export const REQUIRED_SLOTS_BY_CAST: Record<SwapCast, number> = {
  Solo: 1,
  Duo: 2,
  Trio: 3,
}

export const swapPhotoRecordSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['uploading', 'processing', 'ready', 'rejected', 'deleted']),
  faceCount: z.number().int().nullable(),
  rejectReason: z.string().nullable().optional(),
  qualityScore: z.number().min(0).max(1).nullable().optional(),
  faceSizePx: z.number().min(0).nullable().optional(),
})

export type SwapPhotoRecord = z.infer<typeof swapPhotoRecordSchema>

export type SwapPhotoValidationErrorCode =
  | 'SLOT_COUNT_MISMATCH'
  | 'PHOTO_NOT_READY'
  | 'NO_FACE'
  | 'MULTIPLE_FACES'
  | 'LOW_QUALITY'

export interface SwapPhotoValidationFailure {
  ok: false
  status: 422
  code: SwapPhotoValidationErrorCode
  error: string
  slotIndex?: number
  photoId?: string
}

export interface SwapPhotoValidationSuccess {
  ok: true
  status: 200
  requiredSlots: number
}

export type SwapPhotoValidationResult =
  | SwapPhotoValidationSuccess
  | SwapPhotoValidationFailure

/**
 * Validate `slots` (each slot = 1+ photo records for that actor, allowing
 * multi-photo embedding averaging within one slot) against the scene cast.
 */
export function validateSwapPhotos(
  cast: SwapCast,
  slots: ReadonlyArray<ReadonlyArray<SwapPhotoRecord>>,
): SwapPhotoValidationResult {
  const required = REQUIRED_SLOTS_BY_CAST[cast]
  if (slots.length !== required) {
    return {
      ok: false,
      status: 422,
      code: 'SLOT_COUNT_MISMATCH',
      error: `${cast} scenes require exactly ${required} photo slot${required === 1 ? '' : 's'} (got ${slots.length}).`,
    }
  }

  for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
    const slot = slots[slotIndex]
    if (!slot || slot.length === 0) {
      return {
        ok: false,
        status: 422,
        code: 'SLOT_COUNT_MISMATCH',
        error: `Photo slot ${slotIndex + 1} is empty. Upload one clear single-face photo.`,
        slotIndex,
      }
    }
    for (const photo of slot) {
      if (photo.status === 'rejected') {
        if (photo.rejectReason === 'no_face') {
          return {
            ok: false,
            status: 422,
            code: 'NO_FACE',
            error: `Photo in slot ${slotIndex + 1} has no detectable face.`,
            slotIndex,
            photoId: photo.id,
          }
        }
        if (photo.rejectReason === 'multiple_faces') {
          return {
            ok: false,
            status: 422,
            code: 'MULTIPLE_FACES',
            error: `Photo in slot ${slotIndex + 1} contains multiple faces. Upload a photo with exactly one clear face.`,
            slotIndex,
            photoId: photo.id,
          }
        }
        return {
          ok: false,
          status: 422,
          code: 'LOW_QUALITY',
          error: `Photo in slot ${slotIndex + 1} was rejected (${photo.rejectReason ?? 'low_quality'}).`,
          slotIndex,
          photoId: photo.id,
        }
      }
      if (photo.status !== 'ready') {
        return {
          ok: false,
          status: 422,
          code: 'PHOTO_NOT_READY',
          error: `Photo in slot ${slotIndex + 1} is not ready yet (status: ${photo.status}).`,
          slotIndex,
          photoId: photo.id,
        }
      }
      if (photo.faceCount === 0) {
        return {
          ok: false,
          status: 422,
          code: 'NO_FACE',
          error: `Photo in slot ${slotIndex + 1} has no detectable face.`,
          slotIndex,
          photoId: photo.id,
        }
      }
      if (photo.faceCount !== null && photo.faceCount > 1) {
        return {
          ok: false,
          status: 422,
          code: 'MULTIPLE_FACES',
          error: `Photo in slot ${slotIndex + 1} contains ${photo.faceCount} faces. Upload a photo with exactly one clear face.`,
          slotIndex,
          photoId: photo.id,
        }
      }
      if (
        photo.qualityScore !== undefined &&
        photo.qualityScore !== null &&
        photo.qualityScore < LOW_QUALITY_MIN_SCORE
      ) {
        return {
          ok: false,
          status: 422,
          code: 'LOW_QUALITY',
          error: `Photo in slot ${slotIndex + 1} quality score ${photo.qualityScore.toFixed(2)} is below minimum ${LOW_QUALITY_MIN_SCORE}.`,
          slotIndex,
          photoId: photo.id,
        }
      }
      if (
        photo.faceSizePx !== undefined &&
        photo.faceSizePx !== null &&
        photo.faceSizePx < LOW_QUALITY_MIN_FACE_PX
      ) {
        return {
          ok: false,
          status: 422,
          code: 'LOW_QUALITY',
          error: `Photo in slot ${slotIndex + 1} face size ${Math.round(photo.faceSizePx)}px is below minimum ${LOW_QUALITY_MIN_FACE_PX}px.`,
          slotIndex,
          photoId: photo.id,
        }
      }
    }
  }

  return { ok: true, status: 200, requiredSlots: required }
}
