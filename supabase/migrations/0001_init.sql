-- ============================================================================
-- Peach Studio — 0001_init.sql
-- Initial schema (BACKEND-CHECKLIST.md Phase 1). Source of truth for the DB;
-- lib/db/schema.ts mirrors it for typed queries.
--
-- Conventions
--   * snake_case, uuid PKs (gen_random_uuid()), timestamptz everywhere
--   * text + CHECK constraints instead of enums (cheap to evolve)
--   * every user-owned table: user_id -> profiles(id) and a select-own RLS policy
--   * all writes go through the server (service role / security-definer RPCs)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Helpers & sequences
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Human-friendly references that continue the prototype's numbering.
create sequence public.render_short_seq start with 4822 increment by 1;
create sequence public.support_ref_seq start with 48214 increment by 1;
create sequence public.report_ref_seq start with 48214 increment by 1;

-- ---------------------------------------------------------------------------
-- 1. Identity & billing
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  email text not null default '',
  locale text not null default 'en' check (locale in ('en', 'es', 'de', 'fr')),
  role text not null default 'user' check (role in ('user', 'operator', 'admin')),
  -- 'free' = can browse, one free trial render, buy packs. Entitlements equal Starter.
  plan text not null default 'free' check (plan in ('free', 'starter', 'studio', 'pro')),
  plan_status text not null default 'active' check (plan_status in ('active', 'expired', 'past_due', 'canceled')),
  plan_expires_at timestamptz,
  free_trial_used boolean not null default false,
  age_confirmed_at timestamptz,
  terms_version text,
  privacy_version text,
  telegram_user_id bigint unique,
  telegram_username text,
  telegram_link_token text,
  referral_code text unique,
  notification_prefs jsonb not null default '{"product": true, "email": true, "marketing": false}'::jsonb,
  suspended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

comment on table public.profiles is 'One row per auth.users user. role/plan are server-managed.';
comment on column public.profiles.plan is 'free|starter|studio|pro. free and starter share Starter entitlements; starter+ adds monthly allowance via paid pass.';

create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- Auto-create a profile for every new auth user.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, email, referral_code)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'display_name', ''),
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      split_part(coalesce(new.email, 'user'), '@', 1)
    ),
    coalesce(new.email, ''),
    'PS' || upper(substr(replace(new.id::text, '-', ''), 1, 8))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('telegram_stars', 'crypto', 'manual')),
  provider_customer_id text,
  provider_subscription_id text unique,
  plan text not null check (plan in ('starter', 'studio', 'pro')),
  billing_interval text not null default 'monthly' check (billing_interval in ('monthly', 'annual')),
  status text not null default 'pending' check (status in ('pending', 'active', 'past_due', 'expired', 'canceled')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index subscriptions_user_id_idx on public.subscriptions (user_id, created_at desc);
create index subscriptions_status_idx on public.subscriptions (status) where status in ('active', 'past_due');
create trigger subscriptions_set_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('telegram_stars', 'nowpayments', 'cryptomus', 'btcpay', 'manual')),
  provider_invoice_id text,
  provider_payment_id text,
  kind text not null check (kind in ('plan', 'pack')),
  sku text not null check (sku in ('starter', 'studio', 'pro', 'pack_500', 'pack_1200', 'pack_3000')),
  pay_currency text,
  pay_amount numeric(24, 8),
  amount_usd_cents integer not null check (amount_usd_cents >= 0),
  status text not null default 'pending' check (status in ('pending', 'confirming', 'paid', 'partial', 'expired', 'refunded', 'failed')),
  raw_payload jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint orders_provider_invoice_unique unique (provider, provider_invoice_id),
  constraint orders_provider_payment_unique unique (provider, provider_payment_id)
);

comment on column public.orders.provider is 'telegram_stars (XTR invoices) | nowpayments (USDT-TRC20, USDC, ETH via derived addresses) | manual';
create index orders_user_id_idx on public.orders (user_id, created_at desc);
create index orders_status_idx on public.orders (status) where status in ('pending', 'confirming');
create trigger orders_set_updated_at before update on public.orders
  for each row execute function public.set_updated_at();

