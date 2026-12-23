alter table public.provider_calls
  add column external_id text,
  add column authorized_usd numeric(14,6) check (authorized_usd >= 0 and authorized_usd < 'Infinity'),
  add column benchmark_frames jsonb;
create unique index provider_external_call on public.provider_calls(provider,external_id) where external_id is not null;
