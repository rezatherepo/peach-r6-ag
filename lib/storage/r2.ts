import 'server-only'
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { getServerEnv } from '@/lib/env'

export type R2BucketKind = 'uploads' | 'renders' | 'scenes'

export interface R2Config {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  endpoint: string
  buckets: Record<R2BucketKind, string>
  publicScenesUrl: string
  signedUrlTtlSeconds: number
}

export interface PresignedUrlResult {
  url: string
  bucket: string
  key: string
  expiresIn: number
}

export interface HeadObjectResult {
  exists: boolean
  contentLength?: number
  contentType?: string
  etag?: string
}

export interface R2Storage {
  readonly config: R2Config
  resolveBucket(bucket: R2BucketKind | string): string
  createPresignedPutUrl(params: {
    bucket: R2BucketKind | string
    key: string
    contentType: string
    contentLength?: number
    expiresIn?: number
  }): Promise<PresignedUrlResult>
  createPresignedGetUrl(params: {
    bucket: R2BucketKind | string
    key: string
    expiresIn?: number
    downloadFilename?: string
  }): Promise<PresignedUrlResult>
  head(params: { bucket: R2BucketKind | string; key: string }): Promise<HeadObjectResult>
  getBuffer(params: { bucket: R2BucketKind | string; key: string }): Promise<Buffer>
  putBuffer(params: {
    bucket: R2BucketKind | string
    key: string
    body: Buffer | Uint8Array
    contentType: string
    cacheControl?: string
  }): Promise<{ bucket: string; key: string; bytes: number }>
  delete(params: { bucket: R2BucketKind | string; key: string }): Promise<void>
  deletePrefix(params: { bucket: R2BucketKind | string; prefix: string }): Promise<{ deleted: number }>
  copy(params: {
    sourceBucket: R2BucketKind | string
    sourceKey: string
    destBucket: R2BucketKind | string
    destKey: string
    contentType?: string
  }): Promise<void>
  getPublicUrl(key: string): string
}

/* -------------------------------------------------------------------------- */
/* Key layout helpers (BACKEND-CHECKLIST.md §3.1)                              */
/* -------------------------------------------------------------------------- */

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
}

export function extensionForMime(mime: string): string {
  return MIME_TO_EXT[mime.toLowerCase()] ?? 'bin'
}

export function photoOriginalKey(userId: string, photoId: string, ext: string): string {
  return `uploads/${userId}/${photoId}/original.${ext.replace(/^\./, '')}`
}

export function photoProcessedKey(userId: string, photoId: string): string {
  return `uploads/${userId}/${photoId}/processed.webp`
}

export function photoThumbKey(userId: string, photoId: string): string {
  return `uploads/${userId}/${photoId}/thumb.webp`
}

export function photoPrefix(userId: string, photoId: string): string {
  return `uploads/${userId}/${photoId}/`
}

export function refVideoKey(userId: string, refVideoId: string, ext = 'mp4'): string {
  return `uploads/${userId}/${refVideoId}/ref.${ext.replace(/^\./, '')}`
}

export function renderOutputKey(
  userId: string,
  renderId: string,
  filename: 'clean_1080.mp4' | 'preview_720.mp4' | 'poster.webp' | string,
): string {
  return `renders/${userId}/${renderId}/${filename.replace(/^\/+/, '')}`
}

export function sceneAssetKey(sceneId: string, version: number, filename: string): string {
  return `scenes/${sceneId}/v${version}/${filename.replace(/^\/+/, '')}`
}

export function userUploadsPrefix(userId: string): string {
  return `uploads/${userId}/`
}

export function userRendersPrefix(userId: string): string {
  return `renders/${userId}/`
}

/* -------------------------------------------------------------------------- */
/* Env configuration                                                           */
/* -------------------------------------------------------------------------- */

export function isR2Configured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID?.trim() &&
      env.R2_ACCESS_KEY_ID?.trim() &&
      env.R2_SECRET_ACCESS_KEY?.trim() &&
      env.R2_BUCKET_UPLOADS?.trim() &&
      env.R2_BUCKET_RENDERS?.trim(),
  )
}

