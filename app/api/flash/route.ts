import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { getFlashStatus } from '@/lib/server/peaches-api'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const executor = createPostgresExecutor()
  const data = await getFlashStatus({ executor, userId: auth.user.id })
  return auth.applyCookies(NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } }))
}
