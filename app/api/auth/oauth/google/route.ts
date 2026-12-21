import { NextResponse, type NextRequest } from 'next/server'
import { publicEnv } from '@/lib/env'
import { safeNextPath } from '@/lib/safe-next'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'

export async function GET(request: NextRequest) {
  const safeNext = safeNextPath(request.nextUrl.searchParams.get('next'), '/library')
  const origin = (publicEnv.NEXT_PUBLIC_APP_URL?.trim() || request.nextUrl.origin).replace(/\/+$/, '')

  if (!isSupabaseMode()) {
    return NextResponse.redirect(new URL(`/signin?error=oauth_unconfigured&next=${encodeURIComponent(safeNext)}`, origin))
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo },
  })

  if (error || !data.url) {
    return applyCookies(
      NextResponse.redirect(new URL(`/signin?error=oauth_failed&next=${encodeURIComponent(safeNext)}`, origin)),
    )
  }

  return applyCookies(NextResponse.redirect(data.url))
}
