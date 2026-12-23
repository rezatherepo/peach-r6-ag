import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { checkSameOrigin } from '@/lib/server/request-security'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { PRIVACY_VERSION, TERMS_VERSION } from '@/lib/legal'

const verifyOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  token: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code we sent you'),
  mode: z.enum(['signin', 'signup']).default('signin'),
  name: z.string().trim().max(60).optional(),
  password: z.string().min(8).max(200).optional(),
  acceptedTerms: z.boolean().optional(),
  ageConfirmedAt: z
    .string()
    .refine(value => !Number.isNaN(Date.parse(value)))
    .optional(),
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

  const parsed = verifyOtpSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Enter the 6-digit code we sent you' },
      { status: 400 },
    )
  }

  const email = parsed.data.email.toLowerCase()
  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)

  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token: parsed.data.token,
    type: 'email',
  })

  if (error || !data.user) {
    return applyCookies(NextResponse.json({ error: 'Invalid or expired 6-digit code' }, { status: 401 }))
  }

  if (parsed.data.mode === 'signup' && parsed.data.password) {
    await supabase.auth.updateUser({ password: parsed.data.password }).catch(() => undefined)
  }

  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const admin = createSupabaseAdminClient()
    const profilePatch: Record<string, string> = {}

    if (parsed.data.mode === 'signup' && parsed.data.name?.trim()) {
      profilePatch.display_name = parsed.data.name.trim()
    }
    const confirmedIso =
      parsed.data.ageConfirmedAt || (parsed.data.acceptedTerms ? new Date().toISOString() : undefined)
    if (confirmedIso) {
      profilePatch.age_confirmed_at = confirmedIso
      profilePatch.terms_version = TERMS_VERSION
      profilePatch.privacy_version = PRIVACY_VERSION
    }

    if (Object.keys(profilePatch).length > 0) {
      await admin.from('profiles').update(profilePatch).eq('id', data.user.id).is('deleted_at', null)
    }
  }

  return applyCookies(NextResponse.json({ ok: true, userId: data.user.id }))
}
