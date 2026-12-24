import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { getSpendDashboard } from '@/lib/server/renders/spend'
import { requireStaffRouteUser } from '@/lib/supabase/api-auth'

export async function GET(request: NextRequest) {
  const executor = createPostgresExecutor()
  const auth = await requireStaffRouteUser(request, executor)
  if (!auth.ok) return auth.response

  const daysParam = request.nextUrl.searchParams.get('days')
  const limitParam = request.nextUrl.searchParams.get('limit')

  let days: number | undefined
  if (daysParam !== null && daysParam !== '') {
    const parsed = Number(daysParam)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      return auth.applyCookies(
        NextResponse.json(
          { code: 'INVALID_DAYS', error: 'days must be an integer between 1 and 365' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
    days = parsed
  }

  let recentLimit: number | undefined
  if (limitParam !== null && limitParam !== '') {
    const parsed = Number(limitParam)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      return auth.applyCookies(
        NextResponse.json(
          { code: 'INVALID_LIMIT', error: 'limit must be an integer between 1 and 200' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
    }
    recentLimit = parsed
  }

  try {
    const report = await getSpendDashboard(executor, { days, recentLimit })
    return auth.applyCookies(
      NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } }),
    )
  } catch {
    return auth.applyCookies(
      NextResponse.json(
        { code: 'SPEND_REPORT_FAILED', error: 'Failed to load spend telemetry' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } },
      ),
    )
  }
}
