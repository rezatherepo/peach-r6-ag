import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { finalizeRefVideoUpload } from '@/lib/server/photos-api'
import { isR2Configured } from '@/lib/storage/r2'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  if (!isR2Configured()) {
    return auth.applyCookies(NextResponse.json({ error: 'Object storage (R2) is not configured' }, { status: 503 }))
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid request body' }, { status: 400 }))
  }

  const result = await finalizeRefVideoUpload(createPostgresExecutor(), { userId: auth.user.id, body })
  if (result.status !== 200) {
    return auth.applyCookies(
      NextResponse.json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, { status: result.status }),
    )
  }
  return auth.applyCookies(NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } }))
}
