import { NextResponse, type NextRequest } from 'next/server'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ ok: true, redirect: '/' })
  }

  let scope: 'local' | 'global' = 'local'
  try {
    const body = (await request.json()) as { scope?: unknown }
    if (body && body.scope === 'global') scope = 'global'
  } catch {
    // Optional body
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  await supabase.auth.signOut({ scope }).catch(() => undefined)

  const response = applyCookies(NextResponse.json({ ok: true, redirect: '/' }))
  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith('sb-')) {
      response.cookies.set(cookie.name, '', { maxAge: 0, path: '/' })
    }
  }
  return response
}
