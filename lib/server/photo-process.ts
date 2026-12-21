import 'server-only'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { getServerEnv } from '@/lib/env'

const execFileAsync = promisify(execFile)

/**
 * Verified clean-licensed lightweight face detection model specification.
 * Source: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet (checked 2026-12-21)
 */
export const FACE_MODEL_SPEC = {
  name: 'OpenCV Zoo YuNet (2023mar)',
  file: 'face_detection_yunet_2023mar.onnx',
  url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
  license: 'MIT',
  bytes: 232589,
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  defaultPath: join(process.cwd(), '.cache', 'models', 'face_detection_yunet_2023mar.onnx'),
} as const

export const PHOTO_MIN_SHORTEST_SIDE = 512
export const PHOTO_MAX_PIXELS = 20_000_000 // 20 MP
export const PHOTO_MAX_LONGEST_SIDE = 2048
export const PHOTO_THUMB_SIZE = 256

export const REF_VIDEO_MIN_SECONDS = 0.5
export const REF_VIDEO_DEFAULT_MAX_SECONDS = 5
export const REF_VIDEO_MAX_DIMENSION = 2160

export type FaceBox = { x: number; y: number; w: number; h: number }
export type DetectedFace = { box: FaceBox; score: number }

export type FaceDetectionResult =
  | { status: 'ok'; faces: DetectedFace[] }
  | { status: 'model_unavailable'; reason: string; modelPath: string }

export interface FaceDetector {
  detect(image: Buffer, width: number, height: number): Promise<FaceDetectionResult>
}

const YUNET_INPUT_SIZE = 640
const YUNET_STRIDES = [8, 16, 32] as const
const YUNET_SCORE_THRESHOLD = 0.6
const YUNET_NMS_THRESHOLD = 0.3

type OrtModule = typeof import('onnxruntime-node')
type OrtSession = import('onnxruntime-node').InferenceSession

const sessionCache = new Map<string, Promise<OrtSession>>()

async function loadOrtSession(modelPath: string): Promise<{ ort: OrtModule; session: OrtSession }> {
  const ort = await import('onnxruntime-node')
  let pending = sessionCache.get(modelPath)
  if (!pending) {
    pending = ort.InferenceSession.create(modelPath)
    sessionCache.set(modelPath, pending)
    pending.catch(() => sessionCache.delete(modelPath))
  }
  const session = await pending
  return { ort, session }
}

function boxIou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const areaA = Math.max(0, a.w) * Math.max(0, a.h)
  const areaB = Math.max(0, b.w) * Math.max(0, b.h)
  const denom = areaA + areaB - inter
  return denom <= 0 ? 0 : inter / denom
}

function nmsFaces(faces: DetectedFace[], iouThreshold: number): DetectedFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score)
  const kept: DetectedFace[] = []
  for (const candidate of sorted) {
    if (kept.every(existing => boxIou(existing.box, candidate.box) < iouThreshold)) {
      kept.push(candidate)
    }
  }
  return kept
}

