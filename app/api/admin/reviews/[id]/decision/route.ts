import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { decideReview, ReviewApiError } from '@/lib/server/renders/review'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

const AXIS_FIELDS = new Set(['character', 'motion', 'temporal', 'scene', 'lighting'])
const optionalAxis = z.number().finite().min(0).max(100).optional()

const decisionBodySchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  character: optionalAxis,
  motion: optionalAxis,
  temporal: optionalAxis,
  scene: optionalAxis,
  lighting: optionalAxis,
  notes: z.string().trim().max(1000).optional(),
})

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return auth.applyCookies(
      NextResponse.json(
        { code: 'INVALID_JSON', error: 'Invalid JSON body' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }

  const parsed = decisionBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const field = typeof firstIssue?.path?.[0] === 'string' ? firstIssue.path[0] : ''
    const code = AXIS_FIELDS.has(field) ? 'REVIEW_AXES_INVALID' : 'INVALID_REQUEST'
    return auth.applyCookies(
      NextResponse.json(
        { code, error: firstIssue?.message ?? 'Invalid review decision payload' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }

  const { id } = await context.params

  try {
    const result = await decideReview(executor, {
      reviewId: id,
      decision: parsed.data.decision,
      character: parsed.data.character,
      motion: parsed.data.motion,
      temporal: parsed.data.temporal,
      scene: parsed.data.scene,
      lighting: parsed.data.lighting,
      notes: parsed.data.notes,
      reviewerId: auth.user.id,
    })

    return auth.applyCookies(
      NextResponse.json(
        {
          review: result,
          weightedScore: result.weightedScore,
          replayed: result.replayed,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  } catch (err) {
    if (err instanceof ReviewApiError) {
      return auth.applyCookies(
        NextResponse.json(
          { code: err.code, error: err.message },
          { status: err.status, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
    return auth.applyCookies(
      NextResponse.json(
        { code: 'REVIEW_DECISION_FAILED', error: 'Failed to submit review decision' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }
}
