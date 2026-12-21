import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const YUNET = {
  name: 'OpenCV Zoo YuNet (2023mar)',
  file: 'face_detection_yunet_2023mar.onnx',
  url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
  license: 'MIT',
  bytes: 232589,
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
}

async function main() {
  const dest = join(process.cwd(), '.cache', 'models', YUNET.file)
  mkdirSync(dirname(dest), { recursive: true })

  if (existsSync(dest)) {
    const existing = readFileSync(dest)
    const digest = createHash('sha256').update(existing).digest('hex')
    if (digest === YUNET.sha256) {
      console.log(`[models] Already present and verified: ${dest} (${existing.length} bytes, ${YUNET.license})`)
      return
    }
    console.warn(`[models] Checksum mismatch on existing file; re-downloading ${YUNET.file}...`)
  }

  console.log(`[models] Downloading ${YUNET.name} (${YUNET.license}) from ${YUNET.url}...`)
  const response = await fetch(YUNET.url)
  if (!response.ok) {
    throw new Error(`Failed to download ${YUNET.file}: HTTP ${response.status}`)
  }
  const buf = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(buf).digest('hex')
  if (digest !== YUNET.sha256) {
    throw new Error(`SHA-256 mismatch for ${YUNET.file}: expected ${YUNET.sha256}, got ${digest}`)
  }

  writeFileSync(dest, buf)
  console.log(`[models] Saved and verified ${dest} (${buf.length} bytes, sha256=${digest})`)
}

main().catch(err => {
  console.error('[models] Error:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
