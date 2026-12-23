-- ============================================================================
-- Peach Studio — 0011_render_crash_recovery.sql
-- Gap #7: Leased render_outbox dispatch + provider_calls settlement relaxation
-- for crash reconciliation (without verified R2 output ingestion).
-- ============================================================================

-- 1. Add lease / retry tracking columns to public.render_outbox (additive, idempotent).
--    Preserves existing rows, render_outbox_pending_idx, RLS, and role revocations.
alter table public.render_outbox
  add column if not exists lease_owner text,
  add column if not exists lease_until timestamptz,
  add column if not exists attempts integer not null default 0,
  add column if not exists last_error text;

create index if not exists render_outbox_due_idx
  on public.render_outbox (priority desc, created_at asc)
  where dispatched_at is null;

-- 2. Allow provider_calls reconciliation to settle a completed remote job as
--    status='success' with raw_asset=null when a crashed worker never verified
--    or ingested the output object. Normal orchestrateRender still records raw_asset.
do $$
declare
  c_name text;
begin
  for c_name in
    select conname
    from pg_constraint
    where conrelid = 'public.provider_calls'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%raw_asset is not null%'
  loop
    execute format('alter table public.provider_calls drop constraint %I', c_name);
  end loop;
end $$;
