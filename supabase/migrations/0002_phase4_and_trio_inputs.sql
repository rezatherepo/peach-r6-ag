-- ============================================================================
-- Peach Studio — migration 0002: Trio render_inputs role & Phase 4 hold metadata
-- ============================================================================

-- 1. Allow 'reference_3' on render_inputs.role for Trio scenes
do $$
declare
  cname text;
begin
  select con.conname into cname
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'render_inputs'
    and con.contype = 'c'
    and pg_get_constraintdef(con.oid) like '%role%';
  if cname is not null then
    execute format('alter table public.render_inputs drop constraint %I', cname);
  end if;
end $$;

alter table public.render_inputs
  add constraint render_inputs_role_check
  check (role in ('reference_1', 'reference_2', 'reference_3'));

-- 2. Store reserved source-lot slices + hold idempotency key on peach_holds
alter table public.peach_holds
  add column if not exists lot_allocations jsonb not null default '[]'::jsonb,
  add column if not exists hold_idempotency_key text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'peach_holds_hold_idempotency_key_unique'
      and conrelid = 'public.peach_holds'::regclass
  ) then
    alter table public.peach_holds
      add constraint peach_holds_hold_idempotency_key_unique unique (hold_idempotency_key);
  end if;
end $$;

-- 3. Allow explicit refund lot source types on peach_lots
do $$
declare
  cname text;
begin
  select con.conname into cname
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'peach_lots'
    and con.contype = 'c'
    and pg_get_constraintdef(con.oid) like '%source_type%';
  if cname is not null then
    execute format('alter table public.peach_lots drop constraint %I', cname);
  end if;
end $$;

alter table public.peach_lots
  add constraint peach_lots_source_type_check
  check (source_type in (
    'plan_allowance', 'pack_purchase', 'flash_bonus', 'referral_bonus', 'admin_grant',
    'adjustment', 'render_refund', 'admin_refund'
  ));

-- 4. Document ledger deletion retention decision explicitly in schema metadata
comment on table public.peach_ledger is
  'Append-only credit/debit log. Never update or delete rows; corrections are new entries. User deletion removes rows via ON DELETE CASCADE (privacy-clean default).';
