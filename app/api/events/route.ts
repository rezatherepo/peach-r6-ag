import { NextResponse, type NextRequest } from 'next/server'
import { recordAnalyticsEvent } from '@/lib/server/catalog-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { checkSameOrigin } from '@/lib/server/request-security'
import { requireSupabaseConfigured } from '@/lib/supabase/api-auth'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'

export async function POST(request: NextRequest) {
  const blocked = requireSupabaseConfigured()
  if (blocked) return blocked
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const executor = createPostgresExecutor()
  const result = await recordAnalyticsEvent({
    executor,
    userId: user?.id ?? null,
    body,
  })

  if (result.status !== 201) {
    return applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }

  return applyCookies(NextResponse.json({ ok: true, id: result.id }, { status: 201 }))
}
