import { NextResponse, type NextRequest } from 'next/server'
import { createConsentGrant, listConsentGrants } from '@/lib/server/consent-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  const query = Object.fromEntries(request.nextUrl.searchParams.entries())
  const result = await listConsentGrants({ executor, query })
  if (result.status !== 200) {
    return auth.applyCookies(
      NextResponse.json({ code: result.code, error: result.error }, { status: result.status }),
    )
  }

  return auth.applyCookies(
    NextResponse.json(result.data, { headers: { 'Cache-Control': 'no-store' } }),
  )
}

export async function POST(request: NextRequest) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(
      NextResponse.json({ code: 'INVALID_JSON', error: 'Invalid JSON body' }, { status: 400 }),
    )
  }

  const result = await createConsentGrant({
    executor,
    actor: auth.user.id,
    route: 'POST /api/admin/consent',
    body,
  })
  if (result.status !== 201) {
    return auth.applyCookies(
      NextResponse.json({ code: result.code, error: result.error }, { status: result.status }),
    )
  }

  return auth.applyCookies(
    NextResponse.json(result.data, { status: 201, headers: { 'Cache-Control': 'no-store' } }),
  )
}
