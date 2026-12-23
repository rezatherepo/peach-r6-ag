import 'dotenv/config'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.local', override: false })

import { BENCHMARK_APPROVAL_TIMEOUT_MS, liveBenchmark } from '@/lib/server/providers/benchmark'
import { getR2Storage } from '@/lib/storage/r2'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { createDefaultSwapProvider } from '@/lib/server/providers/swap'
import { ensureQueues, getBoss, QUEUES, registerSchedules, stopBoss } from '@/lib/server/queue'
import { processNotifySend, runConsentPurgeCron, runLedgerExpire, runReconcileDaily, runRenderReaper } from '@/lib/server/renders/crons'
import { configuredReview } from '@/lib/server/renders/quality'
import { drainRenderOutbox, orchestrateRender } from '@/lib/server/renders/orchestrator'

async function main() {
  const executor = createPostgresExecutor()
  const boss = await getBoss()
  await ensureQueues(boss)
  await registerSchedules(boss)

  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 2))
  const provider = createDefaultSwapProvider()
  const benchmarkId = process.env.PEACH_BENCHMARK_RENDER_ID
  if (benchmarkId && process.env.PEACH_STAGE !== 'staging') throw Error('Benchmark is staging only')
  if (benchmarkId && (provider.name !== 'runpod' || !process.env.RUNPOD_API_KEY)) throw Error('Benchmark needs live swap')
  const benchmark = benchmarkId ? liveBenchmark(executor, getR2Storage(), process.env) : undefined
  const calibration = process.env.PEACH_QA_LIMITS
  if (provider.name !== 'mock' && !calibration) throw Error('Missing QA calibration')
  console.log(`[worker] started (provider=${provider.name}, concurrency=${concurrency})`)

  await boss.work<{ renderId: string }>(
    QUEUES.RENDER_ORCHESTRATE,
    { batchSize: concurrency },
    async jobs => {
      for (const job of jobs) {
        const renderId = job.data?.renderId
        if (!renderId) continue
        console.log(`[worker] orchestrating render=${renderId}`)
        const res = await orchestrateRender({
          executor,
          renderId,
          provider,
          hosted: benchmarkId === renderId ? benchmark : undefined,
          review: provider.name !== 'mock' && calibration
            ? configuredReview(executor, renderId, calibration, BENCHMARK_APPROVAL_TIMEOUT_MS.qualityReview)
            : undefined,
          pollIntervalMs: Math.max(100, Number(process.env.PIPELINE_MOCK_MS ?? 10000) / 8),
        })
        console.log(`[worker] render=${renderId} -> ${res.status}`)
      }
    },
  )

  await boss.work<Record<string, unknown>>(QUEUES.NOTIFY_SEND, async jobs => {
    for (const job of jobs) {
      await processNotifySend(job.data ?? {})
    }
  })

  await boss.work(QUEUES.RENDER_REAPER, async () => {
    const res = await runRenderReaper(executor)
    if (res.reaped > 0) console.log(`[worker] reaper failed+refunded ${res.reaped} render(s)`)
  })

  await boss.work(QUEUES.LEDGER_EXPIRE, async () => {
    const res = await runLedgerExpire(executor)
    console.log(`[worker] ledger.expire:`, JSON.stringify(res))
  })

  await boss.work(QUEUES.CONSENT_PURGE, async () => {
    const res = await runConsentPurgeCron(executor)
    console.log(`[worker] consent.purge:`, JSON.stringify(res))
  })

  await boss.work(QUEUES.RECONCILE_DAILY, async () => {
    const res = await runReconcileDaily(executor)
    console.log(`[worker] reconcile.daily:`, JSON.stringify(res))
  })

  // Drain transactional outbox every 1 second so POST /api/renders jobs dispatch immediately
  let stopping = false
  let draining = false
  const outboxTimer = setInterval(async () => {
    if (stopping || draining) return
    draining = true
    try {
      const n = await drainRenderOutbox(executor, boss)
      if (n > 0) console.log(`[worker] drained ${n} outbox job(s)`)
    } catch (err) {
      console.error('[worker] outbox drain error:', err)
    } finally {
      draining = false
    }
  }, 1000)

  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    clearInterval(outboxTimer)
    console.log(`[worker] ${signal} received, shutting down...`)
    await stopBoss()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch(err => {
  console.error('[worker] fatal:', err)
  process.exit(1)
})
