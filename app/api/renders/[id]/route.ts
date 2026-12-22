import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { RenderApiError } from '@/lib/server/renders/create'
import { deleteOrCancelRender, getRenderDetail, patchRender } from '@/lib/server/renders/queries'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

const patchSchema = z.object({
  emailMeWhenReady: z.boolean(),
}).strict()

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const { id } = await context.params
  const executor = createPostgresExecutor()
  try {
    const detail = await getRenderDetail({ executor, userId: auth.user.id, renderId: id })
    return auth.applyCookies(NextResponse.json(detail, { headers: { 'Cache-Control': 'no-store' } }))
  } catch (err) {
    if (err instanceof RenderApiError) {
      return auth.applyCookies(
        NextResponse.json({ code: err.code, error: err.message, ...(err.details ?? {}) }, { status: err.status }),
      )
    }
    throw err
  }
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const { id } = await context.params
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ code: 'INVALID_JSON', error: 'Invalid JSON.' }, { status: 400 }))
  }
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return auth.applyCookies(NextResponse.json({ code: 'INVALID_INPUT', error: 'emailMeWhenReady boolean required.' }, { status: 400 }))
  }

  const executor = createPostgresExecutor()
  try {
    const updated = await patchRender({
      executor,
      userId: auth.user.id,
      renderId: id,
      emailMeWhenReady: parsed.data.emailMeWhenReady,
    })
    return auth.applyCookies(NextResponse.json(updated, { headers: { 'Cache-Control': 'no-store' } }))
  } catch (err) {
    if (err instanceof RenderApiError) {
      return auth.applyCookies(NextResponse.json({ code: err.code, error: err.message }, { status: err.status }))
    }
    throw err
  }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  const { id } = await context.params
  const executor = createPostgresExecutor()
  try {
    const result = await deleteOrCancelRender({ executor, userId: auth.user.id, renderId: id })
    return auth.applyCookies(NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } }))
  } catch (err) {
    if (err instanceof RenderApiError) {
      return auth.applyCookies(
        NextResponse.json({ code: err.code, error: err.message, ...(err.details ?? {}) }, { status: err.status }),
      )
    }
    throw err
  }
}