-- Raw provider callbacks, kept for audit + idempotency.
create table public.payment_events (
  id bigserial primary key,
  provider text not null,
  provider_event_id text not null,
  order_id uuid references public.orders(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (provider, provider_event_id)
);

-- ---------------------------------------------------------------------------
-- 2. Peaches ledger (append-only)
-- ---------------------------------------------------------------------------

create table public.peach_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null check (type in (
    'plan_allowance', 'pack_purchase', 'flash_bonus', 'referral_bonus', 'admin_grant',
    'render_spend', 'clean_unlock_spend', 'render_refund', 'admin_refund',
    'expiry', 'chargeback', 'adjustment'
  )),
  amount bigint not null check (amount <> 0),
  balance_after bigint not null check (balance_after >= 0),
  label text not null default '',
  reference_type text,
  reference_id text,
  expires_at timestamptz,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);

comment on table public.peach_ledger is 'Append-only. Never update or delete rows; corrections are new entries.';
create index peach_ledger_user_idx on public.peach_ledger (user_id, created_at desc);
create index peach_ledger_reference_idx on public.peach_ledger (reference_type, reference_id);

create table public.peach_balances (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  balance bigint not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create trigger peach_balances_set_updated_at before update on public.peach_balances
  for each row execute function public.set_updated_at();

create table public.peach_lots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  ledger_entry_id uuid not null references public.peach_ledger(id) on delete restrict,
  source_type text not null check (source_type in ('plan_allowance', 'pack_purchase', 'flash_bonus', 'referral_bonus', 'admin_grant', 'adjustment')),
  amount_granted bigint not null check (amount_granted > 0),
  amount_remaining bigint not null check (amount_remaining >= 0),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  constraint peach_lots_remaining_le_granted check (amount_remaining <= amount_granted)
);

comment on column public.peach_lots.expires_at is 'NULL = never expires (purchased packs). Allowance/flash/referral lots carry an expiry; spent FIFO by soonest expiry.';
create index peach_lots_spendable_idx on public.peach_lots (user_id, expires_at nulls last, created_at)
  where amount_remaining > 0;

create table public.peach_holds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  render_id uuid not null,
  amount bigint not null check (amount > 0),
  status text not null default 'held' check (status in ('held', 'captured', 'released')),
  ledger_capture_id uuid references public.peach_ledger(id) on delete set null,
  ledger_release_id uuid references public.peach_ledger(id) on delete set null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (render_id)
);

comment on table public.peach_holds is 'One hold per render: held -> captured (success) | released (refund).';
create index peach_holds_user_idx on public.peach_holds (user_id, created_at desc);
create index peach_holds_open_idx on public.peach_holds (created_at) where status = 'held';

