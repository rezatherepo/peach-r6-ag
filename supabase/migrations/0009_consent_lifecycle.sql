-- ============================================================================
-- Peach Studio — 0009_consent_lifecycle.sql
-- Gap #5: Trusted verifier intake metadata, append-only consent audit events,
-- and retention/purge deletion evidence.
-- ============================================================================

alter table public.consent
  add column verification_method text
    check (verification_method is null or verification_method in ('verified_identity', 'owner_attested_synthetic')),
  add column revoked_reason text,
  add column purged_at timestamptz,
  add column purge_evidence jsonb,
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now(),
  add constraint consent_purge_evidence_required check (purged_at is null or purge_evidence is not null);

comment on column public.consent.verification_method is
  'verified_identity = independently verified real-person ID/liveness evidence; owner_attested_synthetic = owner-attested synthetic benchmark evidence; NULL = legacy pre-0009 row.';
comment on column public.consent.purge_evidence is
  'Structured JSON deletion evidence recorded by the retention purge job (deleted keys, bytes removed, photo status, vault status, deferral reason when a shared photo still has an active grant).';

create trigger consent_set_updated_at before update on public.consent
  for each row execute function public.set_updated_at();

create index consent_purge_due_idx on public.consent (purge_after)
  where purged_at is null and purge_after is not null;

create index consent_photo_active_idx on public.consent (photo_id)
  where revoked_at is null and purged_at is null;

-- Prevent un-purging a grant once deletion evidence has been stamped.
create function public.deny_grant_unpurge() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.purged_at is not null and new.purged_at is distinct from old.purged_at then
    raise exception 'Purged consent grant cannot be unpurged';
  end if;
  return new;
end $$;

create trigger deny_grant_unpurge before update of purged_at on public.consent
  for each row execute function public.deny_grant_unpurge();

-- Append-only server-only audit trail for every consent lifecycle transition.
create table public.consent_events (
  id uuid primary key default gen_random_uuid(),
  consent_id uuid not null references public.consent(id) on delete cascade,
  actor text not null check (btrim(actor) <> ''),
  route text,
  action text not null check (action in ('created', 'updated', 'revoked', 'purged', 'purge_deferred')),
  reason text,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

comment on table public.consent_events is
  'Append-only server-only audit trail for verified consent intake, updates, revocations and retention purges.';

create index consent_events_consent_idx on public.consent_events (consent_id, created_at desc);
create index consent_events_action_idx on public.consent_events (action, created_at desc);

create function public.deny_consent_event_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'consent_events rows are append-only and cannot be updated';
end $$;

create trigger deny_consent_event_update before update on public.consent_events
  for each row execute function public.deny_consent_event_update();

alter table public.consent_events enable row level security;
revoke all on public.consent_events from anon, authenticated;
grant all on public.consent_events to service_role;
