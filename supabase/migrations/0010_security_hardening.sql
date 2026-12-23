-- ============================================================================
-- Peach Studio — 0010_security_hardening.sql
-- Gap #6: Tighten role privileges, lock down internal/server-only tables,
-- pin search_path on set_updated_at(), and restrict direct RPC execution.
-- ============================================================================

-- 1. Lock down migration tracking table if present (created by scripts/db-push.ts).
do $$
begin
  if to_regclass('public._peach_migrations') is not null then
    execute 'alter table public._peach_migrations enable row level security';
    execute 'revoke all on public._peach_migrations from anon, authenticated';
  end if;
end $$;

-- 2. Strip overbroad default table privileges (TRUNCATE bypasses RLS in Postgres).
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;

-- 3. Revoke all direct client privileges on server-only internal tables.
revoke all on public.render_outbox, public.payment_events, public.analytics_events
  from anon, authenticated;

-- 4. Revoke all non-catalog table privileges from anon (anon reads only the 8 public catalog tables).
revoke all on
  public.profiles,
  public.subscriptions,
  public.orders,
  public.peach_ledger,
  public.peach_balances,
  public.peach_lots,
  public.peach_holds,
  public.flash_claims,
  public.photos,
  public.upload_sessions,
  public.renders,
  public.render_inputs,
  public.render_events,
  public.render_outputs,
  public.moderation_reviews,
  public.render_shares,
  public.notifications,
  public.referrals,
  public.support_tickets,
  public.reports,
  public.admin_audit_log
  from anon;

-- 5. Prevent future tables created by the migration role from inheriting client write/truncate grants.
alter default privileges in schema public
  revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;

-- 6. Pin search_path on set_updated_at() and restrict direct RPC EXECUTE on internal functions.
alter function public.set_updated_at() set search_path = '';

revoke execute on function
  public.set_updated_at(),
  public.handle_new_user(),
  public.withdraw_photo_grants(),
  public.deny_grant_reactivation(),
  public.deny_grant_unpurge(),
  public.deny_consent_event_update()
  from public, anon, authenticated;

-- is_staff() and is_admin() are referenced by authenticated RLS policies; block anon RPC probing.
revoke execute on function public.is_staff(), public.is_admin() from public, anon;
grant execute on function public.is_staff(), public.is_admin() to authenticated, service_role;
