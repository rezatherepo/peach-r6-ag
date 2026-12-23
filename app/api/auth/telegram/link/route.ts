import { NextResponse, type NextRequest } from 'next/server'
import { publicEnv } from '@/lib/env'
import { checkSameOrigin } from '@/lib/server/request-security'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { generateTelegramLinkToken } from '@/lib/telegram-auth'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  const token = generateTelegramLinkToken()
  const admin = createSupabaseAdminClient()
  const { error } = await admin
    .from('profiles')
    .update({ telegram_link_token: token })
    .eq('id', user.id)
    .is('deleted_at', null)

  if (error) {
    return applyCookies(NextResponse.json({ error: 'Unable to create Telegram link token' }, { status: 500 }))
  }

  const botUsername = publicEnv.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || null
  const deepLink = botUsername ? `https://t.me/${botUsername}?start=${token}` : null

  return applyCookies(NextResponse.json({ token, botUsername, deepLink }))
}

export async function DELETE(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  const admin = createSupabaseAdminClient()
  const { error } = await admin
    .from('profiles')
    .update({
      telegram_user_id: null,
      telegram_username: null,
      telegram_link_token: null,
    })
    .eq('id', user.id)
    .is('deleted_at', null)

  if (error) {
    return applyCookies(NextResponse.json({ error: 'Unable to disconnect Telegram' }, { status: 500 }))
  }

  return applyCookies(NextResponse.json({ connected: false }))
}
