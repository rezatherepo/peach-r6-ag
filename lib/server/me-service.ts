import type { SupabaseClient, User } from '@supabase/supabase-js'
import type { Notice, PeachesEntry } from '@/lib/storage-sanitize'
import { resolveVaultUploadKey } from '@/lib/server/consent-api'
import { getR2Storage, isR2Configured, userRendersPrefix, userUploadsPrefix, type R2Storage } from '@/lib/storage/r2'
import {
  buildProfileUpdate,
  cleanNotificationPrefs,
  dbLocaleToUiLanguage,
  dbPlanToTier,
  dbPlanToUiPlan,
  dbRoleToUiRole,
  type MeApiPayload,
  type ProfileRow,
} from './me-schema'

const SAFE_PROFILE_SELECT =
  'id, display_name, email, locale, role, plan, plan_status, plan_expires_at, free_trial_used, age_confirmed_at, terms_version, privacy_version, telegram_user_id, telegram_username, notification_prefs, created_at, deleted_at'

function normalizeNoticeType(raw: string): Notice['type'] {
  if (raw === 'render_ready' || raw === 'refund' || raw === 'peaches_added' || raw === 'plan') {
    return raw
  }
  return 'plan'
}

export async function fetchMePayload(params: {
  supabase: SupabaseClient
  admin?: SupabaseClient
  user: Pick<User, 'id' | 'email' | 'user_metadata'>
}): Promise<{ status: 200; data: MeApiPayload } | { status: 401 | 404 | 500; error: string }> {
  const { supabase, admin, user } = params

  const { data: initialProfile, error: profileErr } = await supabase
    .from('profiles')
    .select(SAFE_PROFILE_SELECT)
    .eq('id', user.id)
    .maybeSingle()

  if (profileErr) {
    return { status: 500, error: 'Unable to load profile' }
  }

  let profile = initialProfile as (ProfileRow & { deleted_at?: string | null }) | null

  // Handle freshly created users if the trigger hasn't settled or admin seed bypassed auth metadata
  if (!profile && admin) {
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>
    const fallbackName =
      (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
      (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
      (typeof meta.name === 'string' && meta.name.trim()) ||
      (user.email ? user.email.split('@')[0] : 'Studio member')

    await admin.from('profiles').upsert(
      {
        id: user.id,
        display_name: fallbackName,
        email: user.email ?? '',
      },
      { onConflict: 'id', ignoreDuplicates: true },
    )

    const { data: created } = await supabase
      .from('profiles')
      .select(SAFE_PROFILE_SELECT)
      .eq('id', user.id)
      .maybeSingle()
    profile = created as (ProfileRow & { deleted_at?: string | null }) | null
  }

  if (!profile || profile.deleted_at) {
    return { status: 401, error: 'Account not active' }
  }

  const [balanceRes, ledgerRes, noticesRes] = await Promise.all([
    supabase.from('peach_balances').select('balance').eq('user_id', user.id).maybeSingle(),
    supabase
      .from('peach_ledger')
      .select('id, amount, label, created_at, expires_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('notifications')
      .select('id, type, title, body, href, read_at, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30),
  ])

  const balanceRow = balanceRes.data as { balance?: number | string | null } | null
  const peaches = Math.max(0, Number(balanceRow?.balance ?? 0) || 0)

  const ledger: PeachesEntry[] = Array.isArray(ledgerRes.data)
    ? ledgerRes.data.map(row => ({
        id: String(row.id),
        amount: Number(row.amount) || 0,
        label: String(row.label || ''),
        createdAt: String(row.created_at),
        ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      }))
    : []

  const notifications: Notice[] = Array.isArray(noticesRes.data)
    ? noticesRes.data.map(row => ({
        id: String(row.id),
        type: normalizeNoticeType(String(row.type || 'plan')),
        title: String(row.title || ''),
        body: String(row.body || ''),
        createdAt: String(row.created_at),
        read: Boolean(row.read_at),
        ...(typeof row.href === 'string' && row.href.trim() ? { href: row.href } : {}),
      }))
    : []

  const locale =
    profile.locale === 'es' || profile.locale === 'de' || profile.locale === 'fr' ? profile.locale : 'en'

  return {
    status: 200,
    data: {
      user: {
        id: profile.id,
        name: profile.display_name || (profile.email ? profile.email.split('@')[0] : 'Studio member'),
        email: profile.email || user.email || '',
        locale,
        role: dbRoleToUiRole(profile.role),
        plan: dbPlanToUiPlan(profile.plan),
        planTier: dbPlanToTier(profile.plan),
        planStatus: profile.plan_status || 'active',
        planExpiresAt: profile.plan_expires_at ?? null,
        peaches,
        freeTrialUsed: Boolean(profile.free_trial_used),
        ageConfirmedAt: profile.age_confirmed_at ?? null,
        termsVersion: profile.terms_version ?? null,
        privacyVersion: profile.privacy_version ?? null,
        telegramUserId: profile.telegram_user_id === null ? null : Number(profile.telegram_user_id),
        telegramUsername: profile.telegram_username ?? null,
        notificationPrefs: cleanNotificationPrefs(profile.notification_prefs),
        createdAt: profile.created_at,
        notifications,
        ledger,
      },
    },
  }
}

export async function updateMeProfile(params: {
  admin: SupabaseClient
  userId: string
  body: unknown
}) {
  const validated = buildProfileUpdate(params.body)
  if (!validated.ok) return { status: 400 as const, error: validated.error }

  const { data, error } = await params.admin
    .from('profiles')
    .update(validated.updates)
    .eq('id', params.userId)
    .is('deleted_at', null)
    .select(SAFE_PROFILE_SELECT)
    .maybeSingle()

  if (error || !data) {
    return { status: 500 as const, error: 'Unable to update profile' }
  }

  const profile = data as ProfileRow
  return {
    status: 200 as const,
    profile: {
      id: profile.id,
      name: profile.display_name,
      email: profile.email,
      locale: profile.locale,
      language: dbLocaleToUiLanguage(profile.locale),
      role: dbRoleToUiRole(profile.role),
      plan: dbPlanToUiPlan(profile.plan),
      planTier: dbPlanToTier(profile.plan),
      ageConfirmedAt: profile.age_confirmed_at,
      termsVersion: profile.terms_version,
      privacyVersion: profile.privacy_version,
      notificationPrefs: cleanNotificationPrefs(profile.notification_prefs),
    },
  }
}

export async function exportMeData(params: { supabase: SupabaseClient; userId: string }) {
  const { supabase, userId } = params
  const [profileRes, ledgerRes, rendersRes, photosRes, notificationsRes] = await Promise.all([
    supabase.from('profiles').select(SAFE_PROFILE_SELECT).eq('id', userId).maybeSingle(),
    supabase
      .from('peach_ledger')
      .select('id, type, amount, balance_after, label, reference_type, reference_id, expires_at, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('renders')
      .select('id, short_id, kind, source, scene_id, quality, status, progress, peaches_cost, unlocked, peaches_refunded, prompt, duration_seconds, has_photo, created_at, completed_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('photos')
      .select('id, label, mime, width, height, status, consent_confirmed_at, used_in, created_at')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false }),
    supabase
      .from('notifications')
      .select('id, type, title, body, href, read_at, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
  ])

  const profile = profileRes.data as ProfileRow | null
  if (!profile) return { status: 404 as const, error: 'Profile not found' }

  return {
    status: 200 as const,
    payload: {
      exportedAt: new Date().toISOString(),
      profile: {
        id: profile.id,
        name: profile.display_name,
        email: profile.email,
        locale: profile.locale,
        role: dbRoleToUiRole(profile.role),
        plan: dbPlanToUiPlan(profile.plan),
        planTier: dbPlanToTier(profile.plan),
        freeTrialUsed: Boolean(profile.free_trial_used),
        ageConfirmedAt: profile.age_confirmed_at,
        termsVersion: profile.terms_version,
        privacyVersion: profile.privacy_version,
        telegramUserId: profile.telegram_user_id,
        telegramUsername: profile.telegram_username,
        notificationPrefs: cleanNotificationPrefs(profile.notification_prefs),
        createdAt: profile.created_at,
      },
      ledger: ledgerRes.data ?? [],
      renders: rendersRes.data ?? [],
      savedPhotos: photosRes.data ?? [],
      notifications: notificationsRes.data ?? [],
    },
  }
}

export async function deleteMeAccount(params: {
  supabase: SupabaseClient
  admin: SupabaseClient
  userId: string
  r2?: R2Storage
}) {
  const { supabase, admin, userId } = params
  const willPurgeR2 = Boolean(params.r2 || isR2Configured())

  // 0. Snapshot per-render IDs and private consent vault keys before auth deletion cascades DB rows.
  const renderIds: string[] = []
  const consentEvidenceRefs: string[] = []
  if (willPurgeR2) {
    const rendersBuilder = admin.from('renders')
    if (typeof rendersBuilder.select === 'function') {
      const { data: userRenders } = await rendersBuilder.select('id').eq('user_id', userId)
      for (const r of (userRenders ?? []) as Array<{ id?: unknown }>) {
        if (typeof r.id === 'string' && r.id) renderIds.push(r.id)
      }
    }
    const photosBuilder = admin.from('photos')
    if (typeof photosBuilder.select === 'function') {
      const { data: userPhotos } = await photosBuilder.select('id').eq('user_id', userId)
      const photoIds = ((userPhotos ?? []) as Array<{ id?: unknown }>)
        .map(p => p.id)
        .filter((id): id is string => typeof id === 'string' && Boolean(id))
      if (photoIds.length > 0) {
        const consentBuilder = admin.from('consent')
        if (typeof consentBuilder.select === 'function') {
          const { data: grants } = await consentBuilder.select('evidence_ref').in('photo_id', photoIds)
          for (const g of (grants ?? []) as Array<{ evidence_ref?: unknown }>) {
            if (typeof g.evidence_ref === 'string' && g.evidence_ref) consentEvidenceRefs.push(g.evidence_ref)
          }
        }
      }
    }
  }

  // 1. Stop auto-renew / cancel any active subscriptions first
  await admin
    .from('subscriptions')
    .update({ cancel_at_period_end: true, status: 'canceled' })
    .eq('user_id', userId)
    .in('status', ['pending', 'active', 'past_due'])

  // 2. Clear lots & holds (peach_lots.ledger_entry_id is ON DELETE RESTRICT).
  // Scrubbing peach_ledger labels is a pre-cascade no-op under the current schema because
  // step 5 removes the profile and peach_ledger.user_id is ON DELETE CASCADE (privacy-clean default).
  await admin.from('peach_holds').delete().eq('user_id', userId)
  await admin.from('peach_lots').delete().eq('user_id', userId)
  await admin.from('peach_ledger').update({ label: '[deleted account]', reference_id: null }).eq('user_id', userId)

  // 3. Anonymize retained support/report rows whose user_id is ON DELETE SET NULL
  await admin.from('support_tickets').update({ email: 'deleted@redacted.invalid', user_id: null }).eq('user_id', userId)
  await admin.from('reports').update({ email: 'deleted@redacted.invalid', user_id: null }).eq('user_id', userId)

  // 4. Mark profile deleted & scrub PII before auth user deletion cascades child rows
  await admin
    .from('profiles')
    .update({
      deleted_at: new Date().toISOString(),
      display_name: 'Deleted user',
      email: '',
      telegram_user_id: null,
      telegram_username: null,
      telegram_link_token: null,
    })
    .eq('id', userId)

  // 5. Delete the Supabase Auth user via service role (cascades profile and user-owned tables)
  const { error: deleteErr } = await admin.auth.admin.deleteUser(userId)
  if (deleteErr) {
    return { status: 500 as const, error: 'Unable to delete account' }
  }

  // 6. Purge user-owned R2 objects (uploads, legacy user renders prefix, per-render prefixes, and private R2 vault refs)
  let r2PurgeDeferred = true
  if (willPurgeR2) {
    const r2 = params.r2 ?? getR2Storage()
    const uploadsBucket = r2.resolveBucket('uploads')
    const vaultKeys = Array.from(
      new Set(
        consentEvidenceRefs
          .map(ref => resolveVaultUploadKey(ref, uploadsBucket))
          .filter((key): key is string => Boolean(key)),
      ),
    )

    const tasks: Array<Promise<unknown>> = [
      r2.deletePrefix({ bucket: 'uploads', prefix: userUploadsPrefix(userId) }),
      r2.deletePrefix({ bucket: 'renders', prefix: userRendersPrefix(userId) }),
      ...renderIds.map(renderId => r2.deletePrefix({ bucket: 'renders', prefix: `renders/${renderId}/` })),
      ...vaultKeys.map(key => r2.delete({ bucket: 'uploads', key }).catch(() => undefined)),
    ]
    await Promise.all(tasks)
    r2PurgeDeferred = false
  }

  // 7. Revoke global session cookies cleanly (ignore errors after user deletion)
  await supabase.auth.signOut({ scope: 'global' }).catch(() => undefined)

  return {
    status: 200 as const,
    r2PurgeDeferred,
  }
}
