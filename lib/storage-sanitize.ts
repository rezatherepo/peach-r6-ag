import { scenes } from '@/lib/data'

export type Notice = { id: string; type: 'render_ready' | 'refund' | 'peaches_added' | 'plan'; title: string; body: string; createdAt: string; read: boolean; href?: string }
export type PeachesEntry = { id: string; amount: number; label: string; createdAt: string; expiresAt?: string }
export type UserRole = 'operator' | 'admin' | 'user'
export type UserState = {
  name: string
  email: string
  plan: 'Starter' | 'Studio' | 'Pro'
  role: UserRole
  peaches: number
  freeTrialUsed: boolean
  signedIn: boolean
  notifications: Notice[]
  ledger: PeachesEntry[]
}
export type Render = {
  id: string
  sceneId: string | null
  quality: string
  status: 'processing' | 'ready' | 'failed' | 'blocked'
  progress: number
  peachesCost: number
  unlocked: boolean
  refunded: boolean
  createdAt: string
  kind: 'video' | 'photo'
  title: string
  prompt?: string
  source: 'scene' | 'freeform' | 'photo'
  durationSeconds?: number
  referenceVideoSeconds?: number
  hasPhoto?: boolean
}
export type SavedPhoto = { id: string; name: string; tint: string; addedAt: string; consentConfirmed: boolean; usedIn: number }

const seededAt = '2026-12-19T10:42:00.000Z'

export const seedUserState: UserState = {
  name: 'Alex',
  email: 'alex@example.com',
  plan: 'Starter',
  role: 'operator',
  peaches: 1260,
  freeTrialUsed: false,
  signedIn: true,
  ledger: [
    { id: 'starter-allowance', amount: 1200, label: 'Starter plan allowance', createdAt: '2026-12-20T09:05:00.000Z', expiresAt: '2027-02-12T00:00:00.000Z' },
    { id: 'welcome-bonus', amount: 60, label: 'Welcome bonus', createdAt: '2026-12-20T09:00:00.000Z' },
  ],
  notifications: [
    { id: 'welcome', type: 'plan', title: 'Welcome to Peach Studio', body: 'Your studio is ready whenever you are.', createdAt: '2026-12-20T09:00:00.000Z', read: false },
    { id: 'preview', type: 'render_ready', title: 'Your free preview is ready', body: 'Your first scene is waiting in your Library.', createdAt: '2026-12-20T09:02:00.000Z', read: false },
    { id: 'plan', type: 'plan', title: 'Starter plan active', body: '1,200 Peaches have been added to your balance.', createdAt: '2026-12-20T09:05:00.000Z', read: true },
  ],
}

export const seedRenders: Render[] = [
  { id: 'render-4821', sceneId: scenes[0].id, quality: '720p', status: 'ready', progress: 100, peachesCost: 400, unlocked: false, refunded: false, createdAt: seededAt, kind: 'video', title: scenes[0].title, source: 'scene' },
  { id: 'render-4820', sceneId: scenes[3].id, quality: '720p', status: 'processing', progress: 58, peachesCost: 400, unlocked: false, refunded: false, createdAt: '2026-12-19T10:38:00.000Z', kind: 'video', title: scenes[3].title, source: 'scene' },
  { id: 'render-4819', sceneId: scenes[5].id, quality: '720p', status: 'failed', progress: 0, peachesCost: 200, unlocked: false, refunded: true, createdAt: '2026-12-19T16:16:00.000Z', kind: 'video', title: scenes[5].title, source: 'scene' },
  { id: 'render-4817', sceneId: scenes[6].id, quality: '720p', status: 'blocked', progress: 0, peachesCost: 400, unlocked: false, refunded: false, createdAt: '2026-12-17T16:16:00.000Z', kind: 'video', title: scenes[6].title, source: 'scene' },
  { id: 'render-4818', sceneId: scenes[1].id, quality: '720p', status: 'ready', progress: 100, peachesCost: 200, unlocked: false, refunded: false, createdAt: '2026-12-18T12:00:00.000Z', kind: 'video', title: scenes[1].title, source: 'scene' },
]

