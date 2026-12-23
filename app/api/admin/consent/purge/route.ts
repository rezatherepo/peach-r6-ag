import { NextResponse, type NextRequest } from 'next/server'
import { purgeConsentSchema, runConsentPurge } from '@/lib/server/consent-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  let body: unknown = {}
  const rawText = await request.text()
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText)
    } catch {
      return auth.applyCookies(
        NextResponse.json({ code: 'INVALID_JSON', error: 'Invalid JSON body' }, { status: 400 }),
      )
    }
  }

  const parsed = purgeConsentSchema.safeParse(body)
  if (!parsed.success) {
    return auth.applyCookies(
      NextResponse.json(
        { code: 'INVALID_PURGE_PAYLOAD', error: parsed.error.issues[0]?.message || 'Invalid purge request' },
        { status: 400 },
      ),
    )
  }

  try {
    const report = await runConsentPurge(executor, {
      actor: auth.user.id,
      route: 'POST /api/admin/consent/purge',
      dryRun: parsed.data.dryRun,
      limit: parsed.data.limit,
    })
    return auth.applyCookies(
      NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } }),
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Consent purge failed'
    return auth.applyCookies(
      NextResponse.json({ code: 'PURGE_UNAVAILABLE', error: message }, { status: 503 }),
    )
  }
}
