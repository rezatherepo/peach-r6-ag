import { describe, expect, it } from 'vitest'
import {
  LOW_QUALITY_MIN_FACE_PX,
  LOW_QUALITY_MIN_SCORE,
  validateSwapPhotos,
  type SwapPhotoRecord,
} from '@/lib/server/swap-photo-rules'

const good = (id: string): SwapPhotoRecord => ({
  id,
  status: 'ready',
  faceCount: 1,
  rejectReason: null,
  qualityScore: 0.9,
  faceSizePx: 256,
})

describe('validateSwapPhotos (422 rules)', () => {
  it('accepts Solo/Duo/Trio with exact slot counts and 1 face each', () => {
    expect(validateSwapPhotos('Solo', [[good('a')]])).toEqual({ ok: true, status: 200, requiredSlots: 1 })
    expect(validateSwapPhotos('Duo', [[good('a')], [good('b')]])).toEqual({ ok: true, status: 200, requiredSlots: 2 })
    expect(validateSwapPhotos('Trio', [[good('a')], [good('b')], [good('c')]])).toEqual({
      ok: true,
      status: 200,
      requiredSlots: 3,
    })
  })

  it('allows multiple averaged photos inside one valid slot', () => {
    expect(validateSwapPhotos('Solo', [[good('a1'), good('a2')]])).toEqual({
      ok: true,
      status: 200,
      requiredSlots: 1,
    })
  })

  it('returns 422 when Duo has 1 photo or Trio has 2 photos', () => {
    const duo = validateSwapPhotos('Duo', [[good('a')]])
    expect(duo.ok).toBe(false)
    if (!duo.ok) {
      expect(duo.status).toBe(422)
      expect(duo.code).toBe('SLOT_COUNT_MISMATCH')
    }
    const trio = validateSwapPhotos('Trio', [[good('a')], [good('b')]])
    expect(trio.ok).toBe(false)
    if (!trio.ok) {
      expect(trio.status).toBe(422)
      expect(trio.code).toBe('SLOT_COUNT_MISMATCH')
    }
  })

  it('returns 422 for zero faces, multiple faces, rejected, or non-ready photos', () => {
    const multi = validateSwapPhotos('Duo', [[good('a')], [{ id: 'b', status: 'ready', faceCount: 2 }]])
    expect(multi.ok).toBe(false)
    if (!multi.ok) {
      expect(multi.status).toBe(422)
      expect(multi.code).toBe('MULTIPLE_FACES')
      expect(multi.slotIndex).toBe(1)
    }

    const none = validateSwapPhotos('Solo', [[{ id: 'a', status: 'rejected', faceCount: 0, rejectReason: 'no_face' }]])
    expect(none.ok).toBe(false)
    if (!none.ok) {
      expect(none.status).toBe(422)
      expect(none.code).toBe('NO_FACE')
    }

    const uploading = validateSwapPhotos('Solo', [[{ id: 'a', status: 'uploading', faceCount: null }]])
    expect(uploading.ok).toBe(false)
    if (!uploading.ok) {
      expect(uploading.status).toBe(422)
      expect(uploading.code).toBe('PHOTO_NOT_READY')
    }
  })

  it('returns 422 LOW_QUALITY when qualityScore or faceSizePx is below named thresholds', () => {
    const lowScore = validateSwapPhotos('Solo', [
      [{ ...good('a'), qualityScore: LOW_QUALITY_MIN_SCORE - 0.01 }],
    ])
    expect(lowScore.ok).toBe(false)
    if (!lowScore.ok) {
      expect(lowScore.status).toBe(422)
      expect(lowScore.code).toBe('LOW_QUALITY')
    }

    const tinyFace = validateSwapPhotos('Solo', [
      [{ ...good('a'), faceSizePx: LOW_QUALITY_MIN_FACE_PX - 1 }],
    ])
    expect(tinyFace.ok).toBe(false)
    if (!tinyFace.ok) {
      expect(tinyFace.status).toBe(422)
      expect(tinyFace.code).toBe('LOW_QUALITY')
    }
  })
})