export async function runYunetInference(
  image: Buffer,
  imageWidth: number,
  imageHeight: number,
  modelPath: string = FACE_MODEL_SPEC.defaultPath,
  options?: { scoreThreshold?: number; nmsThreshold?: number },
): Promise<FaceDetectionResult> {
  if (!existsSync(modelPath)) {
    return {
      status: 'model_unavailable',
      reason: `Face detection model missing at ${modelPath}. Run \`npx tsx scripts/download-models.ts\`.`,
      modelPath,
    }
  }

  let ort: OrtModule
  let session: OrtSession
  try {
    ;({ ort, session } = await loadOrtSession(modelPath))
  } catch (err) {
    return {
      status: 'model_unavailable',
      reason: `ONNX Runtime could not load YuNet model: ${err instanceof Error ? err.message : String(err)}`,
      modelPath,
    }
  }

  const scoreThreshold = options?.scoreThreshold ?? YUNET_SCORE_THRESHOLD
  const nmsThreshold = options?.nmsThreshold ?? YUNET_NMS_THRESHOLD

  // Aspect-preserving fit inside 640x640, top-left aligned with bottom/right zero padding (OpenCV FaceDetectorYN layout)
  const scale = Math.min(YUNET_INPUT_SIZE / imageWidth, YUNET_INPUT_SIZE / imageHeight)
  const resizedW = Math.max(1, Math.round(imageWidth * scale))
  const resizedH = Math.max(1, Math.round(imageHeight * scale))

  const { data: rawRgb, info } = await sharp(image)
    .toColorspace('srgb')
    .removeAlpha()
    .resize({ width: resizedW, height: resizedH, fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true })

  const planeSize = YUNET_INPUT_SIZE * YUNET_INPUT_SIZE
  const tensorData = new Float32Array(3 * planeSize)
  const channels = info.channels

  // Convert HWC RGB -> CHW BGR [0..255] float32 (YuNet expects BGR byte-range floats)
  for (let y = 0; y < info.height; y++) {
    const srcRow = y * info.width * channels
    const dstRow = y * YUNET_INPUT_SIZE
    for (let x = 0; x < info.width; x++) {
      const s = srcRow + x * channels
      const d = dstRow + x
      tensorData[d] = rawRgb[s + 2] // B
      tensorData[planeSize + d] = rawRgb[s + 1] // G
      tensorData[2 * planeSize + d] = rawRgb[s] // R
    }
  }

  const inputName = session.inputNames[0] ?? 'input'
  const inputTensor = new ort.Tensor('float32', tensorData, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE])
  const outputs = await session.run({ [inputName]: inputTensor })

  const candidates: DetectedFace[] = []
  for (const stride of YUNET_STRIDES) {
    const cls = outputs[`cls_${stride}`]?.data as Float32Array | undefined
    const obj = outputs[`obj_${stride}`]?.data as Float32Array | undefined
    const bbox = outputs[`bbox_${stride}`]?.data as Float32Array | undefined
    if (!cls || !obj || !bbox) continue

    const cols = YUNET_INPUT_SIZE / stride
    const rows = YUNET_INPUT_SIZE / stride
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        const clsScore = Math.min(1, Math.max(0, cls[idx]))
        const objScore = Math.min(1, Math.max(0, obj[idx]))
        const score = Math.sqrt(clsScore * objScore)
        if (score < scoreThreshold) continue

        const cx = (c + bbox[idx * 4 + 0]) * stride
        const cy = (r + bbox[idx * 4 + 1]) * stride
        const w = Math.exp(bbox[idx * 4 + 2]) * stride
        const h = Math.exp(bbox[idx * 4 + 3]) * stride

        const x1 = Math.max(0, Math.min(imageWidth, (cx - w / 2) / scale))
        const y1 = Math.max(0, Math.min(imageHeight, (cy - h / 2) / scale))
        const x2 = Math.max(x1, Math.min(imageWidth, (cx + w / 2) / scale))
        const y2 = Math.max(y1, Math.min(imageHeight, (cy + h / 2) / scale))
        const bw = Math.round(x2 - x1)
        const bh = Math.round(y2 - y1)
        if (bw <= 0 || bh <= 0) continue

        candidates.push({
          box: { x: Math.round(x1), y: Math.round(y1), w: bw, h: bh },
          score: Number(score.toFixed(4)),
        })
      }
    }
  }

  return { status: 'ok', faces: nmsFaces(candidates, nmsThreshold) }
}

export function createFileBackedFaceDetector(modelPath: string = FACE_MODEL_SPEC.defaultPath): FaceDetector {
  return {
    async detect(image: Buffer, width: number, height: number) {
      return runYunetInference(image, width, height, modelPath)
    },
  }
}

export type FaceEvaluation =
  | {
      status: 'ready'
      faceCount: 1
      faceBox: FaceBox
      faceScore: number
      qualityScore: number
      warning: string | null
    }
  | {
      status: 'rejected'
      rejectReason: 'no_face' | 'multiple_faces' | 'low_quality'
      message: string
      faceCount: number
      faceBox: FaceBox | null
      faceScore: number
      qualityScore: number
    }
  | {
      status: 'model_unavailable'
      reason: string
      modelPath: string
    }

