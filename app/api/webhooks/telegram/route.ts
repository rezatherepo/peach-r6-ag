import { NextResponse, type NextRequest } from 'next/server'
import { getServerEnv } from '@/lib/env'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { handleTelegramPaymentUpdate, type TelegramPaymentUpdate } from '@/lib/server/payments/stars'
import { readBoundedText } from '@/lib/server/request-security'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { extractTelegramStartToken, timingSafeTokenEqual } from '@/lib/telegram-auth'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 })
  }

  const expectedSecret = getServerEnv().TELEGRAM_WEBHOOK_SECRET?.trim() || ''
  if (!expectedSecret) {
    return NextResponse.json({ error: 'Telegram webhook secret is not configured' }, { status: 503 })
  }

  const headerSecret = request.headers.get('x-telegram-bot-api-secret-token')?.trim() || ''
  if (!headerSecret || !timingSafeTokenEqual(headerSecret, expectedSecret)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const bodyRead = await readBoundedText(request)
  if (!bodyRead.ok) {
    return NextResponse.json({ error: bodyRead.error }, { status: bodyRead.status })
  }

  let update: TelegramPaymentUpdate
  try {
    const parsed = JSON.parse(bodyRead.text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 400 })
    }
    update = parsed as TelegramPaymentUpdate
  } catch {
    return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 400 })
  }

  // Handle Stars payments first (pre_checkout_query / successful_payment)
  if (update.pre_checkout_query || update.message?.successful_payment) {
    const result = await handleTelegramPaymentUpdate({
      executor: createPostgresExecutor(),
      update,
    })
    return NextResponse.json({ ok: true, ...result })
  }

  // Fallback: handle /start <link-token> account linking
  const token = extractTelegramStartToken(update.message?.text)
  const tgUserId = update.message?.from?.id
  if (!token || typeof tgUserId !== 'number' || !Number.isInteger(tgUserId) || tgUserId <= 0) {
    return NextResponse.json({ ok: true, handled: false })
  }

  const admin = createSupabaseAdminClient()
  const { data: profile } = await admin
    .from('profiles')
    .select('id')
    .eq('telegram_link_token', token)
    .is('deleted_at', null)
    .is('suspended_at', null)
    .maybeSingle()

  if (!profile) {
    return NextResponse.json({ ok: true, linked: false })
  }

  const { data: existingOwner } = await admin
    .from('profiles')
    .select('id')
    .eq('telegram_user_id', tgUserId)
    .neq('id', profile.id)
    .maybeSingle()

  if (existingOwner) {
    return NextResponse.json({ ok: true, linked: false, reason: 'already_linked' })
  }

  await admin
    .from('profiles')
    .update({
      telegram_user_id: tgUserId,
      telegram_username: update.message?.from?.username ?? null,
      telegram_link_token: null,
    })
    .eq('id', profile.id)

  return NextResponse.json({ ok: true, linked: true })
}