create table public.flash_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  amount integer not null check (amount > 0),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  expires_in_days integer not null default 7 check (expires_in_days > 0),
  per_user_limit integer not null default 1 check (per_user_limit > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.flash_claims (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.flash_campaigns(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  ledger_entry_id uuid references public.peach_ledger(id) on delete set null,
  claimed_at timestamptz not null default now(),
  unique (campaign_id, user_id)
);
-- ---------------------------------------------------------------------------
-- 3. Scene catalog
-- ---------------------------------------------------------------------------

create table public.categories (
  id text primary key,
  label text not null,
  sort_order integer not null default 0
);

create table public.scenes (
  id text primary key,
  slug text not null unique,
  title text not null,
  tagline text not null default '',
  description text not null default '',
  duration_seconds smallint not null check (duration_seconds in (8, 15)),
  cast_type text not null check (cast_type in ('solo', 'duo', 'trio')),
  reference_count smallint not null check (reference_count in (1, 2, 3)),
  required_plan text not null default 'starter' check (required_plan in ('starter', 'studio')),
  is_new boolean not null default false,
  is_try_free boolean not null default false,
  popularity integer not null default 0,
  tint jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index scenes_published_idx on public.scenes (status, popularity desc) where status = 'published';
create unique index scenes_single_try_free_idx on public.scenes ((is_try_free)) where is_try_free;
create trigger scenes_set_updated_at before update on public.scenes
  for each row execute function public.set_updated_at();

create table public.scene_categories (
  scene_id text not null references public.scenes(id) on delete cascade,
  category_id text not null references public.categories(id) on delete cascade,
  primary key (scene_id, category_id)
);

create index scene_categories_category_idx on public.scene_categories (category_id);

create table public.scene_assets (
  id uuid primary key default gen_random_uuid(),
  scene_id text not null references public.scenes(id) on delete cascade,
  kind text not null check (kind in ('preview_mp4', 'preview_webm', 'poster', 'thumb', 'source_clip')),
  r2_key text not null,
  width integer,
  height integer,
  duration_ms integer,
  bytes bigint,
  created_at timestamptz not null default now(),
  unique (scene_id, kind, r2_key)
);

create index scene_assets_scene_idx on public.scene_assets (scene_id, kind);

create table public.scene_versions (
  id uuid primary key default gen_random_uuid(),
  scene_id text not null references public.scenes(id) on delete cascade,
  version integer not null check (version > 0),
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  capability text not null default 'scene_video' check (capability in ('scene_video')),
  provider text,
  workflow_key text,
  workflow_json jsonb,
  prompt_template text,
  negative_prompt text,
  model_config jsonb not null default '{}'::jsonb,
  notes text,
  created_at timestamptz not null default now(),
  unique (scene_id, version)
);

create unique index scene_versions_one_active_idx on public.scene_versions (scene_id) where status = 'active';

create table public.scene_prices (
  scene_id text primary key references public.scenes(id) on delete cascade,
  peaches_cost_720p integer not null check (peaches_cost_720p >= 0),
  peaches_cost_1080p integer not null check (peaches_cost_1080p >= 0),
  clean_unlock_cost integer not null check (clean_unlock_cost >= 0),
  updated_at timestamptz not null default now()
);

create trigger scene_prices_set_updated_at before update on public.scene_prices
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Photos & uploads
-- ---------------------------------------------------------------------------

create table public.photos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default '',
  original_key text,
  processed_key text,
  thumb_key text,
  mime text,
  width integer,
  height integer,
  bytes bigint,
  face_count integer,
  face_box jsonb,
  face_score numeric(5, 4),
  quality_score numeric(5, 4),
  status text not null default 'uploading' check (status in ('uploading', 'processing', 'ready', 'rejected', 'deleted')),
  reject_reason text,
  consent_confirmed_at timestamptz,
  used_in integer not null default 0 check (used_in >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index photos_user_idx on public.photos (user_id, created_at desc) where deleted_at is null;
create trigger photos_set_updated_at before update on public.photos
  for each row execute function public.set_updated_at();

create table public.upload_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  purpose text not null check (purpose in ('photo', 'ref_video')),
  r2_key text not null,
  content_type text,
  max_bytes integer,
  duration_ms integer,
  expires_at timestamptz not null default (now() + interval '1 hour'),
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

create index upload_sessions_user_idx on public.upload_sessions (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 5. Renders (jobs)
-- ---------------------------------------------------------------------------

create table public.renders (
  id uuid primary key default gen_random_uuid(),
  short_id text not null unique default ('render-' || nextval('public.render_short_seq')::text),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('video', 'photo')),
  source text not null check (source in ('scene', 'freeform', 'photo')),
  scene_id text references public.scenes(id) on delete set null,
  scene_version_id uuid references public.scene_versions(id) on delete set null,
  quality text not null check (quality in ('480p', '720p', '1080p')),
  status text not null default 'queued' check (status in ('queued', 'preprocessing', 'rendering', 'postprocessing', 'moderating', 'ready', 'failed', 'blocked', 'canceled')),
  stage text,
  progress smallint not null default 0 check (progress between 0 and 100),
  prompt text,
  enhanced_prompt text,
  negative_prompt text,
  duration_seconds smallint check (duration_seconds is null or duration_seconds between 5 and 30),
  reference_video_key text,
  has_photo boolean not null default false,
  peaches_cost integer not null default 0 check (peaches_cost >= 0),
  clean_unlock_cost integer not null default 0 check (clean_unlock_cost >= 0),
  unlocked boolean not null default false,
  unlocked_at timestamptz,
  peaches_refunded boolean not null default false,
  refund_ledger_id uuid references public.peach_ledger(id) on delete set null,
  email_me_when_ready boolean not null default true,
  output_key_clean text,
  output_key_preview text,
  poster_key text,
  provider text,
  provider_job_id text,
  provider_cost_usd numeric(10, 5) check (provider_cost_usd is null or provider_cost_usd >= 0),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  error_code text,
  error_message text,
  moderation jsonb,
  priority smallint not null default 0,
  queued_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.renders is 'Render jobs. status is the state machine in BACKEND-CHECKLIST.md Appendix D.';
create index renders_user_idx on public.renders (user_id, created_at desc);
create index renders_active_idx on public.renders (status, priority desc, queued_at)
  where status not in ('ready', 'failed', 'canceled');
create index renders_provider_job_idx on public.renders (provider, provider_job_id);
create index renders_user_status_idx on public.renders (user_id, status);
create trigger renders_set_updated_at before update on public.renders
  for each row execute function public.set_updated_at();

create table public.render_inputs (
  render_id uuid not null references public.renders(id) on delete cascade,
  role text not null check (role in ('reference_1', 'reference_2')),
  photo_id uuid references public.photos(id) on delete set null,
  face_bbox jsonb,
  primary key (render_id, role)
);

create table public.render_events (
  id bigserial primary key,
  render_id uuid not null references public.renders(id) on delete cascade,
  stage text,
  status text,
  progress smallint check (progress is null or progress between 0 and 100),
  message text,
  data jsonb,
  created_at timestamptz not null default now()
);

create index render_events_render_idx on public.render_events (render_id, created_at);

create table public.render_outputs (
  id uuid primary key default gen_random_uuid(),
  render_id uuid not null references public.renders(id) on delete cascade,
  kind text not null check (kind in ('preview_720', 'clean_1080', 'clean_720', 'photo', 'poster', 'thumb')),
  r2_key text not null,
  width integer,
  height integer,
  bytes bigint,
  duration_ms integer,
  watermarked boolean not null default false,
  codec text,
  created_at timestamptz not null default now(),
  unique (render_id, kind)
);

create table public.moderation_reviews (
  id uuid primary key default gen_random_uuid(),
  render_id uuid not null references public.renders(id) on delete cascade,
  reason text,
  scores jsonb not null default '{}'::jsonb,
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'rejected')),
  reviewer_id uuid references public.profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index moderation_reviews_pending_idx on public.moderation_reviews (created_at) where decision = 'pending';

create table public.render_shares (
  id uuid primary key default gen_random_uuid(),
  render_id uuid not null references public.renders(id) on delete cascade,
  token text not null unique,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 6. Engagement
-- ---------------------------------------------------------------------------

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null check (type in ('render_ready', 'refund', 'peaches_added', 'plan', 'referral', 'system')),
  title text not null,
  body text not null default '',
  href text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

create table public.referrals (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  inviter_id uuid not null references public.profiles(id) on delete cascade,
  invitee_id uuid references public.profiles(id) on delete cascade,
  status text not null default 'invited' check (status in ('invited', 'joined', 'first_render_done', 'rewarded')),
  inviter_ledger_id uuid references public.peach_ledger(id) on delete set null,
  invitee_ledger_id uuid references public.peach_ledger(id) on delete set null,
  created_at timestamptz not null default now(),
  rewarded_at timestamptz,
  constraint referrals_no_self_invite check (invitee_id is null or invitee_id <> inviter_id)
);

create unique index referrals_invitee_unique_idx on public.referrals (invitee_id) where invitee_id is not null;
create index referrals_inviter_idx on public.referrals (inviter_id, created_at desc);
create index referrals_code_idx on public.referrals (code);

create table public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique default ('PS-' || lpad(nextval('public.support_ref_seq')::text, 5, '0')),
  user_id uuid references public.profiles(id) on delete set null,
  email text not null,
  subject text not null default '',
  render_id uuid references public.renders(id) on delete set null,
  body text not null,
  status text not null default 'open' check (status in ('open', 'pending', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index support_tickets_user_idx on public.support_tickets (user_id, created_at desc);
create index support_tickets_open_idx on public.support_tickets (created_at) where status <> 'resolved';
create trigger support_tickets_set_updated_at before update on public.support_tickets
  for each row execute function public.set_updated_at();

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique default ('PS-' || lpad(nextval('public.report_ref_seq')::text, 5, '0')),
  user_id uuid references public.profiles(id) on delete set null,
  email text not null,
  reason text not null,
  body text not null,
  render_id uuid references public.renders(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index reports_open_idx on public.reports (created_at) where status <> 'resolved';
create trigger reports_set_updated_at before update on public.reports
  for each row execute function public.set_updated_at();

create table public.analytics_events (
  id bigserial primary key,
  user_id uuid references public.profiles(id) on delete set null,
  anon_id text,
  event text not null,
  props jsonb,
  path text,
  created_at timestamptz not null default now()
);

create index analytics_events_event_idx on public.analytics_events (event, created_at desc);

create table public.feature_flags (
  key text primary key,
  enabled boolean not null default false,
  value jsonb,
  updated_at timestamptz not null default now()
);

create trigger feature_flags_set_updated_at before update on public.feature_flags
  for each row execute function public.set_updated_at();

create table public.admin_audit_log (
  id bigserial primary key,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  meta jsonb,
  created_at timestamptz not null default now()
);

create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);
-- ---------------------------------------------------------------------------
-- 7. Server-side helpers
-- ---------------------------------------------------------------------------

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('operator', 'admin') and deleted_at is null
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and deleted_at is null
  );
$$;

-- ---------------------------------------------------------------------------
-- 8. Row Level Security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.subscriptions enable row level security;
alter table public.orders enable row level security;
alter table public.payment_events enable row level security;
alter table public.peach_ledger enable row level security;
alter table public.peach_balances enable row level security;
alter table public.peach_lots enable row level security;
alter table public.peach_holds enable row level security;
alter table public.flash_campaigns enable row level security;
alter table public.flash_claims enable row level security;
alter table public.categories enable row level security;
alter table public.scenes enable row level security;
alter table public.scene_categories enable row level security;
alter table public.scene_assets enable row level security;
alter table public.scene_versions enable row level security;
alter table public.scene_prices enable row level security;
alter table public.photos enable row level security;
alter table public.upload_sessions enable row level security;
alter table public.renders enable row level security;
alter table public.render_inputs enable row level security;
alter table public.render_events enable row level security;
alter table public.render_outputs enable row level security;
alter table public.moderation_reviews enable row level security;
alter table public.render_shares enable row level security;
alter table public.notifications enable row level security;
alter table public.referrals enable row level security;
alter table public.support_tickets enable row level security;
alter table public.reports enable row level security;
alter table public.analytics_events enable row level security;
alter table public.feature_flags enable row level security;
alter table public.admin_audit_log enable row level security;

-- Own-row reads for the signed-in user
create policy "profiles_select_own" on public.profiles for select to authenticated using (id = auth.uid());
create policy "profiles_update_own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "subscriptions_select_own" on public.subscriptions for select to authenticated using (user_id = auth.uid());
create policy "orders_select_own" on public.orders for select to authenticated using (user_id = auth.uid());
create policy "peach_ledger_select_own" on public.peach_ledger for select to authenticated using (user_id = auth.uid());
create policy "peach_balances_select_own" on public.peach_balances for select to authenticated using (user_id = auth.uid());
create policy "peach_lots_select_own" on public.peach_lots for select to authenticated using (user_id = auth.uid());
create policy "peach_holds_select_own" on public.peach_holds for select to authenticated using (user_id = auth.uid());
create policy "flash_claims_select_own" on public.flash_claims for select to authenticated using (user_id = auth.uid());
create policy "photos_select_own" on public.photos for select to authenticated using (user_id = auth.uid());
create policy "upload_sessions_select_own" on public.upload_sessions for select to authenticated using (user_id = auth.uid());
create policy "renders_select_own" on public.renders for select to authenticated using (user_id = auth.uid());
create policy "notifications_select_own" on public.notifications for select to authenticated using (user_id = auth.uid());
create policy "referrals_select_own" on public.referrals for select to authenticated using (inviter_id = auth.uid() or invitee_id = auth.uid());
create policy "support_tickets_select_own" on public.support_tickets for select to authenticated using (user_id = auth.uid());
create policy "reports_select_own" on public.reports for select to authenticated using (user_id = auth.uid());

-- Render children: readable when the parent render belongs to the user
create policy "render_inputs_select_own" on public.render_inputs for select to authenticated
  using (exists (select 1 from public.renders r where r.id = render_inputs.render_id and r.user_id = auth.uid()));
create policy "render_events_select_own" on public.render_events for select to authenticated
  using (exists (select 1 from public.renders r where r.id = render_events.render_id and r.user_id = auth.uid()));
create policy "render_outputs_select_own" on public.render_outputs for select to authenticated
  using (exists (select 1 from public.renders r where r.id = render_outputs.render_id and r.user_id = auth.uid()));
create policy "moderation_reviews_select_own" on public.moderation_reviews for select to authenticated
  using (exists (select 1 from public.renders r where r.id = moderation_reviews.render_id and r.user_id = auth.uid()));
create policy "render_shares_select_own" on public.render_shares for select to authenticated
  using (exists (select 1 from public.renders r where r.id = render_shares.render_id and r.user_id = auth.uid()));

-- Public catalog
create policy "categories_public_read" on public.categories for select to anon, authenticated using (true);
create policy "feature_flags_public_read" on public.feature_flags for select to anon, authenticated using (true);
create policy "flash_campaigns_public_read" on public.flash_campaigns for select to anon, authenticated using (active);
create policy "scenes_public_read" on public.scenes for select to anon, authenticated using (status = 'published');
create policy "scene_categories_public_read" on public.scene_categories for select to anon, authenticated
  using (exists (select 1 from public.scenes s where s.id = scene_categories.scene_id and s.status = 'published'));
create policy "scene_assets_public_read" on public.scene_assets for select to anon, authenticated
  using (exists (select 1 from public.scenes s where s.id = scene_assets.scene_id and s.status = 'published'));
create policy "scene_versions_public_read" on public.scene_versions for select to anon, authenticated
  using (status = 'active' and exists (select 1 from public.scenes s where s.id = scene_versions.scene_id and s.status = 'published'));
create policy "scene_prices_public_read" on public.scene_prices for select to anon, authenticated using (true);

-- Staff reads (admin console queries via the user's session; writes still go through the server)
create policy "profiles_staff_read" on public.profiles for select to authenticated using (public.is_staff());
create policy "renders_staff_read" on public.renders for select to authenticated using (public.is_staff());
create policy "orders_staff_read" on public.orders for select to authenticated using (public.is_staff());
create policy "support_tickets_staff_read" on public.support_tickets for select to authenticated using (public.is_staff());
create policy "reports_staff_read" on public.reports for select to authenticated using (public.is_staff());
create policy "moderation_reviews_staff_read" on public.moderation_reviews for select to authenticated using (public.is_staff());
create policy "admin_audit_log_staff_read" on public.admin_audit_log for select to authenticated using (public.is_staff());

-- ---------------------------------------------------------------------------
-- 9. Grants (server role writes; clients read through RLS only)
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;

grant select on public.categories, public.scenes, public.scene_categories, public.scene_assets,
  public.scene_versions, public.scene_prices, public.feature_flags, public.flash_campaigns
  to anon;

grant select on all tables in schema public to authenticated;
-- Column-level update grant: users may edit their own display name, locale and notification prefs only.
grant update (display_name, locale, notification_prefs) on public.profiles to authenticated;

grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;