export const seedNotifications: Notice[] = [
  { id: 'notice-welcome', type: 'plan', title: 'Welcome to Peach Studio', body: 'Your studio is ready whenever you are.', createdAt: '2026-12-20T09:00:00.000Z', read: false },
  { id: 'notice-preview', type: 'render_ready', title: 'Your free preview is ready', body: 'Your first scene is waiting in your Library.', createdAt: '2026-12-20T09:02:00.000Z', read: false },
  { id: 'notice-plan', type: 'plan', title: 'Starter plan active', body: '1,200 Peaches have been added to your balance.', createdAt: '2026-12-20T09:05:00.000Z', read: true },
]

export const seedPhotos: SavedPhoto[] = [
  { id: 'photo-portrait-one', name: 'Portrait one', tint: '#e8c1ad', addedAt: '2026-12-18T10:00:00.000Z', consentConfirmed: true, usedIn: 3 },
  { id: 'photo-portrait-two', name: 'Portrait two', tint: '#c5d1cb', addedAt: '2026-12-19T10:00:00.000Z', consentConfirmed: true, usedIn: 1 },
  { id: 'photo-portrait-three', name: 'Portrait three', tint: '#ddcadd', addedAt: '2026-12-20T10:00:00.000Z', consentConfirmed: true, usedIn: 0 },
]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const PLANS = new Set<UserState['plan']>(['Starter', 'Studio', 'Pro'])
const ROLES = new Set<UserRole>(['operator', 'admin', 'user'])
const NOTICE_TYPES = new Set<Notice['type']>(['render_ready', 'refund', 'peaches_added', 'plan'])
const RENDER_STATUSES = new Set<Render['status']>(['processing', 'ready', 'failed', 'blocked'])
const RENDER_KINDS = new Set<Render['kind']>(['video', 'photo'])
const RENDER_SOURCES = new Set<Render['source']>(['scene', 'freeform', 'photo'])

function cleanNotice(item: unknown): Notice | null {
  if (!isRecord(item)) return null
  if (typeof item.id !== 'string' || !item.id.trim()) return null
  if (typeof item.type !== 'string' || !NOTICE_TYPES.has(item.type as Notice['type'])) return null
  if (typeof item.title !== 'string' || typeof item.body !== 'string') return null
  if (typeof item.createdAt !== 'string' || !item.createdAt) return null
  if (typeof item.read !== 'boolean') return null
  return { id: item.id, type: item.type as Notice['type'], title: item.title, body: item.body, createdAt: item.createdAt, read: item.read, ...(typeof item.href === 'string' && item.href.trim() ? { href: item.href } : {}) }
}

function cleanLedgerEntry(item: unknown): PeachesEntry | null {
  if (!isRecord(item)) return null
  if (typeof item.id !== 'string' || !item.id.trim()) return null
  if (typeof item.amount !== 'number' || !Number.isFinite(item.amount)) return null
  if (typeof item.label !== 'string' || !item.label) return null
  if (typeof item.createdAt !== 'string' || !item.createdAt) return null
  if (item.expiresAt !== undefined && typeof item.expiresAt !== 'string') return null
  return { id: item.id, amount: item.amount, label: item.label, createdAt: item.createdAt, ...(typeof item.expiresAt === 'string' ? { expiresAt: item.expiresAt } : {}) }
}

