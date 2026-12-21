import { NextResponse, type NextRequest } from 'next/server'
import { publicEnv } from '@/lib/env'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { getUserReferrals } from '@/lib/server/peaches-api'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const executor = createPostgresExecutor()
  const data = await getUserReferrals({
    executor,
    userId: auth.user.id,
    appUrl: publicEnv.NEXT_PUBLIC_APP_URL || request.nextUrl.origin,
  })
  return auth.applyCookies(NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } }))
}
