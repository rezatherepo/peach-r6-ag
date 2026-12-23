import { sql } from 'drizzle-orm'
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

// Mirrors supabase/migrations/0001_init.sql and subsequent migrations for typed queries.
// Hand-written SQL migrations are the source of truth; keep this file in sync with them.

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()

export type SceneTint = { from: string; to: string; accent: string }

// ---------------------------------------------------------------------------
// Identity & billing
// ---------------------------------------------------------------------------

export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey(),
  displayName: text('display_name').notNull().default(''),
  email: text('email').notNull().default(''),
  locale: text('locale').notNull().default('en'),
  role: text('role').notNull().default('user'),
  plan: text('plan').notNull().default('free'),
  planStatus: text('plan_status').notNull().default('active'),
  planExpiresAt: timestamp('plan_expires_at', { withTimezone: true }),
  freeTrialUsed: boolean('free_trial_used').notNull().default(false),
  ageConfirmedAt: timestamp('age_confirmed_at', { withTimezone: true }),
  termsVersion: text('terms_version'),
  privacyVersion: text('privacy_version'),
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).unique(),
  telegramUsername: text('telegram_username'),
  telegramLinkToken: text('telegram_link_token'),
  referralCode: text('referral_code').unique(),
  notificationPrefs: jsonb('notification_prefs').$type<{ product: boolean; email: boolean; marketing: boolean }>().notNull().default({ product: true, email: true, marketing: false }),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
})

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerCustomerId: text('provider_customer_id'),
    providerSubscriptionId: text('provider_subscription_id').unique(),
    plan: text('plan').notNull(),
    billingInterval: text('billing_interval').notNull().default('monthly'),
    status: text('status').notNull().default('pending'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('subscriptions_user_id_idx').on(t.userId, t.createdAt.desc()),
    index('subscriptions_status_idx').on(t.status).where(sql`status in ('active', 'past_due')`),
  ],
)

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerInvoiceId: text('provider_invoice_id'),
    providerPaymentId: text('provider_payment_id'),
    kind: text('kind').notNull(),
    sku: text('sku').notNull(),
    payCurrency: text('pay_currency'),
    payAmount: numeric('pay_amount', { precision: 24, scale: 8 }),
    amountUsdCents: integer('amount_usd_cents').notNull(),
    status: text('status').notNull().default('pending'),
    rawPayload: jsonb('raw_payload'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('orders_provider_invoice_unique').on(t.provider, t.providerInvoiceId),
    unique('orders_provider_payment_unique').on(t.provider, t.providerPaymentId),
    index('orders_user_id_idx').on(t.userId, t.createdAt.desc()),
    index('orders_status_idx').on(t.status).where(sql`status in ('pending', 'confirming')`),
  ],
)

export const paymentEvents = pgTable(
  'payment_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    provider: text('provider').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    payload: jsonb('payload').notNull().default({}),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  t => [unique('payment_events_provider_event_unique').on(t.provider, t.providerEventId)],
)

// ---------------------------------------------------------------------------
// Peaches ledger
// ---------------------------------------------------------------------------

export const peachLedger = pgTable(
  'peach_ledger',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    balanceAfter: bigint('balance_after', { mode: 'number' }).notNull(),
    label: text('label').notNull().default(''),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    createdAt: createdAt(),
  },
  t => [
    index('peach_ledger_user_idx').on(t.userId, t.createdAt.desc()),
    index('peach_ledger_reference_idx').on(t.referenceType, t.referenceId),
  ],
)

export const peachBalances = pgTable('peach_balances', {
  userId: uuid('user_id').primaryKey().references(() => profiles.id, { onDelete: 'cascade' }),
  balance: bigint('balance', { mode: 'number' }).notNull().default(0),
  updatedAt: updatedAt(),
})

