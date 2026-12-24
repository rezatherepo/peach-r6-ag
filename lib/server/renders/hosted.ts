import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { planShots, routeHosted, type Endpoint, type Transports } from '@/lib/providers/hybrid'
import type { SqlQueryClient } from '@/lib/server/ledger'
import { shotRules, templateMetadataSchema, type TemplateMetadata } from '@/lib/server/templates'
import type { R2Storage } from '@/lib/storage/r2'
import { metered } from './calls'
import { requireFaces } from './consent'

const execFileAsync = promisify(execFile)

export type PreparedShotAssets = {
  videoKey: string
  metadataKey: string
  metadata: unknown
  maskKeys: string[]
  audioKey: string | null
}

export type ValidatedShotAssets = Omit<PreparedShotAssets, 'metadata'> & {
  metadata: TemplateMetadata
  shot: number
  seconds: number
}

export type SwappedShotArtifact = {
  shot: number
  take: 0 | 1 | 2
  seconds: number
  callKey: string
  jobId: string
  costUsd?: number
  outputs: {
    preview720Key: string
    clean1080Key: string
    posterKey?: string
    audioKey?: string | null
    bytes?: { preview720?: number; clean1080?: number; poster?: number }
  }
}

export type AssembledOutputs = {
  preview720Key: string
  clean1080Key: string
  posterKey: string
  audioKey?: string | null
  bytes?: { preview720?: number; clean1080?: number; poster?: number }
}

export type HostedShotPlan = {
  shot: number
  seconds: number
  approvedFrameKey: string
}

export type HostedGeneration = {
  benchmark?: { renderId: string; accepted: (key: string, job: string) => Promise<void> }
  endpoints: readonly Endpoint[]
  adapters: Transports
  loras: string[]
  approve: (frameKey: string) => Promise<boolean>
  // Author fresh actor masks for the actual footage, even for a single shot.
  // Optional 3rd arg `shot` is passed when preparing individual shots in multi-shot renders.
  prepare: (shots: string[], take: number, shot?: number) => Promise<PreparedShotAssets>
  // Optional custom assembler for multi-shot renders (stitches swapped shots into final delivery targets).
  assemble?: (params: {
    renderId: string
    shots: SwappedShotArtifact[]
    targets: { preview720Key: string; clean1080Key: string; posterKey: string }
  }) => Promise<AssembledOutputs>
}

export type HostedSession = {
  plan: HostedShotPlan[]
  prepareShot: (shotIndex: number, take: 0 | 1 | 2) => Promise<ValidatedShotAssets>
}

