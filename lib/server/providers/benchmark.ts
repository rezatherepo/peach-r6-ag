import { z } from 'zod'
import type { SqlExecutor } from '@/lib/server/ledger'
import type { R2Storage } from '@/lib/storage/r2'
import type { HostedGeneration } from '@/lib/server/renders/hosted'
import { spicy, SPICY_STILL, SPICY_VIDEO, type LiveConfig } from './live'

const settings = z.object({
  SPICYAPI_KEY: z.string().trim().min(1),
  PEACH_RESULT_HOSTS: z.string().regex(/^[a-z0-9.-]+(,[a-z0-9.-]+)*$/),
  PEACH_BENCHMARK_USD: z.coerce.number().positive().max(5),
  PEACH_SWAP_RESERVE_USD: z.coerce.number().positive().max(0.50),
  PEACH_BENCHMARK_RENDER_ID: z.string().uuid(),
  PEACH_BENCHMARK_ROUTE: z.literal('value').default('value'),
  PEACH_REVIEWED_MODELS: z.string().min(1),
  PEACH_BENCHMARK_PRIOR_CALLS: z.coerce.number().int().min(0).max(10).default(0),
  PEACH_BENCHMARK_PRIOR_USD: z.coerce.number().min(0).max(4).default(0),
})

export const BENCHMARK_APPROVAL_TIMEOUT_MS = {
  firstFrame: 180_000,
  preparedTemplate: 600_000,
  qualityReview: 300_000,
} as const

export function liveBenchmark(db: SqlExecutor, storage: R2Storage, env: NodeJS.ProcessEnv): HostedGeneration {
  const parsed = settings.safeParse(env)
  if (!parsed.success) throw Error('Missing benchmark settings: ' + parsed.error.issues.map(i => i.path[0]).join(', '))
  const cfg = parsed.data
  const renderId = cfg.PEACH_BENCHMARK_RENDER_ID
  const approved = cfg.PEACH_REVIEWED_MODELS.split(',')
  if (![SPICY_STILL, SPICY_VIDEO].every(model => approved.includes(model))) throw Error('Endpoint review required')
  const config: LiveConfig = {
    storage, hosts: cfg.PEACH_RESULT_HOSTS.split(','),
    async authorize(key, usd) {
      if (usd > 0.50) throw Error('Benchmark budget rejects calls above $0.50')
      await db.transaction(async tx => {
        await tx.query('select id from public.renders where id=$1 for update', [renderId])
        // Serialize authorizations per trial, including calls still awaiting settlement.
        const held = await tx.query(
          `update public.provider_calls set authorized_usd=$3
           where render_id=$1 and idempotency_key=$2 and status='pending' and authorized_usd is null
           and provider='spicyapi' and $3::numeric >= 0
           and (select count(*) from public.provider_calls where render_id=$1
             and provider='spicyapi' and authorized_usd is not null) + $6::int < 10
           and (select coalesce(sum(coalesce(cost_usd,authorized_usd)),0) from public.provider_calls
             where render_id=$1 and provider='spicyapi') + $3::numeric
             + $7::numeric <= least(4::numeric, $5::numeric - $4::numeric - 0.50) returning idempotency_key`,
          [renderId, key, usd, cfg.PEACH_SWAP_RESERVE_USD, cfg.PEACH_BENCHMARK_USD,
            cfg.PEACH_BENCHMARK_PRIOR_CALLS, cfg.PEACH_BENCHMARK_PRIOR_USD])
        if (!held.rows.length) throw Error('Benchmark budget or reservation rejected')
      })
    },
    async accepted(key, job) {
      const saved = await db.query(`update public.provider_calls set external_id=$3 where render_id=$1
        and idempotency_key=$2 and status='pending' and external_id is null returning external_id`, [renderId, key, job])
      if (!saved.rows.length) throw Error('Unrecorded provider submission')
    },
  }
  async function approval(reason: string, assetKey: string, waitMs: number) {
    const created = await db.query<{ id: string }>(
      'insert into public.moderation_reviews(render_id,reason,scores) values ($1,$2,($3::text)::jsonb) returning id',
      [renderId, reason, JSON.stringify({ assetKey })])
    const deadline = Date.now() + waitMs
    while (true) {
      const result = await db.query<{ decision: string }>(
        "select decision from public.moderation_reviews where id=$1 and scores->>'assetKey'=$2",
        [created.rows[0].id, assetKey])
      const decision = result.rows[0]?.decision
      if (decision !== 'pending') return decision === 'approved'
      if (Date.now() >= deadline) return false
      await new Promise(resolve => setTimeout(resolve, Math.min(2000, Math.max(0, deadline - Date.now()))))
    }
  }
  return {
    benchmark: { renderId, accepted: config.accepted }, loras: [],
    endpoints: [
      { provider: 'spicyapi', model: SPICY_STILL, task: 'still', tier: 'value', content_label: 'uncensored', verified: true },
      { provider: 'spicyapi', model: SPICY_VIDEO, task: 'video', tier: 'value', content_label: 'uncensored', verified: true },
    ],
    adapters: { spicyapi: spicy(config, cfg.SPICYAPI_KEY) },
    approve: key => approval('Approve benchmark first frame', key, BENCHMARK_APPROVAL_TIMEOUT_MS.firstFrame),
    async prepare(clips, take) {
      const root = 'renders/' + renderId + '/prepared/' + take + '/'
      if (clips.length !== 1 || !await approval('Approve normalized video and authored masks', clips[0], BENCHMARK_APPROVAL_TIMEOUT_MS.preparedTemplate)) {
        throw Error('Benchmark preparation not approved')
      }
      const metadataKey = root + 'metadata.json'
      const metadata = JSON.parse((await storage.getBuffer({ bucket: 'renders', key: metadataKey })).toString('utf8'))
      if (metadata.width !== 480 || metadata.height !== 854) throw Error('Expected 480x854 benchmark')
      if (metadata.sourceKey !== clips[0]) throw Error('Prepared source mismatch')
      return { metadata, metadataKey, videoKey: root + 'video.mp4', maskKeys: [root + 'masks/actor_1.mp4'], audioKey: null }
    },
  }
}