export function readR2Config(env: NodeJS.ProcessEnv = process.env): R2Config {
  const parsed = env === process.env ? getServerEnv() : null
  const accountId = (env.R2_ACCOUNT_ID ?? parsed?.R2_ACCOUNT_ID ?? '').trim()
  const accessKeyId = (env.R2_ACCESS_KEY_ID ?? parsed?.R2_ACCESS_KEY_ID ?? '').trim()
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY ?? parsed?.R2_SECRET_ACCESS_KEY ?? '').trim()
  const uploads = (env.R2_BUCKET_UPLOADS ?? parsed?.R2_BUCKET_UPLOADS ?? '').trim()
  const renders = (env.R2_BUCKET_RENDERS ?? parsed?.R2_BUCKET_RENDERS ?? '').trim()
  const scenes = (env.R2_BUCKET_SCENES ?? env.R2_BUCKET_SCENES_PUBLIC ?? parsed?.R2_BUCKET_SCENES ?? '').trim()
  const publicScenesUrl = (env.R2_PUBLIC_SCENES_URL ?? env.R2_PUBLIC_BASE_URL ?? parsed?.R2_PUBLIC_SCENES_URL ?? '')
    .trim()
    .replace(/\/+$/, '')

  const rawTtl = Number(env.R2_SIGNED_URL_TTL_SECONDS ?? parsed?.R2_SIGNED_URL_TTL_SECONDS ?? 900)
  const signedUrlTtlSeconds = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.min(3600, Math.max(60, Math.floor(rawTtl))) : 900

  if (!accountId || !accessKeyId || !secretAccessKey || !uploads || !renders) {
    throw new Error('R2 storage is not configured (missing R2_ACCOUNT_ID / credentials / buckets)')
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    buckets: {
      uploads,
      renders,
      scenes: scenes || 'peach-scenes-public-dev',
    },
    publicScenesUrl,
    signedUrlTtlSeconds,
  }
}

/* -------------------------------------------------------------------------- */
/* S3-backed Cloudflare R2 implementation                                      */
/* -------------------------------------------------------------------------- */

export type S3Presigner = typeof getSignedUrl

function resolveBucketName(config: R2Config, bucket: R2BucketKind | string): string {
  if (bucket === 'uploads' || bucket === 'renders' || bucket === 'scenes') {
    return config.buckets[bucket]
  }
  return bucket
}

async function bodyToBuffer(body: unknown): Promise<Buffer> {
  if (!body) return Buffer.alloc(0)
  if (Buffer.isBuffer(body)) return body
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray()
    return Buffer.from(bytes)
  }
  if (Symbol.asyncIterator in (body as object)) {
    const chunks: Buffer[] = []
    for await (const chunk of body as AsyncIterable<Uint8Array | Buffer | string>) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }
  throw new Error('Unsupported S3 response body type')
}

