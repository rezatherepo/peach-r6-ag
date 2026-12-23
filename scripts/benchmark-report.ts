import postgres from 'postgres'
import { createPostgresExecutor } from '../lib/server/ledger'
import { benchmarkSummary } from '../lib/server/renders/benchmark'

async function main() {
  const ids = process.argv.slice(2)
  if (!ids.length) {
    const names = ['SPICYAPI_KEY', 'SOGNI_API_KEY', 'RUNPOD_API_KEY', 'RUNPOD_ENDPOINT_ID',
      'PEACH_STAGE', 'PEACH_BENCHMARK_CONSENT_ID', 'PEACH_BENCHMARK_RENDER_ID', 'PEACH_RESULT_HOSTS', 'PEACH_REVIEWED_MODELS',
      'PEACH_BENCHMARK_USD', 'PEACH_SWAP_RESERVE_USD', 'PEACH_QA_LIMITS', 'DATABASE_URL']
    const missing = names.filter(name => !process.env[name]?.trim())
    console.log(JSON.stringify({ mode: 'offline preflight', missing, mock: process.env.PIPELINE_MOCK === 'true' }))
    return
  }
  if (!process.env.DATABASE_URL) throw Error('Missing database configuration')
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
  try {
    console.log(JSON.stringify(await benchmarkSummary(createPostgresExecutor(sql), ids), null, 2))
  } finally { await sql.end() }
}
main().catch(() => { console.error('Cannot produce a verified benchmark report'); process.exitCode = 1 })