function assertRenderNamespaceKey(renderId: string, key: string, message: string): void {
  if (!key.startsWith('renders/' + renderId + '/') || /[:?#]|\.\./.test(key)) {
    throw Error(message)
  }
}

function validatePreparedShot(
  renderId: string,
  references: string[],
  expectedSeconds: number,
  assets: PreparedShotAssets,
): TemplateMetadata {
  const metadata = templateMetadataSchema.parse(assets.metadata)
  shotRules.parse(metadata.shot_rules)
  if (
    metadata.actor_count !== references.length ||
    metadata.actors.length !== references.length ||
    assets.maskKeys.length !== references.length ||
    metadata.acceptance?.status !== 'pass' ||
    metadata.authoring_warnings.length ||
    metadata.fps !== 24 ||
    metadata.frame_count !== expectedSeconds * 24 + 1 ||
    new Set(metadata.actors.map(a => a.ref_pos)).size !== references.length ||
    metadata.actors.some(
      (a, i) =>
        a.actor_id !== 'actor_' + (i + 1) ||
        a.ref_pos >= references.length ||
        a.ref_frame >= metadata.frame_count ||
        a.mask_video_path !== 'masks/actor_' + (i + 1) + '.mp4',
    )
  ) {
    throw Error('Invalid generated scene')
  }
  for (const key of [
    assets.videoKey,
    assets.metadataKey,
    ...assets.maskKeys,
    ...(assets.audioKey ? [assets.audioKey] : []),
  ]) {
    assertRenderNamespaceKey(renderId, key, 'Invalid prepared asset')
  }
  return metadata
}

export async function startHostedSession(
  db: SqlQueryClient,
  generation: HostedGeneration,
  renderId: string,
  references: string[],
  sceneKey: string,
  seconds: 5 | 8,
): Promise<HostedSession> {
  const { endpoints, adapters, loras } = generation
  const routes: Transports = {}
  for (const name of ['sogni', 'spicyapi', 'wiro', 'runpod'] as const) {
    const send = adapters[name]
    if (send) {
      routes[name] = metered(db, async (endpoint, request, key) => {
        await requireFaces(db, renderId, references)
        const result = await send(endpoint, request, key)
        if (result.status === 'success') {
          assertRenderNamespaceKey(
            renderId,
            result.rawAsset,
            'Provider did not persist the asset to the render namespace',
          )
        }
        return result
      })
    }
  }

  const still = await routeHosted(
    { task: 'still', renderId, seconds: 0, loras, shot: 0, take: 0, assetKey: sceneKey },
    endpoints,
    routes,
  )
  if (!(await generation.approve(still.result.rawAsset))) {
    throw Error('First frame rejected')
  }

  const plan: HostedShotPlan[] = generation.benchmark
    ? [{ shot: 0, seconds, approvedFrameKey: still.result.rawAsset }]
    : planShots(seconds, still.result.rawAsset)

  const prepareShot = async (shotIndex: number, take: 0 | 1 | 2): Promise<ValidatedShotAssets> => {
    const shotPlan = plan.find(entry => entry.shot === shotIndex)
    if (!shotPlan) throw Error(`Unknown shot index: ${shotIndex}`)
    const video = await routeHosted(
      {
        task: 'video',
        renderId,
        seconds: shotPlan.seconds,
        loras,
        shot: shotPlan.shot,
        take,
        assetKey: shotPlan.approvedFrameKey,
      },
      endpoints,
      routes,
      Boolean(generation.benchmark),
    )
    const assets = await generation.prepare([video.result.rawAsset], take, shotPlan.shot)
    const metadata = validatePreparedShot(renderId, references, shotPlan.seconds, assets)
    return { ...assets, metadata, shot: shotPlan.shot, seconds: shotPlan.seconds }
  }

  return { plan, prepareShot }
}

/**
 * Backward-compatible wrapper returning a single-take generator for single-shot callers.
 */
export async function startHosted(
  db: SqlQueryClient,
  generation: HostedGeneration,
  renderId: string,
  references: string[],
  sceneKey: string,
  seconds: 5 | 8,
) {
  const session = await startHostedSession(db, generation, renderId, references, sceneKey, seconds)
  return async (take: 0 | 1 | 2) => {
    if (session.plan.length === 1) {
      return session.prepareShot(session.plan[0].shot, take)
    }
    const prepared = []
    for (const shot of session.plan) {
      prepared.push(await session.prepareShot(shot.shot, take))
    }
    return prepared[0]
  }
}

async function concatMp4Buffers(buffers: Buffer[], workDir: string, prefix: string): Promise<Buffer> {
  const listLines: string[] = []
  for (let i = 0; i < buffers.length; i++) {
    const partPath = path.join(workDir, `${prefix}_part_${i}.mp4`)
    await fs.writeFile(partPath, buffers[i])
    listLines.push(`file '${partPath.replace(/'/g, "'\\''")}'`)
  }
  const listPath = path.join(workDir, `${prefix}_concat.txt`)
  const outPath = path.join(workDir, `${prefix}_out.mp4`)
  await fs.writeFile(listPath, listLines.join('\n'), 'utf8')
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    outPath,
  ])
  return fs.readFile(outPath)
}

/**
 * Assembles independently swapped multi-shot artifacts into the canonical delivery keys
 * (`renders/<renderId>/{preview_720.mp4,clean_1080.mp4,poster.jpg}`).
 */
