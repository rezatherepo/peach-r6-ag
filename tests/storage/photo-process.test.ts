import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  FACE_MODEL_SPEC,
  createFileBackedFaceDetector,
  evaluateFaceDetection,
  probeReferenceVideo,
  processPhotoBuffer,
  transformPhotoBuffer,
  type FaceDetector,
} from '@/lib/server/photo-process'

async function makeFixtureJpeg(width: number, height: number, withExif = false): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 210, g: 165, b: 145 },
    },
  })
  if (withExif) {
    pipeline = pipeline.withExif({
      IFD0: {
        Make: 'PeachTestCamera',
        Model: 'SecretPhone',
        Artist: 'PrivateOwner',
      },
    })
  }
  return pipeline.jpeg({ quality: 85 }).toBuffer()
}

describe('photo transform pipeline (sharp)', () => {
  it('converts a valid JPEG with EXIF into sRGB WebP + 256px WebP thumb and strips EXIF', async () => {
    const input = await makeFixtureJpeg(640, 800, true)
    const inputMeta = await sharp(input).metadata()
    expect(inputMeta.exif).toBeDefined()

    const result = await transformPhotoBuffer(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const processedMeta = await sharp(result.processedBuffer).metadata()
    expect(processedMeta.format).toBe('webp')
    expect(processedMeta.width).toBe(640)
    expect(processedMeta.height).toBe(800)
    expect(processedMeta.exif).toBeUndefined()

    const thumbMeta = await sharp(result.thumbBuffer).metadata()
    expect(thumbMeta.format).toBe('webp')
    expect(thumbMeta.width).toBe(256)
    expect(thumbMeta.height).toBe(256)
    expect(thumbMeta.exif).toBeUndefined()
  })

  it('caps longest side at 2048px while preserving aspect ratio', async () => {
    const input = await makeFixtureJpeg(3000, 2000)
    const result = await transformPhotoBuffer(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Math.max(result.width, result.height)).toBe(2048)
    expect(result.width).toBe(2048)
    expect(result.height).toBe(1365)
  })

  it('rejects images shorter than 512px or corrupt buffers', async () => {
    const tiny = await makeFixtureJpeg(320, 480)
    const tinyRes = await transformPhotoBuffer(tiny)
    expect(tinyRes.ok).toBe(false)
    if (!tinyRes.ok) expect(tinyRes.code).toBe('too_small')

    const corruptRes = await transformPhotoBuffer(Buffer.from('not-an-image'))
    expect(corruptRes.ok).toBe(false)
    if (!corruptRes.ok) expect(corruptRes.code).toBe('invalid_image')
  })
})

describe('face detection rules and missing-model handling', () => {
  it('applies 0-face, multi-face, low-quality, and single-face ready rules', () => {
    const none = evaluateFaceDetection({ status: 'ok', faces: [] }, 640, 800, 160)
    expect(none.status).toBe('rejected')
    if (none.status === 'rejected') expect(none.rejectReason).toBe('no_face')

    const multi = evaluateFaceDetection(
      {
        status: 'ok',
        faces: [
          { box: { x: 40, y: 40, w: 220, h: 240 }, score: 0.94 },
          { box: { x: 320, y: 60, w: 210, h: 220 }, score: 0.91 },
        ],
      },
      640,
      800,
      160,
    )
    expect(multi.status).toBe('rejected')
    if (multi.status === 'rejected') {
      expect(multi.rejectReason).toBe('multiple_faces')
      expect(multi.faceCount).toBe(2)
    }

    const small = evaluateFaceDetection(
      { status: 'ok', faces: [{ box: { x: 200, y: 200, w: 90, h: 100 }, score: 0.88 }] },
      640,
      800,
      160,
    )
    expect(small.status).toBe('rejected')
    if (small.status === 'rejected') expect(small.rejectReason).toBe('low_quality')

    const ready = evaluateFaceDetection(
      { status: 'ok', faces: [{ box: { x: 180, y: 120, w: 260, h: 300 }, score: 0.95 }] },
      640,
      800,
      160,
    )
    expect(ready.status).toBe('ready')
    if (ready.status === 'ready') {
      expect(ready.faceCount).toBe(1)
      expect(ready.faceScore).toBe(0.95)
      expect(ready.qualityScore).toBeGreaterThan(0.8)
    }
  })

  it('returns typed model_unavailable without crashing when model file is missing', async () => {
    const input = await makeFixtureJpeg(640, 800)
    const missingDetector = createFileBackedFaceDetector(join(process.cwd(), '.cache', 'models', 'does-not-exist.onnx'))
    const result = await processPhotoBuffer(input, { detector: missingDetector })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.face.status).toBe('model_unavailable')
  })

  it('runs sharp + mocked detector end-to-end', async () => {
    const input = await makeFixtureJpeg(640, 800)
    const detector: FaceDetector = {
      async detect() {
        return { status: 'ok', faces: [{ box: { x: 160, y: 100, w: 280, h: 310 }, score: 0.93 }] }
      },
    }
    const result = await processPhotoBuffer(input, { detector })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.face.status).toBe('ready')
  })

  it.skipIf(!existsSync(FACE_MODEL_SPEC.defaultPath))(
    'detects exactly 1 face on sample-portrait.jpg and 0 faces on a plain gradient using live YuNet ONNX',
    async () => {
      const detector = createFileBackedFaceDetector(FACE_MODEL_SPEC.defaultPath)
      const sample = readFileSync(join(process.cwd(), 'public', 'samples', 'sample-portrait.jpg'))
      const sampleProcessed = await processPhotoBuffer(sample, { detector })
      expect(sampleProcessed.ok).toBe(true)
      if (!sampleProcessed.ok) return
      expect(sampleProcessed.face.status).toBe('ready')
      if (sampleProcessed.face.status === 'ready') {
        expect(sampleProcessed.face.faceCount).toBe(1)
        expect(sampleProcessed.face.faceScore).toBeGreaterThanOrEqual(0.6)
        expect(sampleProcessed.face.faceBox.w).toBeGreaterThan(100)
        expect(sampleProcessed.face.faceBox.h).toBeGreaterThan(100)
      }

      // Negative fixture: smooth horizontal gradient (no face)
      const width = 640
      const height = 800
      const gradRaw = Buffer.alloc(width * height * 3)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 3
          gradRaw[i] = Math.round((x / width) * 255)
          gradRaw[i + 1] = Math.round((y / height) * 255)
          gradRaw[i + 2] = 128
        }
      }
      const gradientJpeg = await sharp(gradRaw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
      const gradProcessed = await processPhotoBuffer(gradientJpeg, { detector })
      expect(gradProcessed.ok).toBe(true)
      if (!gradProcessed.ok) return
      expect(gradProcessed.face.status).toBe('rejected')
      if (gradProcessed.face.status === 'rejected') {
        expect(gradProcessed.face.rejectReason).toBe('no_face')
        expect(gradProcessed.face.faceCount).toBe(0)
      }
    },
  )
})

