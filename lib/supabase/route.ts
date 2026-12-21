import 'server-only'

import { createServerClient, type CookieOptions } from '@supabase/ssr'
import type { NextRequest, NextResponse } from 'next/server'
import { getSupabasePublicConfig } from './mode'

type PendingCookie = { name: string; value: string; options?: CookieOptions }

/**
 * Creates a cookie-aware Supabase server client for Next.js Route Handlers and captures
 * any auth cookie mutations so they can be stamped onto redirects or JSON responses.
 */
export function createRouteHandlerSupabaseClient(request: NextRequest) {
  const { url, anonKey } = getSupabasePublicConfig()
  const pending: PendingCookie[] = []

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const cookie of cookiesToSet) {
          request.cookies.set(cookie.name, cookie.value)
          pending.push(cookie)
        }
      },
    },
  })

  function applyCookies<T extends NextResponse>(response: T): T {
    for (const { name, value, options } of pending) {
      response.cookies.set(name, value, options)
    }
    return response
  }

  return { supabase, applyCookies }
}
