import { NextResponse, type NextRequest } from 'next/server'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { deleteMeAccount, fetchMePayload, updateMeProfile } from '@/lib/server/me-service'

export async function GET(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  const admin = process.env.SUPABASE_SERVICE_ROLE_KEY ? createSupabaseAdminClient() : undefined
  const result = await fetchMePayload({ supabase, admin, user })
  if (result.status !== 200) {
    return applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return applyCookies(NextResponse.json(result.data, { headers: { 'Cache-Control': 'no-store' } }))
}

export async function PATCH(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return applyCookies(NextResponse.json({ error: 'Invalid request body' }, { status: 400 }))
  }

  const admin = createSupabaseAdminClient()
  const result = await updateMeProfile({ admin, userId: user.id, body })
  if (result.status !== 200) {
    return applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return applyCookies(NextResponse.json({ ok: true, profile: result.profile }))
}

export async function DELETE(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  const admin = createSupabaseAdminClient()
  const result = await deleteMeAccount({ supabase, admin, userId: user.id })
  if (result.status !== 200) {
    return applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return applyCookies(
    NextResponse.json({
      ok: true,
      deleted: true,
      r2PurgeDeferred: result.r2PurgeDeferred,
    }),
  )
}
