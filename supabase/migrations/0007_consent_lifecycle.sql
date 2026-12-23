alter table public.consent
  add column expires_at timestamptz,
  add column purge_after timestamptz,
  add column benchmark_granted_at timestamptz,
  add constraint consent_retention_window check (purge_after is null or (expires_at is not null and expires_at <= purge_after));

-- A subsequent checkbox confirmation can never revive a verified grant.
create function public.withdraw_photo_grants() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.consent_confirmed_at is null or new.deleted_at is not null or new.status = 'deleted'
     or old.processed_key is distinct from new.processed_key
     or old.original_key is distinct from new.original_key or old.user_id is distinct from new.user_id then
    update public.consent set revoked_at=now() where photo_id=new.id and revoked_at is null;
  end if;
  return new;
end $$;

create trigger withdraw_photo_grants after update of consent_confirmed_at,deleted_at,status,processed_key,original_key,user_id
on public.photos for each row execute function public.withdraw_photo_grants();

create function public.deny_grant_reactivation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'Revoked evidence cannot be reactivated';
  end if;
  return new;
end $$;
create trigger deny_grant_reactivation before update of revoked_at on public.consent
for each row execute function public.deny_grant_reactivation();
