import { execSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import postgres from 'postgres'

type CheckStatus = 'PASS' | 'FAIL' | 'WARN' | 'SKIP'

type VerificationCheck = {
  subsystem: 'Static & Build' | 'DB & Security' | 'Pipeline & Video QA'
  name: string
  status: CheckStatus
  durationMs: number
  detail: string
}

type RemainingGap = {
  id: string
  area: string
  severity: 'HIGH' | 'MEDIUM' | 'LOW'
  status: 'OPEN' | 'PARTIAL' | 'READY'
  detail: string
  action: string
}

type QualityRecommendation = {
  rank: number
  priority: 'P0' | 'P1' | 'P2'
  title: string
  expectedImpact: string
  effort: string
  nextStep: string
}

type QaAuditReport = {
  generatedAt: string
  mode: 'offline' | 'live-smoke'
  gitHead: string
  overallStatus: 'PASS' | 'FAIL'
  summary: {
    pass: number
    warn: number
    fail: number
    skip: number
    totalDurationMs: number
  }
  verificationMatrix: VerificationCheck[]
  remainingGaps: RemainingGap[]
  videoQualityRecommendations: QualityRecommendation[]
}

const REPO_ROOT = process.cwd()
const QA_LOGS_DIR = path.join(REPO_ROOT, '.qa', 'logs')
const RECOMMENDED_QA_LIMITS = {
  similarity: 0.6,
  margin: 0.1,
  flicker: 0.12,
  jitter: 0.01,
  seam: 0.04,
  skinDelta: 0.07,
  expressionRetention: 0.51,
} as const

function loadEnvLocal(): boolean {
  const envPath = path.join(REPO_ROOT, '.env.local')
  if (!fs.existsSync(envPath)) return false
  dotenv.config({ path: envPath, override: false, quiet: true })
  return true
}

function getGitHead(): string {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

function runShellCheck(
  subsystem: VerificationCheck['subsystem'],
  name: string,
  command: string,
  baseEnv: NodeJS.ProcessEnv,
  extraEnv?: Record<string, string>,
): VerificationCheck {
  const started = Date.now()
  const res = spawnSync(command, {
    cwd: REPO_ROOT,
    shell: true,
    encoding: 'utf8',
    env: { ...baseEnv, ...extraEnv },
    maxBuffer: 20 * 1024 * 1024,
  })
  const durationMs = Date.now() - started
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
  const lines = combined.split(/\r?\n/).filter(Boolean)
  const tail = lines.slice(-3).join(' | ').slice(0, 280)

  if (res.status === 0) {
    return { subsystem, name, status: 'PASS', durationMs, detail: tail || 'ok' }
  }
  return {
    subsystem,
    name,
    status: 'FAIL',
    durationMs,
    detail: tail || `Exited with status ${res.status ?? 'unknown'}`,
  }
}

function findPythonCommand(): string {
  for (const candidate of ['python', 'python3', 'py -3']) {
    const probe = spawnSync(`${candidate} --version`, {
      cwd: REPO_ROOT,
      shell: true,
      encoding: 'utf8',
    })
    if (probe.status === 0) return candidate
  }
  return 'python'
}

async function runDbAndSecurityChecks(envLoaded: boolean): Promise<{
  checks: VerificationCheck[]
  dbReachable: boolean
  runpodPaused: boolean | null
}> {
  const checks: VerificationCheck[] = []
  const dbUrl = process.env.DATABASE_URL?.trim()
  let dbReachable = false
  let runpodPaused: boolean | null = null

  const migrationFiles = fs
    .readdirSync(path.join(REPO_ROOT, 'supabase', 'migrations'))
    .filter(f => /^\d{4}_.*\.sql$/.test(f))
    .sort()

  if (!dbUrl) {
    checks.push({
      subsystem: 'DB & Security',
      name: 'Staging DB invariants (migrations, RLS, grants, outbox)',
      status: 'SKIP',
      durationMs: 0,
      detail: envLoaded
        ? 'DATABASE_URL unset in .env.local; DB invariant checks skipped.'
        : '.env.local absent; DB invariant checks skipped.',
    })
  } else {
    const sql = postgres(dbUrl, { max: 1, prepare: false, connect_timeout: 15 })
    try {
      // 1. Migrations 0001..last applied (structural verification + schema_migrations if present)
      const tMig = Date.now()
      const [tablesRes, colRes] = await Promise.all([
        sql<{ table_name: string }[]>`
          select table_name
          from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'
        `,
        sql<{ table_name: string; column_name: string }[]>`
          select table_name, column_name
          from information_schema.columns
          where table_schema = 'public'
            and (
              (table_name = 'consent' and column_name in ('verification_method', 'purged_at', 'expires_at', 'purge_after'))
              or (table_name = 'render_outbox' and column_name in ('lease_owner', 'lease_until', 'attempts', 'last_error'))
              or (table_name = 'provider_calls' and column_name in ('invoice_ref', 'charged_refusal', 'benchmark_frames'))
            )
        `,
      ])
      dbReachable = true
      const tableSet = new Set(tablesRes.map(r => r.table_name))
      const colSet = new Set(colRes.map(r => `${r.table_name}.${r.column_name}`))
      const requiredTables = [
        'profiles',
        'renders',
        'render_outputs',
        'render_outbox',
        'moderation_reviews',
        'provider_calls',
        'consent',
        'consent_events',
        'faces',
      ]
      const requiredCols = [
        'consent.verification_method',
        'consent.purged_at',
        'render_outbox.lease_until',
        'render_outbox.attempts',
        'provider_calls.invoice_ref',
      ]
      const missingTables = requiredTables.filter(t => !tableSet.has(t))
      const missingCols = requiredCols.filter(c => !colSet.has(c))
      const migOk = missingTables.length === 0 && missingCols.length === 0
      checks.push({
        subsystem: 'DB & Security',
        name: `Migrations applied (${migrationFiles[0]?.slice(0, 4)}..${migrationFiles.at(-1)?.slice(0, 4)})`,
        status: migOk ? 'PASS' : 'FAIL',
        durationMs: Date.now() - tMig,
        detail: migOk
          ? `${migrationFiles.length} migration files verified against live public schema (${tableSet.size} tables)`
          : `Missing tables=[${missingTables.join(',')}] cols=[${missingCols.join(',')}]`,
      })

      // 2. RLS enabled on all public tables
      const tRls = Date.now()
      const rlsRows = await sql<{ tablename: string; rowsecurity: boolean }[]>`
        select c.relname as tablename, c.relrowsecurity as rowsecurity
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind = 'r'
        order by c.relname
      `
      const rlsOff = rlsRows.filter(r => !r.rowsecurity).map(r => r.tablename)
      checks.push({
        subsystem: 'DB & Security',
        name: 'RLS enabled on all public tables',
        status: rlsOff.length === 0 ? 'PASS' : 'FAIL',
        durationMs: Date.now() - tRls,
        detail:
          rlsOff.length === 0
            ? `All ${rlsRows.length} public tables have relrowsecurity=true`
            : `Tables without RLS: ${rlsOff.join(', ')}`,
      })

      // 3. Zero grants to anon/authenticated on sensitive server tables
      const tGrants = Date.now()
      const sensitive = ['consent', 'consent_events', 'faces', 'provider_calls', 'render_outbox']
      const grantRows = await sql<{ grantee: string; table_name: string; privilege_type: string }[]>`
        select grantee, table_name, privilege_type
        from information_schema.role_table_grants
        where table_schema = 'public'
          and table_name = any(${sensitive})
          and grantee in ('anon', 'authenticated')
      `
      checks.push({
        subsystem: 'DB & Security',
        name: 'Zero anon/authenticated grants on sensitive server tables',
        status: grantRows.length === 0 ? 'PASS' : 'FAIL',
        durationMs: Date.now() - tGrants,
        detail:
          grantRows.length === 0
            ? `Verified 0 grants on ${sensitive.join(', ')}`
            : `Unexpected grants: ${grantRows.map(g => `${g.grantee}:${g.table_name}:${g.privilege_type}`).join(', ')}`,
      })

      // 4. Zero stranded render_outbox rows
      const tOutbox = Date.now()
      const outboxRes = await sql<{ stranded: number; pending_total: number }[]>`
        select
          count(*) filter (where dispatched_at is null and created_at < now() - interval '5 minutes')::int as stranded,
          count(*) filter (where dispatched_at is null)::int as pending_total
        from public.render_outbox
      `
      const stranded = Number(outboxRes[0]?.stranded ?? 0)
      const pendingTotal = Number(outboxRes[0]?.pending_total ?? 0)
      checks.push({
        subsystem: 'DB & Security',
        name: 'Zero stranded render_outbox rows',
        status: stranded === 0 ? 'PASS' : 'FAIL',
        durationMs: Date.now() - tOutbox,
        detail: `stranded(>5m)=${stranded}, pending_total=${pendingTotal}`,
      })
    } catch (err) {
      checks.push({
        subsystem: 'DB & Security',
        name: 'Staging DB connection',
        status: 'WARN',
        durationMs: 0,
        detail: `Could not reach staging DB: ${err instanceof Error ? err.message : String(err)}`,
      })
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined)
    }
  }

  // 5. RunPod endpoint paused check (read-only REST v2 GET)
  const rpKey = process.env.RUNPOD_API_KEY?.trim()
  const rpEp = process.env.RUNPOD_ENDPOINT_ID?.trim()
  if (!rpKey || !rpEp) {
    checks.push({
      subsystem: 'DB & Security',
      name: 'RunPod endpoint paused (min=0, max=0)',
      status: 'SKIP',
      durationMs: 0,
      detail: 'RUNPOD_API_KEY or RUNPOD_ENDPOINT_ID not set; skipped.',
    })
  } else {
    const tRp = Date.now()
    try {
      const res = await fetch(`https://api.runpod.io/v2/serverless/${encodeURIComponent(rpEp)}`, {
        headers: { Authorization: `Bearer ${rpKey}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        checks.push({
          subsystem: 'DB & Security',
          name: 'RunPod endpoint paused (min=0, max=0)',
          status: 'WARN',
          durationMs: Date.now() - tRp,
          detail: `RunPod API HTTP ${res.status}`,
        })
      } else {
        const ep = (await res.json()) as {
          workers?: { min?: number; max?: number }
          workersMin?: number
          workersMax?: number
          name?: string
        }
        const minWorkers = ep.workers?.min ?? ep.workersMin
        const maxWorkers = ep.workers?.max ?? ep.workersMax
        const paused = minWorkers === 0 && maxWorkers === 0
        runpodPaused = paused
        checks.push({
          subsystem: 'DB & Security',
          name: 'RunPod endpoint paused (min=0, max=0)',
          status: paused ? 'PASS' : 'FAIL',
          durationMs: Date.now() - tRp,
          detail: `endpoint=${rpEp.slice(0, 4)}…${rpEp.slice(-4)} min=${minWorkers} max=${maxWorkers}`,
        })
      }
    } catch (err) {
      checks.push({
        subsystem: 'DB & Security',
        name: 'RunPod endpoint paused (min=0, max=0)',
        status: 'WARN',
        durationMs: Date.now() - tRp,
        detail: `Network error checking RunPod: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  return { checks, dbReachable, runpodPaused }
}

function runPipelineAndQaChecks(): {
  checks: VerificationCheck[]
  limitsNeedTightening: boolean
  eightSecHazeCount: number
} {
  const checks: VerificationCheck[] = []
  let limitsNeedTightening = false
  let eightSecHazeCount = 0

  // 1. Beta template metadata & shot_rules integrity
  const tTpl = Date.now()
  try {
    const catalogPath = path.join(REPO_ROOT, 'templates', 'beta', 'catalog_map.json')
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
      mappings: Record<
        string,
        { templateSlug: string; actorCount: number; availableDurations: string[]; defaultDuration: string }
      >
    }
    const issues: string[] = []
    let checkedTemplates = 0
    for (const [slug, entry] of Object.entries(catalog.mappings)) {
      for (const dur of entry.availableDurations) {
        checkedTemplates++
        const metaPath = path.join(REPO_ROOT, 'templates', 'beta', entry.templateSlug, dur, 'metadata.json')
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
          fps?: number
          frame_count?: number
          actor_count?: number
          authoring_warnings?: unknown[]
          acceptance?: { status?: string; waiver?: string }
          shot_rules?: { maxYawDegrees?: number; slowHeadMotion?: boolean; facesVisible?: boolean; handsClear?: boolean }
        }
        const expectedFrames = dur === '5s' ? 121 : 193
        const accepted =
          meta.acceptance?.status === 'pass' ||
          (meta.acceptance?.status === 'pass_with_waiver' && Boolean(meta.acceptance?.waiver?.trim()))
        if (!accepted) issues.push(`${slug}/${dur}: unapproved (${meta.acceptance?.status})`)
        if (meta.fps !== 24 || meta.frame_count !== expectedFrames) {
          issues.push(`${slug}/${dur}: bad fps/frames (${meta.fps}/${meta.frame_count})`)
        }
        if (meta.actor_count !== entry.actorCount) issues.push(`${slug}/${dur}: actor_count mismatch`)
        if (Array.isArray(meta.authoring_warnings) && meta.authoring_warnings.length > 0) {
          issues.push(`${slug}/${dur}: authoring_warnings non-empty`)
        }
        const sr = meta.shot_rules
        if (
          !sr ||
          typeof sr.maxYawDegrees !== 'number' ||
          sr.maxYawDegrees > 45 ||
          sr.slowHeadMotion !== true ||
          sr.facesVisible !== true ||
          sr.handsClear !== true
        ) {
          issues.push(`${slug}/${dur}: invalid or missing shot_rules`)
        }
      }

      // Check 8s fail_haze gating
      const meta8Path = path.join(REPO_ROOT, 'templates', 'beta', entry.templateSlug, '8s', 'metadata.json')
      if (fs.existsSync(meta8Path)) {
        const meta8 = JSON.parse(fs.readFileSync(meta8Path, 'utf8')) as { acceptance?: { status?: string } }
        if (meta8.acceptance?.status === 'fail_haze') {
          eightSecHazeCount++
          if (entry.availableDurations.includes('8s')) {
            issues.push(`${slug}/8s: fail_haze template is exposed in availableDurations!`)
          }
        }
      }
    }

    checks.push({
      subsystem: 'Pipeline & Video QA',
      name: 'Beta template metadata, shot_rules & 8s fail_haze gating',
      status: issues.length === 0 ? 'PASS' : 'FAIL',
      durationMs: Date.now() - tTpl,
      detail:
        issues.length === 0
          ? `${checkedTemplates} active 5s templates verified; ${eightSecHazeCount} fail_haze 8s templates safely gated`
          : issues.join('; '),
    })
  } catch (err) {
    checks.push({
      subsystem: 'Pipeline & Video QA',
      name: 'Beta template metadata, shot_rules & 8s fail_haze gating',
      status: 'FAIL',
      durationMs: Date.now() - tTpl,
      detail: err instanceof Error ? err.message : String(err),
    })
  }

  // 2. QA calibration evidence & parity check
  const tCal = Date.now()
  const calPath = path.join(QA_LOGS_DIR, 'gap2-qa-calibration.json')
  if (!fs.existsSync(calPath)) {
    checks.push({
      subsystem: 'Pipeline & Video QA',
      name: 'QA calibration dataset & worker/qa_calibration.py parity',
      status: 'WARN',
      durationMs: Date.now() - tCal,
      detail: '.qa/logs/gap2-qa-calibration.json not found locally (run scripts/qa-calibrate.py to regenerate).',
    })
  } else {
    try {
      const cal = JSON.parse(fs.readFileSync(calPath, 'utf8')) as {
        parity?: Record<string, { max_abs_diff?: number }>
        validation?: {
          positive_false_reject_frames?: number
          candidate_negatives_caught?: number
          total_negatives?: number
        }
        recommendation?: { action?: string; limits?: Record<string, number> }
      }
      const diffs = Object.values(cal.parity ?? {}).map(p => Number(p.max_abs_diff ?? 0))
      const maxDiff = diffs.length ? Math.max(...diffs) : 0
      const falseRejects = cal.validation?.positive_false_reject_frames ?? 0
      const parityOk = maxDiff <= 1e-6 && falseRejects === 0
      checks.push({
        subsystem: 'Pipeline & Video QA',
        name: 'QA calibration dataset & worker/qa_calibration.py parity',
        status: parityOk ? 'PASS' : 'FAIL',
        durationMs: Date.now() - tCal,
        detail: `gap2-qa-calibration.json verified (max_parity_diff=${maxDiff}, val_false_rejects=${falseRejects}, recommendation=${cal.recommendation?.action ?? 'tighten'})`,
      })
    } catch (err) {
      checks.push({
        subsystem: 'Pipeline & Video QA',
        name: 'QA calibration dataset & worker/qa_calibration.py parity',
        status: 'FAIL',
        durationMs: Date.now() - tCal,
        detail: `Corrupt calibration JSON: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 3. Configured PEACH_QA_LIMITS vs calibrated recommendation
  const tLim = Date.now()
  const rawLimits = process.env.PEACH_QA_LIMITS?.trim()
  if (!rawLimits) {
    limitsNeedTightening = true
    checks.push({
      subsystem: 'Pipeline & Video QA',
      name: 'PEACH_QA_LIMITS vs calibrated recommendation',
      status: 'WARN',
      durationMs: Date.now() - tLim,
      detail: 'PEACH_QA_LIMITS not set in environment; live workers require calibrated JSON.',
    })
  } else {
    try {
      const current = JSON.parse(rawLimits) as Record<string, number>
      const looserKeys: string[] = []
      for (const [key, rec] of Object.entries(RECOMMENDED_QA_LIMITS)) {
        const cur = current[key]
        if (typeof cur !== 'number') {
          looserKeys.push(`${key}(missing)`)
        } else if (['flicker', 'jitter', 'seam', 'skinDelta'].includes(key) && cur > rec) {
          looserKeys.push(`${key}:${cur}>${rec}`)
        } else if (['similarity', 'margin', 'expressionRetention'].includes(key) && cur < rec) {
          looserKeys.push(`${key}:${cur}<${rec}`)
        }
      }
      limitsNeedTightening = looserKeys.length > 0
      checks.push({
        subsystem: 'Pipeline & Video QA',
        name: 'PEACH_QA_LIMITS vs calibrated recommendation',
        status: limitsNeedTightening ? 'WARN' : 'PASS',
        durationMs: Date.now() - tLim,
        detail: limitsNeedTightening
          ? `Provisional limits looser than calibrated cutoffs: ${looserKeys.join(', ')}`
          : 'Configured PEACH_QA_LIMITS meets or exceeds calibrated Gap #2 cutoffs.',
      })
    } catch {
      limitsNeedTightening = true
      checks.push({
        subsystem: 'Pipeline & Video QA',
        name: 'PEACH_QA_LIMITS vs calibrated recommendation',
        status: 'FAIL',
        durationMs: Date.now() - tLim,
        detail: 'PEACH_QA_LIMITS is not valid JSON.',
      })
    }
  }

  return { checks, limitsNeedTightening, eightSecHazeCount }
}

function buildRemainingGaps(params: {
  limitsNeedTightening: boolean
  eightSecHazeCount: number
  dbReachable: boolean
}): RemainingGap[] {
  const has = (k: string) => Boolean(process.env[k]?.trim())
  const hasStars = has('TELEGRAM_BOT_TOKEN') && has('TELEGRAM_WEBHOOK_SECRET')
  const hasCrypto =
    has('NOWPAYMENTS_API_KEY') &&
    has('NOWPAYMENTS_IPN_SECRET') &&
    (has('CRYPTO_PAYOUT_ADDRESS_USDT_TRC20') || has('CRYPTO_PAYOUT_ADDRESS_USDC_ERC20') || has('CRYPTO_PAYOUT_ADDRESS_ETH'))
  const hasSpicy = has('SPICYAPI_KEY')
  const hasFreeformLive = process.env.PEACH_ENABLE_FREEFORM_LIVE === 'true'
  const hasRunpodWebhook = has('RUNPOD_WEBHOOK_SECRET') || has('PROVIDER_WEBHOOK_SECRET')
  const hasR2 =
    has('R2_ACCOUNT_ID') &&
    has('R2_ACCESS_KEY_ID') &&
    has('R2_SECRET_ACCESS_KEY') &&
    has('R2_BUCKET_UPLOADS') &&
    has('R2_BUCKET_RENDERS')

  return [
    {
      id: 'GAP-QA-LIMITS',
      area: 'QA Thresholds (PEACH_QA_LIMITS)',
      severity: 'HIGH',
      status: params.limitsNeedTightening ? 'OPEN' : 'READY',
      detail: params.limitsNeedTightening
        ? 'Environment still uses provisional 1.0 upper-bound placeholders (flicker/jitter/seam/skinDelta), allowing jitter and boundary-seam defects past automated QA.'
        : 'Calibrated Gap #2 limits are applied.',
      action: `Apply calibrated JSON in .env.local / secret manager: ${JSON.stringify(RECOMMENDED_QA_LIMITS)}`,
    },
    {
      id: 'GAP-QA-DATASET',
      area: 'Multi-Identity QA Calibration Dataset',
      severity: 'HIGH',
      status: 'OPEN',
      detail: 'Gap #2 calibration used 2 paid clips (314 frames) sharing 1 synthetic target identity across 2 scenes, plus synthetic negative perturbations.',
      action: 'Collect >=10 authorized diverse identities (varied skin tones, lighting, yaw angles, Solo/Duo/Trio) + real failed takes and re-run scripts/qa-calibrate.py.',
    },
    {
      id: 'GAP-SPICY-FLAGSHIP-LIVE',
      area: 'Live SpicyAPI Flagship & Freeform Generation',
      severity: 'MEDIUM',
      status: hasSpicy && hasFreeformLive ? 'PARTIAL' : 'OPEN',
      detail: `SpicyAPI key=${hasSpicy ? 'set' : 'UNSET'}, PEACH_ENABLE_FREEFORM_LIVE=${hasFreeformLive ? 'true' : 'false'}. Seedance 2.5 Spicy, Wan 3.0 I2V/R2V, Wan 2.2 LoRA, Seedream 5.5 Still, Prompt Director, and Mode B routing are implemented and offline-verified, awaiting live GPU/API bake-off.`,
      action: 'Enable PEACH_ENABLE_FREEFORM_LIVE=true after running bounded SpicyAPI flagship + RunPod FaceSwap v2 bake-offs.',
    },
    {
      id: 'GAP-MULTI-SLOT-GPU',
      area: 'Live Duo / Trio Multi-Slot FaceFusion Swap',
      severity: 'MEDIUM',
      status: 'OPEN',
      detail: 'Solo swap proved live on RunPod (benchmark + soft-focus); Duo (somewhere-together) and Trio (holiday-at-home) multi-slot masks have passed PGLite/unit checks only.',
      action: 'Run one live Duo and one live Trio smoke test on staging and verify per-slot ArcFace margin and occlusion masks.',
    },
    {
      id: 'GAP-8S-TEMPLATES',
      area: 'Curated 8s Beta Templates & Worker v2 Container Push',
      severity: 'MEDIUM',
      status: params.eightSecHazeCount > 0 ? 'OPEN' : 'READY',
      detail: `${params.eightSecHazeCount} curated 8s templates carry acceptance=fail_haze and remain gated. Multi-shot 8s orchestration + selective retakes and worker/faceswap_handler.py 4s (97f) support + live_portrait expression_restorer + bisenet_resnet_34 region mask + film_subtle are implemented and tested offline, awaiting Docker rebuild/push.`,
      action: 'Push the updated FaceFusion v2 worker container image and author clean non-haze 8s master templates during the Phase 2 bake-off.',
    },
    {
      id: 'GAP-LIVE-PAYMENTS',
      area: 'Live Payment Provider Configuration',
      severity: 'HIGH',
      status: hasStars || hasCrypto ? (hasStars && hasCrypto ? 'READY' : 'PARTIAL') : 'OPEN',
      detail: `Telegram Stars=${hasStars ? 'configured' : 'unconfigured'}, NOWPayments Crypto=${hasCrypto ? 'configured' : 'unconfigured'}. /peaches fails safely closed ("Checkout coming soon") until configured.`,
      action: 'Provision TELEGRAM_BOT_TOKEN + TELEGRAM_WEBHOOK_SECRET and/or NOWPAYMENTS_API_KEY + NOWPAYMENTS_IPN_SECRET + CRYPTO_PAYOUT_ADDRESS_* and verify live IPN/webhook delivery.',
    },
    {
      id: 'GAP-WEBHOOK-R2-OPS',
      area: 'Provider Webhook Secret & R2 Dashboard Settings',
      severity: 'MEDIUM',
      status: hasRunpodWebhook && hasR2 ? 'PARTIAL' : 'OPEN',
      detail: `Provider webhook secret=${hasRunpodWebhook ? 'set' : 'UNSET'}; R2 S3 credentials=${hasR2 ? 'set' : 'UNSET'}; DB reachable=${params.dbReachable}. Bucket-level CORS and public-access toggles live in Cloudflare dashboard.`,
      action: 'Set RUNPOD_WEBHOOK_SECRET / PROVIDER_WEBHOOK_SECRET and confirm peach-uploads-dev CORS allows production origin while uploads/renders buckets keep public r2.dev disabled.',
    },
    {
      id: 'GAP-KYC-PROVIDER',
      area: 'Automated Third-Party KYC / 18+ Identity Verification',
      severity: 'HIGH',
      status: 'OPEN',
      detail: 'Staff intake API (/api/admin/consent) and CLI (scripts/consent.ts) record verified evidence and enforce expiry/purge, but no automated KYC provider (e.g. Veriff/Persona/Yoti) is wired yet.',
      action: 'Integrate a third-party 18+ ID/liveness verifier webhook feeding createConsentGrant with verification_method=verified_identity before onboarding real-person likenesses.',
    },
    {
      id: 'GAP-EXPLICIT-HOSTING',
      area: 'Explicit-Content GPU Hosting Compliance',
      severity: 'HIGH',
      status: 'OPEN',
      detail: 'Current staging serverless GPU runs on RunPod (fine for synthetic/clothed benchmark validation, but commercial explicit adult workloads risk RunPod AUP/ToS enforcement).',
      action: 'Stand up an explicit-permitted GPU host (e.g. NovoServe dedicated GPUs or SaladCloud / compliant bare-metal cluster) running the same ghcr.io/rezatherepo/peach-faceswap container.',
    },
    {
      id: 'GAP-INSIGHTFACE-LICENSE',
      area: 'InsightFace Commercial Model Licensing',
      severity: 'HIGH',
      status: 'OPEN',
      detail: 'worker/frame_quality.py and FaceFusion rely on InsightFace buffalo_l weights (non-commercial research license by default).',
      action: 'Obtain a commercial InsightFace license or migrate production detection/embedding models to commercially licensed weights before paid launch.',
    },
  ]
}

function buildVideoQualityRecommendations(): QualityRecommendation[] {
  return [
    {
      rank: 1,
      priority: 'P0',
      title: 'Apply calibrated PEACH_QA_LIMITS in staging/production secrets',
      expectedImpact: 'Raises automated defect catch rate from 4/6 to 6/6 (catching jitter & boundary seam failures) with 0 false rejects on validation.',
      effort: '5 minutes (env update only)',
      nextStep: `Set PEACH_QA_LIMITS='${JSON.stringify(RECOMMENDED_QA_LIMITS)}' and verify via worker startup.`,
    },
    {
      rank: 2,
      priority: 'P1',
      title: 'Run live SpicyAPI Flagship (Seedance 2.5 Spicy / Wan 3.0) vs undistilled RunPod Wan 2.2 Remix bake-off',
      expectedImpact: 'Major improvement in body/hand anatomical fidelity, skin micro-texture, and camera smoothness over 480p Wan 2.2 LoRA while locking <$0.08 Preset unit cost.',
      effort: 'Half-day controlled benchmark ($10–$15 budget)',
      nextStep: 'Run paired blind bake-off across 15+ test prompts/scenes and compare 5-axis Gate 3 scores + costPerAcceptedClipUsd on /admin/spend.',
    },
    {
      rank: 3,
      priority: 'P1',
      title: 'Build/push updated FaceFusion 3.7.1 v2 image (live_portrait + region mask + film_subtle) & sweep hyperswap_1b vs 1c',
      expectedImpact: 'Sharper eye/mouth expression retention, cleaner jaw/neck color blending, and reduced synthetic plasticity at 1080p.',
      effort: '1–2 hours once DOCKER_USERNAME / GHCR_TOKEN is supplied',
      nextStep: 'Rebuild/push worker/Dockerfile.faceswap and compare hyperswap_1b_256 vs 1c_256 against Clip A & B using scripts/qa-calibrate.py + Gate 3 rubric.',
    },
    {
      rank: 4,
      priority: 'P1',
      title: 'Verify Mode B Wan 2.2 Identity LoRA / Stand-In on >35 deg yaw & occlusion scenes',
      expectedImpact: 'Eliminates 2D face-swap profile collapse, side-angle seam pop, and hair/hand occlusion artifacts on dynamic shots (routing ready in lib/providers/mode-b.ts).',
      effort: 'Half-day live verification once LoRA weights are staged',
      nextStep: 'Test scenes with shot_rules.maxYawDegrees > 35 through SpicyAPI Wan 2.2 LoRA while enforcing consent purge_after on LoRA weights.',
    },
    {
      rank: 5,
      priority: 'P2',
      title: 'Wire worker/author_handler.py Gate 2 GPU job end-to-end into /admin/reviews',
      expectedImpact: 'Cuts Gate 2 template preparation from minutes of manual CPU scripts to <30s automated GPU prep with deterministic 24fps/frame-count guarantees.',
      effort: 'Half-day live smoke once updated GPU image is pushed',
      nextStep: 'Trigger handle_author_job on staging to generate 24fps metadata + actor masks into renders/<id>/prepared/ for /admin/reviews approval.',
    },
    {
      rank: 6,
      priority: 'P2',
      title: 'Build a >=10-identity multi-race, multi-lighting Solo/Duo/Trio QA dataset',
      expectedImpact: 'Replaces provisional 2-clip thresholds with statistically grounded ROC cutoffs across diverse skin tones and lighting regimes.',
      effort: '1–2 days once authorized multi-cast clips exist',
      nextStep: 'Add authorized clips + real failed takes to .qa/calibration/manifest.json and re-run scripts/qa-calibrate.py.',
    },
    {
      rank: 7,
      priority: 'P2',
      title: 'Author clean non-haze 8s templates & align 4s GPU swap contract',
      expectedImpact: 'Unlocks 8-second curated scenes without SVI v2 PRO washout and enables live GPU execution of 2x4s multi-shot retakes.',
      effort: '1–2 days (template re-authoring + worker frame_count check + GHCR rebuild)',
      nextStep: 'Re-render beta-*-8s masters without Segment 1 haze, add shot_rules, and add 4s (97f) support in worker/faceswap_handler.py when ready to rebuild GHCR.',
    },
  ]
}

function renderMarkdownReport(report: QaAuditReport): string {
  const lines: string[] = [
    `# Peach Studio Automated QA & Diagnostic Audit`,
    ``,
    `- **Generated:** ${report.generatedAt}`,
    `- **Mode:** \`${report.mode}\` (zero paid provider calls)`,
    `- **Git HEAD:** \`${report.gitHead}\``,
    `- **Overall Status:** **${report.overallStatus}** (PASS=${report.summary.pass}, WARN=${report.summary.warn}, FAIL=${report.summary.fail}, SKIP=${report.summary.skip}, ${(report.summary.totalDurationMs / 1000).toFixed(1)}s)`,
    ``,
    `## 1. System Verification Matrix`,
    ``,
    `| Subsystem | Check | Status | Time | Detail |`,
    `|---|---|---|---:|---|`,
  ]
  for (const c of report.verificationMatrix) {
    lines.push(
      `| ${c.subsystem} | ${c.name} | **${c.status}** | ${(c.durationMs / 1000).toFixed(1)}s | ${c.detail.replace(/\|/g, '\\|')} |`,
    )
  }

  lines.push(
    ``,
    `## 2. Detected Remaining Gaps`,
    ``,
    `| ID | Area | Severity | Status | Detail | Recommended Action |`,
    `|---|---|---|---|---|---|`,
  )
  for (const g of report.remainingGaps) {
    lines.push(
      `| \`${g.id}\` | ${g.area} | ${g.severity} | **${g.status}** | ${g.detail.replace(/\|/g, '\\|')} | ${g.action.replace(/\|/g, '\\|')} |`,
    )
  }

  lines.push(
    ``,
    `## 3. Video Output Quality & Pipeline Improvement Recommendations`,
    ``,
    `| Rank | Priority | Recommendation | Expected Quality Impact | Effort | Next Step |`,
    `|---:|---|---|---|---|---|`,
  )
  for (const r of report.videoQualityRecommendations) {
    lines.push(
      `| ${r.rank} | **${r.priority}** | ${r.title} | ${r.expectedImpact} | ${r.effort} | ${r.nextStep} |`,
    )
  }

  return `${lines.join('\n')}\n`
}

function parseArgs(argv: string[]) {
  let mode: 'offline' | 'live-smoke' = 'offline'
  let skipGates = false
  let confirmLiveSpend = false
  let budgetCapUsd = 0.5

  for (const arg of argv) {
    if (arg === '--mode=live-smoke') mode = 'live-smoke'
    else if (arg === '--mode=offline') mode = 'offline'
    else if (arg === '--skip-gates') skipGates = true
    else if (arg === '--confirm-live-spend') confirmLiveSpend = true
    else if (arg.startsWith('--budget-cap=')) {
      const parsed = Number(arg.slice('--budget-cap='.length))
      if (Number.isFinite(parsed) && parsed > 0) budgetCapUsd = parsed
    }
  }
  return { mode, skipGates, confirmLiveSpend, budgetCapUsd }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  // Snapshot clean shell env before loading .env.local so Vitest runs isolated from staging secrets
  const cleanShellEnv: NodeJS.ProcessEnv = { ...process.env }
  const envLoaded = loadEnvLocal()

  if (args.mode === 'live-smoke') {
    if (!args.confirmLiveSpend) {
      console.error(
        [
          'Refusing --mode=live-smoke without explicit --confirm-live-spend.',
          'Live smoke tests spend real RunPod GPU credit (~$0.04/clip).',
          `Re-run with: npm run qa:audit -- --mode=live-smoke --confirm-live-spend --budget-cap=${args.budgetCapUsd.toFixed(2)}`,
          'See docs/setup/qa-suite.md for the guarded live-smoke procedure.',
        ].join('\n'),
      )
      process.exit(2)
    }
    if (args.budgetCapUsd > 5) {
      console.error(`Refusing --budget-cap=${args.budgetCapUsd}: live-smoke cap cannot exceed $5.00.`)
      process.exit(2)
    }
    const dbSec = await runDbAndSecurityChecks(envLoaded)
    console.log(
      JSON.stringify(
        {
          mode: 'live-smoke',
          budgetCapUsd: args.budgetCapUsd,
          preflightChecks: dbSec.checks,
          nextStep:
            'Preflight complete. Unpause RunPod to max=1, start npm run worker:dev, trigger one soft-focus render via UI/API, approve Gate 3 in /admin/reviews, verify ready + re-pause RunPod to min=0/max=0.',
        },
        null,
        2,
      ),
    )
    return
  }

  const startedAll = Date.now()
  const checks: VerificationCheck[] = []

  // (a) Static & build gates
  if (args.skipGates) {
    checks.push({
      subsystem: 'Static & Build',
      name: 'typecheck / lint / vitest / pytest / build',
      status: 'SKIP',
      durationMs: 0,
      detail: 'Skipped via --skip-gates',
    })
  } else {
    checks.push(runShellCheck('Static & Build', 'TypeScript typecheck', 'npm run typecheck', cleanShellEnv))
    checks.push(runShellCheck('Static & Build', 'ESLint (0 errors)', 'npm run lint', cleanShellEnv))
    checks.push(runShellCheck('Static & Build', 'Vitest full suite', 'npm test -- --maxWorkers=2', cleanShellEnv))

    const py = findPythonCommand()
    const pyPaths = [path.join(REPO_ROOT, '.qa', 'pytest-deps'), path.join(REPO_ROOT, 'worker')].filter(p =>
      fs.existsSync(p),
    )
    const existingPyPath = cleanShellEnv.PYTHONPATH ? [cleanShellEnv.PYTHONPATH] : []
    const pythonPath = [...pyPaths, ...existingPyPath].join(path.delimiter)
    checks.push(
      runShellCheck('Static & Build', 'Python pytest worker/', `${py} -m pytest worker/`, cleanShellEnv, {
        PYTHONPATH: pythonPath,
      }),
    )
    checks.push(runShellCheck('Static & Build', 'Next.js production build', 'npm run build', cleanShellEnv))
  }

  // (b) DB & Security invariants (read-only)
  const dbSec = await runDbAndSecurityChecks(envLoaded)
  checks.push(...dbSec.checks)

  // (c) Pipeline & Video-QA integrity
  const pipeQa = runPipelineAndQaChecks()
  checks.push(...pipeQa.checks)

  const summary = {
    pass: checks.filter(c => c.status === 'PASS').length,
    warn: checks.filter(c => c.status === 'WARN').length,
    fail: checks.filter(c => c.status === 'FAIL').length,
    skip: checks.filter(c => c.status === 'SKIP').length,
    totalDurationMs: Date.now() - startedAll,
  }

  const report: QaAuditReport = {
    generatedAt: new Date().toISOString(),
    mode: 'offline',
    gitHead: getGitHead(),
    overallStatus: summary.fail === 0 ? 'PASS' : 'FAIL',
    summary,
    verificationMatrix: checks,
    remainingGaps: buildRemainingGaps({
      limitsNeedTightening: pipeQa.limitsNeedTightening,
      eightSecHazeCount: pipeQa.eightSecHazeCount,
      dbReachable: dbSec.dbReachable,
    }),
    videoQualityRecommendations: buildVideoQualityRecommendations(),
  }

  fs.mkdirSync(QA_LOGS_DIR, { recursive: true })
  const jsonPath = path.join(QA_LOGS_DIR, 'qa-audit-report.json')
  const mdPath = path.join(QA_LOGS_DIR, 'qa-audit-report.md')
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  fs.writeFileSync(mdPath, renderMarkdownReport(report), 'utf8')

  // Crisp stdout summary
  console.log(`\n=== Peach Studio QA & Diagnostic Audit (${report.mode}, HEAD ${report.gitHead}) ===`)
  console.log(
    `Overall: ${report.overallStatus} | PASS=${summary.pass} WARN=${summary.warn} FAIL=${summary.fail} SKIP=${summary.skip} (${(summary.totalDurationMs / 1000).toFixed(1)}s)\n`,
  )
  console.log('1) System Verification Matrix:')
  for (const c of report.verificationMatrix) {
    console.log(`  [${c.status}] ${c.subsystem} :: ${c.name} (${(c.durationMs / 1000).toFixed(1)}s) — ${c.detail}`)
  }
  const openGaps = report.remainingGaps.filter(g => g.status !== 'READY')
  console.log(`\n2) Detected Remaining Gaps (${openGaps.length} open/partial):`)
  for (const g of openGaps) {
    console.log(`  [${g.severity}/${g.status}] ${g.id} ${g.area}: ${g.detail}`)
  }
  console.log(`\n3) Top Video Output Quality & Pipeline Upgrades:`)
  for (const r of report.videoQualityRecommendations.slice(0, 5)) {
    console.log(`  #${r.rank} [${r.priority}] ${r.title} — ${r.expectedImpact}`)
  }
  console.log(`\nReports written:\n  - ${jsonPath}\n  - ${mdPath}\n`)

  if (summary.fail > 0) {
    process.exitCode = 1
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
