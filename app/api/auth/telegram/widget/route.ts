import { NextResponse, type NextRequest } from 'next/server'
import { getServerEnv } from '@/lib/env'
import { checkSameOrigin } from '@/lib/server/request-security'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { verifyTelegramWidgetAuth } from '@/lib/telegram-auth'

export async function POST(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }
  const csrfBlocked = checkSameOrigin(request)
  if (csrfBlocked) return csrfBlocked

  const botToken = getServerEnv().TELEGRAM_BOT_TOKEN?.trim() || ''
  if (!botToken) {
    return NextResponse.json({ error: 'Telegram bot token is not configured' }, { status: 503 })
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid Telegram payload' }, { status: 400 })
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'Invalid Telegram payload' }, { status: 400 })
  }

  const verification = verifyTelegramWidgetAuth(rawBody as Record<string, unknown>, botToken)
  if (!verification.ok) {
    return NextResponse.json({ error: 'Invalid or expired Telegram login data' }, { status: 401 })
  }

  const tg = verification.data
  const displayName = [tg.first_name, tg.last_name].filter(Boolean).join(' ').trim() || tg.username || `Telegram ${tg.id}`
  const admin = createSupabaseAdminClient()
  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)

  const {
    data: { user: currentUser },
  } = await supabase.auth.getUser()

  // Case 1: Already signed in -> link Telegram account to current user's profile
  if (currentUser) {
    const { data: conflict } = await admin
      .from('profiles')
      .select('id')
      .eq('telegram_user_id', tg.id)
      .neq('id', currentUser.id)
      .maybeSingle()

    if (conflict) {
      return applyCookies(
        NextResponse.json({ error: 'This Telegram account is already linked to another profile' }, { status: 409 }),
      )
    }

    const { error: linkErr } = await admin
      .from('profiles')
      .update({
        telegram_user_id: tg.id,
        telegram_username: tg.username ?? null,
        telegram_link_token: null,
      })
      .eq('id', currentUser.id)
      .is('deleted_at', null)

    if (linkErr) {
      return applyCookies(NextResponse.json({ error: 'Unable to link Telegram account' }, { status: 500 }))
    }

    return applyCookies(
      NextResponse.json({
        ok: true,
        linked: true,
        telegramUserId: tg.id,
        telegramUsername: tg.username ?? null,
      }),
    )
  }

  // Case 2: Signed out -> look up or provision user, then mint an httpOnly SSR session
  const { data: existingProfile } = await admin
    .from('profiles')
    .select('id, email, deleted_at')
    .eq('telegram_user_id', tg.id)
    .maybeSingle()

  let authEmail = ''
  if (existingProfile && !existingProfile.deleted_at) {
    const { data: authData } = await admin.auth.admin.getUserById(existingProfile.id)
    authEmail = authData.user?.email || existingProfile.email || ''
  } else {
    authEmail = `tg-${tg.id}@telegram.peach.invalid`
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: authEmail,
      email_confirm: true,
      user_metadata: {
        display_name: displayName,
        telegram_user_id: tg.id,
        telegram_username: tg.username ?? null,
      },
    })
    if (createErr || !created.user) {
      return applyCookies(NextResponse.json({ error: 'Unable to create Telegram session' }, { status: 500 }))
    }
    await admin
      .from('profiles')
      .update({
        display_name: displayName,
        telegram_user_id: tg.id,
        telegram_username: tg.username ?? null,
      })
      .eq('id', created.user.id)
  }

  if (!authEmail) {
    return applyCookies(NextResponse.json({ error: 'Unable to resolve Telegram account email' }, { status: 500 }))
  }

  const { data: linkData, error: magicErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: authEmail,
  })

  const tokenHash = linkData?.properties?.hashed_token
  if (magicErr || !tokenHash) {
    return applyCookies(NextResponse.json({ error: 'Unable to start Telegram session' }, { status: 500 }))
  }

  const { error: sessionErr } = await supabase.auth.verifyOtp({
    type: 'magiclink',
    token_hash: tokenHash,
  })

  if (sessionErr) {
    return applyCookies(NextResponse.json({ error: 'Unable to establish Telegram session' }, { status: 500 }))
  }

  return applyCookies(NextResponse.json({ ok: true, signedIn: true }))
}
