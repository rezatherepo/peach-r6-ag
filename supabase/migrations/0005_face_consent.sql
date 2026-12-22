alter table public.scenes add column content_label text not null default 'unreviewed'
  check (content_label in ('unreviewed','adult','explicit'));
update public.scenes set content_label='explicit' where slug='soft-focus';
update public.scenes set content_label='adult' where slug in ('somewhere-together','holiday-at-home');
alter table public.render_outputs add column provenance jsonb;

-- Only the trusted verifier writes these records. Evidence IDs refer to a private vault.
create table public.consent (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references public.photos(id) on delete cascade,
  scene_id text not null references public.scenes(id) on delete cascade,
  slot text not null check (slot in ('reference_1','reference_2','reference_3')),
  owner_ref text not null check (btrim(owner_ref) <> ''),
  evidence_ref text not null unique check (btrim(evidence_ref) <> ''),
  owner_18_verified_at timestamptz not null,
  requester_18_verified_at timestamptz not null,
  likeness_granted_at timestamptz not null,
  explicit_granted_at timestamptz,
  revoked_at timestamptz
);
create unique index consent_active on public.consent(photo_id,scene_id,slot) where revoked_at is null;
create table public.faces (
  render_id uuid not null references public.renders(id) on delete cascade,
  slot text not null,
  consent_id uuid not null references public.consent(id) on delete cascade,
  primary key (render_id,slot),
  foreign key (render_id,slot) references public.render_inputs(render_id,role) on delete cascade
);
alter table public.consent enable row level security;
alter table public.faces enable row level security;
revoke all on public.faces, public.consent from anon, authenticated;
