import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { deleteUserPhoto } from '@/lib/server/photos-api'
import { isR2Configured } from '@/lib/storage/r2'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  if (!isR2Configured()) {
    return auth.applyCookies(NextResponse.json({ error: 'Object storage (R2) is not configured' }, { status: 503 }))
  }

  const { id } = await context.params
  const result = await deleteUserPhoto(createPostgresExecutor(), {
    userId: auth.user.id,
    photoId: id,
  })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return auth.applyCookies(NextResponse.json({ ok: true, deleted: true, objectsRemoved: result.objectsRemoved }))
}
