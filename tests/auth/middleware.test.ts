import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { safeNextPath } from '@/lib/safe-next'
import { buildSignInRedirectUrl, evaluateRouteAccess, isProtectedPath } from '@/lib/supabase/middleware-auth'

const mockGetUser = vi.fn()
const mockMaybeSingle = vi.fn()

vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getUser: mockGetUser,
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: mockMaybeSingle,
        }),
      }),
    }),
  }),
}))

import { middleware } from '@/middleware'

describe('middleware access policy & safe-next round-trip', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  afterEach(() => {
    mockGetUser.mockReset()
    mockMaybeSingle.mockReset()
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  it('protects all expected customer and admin paths while leaving public routes open', () => {
    for (const p of ['/library', '/account', '/peaches', '/notifications', '/jobs/render-4821', '/create/soft-focus', '/create/freeform', '/invite', '/admin']) {
      expect(isProtectedPath(p), p).toBe(true)
    }
    for (const p of ['/', '/scenes/soft-focus', '/signin', '/signup', '/faq', '/support', '/report', '/terms', '/privacy']) {
      expect(isProtectedPath(p), p).toBe(false)
    }
  })

  it('round-trips next query safely from middleware redirect back into safeNextPath', () => {
    const redirectLocation = buildSignInRedirectUrl('/jobs/render-4821', '?tab=events')
    expect(redirectLocation).toBe('/signin?next=%2Fjobs%2Frender-4821%3Ftab%3Devents')

    const parsed = new URL(redirectLocation, 'http://localhost:3110')
    expect(parsed.pathname).toBe('/signin')
    expect(safeNextPath(parsed.searchParams.get('next'))).toBe('/jobs/render-4821?tab=events')

    // Protocol-relative attack rejected even inside buildSignInRedirectUrl
    const forged = buildSignInRedirectUrl('//evil.com', '')
    const parsedForged = new URL(forged, 'http://localhost:3110')
    expect(safeNextPath(parsedForged.searchParams.get('next'))).toBe('/library')
  })

  it('enforces the /admin role gate for non-operators vs operator/admin', () => {
    expect(
      evaluateRouteAccess({ mode: 'supabase', pathname: '/admin', authenticated: true, role: 'user' }),
    ).toEqual({ action: 'forbidden' })

    expect(
      evaluateRouteAccess({ mode: 'supabase', pathname: '/admin', authenticated: true, role: 'operator' }),
    ).toEqual({ action: 'allow' })

    expect(
      evaluateRouteAccess({ mode: 'supabase', pathname: '/admin', authenticated: true, role: 'admin' }),
    ).toEqual({ action: 'allow' })
  })

  it('passes through in demo mode and redirects/forbids properly in supabase mode via middleware()', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    const demoRes = await middleware(new NextRequest('http://localhost:3110/admin'))
    expect(demoRes.status).toBe(200)
    expect(mockGetUser).not.toHaveBeenCalled()

    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    // 1. Signed-out visitor hitting /library?filter=ready -> redirect to /signin?next=...
    mockGetUser.mockResolvedValueOnce({ data: { user: null } })
    const unauthRes = await middleware(new NextRequest('http://localhost:3110/library?filter=ready'))
    expect(unauthRes.status).toBe(307)
    expect(unauthRes.headers.get('location')).toBe(
      'http://localhost:3110/signin?next=%2Flibrary%3Ffilter%3Dready',
    )

    // 2. Signed-in non-operator on /admin -> 403 rewrite to /forbidden
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: 'u-1' } } })
    mockMaybeSingle.mockResolvedValueOnce({ data: { role: 'user', deleted_at: null } })
    const userAdminRes = await middleware(new NextRequest('http://localhost:3110/admin'))
    expect(userAdminRes.status).toBe(403)
    expect(userAdminRes.headers.get('x-middleware-rewrite')).toBe('http://localhost:3110/forbidden')

    // 3. Signed-in operator on /admin -> allowed
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: 'u-2' } } })
    mockMaybeSingle.mockResolvedValueOnce({ data: { role: 'operator', deleted_at: null } })
    const opAdminRes = await middleware(new NextRequest('http://localhost:3110/admin'))
    expect(opAdminRes.status).toBe(200)
  })
})
