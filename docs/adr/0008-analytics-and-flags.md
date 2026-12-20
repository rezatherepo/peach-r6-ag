# ADR 0008 — Analytics and feature flags: PostHog + server events, DB flags

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Analytics currently buffer 250 events in `localStorage` and feature flags are build-time constants in `lib/flags.ts`.

## Decision
Emit the same 16 `StudioEvent` names to PostHog (consent-gated) and to the server `analytics_events` table (`POST /api/events` + server-side business events). Feature flags move to the `feature_flags` table, readable publicly (anon key, RLS `using (true)`), written by admins and exposed via `/api/flags`.

## Consequences
- Funnels work without a BI stack; admin console can query raw events.
- Flags (freeform, photo mode, 30 s limit, sharing) can be toggled without a deploy.