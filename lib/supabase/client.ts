import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabasePublicConfig } from './mode'

let browserClient: SupabaseClient | null = null

/** Cookie-backed browser Supabase client singleton for client components. */
export function createSupabaseBrowserClient(): SupabaseClient {
  if (!browserClient) {
    const { url, anonKey } = getSupabasePublicConfig()
    browserClient = createBrowserClient(url, anonKey)
  }
  return browserClient
}
