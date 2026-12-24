import { NextResponse } from 'next/server'
import { listFeatureFlags } from '@/lib/server/catalog-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireSupabaseConfigured } from '@/lib/supabase/api-auth'

export async function GET() {
  const blocked = requireSupabaseConfigured()
  if (blocked) return blocked

  const executor = createPostgresExecutor()
  const data = await listFeatureFlags(executor)
  const flags = {
    ...data.flags,
    freeformLive: process.env.PEACH_ENABLE_FREEFORM_LIVE === 'true',
  }
  return NextResponse.json(
    { ...data, flags },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
