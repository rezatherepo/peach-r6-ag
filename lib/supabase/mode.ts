export type AuthMode = 'supabase' | 'demo'

export function resolveAuthMode(env: { url?: string | null; anonKey?: string | null }): AuthMode {
  const url = typeof env.url === 'string' ? env.url.trim() : ''
  const anonKey = typeof env.anonKey === 'string' ? env.anonKey.trim() : ''
  if (!url || !anonKey) return 'demo'
  return 'supabase'
}

export function getAuthMode(): AuthMode {
  // Static env reads are required so Next.js inlines NEXT_PUBLIC_* on the client.
  return resolveAuthMode({
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  })
}

export function isSupabaseMode(): boolean {
  return getAuthMode() === 'supabase'
}

export function getSupabasePublicConfig(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || ''
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || ''
  if (!url || !anonKey) {
    throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY')
  }
  return { url, anonKey }
}