export function evaluateFaceDetection(
  detection: FaceDetectionResult,
  imageWidth: number,
  imageHeight: number,
  minFacePixels: number = 160,
): FaceEvaluation {
  if (detection.status === 'model_unavailable') {
    return {
      status: 'model_unavailable',
      reason: detection.reason,
      modelPath: detection.modelPath,
    }
  }

  const faces = [...detection.faces].sort((a, b) => b.score - a.score)

  if (faces.length === 0) {
    return {
      status: 'rejected',
      rejectReason: 'no_face',
      message: 'No face detected. Upload a clear, front-facing photo.',
      faceCount: 0,
      faceBox: null,
      faceScore: 0,
      qualityScore: 0,
    }
  }

  if (faces.length > 1) {
    const primary = faces[0]
    return {
      status: 'rejected',
      rejectReason: 'multiple_faces',
      message: 'Use a photo with one person.',
      faceCount: faces.length,
      faceBox: primary.box,
      faceScore: Number(Math.min(1, Math.max(0, primary.score)).toFixed(4)),
      qualityScore: 0,
    }
  }

  const face = faces[0]
  const clampedScore = Number(Math.min(1, Math.max(0, face.score)).toFixed(4))
  const faceMinSide = Math.min(face.box.w, face.box.h)
  const imageMinSide = Math.max(1, Math.min(imageWidth, imageHeight))
  const sizeRatio = Math.min(1, faceMinSide / Math.max(minFacePixels, imageMinSide * 0.25))
  const qualityScore = Number(Math.min(1, Math.max(0, clampedScore * 0.65 + sizeRatio * 0.35)).toFixed(4))

  if (faceMinSide < minFacePixels || clampedScore < 0.5) {
    return {
      status: 'rejected',
      rejectReason: 'low_quality',
      message: 'Face is too small or unclear — use a closer, well-lit photo.',
      faceCount: 1,
      faceBox: face.box,
      faceScore: clampedScore,
      qualityScore,
    }
  }

  return {
    status: 'ready',
    faceCount: 1,
    faceBox: face.box,
    faceScore: clampedScore,
    qualityScore,
    warning: qualityScore < 0.72 ? 'Face detected, but a brighter front-facing photo gives cleaner results.' : null,
  }
}

export type TransformedPhoto =
  | {
      ok: true
      processedBuffer: Buffer
      thumbBuffer: Buffer
      width: number
      height: number
      bytes: number
      thumbBytes: number
    }
  | {
      ok: false
      code: 'invalid_image' | 'too_small' | 'too_large_dimensions'
      message: string
    }

/**
 * Validates resolution (min 512px shortest side, max 20 MP), auto-orients from EXIF,
 * strips EXIF/metadata, converts to sRGB, resizes longest side <= 2048px, and encodes
 * WebP + 256px WebP thumbnail.
 */
export async function transformPhotoBuffer(input: Buffer): Promise<TransformedPhoto> {
  let meta: { width?: number; height?: number }
  try {
    // Rotate first via pipeline metadata check so portrait EXIF orientations report post-rotation dims
    const oriented = sharp(input, { failOn: 'error' }).rotate()
    const { info } = await oriented.clone().toBuffer({ resolveWithObject: true })
    meta = { width: info.width, height: info.height }
  } catch {
    return {
      ok: false,
      code: 'invalid_image',
      message: 'Could not read image. Upload a valid JPG, PNG, WebP, or HEIC photo.',
    }
  }

  const width = meta.width ?? 0
  const height = meta.height ?? 0
  const shortest = Math.min(width, height)
  const totalPixels = width * height

  if (shortest < PHOTO_MIN_SHORTEST_SIDE) {
    return {
      ok: false,
      code: 'too_small',
      message: `Photo is too small (${width}x${height}). Minimum shortest side is ${PHOTO_MIN_SHORTEST_SIDE}px.`,
    }
  }

  if (totalPixels > PHOTO_MAX_PIXELS) {
    return {
      ok: false,
      code: 'too_large_dimensions',
      message: `Photo exceeds the 20 MP limit (${width}x${height}).`,
    }
  }

  // sharp strips EXIF/ICC/XMP metadata by default when withMetadata() is not invoked
  const processed = await sharp(input)
    .rotate()
    .toColorspace('srgb')
    .resize({
      width: PHOTO_MAX_LONGEST_SIDE,
      height: PHOTO_MAX_LONGEST_SIDE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 88 })
    .toBuffer({ resolveWithObject: true })

  const thumb = await sharp(processed.data)
    .resize({
      width: PHOTO_THUMB_SIZE,
      height: PHOTO_THUMB_SIZE,
      fit: 'cover',
      position: 'attention',
    })
    .webp({ quality: 82 })
    .toBuffer()

  return {
    ok: true,
    processedBuffer: processed.data,
    thumbBuffer: thumb,
    width: processed.info.width,
    height: processed.info.height,
    bytes: processed.data.length,
    thumbBytes: thumb.length,
  }
}

export type ProcessPhotoResult =
  | {
      ok: true
      processedBuffer: Buffer
      thumbBuffer: Buffer
      width: number
      height: number
      bytes: number
      face: FaceEvaluation
    }
  | {
      ok: false
      code: 'invalid_image' | 'too_small' | 'too_large_dimensions'
      message: string
    }

