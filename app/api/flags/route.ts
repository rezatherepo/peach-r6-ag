import { NextResponse } from 'next/server'
import { listFeatureFlags } from '@/lib/server/catalog-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireSupabaseConfigured } from '@/lib/supabase/api-auth'

export async function GET() {
  const blocked = requireSupabaseConfigured()
  if (blocked) return blocked

  const executor = createPostgresExecutor()
  const data = await listFeatureFlags(executor)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=30' } })
}
