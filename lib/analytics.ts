export const STUDIO_EVENTS = [
  'age_confirmed',
  'signup',
  'signin',
  'scene_viewed',
  'create_started',
  'free_preview_started',
  'render_started',
  'render_completed',
  'unlock_clicked',
  'upgrade_clicked',
  'checkout_completed',
  'freeform_used',
  'photo_mode_used',
  'invite_copied',
  'report_submitted',
  'flash_bonus_claimed',
] as const

export type StudioEvent = (typeof STUDIO_EVENTS)[number]

type AnalyticsEvent = { event: StudioEvent; props?: Record<string, string | number | boolean | null>; time: string }
const STORAGE_KEY = 'peach-studio-analytics-v1'
const MAX_EVENTS = 250

export function track(event: StudioEvent, props?: AnalyticsEvent['props']) {
  if (typeof window === 'undefined') return
  try {
    const preferences = JSON.parse(localStorage.getItem('peach-account-preferences-v1') || '[true,false,true]')
    if (Array.isArray(preferences) && preferences[2] === false) return
  } catch { return }
  const entry: AnalyticsEvent = { event, props, time: new Date().toISOString() }
  try {
    const current = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    const events = Array.isArray(current) ? current : []
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...events, entry].slice(-MAX_EVENTS)))
  } catch {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([entry]))
  }
  if (process.env.NODE_ENV === 'development') console.debug('[Peach Studio analytics]', entry)
}

export function readEvents(): AnalyticsEvent[] {
  if (typeof window === 'undefined') return []
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(value) ? value as AnalyticsEvent[] : []
  } catch { return [] }
}