export async function processPhotoBuffer(
  input: Buffer,
  options?: { detector?: FaceDetector; minFacePixels?: number },
): Promise<ProcessPhotoResult> {
  const transformed = await transformPhotoBuffer(input)
  if (!transformed.ok) return transformed

  const minFacePixels = options?.minFacePixels ?? getServerEnv().FACE_MIN_PIXELS
  const detector = options?.detector ?? createFileBackedFaceDetector()
  const rawDetection = await detector.detect(transformed.processedBuffer, transformed.width, transformed.height)
  const face = evaluateFaceDetection(rawDetection, transformed.width, transformed.height, minFacePixels)

  return {
    ok: true,
    processedBuffer: transformed.processedBuffer,
    thumbBuffer: transformed.thumbBuffer,
    width: transformed.width,
    height: transformed.height,
    bytes: transformed.bytes,
    face,
  }
}

/* -------------------------------------------------------------------------- */
/* Reference video validation via ffprobe (Phase 3.3)                          */
/* -------------------------------------------------------------------------- */

export type ExecFileLike = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>

export type ProbeVideoResult =
  | { ok: true; durationMs: number; width: number; height: number; codec: string }
  | {
      ok: false
      status: 400 | 422 | 503
      code: 'duration_too_short' | 'duration_too_long' | 'resolution_too_high' | 'no_video_stream' | 'ffprobe_unavailable' | 'probe_failed'
      message: string
    }

export async function probeReferenceVideo(
  inputSource: string,
  options?: {
    execFileFn?: ExecFileLike
    ffprobePath?: string
    minSeconds?: number
    maxSeconds?: number
    maxDimension?: number
  },
): Promise<ProbeVideoResult> {
  const env = getServerEnv()
  const bin = options?.ffprobePath ?? env.FFPROBE_PATH ?? 'ffprobe'
  const minSeconds = options?.minSeconds ?? REF_VIDEO_MIN_SECONDS
  const maxSeconds = options?.maxSeconds ?? env.REFVIDEO_MAX_SECONDS ?? REF_VIDEO_DEFAULT_MAX_SECONDS
  const maxDimension = options?.maxDimension ?? REF_VIDEO_MAX_DIMENSION
  const runExec: ExecFileLike =
    options?.execFileFn ??
    ((file, args, opts) => execFileAsync(file, args, opts).then(r => ({ stdout: String(r.stdout), stderr: String(r.stderr) })))

  let stdout: string
  try {
    const out = await runExec(
      bin,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', inputSource],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
    )
    stdout = out.stdout
  } catch (error) {
    const err = error as { code?: string }
    if (err?.code === 'ENOENT') {
      return {
        ok: false,
        status: 503,
        code: 'ffprobe_unavailable',
        message: 'Video validation service (ffprobe) is not available on this host.',
      }
    }
    return {
      ok: false,
      status: 422,
      code: 'probe_failed',
      message: 'Could not read video file. Upload a valid MP4, MOV, or WebM clip.',
    }
  }

  let parsed: {
    format?: { duration?: string }
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string }>
  }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return {
      ok: false,
      status: 422,
      code: 'probe_failed',
      message: 'Video probe returned unreadable metadata.',
    }
  }

  const videoStream = (parsed.streams ?? []).find(s => s.codec_type === 'video')
  if (!videoStream || !videoStream.width || !videoStream.height) {
    return {
      ok: false,
      status: 422,
      code: 'no_video_stream',
      message: 'Uploaded file does not contain a valid video track.',
    }
  }

  const durationSec = Number(parsed.format?.duration ?? videoStream.duration ?? NaN)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      ok: false,
      status: 422,
      code: 'probe_failed',
      message: 'Could not determine clip duration.',
    }
  }

  if (durationSec < minSeconds) {
    return {
      ok: false,
      status: 422,
      code: 'duration_too_short',
      message: `Reference clip must be at least ${minSeconds}s long (received ${durationSec.toFixed(1)}s).`,
    }
  }

  if (durationSec > maxSeconds) {
    return {
      ok: false,
      status: 422,
      code: 'duration_too_long',
      message: `Reference clip must be ${maxSeconds} seconds or shorter (received ${durationSec.toFixed(1)}s).`,
    }
  }

  const maxSide = Math.max(videoStream.width, videoStream.height)
  if (maxSide > maxDimension) {
    return {
      ok: false,
      status: 422,
      code: 'resolution_too_high',
      message: `Reference clip resolution (${videoStream.width}x${videoStream.height}) exceeds ${maxDimension}px maximum.`,
    }
  }

  return {
    ok: true,
    durationMs: Math.round(durationSec * 1000),
    width: videoStream.width,
    height: videoStream.height,
    codec: videoStream.codec_name ?? 'unknown',
  }
}
