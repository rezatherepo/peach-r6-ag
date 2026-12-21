import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { updatePhotoConsent } from '@/lib/server/photos-api'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid request body' }, { status: 400 }))
  }

  const { id } = await context.params
  const result = await updatePhotoConsent(createPostgresExecutor(), {
    userId: auth.user.id,
    photoId: id,
    body,
  })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return auth.applyCookies(NextResponse.json({ ok: true, photo: result.photo }))
}
