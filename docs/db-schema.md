# Database Schema — Peach Studio

Apply the SQL migrations in `supabase/migrations/` in order, through `0011_render_crash_recovery.sql`.
Typed mirror: `lib/db/schema.ts` (Drizzle). Seed: `lib/db/seed.ts` + `scripts/seed.ts`.
PGLite coverage lives in `tests/db/migrations.test.ts`, `tests/server/renders.test.ts`, `tests/server/consent-lifecycle.test.ts`, `tests/server/security-hardening.test.ts`, and `tests/server/crash-recovery.test.ts`.

## Apply

```bash
# Supabase CLI (staging / prod projects)
supabase link --project-ref <ref>
supabase db push

# Seed only after applying all migrations
npm run db:seed            # idempotent catalog seed (categories, 48 scenes, flags, flash campaign)
```

## Tables

| Group | Tables | Notes |
|---|---|---|
| Identity & billing | `profiles`, `subscriptions`, `orders`, `payment_events` | `profiles` is auto-created by the `on_auth_user_created` trigger on `auth.users`; `plan` ∈ `free/starter/studio/pro`; `role` ∈ `user/operator/admin` |
| Peaches | `peach_ledger`, `peach_balances`, `peach_lots`, `peach_holds`, `flash_campaigns`, `flash_claims` | Ledger is append-only; `idempotency_key` unique; `balance_after >= 0`; lots spend FIFO by soonest expiry; one hold per render |
| Catalog | `categories`, `scenes`, `scene_categories`, `scene_assets`, `scene_versions`, `scene_prices` | Exactly one `is_try_free` scene (partial unique index); exactly one `active` version per scene (partial unique index) |
| Uploads | `photos`, `upload_sessions` | Photo lifecycle `uploading → processing → ready | rejected → deleted`; face results stored on the row |
| Renders | `renders`, `render_inputs`, `render_events`, `render_outputs`, `render_outbox`, `moderation_reviews`, `render_shares` | `short_id` defaults to `render-<seq>` starting at `render-4822`; status is the state machine in Appendix D of the checklist; events are append-only; `render_outbox` uses timed leases (`lease_owner`, `lease_until`, `attempts`, `last_error`, `render_outbox_due_idx` from `0011_render_crash_recovery.sql` — see [docs/setup/crash-recovery.md](setup/crash-recovery.md)) |
| Hybrid | `provider_calls`, `consent`, `consent_events`, `faces` | Server-only call reservations, verifier evidence, append-only consent audit trail and render slot bindings. Output provenance lives on `render_outputs`. Migration 0006 adds provider settlement identifiers and sampled QA evidence. Migration 0007 adds expiry, retention deadlines and withdrawal triggers. Migration 0009 adds `verification_method`, `revoked_reason`, `purged_at`, structured `purge_evidence`, unpurge protection, and the append-only `consent_events` audit log (see [docs/setup/consent-lifecycle.md](setup/consent-lifecycle.md)). Migration 0011 relaxes `provider_calls` so crash-reconciled `success` settlements can record cost without verified R2 ingestion. |
| Engagement | `notifications`, `referrals`, `support_tickets`, `reports`, `analytics_events`, `feature_flags`, `admin_audit_log` | Ticket/report references default to `PS-#####`; one referral row per invitee |

## Key invariants (enforced by the DB)

- `peach_balances.balance >= 0`; ledger `amount <> 0`; `peach_lots 0 <= amount_remaining <= amount_granted`.
- `renders.duration_seconds` is `NULL` or 5–30; `progress` 0–100; `quality` ∈ `480p/720p/1080p`.
- `orders` unique on `(provider, provider_invoice_id)` and `(provider, provider_payment_id)`; `payment_events` unique on `(provider, provider_event_id)`.
- `referrals.invitee_id` unique (one inviter per invitee) and `invitee_id <> inviter_id`.
- `consent`: partial unique index on `(photo_id, scene_id, slot) where revoked_at is null`; `evidence_ref` unique; `purge_after is null or (expires_at is not null and expires_at <= purge_after)`; `purged_at is null or purge_evidence is not null`; `verification_method` ∈ `verified_identity/owner_attested_synthetic` (nullable for legacy pre-0009 rows); triggers block reactivating revoked grants (`deny_grant_reactivation`), unpurging purged grants (`deny_grant_unpurge`), and updating `consent_events` (`deny_consent_event_update`).
- `updated_at` maintained by triggers on mutable tables.

## Row Level Security

- The hybrid and internal server-only tables (`provider_calls`, `consent`, `consent_events`, `faces`, `render_outbox`, `payment_events`, `analytics_events`, `_peach_migrations`) enable RLS and revoke all direct access from `anon` and `authenticated` (hardened in `0010_security_hardening.sql`, which also strips default `TRUNCATE`/`TRIGGER`/`REFERENCES` grants, pins `set_updated_at()` `search_path`, and restricts trigger/`anon` function execution; see [docs/security/AUDIT-2026-12-24.md](security/AUDIT-2026-12-24.md)). Use a privileged backend connection (staff API routes under `/api/admin/consent/**`, operator CLI `scripts/consent.ts`, or worker cron `consent.purge`) for verification, audit, purge and metering.
- Signed-in users can `SELECT` their own rows (`user_id = auth.uid()`), render children via their parent render, and referrals where they are inviter or invitee.
- `profiles`: own row select + column-level update grant (only `display_name`, `locale`, `notification_prefs`).
- Public catalog (`anon` + `authenticated`): `categories`, published `scenes`, their `scene_categories` / `scene_assets` / active `scene_versions`, `scene_prices`, `feature_flags`, active `flash_campaigns`.
- Staff (`profiles.role in ('operator','admin')`, via `public.is_staff()`) can read profiles, renders, orders, support tickets, reports, moderation reviews and the audit log.
- All writes happen on the server with the service role. `analytics_events`, `payment_events`, `admin_audit_log`, `peach_holds`, `upload_sessions` have no client policies.

## Test & seed locally

```bash
npm test                      # runs tests/db/migrations.test.ts on PGLite (no Docker needed)
npm run db:seed               # needs DATABASE_URL
```

`buildDemoSeedSql(userId)` in `lib/db/seed.ts` loads the prototype's Alex state (1,260 Peaches, 5 renders, 3 photos, 3 notifications) for an existing profile — staging/local only.