export const peachLots = pgTable(
  'peach_lots',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    ledgerEntryId: uuid('ledger_entry_id').notNull().references(() => peachLedger.id, { onDelete: 'restrict' }),
    sourceType: text('source_type').notNull(),
    amountGranted: bigint('amount_granted', { mode: 'number' }).notNull(),
    amountRemaining: bigint('amount_remaining', { mode: 'number' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  t => [
    index('peach_lots_spendable_idx')
      .on(t.userId, t.expiresAt, t.createdAt)
      .where(sql`amount_remaining > 0`),
  ],
)

export const peachHolds = pgTable(
  'peach_holds',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    renderId: uuid('render_id').notNull().unique(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('held'),
    lotAllocations: jsonb('lot_allocations').$type<Array<{ lotId: string; amount: number }>>().notNull().default([]),
    holdIdempotencyKey: text('hold_idempotency_key').unique(),
    ledgerCaptureId: uuid('ledger_capture_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    ledgerReleaseId: uuid('ledger_release_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  t => [
    index('peach_holds_user_idx').on(t.userId, t.createdAt.desc()),
    index('peach_holds_open_idx').on(t.createdAt).where(sql`status = 'held'`),
  ],
)

export const flashCampaigns = pgTable('flash_campaigns', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  name: text('name').notNull(),
  amount: integer('amount').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).defaultNow().notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  expiresInDays: integer('expires_in_days').notNull().default(7),
  perUserLimit: integer('per_user_limit').notNull().default(1),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
})

export const flashClaims = pgTable(
  'flash_claims',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    campaignId: uuid('campaign_id').notNull().references(() => flashCampaigns.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    ledgerEntryId: uuid('ledger_entry_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  t => [unique('flash_claims_campaign_user_unique').on(t.campaignId, t.userId)],
)
// ---------------------------------------------------------------------------
// Scene catalog
// ---------------------------------------------------------------------------

export const categories = pgTable('categories', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
})

export const scenes = pgTable(
  'scenes',
  {
    contentLabel: text('content_label').notNull().default('unreviewed'),
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    tagline: text('tagline').notNull().default(''),
    description: text('description').notNull().default(''),
    durationSeconds: smallint('duration_seconds').notNull(),
    castType: text('cast_type').notNull(),
    referenceCount: smallint('reference_count').notNull(),
    requiredPlan: text('required_plan').notNull().default('starter'),
    isNew: boolean('is_new').notNull().default(false),
    isTryFree: boolean('is_try_free').notNull().default(false),
    popularity: integer('popularity').notNull().default(0),
    tint: jsonb('tint').$type<Partial<SceneTint>>().notNull().default({}),
    status: text('status').notNull().default('draft'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('scenes_published_idx').on(t.status, t.popularity.desc()).where(sql`status = 'published'`),
    uniqueIndex('scenes_single_try_free_idx').on(t.isTryFree).where(sql`is_try_free`),
  ],
)

export const sceneCategories = pgTable(
  'scene_categories',
  {
    sceneId: text('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    categoryId: text('category_id').notNull().references(() => categories.id, { onDelete: 'cascade' }),
  },
  t => [
    primaryKey({ columns: [t.sceneId, t.categoryId] }),
    index('scene_categories_category_idx').on(t.categoryId),
  ],
)

export const sceneAssets = pgTable(
  'scene_assets',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    sceneId: text('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    r2Key: text('r2_key').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    bytes: bigint('bytes', { mode: 'number' }),
    createdAt: createdAt(),
  },
  t => [
    unique('scene_assets_scene_kind_key_unique').on(t.sceneId, t.kind, t.r2Key),
    index('scene_assets_scene_idx').on(t.sceneId, t.kind),
  ],
)

export const sceneVersions = pgTable(
  'scene_versions',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    sceneId: text('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    status: text('status').notNull().default('draft'),
    capability: text('capability').notNull().default('scene_video'),
    provider: text('provider'),
    workflowKey: text('workflow_key'),
    workflowJson: jsonb('workflow_json'),
    promptTemplate: text('prompt_template'),
    negativePrompt: text('negative_prompt'),
    modelConfig: jsonb('model_config').notNull().default({}),
    notes: text('notes'),
    createdAt: createdAt(),
  },
  t => [
    unique('scene_versions_scene_version_unique').on(t.sceneId, t.version),
    uniqueIndex('scene_versions_one_active_idx').on(t.sceneId).where(sql`status = 'active'`),
  ],
)

export const scenePrices = pgTable('scene_prices', {
  sceneId: text('scene_id').primaryKey().references(() => scenes.id, { onDelete: 'cascade' }),
  peachesCost720p: integer('peaches_cost_720p').notNull(),
  peachesCost1080p: integer('peaches_cost_1080p').notNull(),
  cleanUnlockCost: integer('clean_unlock_cost').notNull(),
  updatedAt: updatedAt(),
})

// ---------------------------------------------------------------------------
// Photos & uploads
// ---------------------------------------------------------------------------

export const photos = pgTable(
  'photos',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    label: text('label').notNull().default(''),
    originalKey: text('original_key'),
    processedKey: text('processed_key'),
    thumbKey: text('thumb_key'),
    mime: text('mime'),
    width: integer('width'),
    height: integer('height'),
    bytes: bigint('bytes', { mode: 'number' }),
    faceCount: integer('face_count'),
    faceBox: jsonb('face_box').$type<{ x: number; y: number; w: number; h: number } | null>(),
    faceScore: numeric('face_score', { precision: 5, scale: 4 }),
    qualityScore: numeric('quality_score', { precision: 5, scale: 4 }),
    status: text('status').notNull().default('uploading'),
    rejectReason: text('reject_reason'),
    consentConfirmedAt: timestamp('consent_confirmed_at', { withTimezone: true }),
    usedIn: integer('used_in').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  t => [index('photos_user_idx').on(t.userId, t.createdAt.desc()).where(sql`deleted_at is null`)],
)

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(),
    r2Key: text('r2_key').notNull(),
    contentType: text('content_type'),
    maxBytes: integer('max_bytes'),
    durationMs: integer('duration_ms'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).default(sql`now() + interval '1 hour'`).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  t => [index('upload_sessions_user_idx').on(t.userId, t.createdAt.desc())],
)

// ---------------------------------------------------------------------------
// Renders (jobs)
// ---------------------------------------------------------------------------

export const renders = pgTable(
  'renders',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    shortId: text('short_id').notNull().unique().default(sql`'render-' || nextval('public.render_short_seq')::text`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    source: text('source').notNull(),
    sceneId: text('scene_id').references(() => scenes.id, { onDelete: 'set null' }),
    sceneVersionId: uuid('scene_version_id').references(() => sceneVersions.id, { onDelete: 'set null' }),
    quality: text('quality').notNull(),
    status: text('status').notNull().default('queued'),
    stage: text('stage'),
    progress: smallint('progress').notNull().default(0),
    prompt: text('prompt'),
    enhancedPrompt: text('enhanced_prompt'),
    negativePrompt: text('negative_prompt'),
    durationSeconds: smallint('duration_seconds'),
    referenceVideoKey: text('reference_video_key'),
    hasPhoto: boolean('has_photo').notNull().default(false),
    peachesCost: integer('peaches_cost').notNull().default(0),
    cleanUnlockCost: integer('clean_unlock_cost').notNull().default(0),
    unlocked: boolean('unlocked').notNull().default(false),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
    peachesRefunded: boolean('peaches_refunded').notNull().default(false),
    refundLedgerId: uuid('refund_ledger_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    emailMeWhenReady: boolean('email_me_when_ready').notNull().default(true),
    outputKeyClean: text('output_key_clean'),
    outputKeyPreview: text('output_key_preview'),
    posterKey: text('poster_key'),
    provider: text('provider'),
    providerJobId: text('provider_job_id'),
    providerCostUsd: numeric('provider_cost_usd', { precision: 10, scale: 5 }),
    idempotencyKey: text('idempotency_key').unique(),
    attemptCount: integer('attempt_count').notNull().default(0),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    moderation: jsonb('moderation'),
    priority: smallint('priority').notNull().default(0),
    queuedAt: timestamp('queued_at', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('renders_user_idx').on(t.userId, t.createdAt.desc()),
    index('renders_active_idx').on(t.status, t.priority.desc(), t.queuedAt).where(sql`status not in ('ready', 'failed', 'canceled')`),
    index('renders_provider_job_idx').on(t.provider, t.providerJobId),
    index('renders_user_status_idx').on(t.userId, t.status),
  ],
)

export const renderInputs = pgTable(
  'render_inputs',
  {
    renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    photoId: uuid('photo_id').references(() => photos.id, { onDelete: 'set null' }),
    faceBbox: jsonb('face_bbox'),
  },
  t => [primaryKey({ columns: [t.renderId, t.role] })],
)

export const renderEvents = pgTable(
  'render_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
    stage: text('stage'),
    status: text('status'),
    progress: smallint('progress'),
    message: text('message'),
    data: jsonb('data'),
    createdAt: createdAt(),
  },
  t => [index('render_events_render_idx').on(t.renderId, t.createdAt)],
)

export const renderOutputs = pgTable(
  'render_outputs',
  {
    provenance: jsonb('provenance'),
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    r2Key: text('r2_key').notNull(),
    width: integer('width'),
    height: integer('height'),
    bytes: bigint('bytes', { mode: 'number' }),
    durationMs: integer('duration_ms'),
    watermarked: boolean('watermarked').notNull().default(false),
    codec: text('codec'),
    createdAt: createdAt(),
  },
  t => [unique('render_outputs_render_kind_unique').on(t.renderId, t.kind)],
)

export const moderationReviews = pgTable(
  'moderation_reviews',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
    reason: text('reason'),
    scores: jsonb('scores').notNull().default({}),
    decision: text('decision').notNull().default('pending'),
    reviewerId: uuid('reviewer_id').references(() => profiles.id, { onDelete: 'set null' }),
    notes: text('notes'),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  t => [index('moderation_reviews_pending_idx').on(t.createdAt).where(sql`decision = 'pending'`)],
)

export const renderShares = pgTable('render_shares', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: createdAt(),
})

export const renderOutbox = pgTable(
  'render_outbox',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    queue: text('queue').notNull(),
    renderId: uuid('render_id').references(() => renders.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').notNull().default({}),
    priority: smallint('priority').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    leaseOwner: text('lease_owner'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  t => [
    index('render_outbox_pending_idx')
      .on(t.priority.desc(), t.createdAt.asc())
      .where(sql`dispatched_at is null`),
    index('render_outbox_due_idx')
      .on(t.priority.desc(), t.createdAt.asc())
      .where(sql`dispatched_at is null`),
  ],
)

// ---------------------------------------------------------------------------
// Engagement
// ---------------------------------------------------------------------------

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    href: text('href'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  t => [
    index('notifications_user_idx').on(t.userId, t.createdAt.desc()),
    index('notifications_unread_idx').on(t.userId).where(sql`read_at is null`),
  ],
)

export const referrals = pgTable(
  'referrals',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    code: text('code').notNull(),
    inviterId: uuid('inviter_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
    inviteeId: uuid('invitee_id').references(() => profiles.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('invited'),
    inviterLedgerId: uuid('inviter_ledger_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    inviteeLedgerId: uuid('invitee_ledger_id').references(() => peachLedger.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    rewardedAt: timestamp('rewarded_at', { withTimezone: true }),
  },
  t => [
    uniqueIndex('referrals_invitee_unique_idx').on(t.inviteeId).where(sql`invitee_id is not null`),
    index('referrals_inviter_idx').on(t.inviterId, t.createdAt.desc()),
    index('referrals_code_idx').on(t.code),
  ],
)

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    reference: text('reference').notNull().unique().default(sql`'PS-' || lpad(nextval('public.support_ref_seq')::text, 5, '0')`),
    userId: uuid('user_id').references(() => profiles.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    subject: text('subject').notNull().default(''),
    renderId: uuid('render_id').references(() => renders.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    status: text('status').notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('support_tickets_user_idx').on(t.userId, t.createdAt.desc()),
    index('support_tickets_open_idx').on(t.createdAt).where(sql`status <> 'resolved'`),
  ],
)

export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    reference: text('reference').notNull().unique().default(sql`'PS-' || lpad(nextval('public.report_ref_seq')::text, 5, '0')`),
    userId: uuid('user_id').references(() => profiles.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    reason: text('reason').notNull(),
    body: text('body').notNull(),
    renderId: uuid('render_id').references(() => renders.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [index('reports_open_idx').on(t.createdAt).where(sql`status <> 'resolved'`)],
)

export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id').references(() => profiles.id, { onDelete: 'set null' }),
    anonId: text('anon_id'),
    event: text('event').notNull(),
    props: jsonb('props'),
    path: text('path'),
    createdAt: createdAt(),
  },
  t => [index('analytics_events_event_idx').on(t.event, t.createdAt.desc())],
)

export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  value: jsonb('value'),
  updatedAt: updatedAt(),
})

export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: uuid('actor_id').references(() => profiles.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    meta: jsonb('meta'),
    createdAt: createdAt(),
  },
  t => [index('admin_audit_log_created_idx').on(t.createdAt.desc())],
)

// Convenience row types
export type Profile = typeof profiles.$inferSelect
export type SceneRow = typeof scenes.$inferSelect
export type RenderRow = typeof renders.$inferSelect
export type PhotoRow = typeof photos.$inferSelect
export type OrderRow = typeof orders.$inferSelect
export type PeachLedgerRow = typeof peachLedger.$inferSelect
export type NotificationRow = typeof notifications.$inferSelect
export const providerCalls = pgTable('provider_calls', {
  invoiceRef: text('invoice_ref'),
  chargedRefusal: boolean('charged_refusal').notNull().default(false),
  externalId: text('external_id'),
  authorizedUsd: numeric('authorized_usd', { precision: 14, scale: 6 }),
  benchmarkFrames: jsonb('benchmark_frames'),
  idempotencyKey: text('idempotency_key').primaryKey(),
  renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
  shot: integer('shot').notNull(),
  take: smallint('take').notNull(),
  provider: text('provider').notNull(),
  endpoint: text('endpoint').notNull(),
  contentLabel: text('content_label').notNull(),
  seconds: integer('seconds').notNull(),
  loras: jsonb('loras').notNull(),
  requestHash: text('request_hash').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  status: text('status').default('pending').notNull(),
  rawAsset: text('raw_asset'),
  latencyMs: bigint('latency_ms', { mode: 'number' }),
  costUsd: numeric('cost_usd', { precision: 14, scale: 6 }),
}, t => [index('provider_calls_render_idx').on(t.renderId),
  uniqueIndex('provider_external_call').on(t.provider, t.externalId).where(sql`${t.externalId} is not null`)])

export const consent = pgTable('consent', {
  id: uuid('id').primaryKey().defaultRandom(),
  photoId: uuid('photo_id').notNull().references(() => photos.id, { onDelete: 'cascade' }),
  sceneId: text('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  slot: text('slot').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  purgeAfter: timestamp('purge_after', { withTimezone: true }),
  benchmarkGrantedAt: timestamp('benchmark_granted_at', { withTimezone: true }),
  ownerRef: text('owner_ref').notNull(),
  evidenceRef: text('evidence_ref').notNull().unique(),
  verificationMethod: text('verification_method'),
  owner18VerifiedAt: timestamp('owner_18_verified_at', { withTimezone: true }).notNull(),
  requester18VerifiedAt: timestamp('requester_18_verified_at', { withTimezone: true }).notNull(),
  likenessGrantedAt: timestamp('likeness_granted_at', { withTimezone: true }).notNull(),
  explicitGrantedAt: timestamp('explicit_granted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  purgedAt: timestamp('purged_at', { withTimezone: true }),
  purgeEvidence: jsonb('purge_evidence'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('consent_active').on(t.photoId, t.sceneId, t.slot).where(sql`${t.revokedAt} is null`),
  index('consent_purge_due_idx').on(t.purgeAfter).where(sql`${t.purgedAt} is null and ${t.purgeAfter} is not null`),
  index('consent_photo_active_idx').on(t.photoId).where(sql`${t.revokedAt} is null and ${t.purgedAt} is null`),
])

export const consentEvents = pgTable('consent_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  consentId: uuid('consent_id').notNull().references(() => consent.id, { onDelete: 'cascade' }),
  actor: text('actor').notNull(),
  route: text('route'),
  action: text('action').notNull(),
  reason: text('reason'),
  beforeState: jsonb('before_state'),
  afterState: jsonb('after_state'),
  createdAt: createdAt(),
}, t => [
  index('consent_events_consent_idx').on(t.consentId, t.createdAt.desc()),
  index('consent_events_action_idx').on(t.action, t.createdAt.desc()),
])

export const faces = pgTable('faces', {
  renderId: uuid('render_id').notNull().references(() => renders.id, { onDelete: 'cascade' }),
  slot: text('slot').notNull(),
  consentId: uuid('consent_id').notNull().references(() => consent.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.renderId, t.slot] })])
