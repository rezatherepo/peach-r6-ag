import postgres from 'postgres'
import { createPostgresExecutor } from '../lib/server/ledger'
import { submitQualityReview } from '../lib/server/renders/review'

function usage(): string {
  return [
    'Usage: node --env-file=.env.local --conditions=react-server --import tsx scripts/review.ts \\',
    '  --render-id <uuid> --character N --motion N --temporal N --scene N --lighting N \\',
    '  --decision approved|rejected [--reviewer <profile-uuid>] [--notes "..."]',
  ].join('\n')
}

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--help' || token === '-h') {
      flags.help = true
      continue
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1)
      } else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (next === undefined || next.startsWith('--')) {
          flags[key] = true
        } else {
          flags[key] = next
          i++
        }
      }
    }
  }
  return flags
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key]
  return typeof val === 'string' ? val : undefined
}

async function main() {
  const flags = parseFlags(process.argv.slice(2))
  if (flags.help || Object.keys(flags).length === 0) {
    console.log(usage())
    return
  }

  const dbUrl = process.env.DATABASE_URL?.trim()
  if (!dbUrl) throw new Error('DATABASE_URL is required')

  const sql = postgres(dbUrl, { max: 1, prepare: false })
  try {
    const result = await submitQualityReview(createPostgresExecutor(sql), {
      renderId: strFlag(flags, 'render-id'),
      character: strFlag(flags, 'character'),
      motion: strFlag(flags, 'motion'),
      temporal: strFlag(flags, 'temporal'),
      scene: strFlag(flags, 'scene'),
      lighting: strFlag(flags, 'lighting'),
      decision: strFlag(flags, 'decision'),
      reviewerId: strFlag(flags, 'reviewer'),
      notes: strFlag(flags, 'notes'),
    })
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await sql.end()
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : 'Review submission failed')
  process.exitCode = 1
})
