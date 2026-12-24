# Automated QA & Video-Quality Diagnostic Suite

`npm run qa:audit` runs `scripts/qa-suite.ts` to produce a deterministic, zero-spend verification and readiness report under `.qa/logs/qa-audit-report.json` and `.qa/logs/qa-audit-report.md`.

## Offline Audit (Default — Zero Paid Calls)

```powershell
npm run qa:audit
```

Offline mode **never** invokes SpicyAPI, Sogni, Wiro, or RunPod `/run`, and **never** unpauses the RunPod endpoint. It verifies:

1. **Static & Build Gates**
   - `npm run typecheck` (`tsc --noEmit`)
   - `npm run lint` (ESLint, 0 errors)
   - `npm test -- --maxWorkers=2` (full Vitest + PGLite suite)
   - `python -m pytest worker/` (FaceFusion QA & calibration parity tests)
   - `npm run build` (Next.js production build)
2. **Read-Only DB & Security Invariants** (when `.env.local` has `DATABASE_URL` / `RUNPOD_API_KEY`; skips cleanly otherwise)
   - All migrations `0001..last` present in live public schema
   - `relrowsecurity = true` on every public table
   - Zero table grants to `anon` or `authenticated` on `consent`, `consent_events`, `faces`, `provider_calls`, and `render_outbox`
   - Zero stranded `render_outbox` rows older than 5 minutes
   - RunPod Serverless endpoint paused (`workersMin = 0`, `workersMax = 0`)
3. **Pipeline & Video-QA Integrity**
   - `templates/beta/catalog_map.json` active `5s` metadata + `shot_rules` validity, plus verification that `fail_haze` `8s` templates stay gated
   - `.qa/logs/gap2-qa-calibration.json` parity (`max_abs_diff <= 1e-6`, 0 validation false rejects)
   - Configured `PEACH_QA_LIMITS` compared against the calibrated Gap #2 recommendation

Use `npm run qa:audit -- --skip-gates` for a fast ~2 s re-check of DB, security, and template/QA invariants without re-running build/tests.

## Guarded Live-Smoke Mode (Owner-Approved Spend Only)

Live smoke checks spend real RunPod GPU credit (~$0.04 per 5 s 720p/1080p clip) and therefore refuse to run unless explicitly confirmed with a hard cap (`<= $5.00`):

```powershell
npm run qa:audit -- --mode=live-smoke --confirm-live-spend --budget-cap=0.50
```

Before running live smoke:
1. Run `npm run qa:audit` (offline) and confirm `overallStatus: PASS`.
2. Verify RunPod balance and unpause the endpoint to `min=0, max=1`.
3. Start one local worker (`npm run worker:dev`) and keep `/admin/reviews` open to approve Gate 3 within 300 s.
4. Re-pause RunPod to `min=0, max=0` immediately after verification and confirm via `npm run qa:audit -- --skip-gates`.
