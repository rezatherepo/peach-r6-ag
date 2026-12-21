import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export const TELEGRAM_MAX_AUTH_AGE_SECONDS = 300

export const telegramWidgetPayloadSchema = z.object({
  id: z.coerce.number().int().positive(),
  first_name: z.string().max(128).optional(),
  last_name: z.string().max(128).optional(),
  username: z.string().max(64).optional(),
  photo_url: z.string().max(512).optional(),
  auth_date: z.coerce.number().int().positive(),
  hash: z.string().regex(/^[a-fA-F0-9]{64}$/),
})

export type TelegramWidgetPayload = z.infer<typeof telegramWidgetPayloadSchema>

export type TelegramVerifyResult =
  | { ok: true; data: TelegramWidgetPayload }
  | { ok: false; reason: 'invalid_payload' | 'stale_auth_date' | 'invalid_hash' | 'missing_token' }

/**
 * Verifies a Telegram Login Widget payload per Telegram's documented algorithm:
 * secret = SHA-256(botToken), data_check_string = sorted `key=value` lines (excluding `hash`),
 * HMAC-SHA256(data_check_string, secret) must match `hash`, and `auth_date` must be <= 5 min old.
 */
export function verifyTelegramWidgetAuth(
  rawInput: Record<string, unknown>,
  botToken: string,
  options?: { nowSeconds?: number; maxAgeSeconds?: number },
): TelegramVerifyResult {
  const token = botToken.trim()
  if (!token) return { ok: false, reason: 'missing_token' }

  const parsed = telegramWidgetPayloadSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, reason: 'invalid_payload' }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000)
  const maxAgeSeconds = options?.maxAgeSeconds ?? TELEGRAM_MAX_AUTH_AGE_SECONDS
  if (nowSeconds - parsed.data.auth_date > maxAgeSeconds || parsed.data.auth_date > nowSeconds + 60) {
    return { ok: false, reason: 'stale_auth_date' }
  }

  const lines: string[] = []
  for (const key of Object.keys(rawInput).sort()) {
    if (key === 'hash') continue
    const value = rawInput[key]
    if (value === undefined || value === null || value === '') continue
    lines.push(`${key}=${String(value)}`)
  }
  const dataCheckString = lines.join('\n')

  const secretKey = createHash('sha256').update(token).digest()
  const expectedHex = createHmac('sha256', secretKey).update(dataCheckString).digest('hex')
  const providedBuf = Buffer.from(parsed.data.hash.toLowerCase(), 'hex')
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'invalid_hash' }
  }

  return { ok: true, data: parsed.data }
}

export function generateTelegramLinkToken(): string {
  return randomBytes(16).toString('hex')
}

export function extractTelegramStartToken(text: string | null | undefined): string | null {
  if (!text) return null
  const match = text.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{12,64})$/)
  return match ? match[1] : null
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}
