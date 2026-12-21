import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  createR2Storage,
  extensionForMime,
  photoOriginalKey,
  photoPrefix,
  photoProcessedKey,
  photoThumbKey,
  refVideoKey,
  renderOutputKey,
  sceneAssetKey,
  userRendersPrefix,
  userUploadsPrefix,
  type R2Config,
} from '@/lib/storage/r2'

type StoredObj = { body: Buffer; contentType?: string; etag: string }

export function createInMemoryS3Fake() {
  const store = new Map<string, StoredObj>()

  const client = {
    async send(command: unknown) {
      if (command instanceof PutObjectCommand) {
        const { Bucket, Key, Body, ContentType } = command.input
        const buf = Buffer.isBuffer(Body) ? Body : Buffer.from(Body as Uint8Array)
        store.set(`${Bucket}/${Key}`, { body: buf, contentType: ContentType, etag: `"len-${buf.length}"` })
        return { ETag: `"len-${buf.length}"` }
      }
      if (command instanceof HeadObjectCommand) {
        const { Bucket, Key } = command.input
        const found = store.get(`${Bucket}/${Key}`)
        if (!found) {
          const err = new Error('NotFound') as Error & { name: string; $metadata: { httpStatusCode: number } }
          err.name = 'NotFound'
          err.$metadata = { httpStatusCode: 404 }
          throw err
        }
        return { ContentLength: found.body.length, ContentType: found.contentType, ETag: found.etag }
      }
      if (command instanceof GetObjectCommand) {
        const { Bucket, Key } = command.input
        const found = store.get(`${Bucket}/${Key}`)
        if (!found) throw new Error('NoSuchKey')
        return {
          Body: {
            async transformToByteArray() {
              return new Uint8Array(found.body)
            },
          },
          ContentType: found.contentType,
        }
      }
      if (command instanceof DeleteObjectCommand) {
        const { Bucket, Key } = command.input
        store.delete(`${Bucket}/${Key}`)
        return {}
      }
      if (command instanceof ListObjectsV2Command) {
        const { Bucket, Prefix = '' } = command.input
        const bucketPrefix = `${Bucket}/${Prefix}`
        const contents = [...store.keys()]
          .filter(k => k.startsWith(bucketPrefix))
          .sort()
          .map(k => ({ Key: k.slice(`${Bucket}/`.length) }))
        return { Contents: contents, IsTruncated: false }
      }
      if (command instanceof DeleteObjectsCommand) {
        const { Bucket, Delete } = command.input
        for (const obj of Delete?.Objects ?? []) {
          if (obj.Key) store.delete(`${Bucket}/${obj.Key}`)
        }
        return { Deleted: Delete?.Objects ?? [] }
      }
      if (command instanceof CopyObjectCommand) {
        const { Bucket, Key, CopySource, ContentType } = command.input
        const decoded = decodeURIComponent(CopySource ?? '')
        const found = store.get(decoded)
        if (!found) throw new Error(`Missing CopySource ${decoded}`)
        store.set(`${Bucket}/${Key}`, {
          body: Buffer.from(found.body),
          contentType: ContentType ?? found.contentType,
          etag: found.etag,
        })
        return {}
      }
      throw new Error(`Unhandled fake S3 command: ${String(command)}`)
    },
  } as unknown as S3Client

  const presigner = vi.fn(async (_client: unknown, command: unknown, options?: { expiresIn?: number }) => {
    const ttl = options?.expiresIn ?? 900
    if (command instanceof PutObjectCommand) {
      return `https://fake-r2.example.com/${command.input.Bucket}/${command.input.Key}?X-Amz-Method=PUT&X-Amz-Expires=${ttl}&ct=${encodeURIComponent(command.input.ContentType ?? '')}`
    }
    if (command instanceof GetObjectCommand) {
      return `https://fake-r2.example.com/${command.input.Bucket}/${command.input.Key}?X-Amz-Method=GET&X-Amz-Expires=${ttl}`
    }
    throw new Error('Unexpected presign command')
  })

  return { store, client, presigner }
}

const TEST_CONFIG: R2Config = {
  accountId: 'acc123',
  accessKeyId: 'ak-test',
  secretAccessKey: 'sk-test',
  endpoint: 'https://acc123.r2.cloudflarestorage.com',
  buckets: {
    uploads: 'peach-uploads-test',
    renders: 'peach-renders-test',
    scenes: 'peach-scenes-public-test',
  },
  publicScenesUrl: 'https://pub-test.r2.dev',
  signedUrlTtlSeconds: 900,
}

