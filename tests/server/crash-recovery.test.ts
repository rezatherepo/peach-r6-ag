import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { buildCatalogSeedSql } from '@/lib/db/seed'
import { createPgliteExecutor, grantPurchase, reconcile, type SqlExecutor } from '@/lib/server/ledger'
import type { SwapProvider } from '@/lib/server/providers/swap'
import { bindFaces } from '@/lib/server/renders/consent'
import { createRenderJob } from '@/lib/server/renders/create'
import { runRenderReaper } from '@/lib/server/renders/crons'
import {
  claimRenderOutbox,
  drainRenderOutbox,
  orchestrateRender,
} from '@/lib/server/renders/orchestrator'
import { retryRender } from '@/lib/server/renders/queries'
import { reconcilePendingProviderCalls } from '@/lib/server/renders/recovery'

const SUPABASE_STUBS = `
  create schema if not exists auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create or replace function auth.uid()
  returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
`

const MIGRATIONS_PRE_0011 = [
  'supabase/migrations/0001_init.sql',
  'supabase/migrations/0002_phase4_and_trio_inputs.sql',
  'supabase/migrations/0003_phase7_renders_templates_realtime.sql',
  'supabase/migrations/0004_provider_calls.sql',
  'supabase/migrations/0005_face_consent.sql',
  'supabase/migrations/0006_live_benchmark.sql',
  'supabase/migrations/0007_consent_lifecycle.sql',
  'supabase/migrations/0008_benchmark_delivery.sql',
  'supabase/migrations/0009_consent_lifecycle.sql',
  'supabase/migrations/0010_security_hardening.sql',
] as const

const SQL_0011 = readFileSync('supabase/migrations/0011_render_crash_recovery.sql', 'utf8')

async function makeUser(db: PGlite, prefix = 'recovery') {
  const id = randomUUID()
  await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${prefix}-${id.slice(0, 8)}@example.test`])
  return id
}

async function makeReadyPhotoWithConsent(db: PGlite, userId: string, sceneSlug = 'soft-focus') {
  const photoId = randomUUID()
  await db.query(
    `insert into public.photos
      (id, user_id, label, original_key, processed_key, thumb_key, mime, width, height, bytes, status, face_count, quality_score, face_box, consent_confirmed_at)
     values ($1, $2, 'Recovery Ref', $3, $4, $5, 'image/webp', 1024, 1536, 50000, 'ready', 1, 0.95, '{"x":200,"y":200,"w":400,"h":450}'::jsonb, now())`,
    [photoId, userId, `u/${userId}/p/${photoId}/orig.jpg`, `u/${userId}/p/${photoId}/proc.webp`, `u/${userId}/p/${photoId}/thumb.webp`],
  )
  const consentId = randomUUID()
  await db.query(
    `insert into public.consent
      (id, photo_id, scene_id, slot, owner_ref, evidence_ref, verification_method,
       owner_18_verified_at, requester_18_verified_at, likeness_granted_at, explicit_granted_at,
       expires_at, purge_after)
     select $1, $2, id, 'reference_1', 'test:owner', $3, 'owner_attested_synthetic',
            now(), now(), now(), now(), now() + interval '30 days', now() + interval '37 days'
     from public.scenes where slug = $4`,
    [consentId, photoId, `r2://peach-uploads-dev/vault/test/${consentId}.json`, sceneSlug],
  )
  return { photoId, consentId }
}

async function insertPendingCall(
  db: PGlite,
  params: {
    key: string
    renderId: string
    provider?: string
    externalId?: string | null
    startedAt?: Date
    take?: number
  },
) {
  await db.query(
    `insert into public.provider_calls
      (idempotency_key, render_id, shot, take, provider, endpoint, content_label, seconds, loras, request_hash, started_at, status, external_id)
     values ($1, $2, 0, $3, $4, 'hyperswap_1c_256', 'internal', 5, '[]'::jsonb, 'hash', $5::timestamptz, 'pending', $6)`,
    [
      params.key,
      params.renderId,
      params.take ?? 0,
      params.provider ?? 'runpod',
      (params.startedAt ?? new Date()).toISOString(),
      params.externalId ?? null,
    ],
  )
}

