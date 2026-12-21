export function safeNextPath(raw: string | null | undefined, fallback = '/library'): string {
  if (!raw) return fallback
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return fallback
  }
  const hasBadChars = (value: string) => /[\s\u0000-\u001F\u007F\\]/.test(value)
  if (hasBadChars(raw) || hasBadChars(decoded)) return fallback
  if (!raw.startsWith('/') || !decoded.startsWith('/')) return fallback
  if (raw.startsWith('//') || decoded.startsWith('//')) return fallback
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return fallback
  try {
    const parsed = new URL(decoded, 'https://peach.local')
    if (parsed.origin !== 'https://peach.local') return fallback
  } catch {
    return fallback
  }
  return raw
}