describe('R2 key layout helpers', () => {
  it('matches BACKEND-CHECKLIST §3.1 key structure exactly', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpg')
    expect(extensionForMime('video/quicktime')).toBe('mov')
    expect(photoOriginalKey('u1', 'p1', 'jpg')).toBe('uploads/u1/p1/original.jpg')
    expect(photoProcessedKey('u1', 'p1')).toBe('uploads/u1/p1/processed.webp')
    expect(photoThumbKey('u1', 'p1')).toBe('uploads/u1/p1/thumb.webp')
    expect(photoPrefix('u1', 'p1')).toBe('uploads/u1/p1/')
    expect(refVideoKey('u1', 'rv1')).toBe('uploads/u1/rv1/ref.mp4')
    expect(renderOutputKey('u1', 'r1', 'clean_1080.mp4')).toBe('renders/u1/r1/clean_1080.mp4')
    expect(sceneAssetKey('soft-focus', 2, 'preview.mp4')).toBe('scenes/soft-focus/v2/preview.mp4')
    expect(userUploadsPrefix('u1')).toBe('uploads/u1/')
    expect(userRendersPrefix('u1')).toBe('renders/u1/')
  })
})

describe('R2Storage client (in-memory S3 fake)', () => {
  it('creates presigned PUT and GET URLs with default TTL 900 and custom overrides', async () => {
    const fake = createInMemoryS3Fake()
    const r2 = createR2Storage({ config: TEST_CONFIG, client: fake.client, presigner: fake.presigner as never })

    const put = await r2.createPresignedPutUrl({
      bucket: 'uploads',
      key: photoOriginalKey('user-1', 'photo-1', 'jpg'),
      contentType: 'image/jpeg',
      contentLength: 1024,
    })
    expect(put.bucket).toBe('peach-uploads-test')
    expect(put.expiresIn).toBe(900)
    expect(put.url).toContain('X-Amz-Method=PUT')
    expect(put.url).toContain('X-Amz-Expires=900')
    expect(put.url).toContain('uploads/user-1/photo-1/original.jpg')

    const get = await r2.createPresignedGetUrl({
      bucket: 'renders',
      key: renderOutputKey('user-1', 'render-1', 'clean_1080.mp4'),
      expiresIn: 600,
    })
    expect(get.bucket).toBe('peach-renders-test')
    expect(get.expiresIn).toBe(600)
    expect(get.url).toContain('X-Amz-Method=GET')
    expect(get.url).toContain('X-Amz-Expires=600')
  })

  it('supports putBuffer, head, getBuffer, copy, delete, deletePrefix, and getPublicUrl', async () => {
    const fake = createInMemoryS3Fake()
    const r2 = createR2Storage({ config: TEST_CONFIG, client: fake.client, presigner: fake.presigner as never })

    const keyA = photoOriginalKey('u1', 'p1', 'jpg')
    const keyB = photoProcessedKey('u1', 'p1')
    const keyC = photoThumbKey('u1', 'p1')
    const otherKey = photoOriginalKey('u2', 'p2', 'jpg')

    expect((await r2.head({ bucket: 'uploads', key: keyA })).exists).toBe(false)

    await r2.putBuffer({ bucket: 'uploads', key: keyA, body: Buffer.from('hello-jpeg'), contentType: 'image/jpeg' })
    await r2.putBuffer({ bucket: 'uploads', key: keyB, body: Buffer.from('hello-webp'), contentType: 'image/webp' })
    await r2.putBuffer({ bucket: 'uploads', key: keyC, body: Buffer.from('hello-thumb'), contentType: 'image/webp' })
    await r2.putBuffer({ bucket: 'uploads', key: otherKey, body: Buffer.from('keep-me'), contentType: 'image/jpeg' })

    const headA = await r2.head({ bucket: 'uploads', key: keyA })
    expect(headA.exists).toBe(true)
    expect(headA.contentLength).toBe(10)
    expect(headA.contentType).toBe('image/jpeg')

    const buf = await r2.getBuffer({ bucket: 'uploads', key: keyA })
    expect(buf.toString('utf8')).toBe('hello-jpeg')

    await r2.copy({
      sourceBucket: 'uploads',
      sourceKey: keyA,
      destBucket: 'renders',
      destKey: renderOutputKey('u1', 'r1', 'poster.webp'),
      contentType: 'image/webp',
    })
    expect((await r2.head({ bucket: 'renders', key: 'renders/u1/r1/poster.webp' })).exists).toBe(true)

    await r2.delete({ bucket: 'renders', key: 'renders/u1/r1/poster.webp' })
    expect((await r2.head({ bucket: 'renders', key: 'renders/u1/r1/poster.webp' })).exists).toBe(false)

    const removed = await r2.deletePrefix({ bucket: 'uploads', prefix: photoPrefix('u1', 'p1') })
    expect(removed.deleted).toBe(3)
    expect((await r2.head({ bucket: 'uploads', key: keyA })).exists).toBe(false)
    expect((await r2.head({ bucket: 'uploads', key: otherKey })).exists).toBe(true)

    expect(r2.getPublicUrl('scenes/soft-focus/v1/poster.webp')).toBe('https://pub-test.r2.dev/scenes/soft-focus/v1/poster.webp')
  })
})
