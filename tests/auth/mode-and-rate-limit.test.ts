import { afterEach, describe, expect, it } from 'vitest'
import { getAuthMode, resolveAuthMode } from '@/lib/supabase/mode'
import { checkOtpRateLimit, checkPasswordRateLimit, resetOtpRateLimits } from '@/lib/server/rate-limit'

describe('auth mode selection (demo vs supabase)', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey
  })

  it('defaults to demo when either Supabase public env var is missing or blank', () => {
    expect(resolveAuthMode({ url: undefined, anonKey: undefined })).toBe('demo')
    expect(resolveAuthMode({ url: 'https://demo.supabase.co', anonKey: '   ' })).toBe('demo')
    expect(resolveAuthMode({ url: '', anonKey: 'anon-key' })).toBe('demo')
  })

  it('selects supabase when both URL and anon key are present', () => {
    expect(resolveAuthMode({ url: 'https://demo.supabase.co', anonKey: 'eyJ-anon' })).toBe('supabase')

    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    expect(getAuthMode()).toBe('demo')

    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
    expect(getAuthMode()).toBe('supabase')
  })
})

describe('OTP send/resend rate limiter', () => {
  afterEach(() => {
    resetOtpRateLimits()
  })

  it('enforces a 60s cooldown per email + IP and resets after the window', () => {
    const t0 = 1_700_000_000_000
    expect(checkOtpRateLimit({ email: 'Alex@example.com', ip: '1.2.3.4', nowMs: t0 })).toEqual({ allowed: true })

    const blocked = checkOtpRateLimit({ email: 'alex@example.com', ip: '1.2.3.4', nowMs: t0 + 15_000 })
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 45 })

    // Different email from the same IP is allowed under the burst cap
    expect(checkOtpRateLimit({ email: 'bea@example.com', ip: '1.2.3.4', nowMs: t0 + 15_000 })).toEqual({ allowed: true })

    // Same pair succeeds once cooldown elapses
    expect(checkOtpRateLimit({ email: 'alex@example.com', ip: '1.2.3.4', nowMs: t0 + 60_000 })).toEqual({ allowed: true })
  })

  it('caps excessive requests across different emails from the same IP', () => {
    const t0 = 1_700_000_000_000
    for (let i = 0; i < 10; i++) {
      expect(checkOtpRateLimit({ email: `u${i}@example.com`, ip: '9.9.9.9', nowMs: t0, ipBurstLimit: 10 })).toEqual({ allowed: true })
    }
    const burst = checkOtpRateLimit({ email: 'u10@example.com', ip: '9.9.9.9', nowMs: t0 + 5_000, ipBurstLimit: 10 })
    expect(burst.allowed).toBe(false)
  })

  it('enforces password sign-in burst limits per email + IP pair and resets after window', () => {
    const t0 = 1_700_000_000_000
    for (let i = 0; i < 3; i++) {
      expect(
        checkPasswordRateLimit({ email: 'qa@example.com', ip: '2.2.2.2', nowMs: t0, windowMs: 60_000, pairLimit: 3 }),
      ).toEqual({ allowed: true })
    }
    const blocked = checkPasswordRateLimit({
      email: 'qa@example.com',
      ip: '2.2.2.2',
      nowMs: t0 + 10_000,
      windowMs: 60_000,
      pairLimit: 3,
    })
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 50 })

    expect(
      checkPasswordRateLimit({
        email: 'qa@example.com',
        ip: '2.2.2.2',
        nowMs: t0 + 60_000,
        windowMs: 60_000,
        pairLimit: 3,
      }),
    ).toEqual({ allowed: true })
  })
})
