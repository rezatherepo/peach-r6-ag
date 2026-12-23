import postgres from 'postgres'
import { z } from 'zod'
import { createPostgresExecutor } from '../lib/server/ledger'
import { stageBenchmark } from '../lib/server/renders/stage'

async function main() {
  if (process.env.PEACH_STAGE !== 'staging' || !process.env.DATABASE_URL ||
    process.argv[2] !== '--enqueue' || process.env.PIPELINE_MOCK === 'true') throw Error('Staging only')
  const id = z.string().uuid().parse(process.env.PEACH_BENCHMARK_RENDER_ID)
  const grant = z.string().uuid().parse(process.env.PEACH_BENCHMARK_CONSENT_ID)
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
  try { await stageBenchmark(createPostgresExecutor(sql), id, grant) }
  finally { await sql.end() }
}
main().catch(() => { console.error('Staging failed. Check environment, grant and existing job.'); process.exitCode = 1 })
