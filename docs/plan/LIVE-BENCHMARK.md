# Peach Studio | Eight-second staging trial

**Status — Track A simulated, Track B blocked.** No provider job, live output, measured price or calibrated threshold is claimed. The local preflight lists missing settings without printing secrets (.qa/logs/live-preflight.log:1). The end-to-end fixture simulates network responses, review and GPU output (tests/server/renders.test.ts:698-770).

## Approved pilot restrictions

The first trial is paused for owner confirmation. Enforce one staging UUID and one verified adult, frontal, solo reference. Confirm the vault evidence and private deployment before authorizing any call. Generation is SpicyAPI only with a $4 ceiling and at most ten reservations. Reserve $0.50 for a single RunPod swap and hold $0.50 as unused contingency. Provider-side caps must be confirmed separately. Stop before funding if the minimum top-up exceeds $5. Do not top up automatically.

The 480p worker requires normalized 480×854 portrait footage and a single slot. It produces a labeled preview and poster without upscaling. Deploy migration 0008 and the matching worker before any trial. The synthetic QA limits are provisional and unvalidated. No second route is enabled in this profile. A future Sogni comparison requires a passed value clip, more than $1.50 remaining after reconciliation, a new UUID and separate accounting within the original overall ceiling.

## What the first trial measures

Use one fully clothed, nonsexual, fictional portrait in a library, an authorized adult reference, and a private staging account. The generator receives a generated frame. The swap worker receives a separately signed approved reference (lib/server/providers/live.ts:6-18,68-104,110-145, lib/server/renders/orchestrator.ts:473-494,581-614).

