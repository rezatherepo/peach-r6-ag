import postgres from 'postgres'
import { createPostgresExecutor } from '../lib/server/ledger'
import { benchmarkSummary } from '../lib/server/renders/benchmark'

async function main() {
  const ids = process.argv.slice(2)
  if (!ids.length) {
    const names = ['SPICYAPI_KEY',  'RUNPOD_API_KEY', 'RUNPOD_ENDPOINT_ID',
      'PEACH_STAGE', 'PEACH_BENCHMARK_CONSENT_ID', 'PEACH_BENCHMARK_RENDER_ID', 'PEACH_RESULT_HOSTS', 'PEACH_REVIEWED_MODELS',
      'PEACH_BENCHMARK_USD', 'PEACH_SWAP_RESERVE_USD', 'PEACH_QA_LIMITS', 'DATABASE_URL']
    const missing = names.filter(name => !process.env[name]?.trim())
    const display = (name: string) => {
      const value = process.env[name]?.trim()
      return value ? (/^[a-z0-9.,_/-]+$/i.test(value) ? value : '[invalid]') : null
    }
    console.log(JSON.stringify({ mode: 'offline preflight', missing, mock: process.env.PIPELINE_MOCK === 'true',
      PEACH_REVIEWED_MODELS: display('PEACH_REVIEWED_MODELS'), PEACH_RESULT_HOSTS: display('PEACH_RESULT_HOSTS'),
      route: display('PEACH_BENCHMARK_ROUTE'), ceilingUsd: Number(process.env.PEACH_BENCHMARK_USD),
      swapReserveUsd: Number(process.env.PEACH_SWAP_RESERVE_USD), providerCaps: 'unverified',
      qa: 'provisional, unvalidated', generationLimit: 10, generationUsd: 4, contingencyUsd: 0.50 }))

    return
  }
  if (!process.env.DATABASE_URL) throw Error('Missing database configuration')
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
  try {
    console.log(JSON.stringify(await benchmarkSummary(createPostgresExecutor(sql), ids), null, 2))
  } finally { await sql.end() }
}
main().catch(() => { console.error('Cannot produce a verified benchmark report'); process.exitCode = 1 })
