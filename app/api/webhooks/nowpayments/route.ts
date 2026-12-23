import { NextResponse, type NextRequest } from 'next/server'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { handleNowpaymentsIpn } from '@/lib/server/payments/nowpayments'
import { readBoundedText } from '@/lib/server/request-security'
import { isSupabaseMode } from '@/lib/supabase/mode'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 })
  }

  const bodyRead = await readBoundedText(request)
  if (!bodyRead.ok) {
    return NextResponse.json({ error: bodyRead.error }, { status: bodyRead.status })
  }

  let payload: Record<string, unknown>
  try {
    const parsed = JSON.parse(bodyRead.text) as unknown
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
    return NextResponse.json({ error: result.error }, { status: result.status, headers: { 'Cache-Control': 'no-store' } })
  }
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
