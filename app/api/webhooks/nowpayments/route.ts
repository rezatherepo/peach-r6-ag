import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { handleNowpaymentsIpn } from '@/lib/server/payments/nowpayments'
import { isSupabaseMode } from '@/lib/supabase/mode'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 })
  }

  let payload: Record<string, unknown>
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid IPN payload' }, { status: 400 })
    }
    payload = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const signature = request.headers.get('x-nowpayments-sig')
  const result = await handleNowpaymentsIpn({
    executor: createPostgresExecutor(),
    payload,
    signature,
  })
  if (result.status !== 200) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }
  return NextResponse.json(result)
}
