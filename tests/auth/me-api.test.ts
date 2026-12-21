import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildProfileUpdate } from '@/lib/server/me-schema'
import { deleteMeAccount, fetchMePayload } from '@/lib/server/me-service'

vi.mock('server-only', () => ({}))

const mockGetUser = vi.fn()
const mockApplyCookies = vi.fn((res: Response) => res)
const mockUpdateEqIsSelectMaybeSingle = vi.fn()
const mockUpdatePayloadSpy = vi.fn()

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

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => ({
    from: () => ({
      update: (payload: unknown) => {
        mockUpdatePayloadSpy(payload)
        return {
          eq: () => ({
            is: () => ({
              select: () => ({
                maybeSingle: mockUpdateEqIsSelectMaybeSingle,
              }),
            }),
          }),
        }
      },
    }),
  }),
}))

import { PATCH } from '@/app/api/me/route'

describe('/api/me validation & mocked service checks', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  afterEach(() => {
    vi.clearAllMocks()
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  it('ignores role, plan, and peaches in PATCH payloads while keeping allowed profile columns', () => {
    const res = buildProfileUpdate({
      displayName: '  Sam  ',
      locale: 'fr',
      notificationPrefs: { product: true, email: false, marketing: false },
      role: 'admin',
      plan: 'pro',
      peaches: 99999,
      free_trial_used: false,
    })

    expect(res).toEqual({
      ok: true,
      updates: {
        display_name: 'Sam',
        locale: 'fr',
        notification_prefs: { product: true, email: false, marketing: false },
      },
    })
  })

  it('rejects empty display names, unsupported locales, or payloads with only disallowed fields', () => {
    expect(buildProfileUpdate({ displayName: '   ' }).ok).toBe(false)
    expect(buildProfileUpdate({ locale: 'xx' }).ok).toBe(false)
    expect(buildProfileUpdate({ role: 'admin', plan: 'pro', peaches: 1000 }).ok).toBe(false)
  })

  it('PATCH /api/me verifies auth and writes only stripped fields via mocked Supabase', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    // 1. Unauthenticated returns 401
    mockGetUser.mockResolvedValueOnce({ data: { user: null } })
    const unauth = await PATCH(
      new NextRequest('http://localhost:3110/api/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: 'Sam' }),
      }),
    )
    expect(unauth.status).toBe(401)

    // 2. Authenticated ignores role/plan/peaches and updates only display_name
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: 'user-123' } } })
    mockUpdateEqIsSelectMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 'user-123',
        display_name: 'Sam',
        email: 'sam@example.com',
        locale: 'en',
        role: 'user',
        plan: 'free',
        plan_status: 'active',
        plan_expires_at: null,
        free_trial_used: false,
        age_confirmed_at: null,
        terms_version: null,
        privacy_version: null,
        telegram_user_id: null,
        telegram_username: null,
        notification_prefs: { product: true, email: true, marketing: false },
        created_at: '2026-12-21T00:00:00.000Z',
      },
      error: null,
    })

    const res = await PATCH(
      new NextRequest('http://localhost:3110/api/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: 'Sam', role: 'admin', plan: 'pro', peaches: 50000 }),
      }),
    )
    expect(res.status).toBe(200)
    expect(mockUpdatePayloadSpy).toHaveBeenCalledWith({ display_name: 'Sam' })
    const json = (await res.json()) as { ok: boolean; profile: { role: string; planTier: string; name: string } }
    expect(json.profile.name).toBe('Sam')
    expect(json.profile.role).toBe('user')
    expect(json.profile.planTier).toBe('free')
  })

  it('fetchMePayload maps a fresh user profile with 0 peaches and empty notifications', async () => {
    const mockQuery = (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'u-fresh',
                  display_name: 'Bea',
                  email: 'bea@example.com',
                  locale: 'de',
                  role: 'user',
                  plan: 'free',
                  plan_status: 'active',
                  plan_expires_at: null,
                  free_trial_used: false,
                  age_confirmed_at: null,
                  terms_version: null,
                  privacy_version: null,
                  telegram_user_id: null,
                  telegram_username: null,
                  notification_prefs: { product: true, email: true, marketing: false },
                  created_at: '2026-12-21T00:00:00.000Z',
                  deleted_at: null,
                },
                error: null,
              }),
            }),
          }),
        }
      }
      if (table === 'peach_balances') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        }
      }
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        }),
      }
    }

    const res = await fetchMePayload({
      supabase: { from: mockQuery } as never,
      user: { id: 'u-fresh', email: 'bea@example.com', user_metadata: {} },
    })

    expect(res.status).toBe(200)
    if (res.status === 200) {
      expect(res.data.user.name).toBe('Bea')
      expect(res.data.user.peaches).toBe(0)
      expect(res.data.user.planTier).toBe('free')
      expect(res.data.user.plan).toBe('Starter')
      expect(res.data.user.notifications).toEqual([])
      expect(res.data.user.ledger).toEqual([])
    }
  })

  it('deleteMeAccount cancels subscriptions, anonymizes ledger/tickets, deletes lots before deleting auth user', async () => {
    const ops: string[] = []
    const deleteUser = vi.fn(async (id: string) => {
      ops.push(`auth.deleteUser:${id}`)
      return { error: null }
    })
    const signOut = vi.fn(async () => {
      ops.push('auth.signOut:global')
      return { error: null }
    })
    const adminFrom = (table: string) => ({
      update: (payload: unknown) => ({
        eq: () => {
          ops.push(`update:${table}:${JSON.stringify(payload)}`)
          return {
            in: async () => ({ error: null }),
          }
        },
      }),
      delete: () => ({
        eq: async () => {
          ops.push(`delete:${table}`)
          return { error: null }
        },
      }),
    })

    const res = await deleteMeAccount({
      supabase: { auth: { signOut } } as never,
      admin: { from: adminFrom, auth: { admin: { deleteUser } } } as never,
      userId: 'u-del-1',
    })

    expect(res).toEqual({ status: 200, r2PurgeDeferred: true })
    expect(deleteUser).toHaveBeenCalledWith('u-del-1')
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' })
    expect(ops.indexOf('delete:peach_lots')).toBeLessThan(ops.indexOf('auth.deleteUser:u-del-1'))
    expect(ops.some(op => op.startsWith('update:peach_ledger:'))).toBe(true)
  })
})
