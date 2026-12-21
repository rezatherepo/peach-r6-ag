import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { createPhotoRecord, listUserPhotos } from '@/lib/server/photos-api'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const photos = await listUserPhotos(createPostgresExecutor(), auth.user.id)
  return auth.applyCookies(NextResponse.json({ photos }, { headers: { 'Cache-Control': 'no-store' } }))
}

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid request body' }, { status: 400 }))
  }

  const result = await createPhotoRecord(createPostgresExecutor(), { userId: auth.user.id, body })
  if (result.status !== 201) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return auth.applyCookies(NextResponse.json({ ok: true, photo: result.photo }, { status: 201 }))
}
