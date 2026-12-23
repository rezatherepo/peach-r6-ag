import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import {
  createConsentGrant,
  getConsentGrant,
  getConsentSummaryReport,
  listConsentGrants,
  revokeConsentGrant,
  runConsentPurge,
  updateConsentGrant,
} from '../lib/server/consent-api'
import { createPostgresExecutor } from '../lib/server/ledger'

function usage(): string {
  return [
    'Usage: node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts <command> [options]',
    '',
    'Commands:',
    '  list [--status all|active|expired|revoked|pending_purge|purged] [--photo <uuid>] [--scene <id|slug>] [--method verified_identity|owner_attested_synthetic|legacy] [--limit N] [--offset N]',
    '  get <consentId>',
    '  create (--json <file> | --photo <uuid> --scene <id|slug> --slot <reference_1..3> --owner-ref <str> --evidence-ref <str> --method <verified_identity|owner_attested_synthetic> --owner-18 <iso> --requester-18 <iso> --likeness <iso> [--explicit <iso>] [--benchmark <iso>] [--expires <iso>] [--purge-after <iso>] [--requester <uuid>] [--reason <str>]) [--actor <str>]',
    '  update <consentId> (--json <file> | [--owner-ref <str>] [--evidence-ref <str>] [--method <str>] [--explicit <iso|null>] [--benchmark <iso|null>] [--expires <iso>] [--purge-after <iso>] [--reason <str>]) [--actor <str>]',
    '  revoke <consentId> --reason <str> [--actor <str>]',
    '  purge [--dry-run] [--limit N] [--actor <str>]',
    '  report',
  ].join('\n')
}

type ParsedArgs = {
  positionals: string[]
  flags: Record<string, string | boolean>
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = []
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
      continue
    }
    positionals.push(token)
  }
  return { positionals, flags }
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key]
  return typeof value === 'string' ? value : undefined
}

function nullableIsoFlag(flags: Record<string, string | boolean>, key: string): string | null | undefined {
  const value = flags[key]
  if (value === undefined || typeof value === 'boolean') return undefined
  if (value.trim().toLowerCase() === 'null' || value.trim() === '') return null
  return value
}

