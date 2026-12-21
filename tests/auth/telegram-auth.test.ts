import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  extractTelegramStartToken,
  timingSafeTokenEqual,
  verifyTelegramWidgetAuth,
} from '@/lib/telegram-auth'

function signTelegramPayload(fields: Record<string, string | number>, botToken: string) {
  const dataCheckString = Object.keys(fields)
    .sort()
    .map(key => `${key}=${fields[key]}`)
    .join('\n')
  const secretKey = createHash('sha256').update(botToken).digest()
  const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex')
  return { ...fields, hash }
}

describe('Telegram Login Widget HMAC verification', () => {
  const botToken = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11'
  const now = 1_766_300_000

  it('accepts a valid freshly signed payload', () => {
    const payload = signTelegramPayload(
      {
        id: 987654321,
        first_name: 'Sam',
        username: 'sam_studio',
        auth_date: now - 30,
      },
      botToken,
    )

    const result = verifyTelegramWidgetAuth(payload, botToken, { nowSeconds: now })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.id).toBe(987654321)
      expect(result.data.username).toBe('sam_studio')
    }
  })

  it('rejects tampered payloads and forged hashes', () => {
    const payload = signTelegramPayload(
      {
        id: 987654321,
        first_name: 'Sam',
        username: 'sam_studio',
        auth_date: now - 30,
      },
      botToken,
    )

    const tamperedUser = { ...payload, id: 111111111 }
    expect(verifyTelegramWidgetAuth(tamperedUser, botToken, { nowSeconds: now })).toEqual({
      ok: false,
      reason: 'invalid_hash',
    })

    const tamperedHash = { ...payload, hash: '0'.repeat(64) }
    expect(verifyTelegramWidgetAuth(tamperedHash, botToken, { nowSeconds: now })).toEqual({
      ok: false,
      reason: 'invalid_hash',
    })

    const wrongToken = verifyTelegramWidgetAuth(payload, '999999:wrong-token', { nowSeconds: now })
    expect(wrongToken).toEqual({ ok: false, reason: 'invalid_hash' })
  })

  it('rejects stale or future-skewed auth_date (> 5 minutes)', () => {
    const stalePayload = signTelegramPayload(
      {
        id: 987654321,
        first_name: 'Sam',
        auth_date: now - 301,
      },
      botToken,
    )
    expect(verifyTelegramWidgetAuth(stalePayload, botToken, { nowSeconds: now })).toEqual({
      ok: false,
      reason: 'stale_auth_date',
    })

    const futurePayload = signTelegramPayload(
      {
        id: 987654321,
        first_name: 'Sam',
        auth_date: now + 120,
      },
      botToken,
    )
    expect(verifyTelegramWidgetAuth(futurePayload, botToken, { nowSeconds: now })).toEqual({
      ok: false,
      reason: 'stale_auth_date',
    })
  })

  it('parses /start deep-link tokens and compares webhook secrets safely', () => {
    expect(extractTelegramStartToken('/start a1b2c3d4e5f60718293a4b5c6d7e8f90')).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90')
    expect(extractTelegramStartToken('/start@PeachStudioBot abcdef1234567890')).toBe('abcdef1234567890')
    expect(extractTelegramStartToken('/start')).toBeNull()
    expect(extractTelegramStartToken('hello bot')).toBeNull()
    expect(timingSafeTokenEqual('secret-abc', 'secret-abc')).toBe(true)
    expect(timingSafeTokenEqual('secret-abc', 'secret-xyz')).toBe(false)
    expect(timingSafeTokenEqual('short', 'longer-secret')).toBe(false)
  })
})
