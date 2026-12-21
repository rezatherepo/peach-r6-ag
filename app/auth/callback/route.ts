import { NextResponse, type NextRequest } from 'next/server'
import { safeNextPath } from '@/lib/safe-next'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'

export async function GET(request: NextRequest) {
  const safeNext = safeNextPath(request.nextUrl.searchParams.get('next'), '/library')
  const code = request.nextUrl.searchParams.get('code')

  if (!isSupabaseMode() || !code) {
    return NextResponse.redirect(new URL(`/signin?error=oauth_failed&next=${encodeURIComponent(safeNext)}`, request.url))
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const { error } = await supabase.auth.exchangeCodeForSession(code)

  if (error) {
    return applyCookies(
      NextResponse.redirect(new URL(`/signin?error=oauth_failed&next=${encodeURIComponent(safeNext)}`, request.url)),
    )
  }

  return applyCookies(NextResponse.redirect(new URL(safeNext, request.url)))
}
