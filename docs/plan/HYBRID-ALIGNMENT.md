# Hybrid decision & current implementation status

The baseline audit below captured the original design cut at `9509ffa` (`4246c67`). Subsequent sprints closed Gaps #1 through #7 across migrations `0001–0011` and proved Track B end-to-end on staging (accepted 480p benchmark render `a54b7871-3b9c-47ba-a197-fbddcacbd196` and live normal-user 720p/1080p `soft-focus` render `74a7973f-e453-4c27-8379-3dda1849da66`).

Current operational runbooks:
- [Live benchmark runbook](LIVE-BENCHMARK.md) & [QA calibration study](QA-CALIBRATION.md)
- [Consent & legal lifecycle](../setup/consent-lifecycle.md) (Gap #5: staff API/CLI + hourly purge cron)
- [Security audit](../security/AUDIT-2026-12-24.md) (Gap #6: RLS, private R2, webhooks, CSRF, headers)
- [Crash recovery](../setup/crash-recovery.md) (Gap #7: leased outbox, reconciliation, in-flight swap resume)
- [Provider hardening](../setup/provider-hardening.md) (Gap #1: RunPod/SpicyAPI transient retries & poll tolerance)
- [Operator review queue](../setup/review-queue.md) (Gap #3a: `/admin/reviews` + staff decision API)
- [Automated QA & diagnostic suite](../setup/qa-suite.md) (`npm run qa:audit`)
- Gap #3b (independent per-shot retakes, 8s multi-shot assembly, failed free-trial restore) & Gap #4 (`/admin/spend` profitability dashboard) are shipped and covered by PGLite suites (`tests/server/shot-retakes.test.ts`, `tests/server/spend-dashboard.test.ts`). Curated `8s` beta templates with `fail_haze` remain strictly gated until clean 8s templates pass QA.

No reconstruction. Retain route handlers, Postgres, R2 and pg-boss (app/api/renders/route.ts:1, docs/adr/0001-supabase-postgres-auth.md:1, docs/adr/0003-cloudflare-r2-storage.md:1, scripts/worker.ts:21-32). Target references below use C:/Users/Laptop Ache/Downloads/Self-Hosted-Video-Architecture.md:379-452. Sections 11 and 12 describe alternatives (227,313), section 13 controls (381). Historical evidence .qa/logs/24-track-b-phase7.log:13 covers Phase 7 only.

|Component|Baseline and gap|Decision|
|---|---|---|
|Templates|Exists, actor metadata and resolution lib/server/templates.ts:28-55,137-193. Keep loader.|KEEP|
|Face registry|Partial, photo checkbox timestamp only supabase/migrations/0001_init.sql:334-351, lib/server/renders/create.ts:328-344. Need verified owner records (target 452).|ADD|
|First frame|Missing approval between still and video lib/providers/types.ts:35-50, lib/server/renders/orchestrator.ts:409-438,542. Target 389-392.|ADD|
|Shot planner|Missing split and take state, single submission lib/server/renders/orchestrator.ts:542-578. Target 392-398.|ADD|
|Video providers|Partial, static chain lib/providers/routing.ts:7-16 and swap-only factory lib/server/providers/swap.ts:491-499. Target 441-448.|REFACTOR|
|Swap|Partial, pinned worker/FACESWAP-README.md:1, region + occlusion and reference positions worker/faceswap.py:384-417. Need validated slot mapping and crop enhancement (target 427-431).|UPDATE|
|QA|Partial, offline cosine worker/bakeoff.py:188-251, moderation goes to success lib/server/renders/orchestrator.ts:649-666,712-719. Target 433-439.|REFACTOR|
|Cost|Partial, render-level cost supabase/migrations/0001_init.sql:410-411. Need calls and accepted denominator (target 447,452).|ADD|
|Delivery|Partial, signed access lib/server/renders/queries.ts:196,485, preview watermark flag lib/server/renders/orchestrator.ts:211-228. Need disclosure and provenance (target 398-399).|UPDATE|
|Consent|Partial, ordered references lib/server/renders/orchestrator.ts:429-447 and upload consent lib/server/renders/create.ts:343. Need verified, revocable per-slot authorization (target 290-299).|REFACTOR|

## Ranked implementation and acceptance

1. lib/providers/types.ts, lib/providers/hybrid.ts, tests/server/hybrid.test.ts — typed mock transports, endpoint policy, first-frame approval and shot plan. Reject unverified routes, skip refusals, stop on ambiguity.
2. supabase/migrations/0004_provider_calls.sql, lib/db/schema.ts, lib/server/renders/calls.ts — reserve before submission. Replay cannot rebill. Count failed spend once and divide by distinct accepted clips in PGLite.
3. lib/server/renders/quality.ts, lib/server/renders/orchestrator.ts — reject incomplete, wrong-identity or unstable frames before capture including callbacks. Bound retakes. Keep 3.7.1. Require shot and crop evidence before acceptance.
4. supabase/migrations/0005_face_consent.sql, lib/db/schema.ts, lib/server/renders/consent.ts, lib/server/templates.ts, templates/beta/catalog_map.json — verify every slot before dispatch and acceptance, reject revoked evidence, store disclosure provenance. Test via PGLite and mock.
5. README.md, docs/db-schema.md, .gitignore — reconcile README.md:7 with lib/photos-context.tsx:92-121 and lib/renders-context.tsx:19-30. Check ignore rules and run gates. No deletions.

Track A uses synthetic fixtures only. Track B requires vendor contracts, worker evidence, calibrated thresholds, rights review, staging migrations and end-to-end QA. No checklist changes.

## What shipped locally

|Area|Track A implementation and test|Track B release condition|
|---|---|---|
|Generation|The transport contract and logical catalog enforce verified endpoints and explicit terminal fallback (lib/providers/types.ts:174-186, lib/providers/hybrid.ts:13-54, tests/server/hybrid.test.ts:9-21). A still must be approved before generation. Preparation must supply fresh footage, metadata and masks under the render prefix (lib/server/renders/hosted.ts:18-59, tests/server/renders.test.ts:175-218).|No live Sogni, SpicyAPI or Wiro client is registered. The pg-boss entry point passes a swap provider and reviewer only (scripts/worker.ts:18-38). Verify each model ID, supported lengths, data handling, price, permissions, webhook authenticity and refusal billing. Supply adapters that copy keepers to private R2. The catalog's default filtered label is a deny setting, not a vendor claim (lib/providers/hybrid.ts:13-28).|
|Product|The 8-second planner emits two 4-second requests. The checked-in catalog offers 5 seconds, and the orchestrator reviews the prepared clip as a unit (lib/providers/hybrid.ts:51-54, templates/beta/catalog_map.json:3-24, lib/server/renders/orchestrator.ts:481-492,680-688).|Keep 8 seconds unavailable until separate per-shot swap, selective retakes and assembly pass. Add persistent first-frame approval and an owner-facing review screen. The current approval is an injected callback (lib/server/renders/hosted.ts:7-16,35).|
|Spend|Call reservation precedes submission. Unresolved requests stay pending. Spend includes discarded calls, divided by distinct ready renders. Missing prices or zero accepted clips return null (supabase/migrations/0004_provider_calls.sql:1-23, lib/server/renders/calls.ts:10-50, lib/server/renders/orchestrator.ts:571-580).|Reconcile pending calls against invoices before trusting the metric. Separate mock data from production. A render cascade removes its spend history (supabase/migrations/0004_provider_calls.sql:3, lib/server/renders/calls.ts:44-50).|
|Swap|FaceFusion stays pinned. GFPGAN is enabled on isolated inputs, with box and occlusion masks. Duo and Trio use per-actor masked passes (worker/Dockerfile.faceswap:1-3, worker/faceswap.py:371-388,526-550,566-591, worker/faceswap_handler.py:147-153).|Rebuild the GPU image, verify weights and benchmark face crops, occlusion and slot crossings against the pinned baseline. Live templates require reviewed shot_rules. No attestations were fabricated for existing templates (lib/server/templates.ts:40-54, lib/server/renders/orchestrator.ts:461-467, templates/beta/beta-explicit-solo/5s/metadata.json:1-12).|
|Quality|Slot masks, ArcFace comparisons, frame changes, landmark residuals, boundary colour and expression estimates are computed on the clean master (worker/frame_quality.py:16-109, worker/faceswap_handler.py:314-324). Missing coverage, identity failures and an independent score below 85 prevent acceptance (lib/server/renders/quality.ts:28-44,54-83). The refund test covers two retakes and a success callback (tests/server/renders.test.ts:250-278).|Calibrate on authorized held-out casts. Boundary colour and landmark motion are proxies. Validate neck exposure and natural expression with human review. The preview has no separate biometric pass (worker/frame_quality.py:42-75, worker/faceswap_handler.py:314-324).|
|Consent and delivery|A trusted server must record adult evidence for the requester and face owner plus the owner's likeness grant, scoped by slot, photo and scene. Explicit use requires an additional grant. The worker checks before dispatch and capture. Delivery rechecks before issuing fresh URLs (supabase/migrations/0005_face_consent.sql:1-31, lib/server/renders/consent.ts:7-36, lib/server/renders/create.ts:503-510, lib/server/renders/orchestrator.ts:209,463,571, lib/server/renders/queries.ts:73-81,193-199,435-442). Both mapped video masters receive an AI label and container comment. Output rows carry provenance (worker/faceswap_handler.py:134-144,308-311, lib/server/renders/orchestrator.ts:257-265).|Build trusted evidence intake and revocation handling. Reconcile existing jobs before rollout. A new check cannot revoke an already issued URL (lib/server/renders/queries.ts:193-220). The mock path skips live checks (lib/server/renders/create.ts:503-510, lib/server/renders/queries.ts:73-76).|

## Operations before enabling live work

1. Stage migrations 0004 and 0005 in order. Replicate the denial tests with actual database roles (tests/server/renders.test.ts:220-248). The existing auth confirmation is separate from verifier evidence (supabase/migrations/0001_init.sql:47, supabase/migrations/0005_face_consent.sql:8-19).
2. Provide calibrated PEACH_QA_LIMITS JSON with similarity, margin, flicker, jitter, seam, skinDelta and expressionRetention. Keep thresholds private to the server. A live worker requires configuration (scripts/worker.ts:18-21, lib/server/renders/quality.ts:13-17,54-56).
3. Connect a trusted reviewer to moderation_reviews. Preserve scores.assetKey and scores.jobId. Supply normalized 0–100 character, motion, temporal, scene and lighting scores and decision approved within the configured 120 seconds. Missing approval fails closed (scripts/worker.ts:36, lib/server/renders/quality.ts:46-83). Confirm processing latency before adopting that provisional timeout.
4. Exercise crash recovery. The outbox stamps dispatch before sending and resets it on caught errors. A process death in between can strand work (lib/server/renders/orchestrator.ts:50-76). Add a lease and reconcile provider keys before any replay (lib/server/renders/calls.ts:10-40).
5. Verify that no live credentials are needed for Track A. Local gate transcripts are under .qa/logs/hybrid-*. Historical Phase 7 and create-flow markers (.qa/logs/24-track-b-phase7.log:13, .qa/logs/25-track-b-create-flow.log:12) do not certify these changes.

## Deletions

None. Keep all prior artifacts on disk. Ignore generated evidence, prompts, caches and media in Git (.gitignore:1-65).
