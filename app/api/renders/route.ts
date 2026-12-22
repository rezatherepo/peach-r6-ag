import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { createRenderJob, createRenderSchema, RenderApiError } from '@/lib/server/renders/create'
import { listRenders } from '@/lib/server/renders/queries'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const url = request.nextUrl
  const status = url.searchParams.get('status')
  const search = url.searchParams.get('search')
  const limit = Number(url.searchParams.get('limit') ?? 20)
  const offset = Number(url.searchParams.get('offset') ?? 0)

  const executor = createPostgresExecutor()
  const data = await listRenders({
    executor,
    userId: auth.user.id,
    status,
    search,
    limit: Number.isFinite(limit) ? limit : 20,
    offset: Number.isFinite(offset) ? offset : 0,
  })
  return auth.applyCookies(NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } }))
}

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return auth.applyCookies(
      NextResponse.json({ code: 'INVALID_JSON', error: 'Request body must be valid JSON.' }, { status: 400 }),
    )
  }

  const parsed = createRenderSchema.safeParse(rawBody)
  if (!parsed.success) {
    return auth.applyCookies(
      NextResponse.json(
        { code: 'INVALID_INPUT', error: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') },
        { status: 400 },
      ),
    )
  }

  const executor = createPostgresExecutor()
  try {
    const result = await createRenderJob({
      executor,
      userId: auth.user.id,
      input: parsed.data,
    })
    return auth.applyCookies(
      NextResponse.json(result, {
        status: 202,
        headers: { 'Cache-Control': 'no-store' },
      }),
    )
  } catch (err) {
    if (err instanceof RenderApiError) {
      return auth.applyCookies(
        NextResponse.json(
          { code: err.code, error: err.message, ...(err.details ?? {}) },
          { status: err.status, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
    throw err
  }
}
