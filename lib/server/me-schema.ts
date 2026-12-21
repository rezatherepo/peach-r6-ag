import { z } from 'zod'
import type { Notice, PeachesEntry, UserRole, UserState } from '@/lib/storage-sanitize'

export const NOTIFICATION_PREFS_DEFAULT = { product: true, email: true, marketing: false }

export const patchMeSchema = z
  .object({
    displayName: z.string().trim().min(1, 'Enter your name').max(60).optional(),
    locale: z.enum(['en', 'es', 'de', 'fr']).optional(),
    notificationPrefs: z
      .object({
        product: z.boolean(),
        email: z.boolean(),
        marketing: z.boolean(),
      })
      .strict()
      .optional(),
    ageConfirmedAt: z
      .string()
      .refine(value => !Number.isNaN(Date.parse(value)), { message: 'Invalid timestamp' })
      .optional(),
    termsVersion: z.string().trim().min(1).max(32).optional(),
    privacyVersion: z.string().trim().min(1).max(32).optional(),
  })
  .strip()

export type ProfileUpdateColumns = {
  display_name?: string
  locale?: 'en' | 'es' | 'de' | 'fr'
  notification_prefs?: { product: boolean; email: boolean; marketing: boolean }
  age_confirmed_at?: string
  terms_version?: string
  privacy_version?: string
}

/** Validates and strips non-editable fields (never role, plan, or balance). */
export function buildProfileUpdate(
  rawBody: unknown,
): { ok: true; updates: ProfileUpdateColumns } | { ok: false; error: string } {
  const parsed = patchMeSchema.safeParse(rawBody)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, error: issue?.message || 'Invalid profile update' }
  }

  const updates: ProfileUpdateColumns = {}
  if (parsed.data.displayName !== undefined) updates.display_name = parsed.data.displayName
  if (parsed.data.locale !== undefined) updates.locale = parsed.data.locale
  if (parsed.data.notificationPrefs !== undefined) updates.notification_prefs = parsed.data.notificationPrefs
  if (parsed.data.ageConfirmedAt !== undefined) updates.age_confirmed_at = parsed.data.ageConfirmedAt
  if (parsed.data.termsVersion !== undefined) updates.terms_version = parsed.data.termsVersion
  if (parsed.data.privacyVersion !== undefined) updates.privacy_version = parsed.data.privacyVersion

  if (Object.keys(updates).length === 0) {
    return { ok: false, error: 'No editable profile fields provided' }
  }
  return { ok: true, updates }
}

export type DbPlanTier = 'free' | 'starter' | 'studio' | 'pro'
export type DbLocale = 'en' | 'es' | 'de' | 'fr'

export function dbPlanToUiPlan(rawPlan: string | null | undefined): UserState['plan'] {
  if (rawPlan === 'studio') return 'Studio'
  if (rawPlan === 'pro') return 'Pro'
  return 'Starter'
}

export function dbPlanToTier(rawPlan: string | null | undefined): DbPlanTier {
  if (rawPlan === 'starter' || rawPlan === 'studio' || rawPlan === 'pro') return rawPlan
  return 'free'
}

export function dbRoleToUiRole(rawRole: string | null | undefined): UserRole {
  if (rawRole === 'operator' || rawRole === 'admin') return rawRole
  return 'user'
}

export function dbLocaleToUiLanguage(locale: string | null | undefined): 'English' | 'Español' | 'Deutsch' | 'Français' {
  if (locale === 'es') return 'Español'
  if (locale === 'de') return 'Deutsch'
  if (locale === 'fr') return 'Français'
  return 'English'
}

export function uiLanguageToDbLocale(language: string): DbLocale {
  if (language === 'Español') return 'es'
  if (language === 'Deutsch') return 'de'
  if (language === 'Français') return 'fr'
  return 'en'
}

export type ProfileRow = {
  id: string
  display_name: string
  email: string
  locale: string
  role: string
  plan: string
  plan_status: string
  plan_expires_at: string | null
  free_trial_used: boolean
  age_confirmed_at: string | null
  terms_version: string | null
  privacy_version: string | null
  telegram_user_id: number | null
  telegram_username: string | null
  notification_prefs: unknown
  created_at: string
}

export type MeApiPayload = {
  user: {
    id: string
    name: string
    email: string
    locale: DbLocale
    role: UserRole
    plan: UserState['plan']
    planTier: DbPlanTier
    planStatus: string
    planExpiresAt: string | null
    peaches: number
    freeTrialUsed: boolean
    ageConfirmedAt: string | null
    termsVersion: string | null
    privacyVersion: string | null
    telegramUserId: number | null
    telegramUsername: string | null
    notificationPrefs: { product: boolean; email: boolean; marketing: boolean }
    createdAt: string
    notifications: Notice[]
    ledger: PeachesEntry[]
  }
}

export function cleanNotificationPrefs(raw: unknown): { product: boolean; email: boolean; marketing: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...NOTIFICATION_PREFS_DEFAULT }
  const rec = raw as Record<string, unknown>
  return {
    product: typeof rec.product === 'boolean' ? rec.product : true,
    email: typeof rec.email === 'boolean' ? rec.email : true,
    marketing: typeof rec.marketing === 'boolean' ? rec.marketing : false,
  }
}
