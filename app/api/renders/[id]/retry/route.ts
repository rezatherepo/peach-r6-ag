import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { createDefaultSwapProvider } from '@/lib/server/providers/swap'
import { RenderApiError } from '@/lib/server/renders/create'
import { retryRender } from '@/lib/server/renders/queries'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const { id } = await context.params
  const executor = createPostgresExecutor()
  try {
    const result = await retryRender({
      executor,
      userId: auth.user.id,
      renderId: id,
      provider: createDefaultSwapProvider(),
    })
    return auth.applyCookies(NextResponse.json(result, { status: 202, headers: { 'Cache-Control': 'no-store' } }))
  } catch (err) {
    if (err instanceof RenderApiError) {
      return auth.applyCookies(NextResponse.json({ code: err.code, error: err.message }, { status: err.status }))
    }
    throw err
  }
}
