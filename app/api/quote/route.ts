import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { computeQuote } from '@/lib/server/peaches-api'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }))
  }

  const executor = createPostgresExecutor()
  const result = await computeQuote({ executor, userId: auth.user.id, body })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }

  return auth.applyCookies(NextResponse.json(result.data, { headers: { 'Cache-Control': 'no-store' } }))
}
