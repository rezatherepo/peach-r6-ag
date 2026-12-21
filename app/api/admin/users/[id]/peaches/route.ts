import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { adminGrantUserPeaches } from '@/lib/server/peaches-api'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }))
  }

  const { id } = await context.params
  const result = await adminGrantUserPeaches({
    executor,
    actorUserId: auth.user.id,
    targetUserId: id,
    body,
  })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }

  return auth.applyCookies(NextResponse.json(result.data, { headers: { 'Cache-Control': 'no-store' } }))
}
