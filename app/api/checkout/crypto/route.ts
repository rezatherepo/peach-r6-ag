import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { createCryptoOrderAndPayment } from '@/lib/server/payments/nowpayments'
import { requireSupabaseRouteUser } from '@/lib/supabase/api-auth'

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseRouteUser(request)
  if (!auth.ok) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return auth.applyCookies(NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }))
  }

  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, '')
  const result = await createCryptoOrderAndPayment({
    executor: createPostgresExecutor(),
    userId: auth.user.id,
    body,
    callbackUrl: `${baseUrl}/api/webhooks/nowpayments`,
  })
  if (result.status !== 200) {
    return auth.applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }
  return auth.applyCookies(NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } }))
}
