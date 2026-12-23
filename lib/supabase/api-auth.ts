import 'server-only'

import type { SupabaseClient, User } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import type { SqlExecutor } from '@/lib/server/ledger'
import { checkSameOrigin } from '@/lib/server/request-security'
import { isSupabaseMode } from './mode'
import { createRouteHandlerSupabaseClient } from './route'

export type RouteUserSuccess = {
  ok: true
  user: User
  supabase: SupabaseClient
  applyCookies: <T extends NextResponse>(res: T) => T
}

export type RouteUserFailure = {
  ok: false
  response: NextResponse
}

export function requireSupabaseConfigured(): NextResponse | null {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase is not configured (demo mode)' }, { status: 503 })
  }
  return null
}

/** Authenticates a route handler request via Supabase session cookies and returns 503 in demo mode or 401 when signed out. */
export async function requireSupabaseRouteUser(request: NextRequest): Promise<RouteUserSuccess | RouteUserFailure> {
  const blocked = requireSupabaseConfigured()
  if (blocked) return { ok: false, response: blocked }

  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return { ok: false, response: csrfBlocked }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return {
      ok: false,
      response: applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 })),
    }
  }

  return { ok: true, user, supabase, applyCookies }
}

/** Authenticates and verifies `profiles.role in ('operator', 'admin')` in Postgres. */
export async function requireStaffRouteUser(
  request: NextRequest,
  executor: SqlExecutor,
): Promise<(RouteUserSuccess & { role: 'operator' | 'admin' }) | RouteUserFailure> {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth

  const res = await executor.query<{ role: string }>(
    'select role from public.profiles where id = $1 and deleted_at is null limit 1',
    [auth.user.id],
  )
  const role = res.rows[0]?.role
  if (role !== 'operator' && role !== 'admin') {
    return {
      ok: false,
      response: auth.applyCookies(NextResponse.json({ error: 'Forbidden' }, { status: 403 })),
    }
  }

  return { ...auth, role }
}
