import { fallback, fallbackModel } from './fallback'
import { z } from 'zod'
import type { SqlExecutor } from '@/lib/server/ledger'
import type { R2Storage } from '@/lib/storage/r2'
import type { HostedGeneration } from '@/lib/server/renders/hosted'
import { spicy, sogni, SPICY_STILL, SPICY_VIDEO, SOGNI_VIDEO, type LiveConfig } from './live'

const settings = z.object({
  SPICYAPI_KEY: z.string().trim().min(1),
  SOGNI_API_KEY: z.string().trim().min(1),
  PEACH_RESULT_HOSTS: z.string().regex(/^[a-z0-9.-]+(,[a-z0-9.-]+)*$/),
  PEACH_BENCHMARK_USD: z.coerce.number().positive().finite(),
  PEACH_SWAP_RESERVE_USD: z.coerce.number().positive().finite(),
  PEACH_BENCHMARK_RENDER_ID: z.string().uuid(),
  PEACH_BENCHMARK_ROUTE: z.enum(['value', 'quality']).default('value'),
  PEACH_REVIEWED_MODELS: z.string().min(1),
})

export function liveBenchmark(db: SqlExecutor, storage: R2Storage, env: NodeJS.ProcessEnv): HostedGeneration {
  const parsed = settings.safeParse(env)
  if (!parsed.success) throw Error('Missing benchmark settings: ' + parsed.error.issues.map(i => i.path[0]).join(', '))
  const cfg = parsed.data
  const renderId = cfg.PEACH_BENCHMARK_RENDER_ID
  const approved = cfg.PEACH_REVIEWED_MODELS.split(',')
  if (![SPICY_STILL, SPICY_VIDEO, SOGNI_VIDEO].every(model => approved.includes(model))) throw Error('Endpoint review required')
  const config: LiveConfig = {
    storage, hosts: cfg.PEACH_RESULT_HOSTS.split(','),
    async authorize(key, usd) {
      await db.transaction(async tx => {
        await tx.query('select id from public.renders where id=$1 for update', [renderId])
        const held = await tx.query(
          `update public.provider_calls set authorized_usd=$3
           where render_id=$1 and idempotency_key=$2 and status='pending' and authorized_usd is null
           and (select coalesce(sum(coalesce(cost_usd, authorized_usd)),0) from public.provider_calls
           where render_id=$1) + $3::numeric + $4::numeric <= $5::numeric returning idempotency_key`,
          [renderId, key, usd, cfg.PEACH_SWAP_RESERVE_USD, cfg.PEACH_BENCHMARK_USD])
        if (!held.rows.length) throw Error('Benchmark budget or reservation rejected')
      })
    },
    async accepted(key, job) {
      const saved = await db.query(`update public.provider_calls set external_id=$3 where render_id=$1
        and idempotency_key=$2 and status='pending' and external_id is null returning external_id`, [renderId, key, job])
      if (!saved.rows.length) throw Error('Unrecorded provider submission')
    },
  }
  async function approval(reason: string, assetKey: string) {
    const created = await db.query<{ id: string }>(
      'insert into public.moderation_reviews(render_id,reason,scores) values ($1,$2,$3::jsonb) returning id',
      [renderId, reason, JSON.stringify({ assetKey })])
    for (let count = 0; count < 60; count++) {
      const result = await db.query<{ decision: string }>(
        "select decision from public.moderation_reviews where id=$1 and scores->>'assetKey'=$2",
        [created.rows[0].id, assetKey])
      const decision = result.rows[0]?.decision
      if (decision !== 'pending') return decision === 'approved'
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    return false
  }
  const backup = env.RUNPOD_ENDPOINT_SCENE && env.RUNPOD_API_KEY && approved.includes(fallbackModel)
    && env.RUNPOD_ENDPOINT_SCENE !== env.RUNPOD_ENDPOINT_ID && Number(env.PEACH_FALLBACK_RESERVE_USD) > 0
    ? fallback(config, storage, env.RUNPOD_API_KEY, env.RUNPOD_ENDPOINT_SCENE, Number(env.PEACH_FALLBACK_RESERVE_USD)) : undefined
  return {
    benchmark: { renderId, accepted: config.accepted }, loras: [],
    endpoints: [
      { provider: 'spicyapi', model: SPICY_STILL, task: 'still', tier: 'value', content_label: 'uncensored', verified: true },
      ...(cfg.PEACH_BENCHMARK_ROUTE === 'quality' ? [] : [
        { provider: 'spicyapi', model: SPICY_VIDEO, task: 'video', tier: 'value', content_label: 'uncensored', verified: true } as const,
      ]),
      { provider: 'sogni', model: SOGNI_VIDEO, task: 'video', tier: 'quality', content_label: 'uncensored', verified: true },
      ...(backup ? [{ provider: 'runpod', model: fallbackModel, task: 'video', tier: 'premium', content_label: 'uncensored', verified: true } as const] : []),
    ],
    adapters: { runpod: backup, spicyapi: spicy(config, cfg.SPICYAPI_KEY), sogni: sogni(config, cfg.SOGNI_API_KEY) },
    approve: key => approval('Approve benchmark first frame', key),
    async prepare(clips, take) {
      const root = 'renders/' + renderId + '/prepared/' + take + '/'
      if (clips.length !== 1 || !await approval('Approve normalized video and authored masks', clips[0])) {
        throw Error('Benchmark preparation not approved')
      }
      const metadataKey = root + 'metadata.json'
      const metadata = JSON.parse((await storage.getBuffer({ bucket: 'renders', key: metadataKey })).toString('utf8'))
      if (metadata.sourceKey !== clips[0]) throw Error('Prepared source mismatch')
      return { metadata, metadataKey, videoKey: root + 'video.mp4', maskKeys: [root + 'masks/actor_1.mp4'], audioKey: null }
    },
  }
}
