# ADR 0001 — Database and Auth: Supabase

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
The prototype keeps user, balance, renders and photos in `localStorage`. We need Postgres, real auth (Google, Telegram, email OTP), row-level security, realtime and backups without running infrastructure ourselves.

## Decision
Use **Supabase** for Postgres, Auth (`auth.users`, email OTP, Google OAuth, Telegram Login Widget), Realtime (render progress) and PITR backups. Application tables live in `public`; every user-owned table has `user_id = auth.uid()` RLS policies. The server uses the service-role key; clients use the anon key with RLS.

## Consequences
- One provider covers DB, auth and realtime; profiles are created by the `on_auth_user_created` trigger.
- RLS is the safety net, not the only check: route handlers still verify ownership.
- Local development can use the Supabase CLI or the PGLite-based migration tests (`tests/db`).