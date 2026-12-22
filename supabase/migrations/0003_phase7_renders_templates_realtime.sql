-- ============================================================================
-- Peach Studio — migration 0003: Phase 7 templates, render outbox & Realtime
-- ============================================================================

-- 1. Expand scene_assets.kind CHECK to include template contract asset kinds
do $$
declare
  cname text;
begin
  select con.conname into cname
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'scene_assets'
    and con.contype = 'c'
    and pg_get_constraintdef(con.oid) like '%kind%';
  if cname is not null then
    execute format('alter table public.scene_assets drop constraint %I', cname);
  end if;
end $$;

alter table public.scene_assets
  add constraint scene_assets_kind_check
  check (kind in (
    'preview_mp4', 'preview_webm', 'poster', 'thumb', 'source_clip',
    'template_video', 'template_metadata', 'template_mask'
  ));

-- 2. Unique client idempotency key on renders (prevents double-click duplicate holds)
alter table public.renders
  add column if not exists idempotency_key text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'renders_idempotency_key_unique'
      and conrelid = 'public.renders'::regclass
  ) then
    alter table public.renders
      add constraint renders_idempotency_key_unique unique (idempotency_key);
  end if;
end $$;

-- 3. Transactional render outbox so postgres.js transactions atomically enqueue
--    jobs for the pg-boss worker without cross-driver transaction mismatches.
create table if not exists public.render_outbox (
  id uuid primary key default gen_random_uuid(),
  queue text not null,
  render_id uuid references public.renders(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  priority smallint not null default 0,
  dispatched_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists render_outbox_pending_idx
  on public.render_outbox (priority desc, created_at asc)
  where dispatched_at is null;

alter table public.render_outbox enable row level security;

-- 4. Enable Supabase Realtime on renders & render_events (RLS scopes to owner)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'renders'
    ) then
      alter publication supabase_realtime add table public.renders;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'render_events'
    ) then
      alter publication supabase_realtime add table public.render_events;
    end if;
  end if;
end $$;
