import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Transport } from '@/lib/providers/hybrid'
import type { R2Storage } from '@/lib/storage/r2'
import type { LiveConfig } from './live'

export const fallbackModel = 'wan22_remix_v3_scene_video'

// Generation uses a separate endpoint. Only pass a generated first frame here.
export function fallback(config: LiveConfig, storage: R2Storage, apiKey: string, endpoint: string, reserve: number): Transport {
  return async (model, request, key) => {
    if (model.model !== fallbackModel || request.seconds !== 8 || !apiKey || !endpoint ||
        !Number.isFinite(reserve) || reserve <= 0) throw Error('Invalid fallback settings')
    if (!request.assetKey.startsWith('renders/' + request.renderId + '/raw/') ||
        /[:?#]|\.\./.test(request.assetKey)) throw Error('Unexpected reference asset')
    const rawAsset = 'renders/' + request.renderId + '/raw/' + createHash('sha256').update(key).digest('hex') + '.mp4'
    const image = await storage.createPresignedGetUrl({ bucket: 'renders', key: request.assetKey, expiresIn: 1200 })
    const target = await storage.createPresignedPutUrl({ bucket: 'renders', key: rawAsset, contentType: 'video/mp4', expiresIn: 1800 })
    const call = async (path: string, input?: unknown) => {
      const res = await (config.fetch ?? fetch)('https://api.runpod.ai/v2/' + encodeURIComponent(endpoint) + '/' + path, {
        method: input ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: input ? JSON.stringify({ input }) : undefined, redirect: 'error', signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw Error('Reconcile generation endpoint')
      return res.json()
    }
    await config.authorize(key, reserve)
    const { id } = z.object({ id: z.string().min(1) }).parse(await call('run', {
      workflowKey: fallbackModel, capability: 'scene_video',
      inputs: { photos: [{ url: image.url, role: 'reference' }] },
      prompt: 'Same fully clothed adult in a buttoned winter coat and scarf. Natural blink and small smile. Fixed camera.',
      config: { frames: 129, fps: 16, width: 480, height: 848 },
      output: { key: rawAsset, putUrl: target.url, contentType: 'video/mp4' },
    }))
    await config.accepted(key, id)
    const deadline = Date.now() + 1200_000
    while (Date.now() < deadline) {
      const result = await call('status/' + encodeURIComponent(id))
      if (result.id !== id) throw Error('Mismatched generation job')
      if (result.status === 'COMPLETED' && result.output?.ok && result.output.outputKey === rawAsset) {
        const head = await storage.head({ bucket: 'renders', key: rawAsset })
        if (!head.exists || !head.contentLength) throw Error('Missing fallback video')
        return { status: 'success', rawAsset, costUsd: undefined }
      }
      if (!['IN_QUEUE', 'IN_PROGRESS'].includes(result.status)) throw Error('Reconcile failed generation')
      await new Promise(resolve => setTimeout(resolve, 4000))
    }
    throw Error('Reconcile generation timeout')
  }
}
