const DEFAULT_RETRY_BASE_MS = 500
const MAX_RETRY_AFTER_MS = 5_000

export function defaultRetryBaseMs(): number {
  const parsed = Number(process.env.PROVIDER_RETRY_BASE_MS ?? DEFAULT_RETRY_BASE_MS)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_RETRY_BASE_MS
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

export function retryDelayMs(attempt: number, baseMs: number): number {
  return Math.max(0, Math.round(baseMs * Math.pow(3, attempt)))
}

export function parseRetryAfterMs(header: string | null, maxMs = MAX_RETRY_AFTER_MS): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxMs, Math.round(seconds * 1000))
  }
  const timestamp = Date.parse(trimmed)
  if (Number.isFinite(timestamp)) {
    return Math.min(maxMs, Math.max(0, timestamp - Date.now()))
  }
  return null
}

export function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function sleepWithSignal(
  ms: number,
  sleepFn: (ms: number) => Promise<void> = defaultSleep,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
  }
  if (ms <= 0) return
  if (!signal) {
    await sleepFn(ms)
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    sleepFn(ms).then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}