describe('reference video ffprobe validation', () => {
  it('accepts a valid 3.5s 720p MP4 clip', async () => {
    const res = await probeReferenceVideo('https://example.com/ref.mp4', {
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '3.5' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
        }),
        stderr: '',
      }),
    })
    expect(res).toEqual({ ok: true, durationMs: 3500, width: 720, height: 1280, codec: 'h264' })
  })

  it('rejects a 10s reference video with 422 duration_too_long', async () => {
    const res = await probeReferenceVideo('https://example.com/too-long.mp4', {
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '10.0' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
        }),
        stderr: '',
      }),
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.status).toBe(422)
      expect(res.code).toBe('duration_too_long')
    }
  })

  it('rejects clips shorter than 0.5s or above 2160px and handles missing ffprobe', async () => {
    const shortRes = await probeReferenceVideo('https://example.com/short.mp4', {
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '0.2' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
        }),
        stderr: '',
      }),
    })
    expect(shortRes.ok).toBe(false)
    if (!shortRes.ok) expect(shortRes.code).toBe('duration_too_short')

    const bigRes = await probeReferenceVideo('https://example.com/4k-plus.mp4', {
      execFileFn: async () => ({
        stdout: JSON.stringify({
          format: { duration: '2.0' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 3840, height: 2160 }],
        }),
        stderr: '',
      }),
    })
    expect(bigRes.ok).toBe(false)
    if (!bigRes.ok) expect(bigRes.code).toBe('resolution_too_high')

    const enoentRes = await probeReferenceVideo('https://example.com/ref.mp4', {
      execFileFn: async () => {
        const err = new Error('spawn ffprobe ENOENT') as Error & { code: string }
        err.code = 'ENOENT'
        throw err
      },
    })
    expect(enoentRes.ok).toBe(false)
    if (!enoentRes.ok) {
      expect(enoentRes.status).toBe(503)
      expect(enoentRes.code).toBe('ffprobe_unavailable')
    }
  })
})
