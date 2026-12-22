# Gate 4c | Local checks and controlled trial status

**No GPU trial ran. Haze resolution remains unknown. All three catalog scenes expose 5 s only.**
The required Solo control would generate photorealistic nudity. No generation was performed. The later pairs require a passing B0.

## Local evidence

- Local route handlers with mocked auth and PGlite returned only 5s for soft-focus and HTTP 409 TEMPLATE_UNAVAILABLE on 8s. No render row or balance change.
- Typecheck passed. ESLint passed with 19 warnings and zero errors. Vitest passed 140 tests across 26 files after allowing 30 s for two cold database setup hooks.
- Next build passed with 45 static pages, two dynamic tracing warnings and the middleware deprecation notice.
- Python compilation and injected handler tests passed. Synthetic MP4 fixtures exercised real ffprobe decoding, including a short mask.
- Strict local QA exited 0 on Duo 5s and 1 on Duo 8s with three haze frames. The uploader rejected the mixed tree before network access. Explicit dry-run override enumerated 30 files.
- Provider defaults are 3000 ms × 360 polls, 1200 s wall deadline and 1320 s queue/reaper floor. The worker validates three PUTs and reports byte counts. The real polling path checks R2 HEAD sizes before capture.
- Hold capture, output registration and ready notification now share a transaction. Tests verify ordered slots, refunds, missing keys and replay.
- The worker contract requires approved remote metadata too. No live R2 changes were made. Existing remote Solo/Duo metadata may lack approval and would fail closed until separately released.
- Docker CLI unavailable on this host. No image build, actual image filesystem verification or runtime CUDA inference took place.
- Inspected FaceFusion 3.7.1 at 3f81a8a78454089d720b8f318a12ae1702c4633b including program.py, choices.py, core.py and model definitions.
- Corrected force-download scope. Dockerfile checks 12 FaceFusion model sizes against release asset byte counts plus five buffalo_l files against the local pack. Both embedded Python blocks parse.
- The existing untracked .qa/runpod-swap-smoke.ts is outside this run. It will need actorCount=1 on submit before future use with the strengthened provider contract.
- No P0d, P0e, Gate 5, optional batch, live upload, deployment or paid request.

## A/B status

Each entry passed offline manifest validation. Seed, prompt and start file came from templates/beta/gate4b_manifest.json.
The source workflow remains unchanged. The copy passed the four patch preconditions and sampler checks.
B routes 15/16 through 51/52 and leaves 22/23 on 5/6. Workflow SHA-256 with LF endings is recorded in summary.json.
Dashes mean unmeasured. There are no provider histories, submitted graph digests, segment files or run records.

|Cast|Arms|Seed|Wall s A/B|Cost A/B|Min ratio A/B|Bad frames A/B|Join delta A/B|Self min A/B|Faces px A/B|
|---|---|---:|---|---|---|---|---|---|---|
|Solo|A0/B0|1103|—|—|—|—|—|—|—|
|Duo|A1/B1|2202|—|—|—|—|—|—|—|
|Trio|A2/B2|3302|—|—|—|—|—|—|—|

## Archived Gate 4b only

CPU remeasurement of the existing local videos. Contrast is the population standard deviation of grayscale pixels.
Divide by max(frame 0, median). Join delta is contrast at 101 minus contrast at 100. Visual join acceptance is untested.
Self minima are historical from results/gate4b/*_qa.json. Face sizes come from the corresponding local metadata.

|Cast|Local minimum|Bad frames|Join delta|Stored self min|Face sizes px|
|---|---:|---|---:|---:|---|
|Solo|0.312176|1–100|29.7168|0.6582|[199]|
|Duo|0.464349|2–4|13.56295|0.639|[196, 188]|
|Trio|0.586656|2–4|5.2744|0.5297|[168, 163, 144]|

The 144 px Trio reference is a release sizing issue, separate from the contrast hypothesis.
See archived_gate4b_contrast.json for per-frame metrics, frame windows, hashes and probes.

## Cost and teardown

runpodctl user reported $8.4044286025 before and after, currentSpendPerHr 0. Both pod lists were empty.
Spend $0.00. No pod or watchdog was created and no teardown was required.

## Code commits on main

- bfa15ab docs(audit): record tuning audit and correct Gate 4b report framing
- 81a0611 fix(templates): gate catalog resolution on explicit approval and block 8s
- 41b83e8 fix(renders): validate ordered slots and delivery, bound polling and capture atomically
- 336f3dc fix(queue): update existing render queues during initialization
- 90a809a fix(worker): fail closed on incomplete jobs and validate model inventory before runtime CUDA check
- 01f2b80 test(renders): allow cold PGlite setup under parallel suite load
- 051661d chore(gate4c): isolate continuation models in offline workflow copy

## Changed files including this report

- .env.example
- docs/plan/GATE5-SERVERLESS-CONTRACT.md
- docs/plan/PEACH-TUNING-AUDIT.md
- lib/env.ts
- lib/server/ledger.ts
- lib/server/providers/swap.ts
- lib/server/queue.ts
- lib/server/renders/create.ts
- lib/server/renders/crons.ts
- lib/server/renders/orchestrator.ts
- lib/server/templates.ts
- results/gate4b/report.md
- scripts/template-qa.py
- scripts/template-upload.mjs
- templates/beta/beta-duo/5s/metadata.json
- templates/beta/beta-explicit-solo/5s/metadata.json
- templates/beta/catalog_map.json
- templates/gate2/workflows/wan22_8s_svi_v2_pro_g4c.json
- tests/server/provider-contract-v2.test.ts
- tests/server/renders.test.ts
- worker/Dockerfile.faceswap
- worker/faceswap.py
- worker/faceswap_handler.py
- worker/test_faceswap_handler.py
- results/gate4c/archived_gate4b_contrast.json
- results/gate4c/report.md
- results/gate4c/summary.json
