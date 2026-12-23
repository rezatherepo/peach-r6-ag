import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { checkSameOrigin } from '@/lib/server/request-security'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { checkOtpRateLimit, getClientIp } from '@/lib/server/rate-limit'

const sendOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  mode: z.enum(['signin', 'signup']).default('signin'),
  name: z.string().trim().max(60).optional(),
  acceptedTerms: z.boolean().optional(),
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

  const parsed = sendOtpSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid email address' }, { status: 400 })
  }

  const email = parsed.data.email.toLowerCase()
  const cleanName = parsed.data.name?.trim() || ''

  if (parsed.data.mode === 'signup') {
    if (!cleanName) {
      return NextResponse.json({ error: 'Enter your name' }, { status: 400 })
    }
    if (!parsed.data.acceptedTerms) {
      return NextResponse.json({ error: 'Confirm you are 18 or older to create an account' }, { status: 400 })
    }
  }

  const limit = checkOtpRateLimit({ email, ip: getClientIp(request.headers) })
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `Please wait ${limit.retryAfterSeconds} seconds before requesting another code.`,
        retryAfter: limit.retryAfterSeconds,
      },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: true,
      ...(parsed.data.mode === 'signup' && cleanName ? { data: { display_name: cleanName } } : {}),
    },
  })

  if (error) {
    if (error.status === 429 || error.code === 'over_email_send_rate_limit') {
      return applyCookies(
        NextResponse.json(
          { error: 'Please wait a minute before requesting another code.', retryAfter: 60 },
          { status: 429, headers: { 'Retry-After': '60' } },
        ),
      )
    }
    return applyCookies(
      NextResponse.json({ error: error.message || 'Could not send sign-in code' }, { status: 400 }),
    )
  }

  return applyCookies(NextResponse.json({ ok: true }))
}
