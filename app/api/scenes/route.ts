import { NextResponse, type NextRequest } from 'next/server'
import { listPublishedScenes } from '@/lib/server/catalog-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireSupabaseConfigured } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const blocked = requireSupabaseConfigured()
  if (blocked) return blocked

  const sp = request.nextUrl.searchParams
  const executor = createPostgresExecutor()
  const page = await listPublishedScenes(executor, {
    category: sp.get('category'),
    length: sp.get('length'),
    cast: sp.get('cast'),
    sort: sp.get('sort'),
    includedForPlan: sp.get('includedForPlan'),
    limit: sp.get('limit'),
    cursor: sp.get('cursor'),
  })

  return NextResponse.json(page, { headers: { 'Cache-Control': 'public, max-age=30' } })
}
