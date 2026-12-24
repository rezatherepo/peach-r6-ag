import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import {
  detectAssetMediaType,
  isSafeRenderAssetKey,
  listReviews,
  ReviewApiError,
  type ReviewAssetMediaType,
  type ReviewListItem,
  type ReviewListStatus,
} from '@/lib/server/renders/review'
import { getR2Storage, isR2Configured } from '@/lib/storage/r2'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export type AdminReviewQueueItem = ReviewListItem & {
  assetPreviewUrl: string | null
  assetMediaType: ReviewAssetMediaType
}

const PREVIEW_TTL_SECONDS = 120

export async function GET(request: NextRequest) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  const statusParam = request.nextUrl.searchParams.get('status') ?? 'pending'
  const renderIdParam = request.nextUrl.searchParams.get('renderId') ?? undefined
  const limitParam = request.nextUrl.searchParams.get('limit')

  let limit: number | undefined
  if (limitParam !== null && limitParam !== '') {
    const parsedLimit = Number(limitParam)
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return auth.applyCookies(
        NextResponse.json(
          { code: 'INVALID_LIMIT', error: 'limit must be a positive integer' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
    limit = parsedLimit
  }

  try {
    const rows = await listReviews(executor, {
      status: statusParam as ReviewListStatus,
      renderId: renderIdParam,
      limit,
    })

    const r2Ready = isR2Configured()
    const storage = r2Ready ? getR2Storage() : null

    const reviews: AdminReviewQueueItem[] = await Promise.all(
      rows.map(async row => {
        const rawAssetKey = row.scores.assetKey
        if (!isSafeRenderAssetKey(rawAssetKey)) {
          return { ...row, assetPreviewUrl: null, assetMediaType: null }
        }
        const assetMediaType = detectAssetMediaType(rawAssetKey)
        if (!storage) {
          return { ...row, assetPreviewUrl: null, assetMediaType }
        }
        try {
          const signed = await storage.createPresignedGetUrl({
            bucket: 'renders',
            key: rawAssetKey,
            expiresIn: PREVIEW_TTL_SECONDS,
          })
          return { ...row, assetPreviewUrl: signed.url, assetMediaType }
        } catch {
          return { ...row, assetPreviewUrl: null, assetMediaType }
        }
      }),
    )

    return auth.applyCookies(
      NextResponse.json(
        { reviews, count: reviews.length },
        { headers: { 'Cache-Control': 'no-store' } },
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
        { code: 'REVIEW_LIST_FAILED', error: 'Failed to load review queue' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }
}
