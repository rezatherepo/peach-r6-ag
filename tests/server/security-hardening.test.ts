import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildCatalogSeedSql } from '@/lib/db/seed'

vi.mock('server-only', () => ({}))

const mockGetUser = vi.fn()
const mockApplyCookies = vi.fn((res: Response) => res)
let activeTestExecutor: unknown = null

vi.mock('@/lib/supabase/route', () => ({
  createRouteHandlerSupabaseClient: () => ({
    supabase: {
      auth: {
        getUser: mockGetUser,
        signOut: vi.fn().mockResolvedValue({ error: null }),
      },
    },
    applyCookies: mockApplyCookies,
  }),
}))

vi.mock('@/lib/server/ledger', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/ledger')>('@/lib/server/ledger')
  return {
    ...actual,
    createPostgresExecutor: () => activeTestExecutor,
  }
})

import { POST as adminConsentPOST } from '@/app/api/admin/consent/route'
import { DELETE as meDELETE, PATCH as mePATCH } from '@/app/api/me/route'
import { POST as nowpaymentsWebhookPOST } from '@/app/api/webhooks/nowpayments/route'
import { POST as providerWebhookPOST } from '@/app/api/webhooks/provider/[provider]/route'
import { POST as telegramWebhookPOST } from '@/app/api/webhooks/telegram/route'
import { createPgliteExecutor, grantPurchase, holdForRender, reconcile, type SqlExecutor } from '@/lib/server/ledger'
import { deleteMeAccount } from '@/lib/server/me-service'
import {
  computeNowpaymentsSignature,
  createCryptoOrderAndPayment,
  handleNowpaymentsIpn,
} from '@/lib/server/payments/nowpayments'
import { createStarsOrderAndInvoice, handleTelegramPaymentUpdate } from '@/lib/server/payments/stars'
import { checkSameOrigin, MAX_WEBHOOK_BODY_BYTES } from '@/lib/server/request-security'
import type { R2Storage } from '@/lib/storage/r2'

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
  create role anon;
  create role authenticated;
  create role service_role;
