import 'server-only'

import { z } from 'zod'
import type { SqlExecutor, SqlQueryClient } from '@/lib/server/ledger'
import { ACTIVE_RENDER_STATUSES } from '@/lib/server/renders/state-machine'
import { getR2Storage, isR2Configured, type R2Storage } from '@/lib/storage/r2'

export const VERIFICATION_METHODS = ['verified_identity', 'owner_attested_synthetic'] as const
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number]

export const CONSENT_SLOTS = ['reference_1', 'reference_2', 'reference_3'] as const
export type ConsentSlot = (typeof CONSENT_SLOTS)[number]

export const CONSENT_DEFAULT_TTL_DAYS = 30
export const CONSENT_DEFAULT_PURGE_GRACE_DAYS = 7

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isoTimestampSchema = z
  .string()
  .trim()
  .min(1)
  .refine(value => !Number.isNaN(Date.parse(value)), { message: 'Expected valid ISO-8601 timestamp' })
  .transform(value => new Date(value).toISOString())

export const createConsentSchema = z
  .object({
    photoId: z.string().uuid(),
    sceneId: z.string().trim().min(1).max(120),
    slot: z.enum(CONSENT_SLOTS),
    requesterUserId: z.string().uuid().optional(),
    ownerRef: z.string().trim().min(1).max(240),
    evidenceRef: z.string().trim().min(1).max(500),
    verificationMethod: z.enum(VERIFICATION_METHODS),
    owner18VerifiedAt: isoTimestampSchema,
    requester18VerifiedAt: isoTimestampSchema,
    likenessGrantedAt: isoTimestampSchema,
    explicitGrantedAt: isoTimestampSchema.nullable().optional(),
    benchmarkGrantedAt: isoTimestampSchema.nullable().optional(),
    expiresAt: isoTimestampSchema.optional(),
    purgeAfter: isoTimestampSchema.optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()

export const updateConsentSchema = z
  .object({
    ownerRef: z.string().trim().min(1).max(240).optional(),
    evidenceRef: z.string().trim().min(1).max(500).optional(),
    verificationMethod: z.enum(VERIFICATION_METHODS).optional(),
    explicitGrantedAt: isoTimestampSchema.nullable().optional(),
    benchmarkGrantedAt: isoTimestampSchema.nullable().optional(),
    expiresAt: isoTimestampSchema.optional(),
    purgeAfter: isoTimestampSchema.optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()

export const revokeConsentSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict()

export const listConsentQuerySchema = z.object({
  photoId: z.string().uuid().optional(),
  sceneId: z.string().trim().min(1).max(120).optional(),
  status: z.enum(['all', 'active', 'expired', 'revoked', 'pending_purge', 'purged']).default('all'),
  verificationMethod: z.enum(['verified_identity', 'owner_attested_synthetic', 'legacy']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

export const purgeConsentSchema = z
  .object({
    dryRun: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict()
  .default({ dryRun: false, limit: 50 })

export function readConsentRetentionPolicy(env: NodeJS.ProcessEnv = process.env): {
  defaultTtlDays: number
  defaultPurgeGraceDays: number
} {
  const ttl = Number(env.PEACH_CONSENT_DEFAULT_TTL_DAYS ?? CONSENT_DEFAULT_TTL_DAYS)
  const grace = Number(env.PEACH_CONSENT_PURGE_GRACE_DAYS ?? CONSENT_DEFAULT_PURGE_GRACE_DAYS)
  return {
    defaultTtlDays: Number.isFinite(ttl) && ttl >= 1 && ttl <= 3650 ? Math.floor(ttl) : CONSENT_DEFAULT_TTL_DAYS,
    defaultPurgeGraceDays: Number.isFinite(grace) && grace >= 0 && grace <= 365 ? Math.floor(grace) : CONSENT_DEFAULT_PURGE_GRACE_DAYS,
  }
}

export type PurgeEvidence = {
  status: 'purged' | 'deferred'
  purgedAt?: string
  checkedAt: string
  actor: string
  photoId: string
  photoDeleted: boolean
  photoAlreadyDeleted?: boolean
  reason?: 'shared_active_grant' | 'active_render'
  blockingGrantIds?: string[]
  blockingRenderIds?: string[]
  purgedKeys: string[]
  missingKeys: string[]
  bytesRemoved: number
  vaultKey: string | null
  vaultDeleted: boolean
  vaultDisposition: 'deleted' | 'already_absent' | 'external_ref_not_in_r2'
  evidenceRef: string
}

export type ConsentGrantDto = {
  id: string
  photoId: string
  photoUserId: string | null
  photoStatus: string | null
  sceneId: string
  sceneSlug: string | null
  slot: ConsentSlot
  ownerRef: string
  evidenceRef: string
  verificationMethod: VerificationMethod | null
  owner18VerifiedAt: string
  requester18VerifiedAt: string
  likenessGrantedAt: string
  explicitGrantedAt: string | null
  benchmarkGrantedAt: string | null
  expiresAt: string | null
  purgeAfter: string | null
  revokedAt: string | null
  revokedReason: string | null
  purgedAt: string | null
  purgeEvidence: PurgeEvidence | null
  lifecycleState: 'active' | 'expired' | 'revoked' | 'pending_purge' | 'purged'
  createdAt: string
  updatedAt: string
}

export type ConsentEventDto = {
  id: string
  consentId: string
  actor: string
  route: string | null
  action: 'created' | 'updated' | 'revoked' | 'purged' | 'purge_deferred'
  reason: string | null
  beforeState: Record<string, unknown> | null
  afterState: Record<string, unknown> | null
  createdAt: string
}

export type ConsentPurgeItemResult = {
  consentId: string
  photoId: string
  outcome: 'purged' | 'deferred' | 'dry_run_purge' | 'dry_run_deferred'
  photoDeleted: boolean
  purgedKeys: string[]
  bytesRemoved: number
  vaultKey: string | null
  vaultDeleted: boolean
  blockingGrantIds: string[]
  blockingRenderIds: string[]
  reason?: string
}

export type ConsentPurgeReport = {
  checkedAt: string
  dryRun: boolean
  scanned: number
  purged: number
  deferred: number
  bytesRemoved: number
  keysDeleted: number
  results: ConsentPurgeItemResult[]
}

export type PurgeR2Storage = Pick<R2Storage, 'head' | 'delete' | 'resolveBucket'>

type RawConsentRow = {
  id: string
  photo_id: string
  scene_id: string
  slot: ConsentSlot
  owner_ref: string
  evidence_ref: string
  verification_method: VerificationMethod | null
  owner_18_verified_at: string | Date
  requester_18_verified_at: string | Date
  likeness_granted_at: string | Date
  explicit_granted_at: string | Date | null
  benchmark_granted_at: string | Date | null
  expires_at: string | Date | null
  purge_after: string | Date | null
  revoked_at: string | Date | null
  revoked_reason: string | null
  purged_at: string | Date | null
  purge_evidence: unknown
  created_at: string | Date
  updated_at: string | Date
  photo_user_id?: string | null
  photo_status?: string | null
  scene_slug?: string | null
}

type RawConsentEventRow = {
  id: string
  consent_id: string
  actor: string
  route: string | null
  action: ConsentEventDto['action']
  reason: string | null
  before_state: unknown
  after_state: unknown
  created_at: string | Date
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toNullableIso(value: string | Date | null | undefined): string | null {
  return value === null || value === undefined ? null : toIso(value)
}

function slotNumber(slot: ConsentSlot): number {
  return slot === 'reference_1' ? 1 : slot === 'reference_2' ? 2 : 3
}

function deriveLifecycleState(row: RawConsentRow, now: Date): ConsentGrantDto['lifecycleState'] {
  if (row.purged_at) return 'purged'
  const purgeAfterMs = row.purge_after ? new Date(row.purge_after).getTime() : null
  if (purgeAfterMs !== null && purgeAfterMs <= now.getTime()) return 'pending_purge'
  if (row.revoked_at) return 'revoked'
  const expiresMs = row.expires_at ? new Date(row.expires_at).getTime() : null
  if (expiresMs !== null && expiresMs <= now.getTime()) return 'expired'
  return 'active'
}

function parseJsonObject<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T
    } catch {
      return null
    }
  }
  return value as T
}

function mapConsentRow(row: RawConsentRow, now: Date): ConsentGrantDto {
  return {
    id: row.id,
    photoId: row.photo_id,
    photoUserId: row.photo_user_id ?? null,
    photoStatus: row.photo_status ?? null,
    sceneId: row.scene_id,
    sceneSlug: row.scene_slug ?? null,
    slot: row.slot,
    ownerRef: row.owner_ref,
    evidenceRef: row.evidence_ref,
    verificationMethod: row.verification_method ?? null,
    owner18VerifiedAt: toIso(row.owner_18_verified_at),
    requester18VerifiedAt: toIso(row.requester_18_verified_at),
    likenessGrantedAt: toIso(row.likeness_granted_at),
    explicitGrantedAt: toNullableIso(row.explicit_granted_at),
    benchmarkGrantedAt: toNullableIso(row.benchmark_granted_at),
    expiresAt: toNullableIso(row.expires_at),
    purgeAfter: toNullableIso(row.purge_after),
    revokedAt: toNullableIso(row.revoked_at),
    revokedReason: row.revoked_reason ?? null,
    purgedAt: toNullableIso(row.purged_at),
    purgeEvidence: parseJsonObject<PurgeEvidence>(row.purge_evidence),
    lifecycleState: deriveLifecycleState(row, now),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

function mapConsentEventRow(row: RawConsentEventRow): ConsentEventDto {
  return {
    id: row.id,
    consentId: row.consent_id,
    actor: row.actor,
    route: row.route ?? null,
    action: row.action,
    reason: row.reason ?? null,
    beforeState: parseJsonObject<Record<string, unknown>>(row.before_state),
    afterState: parseJsonObject<Record<string, unknown>>(row.after_state),
    createdAt: toIso(row.created_at),
  }
}

function compactAuditSnapshot(row: RawConsentRow): Record<string, unknown> {
  return {
    photoId: row.photo_id,
    sceneId: row.scene_id,
    slot: row.slot,
    ownerRef: row.owner_ref,
    evidenceRef: row.evidence_ref,
    verificationMethod: row.verification_method ?? null,
    owner18VerifiedAt: toIso(row.owner_18_verified_at),
    requester18VerifiedAt: toIso(row.requester_18_verified_at),
    likenessGrantedAt: toIso(row.likeness_granted_at),
    explicitGrantedAt: toNullableIso(row.explicit_granted_at),
    benchmarkGrantedAt: toNullableIso(row.benchmark_granted_at),
    expiresAt: toNullableIso(row.expires_at),
    purgeAfter: toNullableIso(row.purge_after),
    revokedAt: toNullableIso(row.revoked_at),
    revokedReason: row.revoked_reason ?? null,
    purgedAt: toNullableIso(row.purged_at),
  }
}

async function insertConsentEvent(
  db: SqlQueryClient,
  params: {
    consentId: string
    actor: string
    route?: string | null
    action: ConsentEventDto['action']
    reason?: string | null
    beforeState: Record<string, unknown> | null
    afterState: Record<string, unknown> | null
  },
) {
  await db.query(
    `insert into public.consent_events (consent_id, actor, route, action, reason, before_state, after_state)
     values ($1, $2, $3, $4, $5, ($6::text)::jsonb, ($7::text)::jsonb)`,
    [
      params.consentId,
      params.actor,
      params.route ?? null,
      params.action,
      params.reason ?? null,
      params.beforeState ? JSON.stringify(params.beforeState) : null,
      params.afterState ? JSON.stringify(params.afterState) : null,
    ],
  )
}

function isPgUniqueViolation(err: unknown): { constraint?: string } | null {
  if (!err || typeof err !== 'object') return null
  const rec = err as { code?: string; constraint?: string; constraint_name?: string; cause?: unknown }
  if (rec.code === '23505') {
    return { constraint: rec.constraint ?? rec.constraint_name }
  }
  if (rec.cause) return isPgUniqueViolation(rec.cause)
  return null
}

/**
 * Resolves a private R2 uploads bucket key from `evidence_ref` when the reference points
 * directly to a private object in the `uploads` bucket (e.g. `r2://<uploads-bucket>/vault/...`
 * or `vault/...`). External vault references return `null` and are never touched in R2.
 */
export function resolveVaultUploadKey(evidenceRef: string, uploadsBucketName: string): string | null {
  const trimmed = evidenceRef.trim()
  if (!trimmed) return null

  let candidate: string | null = null
  const r2Prefix = `r2://${uploadsBucketName}/`
  if (trimmed.startsWith(r2Prefix)) {
    candidate = trimmed.slice(r2Prefix.length)
  } else if (trimmed.startsWith('vault/')) {
    candidate = trimmed
  }

  if (!candidate) return null
  if (candidate.startsWith('/') || candidate.includes('..') || /[?#]/.test(candidate)) {
    return null
  }
  if (!candidate.startsWith('vault/') && !candidate.startsWith('uploads/')) {
    return null
  }
  return candidate
}

function isFutureTimestamp(iso: string, now: Date): boolean {
  return new Date(iso).getTime() > now.getTime()
}

export async function createConsentGrant(params: {
  executor: SqlExecutor
  actor: string
  route?: string
  body: unknown
  now?: Date
}): Promise<
  | { status: 201; data: { grant: ConsentGrantDto } }
  | { status: 400 | 404 | 409 | 422; code: string; error: string }
> {
  const parsed = createConsentSchema.safeParse(params.body)
  if (!parsed.success) {
    return {
      status: 400,
      code: 'INVALID_CONSENT_PAYLOAD',
      error: parsed.error.issues[0]?.message || 'Invalid consent grant payload',
    }
  }
  const input = parsed.data
  const now = params.now ?? new Date()
  const policy = readConsentRetentionPolicy()

  if (input.purgeAfter && !input.expiresAt) {
    return {
      status: 400,
      code: 'EXPIRES_AT_REQUIRED',
      error: 'expiresAt is required when purgeAfter is specified',
    }
  }

  const expiresAtIso =
    input.expiresAt ?? new Date(now.getTime() + policy.defaultTtlDays * 86_400_000).toISOString()
  const purgeAfterIso =
    input.purgeAfter ??
    new Date(new Date(expiresAtIso).getTime() + policy.defaultPurgeGraceDays * 86_400_000).toISOString()

  if (new Date(expiresAtIso).getTime() <= now.getTime()) {
    return {
      status: 400,
      code: 'EXPIRES_AT_NOT_FUTURE',
      error: 'expiresAt must be in the future',
    }
  }

  if (new Date(purgeAfterIso).getTime() < new Date(expiresAtIso).getTime()) {
    return {
      status: 400,
      code: 'INVALID_RETENTION_WINDOW',
      error: 'purgeAfter must be greater than or equal to expiresAt',
    }
  }

  const verifiedChecks: Array<[string, string | null | undefined]> = [
    ['owner18VerifiedAt', input.owner18VerifiedAt],
    ['requester18VerifiedAt', input.requester18VerifiedAt],
    ['likenessGrantedAt', input.likenessGrantedAt],
    ['explicitGrantedAt', input.explicitGrantedAt],
    ['benchmarkGrantedAt', input.benchmarkGrantedAt],
  ]
  for (const [field, value] of verifiedChecks) {
    if (value && isFutureTimestamp(value, now)) {
      return {
        status: 400,
        code: 'FUTURE_VERIFICATION_TIMESTAMP',
        error: `${field} cannot be in the future`,
      }
    }
  }

  try {
    return await params.executor.transaction(async tx => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [input.photoId])

      const photoRes = await tx.query<{
        id: string
        user_id: string
        status: string
        face_count: number | null
        consent_confirmed_at: string | Date | null
        deleted_at: string | Date | null
        user_deleted_at: string | Date | null
        user_suspended_at: string | Date | null
      }>(
        `select p.id, p.user_id, p.status, p.face_count, p.consent_confirmed_at, p.deleted_at,
                pr.deleted_at as user_deleted_at, pr.suspended_at as user_suspended_at
         from public.photos p
         join public.profiles pr on pr.id = p.user_id
         where p.id = $1
         for share of p`,
        [input.photoId],
      )
      const photo = photoRes.rows[0]
      if (!photo) {
        return { status: 404 as const, code: 'PHOTO_NOT_FOUND', error: 'Photo not found' }
      }
      if (photo.deleted_at !== null || photo.status === 'deleted') {
        return { status: 422 as const, code: 'PHOTO_DELETED', error: 'Photo has been deleted' }
      }
      if (photo.status !== 'ready') {
        return { status: 422 as const, code: 'PHOTO_NOT_READY', error: `Photo must be ready (current status: ${photo.status})` }
      }
      if (Number(photo.face_count) !== 1) {
        return { status: 422 as const, code: 'PHOTO_FACE_COUNT_INVALID', error: 'Photo must contain exactly one face (face_count = 1)' }
      }
      if (!photo.consent_confirmed_at) {
        return {
          status: 422 as const,
          code: 'PHOTO_UPLOAD_CONSENT_MISSING',
          error: 'Photo uploader consent confirmation must be recorded before verifier intake',
        }
      }
      if (photo.user_deleted_at !== null || photo.user_suspended_at !== null) {
        return {
          status: 422 as const,
          code: 'PHOTO_OWNER_INACTIVE',
          error: 'Photo owner account is deleted or suspended',
        }
      }
      if (input.requesterUserId && photo.user_id !== input.requesterUserId) {
        return {
          status: 422 as const,
          code: 'PHOTO_REQUESTER_MISMATCH',
          error: 'Photo does not belong to the specified requester',
        }
      }

      const sceneRes = await tx.query<{
        id: string
        slug: string
        reference_count: number
        content_label: string
      }>(
        `select id, slug, reference_count, content_label
         from public.scenes
         where id = $1 or slug = $1
         limit 1`,
        [input.sceneId],
      )
      const scene = sceneRes.rows[0]
      if (!scene) {
        return { status: 404 as const, code: 'SCENE_NOT_FOUND', error: 'Scene not found' }
      }
      if (slotNumber(input.slot) > Number(scene.reference_count)) {
        return {
          status: 422 as const,
          code: 'SLOT_OUT_OF_RANGE',
          error: `Slot ${input.slot} exceeds scene reference_count (${scene.reference_count})`,
        }
      }

      const activeConflict = await tx.query<{ id: string }>(
        `select id from public.consent
         where photo_id = $1 and scene_id = $2 and slot = $3 and revoked_at is null
         limit 1`,
        [photo.id, scene.id, input.slot],
      )
      if (activeConflict.rows[0]) {
        return {
          status: 409 as const,
          code: 'ACTIVE_CONSENT_EXISTS',
          error: `An unrevoked consent grant (${activeConflict.rows[0].id}) already exists for this photo, scene, and slot`,
        }
      }

      const evidenceConflict = await tx.query<{ id: string }>(
        `select id from public.consent where evidence_ref = $1 limit 1`,
        [input.evidenceRef],
      )
      if (evidenceConflict.rows[0]) {
        return {
          status: 409 as const,
          code: 'EVIDENCE_REF_CONFLICT',
          error: 'A consent grant with this evidenceRef already exists',
        }
      }

      const inserted = await tx.query<RawConsentRow>(
        `insert into public.consent (
           photo_id, scene_id, slot, owner_ref, evidence_ref, verification_method,
           owner_18_verified_at, requester_18_verified_at, likeness_granted_at,
           explicit_granted_at, benchmark_granted_at, expires_at, purge_after
         ) values (
           $1, $2, $3, $4, $5, $6,
           $7::timestamptz, $8::timestamptz, $9::timestamptz,
           $10::timestamptz, $11::timestamptz, $12::timestamptz, $13::timestamptz
         )
         returning *`,
        [
          photo.id,
          scene.id,
          input.slot,
          input.ownerRef,
          input.evidenceRef,
          input.verificationMethod,
          input.owner18VerifiedAt,
          input.requester18VerifiedAt,
          input.likenessGrantedAt,
          input.explicitGrantedAt ?? null,
          input.benchmarkGrantedAt ?? null,
          expiresAtIso,
          purgeAfterIso,
        ],
      )
      const createdRow: RawConsentRow = {
        ...inserted.rows[0],
        photo_user_id: photo.user_id,
        photo_status: photo.status,
        scene_slug: scene.slug,
      }

      await insertConsentEvent(tx, {
        consentId: createdRow.id,
        actor: params.actor,
        route: params.route ?? null,
        action: 'created',
        reason: input.reason ?? 'Trusted verifier intake',
        beforeState: null,
        afterState: compactAuditSnapshot(createdRow),
      })

      return { status: 201 as const, data: { grant: mapConsentRow(createdRow, now) } }
    })
  } catch (err) {
    const unique = isPgUniqueViolation(err)
    if (unique) {
      if (unique.constraint === 'consent_active') {
        return {
          status: 409,
          code: 'ACTIVE_CONSENT_EXISTS',
          error: 'An unrevoked consent grant already exists for this photo, scene, and slot',
        }
      }
      return {
        status: 409,
        code: 'EVIDENCE_REF_CONFLICT',
        error: 'A consent grant with this evidenceRef already exists',
      }
    }
    throw err
  }
}

export async function listConsentGrants(params: {
  executor: SqlExecutor
  query?: unknown
  now?: Date
}): Promise<
  | { status: 200; data: { items: ConsentGrantDto[]; total: number; limit: number; offset: number } }
  | { status: 400; code: string; error: string }
> {
  const parsed = listConsentQuerySchema.safeParse(params.query ?? {})
  if (!parsed.success) {
    return { status: 400, code: 'INVALID_QUERY', error: parsed.error.issues[0]?.message || 'Invalid query parameters' }
  }
  const q = parsed.data
  const now = params.now ?? new Date()
  const nowIso = now.toISOString()

  const where: string[] = []
  const values: unknown[] = []
  let idx = 1

  if (q.photoId) {
    where.push(`c.photo_id = $${idx++}`)
    values.push(q.photoId)
  }
  if (q.sceneId) {
    where.push(`(c.scene_id = $${idx} or s.slug = $${idx})`)
    values.push(q.sceneId)
    idx++
  }
  if (q.verificationMethod) {
    if (q.verificationMethod === 'legacy') {
      where.push('c.verification_method is null')
    } else {
      where.push(`c.verification_method = $${idx++}`)
      values.push(q.verificationMethod)
    }
  }
  if (q.status !== 'all') {
    if (q.status === 'purged') {
      where.push('c.purged_at is not null')
    } else if (q.status === 'pending_purge') {
      where.push(`c.purged_at is null and c.purge_after is not null and c.purge_after <= $${idx++}::timestamptz`)
      values.push(nowIso)
    } else if (q.status === 'revoked') {
      where.push(`c.purged_at is null and c.revoked_at is not null and (c.purge_after is null or c.purge_after > $${idx++}::timestamptz)`)
      values.push(nowIso)
    } else if (q.status === 'expired') {
      where.push(
        `c.purged_at is null and c.revoked_at is null and c.expires_at is not null and c.expires_at <= $${idx}::timestamptz and (c.purge_after is null or c.purge_after > $${idx}::timestamptz)`,
      )
      values.push(nowIso)
      idx++
    } else if (q.status === 'active') {
      where.push(
        `c.purged_at is null and c.revoked_at is null and (c.expires_at is null or c.expires_at > $${idx}::timestamptz) and (c.purge_after is null or c.purge_after > $${idx}::timestamptz)`,
      )
      values.push(nowIso)
      idx++
    }
  }

  const clause = where.length > 0 ? `where ${where.join(' and ')}` : ''
  const [rowsRes, countRes] = await Promise.all([
    params.executor.query<RawConsentRow>(
      `select c.*, p.user_id as photo_user_id, p.status as photo_status, s.slug as scene_slug
       from public.consent c
       left join public.photos p on p.id = c.photo_id
       left join public.scenes s on s.id = c.scene_id
       ${clause}
       order by c.created_at desc, c.id asc
       limit $${idx} offset $${idx + 1}`,
      [...values, q.limit, q.offset],
    ),
    params.executor.query<{ cnt: string | number }>(
      `select count(*)::int as cnt
       from public.consent c
       left join public.scenes s on s.id = c.scene_id
       ${clause}`,
      values,
    ),
  ])

  return {
    status: 200,
    data: {
      items: rowsRes.rows.map(row => mapConsentRow(row, now)),
      total: Number(countRes.rows[0]?.cnt ?? 0),
      limit: q.limit,
      offset: q.offset,
    },
  }
}

export async function getConsentGrant(params: {
  executor: SqlExecutor
  consentId: string
  now?: Date
}): Promise<
  | { status: 200; data: { grant: ConsentGrantDto; events: ConsentEventDto[] } }
  | { status: 400 | 404; code: string; error: string }
> {
  if (!UUID_RE.test(params.consentId)) {
    return { status: 400, code: 'INVALID_CONSENT_ID', error: 'Invalid consent grant id' }
  }
  const now = params.now ?? new Date()
  const [grantRes, eventsRes] = await Promise.all([
    params.executor.query<RawConsentRow>(
      `select c.*, p.user_id as photo_user_id, p.status as photo_status, s.slug as scene_slug
       from public.consent c
       left join public.photos p on p.id = c.photo_id
       left join public.scenes s on s.id = c.scene_id
       where c.id = $1
       limit 1`,
      [params.consentId],
    ),
    params.executor.query<RawConsentEventRow>(
      `select id, consent_id, actor, route, action, reason, before_state, after_state, created_at
       from public.consent_events
       where consent_id = $1
       order by created_at desc, id asc
       limit 100`,
      [params.consentId],
    ),
  ])

  const row = grantRes.rows[0]
  if (!row) {
    return { status: 404, code: 'CONSENT_NOT_FOUND', error: 'Consent grant not found' }
  }
  return {
    status: 200,
    data: {
      grant: mapConsentRow(row, now),
      events: eventsRes.rows.map(mapConsentEventRow),
    },
  }
}

export async function updateConsentGrant(params: {
  executor: SqlExecutor
  actor: string
  route?: string
  consentId: string
  body: unknown
  now?: Date
}): Promise<
  | { status: 200; data: { grant: ConsentGrantDto } }
  | { status: 400 | 404 | 409; code: string; error: string }
> {
  if (!UUID_RE.test(params.consentId)) {
    return { status: 400, code: 'INVALID_CONSENT_ID', error: 'Invalid consent grant id' }
  }
  const parsed = updateConsentSchema.safeParse(params.body)
  if (!parsed.success) {
    return {
      status: 400,
      code: 'INVALID_CONSENT_UPDATE',
      error: parsed.error.issues[0]?.message || 'Invalid consent update payload',
    }
  }
  const input = parsed.data
  const now = params.now ?? new Date()

  const hasMutation =
    input.ownerRef !== undefined ||
    input.evidenceRef !== undefined ||
    input.verificationMethod !== undefined ||
    input.explicitGrantedAt !== undefined ||
    input.benchmarkGrantedAt !== undefined ||
    input.expiresAt !== undefined ||
    input.purgeAfter !== undefined
  if (!hasMutation) {
    return { status: 400, code: 'EMPTY_UPDATE', error: 'At least one mutable consent field must be provided' }
  }

  for (const [field, value] of [
    ['explicitGrantedAt', input.explicitGrantedAt],
    ['benchmarkGrantedAt', input.benchmarkGrantedAt],
  ] as const) {
    if (value && isFutureTimestamp(value, now)) {
      return {
        status: 400,
        code: 'FUTURE_VERIFICATION_TIMESTAMP',
        error: `${field} cannot be in the future`,
      }
    }
  }

  try {
    return await params.executor.transaction(async tx => {
      const existingRes = await tx.query<RawConsentRow>(
        'select * from public.consent where id = $1 for update',
        [params.consentId],
      )
      const current = existingRes.rows[0]
      if (!current) {
        return { status: 404 as const, code: 'CONSENT_NOT_FOUND', error: 'Consent grant not found' }
      }
      if (current.revoked_at !== null) {
        return {
          status: 409 as const,
          code: 'CONSENT_REVOKED',
          error: 'Revoked consent grants cannot be updated or reactivated',
        }
      }
      if (current.purged_at !== null) {
        return {
          status: 409 as const,
          code: 'CONSENT_PURGED',
          error: 'Purged consent grants cannot be modified',
        }
      }

      const nextExpiresAt = input.expiresAt !== undefined ? input.expiresAt : toNullableIso(current.expires_at)
      const nextPurgeAfter = input.purgeAfter !== undefined ? input.purgeAfter : toNullableIso(current.purge_after)

      if (nextPurgeAfter !== null) {
        if (nextExpiresAt === null) {
          return {
            status: 400 as const,
            code: 'EXPIRES_AT_REQUIRED',
            error: 'expiresAt must be set whenever purgeAfter is set',
          }
        }
        if (new Date(nextPurgeAfter).getTime() < new Date(nextExpiresAt).getTime()) {
          return {
            status: 400 as const,
            code: 'INVALID_RETENTION_WINDOW',
            error: 'purgeAfter must be greater than or equal to expiresAt',
          }
        }
      }

      if (input.evidenceRef !== undefined && input.evidenceRef !== current.evidence_ref) {
        const dup = await tx.query<{ id: string }>(
          'select id from public.consent where evidence_ref = $1 and id <> $2 limit 1',
          [input.evidenceRef, current.id],
        )
        if (dup.rows[0]) {
          return {
            status: 409 as const,
            code: 'EVIDENCE_REF_CONFLICT',
            error: 'A consent grant with this evidenceRef already exists',
          }
        }
      }

      const nextOwnerRef = input.ownerRef ?? current.owner_ref
      const nextEvidenceRef = input.evidenceRef ?? current.evidence_ref
      const nextMethod = input.verificationMethod !== undefined ? input.verificationMethod : current.verification_method
      const nextExplicit =
        input.explicitGrantedAt !== undefined ? input.explicitGrantedAt : toNullableIso(current.explicit_granted_at)
      const nextBenchmark =
        input.benchmarkGrantedAt !== undefined ? input.benchmarkGrantedAt : toNullableIso(current.benchmark_granted_at)

      const updatedRes = await tx.query<RawConsentRow>(
        `update public.consent
         set owner_ref = $2,
             evidence_ref = $3,
             verification_method = $4,
             explicit_granted_at = $5::timestamptz,
             benchmark_granted_at = $6::timestamptz,
             expires_at = $7::timestamptz,
             purge_after = $8::timestamptz
         where id = $1
         returning *`,
        [
          current.id,
          nextOwnerRef,
          nextEvidenceRef,
          nextMethod,
          nextExplicit,
          nextBenchmark,
          nextExpiresAt,
          nextPurgeAfter,
        ],
      )
      const updated = updatedRes.rows[0]

      await insertConsentEvent(tx, {
        consentId: current.id,
        actor: params.actor,
        route: params.route ?? null,
        action: 'updated',
        reason: input.reason ?? 'Trusted verifier update',
        beforeState: compactAuditSnapshot(current),
        afterState: compactAuditSnapshot(updated),
      })

      const joined = await tx.query<RawConsentRow>(
        `select c.*, p.user_id as photo_user_id, p.status as photo_status, s.slug as scene_slug
         from public.consent c
         left join public.photos p on p.id = c.photo_id
         left join public.scenes s on s.id = c.scene_id
         where c.id = $1`,
        [current.id],
      )
      return { status: 200 as const, data: { grant: mapConsentRow(joined.rows[0], now) } }
    })
  } catch (err) {
    const unique = isPgUniqueViolation(err)
    if (unique) {
      return {
        status: 409,
        code: 'EVIDENCE_REF_CONFLICT',
        error: 'A consent grant with this evidenceRef already exists',
      }
    }
    throw err
  }
}

export async function revokeConsentGrant(params: {
  executor: SqlExecutor
  actor: string
  route?: string
  consentId: string
  body: unknown
  now?: Date
}): Promise<
  | { status: 200; data: { grant: ConsentGrantDto; replayed: boolean } }
  | { status: 400 | 404; code: string; error: string }
> {
  if (!UUID_RE.test(params.consentId)) {
    return { status: 400, code: 'INVALID_CONSENT_ID', error: 'Invalid consent grant id' }
  }
  const parsed = revokeConsentSchema.safeParse(params.body)
  if (!parsed.success) {
    return {
      status: 400,
      code: 'INVALID_REVOKE_PAYLOAD',
      error: parsed.error.issues[0]?.message || 'A non-empty revocation reason is required',
    }
  }
  const now = params.now ?? new Date()
  const nowIso = now.toISOString()

  return params.executor.transaction(async tx => {
    const existingRes = await tx.query<RawConsentRow>(
      `select c.*, p.user_id as photo_user_id, p.status as photo_status, s.slug as scene_slug
       from public.consent c
       left join public.photos p on p.id = c.photo_id
       left join public.scenes s on s.id = c.scene_id
       where c.id = $1
       for update of c`,
      [params.consentId],
    )
    const current = existingRes.rows[0]
    if (!current) {
      return { status: 404 as const, code: 'CONSENT_NOT_FOUND', error: 'Consent grant not found' }
    }

    // Idempotent: never invent a new revoked_at timestamp on an already-revoked grant.
    if (current.revoked_at !== null) {
      return {
        status: 200 as const,
        data: { grant: mapConsentRow(current, now), replayed: true },
      }
    }

    const updatedRes = await tx.query<RawConsentRow>(
      `update public.consent
       set revoked_at = $2::timestamptz,
           revoked_reason = $3
       where id = $1
       returning *`,
      [current.id, nowIso, parsed.data.reason],
    )
    const updated: RawConsentRow = {
      ...updatedRes.rows[0],
      photo_user_id: current.photo_user_id,
      photo_status: current.photo_status,
      scene_slug: current.scene_slug,
    }

    await insertConsentEvent(tx, {
      consentId: current.id,
      actor: params.actor,
      route: params.route ?? null,
      action: 'revoked',
      reason: parsed.data.reason,
      beforeState: compactAuditSnapshot(current),
      afterState: compactAuditSnapshot(updated),
    })

    return {
      status: 200 as const,
      data: { grant: mapConsentRow(updated, now), replayed: false },
    }
  })
}

async function deleteKeyWithEvidence(
  r2: PurgeR2Storage,
  key: string,
): Promise<{ key: string; existed: boolean; deleted: boolean; bytes: number }> {
  const head = await r2.head({ bucket: 'uploads', key })
  if (!head.exists) {
    return { key, existed: false, deleted: false, bytes: 0 }
  }
  await r2.delete({ bucket: 'uploads', key })
  return { key, existed: true, deleted: true, bytes: head.contentLength ?? 0 }
}

function sameStringArray(a: string[] | undefined, b: string[]): boolean {
  if (!a || a.length !== b.length) return false
  return a.every((v, i) => v === b[i])
}

/**
 * Retention purge job: deletes private R2 uploads objects (`original_key`, `processed_key`,
 * `thumb_key`, plus any private R2 vault object referenced by `evidence_ref`) for grants
 * past `purge_after`.
 *
 * Shared-photo safety rule: a photo's R2 objects and DB row are deleted ONLY when NO other
 * non-revoked, non-expired, non-purged grant for the same `photo_id` remains AND no active
 * render currently references that photo (i.e. purge once no active grant/render remains and
 * the earliest `purge_after` has passed).
 *
 * Concurrency & idempotency: locks each grant row with `FOR UPDATE SKIP LOCKED` and serializes
 * per-photo decisions via `pg_advisory_xact_lock(hashtext(photo_id))`, checking `HEAD` before
 * `DELETE` so reruns never fail on already-deleted objects.
 */
export async function runConsentPurge(
  executor: SqlExecutor,
  options?: {
    r2?: PurgeR2Storage | null
    now?: Date
    actor?: string
    route?: string
    limit?: number
    dryRun?: boolean
  },
): Promise<ConsentPurgeReport> {
  const now = options?.now ?? new Date()
  const nowIso = now.toISOString()
  const actor = options?.actor ?? 'cron:consent.purge'
  const route = options?.route ?? 'cron:consent.purge'
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
  const dryRun = Boolean(options?.dryRun)

  const candidatesRes = await executor.query<{ id: string }>(
    `select id
     from public.consent
     where purged_at is null
       and purge_after is not null
       and purge_after <= $1::timestamptz
     order by purge_after asc, id asc
     limit $2`,
    [nowIso, limit],
  )

  const results: ConsentPurgeItemResult[] = []
  let purged = 0
  let deferred = 0
  let bytesRemovedTotal = 0
  let keysDeletedTotal = 0

  const storage: PurgeR2Storage | null = dryRun
    ? (options?.r2 ?? (isR2Configured() ? getR2Storage() : null))
    : (options?.r2 ?? (isR2Configured() ? getR2Storage() : null))

  if (!dryRun && candidatesRes.rows.length > 0 && !storage) {
    throw new Error('R2 storage is not configured; cannot execute consent retention purge without deletion verification')
  }

  for (const candidate of candidatesRes.rows) {
    const item = await executor.transaction(async tx => {
      const claimRes = await tx.query<RawConsentRow>(
        `select *
         from public.consent
         where id = $1
           and purged_at is null
           and purge_after is not null
           and purge_after <= $2::timestamptz
         for update skip locked`,
        [candidate.id, nowIso],
      )
      const grant = claimRes.rows[0]
      if (!grant) return null

      // Serialize shared-photo decisions against concurrent purge workers or new verifier grants.
      await tx.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [grant.photo_id])

      const photoRes = await tx.query<{
        id: string
        status: string
        deleted_at: string | Date | null
        original_key: string | null
        processed_key: string | null
        thumb_key: string | null
      }>(
        `select id, status, deleted_at, original_key, processed_key, thumb_key
         from public.photos
         where id = $1
         for update`,
        [grant.photo_id],
      )
      const photo = photoRes.rows[0]
      if (!photo) return null

      const blockingGrantsRes = await tx.query<{ id: string }>(
        `select id
         from public.consent
         where photo_id = $1
           and id <> $2
           and revoked_at is null
           and purged_at is null
           and (expires_at is null or expires_at > $3::timestamptz)
         order by id asc`,
        [grant.photo_id, grant.id, nowIso],
      )
      const blockingGrantIds = blockingGrantsRes.rows.map(r => r.id)

      const blockingRendersRes = await tx.query<{ id: string }>(
        `select distinct r.id
         from public.render_inputs ri
         join public.renders r on r.id = ri.render_id
         where ri.photo_id = $1
           and r.status = any($2::text[])
         order by r.id asc`,
        [grant.photo_id, [...ACTIVE_RENDER_STATUSES]],
      )
      const blockingRenderIds = blockingRendersRes.rows.map(r => r.id)

      const uploadsBucket = storage ? storage.resolveBucket('uploads') : (process.env.R2_BUCKET_UPLOADS?.trim() || 'peach-uploads-dev')
      const vaultKey = resolveVaultUploadKey(grant.evidence_ref, uploadsBucket)
      const photoKeys = Array.from(
        new Set([photo.original_key, photo.processed_key, photo.thumb_key].filter((k): k is string => Boolean(k && k.trim()))),
      )

      const blockedReason: 'shared_active_grant' | 'active_render' | null =
        blockingGrantIds.length > 0
          ? 'shared_active_grant'
          : blockingRenderIds.length > 0
            ? 'active_render'
            : null

      if (dryRun) {
        if (blockedReason) {
          return {
            consentId: grant.id,
            photoId: grant.photo_id,
            outcome: 'dry_run_deferred' as const,
            photoDeleted: false,
            purgedKeys: vaultKey ? [vaultKey] : [],
            bytesRemoved: 0,
            vaultKey,
            vaultDeleted: false,
            blockingGrantIds,
            blockingRenderIds,
            reason: blockedReason,
          }
        }
        return {
          consentId: grant.id,
          photoId: grant.photo_id,
          outcome: 'dry_run_purge' as const,
          photoDeleted: photo.status !== 'deleted',
          purgedKeys: [...photoKeys, ...(vaultKey ? [vaultKey] : [])],
          bytesRemoved: 0,
          vaultKey,
          vaultDeleted: Boolean(vaultKey),
          blockingGrantIds: [],
          blockingRenderIds: [],
        }
      }

      if (!storage) {
        throw new Error('R2 storage is required to execute consent purge')
      }

      const prevEvidence = parseJsonObject<PurgeEvidence>(grant.purge_evidence)
      const carriedKeys = new Set<string>(prevEvidence?.purgedKeys ?? [])
      const missingKeys = new Set<string>(prevEvidence?.missingKeys ?? [])
      let bytesRemoved = Number(prevEvidence?.bytesRemoved ?? 0)
      let newlyDeletedKeysCount = 0
      let newlyRemovedBytes = 0

      let vaultDeleted = Boolean(prevEvidence?.vaultDeleted)
      let vaultDisposition: PurgeEvidence['vaultDisposition'] =
        vaultKey === null
          ? 'external_ref_not_in_r2'
          : vaultDeleted
            ? 'deleted'
            : 'already_absent'

      if (vaultKey && !vaultDeleted) {
        const res = await deleteKeyWithEvidence(storage, vaultKey)
        if (res.deleted) {
          vaultDeleted = true
          vaultDisposition = 'deleted'
          carriedKeys.add(res.key)
          bytesRemoved += res.bytes
          newlyRemovedBytes += res.bytes
          newlyDeletedKeysCount += 1
        } else {
          missingKeys.add(res.key)
          vaultDisposition = 'already_absent'
        }
      }

      if (blockedReason) {
        const evidence: PurgeEvidence = {
          status: 'deferred',
          checkedAt: nowIso,
          actor,
          photoId: grant.photo_id,
          photoDeleted: false,
          reason: blockedReason,
          blockingGrantIds,
          blockingRenderIds,
          purgedKeys: Array.from(carriedKeys),
          missingKeys: Array.from(missingKeys),
          bytesRemoved,
          vaultKey,
          vaultDeleted,
          vaultDisposition,
          evidenceRef: grant.evidence_ref,
        }

        const stateChanged =
          !prevEvidence ||
          prevEvidence.status !== 'deferred' ||
          prevEvidence.reason !== blockedReason ||
          !sameStringArray(prevEvidence.blockingGrantIds, blockingGrantIds) ||
          !sameStringArray(prevEvidence.blockingRenderIds, blockingRenderIds) ||
          prevEvidence.vaultDeleted !== vaultDeleted

        if (stateChanged) {
          await tx.query(
            `update public.consent
             set purge_evidence = ($2::text)::jsonb
             where id = $1`,
            [grant.id, JSON.stringify(evidence)],
          )
          await insertConsentEvent(tx, {
            consentId: grant.id,
            actor,
            route,
            action: 'purge_deferred',
            reason:
              blockedReason === 'shared_active_grant'
                ? `Photo purge deferred while ${blockingGrantIds.length} active grant(s) remain`
                : `Photo purge deferred while ${blockingRenderIds.length} active render(s) remain`,
            beforeState: compactAuditSnapshot(grant),
            afterState: { ...compactAuditSnapshot(grant), purgeEvidence: evidence },
          })
        }

        return {
          consentId: grant.id,
          photoId: grant.photo_id,
          outcome: 'deferred' as const,
          photoDeleted: false,
          purgedKeys: Array.from(carriedKeys),
          bytesRemoved: newlyRemovedBytes,
          newlyDeletedKeysCount,
          vaultKey,
          vaultDeleted,
          blockingGrantIds,
          blockingRenderIds,
          reason: blockedReason,
        }
      }

      // Safe to purge photo objects and finalize deletion evidence.
      const photoAlreadyDeleted = photo.status === 'deleted' && photo.deleted_at !== null
      for (const key of photoKeys) {
        const res = await deleteKeyWithEvidence(storage, key)
        if (res.deleted) {
          carriedKeys.add(res.key)
          bytesRemoved += res.bytes
          newlyRemovedBytes += res.bytes
          newlyDeletedKeysCount += 1
        } else {
          missingKeys.add(res.key)
        }
      }

      if (!photoAlreadyDeleted) {
        await tx.query(
          `update public.photos
           set status = 'deleted', deleted_at = coalesce(deleted_at, $2::timestamptz)
           where id = $1`,
          [photo.id, nowIso],
        )
      }

      const evidence: PurgeEvidence = {
        status: 'purged',
        purgedAt: nowIso,
        checkedAt: nowIso,
        actor,
        photoId: grant.photo_id,
        photoDeleted: true,
        photoAlreadyDeleted,
        purgedKeys: Array.from(carriedKeys),
        missingKeys: Array.from(missingKeys),
        bytesRemoved,
        vaultKey,
        vaultDeleted,
        vaultDisposition,
        evidenceRef: grant.evidence_ref,
      }

      const updatedRes = await tx.query<RawConsentRow>(
        `update public.consent
         set purged_at = $2::timestamptz,
             purge_evidence = ($3::text)::jsonb
         where id = $1
         returning *`,
        [grant.id, nowIso, JSON.stringify(evidence)],
      )

      await insertConsentEvent(tx, {
        consentId: grant.id,
        actor,
        route,
        action: 'purged',
        reason: 'Retention purge deadline reached; private storage objects deleted',
        beforeState: compactAuditSnapshot(grant),
        afterState: { ...compactAuditSnapshot(updatedRes.rows[0]), purgeEvidence: evidence },
      })

      return {
        consentId: grant.id,
        photoId: grant.photo_id,
        outcome: 'purged' as const,
        photoDeleted: true,
        purgedKeys: Array.from(carriedKeys),
        bytesRemoved: newlyRemovedBytes,
        newlyDeletedKeysCount,
        vaultKey,
        vaultDeleted,
        blockingGrantIds: [],
        blockingRenderIds: [],
      }
    })

    if (!item) continue
    if (item.outcome === 'purged' || item.outcome === 'dry_run_purge') purged++
    if (item.outcome === 'deferred' || item.outcome === 'dry_run_deferred') deferred++
    bytesRemovedTotal += item.bytesRemoved
    if ('newlyDeletedKeysCount' in item && typeof item.newlyDeletedKeysCount === 'number') {
      keysDeletedTotal += item.newlyDeletedKeysCount
    }
    const cleanItem: ConsentPurgeItemResult = {
      consentId: item.consentId,
      photoId: item.photoId,
      outcome: item.outcome,
      photoDeleted: item.photoDeleted,
      purgedKeys: item.purgedKeys,
      bytesRemoved: item.bytesRemoved,
      vaultKey: item.vaultKey,
      vaultDeleted: item.vaultDeleted,
      blockingGrantIds: item.blockingGrantIds,
      blockingRenderIds: item.blockingRenderIds,
      ...(item.reason ? { reason: item.reason } : {}),
    }
    results.push(cleanItem)
  }

  return {
    checkedAt: nowIso,
    dryRun,
    scanned: candidatesRes.rows.length,
    purged,
    deferred,
    bytesRemoved: bytesRemovedTotal,
    keysDeleted: keysDeletedTotal,
    results,
  }
}

export async function getConsentSummaryReport(params: {
  executor: SqlExecutor
  now?: Date
}): Promise<{
  generatedAt: string
  counts: {
    total: number
    active: number
    expired: number
    revoked: number
    pendingPurge: number
    purged: number
    expiredWithoutPurgeDeadline: number
  }
  recentPurges: Array<{
    consentId: string
    photoId: string
    sceneId: string
    purgedAt: string
    purgeEvidence: PurgeEvidence | null
  }>
}> {
  const now = params.now ?? new Date()
  const nowIso = now.toISOString()

  const [countsRes, recentRes] = await Promise.all([
    params.executor.query<{
      total: number
      active: number
      expired: number
      revoked: number
      pending_purge: number
      purged: number
      expired_without_purge: number
    }>(
      `select
         count(*)::int as total,
         count(*) filter (
           where purged_at is null and revoked_at is null
             and (expires_at is null or expires_at > $1::timestamptz)
             and (purge_after is null or purge_after > $1::timestamptz)
         )::int as active,
         count(*) filter (
           where purged_at is null and revoked_at is null
             and expires_at is not null and expires_at <= $1::timestamptz
             and (purge_after is null or purge_after > $1::timestamptz)
         )::int as expired,
         count(*) filter (
           where purged_at is null and revoked_at is not null
             and (purge_after is null or purge_after > $1::timestamptz)
         )::int as revoked,
         count(*) filter (
           where purged_at is null and purge_after is not null and purge_after <= $1::timestamptz
         )::int as pending_purge,
         count(*) filter (where purged_at is not null)::int as purged,
         count(*) filter (
           where purged_at is null and purge_after is null
             and ((expires_at is not null and expires_at <= $1::timestamptz) or revoked_at is not null)
         )::int as expired_without_purge
       from public.consent`,
      [nowIso],
    ),
    params.executor.query<{
      id: string
      photo_id: string
      scene_id: string
      purged_at: string | Date
      purge_evidence: unknown
    }>(
      `select id, photo_id, scene_id, purged_at, purge_evidence
       from public.consent
       where purged_at is not null
       order by purged_at desc
       limit 20`,
    ),
  ])

  const row = countsRes.rows[0]
  return {
    generatedAt: nowIso,
    counts: {
      total: Number(row?.total ?? 0),
      active: Number(row?.active ?? 0),
      expired: Number(row?.expired ?? 0),
      revoked: Number(row?.revoked ?? 0),
      pendingPurge: Number(row?.pending_purge ?? 0),
      purged: Number(row?.purged ?? 0),
      expiredWithoutPurgeDeadline: Number(row?.expired_without_purge ?? 0),
    },
    recentPurges: recentRes.rows.map(r => ({
      consentId: r.id,
      photoId: r.photo_id,
      sceneId: r.scene_id,
      purgedAt: toIso(r.purged_at),
      purgeEvidence: parseJsonObject<PurgeEvidence>(r.purge_evidence),
    })),
  }
}
