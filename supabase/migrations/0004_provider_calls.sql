create table public.provider_calls (
  idempotency_key text primary key,
  render_id uuid not null references public.renders(id) on delete cascade,
  shot integer not null check (shot >= 0),
  take smallint not null check (take between 0 and 2),
  provider text not null,
  endpoint text not null,
  content_label text not null check (content_label in ('uncensored','softened','filtered','internal')),
  seconds integer not null check (seconds >= 0),
  loras jsonb not null,
  request_hash text not null,
  started_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','success','failed','refused')),
  raw_asset text,
  latency_ms bigint,
  cost_usd numeric(14,6) check (cost_usd >= 0 and cost_usd < 'Infinity'),
  check (status <> 'refused' or cost_usd is not distinct from 0),
  check (status <> 'success' or raw_asset is not null)
);
create index provider_calls_render_idx on public.provider_calls(render_id);
alter table public.provider_calls enable row level security;
revoke all on public.provider_calls from anon, authenticated;