export function createR2Storage(options?: {
  config?: R2Config
  client?: S3Client
  presigner?: S3Presigner
}): R2Storage {
  const config = options?.config ?? readR2Config()
  const client =
    options?.client ??
    new S3Client({
      region: 'auto',
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // Avoid AWS SDK v3 default CRC32 checksum query params on presigned PUT URLs so browser PUTs work cleanly with R2
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  const signUrl = options?.presigner ?? getSignedUrl

  const resolveBucket = (bucket: R2BucketKind | string) => resolveBucketName(config, bucket)

  return {
    config,
    resolveBucket,

    async createPresignedPutUrl({ bucket, key, contentType, contentLength, expiresIn }) {
      const bucketName = resolveBucket(bucket)
      const ttl = expiresIn ?? config.signedUrlTtlSeconds
      const command = new PutObjectCommand({
        Bucket: bucketName,
        Key: key,
        ContentType: contentType,
        ...(typeof contentLength === 'number' && contentLength > 0 ? { ContentLength: contentLength } : {}),
      })
      const url = await signUrl(client, command, { expiresIn: ttl })
      return { url, bucket: bucketName, key, expiresIn: ttl }
    },

    async createPresignedGetUrl({ bucket, key, expiresIn, downloadFilename }) {
      const bucketName = resolveBucket(bucket)
      const ttl = expiresIn ?? config.signedUrlTtlSeconds
      const command = new GetObjectCommand({
        Bucket: bucketName,
        Key: key,
        ...(downloadFilename
          ? { ResponseContentDisposition: `attachment; filename="${downloadFilename.replace(/[^a-zA-Z0-9._-]/g, '_')}"` }
          : {}),
      })
      const url = await signUrl(client, command, { expiresIn: ttl })
      return { url, bucket: bucketName, key, expiresIn: ttl }
    },

    async head({ bucket, key }) {
      const bucketName = resolveBucket(bucket)
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }))
        return {
          exists: true,
          contentLength: typeof res.ContentLength === 'number' ? res.ContentLength : undefined,
          contentType: res.ContentType,
          etag: res.ETag,
        }
      } catch (error) {
        const err = error as { name?: string; $metadata?: { httpStatusCode?: number } }
        if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) {
          return { exists: false }
        }
        throw error
      }
    },

    async getBuffer({ bucket, key }) {
      const bucketName = resolveBucket(bucket)
      const res = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key }))
      return bodyToBuffer(res.Body)
    },

    async putBuffer({ bucket, key, body, contentType, cacheControl }) {
      const bucketName = resolveBucket(bucket)
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      await client.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: key,
          Body: buf,
          ContentType: contentType,
          ...(cacheControl ? { CacheControl: cacheControl } : {}),
        }),
      )
      return { bucket: bucketName, key, bytes: buf.length }
    },

    async delete({ bucket, key }) {
      const bucketName = resolveBucket(bucket)
      await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }))
    },

    async deletePrefix({ bucket, prefix }) {
      const bucketName = resolveBucket(bucket)
      let continuationToken: string | undefined
      let deleted = 0

      do {
        const listed = await client.send(
          new ListObjectsV2Command({
            Bucket: bucketName,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
        )
        const keys = (listed.Contents ?? [])
          .map(item => item.Key)
          .filter((key): key is string => typeof key === 'string' && key.length > 0)

        if (keys.length > 0) {
          await client.send(
            new DeleteObjectsCommand({
              Bucket: bucketName,
              Delete: { Objects: keys.map(Key => ({ Key })), Quiet: true },
            }),
          )
          deleted += keys.length
        }

        continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
      } while (continuationToken)

      return { deleted }
    },

    async copy({ sourceBucket, sourceKey, destBucket, destKey, contentType }) {
      const srcBucket = resolveBucket(sourceBucket)
      const dstBucket = resolveBucket(destBucket)
      const encodedSource = `${srcBucket}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`
      await client.send(
        new CopyObjectCommand({
          Bucket: dstBucket,
          Key: destKey,
          CopySource: encodedSource,
          ...(contentType ? { ContentType: contentType, MetadataDirective: 'REPLACE' } : {}),
        }),
      )
    },

    getPublicUrl(key: string) {
      if (!config.publicScenesUrl) {
        throw new Error('R2_PUBLIC_SCENES_URL is not configured')
      }
      return `${config.publicScenesUrl}/${key.replace(/^\/+/, '')}`
    },
  }
}

let cachedR2: R2Storage | null = null

export function getR2Storage(): R2Storage {
  if (!cachedR2) cachedR2 = createR2Storage()
  return cachedR2
}

export function resetR2StorageCache(): void {
  cachedR2 = null
}

/* Top-level convenience exports matching BACKEND-CHECKLIST.md §3.1 */
export const createPresignedPutUrl: R2Storage['createPresignedPutUrl'] = params => getR2Storage().createPresignedPutUrl(params)
export const createPresignedGetUrl: R2Storage['createPresignedGetUrl'] = params => getR2Storage().createPresignedGetUrl(params)
export const head: R2Storage['head'] = params => getR2Storage().head(params)
export const deleteObject: R2Storage['delete'] = params => getR2Storage().delete(params)
export { deleteObject as delete }
export const deletePrefix: R2Storage['deletePrefix'] = params => getR2Storage().deletePrefix(params)
export const copy: R2Storage['copy'] = params => getR2Storage().copy(params)
export const getPublicUrl: R2Storage['getPublicUrl'] = key => getR2Storage().getPublicUrl(key)
