import { NextResponse, type NextRequest } from 'next/server'
import { enhancePrompt, promptEnhanceSchema } from '@/lib/server/prompts/enhance'
import { checkPasswordRateLimit, getClientIp } from '@/lib/server/rate-limit'
import { checkSameOrigin } from '@/lib/server/request-security'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest) {
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const limit = checkPasswordRateLimit({
    email: `prompt-enhance:${auth.user.id}`,
    ip: getClientIp(request.headers),
  })
  if (!limit.allowed) {
    return auth.applyCookies(
      NextResponse.json(
        { error: `Too many prompt enhance requests. Wait ${limit.retryAfterSeconds} seconds.` },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds), 'Cache-Control': 'no-store' } },
      ),
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid request body' }, { status: 400 }))
  }

  const parsed = promptEnhanceSchema.safeParse(body)
  if (!parsed.success) {
    return auth.applyCookies(
      NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid prompt payload' }, { status: 400 }),
    )
  }

  const result = enhancePrompt(parsed.data)
  return auth.applyCookies(
    NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } }),
  )
}