`

const MIGRATIONS = [
  '0001_init.sql',
  '0002_phase4_and_trio_inputs.sql',
  '0003_phase7_renders_templates_realtime.sql',
  '0004_provider_calls.sql',
  '0005_face_consent.sql',
  '0006_live_benchmark.sql',
  '0007_consent_lifecycle.sql',
  '0008_benchmark_delivery.sql',
  '0009_consent_lifecycle.sql',
  '0010_security_hardening.sql',
] as const

describe('Gap #6 security hardening (migration 0010, webhooks, CSRF, account R2 purge)', () => {
  const prevEnv = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    RUNPOD_WEBHOOK_SECRET: process.env.RUNPOD_WEBHOOK_SECRET,
    NOWPAYMENTS_IPN_SECRET: process.env.NOWPAYMENTS_IPN_SECRET,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
  }
  let db: PGlite
  let executor: SqlExecutor
  let userId: string
  let staffId: string

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUBS)
    // Simulate pre-0010 staging state where _peach_migrations existed without RLS and had client privileges
    await db.exec(`
      create table public._peach_migrations (
        filename text primary key,
        applied_at timestamptz not null default now()
      );
      grant select, truncate, trigger, references on public._peach_migrations to anon, authenticated;
    `)
    for (const file of MIGRATIONS) {
      const sql = readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), 'utf8')
      if (file === '0005_face_consent.sql') {
        await db.exec(buildCatalogSeedSql())
      }
      if (file === '0010_security_hardening.sql') {
        // Simulate Supabase's default TRUNCATE/TRIGGER/REFERENCES grants on existing tables before 0010
        await db.exec('grant truncate, trigger, references on all tables in schema public to anon, authenticated')
      }
      await db.exec(sql)
    }
    executor = createPgliteExecutor(db)
    activeTestExecutor = executor
    userId = randomUUID()
    staffId = randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
      userId,
      'sec-user@example.test',
      staffId,
      'sec-staff@example.test',
    ])
    await db.query("update public.profiles set role = 'operator' where id = $1", [staffId])
    await grantPurchase(executor, { userId, amount: 1000, label: 'Seed', providerPaymentId: randomUUID() })
  }, 60_000)

  afterEach(() => {
    vi.clearAllMocks()
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  afterAll(async () => {
    await db.close()
  })

  it('0010 locks down _peach_migrations, strips TRUNCATE/TRIGGER/REFERENCES, pins set_updated_at search_path, and preserves profile updates', async () => {
    // 1. Every public table including _peach_migrations has RLS enabled
    const noRls = await db.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
    )
    expect(noRls.rows).toEqual([])

    // 2. Zero TRUNCATE / TRIGGER / REFERENCES grants for anon or authenticated anywhere in public
    const badPrivs = await db.query<{ table_name: string; grantee: string; privilege_type: string }>(
      `select table_name, grantee, privilege_type
       from information_schema.role_table_grants
       where table_schema = 'public'
         and grantee in ('anon', 'authenticated')
         and privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES', 'INSERT', 'DELETE')`,
    )
    expect(badPrivs.rows).toEqual([])

    // 3. Server-only tables inaccessible to both anon and authenticated
    const serverOnly = [
      '_peach_migrations',
      'consent',
      'faces',
      'consent_events',
      'provider_calls',
      'render_outbox',
      'payment_events',
      'analytics_events',
    ]
    for (const role of ['anon', 'authenticated'] as const) {
      await db.exec(`set role ${role}`)
      for (const t of serverOnly) {
        await expect(db.query(`select count(*) from public.${t}`)).rejects.toThrow()
      }
      await db.exec('reset role')
    }

    // 4. Function search_path & execute privileges
    const fnRes = await db.query<{
      proname: string
      proconfig: string[] | null
      anon_exec: boolean
      auth_exec: boolean
    }>(
      `select p.proname, p.proconfig,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname in ('set_updated_at', 'handle_new_user', 'is_staff', 'is_admin', 'withdraw_photo_grants')
       order by p.proname`,
    )
    const byName = Object.fromEntries(fnRes.rows.map(r => [r.proname, r]))
    expect(byName.set_updated_at.proconfig).toContain('search_path=""')
    expect(byName.set_updated_at.anon_exec).toBe(false)
    expect(byName.set_updated_at.auth_exec).toBe(false)
    expect(byName.handle_new_user.anon_exec).toBe(false)
    expect(byName.handle_new_user.auth_exec).toBe(false)
    expect(byName.withdraw_photo_grants.auth_exec).toBe(false)
    expect(byName.is_staff.anon_exec).toBe(false)
    expect(byName.is_staff.auth_exec).toBe(true)
    expect(byName.is_admin.anon_exec).toBe(false)
    expect(byName.is_admin.auth_exec).toBe(true)

    // 5. Updating allowed profile column as authenticated STILL fires set_updated_at trigger cleanly
    await db.exec('set role authenticated')
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId])
    const upd = await db.query<{ display_name: string }>(
      "update public.profiles set display_name = 'Updated OK' where id = $1 returning display_name",
      [userId],
    )
    expect(upd.rows).toEqual([{ display_name: 'Updated OK' }])
    // Escalating role is still rejected
    await expect(db.query("update public.profiles set role = 'admin' where id = $1", [userId])).rejects.toThrow()
    await db.exec('reset role')
  })

  it('hardens RunPod webhook against bad signatures, oversized payloads, invalid bodies, and replay', async () => {
    const secret = 'runpod-test-secret-123'
    process.env.RUNPOD_WEBHOOK_SECRET = secret

    // Oversized body -> 413
    const huge = 'x'.repeat(MAX_WEBHOOK_BODY_BYTES + 10)
    const r413 = await providerWebhookPOST(
      new NextRequest('http://localhost:3110/api/webhooks/provider/runpod', { method: 'POST', body: huge }),
      { params: Promise.resolve({ provider: 'runpod' }) },
    )
    expect(r413.status).toBe(413)

    // Invalid payload with valid signature -> 400 with clean non-verbose error
    const badJson = JSON.stringify({ jobId: '', status: 'bogus' })
    const badSig = createHmac('sha256', secret).update(badJson).digest('hex')
    const r400 = await providerWebhookPOST(
      new NextRequest('http://localhost:3110/api/webhooks/provider/runpod', {
        method: 'POST',
        body: badJson,
        headers: { 'x-peach-signature': `sha256=${badSig}` },
      }),
      { params: Promise.resolve({ provider: 'runpod' }) },
    )
    expect(r400.status).toBe(400)
    expect(await r400.json()).toEqual({ code: 'INVALID_PAYLOAD', error: 'Invalid webhook payload.' })

    // Create a rendering job with hold and verify failed webhook refunds once, replay returns 404
    const renderId = randomUUID()
    const jobId = `rp-job-${randomUUID()}`
    await db.query(
      `insert into public.renders (id, user_id, kind, source, scene_id, quality, status, peaches_cost, provider, provider_job_id)
       values ($1, $2, 'video', 'scene', 'soft-focus', '720p', 'rendering', 200, 'runpod', $3)`,
      [renderId, userId, jobId],
    )
    await holdForRender(executor, userId, renderId, 200)
    expect((await reconcile(executor, userId)).balance).toBe(800)

    // Succeeded webhook never bypasses worker QA/capture (status remains rendering)
    const okBody = JSON.stringify({ jobId, status: 'succeeded' })
    const okSig = createHmac('sha256', secret).update(okBody).digest('hex')
    const rSucc = await providerWebhookPOST(
      new NextRequest('http://localhost:3110/api/webhooks/provider/runpod', {
        method: 'POST',
        body: okBody,
        headers: { 'x-peach-signature': okSig },
      }),
      { params: Promise.resolve({ provider: 'runpod' }) },
    )
    expect(rSucc.status).toBe(200)
    expect((await db.query<{ status: string }>('select status from public.renders where id = $1', [renderId])).rows[0].status).toBe(
      'rendering',
    )

    // Failed webhook refunds once; duplicate replay returns 404 without double-refunding
    const failBody = JSON.stringify({ jobId, status: 'failed', error: 'GPU OOM' })
    const failSig = createHmac('sha256', secret).update(failBody).digest('hex')
    const mkFailReq = () =>
      providerWebhookPOST(
        new NextRequest('http://localhost:3110/api/webhooks/provider/runpod', {
          method: 'POST',
          body: failBody,
          headers: { 'x-peach-signature': failSig },
        }),
        { params: Promise.resolve({ provider: 'runpod' }) },
      )
    expect((await mkFailReq()).status).toBe(200)
    expect((await mkFailReq()).status).toBe(404)
    expect((await reconcile(executor, userId)).balance).toBe(1000)
  })

  it('hardens NOWPayments and Telegram webhooks against invalid orders, mismatched payments/amounts, and oversized payloads', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    process.env.NOWPAYMENTS_IPN_SECRET = 'np-sec-1'
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-sec-1'

    const huge = 'a'.repeat(MAX_WEBHOOK_BODY_BYTES + 10)
    expect(
      (await nowpaymentsWebhookPOST(new NextRequest('http://localhost:3110/api/webhooks/nowpayments', { method: 'POST', body: huge })))
        .status,
    ).toBe(413)
    expect(
      (
        await telegramWebhookPOST(
          new NextRequest('http://localhost:3110/api/webhooks/telegram', {
            method: 'POST',
            body: huge,
            headers: { 'x-telegram-bot-api-secret-token': 'tg-sec-1' },
          }),
        )
      ).status,
    ).toBe(413)

    // NOWPayments: non-UUID order_id -> 400; unknown UUID order_id -> 404 (not FK 500)
    const badOrder = { payment_id: 'p1', order_id: 'not-a-uuid', payment_status: 'finished' }
    expect(
      await handleNowpaymentsIpn({
        executor,
        payload: badOrder,
        signature: computeNowpaymentsSignature(badOrder, 'np-sec-1'),
        ipnSecret: 'np-sec-1',
      }),
    ).toMatchObject({ status: 400 })

    const missingOrder = { payment_id: 'p1', order_id: randomUUID(), payment_status: 'finished' }
    expect(
      await handleNowpaymentsIpn({
        executor,
        payload: missingOrder,
        signature: computeNowpaymentsSignature(missingOrder, 'np-sec-1'),
        ipnSecret: 'np-sec-1',
      }),
    ).toMatchObject({ status: 404 })

    // Create a real NOWPayments order and verify payment_id mismatch and price_amount underpayment are rejected
    const createdNp = await createCryptoOrderAndPayment({
      executor,
      userId,
      body: { kind: 'pack', sku: 'pack_500', currency: 'USDT-TRC20' },
      callbackUrl: 'https://peach.example/api/webhooks/nowpayments',
      apiKey: 'np-key',
      payoutAddresses: { 'USDT-TRC20': 'TAddr' },
      fetchFn: (async () =>
        new Response(JSON.stringify({ payment_id: 'np-bound-1', pay_address: 'TDep', pay_amount: 4.99 }), {
          status: 200,
        })) as typeof fetch,
    })
    expect(createdNp.status).toBe(200)
    if (createdNp.status !== 200) throw new Error('expected np order')

    const wrongPid = { payment_id: 'np-other-999', order_id: createdNp.orderId, payment_status: 'finished' }
    expect(
      await handleNowpaymentsIpn({
        executor,
        payload: wrongPid,
        signature: computeNowpaymentsSignature(wrongPid, 'np-sec-1'),
        ipnSecret: 'np-sec-1',
      }),
    ).toMatchObject({ status: 400, error: 'Payment ID mismatch for order' })

    const underpaid = { payment_id: 'np-bound-1', order_id: createdNp.orderId, payment_status: 'finished', price_amount: 0.5 }
    expect(
      await handleNowpaymentsIpn({
        executor,
        payload: underpaid,
        signature: computeNowpaymentsSignature(underpaid, 'np-sec-1'),
        ipnSecret: 'np-sec-1',
      }),
    ).toMatchObject({ status: 400, error: 'Paid amount does not cover order total' })

    // Telegram Stars: mismatched total_amount and non-pending order rejected without crediting
    const createdTg = await createStarsOrderAndInvoice({
      executor,
      userId,
      body: { kind: 'pack', sku: 'pack_500' },
      botToken: '123:TEST',
      fetchFn: (async () => new Response(JSON.stringify({ ok: true, result: 'https://t.me/$inv' }), { status: 200 })) as typeof fetch,
    })
    expect(createdTg.status).toBe(200)
    if (createdTg.status !== 200) throw new Error('expected tg order')

    const tgPayload = JSON.stringify({ orderId: createdTg.orderId, userId, kind: 'pack', sku: 'pack_500', interval: null })
    const badAmount = await handleTelegramPaymentUpdate({
      executor,
      update: {
        message: {
          successful_payment: {
            currency: 'XTR',
            total_amount: 1,
            invoice_payload: tgPayload,
            telegram_payment_charge_id: 'tg_tampered_1',
          },
        },
      },
      botToken: '123:TEST',
    })
    expect(badAmount).toMatchObject({ handled: true, type: 'successful_payment', error: 'amount_mismatch' })

    await db.query("update public.orders set status = 'failed' where id = $1", [createdTg.orderId])
    const failedOrderPay = await handleTelegramPaymentUpdate({
      executor,
      update: {
        message: {
          successful_payment: {
            currency: 'XTR',
            total_amount: createdTg.stars,
            invoice_payload: tgPayload,
            telegram_payment_charge_id: 'tg_failed_1',
          },
        },
      },
      botToken: '123:TEST',
    })
    expect(failedOrderPay).toMatchObject({ handled: true, type: 'successful_payment', error: 'order_not_pending' })
    expect((await reconcile(executor, userId)).balance).toBe(1000)
  })

  it('enforces same-origin CSRF protection on mutating cookie routes while allowing same-origin and safe GET requests', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.peach.test'

    // Unit checks on checkSameOrigin
    expect(
      checkSameOrigin(
        new NextRequest('https://app.peach.test/api/me', {
          method: 'GET',
          headers: { 'sec-fetch-site': 'cross-site' },
        }),
      ),
    ).toBeNull()
    expect(
      checkSameOrigin(
        new NextRequest('https://app.peach.test/api/me', {
          method: 'POST',
          headers: { origin: 'https://app.peach.test', 'sec-fetch-site': 'same-origin' },
        }),
      ),
    ).toBeNull()
    expect(
      checkSameOrigin(
        new NextRequest('https://app.peach.test/api/me', {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        }),
      )?.status,
    ).toBe(403)
    expect(
      checkSameOrigin(
        new NextRequest('https://app.peach.test/api/me', {
          method: 'DELETE',
          headers: { origin: 'null' },
        }),
      )?.status,
    ).toBe(403)
    expect(
      checkSameOrigin(
        new NextRequest('https://app.peach.test/api/me', {
          method: 'PATCH',
          headers: { 'sec-fetch-site': 'cross-site' },
        }),
      )?.status,
    ).toBe(403)

    // Route-level enforcement on /api/admin/consent and /api/me before DB/auth side effects
    mockGetUser.mockResolvedValue({ data: { user: { id: staffId } } })
    const adminCsrf = await adminConsentPOST(
      new NextRequest('http://localhost:3110/api/admin/consent', {
        method: 'POST',
        body: '{}',
        headers: { origin: 'https://evil.example' },
      }),
    )
    expect(adminCsrf.status).toBe(403)
    expect(await adminCsrf.json()).toMatchObject({ code: 'CSRF_FORBIDDEN' })

    const mePatchCsrf = await mePATCH(
      new NextRequest('http://localhost:3110/api/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: 'Hack' }),
        headers: { 'sec-fetch-site': 'cross-site' },
      }),
    )
    expect(mePatchCsrf.status).toBe(403)

    const meDeleteCsrf = await meDELETE(
      new NextRequest('http://localhost:3110/api/me', {
        method: 'DELETE',
        headers: { origin: 'https://evil.example' },
      }),
    )
    expect(meDeleteCsrf.status).toBe(403)
  })

  it('deleteMeAccount purges uploads, legacy user renders, per-render prefixes, and private R2 vault keys', async () => {
    const deletedPrefixes: Array<{ bucket: string; prefix: string }> = []
    const deletedKeys: Array<{ bucket: string; key: string }> = []
    const mockR2 = {
      resolveBucket: (b: string) => (b === 'uploads' ? 'peach-uploads-dev' : 'peach-renders-dev'),
      deletePrefix: vi.fn(async (p: { bucket: string; prefix: string }) => {
        deletedPrefixes.push(p)
        return { deleted: 1 }
      }),
      delete: vi.fn(async (p: { bucket: string; key: string }) => {
        deletedKeys.push(p)
      }),
    } as unknown as R2Storage

    const adminFrom = (table: string) => ({
      select: () => ({
        eq: async () => {
          if (table === 'renders') return { data: [{ id: 'r-alpha' }, { id: 'r-beta' }], error: null }
          if (table === 'photos') return { data: [{ id: 'p-1' }], error: null }
          return { data: [], error: null }
        },
        in: async () => {
          if (table === 'consent') {
            return {
              data: [
                { evidence_ref: 'r2://peach-uploads-dev/vault/user-evidence.json' },
                { evidence_ref: 'external-kyc:opaque-99' },
              ],
              error: null,
            }
          }
          return { data: [], error: null }
        },
      }),
      update: () => ({
        eq: () => ({
          in: async () => ({ error: null }),
        }),
      }),
      delete: () => ({
        eq: async () => ({ error: null }),
      }),
    })

    const res = await deleteMeAccount({
      supabase: { auth: { signOut: vi.fn().mockResolvedValue({ error: null }) } } as never,
      admin: { from: adminFrom, auth: { admin: { deleteUser: vi.fn().mockResolvedValue({ error: null }) } } } as never,
      userId: 'u-purge-1',
      r2: mockR2,
    })

    expect(res).toEqual({ status: 200, r2PurgeDeferred: false })
    expect(deletedPrefixes).toEqual(
      expect.arrayContaining([
        { bucket: 'uploads', prefix: 'uploads/u-purge-1/' },
        { bucket: 'renders', prefix: 'renders/u-purge-1/' },
        { bucket: 'renders', prefix: 'renders/r-alpha/' },
        { bucket: 'renders', prefix: 'renders/r-beta/' },
      ]),
    )
    expect(deletedKeys).toEqual([{ bucket: 'uploads', key: 'vault/user-evidence.json' }])
  })
})