The default value trial uses [SpicyAPI Z-Image Turbo LoRA](https://spicyapi.ai/models/z-image-turbo-lora/text-to-image) with no custom weights, then [Wan 2.2 LoRA](https://spicyapi.ai/models/wan-2-2-lora) at 480p. Wan accepts 5 or 8 seconds. The benchmark requests one native eight-second clip. A separate quality trial can use [Sogni Wan 3](https://docs.sogni.ai/models/wan-3-uncensored/) at 720p through the [official SDK](https://docs.sogni.ai/sogni-sdk/). Only the benchmark changes normal routing order. The public beta remains at five seconds (lib/server/renders/hosted.ts:34-46, lib/server/providers/benchmark.ts:59-75, templates/beta/catalog_map.json:1-26).

RunPod generation is disabled for the approved trial. The FaceFusion swap still runs on its own RunPod endpoint. A definitive no-charge failure can advance to another endpoint. An ambiguous response or a charged failure stops the chain (lib/providers/hybrid.ts:32-50, lib/server/providers/fallback.ts:1-51). [SpicyAPI quotes](https://docs.spicyapi.ai/docs/quotes-and-compatibility) bind the price. [Task settlement](https://docs.spicyapi.ai/docs/tasks) determines the actual provider charge, including any charged refusal.

## Checklist for an authorized operator

1. Isolate staging Postgres, R2 and pg-boss. Use Node 22+ for the pinned Sogni SDK. Apply SQL migrations 0001–0009 in order to a new database or only outstanding migrations to an existing deployment. Seed the catalog. Use a staging-only worker with access to verified FaceFusion weights and an authorized ArcFace encoder.
2. Record the verified adult grant for one single-face photo and one solo scene via the staff intake API (`POST /api/admin/consent`) or operator CLI (`scripts/consent.ts create`) — see [docs/setup/consent-lifecycle.md](../setup/consent-lifecycle.md). Require owner and requester checks, `verificationMethod` (`verified_identity` vs `owner_attested_synthetic`), the correct likeness scope, explicit permission when applicable, a separate benchmark grant, expiry and purge deadline. Keep the vault record private. An unchecked or replaced photo revokes prior grants (supabase/migrations/0005_face_consent.sql:8-31, supabase/migrations/0007_consent_lifecycle.sql:1-32, supabase/migrations/0009_consent_lifecycle.sql:1-74, lib/server/renders/stage.ts:5-31). Automated R2 object deletion at `purge_after` runs hourly via the `consent.purge` pg-boss job and records structured `purge_evidence` + append-only `consent_events`.
3. Configure the following through the deployment secret manager. Keep secrets out of chat, version control and logs.

|Settings|Purpose|
|---|---|
|PEACH_STAGE, PEACH_BENCHMARK_RENDER_ID, PEACH_BENCHMARK_CONSENT_ID|Use staging, a fresh UUID for the trial and the trusted grant UUID. Disable PIPELINE_MOCK.|
|SPICYAPI_KEY, RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID|Generation keys and the dedicated swap endpoint. Also supply private R2 credentials and DATABASE_URL.|
|PEACH_REVIEWED_MODELS|Comma-separated exact endpoint IDs. Only include models cleared for the intended use. Only alibaba/z-image-turbo-lora/text-to-image and alibaba/wan-2.2-lora/image-to-video are required.|
|PEACH_RESULT_HOSTS|Comma-separated exact HTTPS result hostnames confirmed through the vendors. Redirects are refused.|
|PEACH_BENCHMARK_USD, PEACH_SWAP_RESERVE_USD|Owner-approved total trial allowance and GPU reserve. Set provider-side caps independently. Sogni estimates and GPU reserves are not guaranteed maximum charges.|
|PEACH_BENCHMARK_ROUTE|Only value is enabled for this trial.|
|RUNPOD_ENDPOINT_SCENE, PEACH_FALLBACK_RESERVE_USD|Leave these unset for the value-only trial.|
|PEACH_QA_LIMITS|Server-side JSON containing similarity, margin, flicker, jitter, seam, skinDelta and expressionRetention. Use validated values from held-out, authorized footage. Synthetic test values are unsuitable.|

See scripts/worker.ts:19-44, lib/server/providers/benchmark.ts:8-85 and lib/server/renders/quality.ts:12-44. The preflight only checks variable presence. It never logs into a provider.

### Commands

From the repo root with staging variables injected, first run this read-only check.

```powershell
node --env-file=.env.local --conditions=react-server --import tsx scripts/benchmark-report.ts
```

Only after financial approval and reviewer readiness, start the isolated worker and enqueue once from another terminal. The second command can trigger paid work. A duplicate render UUID cannot create a second job (scripts/stage-benchmark.ts:1-17, lib/server/renders/stage.ts:5-26).

```powershell
npm run worker:dev
node --conditions=react-server --import tsx scripts/stage-benchmark.ts --enqueue
```

The reviewer must approve the still, then prepare normalized footage and approve masks in moderation_reviews. Preserve scores.assetKey. Under renders/<render-id>/prepared/0/ supply video.mp4, metadata.json with the raw sourceKey, approved shot_rules, 193 frames at 24 fps and masks/actor_1.mp4. Review the actual duration and cadence. The 193-frame convention includes the endpoint frame, so 193 frames at constant 24 fps are about 8.04 seconds. The service checks frame count, not exact playback length. Each approval window is about two minutes. These steps are manual and may need longer windows before a real run (lib/server/providers/benchmark.ts:46-85, lib/server/renders/hosted.ts:45-60).

For final review, retain `scores.assetKey` and `scores.jobId` and supply independent 0–100 scores for `character`, `motion`, `temporal`, `scene` and `lighting` via `scripts/review.ts` (300 s window; refuses approval below weighted score 85). Mandatory checks precede scoring. The benchmark stops after one failed take to contain spend (lib/server/renders/quality.ts:54-84, lib/server/renders/review.ts, lib/server/renders/orchestrator.ts:689-704). Both the 480p benchmark path (render `a54b7871-3b9c-47ba-a197-fbddcacbd196`) and the normal non-benchmark 720p/1080p user scene path (`soft-focus` 5s free trial, render `74a7973f-e453-4c27-8379-3dda1849da66`, RunPod job `6e3b31cf-6469-4bbe-b704-6767ff3ebce5-e2`) are proven live on staging.

## Evidence and decision

Run the same report with the full cohort of render UUIDs, including failed attempts. Match every external_id to a settled provider record. Reconcile each call against the actual invoice. Store the final cost_usd and a private invoice_ref for each row. A missing reference leaves the measured cost unknown. The timer-derived GPU estimate is excluded from measured benchmark cost (worker/faceswap_handler.py:332-342, lib/server/renders/orchestrator.ts:685-696).

```powershell
node --conditions=react-server --import tsx scripts/benchmark-report.ts $env:PEACH_BENCHMARK_RENDER_ID
```

The report returns ten observations and worst-case measurements across all 193 frames. It leaves cost per accepted clip unknown for pending calls, missing prices, unfinished renders or zero acceptances. The metric covers provider spend in the supplied cohort. It excludes storage, egress and reviewer labor (lib/server/renders/benchmark.ts:7-45).

Use the ten frames for diagnostic review. For calibration, label authorized matched and mismatched faces, motion defects, and frozen expressions. Split by identity into calibration and validation sets. Select provisional cutoffs on the first set, then measure missed identity switches and false rejections on the independent set. A single passing clip cannot establish production thresholds. Report both the underlying samples and the full-frame gate result. See [docs/plan/QA-CALIBRATION.md](QA-CALIBRATION.md) for the Gap #2 offline calibration study, matched-negative validation, and provisional `PEACH_QA_LIMITS` recommendation.

## Remaining work in owner order

1. Finish live #1 and #2 with actual credentials, authorized references, funded limits, measured outputs and settlement.
2. Gap #5 verifier intake (`/api/admin/consent/**` + `scripts/consent.ts`), expiry/purge enforcement (`expires_at <= now`, `revoked_at`, `purged_at`), append-only audit (`consent_events`), and automated R2 deletion with evidence (`consent.purge`) shipped with migration 0009 (see [consent lifecycle runbook](../setup/consent-lifecycle.md)). Finish #6 against deployed roles, bucket policies, replay handling and signed links. Local controls restrict private delivery to known keys for 120 seconds and scope the relay to RunPod (lib/server/renders/queries.ts:68-73,208-219,505-511, app/api/webhooks/provider/[provider]/route.ts:28-40). Previously issued signed URLs remain valid until their 120-second TTL expires.
3. Finish #7 crash recovery before real traffic. Then #3 approval UX and independent shot retakes, followed by #4 spend reporting. No gap is closed by a simulated payment or a successful build.
