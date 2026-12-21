import 'server-only'

import { createClient } from '@supabase/supabase-js'
import { requireEnv } from '@/lib/env'
import { getSupabasePublicConfig } from './mode'

/** Service-role Supabase client that bypasses RLS. Server route handlers only. */
export function createSupabaseAdminClient() {
  const { url } = getSupabasePublicConfig()
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  return createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })
}