export async function assembleSwappedShots(params: {
  renderId: string
  shots: SwappedShotArtifact[]
  targets: { preview720Key: string; clean1080Key: string; posterKey: string }
  customAssemble?: HostedGeneration['assemble']
  storage?: Pick<R2Storage, 'getBuffer'> & Partial<Pick<R2Storage, 'putBuffer' | 'copy'>> | null
  providerName: string
}): Promise<AssembledOutputs> {
  const { renderId, shots, targets, customAssemble, storage, providerName } = params
  if (shots.length === 0) throw Error('No swapped shots to assemble')
  const ordered = [...shots].sort((a, b) => a.shot - b.shot)

  assertRenderNamespaceKey(renderId, targets.preview720Key, 'Invalid assembly preview target')
  assertRenderNamespaceKey(renderId, targets.clean1080Key, 'Invalid assembly clean target')
  assertRenderNamespaceKey(renderId, targets.posterKey, 'Invalid assembly poster target')

  if (customAssemble) {
    const assembled = await customAssemble({ renderId, shots: ordered, targets })
    assertRenderNamespaceKey(renderId, assembled.preview720Key, 'Invalid assembled preview key')
    assertRenderNamespaceKey(renderId, assembled.clean1080Key, 'Invalid assembled clean key')
    assertRenderNamespaceKey(renderId, assembled.posterKey, 'Invalid assembled poster key')
    if (assembled.audioKey) {
      assertRenderNamespaceKey(renderId, assembled.audioKey, 'Invalid assembled audio key')
    }
    return assembled
  }

  if (providerName !== 'mock') {
    if (!storage || !storage.putBuffer) {
      throw Error('Multi-shot assembly requires R2 storage with write access')
    }
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `peach-assemble-${renderId.slice(0, 8)}-`))
    try {
      const previewBufs = await Promise.all(
        ordered.map(shot => storage.getBuffer({ bucket: 'renders', key: shot.outputs.preview720Key })),
      )
      const cleanBufs = await Promise.all(
        ordered.map(shot => storage.getBuffer({ bucket: 'renders', key: shot.outputs.clean1080Key })),
      )
      const previewMerged = await concatMp4Buffers(previewBufs, workDir, 'preview')
      const cleanMerged = await concatMp4Buffers(cleanBufs, workDir, 'clean')

      const pPut = await storage.putBuffer({
        bucket: 'renders',
        key: targets.preview720Key,
        body: previewMerged,
        contentType: 'video/mp4',
      })
      const cPut = await storage.putBuffer({
        bucket: 'renders',
        key: targets.clean1080Key,
        body: cleanMerged,
        contentType: 'video/mp4',
      })

      const firstPosterKey = ordered[0].outputs.posterKey
      if (!firstPosterKey) throw Error('Missing shot 0 poster for assembly')
      const posterBuf = await storage.getBuffer({ bucket: 'renders', key: firstPosterKey })
      const posterPut = await storage.putBuffer({
        bucket: 'renders',
        key: targets.posterKey,
        body: posterBuf,
        contentType: 'image/jpeg',
      })

      return {
        preview720Key: targets.preview720Key,
        clean1080Key: targets.clean1080Key,
        posterKey: targets.posterKey,
        audioKey: ordered[0].outputs.audioKey ?? null,
        bytes: {
          preview720: pPut.bytes,
          clean1080: cPut.bytes,
          poster: posterPut.bytes,
        },
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const sumBytes = (field: 'preview720' | 'clean1080'): number | undefined => {
    const vals = ordered.map(s => s.outputs.bytes?.[field]).filter((v): v is number => typeof v === 'number')
    return vals.length === ordered.length ? vals.reduce((a, b) => a + b, 0) : undefined
  }
  return {
    preview720Key: targets.preview720Key,
    clean1080Key: targets.clean1080Key,
    posterKey: targets.posterKey,
    audioKey: ordered[0].outputs.audioKey ?? null,
    bytes: {
      preview720: sumBytes('preview720'),
      clean1080: sumBytes('clean1080'),
      poster: ordered[0].outputs.bytes?.poster,
    },
  }
}