function resolveActor(flags: Record<string, string | boolean>): string {
  const explicit = strFlag(flags, 'actor')?.trim()
  if (explicit) return explicit
  const user = (process.env.USERNAME || process.env.USER || 'operator').replace(/[^a-zA-Z0-9._-]/g, '_')
  return `cli:consent:${user}`
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2))
  const cmd = positionals[0]
  if (!cmd || flags.help) {
    console.log(usage())
    return
  }

  const dbUrl = process.env.DATABASE_URL?.trim()
  if (!dbUrl) {
    throw new Error('DATABASE_URL is required')
  }

  const sql = postgres(dbUrl, { max: 1, prepare: false })
  const executor = createPostgresExecutor(sql)
  const actor = resolveActor(flags)

  try {
    if (cmd === 'list') {
      const res = await listConsentGrants({
        executor,
        query: {
          photoId: strFlag(flags, 'photo'),
          sceneId: strFlag(flags, 'scene'),
          status: strFlag(flags, 'status') ?? 'all',
          verificationMethod: strFlag(flags, 'method'),
          limit: strFlag(flags, 'limit'),
          offset: strFlag(flags, 'offset'),
        },
      })
      if (res.status !== 200) {
        console.error(JSON.stringify({ status: res.status, code: res.code, error: res.error }, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(res.data, null, 2))
      return
    }

    if (cmd === 'get') {
      const id = positionals[1]
      if (!id) throw new Error('get requires <consentId>')
      const res = await getConsentGrant({ executor, consentId: id })
      if (res.status !== 200) {
        console.error(JSON.stringify({ status: res.status, code: res.code, error: res.error }, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(res.data, null, 2))
      return
    }

    if (cmd === 'create') {
      const jsonPath = strFlag(flags, 'json')
      const body: Record<string, unknown> = jsonPath
        ? (JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>)
        : {
            photoId: strFlag(flags, 'photo'),
            sceneId: strFlag(flags, 'scene'),
            slot: strFlag(flags, 'slot'),
            requesterUserId: strFlag(flags, 'requester'),
            ownerRef: strFlag(flags, 'owner-ref'),
            evidenceRef: strFlag(flags, 'evidence-ref'),
            verificationMethod: strFlag(flags, 'method'),
            owner18VerifiedAt: strFlag(flags, 'owner-18'),
            requester18VerifiedAt: strFlag(flags, 'requester-18'),
            likenessGrantedAt: strFlag(flags, 'likeness'),
            explicitGrantedAt: nullableIsoFlag(flags, 'explicit'),
            benchmarkGrantedAt: nullableIsoFlag(flags, 'benchmark'),
            expiresAt: strFlag(flags, 'expires'),
            purgeAfter: strFlag(flags, 'purge-after'),
            reason: strFlag(flags, 'reason'),
          }
      for (const k of Object.keys(body)) {
        if (body[k] === undefined) delete body[k]
      }
      const res = await createConsentGrant({
        executor,
        actor,
        route: 'cli:consent:create',
        body,
      })
      if (res.status !== 201) {
        console.error(JSON.stringify({ status: res.status, code: res.code, error: res.error }, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(res.data, null, 2))
      return
    }

    if (cmd === 'update') {
      const id = positionals[1]
      if (!id) throw new Error('update requires <consentId>')
      const jsonPath = strFlag(flags, 'json')
      const body: Record<string, unknown> = jsonPath
        ? (JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>)
        : {
            ownerRef: strFlag(flags, 'owner-ref'),
            evidenceRef: strFlag(flags, 'evidence-ref'),
            verificationMethod: strFlag(flags, 'method'),
            explicitGrantedAt: nullableIsoFlag(flags, 'explicit'),
            benchmarkGrantedAt: nullableIsoFlag(flags, 'benchmark'),
            expiresAt: strFlag(flags, 'expires'),
            purgeAfter: strFlag(flags, 'purge-after'),
            reason: strFlag(flags, 'reason'),
          }
      for (const k of Object.keys(body)) {
        if (body[k] === undefined) delete body[k]
      }
      const res = await updateConsentGrant({
        executor,
        actor,
        route: 'cli:consent:update',
        consentId: id,
        body,
      })
      if (res.status !== 200) {
        console.error(JSON.stringify({ status: res.status, code: res.code, error: res.error }, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(res.data, null, 2))
      return
    }

    if (cmd === 'revoke') {
      const id = positionals[1]
      if (!id) throw new Error('revoke requires <consentId>')
      const reason = strFlag(flags, 'reason')
      const res = await revokeConsentGrant({
        executor,
        actor,
        route: 'cli:consent:revoke',
        consentId: id,
        body: { reason },
      })
      if (res.status !== 200) {
        console.error(JSON.stringify({ status: res.status, code: res.code, error: res.error }, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(res.data, null, 2))
      return
    }

    if (cmd === 'purge') {
      const dryRun = Boolean(flags['dry-run'])
      const rawLimit = strFlag(flags, 'limit')
      const limit = rawLimit ? Number(rawLimit) : undefined
      const report = await runConsentPurge(executor, {
        actor,
        route: 'cli:consent:purge',
        dryRun,
        limit: Number.isFinite(limit) ? limit : undefined,
      })
      console.log(JSON.stringify(report, null, 2))
      return
    }

    if (cmd === 'report') {
      const summary = await getConsentSummaryReport({ executor })
      console.log(JSON.stringify(summary, null, 2))
      return
    }

    console.error(`Unknown command: ${cmd}\n\n${usage()}`)
    process.exitCode = 1
  } finally {
    await sql.end()
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : 'Consent CLI failed')
  process.exitCode = 1
})
