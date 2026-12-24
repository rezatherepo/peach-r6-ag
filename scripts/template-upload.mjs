#!/usr/bin/env node
/**
 * Idempotent R2 uploader for authored templates following docs/plan/TEMPLATE-PIPELINE.md.
 *
 * Usage:
 *   node scripts/template-upload.mjs [templates/beta] [--dry-run] [--out results/gate4/r2_manifest.json]
 *
 * Reads R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_SCENES
 * (and optional R2_SIGNED_URL_TTL_SECONDS) from process.env or .env.local.
 * Uploads to keys: templates/<slug>/<duration>/{video.mp4, metadata.json, poster.jpg, masks/actor_N.mp4}
 * Verifies every uploaded object via HeadObject + signed GET (bytes=0-0) and records ETag.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function loadEnvLocal() {
  const envPath = path.join(REPO_ROOT, '.env.local')
  if (!fs.existsSync(envPath)) return
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const k = line.slice(0, eq).trim()
    let v = line.slice(eq + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    if (!process.env[k]) process.env[k] = v
  }
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.json') return 'application/json'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  return 'application/octet-stream'
}

function kindFor(relName) {
  if (relName === 'video.mp4') return 'template_video'
  if (relName === 'metadata.json') return 'template_metadata'
  if (relName === 'poster.jpg') return 'poster'
  if (relName === 'audio.mp4') return 'template_audio'
  if (relName.startsWith('masks/') && relName.endsWith('.mp4')) return 'template_mask'
  return 'other'
}

function discoverContractFiles(rootDir) {
  const found = []
  if (!fs.existsSync(rootDir)) return found
  for (const slugEntry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!slugEntry.isDirectory()) continue
    const slug = slugEntry.name
    const slugDir = path.join(rootDir, slug)
    for (const durEntry of fs.readdirSync(slugDir, { withFileTypes: true })) {
      if (!durEntry.isDirectory()) continue
      const dur = durEntry.name
      if (!/^\d+s$/.test(dur)) continue
      const durDir = path.join(slugDir, dur)
      for (const name of ['video.mp4', 'metadata.json', 'poster.jpg', 'audio.mp4']) {
        const p = path.join(durDir, name)
        if (fs.existsSync(p)) {
          found.push({
            slug,
            duration: dur,
            relName: name,
            kind: kindFor(name),
            localPath: p,
            key: `templates/${slug}/${dur}/${name}`,
          })
        }
      }
      const masksDir = path.join(durDir, 'masks')
      if (fs.existsSync(masksDir)) {
        for (const mf of fs.readdirSync(masksDir).sort()) {
          if (!mf.endsWith('.mp4')) continue
          const p = path.join(masksDir, mf)
          const relName = `masks/${mf}`
          found.push({
            slug,
            duration: dur,
            relName,
            kind: kindFor(relName),
            localPath: p,
            key: `templates/${slug}/${dur}/${relName}`,
          })
        }
      }
    }
  }
  return found
}

async function main() {
  loadEnvLocal()
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const outIdx = args.indexOf('--out')
  const outFile = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(REPO_ROOT, 'results', 'gate4', 'r2_manifest.json')
  const dirArg = args.find((a, i) => !a.startsWith('--') && i !== outIdx + 1)
  const rootDir = dirArg ? path.resolve(dirArg) : path.join(REPO_ROOT, 'templates', 'beta')

  let items = discoverContractFiles(rootDir)
  if (items.length === 0) {
    console.error(`No contract files found under ${rootDir}`)
    process.exit(2)
  }

  const skipUnapproved = args.includes('--skip-unapproved')
  // Validate the entire batch before the first network operation.
  if (!args.includes('--allow-unapproved')) {
    const dirs = new Set(items.map(it => path.join(rootDir, it.slug, it.duration)))
    const skippedDirs = new Set()
    for (const dir of dirs) {
      const file = path.join(dir, 'metadata.json')
      const approval = JSON.parse(fs.readFileSync(file, 'utf8')).acceptance
      if (approval?.status !== 'pass' && !(approval?.status === 'pass_with_waiver' &&
          typeof approval.waiver === 'string' && approval.waiver.trim())) {
        if (skipUnapproved) {
          console.log(`[SKIP unapproved] ${dir} (${approval?.status ?? 'missing'})`)
          skippedDirs.add(dir)
        } else {
          throw new Error(`Unapproved template: ${file}. Explicit override: --allow-unapproved or --skip-unapproved`)
        }
      }
    }
    if (skippedDirs.size > 0) {
      items = items.filter(it => !skippedDirs.has(path.join(rootDir, it.slug, it.duration)))
    }
  }

  if (dryRun) {
    console.log(`DRY RUN: ${items.length} file(s) under ${rootDir}`)
    for (const it of items) console.log(`  [${it.kind}] ${it.key} (${fs.statSync(it.localPath).size} B)`)
    return
  }

  const accountId = (process.env.R2_ACCOUNT_ID || '').trim()
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim()
  const bucket = (process.env.R2_BUCKET_SCENES || '').trim()
  const ttl = Math.min(3600, Math.max(60, Number(process.env.R2_SIGNED_URL_TTL_SECONDS || 900) || 900))
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    console.error('Missing R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_SCENES')
    process.exit(2)
  }

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })

  const records = []
  for (const it of items) {
    const body = fs.readFileSync(it.localPath)
    const md5Hex = crypto.createHash('md5').update(body).digest('hex')
    const contentType = contentTypeFor(it.localPath)
    let skipped = false
    let etag = null

    try {
      const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: it.key }))
      const existingTag = (existing.ETag || '').replace(/"/g, '')
      if (existing.ContentLength === body.length && existingTag === md5Hex) {
        skipped = true
        etag = existing.ETag || null
      }
    } catch (err) {
      const code = err?.$metadata?.httpStatusCode
      if (err?.name !== 'NotFound' && code !== 404) throw err
    }

    if (!skipped) {
      const putRes = await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: it.key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      )
      etag = putRes.ETag || null
    }

    const headRes = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: it.key }))
    const signedUrl = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: bucket, Key: it.key }),
      { expiresIn: ttl },
    )
    const getRes = await fetch(signedUrl, { headers: { Range: 'bytes=0-0' } })
    if (!getRes.ok && getRes.status !== 206) {
      throw new Error(`Signed GET failed for ${it.key}: HTTP ${getRes.status}`)
    }
    const ok = headRes.ContentLength === body.length && (getRes.status === 200 || getRes.status === 206)
    records.push({
      slug: it.slug,
      duration: it.duration,
      kind: it.kind,
      bucket,
      key: it.key,
      bytes: body.length,
      md5: md5Hex,
      content_type: contentType,
      etag: headRes.ETag || etag,
      skipped_unchanged: skipped,
      verified_head: headRes.ContentLength === body.length,
      verified_signed_get_status: getRes.status,
      ok,
    })
    console.log(`[${ok ? 'OK' : 'FAIL'}] ${it.key} (${body.length} B, etag=${headRes.ETag}, skipped=${skipped}, get=${getRes.status})`)
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify({ bucket, uploaded_at: new Date().toISOString(), objects: records }, null, 2) + '\n')
  console.log(`WROTE ${outFile} (${records.length} objects)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