describe('Gap #7 crash recovery (outbox leasing, provider reconciliation, swap resume)', () => {
  let db: PGlite
  let executor: SqlExecutor
  let preExistingOutboxId: string
  let preExistingRenderId: string

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    for (const file of MIGRATIONS_PRE_0011) {
      await db.exec(readFileSync(file, 'utf8'))
      if (file.endsWith('0004_provider_calls.sql')) {
        await db.exec(buildCatalogSeedSql())
      }
    }

    // Seed a pre-existing outbox row BEFORE applying 0011 to verify additive preservation
    const seedUser = await makeUser(db, 'pre0011')
    preExistingRenderId = randomUUID()
    await db.query(
      `insert into public.renders (id, user_id, kind, source, scene_id, quality, status)
       values ($1, $2, 'video', 'scene', 'soft-focus', '720p', 'queued')`,
      [preExistingRenderId, seedUser],
    )
    const preOut = await db.query<{ id: string }>(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ('render.orchestrate', $1, $2::jsonb, 5)
       returning id`,
      [preExistingRenderId, JSON.stringify({ renderId: preExistingRenderId })],
    )
    preExistingOutboxId = preOut.rows[0].id

    // Apply 0011 twice to verify idempotency
    await db.exec(SQL_0011)
    await db.exec(SQL_0011)
    executor = createPgliteExecutor(db)
  }, 45_000)

  afterAll(async () => {
    await db.close()
  })

  it('1) adds 0011 columns and render_outbox_due_idx while preserving pre-existing rows', async () => {
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'render_outbox'`,
    )
    const names = new Set(cols.rows.map(r => r.column_name))
    expect(names.has('lease_owner')).toBe(true)
    expect(names.has('lease_until')).toBe(true)
    expect(names.has('attempts')).toBe(true)
    expect(names.has('last_error')).toBe(true)

    const idx = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes
       where schemaname = 'public' and tablename = 'render_outbox'`,
    )
    const idxNames = new Set(idx.rows.map(r => r.indexname))
    expect(idxNames.has('render_outbox_pending_idx')).toBe(true)
    expect(idxNames.has('render_outbox_due_idx')).toBe(true)

    const pre = await db.query<{ id: string; attempts: number; lease_owner: string | null; lease_until: string | null; last_error: string | null }>(
      'select id, attempts, lease_owner, lease_until, last_error from public.render_outbox where id = $1',
      [preExistingOutboxId],
    )
    expect(pre.rows).toEqual([
      { id: preExistingOutboxId, attempts: 0, lease_owner: null, lease_until: null, last_error: null },
    ])

    // Mark pre-existing row dispatched and render terminal so subsequent tests start clean
    await db.query('update public.render_outbox set dispatched_at = now() where id = $1', [preExistingOutboxId])
    await db.query(`update public.renders set status = 'ready', stage = 'ready', progress = 100 where id = $1`, [preExistingRenderId])
  })

  it('2) drains outbox happy path with deterministic id, clears lease, and is idempotent on second drain', async () => {
    await db.query('delete from public.render_outbox')
    const ins = await db.query<{ id: string }>(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ('render.orchestrate', $1, $2::jsonb, 10)
       returning id`,
      [preExistingRenderId, JSON.stringify({ renderId: preExistingRenderId })],
    )
    const rowId = ins.rows[0].id
    const send = vi.fn(async () => rowId)
    const boss = { send } as unknown as Pick<PgBoss, 'send'>

    const first = await drainRenderOutbox(executor, boss)
    expect(first).toBe(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      'render.orchestrate',
      { renderId: preExistingRenderId },
      { id: rowId, priority: 10, singletonKey: `render.orchestrate:${preExistingRenderId}` },
    )

    const row = (
      await db.query<{
        dispatched_at: string | null
        lease_owner: string | null
        lease_until: string | null
        attempts: number
        last_error: string | null
      }>('select dispatched_at, lease_owner, lease_until, attempts, last_error from public.render_outbox where id = $1', [rowId])
    ).rows[0]
    expect(row.dispatched_at).not.toBeNull()
    expect(row.lease_owner).toBeNull()
    expect(row.lease_until).toBeNull()
    expect(row.attempts).toBe(1)
    expect(row.last_error).toBeNull()

    const second = await drainRenderOutbox(executor, boss)
    expect(second).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('3) releases failed outbox row without stranding remaining rows and re-drains on next tick', async () => {
    await db.query('delete from public.render_outbox')
    const ids: string[] = []
    for (const prio of [30, 20, 10]) {
      const r = await db.query<{ id: string }>(
        `insert into public.render_outbox (queue, render_id, payload, priority)
         values ('render.orchestrate', null, $1::jsonb, $2)
         returning id`,
        [JSON.stringify({ seq: prio }), prio],
      )
      ids.push(r.rows[0].id)
    }

    let firstFail = true
    const send = vi.fn(async (_queue: string, _data: unknown, opts?: { id?: string }) => {
      if (opts?.id === ids[0] && firstFail) {
        firstFail = false
        throw new Error('pg-boss transient failure')
      }
      return opts?.id ?? 'ok'
    })
    const boss = { send } as unknown as Pick<PgBoss, 'send'>

    await expect(drainRenderOutbox(executor, boss)).rejects.toThrow('pg-boss transient failure')

    // Row 1 failed and was released (dispatched_at null, lease_until null, last_error set, attempts 1)
    // Rows 2 and 3 were NOT stranded — they were dispatched in the same batch!
    const states = (
      await db.query<{
        id: string
        dispatched_at: string | null
        lease_owner: string | null
        lease_until: string | null
        attempts: number
        last_error: string | null
      }>('select id, dispatched_at, lease_owner, lease_until, attempts, last_error from public.render_outbox order by priority desc')
    ).rows

    expect(states[0]).toMatchObject({
      id: ids[0],
      dispatched_at: null,
      lease_owner: null,
      lease_until: null,
      attempts: 1,
      last_error: 'pg-boss transient failure',
    })
    expect(states[1].dispatched_at).not.toBeNull()
    expect(states[2].dispatched_at).not.toBeNull()

    // Next tick immediately re-drains row 1 cleanly
    const retryCount = await drainRenderOutbox(executor, boss)
    expect(retryCount).toBe(1)
    const row1After = (
      await db.query<{ dispatched_at: string | null; attempts: number; last_error: string | null }>(
        'select dispatched_at, attempts, last_error from public.render_outbox where id = $1',
        [ids[0]],
      )
    ).rows[0]
    expect(row1After.dispatched_at).not.toBeNull()
    expect(row1After.attempts).toBe(2)
    expect(row1After.last_error).toBeNull()
  })

  it('4) re-claims crashed-worker outbox row after lease expiry using the same deterministic id', async () => {
    await db.query('delete from public.render_outbox')
    const ins = await db.query<{ id: string }>(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ('render.orchestrate', $1, $2::jsonb, 1)
       returning id`,
      [preExistingRenderId, JSON.stringify({ renderId: preExistingRenderId })],
    )
    const rowId = ins.rows[0].id
    const t0 = new Date('2026-12-24T00:00:00.000Z')

    // Worker A claims row then crashes before boss.send
    const claimed = await claimRenderOutbox(executor, { now: t0, leaseSeconds: 30, owner: 'worker-crashed' })
    expect(claimed).toHaveLength(1)
    expect(claimed[0]).toMatchObject({ id: rowId, attempts: 1, lease_owner: 'worker-crashed' })

    const send = vi.fn(async () => rowId)
    const boss = { send } as unknown as Pick<PgBoss, 'send'>

    // Before lease_until: nothing claimed/sent
    const beforeExpiry = await drainRenderOutbox(executor, boss, {
      now: new Date(t0.getTime() + 15_000),
      leaseSeconds: 30,
      owner: 'worker-b',
    })
    expect(beforeExpiry).toBe(0)
    expect(send).not.toHaveBeenCalled()

    // At/after lease_until: re-claimed with attempts=2 and sent once with the same deterministic id
    const afterExpiry = await drainRenderOutbox(executor, boss, {
      now: new Date(t0.getTime() + 31_000),
      leaseSeconds: 30,
      owner: 'worker-b',
    })
    expect(afterExpiry).toBe(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      'render.orchestrate',
      { renderId: preExistingRenderId },
      { id: rowId, priority: 1, singletonKey: `render.orchestrate:${preExistingRenderId}` },
    )
    const finalRow = (
      await db.query<{ dispatched_at: string | null; attempts: number }>(
        'select dispatched_at, attempts from public.render_outbox where id = $1',
        [rowId],
      )
    ).rows[0]
    expect(finalRow.dispatched_at).not.toBeNull()
    expect(finalRow.attempts).toBe(2)
  })

  it('5) prevents a second concurrent drain from claiming rows under an active lease', async () => {
    await db.query('delete from public.render_outbox')
    await db.query(
      `insert into public.render_outbox (queue, render_id, payload, priority)
       values ('render.orchestrate', null, '{}'::jsonb, 1)`,
    )
    const t0 = new Date('2026-12-24T01:00:00.000Z')
    const claimed1 = await claimRenderOutbox(executor, { now: t0, leaseSeconds: 30, owner: 'worker-1' })
    expect(claimed1).toHaveLength(1)

    const send2 = vi.fn()
    const drained2 = await drainRenderOutbox(executor, { send: send2 } as unknown as Pick<PgBoss, 'send'>, {
      now: new Date(t0.getTime() + 5_000),
      leaseSeconds: 30,
      owner: 'worker-2',
    })
    expect(drained2).toBe(0)
    expect(send2).not.toHaveBeenCalled()
  })

  it('6) fails closed on retry (409 PROVIDER_CALL_UNRESOLVED) while a provider job is still in flight', async () => {
    const userId = await makeUser(db, 'retry-inflight')
    const { photoId } = await makeReadyPhotoWithConsent(db, userId)
    const { renderId } = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await executor.transaction(tx => bindFaces(tx, renderId))
    await db.query(`update public.renders set status = 'failed', stage = 'failed' where id = $1`, [renderId])
    await db.query('delete from public.render_outbox where render_id = $1', [renderId])
    await insertPendingCall(db, {
      key: JSON.stringify([renderId, 'swap', 0, 0]),
      renderId,
      provider: 'runpod',
      externalId: 'rp-job-inflight-1',
    })

    const poll = vi.fn(async () => ({ status: 'running' as const }))
    await expect(
      retryRender({
        executor,
        userId,
        renderId,
        provider: { name: 'runpod', poll },
      }),
    ).rejects.toMatchObject({ status: 409, code: 'PROVIDER_CALL_UNRESOLVED' })

    expect(poll).toHaveBeenCalledTimes(1)
    expect(poll).toHaveBeenCalledWith('rp-job-inflight-1', expect.any(AbortSignal))

    const r = (await db.query<{ status: string; attempt_count: number }>('select status, attempt_count from public.renders where id = $1', [renderId])).rows[0]
    expect(r).toEqual({ status: 'failed', attempt_count: 0 })
    const outbox = await db.query('select id from public.render_outbox where render_id = $1', [renderId])
    expect(outbox.rows).toHaveLength(0)
  })

  it('7) reconciles succeeded pending call on retry, settles cost_usd, and enqueues attempt_count+1 without re-billing old key', async () => {
    const userId = await makeUser(db, 'retry-succ')
    const { photoId } = await makeReadyPhotoWithConsent(db, userId)
    const { renderId } = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await executor.transaction(tx => bindFaces(tx, renderId))
    await db.query(`update public.renders set status = 'failed', stage = 'failed' where id = $1`, [renderId])
    await db.query('delete from public.render_outbox where render_id = $1', [renderId])
    const oldKey = JSON.stringify([renderId, 'swap', 0, 0])
    await insertPendingCall(db, {
      key: oldKey,
      renderId,
      provider: 'runpod',
      externalId: 'rp-job-done-1',
    })

    const poll = vi.fn(async () => ({ status: 'succeeded' as const, costUsd: 0.05 }))
    const retried = await retryRender({
      executor,
      userId,
      renderId,
      provider: { name: 'runpod', poll },
    })

    expect(retried).toEqual({ renderId, status: 'queued', attemptCount: 1 })
    const settledRow = (
      await db.query<{ status: string; cost_usd: string | null; raw_asset: string | null }>(
        'select status, cost_usd, raw_asset from public.provider_calls where idempotency_key = $1',
        [oldKey],
      )
    ).rows[0]
    expect(settledRow.status).toBe('success')
    expect(Number(settledRow.cost_usd)).toBeCloseTo(0.05, 6)
    expect(settledRow.raw_asset).toBeNull()

    const outbox = await db.query('select id from public.render_outbox where render_id = $1', [renderId])
    expect(outbox.rows).toHaveLength(1)

    // Repeat reconcile is idempotent (0 pending rows, poll not called again)
    const rep = await reconcilePendingProviderCalls(executor, { renderId, provider: { name: 'runpod', poll } })
    expect(rep).toEqual({ settled: [], unresolved: [] })
    expect(poll).toHaveBeenCalledTimes(1)
  })

  it('8) handles failed remote poll and null external_id grace window on retry', async () => {
    const userId = await makeUser(db, 'retry-grace')
    const { photoId } = await makeReadyPhotoWithConsent(db, userId)
    await db.query('update public.profiles set free_trial_used = true where id = $1', [userId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'Test pack', providerPaymentId: randomUUID() })

    // Part A: remote poll returns failed -> settled failed and retry proceeds
    const r1 = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await executor.transaction(tx => bindFaces(tx, r1.renderId))
    await db.query(`update public.renders set status = 'failed', stage = 'failed' where id = $1`, [r1.renderId])
    const key1 = JSON.stringify([r1.renderId, 'swap', 0, 0])
    await insertPendingCall(db, { key: key1, renderId: r1.renderId, provider: 'runpod', externalId: 'rp-fail-1' })

    const retry1 = await retryRender({
      executor,
      userId,
      renderId: r1.renderId,
      provider: { name: 'runpod', poll: async () => ({ status: 'failed', costUsd: 0.01 }) },
    })
    expect(retry1.attemptCount).toBe(1)
    const row1 = (await db.query<{ status: string; cost_usd: string }>('select status, cost_usd from public.provider_calls where idempotency_key = $1', [key1])).rows[0]
    expect(row1.status).toBe('failed')
    expect(Number(row1.cost_usd)).toBeCloseTo(0.01, 6)

    // Mark r1 ready so user can create r2 (free plan cap 1 active render)
    await db.query(`update public.renders set status = 'ready', stage = 'ready', progress = 100 where id = $1`, [r1.renderId])

    // Part B: null external_id within grace -> 409; past grace -> settled failed with cost_usd=null, retry proceeds
    const r2 = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await executor.transaction(tx => bindFaces(tx, r2.renderId))
    await db.query(`update public.renders set status = 'failed', stage = 'failed' where id = $1`, [r2.renderId])
    const key2 = JSON.stringify([r2.renderId, 'swap', 0, 0])
    const startedAt = new Date('2026-12-24T02:00:00.000Z')
    await insertPendingCall(db, { key: key2, renderId: r2.renderId, provider: 'runpod', externalId: null, startedAt })

    const noopPoll = vi.fn()
    await expect(
      retryRender({
        executor,
        userId,
        renderId: r2.renderId,
        provider: { name: 'runpod', poll: noopPoll },
        now: new Date(startedAt.getTime() + 60_000),
        graceSeconds: 120,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'PROVIDER_CALL_UNRESOLVED' })
    expect(noopPoll).not.toHaveBeenCalled()

    const retry2 = await retryRender({
      executor,
      userId,
      renderId: r2.renderId,
      provider: { name: 'runpod', poll: noopPoll },
      now: new Date(startedAt.getTime() + 180_000),
      graceSeconds: 120,
    })
    expect(retry2.attemptCount).toBe(1)
    expect(noopPoll).not.toHaveBeenCalled()
    const row2 = (await db.query<{ status: string; cost_usd: string | null }>('select status, cost_usd from public.provider_calls where idempotency_key = $1', [key2])).rows[0]
    expect(row2).toEqual({ status: 'failed', cost_usd: null })
  })

  it('9) resumes an in-flight swap after worker crash without calling provider.submit a second time', async () => {
    const userId = await makeUser(db, 'resume')
    const { photoId } = await makeReadyPhotoWithConsent(db, userId)
    const { renderId } = await createRenderJob({
      executor,
      userId,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoId],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    // Simulate previous worker crashed after submit + external_id + rendering transition
    await executor.transaction(tx => bindFaces(tx, renderId))
    await db.query(
      `update public.renders set status = 'rendering', stage = 'rendering', progress = 38, provider = 'runpod', provider_job_id = 'rp-resumed-job-9' where id = $1`,
      [renderId],
    )
    const callKey = JSON.stringify([renderId, 'swap', 0, 0])
    await insertPendingCall(db, {
      key: callKey,
      renderId,
      provider: 'runpod',
      externalId: 'rp-resumed-job-9',
    })

    const previewKey = `renders/${renderId}/preview_720.mp4`
    const cleanKey = `renders/${renderId}/clean_1080.mp4`
    const posterKey = `renders/${renderId}/poster.jpg`

    const submit = vi.fn(async () => ({ jobId: 'should-never-be-called' }))
    const poll = vi.fn(async () => ({
      status: 'succeeded' as const,
      costUsd: 0.04,
      outputs: {
        preview720Key: previewKey,
        clean1080Key: cleanKey,
        posterKey,
        bytes: { preview720: 1000, clean1080: 2000, poster: 500 },
      },
    }))
    const provider: SwapProvider = { name: 'runpod', submit, poll }
    const metaBuf = readFileSync('templates/beta/beta-explicit-solo/5s/metadata.json')
    const fakeR2 = {
      createPresignedGetUrl: async ({ key }: { key: string }) => ({ url: `https://r2.local/${key}`, bucket: 'b', key, expiresIn: 1800 }),
      createPresignedPutUrl: async ({ key }: { key: string }) => ({ url: `https://r2.local/${key}`, bucket: 'b', key, expiresIn: 1800 }),
      getBuffer: async ({ key }: { key: string }) => (key.endsWith('metadata.json') ? metaBuf : Buffer.alloc(0)),
      head: async ({ key }: { key: string }) => ({
        exists: true,
        contentLength: key === previewKey ? 1000 : key === cleanKey ? 2000 : 500,
      }),
    }

    const sampleMetrics = [
      Array.from({ length: 121 }, (_, index) => ({
        index,
        referenceId: photoId,
        arcfaceCosine: 0.82,
        runnerUpCosine: 0.25,
        flicker: 0.01,
        jitter: 0.002,
        seam: 0.01,
        skinDelta: 0.01,
        expressionRetention: 0.9,
      })),
    ]
    const review = {
      limits: { similarity: 0.6, margin: 0.1, flicker: 1, jitter: 1, seam: 1, skinDelta: 1, expressionRetention: 0.5 },
      inspect: vi.fn(async () => ({ score: 92, slots: sampleMetrics })),
    }

    const res = await orchestrateRender({
      executor,
      renderId,
      provider,
      review,
      r2: fakeR2,
      pollIntervalMs: 0,
    })

    expect(res.status).toBe('ready')
    expect(submit).not.toHaveBeenCalled()
    expect(poll).toHaveBeenCalledTimes(1)
    expect(poll).toHaveBeenCalledWith('rp-resumed-job-9', expect.any(AbortSignal))

    const renderAfter = (await db.query<{ status: string; progress: number }>('select status, progress from public.renders where id = $1', [renderId])).rows[0]
    expect(renderAfter).toEqual({ status: 'ready', progress: 100 })

    const calls = (
      await db.query<{ idempotency_key: string; status: string; external_id: string | null; raw_asset: string | null }>(
        'select idempotency_key, status, external_id, raw_asset from public.provider_calls where render_id = $1',
        [renderId],
      )
    ).rows
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      idempotency_key: callKey,
      status: 'success',
      external_id: 'rp-resumed-job-9',
      raw_asset: cleanKey,
    })
  })

  it('10) reconciles pending calls during runRenderReaper, refunds stale renders, and survives poll errors', async () => {
    const now = new Date('2026-12-24T04:00:00.000Z')
    const staleAt = new Date(now.getTime() - 3600_000).toISOString()
    // Ensure renders from prior tests are terminal before testing reaper count
    await db.query(`update public.renders set status = 'ready', stage = 'ready', progress = 100 where status in ('queued','preprocessing','rendering','postprocessing','moderating')`)

    // Stale render A: pending call succeeds on poll -> call settled success, render failed + refunded
    const userA = await makeUser(db, 'reaper-a')
    await db.query('update public.profiles set free_trial_used = true where id = $1', [userA])
    await grantPurchase(executor, { userId: userA, amount: 500, label: 'Reaper A pack', providerPaymentId: randomUUID() })
    const { photoId: photoA } = await makeReadyPhotoWithConsent(db, userA)
    const rA = await createRenderJob({
      executor,
      userId: userA,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoA],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await db.query(`update public.renders set status = 'rendering', updated_at = $2::timestamptz where id = $1`, [rA.renderId, staleAt])
    const keyA = JSON.stringify([rA.renderId, 'swap', 0, 0])
    await insertPendingCall(db, { key: keyA, renderId: rA.renderId, provider: 'runpod', externalId: 'rp-reap-ok' })

    // Stale render B: poll throws network error -> must NOT abort reaping render B or A
    const userB = await makeUser(db, 'reaper-b')
    await db.query('update public.profiles set free_trial_used = true where id = $1', [userB])
    await grantPurchase(executor, { userId: userB, amount: 500, label: 'Reaper B pack', providerPaymentId: randomUUID() })
    const { photoId: photoB } = await makeReadyPhotoWithConsent(db, userB)
    const rB = await createRenderJob({
      executor,
      userId: userB,
      input: {
        source: 'scene',
        sceneSlug: 'soft-focus',
        durationSeconds: 5,
        quality: '720p',
        photoIds: [photoB],
        emailMeWhenReady: false,
        idempotencyKey: randomUUID(),
      },
    })
    await db.query(`update public.renders set status = 'rendering', updated_at = $2::timestamptz where id = $1`, [rB.renderId, staleAt])
    const keyB = JSON.stringify([rB.renderId, 'swap', 0, 0])
    await insertPendingCall(db, { key: keyB, renderId: rB.renderId, provider: 'runpod', externalId: 'rp-reap-err' })

    const poll = vi.fn(async (jobId: string) => {
      if (jobId === 'rp-reap-ok') return { status: 'succeeded' as const, costUsd: 0.04 }
      throw new Error('runpod 503')
    })

    const reaped1 = await runRenderReaper(executor, {
      now,
      timeoutSeconds: 1800,
      provider: { name: 'runpod', poll },
    })
    expect(reaped1.reaped).toBe(2)
    expect(new Set(reaped1.renderIds)).toEqual(new Set([rA.renderId, rB.renderId]))

    // Call A reconciled to success; Call B remains pending (poll threw) yet render B was still reaped + refunded
    const callA = (await db.query<{ status: string; cost_usd: string }>('select status, cost_usd from public.provider_calls where idempotency_key = $1', [keyA])).rows[0]
    expect(callA.status).toBe('success')
    expect(Number(callA.cost_usd)).toBeCloseTo(0.04, 6)

    const callB = (await db.query<{ status: string }>('select status from public.provider_calls where idempotency_key = $1', [keyB])).rows[0]
    expect(callB.status).toBe('pending')

    expect((await reconcile(executor, userA)).balance).toBe(500)
    expect((await reconcile(executor, userB)).balance).toBe(500)

    // Repeat reaper run is idempotent (0 reaped)
    const reaped2 = await runRenderReaper(executor, {
      now,
      timeoutSeconds: 1800,
      provider: { name: 'runpod', poll },
    })
    expect(reaped2.reaped).toBe(0)
  })
})
