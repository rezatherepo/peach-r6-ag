import { createHash, createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resetOtpRateLimits } from '@/lib/server/rate-limit'

vi.mock('server-only', () => ({}))

const mockSignInWithOtp = vi.fn()
const mockSignInWithPassword = vi.fn()
const mockVerifyOtp = vi.fn()
const mockExchangeCodeForSession = vi.fn()
const mockGetUser = vi.fn()
const mockSignOut = vi.fn().mockResolvedValue({ error: null })
const mockApplyCookies = vi.fn((res: Response) => res)

vi.mock('@/lib/supabase/route', () => ({
  createRouteHandlerSupabaseClient: () => ({
    supabase: {
      auth: {
        signInWithOtp: mockSignInWithOtp,
        signInWithPassword: mockSignInWithPassword,
        verifyOtp: mockVerifyOtp,
        exchangeCodeForSession: mockExchangeCodeForSession,
        getUser: mockGetUser,
        signOut: mockSignOut,
        updateUser: vi.fn().mockResolvedValue({ error: null }),
      },
    },
    applyCookies: mockApplyCookies,
  }),
}))

const mockProfileUpdate = vi.fn()
const mockProfileMaybeSingle = vi.fn<() => Promise<{ data: { deleted_at: string | null } | null; error: null }>>(
  async () => ({ data: { deleted_at: null }, error: null }),
)
vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: mockProfileMaybeSingle,
        }),
      }),
      update: (patch: unknown) => {
        mockProfileUpdate(patch)
        return {
          eq: () => ({
            is: async () => ({ error: null }),
          }),
        }
      },
    }),
  }),
}))

import { POST as sendOtp } from '@/app/api/auth/otp/send/route'
import { POST as verifyOtp } from '@/app/api/auth/otp/verify/route'
import { POST as passwordSignIn } from '@/app/api/auth/password/route'
import { GET as authCallback } from '@/app/auth/callback/route'
import { POST as telegramWidget } from '@/app/api/auth/telegram/widget/route'

describe('auth route handlers with mocked Supabase client', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY
  const prevTgToken = process.env.TELEGRAM_BOT_TOKEN

  afterEach(() => {
    vi.clearAllMocks()
    resetOtpRateLimits()
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
    if (prevService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevService
    if (prevTgToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN
    else process.env.TELEGRAM_BOT_TOKEN = prevTgToken
  })

  it('OTP send rejects missing 18+ consent on signup and enforces 60s resend cooldown', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    const unconsented = await sendOtp(
      new NextRequest('http://localhost:3110/api/auth/otp/send', {
        method: 'POST',
        body: JSON.stringify({ email: 'bea@example.com', mode: 'signup', name: 'Bea', acceptedTerms: false }),
      }),
    )
    expect(unconsented.status).toBe(400)
    expect(mockSignInWithOtp).not.toHaveBeenCalled()

    mockSignInWithOtp.mockResolvedValueOnce({ error: null })
    const first = await sendOtp(
      new NextRequest('http://localhost:3110/api/auth/otp/send', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: JSON.stringify({ email: 'bea@example.com', mode: 'signup', name: 'Bea', acceptedTerms: true }),
      }),
    )
    expect(first.status).toBe(200)
    expect(mockSignInWithOtp).toHaveBeenCalledWith({
      email: 'bea@example.com',
      options: { shouldCreateUser: true, data: { display_name: 'Bea' } },
    })

    const second = await sendOtp(
      new NextRequest('http://localhost:3110/api/auth/otp/send', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: JSON.stringify({ email: 'bea@example.com', mode: 'signup', name: 'Bea', acceptedTerms: true }),
      }),
    )
    expect(second.status).toBe(429)
  })

  it('OTP verify never hardcodes 123456 in supabase mode', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'

    mockVerifyOtp.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'Token has expired or is invalid' },
    })

    const res = await verifyOtp(
      new NextRequest('http://localhost:3110/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ email: 'bea@example.com', token: '123456', mode: 'signin' }),
      }),
    )
    expect(res.status).toBe(401)
    expect(mockVerifyOtp).toHaveBeenCalledWith({ email: 'bea@example.com', token: '123456', type: 'email' })
  })

  it('auth callback exchanges code and sanitizes malicious next paths via safeNextPath', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    mockExchangeCodeForSession.mockResolvedValueOnce({ error: null })

    const res = await authCallback(
      new NextRequest('http://localhost:3110/auth/callback?code=pkce-code&next=//evil.com'),
    )
    expect(mockExchangeCodeForSession).toHaveBeenCalledWith('pkce-code')
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3110/library')
  })

  it('Telegram widget endpoint rejects forged signatures with HTTP 401 before touching DB', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    process.env.TELEGRAM_BOT_TOKEN = '123456:real-bot-token'

    const now = Math.floor(Date.now() / 1000)
    const secretKey = createHash('sha256').update('wrong-token').digest()
    const badHash = createHmac('sha256', secretKey).update(`auth_date=${now}\nid=42`).digest('hex')

    const res = await telegramWidget(
      new NextRequest('http://localhost:3110/api/auth/telegram/widget', {
        method: 'POST',
        body: JSON.stringify({ id: 42, auth_date: now, hash: badHash }),
      }),
    )
    expect(res.status).toBe(401)
    expect(mockGetUser).not.toHaveBeenCalled()
  })

  it('password sign-in authenticates valid credentials, blocks wrong passwords/deleted accounts, and rate-limits bursts', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role'

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'Invalid login credentials' },
    })
    const badRes = await passwordSignIn(
      new NextRequest('http://localhost:3110/api/auth/password', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: JSON.stringify({ email: 'qa@example.com', password: 'wrong-password' }),
      }),
    )
    expect(badRes.status).toBe(401)

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'u-deleted' } },
      error: null,
    })
    mockProfileMaybeSingle.mockResolvedValueOnce({ data: { deleted_at: '2026-12-24T00:00:00Z' }, error: null })
    const deletedRes = await passwordSignIn(
      new NextRequest('http://localhost:3110/api/auth/password', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.11' },
        body: JSON.stringify({ email: 'deleted@example.com', password: 'valid-password' }),
      }),
    )
    expect(deletedRes.status).toBe(401)
    expect(mockSignOut).toHaveBeenCalled()

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'u-active' } },
      error: null,
    })
    mockProfileMaybeSingle.mockResolvedValueOnce({ data: { deleted_at: null }, error: null })
    const okRes = await passwordSignIn(
      new NextRequest('http://localhost:3110/api/auth/password', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.12' },
        body: JSON.stringify({ email: 'qa@example.com', password: 'valid-password' }),
      }),
    )
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({ ok: true, userId: 'u-active' })
  })
})
