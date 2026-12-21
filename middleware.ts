import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { getAuthMode, getSupabasePublicConfig } from '@/lib/supabase/mode'
import { evaluateRouteAccess, isAdminPath } from '@/lib/supabase/middleware-auth'

function copyCookies(from: NextResponse, to: NextResponse): NextResponse {
  for (const cookie of from.cookies.getAll()) {
    to.cookies.set(cookie)
  }
  return to
}

export async function middleware(request: NextRequest) {
  const mode = getAuthMode()
  if (mode === 'demo') {
    return NextResponse.next()
  }

  let supabaseResponse = NextResponse.next({ request })
  const { url, anonKey } = getSupabasePublicConfig()

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        supabaseResponse = NextResponse.next({ request })
        cookiesToSet.forEach(({ name, value, options }) => supabaseResponse.cookies.set(name, value, options))
      },
    },
  })

  // Refresh the session cookie on every request via Supabase Auth.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { pathname, search } = request.nextUrl
  let role: string | null = null
  let activeUser = Boolean(user)

  if (user && isAdminPath(pathname)) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, deleted_at')
      .eq('id', user.id)
      .maybeSingle()

    if (!profile || profile.deleted_at) {
      activeUser = false
    } else {
      role = typeof profile.role === 'string' ? profile.role : null
    }
  }

  const decision = evaluateRouteAccess({
    mode,
    pathname,
    search,
    authenticated: activeUser,
    role,
  })

  if (decision.action === 'redirect') {
    const redirectUrl = new URL(decision.location, request.url)
    return copyCookies(supabaseResponse, NextResponse.redirect(redirectUrl))
  }

  if (decision.action === 'forbidden') {
    const forbiddenUrl = new URL('/forbidden', request.url)
    return copyCookies(supabaseResponse, NextResponse.rewrite(forbiddenUrl, { status: 403 }))
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)',
  ],
}
