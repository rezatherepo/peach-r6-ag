import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { adminRefundRender } from '@/lib/server/peaches-api'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  let body: unknown = {}
  const rawText = await request.text()
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText)
    } catch {
      return auth.applyCookies(NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }))
    }
  }

  const { id } = await context.params
  const result = await adminRefundRender({
    executor,
    actorUserId: auth.user.id,
    renderIdOrShortId: id,
    body,
  })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }

  return auth.applyCookies(NextResponse.json(result.data, { headers: { 'Cache-Control': 'no-store' } }))
}
