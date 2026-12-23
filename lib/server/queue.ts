import { PgBoss } from 'pg-boss'
import { getPollBudget } from '@/lib/server/providers/swap'

export const QUEUES = {
  RENDER_ORCHESTRATE: 'render.orchestrate',
  PHOTO_PROCESS: 'photo.process',
  NOTIFY_SEND: 'notify.send',
  LEDGER_EXPIRE: 'ledger.expire',
  CONSENT_PURGE: 'consent.purge',
  RENDER_REAPER: 'render.reaper',
  RECONCILE_DAILY: 'reconcile.daily',
  DEAD_LETTER: 'render.dead_letter',
} as const

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES]

export const PLAN_PRIORITY: Record<string, number> = {
  pro: 30,
  studio: 20,
  starter: 10,
  free: 0,
}

export function priorityForPlan(plan: string | null | undefined): number {
  const key = (plan ?? 'free').trim().toLowerCase()
  return PLAN_PRIORITY[key] ?? 0
}

export const PLAN_CONCURRENCY_CAP: Record<string, number> = {
  pro: 3,
  studio: 2,
  starter: 1,
  free: 1,
}

export function concurrencyCapForPlan(plan: string | null | undefined): number {
  const key = (plan ?? 'free').trim().toLowerCase()
  return PLAN_CONCURRENCY_CAP[key] ?? 1
}

export function resolveWorkerDatabaseUrl(): string {
  const url = process.env.WORKER_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim()
  if (!url) {
    throw new Error('DATABASE_URL (or WORKER_DATABASE_URL) is required for pg-boss queue.')
  }
  return url
}

let cachedBoss: PgBoss | null = null
let startingBoss: Promise<PgBoss> | null = null

export async function getBoss(options?: { connectionString?: string }): Promise<PgBoss> {
  if (cachedBoss) return cachedBoss
  if (startingBoss) return startingBoss

  const connectionString = options?.connectionString ?? resolveWorkerDatabaseUrl()
  const isLocal = connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
  // Strip sslmode from query string so pg-connection-string does not override
  // our explicit `ssl: { rejectUnauthorized: false }` for Supabase's pooler CA.
  let sanitizedUrl = connectionString
  if (!isLocal) {
    try {
      const parsed = new URL(connectionString)
      parsed.searchParams.delete('sslmode')
      sanitizedUrl = parsed.toString()
    } catch {
      sanitizedUrl = connectionString
    }
  }
  startingBoss = (async () => {
    const maxAttempts = 3
    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const boss = new PgBoss({
        connectionString: sanitizedUrl,
        max: 3,
        connectionTimeoutMillis: 30_000,
        notifyHeartbeatIntervalMs: 15_000,
        notifyHeartbeatTimeoutMs: 10_000,
        ssl: isLocal ? false : { rejectUnauthorized: false },
      })
      boss.on('error', err => {
        console.error('[pg-boss] error:', err)
      })
      try {
        await boss.start()
        cachedBoss = boss
        return boss
      } catch (err) {
        lastError = err
        await boss.stop({ graceful: false }).catch(() => undefined)
        if (attempt < maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, attempt * 2_000))
        }
      }
    }
    throw lastError
  })()

  try {
    return await startingBoss
  } finally {
    startingBoss = null
  }
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  const runpodBudget = getPollBudget('runpod')
  const renderExpireSeconds = Math.max(1320, runpodBudget.totalTimeoutSeconds + 120)
  const queueDefs: Array<{ name: string; retryLimit: number; retryDelay: number; retryBackoff: boolean; expireInSeconds?: number; deadLetter?: string }> = [
    { name: QUEUES.DEAD_LETTER, retryLimit: 0, retryDelay: 0, retryBackoff: false },
    { name: QUEUES.RENDER_ORCHESTRATE, retryLimit: 3, retryDelay: 5, retryBackoff: true, expireInSeconds: renderExpireSeconds, deadLetter: QUEUES.DEAD_LETTER },
    { name: QUEUES.PHOTO_PROCESS, retryLimit: 2, retryDelay: 5, retryBackoff: true, deadLetter: QUEUES.DEAD_LETTER },
    { name: QUEUES.NOTIFY_SEND, retryLimit: 3, retryDelay: 10, retryBackoff: true, deadLetter: QUEUES.DEAD_LETTER },
    { name: QUEUES.LEDGER_EXPIRE, retryLimit: 2, retryDelay: 30, retryBackoff: false },
    { name: QUEUES.CONSENT_PURGE, retryLimit: 2, retryDelay: 30, retryBackoff: false },
    { name: QUEUES.RENDER_REAPER, retryLimit: 2, retryDelay: 15, retryBackoff: false },
    { name: QUEUES.RECONCILE_DAILY, retryLimit: 2, retryDelay: 60, retryBackoff: false },
  ]
  for (const def of queueDefs) {
    await boss.createQueue(def.name, {
      retryLimit: def.retryLimit,
      retryDelay: def.retryDelay,
      retryBackoff: def.retryBackoff,
      ...(def.expireInSeconds ? { expireInSeconds: def.expireInSeconds } : {}),
      ...(def.deadLetter ? { deadLetter: def.deadLetter } : {}),
    })
  }
  // createQueue leaves an existing queue's old expiry in place.
  await boss.updateQueue(QUEUES.RENDER_ORCHESTRATE, { expireInSeconds: renderExpireSeconds })
}

export async function registerSchedules(boss: PgBoss): Promise<void> {
  await boss.schedule(QUEUES.RENDER_REAPER, '* * * * *', {})
  await boss.schedule(QUEUES.LEDGER_EXPIRE, '0 * * * *', {})
  await boss.schedule(QUEUES.CONSENT_PURGE, '15 * * * *', {})
  await boss.schedule(QUEUES.RECONCILE_DAILY, '0 3 * * *', {})
}

export async function stopBoss(): Promise<void> {
  if (cachedBoss) {
    const instance = cachedBoss
    cachedBoss = null
    await instance.stop({ graceful: true })
  }
}
