# Provider Hardening (Gap #1)

Operational reference for transient fault tolerance across RunPod Serverless (`RealSwapProvider`), the render poll loop, and SpicyAPI hosted generation.

## 1. RunPod `RealSwapProvider` (`lib/server/providers/swap.ts`)

- **`submit()` (`/run`)**: bounded by `RUNPOD_SUBMIT_TIMEOUT_MS` (default `30000` ms). Because RunPod `/run` has **no idempotency key**, retries happen **only on HTTP `429`** (explicitly not accepted), up to 2 retries using `Retry-After` (capped at 5 s) or `PROVIDER_RETRY_BASE_MS`, `3×`. Never retries `5xx`, network errors, or timeouts — ambiguous submits are owned by Gap #7 null-`external_id` grace reconciliation.
- **`poll()` (`/status/{id}`)**:
  - `404` → terminal `{ status: 'failed' }` (RunPod expires `/run` results after 30 min).
  - `401`/`403` and non-transient `4xx` → throw immediately without retry.
  - `408`/`429`/`5xx`, network errors, or invalid/non-object JSON → retry up to 2 times (`base`, `3×`), then throw `Runpod status transient (...)` so callers do **not** falsely settle an active GPU job as failed.
  - Job states (`IN_QUEUE`, `IN_PROGRESS`, `COMPLETED`, `FAILED`/`CANCELLED`/`TIMED_OUT`) map unchanged.

## 2. Orchestrator Poll Tolerance (`lib/server/renders/orchestrator.ts`)

- Wraps `poll()` in `safePoll()`: transient poll throws increment `consecutivePollErrors` (never `polls` / `maxPolls`), log a warning, sleep `pollIntervalMs` (bounded by deadline), and reset to `0` on any successful poll.
- Reaching `PIPELINE_POLL_ERROR_LIMIT` (default `5`) or deadline rethrows into `finalizeRenderFailure('ORCHESTRATION_ERROR')`, leaving `provider_calls` `pending` with `external_id` so Gap #7 retry/reaper reconciles it without double-billing (see [crash-recovery.md](crash-recovery.md)).

## 3. SpicyAPI Transport (`lib/server/providers/live.ts`)

- **`call()`** (`quote`, `createTask`, `recordInfo`): retries fetch throws/timeouts and `408`/`429`/`5xx` up to 2 times (`base`, `3×`); non-transient `4xx`, invalid JSON, and `code !== 200` throw immediately. `createTask` POST retries reuse the identical `Idempotency-Key` (`sha256(key)`), and `config.authorize()` executes once before `createTask`.
- **`keep()`** (result download): retries initial fetch up to 1 time (`base`) on network/timeout or `408`/`429`/`5xx`; never retries `4xx`, content-type mismatches, oversize/empty bodies, or mid-stream read errors.

## 4. Environment Knobs

| Variable | Default | Purpose |
|---|---|---|
| `RUNPOD_SUBMIT_TIMEOUT_MS` | `30000` | Abort timeout per RunPod `/run` submission |
| `PIPELINE_POLL_ERROR_LIMIT` | `5` | Consecutive poll throws tolerated before failing orchestration |
| `PROVIDER_RETRY_BASE_MS` | `500` | Base backoff (ms) for provider HTTP retries (`base`, `3×`) |
