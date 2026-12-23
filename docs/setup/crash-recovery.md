# Render Crash Recovery (Gap #7)

Operational reference for leased outbox dispatch, provider-call reconciliation, and in-flight swap resumption (`0011_render_crash_recovery.sql`).

## 1. Leased Outbox Dispatch (`public.render_outbox`)

- `claimRenderOutbox` selects up to 50 rows where `dispatched_at is null and (lease_until is null or lease_until <= now)` using `FOR UPDATE SKIP LOCKED`, sets `lease_owner`, `lease_until = now + OUTBOX_LEASE_SECONDS`, and increments `attempts`.
- `drainRenderOutbox` dispatches each claimed row outside the transaction via `boss.send(queue, payload, { id: row.id, priority, singletonKey })`.
- On success, `dispatched_at = now()` is stamped and `lease_owner`/`lease_until`/`last_error` are cleared for that row only.
- On send failure, `lease_owner`/`lease_until` are cleared and `last_error` is recorded for that row while remaining batch rows continue draining.
- If a worker crashes mid-dispatch, its rows become re-claimable once `lease_until` passes and re-send with the same deterministic `id: row.id`, preventing duplicate pg-boss jobs.

## 2. Provider-Call Reconciliation (`lib/server/renders/recovery.ts`)

- `reconcilePendingProviderCalls` inspects every `public.provider_calls` row with `status = 'pending'` for a render (never deleting rows or submitting new provider jobs):
  - `provider <> provider.name` → unresolved (`provider_mismatch`).
  - `external_id` present → single `provider.poll(external_id)` with a 10 s timeout: `succeeded` settles `success` (cost recorded, `raw_asset = null`); `failed` settles `failed`; `queued`/`running` or poll errors remain unresolved (`provider_in_flight` / `provider_poll_error`).
  - `external_id` null → unresolved (`awaiting_submit_evidence`) while age `< PROVIDER_RECONCILE_GRACE_SECONDS`; past grace settles `failed` with `cost_usd = null` (unknown spend is never coerced to `0`).
- `retryRender` (`/api/renders/[id]/retry`) reconciles pending calls outside the row-locking transaction, then re-checks inside `FOR UPDATE`; any remaining pending call fails closed with HTTP `409 PROVIDER_CALL_UNRESOLVED` (no `attempt_count` increment, no outbox row).
- `runRenderReaper` reconciles pending calls before failing and refunding each stale render; poll errors are logged and never abort reaping. See also [provider-hardening.md](provider-hardening.md) for transient poll error tolerance that keeps `provider_calls` `pending` with `external_id` rather than settling active jobs as failed.

## 3. In-Flight Swap Resumption (`lib/server/renders/orchestrator.ts`)

- When `reserveCall` sees an existing `callKey` (`[renderId, 'swap', attempt_count, take]`), `orchestrateRender` checks the row: if `status = 'pending'` and `external_id` is set, it resumes polling that `external_id` without a second `provider.submit`. Settled or null-`external_id` rows return `skipped` and are handled by reaper + `retryRender`.

## 4. Environment Knobs

| Variable | Default | Purpose |
|---|---|---|
| `OUTBOX_LEASE_SECONDS` | `30` | Lease duration for claimed `render_outbox` rows before another worker may re-claim |
| `PROVIDER_RECONCILE_GRACE_SECONDS` | `120` | Grace period before a pending call with `external_id = null` is settled `failed` (`cost_usd = null`) |
