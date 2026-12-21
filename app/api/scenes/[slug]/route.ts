import { NextResponse, type NextRequest } from 'next/server'
import { getPublishedSceneDetail } from '@/lib/server/catalog-api'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { requireSupabaseConfigured } from '@/lib/supabase/api-auth'

export async function GET(_request: NextRequest, context: { params: Promise<{ slug: string }> }) {
  const blocked = requireSupabaseConfigured()
  if (blocked) return blocked

  const { slug } = await context.params
  const executor = createPostgresExecutor()
  const detail = await getPublishedSceneDetail(executor, slug)
  if (!detail) {
    return NextResponse.json({ error: 'Scene not found' }, { status: 404 })
  }

  return NextResponse.json(detail, { headers: { 'Cache-Control': 'public, max-age=30' } })
}