export function sanitizeUserState(raw: unknown): UserState {
  const cloneSeed = (): UserState => ({ ...seedUserState, notifications: seedUserState.notifications.map(n => ({ ...n })), ledger: seedUserState.ledger.map(e => ({ ...e })) })
  if (!isRecord(raw)) return cloneSeed()
  const notifications = Array.isArray(raw.notifications) ? raw.notifications.map(cleanNotice).filter((n): n is Notice => n !== null) : seedUserState.notifications.map(n => ({ ...n }))
  const ledger = Array.isArray(raw.ledger) ? raw.ledger.map(cleanLedgerEntry).filter((e): e is PeachesEntry => e !== null) : seedUserState.ledger.map(e => ({ ...e }))
  return {
    name: typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name : seedUserState.name,
    email: typeof raw.email === 'string' && raw.email.trim().length > 0 ? raw.email : seedUserState.email,
    plan: typeof raw.plan === 'string' && PLANS.has(raw.plan as UserState['plan']) ? (raw.plan as UserState['plan']) : seedUserState.plan,
    role: typeof raw.role === 'string' && ROLES.has(raw.role as UserRole) ? (raw.role as UserRole) : seedUserState.role,
    peaches: typeof raw.peaches === 'number' && Number.isFinite(raw.peaches) && raw.peaches >= 0 ? raw.peaches : seedUserState.peaches,
    freeTrialUsed: typeof raw.freeTrialUsed === 'boolean' ? raw.freeTrialUsed : seedUserState.freeTrialUsed,
    signedIn: typeof raw.signedIn === 'boolean' ? raw.signedIn : seedUserState.signedIn,
    notifications,
    ledger,
  }
}

export function sanitizeNotifications(raw: unknown): Notice[] {
  if (!Array.isArray(raw)) return seedNotifications.map(n => ({ ...n }))
  return raw.map(cleanNotice).filter((n): n is Notice => n !== null)
}

export function sanitizeRenders(raw: unknown): Render[] {
  if (!Array.isArray(raw)) return seedRenders.map(r => ({ ...r }))
  const out: Render[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) continue
    const sceneId = typeof item.sceneId === 'string' && item.sceneId.length > 0 ? item.sceneId : null
    const scene = sceneId ? scenes.find(s => s.id === sceneId) : undefined
    const status = typeof item.status === 'string' && RENDER_STATUSES.has(item.status as Render['status']) ? (item.status as Render['status']) : 'processing'
    const kind = typeof item.kind === 'string' && RENDER_KINDS.has(item.kind as Render['kind']) ? (item.kind as Render['kind']) : 'video'
    const source = typeof item.source === 'string' && RENDER_SOURCES.has(item.source as Render['source']) ? (item.source as Render['source']) : 'scene'
    const createdAt = typeof item.createdAt === 'string' && item.createdAt.length > 0 && !Number.isNaN(Date.parse(item.createdAt)) ? item.createdAt : seededAt
    out.push({
      id: item.id,
      sceneId,
      quality: typeof item.quality === 'string' && item.quality.length > 0 ? item.quality : '720p',
      status,
      progress: typeof item.progress === 'number' && Number.isFinite(item.progress) ? item.progress : 0,
      peachesCost: typeof item.peachesCost === 'number' && Number.isFinite(item.peachesCost) ? item.peachesCost : 0,
      unlocked: typeof item.unlocked === 'boolean' ? item.unlocked : false,
      refunded: typeof item.refunded === 'boolean' ? item.refunded : false,
      createdAt,
      kind,
      source,
      title: typeof item.title === 'string' && item.title.length > 0 ? item.title : scene?.title || 'Custom scene',
      ...(typeof item.prompt === 'string' ? { prompt: item.prompt } : {}),
      ...(typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds) ? { durationSeconds: item.durationSeconds } : {}),
      ...(typeof item.referenceVideoSeconds === 'number' && Number.isFinite(item.referenceVideoSeconds) ? { referenceVideoSeconds: item.referenceVideoSeconds } : {}),
      ...(typeof item.hasPhoto === 'boolean' ? { hasPhoto: item.hasPhoto } : {}),
    })
  }
  return out
}

export function sanitizePhotos(raw: unknown): SavedPhoto[] {
  if (!Array.isArray(raw)) return seedPhotos.map(p => ({ ...p }))
  const out: SavedPhoto[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim()) continue
    out.push({
      id: item.id,
      name: item.name,
      tint: typeof item.tint === 'string' && item.tint.length > 0 ? item.tint : '#e8c1ad',
      addedAt: typeof item.addedAt === 'string' && item.addedAt.length > 0 ? item.addedAt : '2026-12-18T10:00:00.000Z',
      consentConfirmed: typeof item.consentConfirmed === 'boolean' ? item.consentConfirmed : false,
      usedIn: typeof item.usedIn === 'number' && Number.isFinite(item.usedIn) ? item.usedIn : 0,
    })
  }
  return out
}
