import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { checkPasswordRateLimit, getClientIp } from '@/lib/server/rate-limit'
import { checkSameOrigin } from '@/lib/server/request-security'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'

const passwordSignInSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password').max(200),
})

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const parsed = passwordSignInSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Enter your email and password' },
      { status: 400 },
    )
  }

  const email = parsed.data.email.toLowerCase()
  const limit = checkPasswordRateLimit({ email, ip: getClientIp(request.headers) })
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `Too many sign-in attempts. Wait ${limit.retryAfterSeconds} seconds and try again.`,
        retryAfter: limit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { 'Retry-After': String(limit.retryAfterSeconds), 'Cache-Control': 'no-store' },
      },
    )
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password: parsed.data.password,
  })

  if (error || !data.user) {
    return applyCookies(
      NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }

  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const admin = createSupabaseAdminClient()
    const { data: profile } = await admin
      .from('profiles')
      .select('deleted_at')
      .eq('id', data.user.id)
      .maybeSingle()

    if (profile?.deleted_at) {
      await supabase.auth.signOut().catch(() => undefined)
      return applyCookies(
        NextResponse.json(
          { error: 'Account not active' },
          { status: 401, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
  }

  return applyCookies(
    NextResponse.json({ ok: true, userId: data.user.id }, { headers: { 'Cache-Control': 'no-store' } }),
  )
}
