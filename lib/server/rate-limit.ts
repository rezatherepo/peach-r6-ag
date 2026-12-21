/**
 * Lightweight in-memory OTP send/resend limiter complementing Supabase's built-in limits.
 * Enforces a 60s cooldown per (email + client IP) pair plus an IP-level burst cap.
 */
type Bucket = { count: number; resetAt: number }

const emailIpBuckets = new Map<string, Bucket>()
const ipBurstBuckets = new Map<string, Bucket>()

const DEFAULT_COOLDOWN_MS = 60_000
const DEFAULT_IP_BURST_LIMIT = 10

function pruneExpired(map: Map<string, Bucket>, nowMs: number) {
  if (map.size < 1000) return
  for (const [key, bucket] of map.entries()) {
    if (bucket.resetAt <= nowMs) map.delete(key)
  }
}

export function checkOtpRateLimit(params: {
  email: string
  ip: string
  nowMs?: number
  cooldownMs?: number
  ipBurstLimit?: number
}): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const nowMs = params.nowMs ?? Date.now()
  const cooldownMs = params.cooldownMs ?? DEFAULT_COOLDOWN_MS
  const ipBurstLimit = params.ipBurstLimit ?? DEFAULT_IP_BURST_LIMIT

  const normalizedEmail = params.email.trim().toLowerCase()
  const normalizedIp = params.ip.trim() || 'unknown'
  const pairKey = `${normalizedEmail}:${normalizedIp}`

  pruneExpired(emailIpBuckets, nowMs)
  pruneExpired(ipBurstBuckets, nowMs)

  const pairBucket = emailIpBuckets.get(pairKey)
  if (pairBucket && pairBucket.resetAt > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((pairBucket.resetAt - nowMs) / 1000)),
    }
  }

  const ipBucket = ipBurstBuckets.get(normalizedIp)
  if (ipBucket && ipBucket.resetAt > nowMs && ipBucket.count >= ipBurstLimit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((ipBucket.resetAt - nowMs) / 1000)),
    }
  }

  emailIpBuckets.set(pairKey, { count: 1, resetAt: nowMs + cooldownMs })
  if (!ipBucket || ipBucket.resetAt <= nowMs) {
    ipBurstBuckets.set(normalizedIp, { count: 1, resetAt: nowMs + cooldownMs })
  } else {
    ipBucket.count += 1
  }

  return { allowed: true }
}

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return headers.get('x-real-ip')?.trim() || 'unknown'
}

export function resetOtpRateLimits() {
  emailIpBuckets.clear()
  ipBurstBuckets.clear()
}
