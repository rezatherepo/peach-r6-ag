# Peach Studio — Project Status Audit (HEAD `fba7e69`)

**Audit date:** `2026-12-21` · **Baseline commit:** `fba7e69` (*feat(auth): Phase 2 Supabase auth, sessions and route protection (Track A)*) · **Authoring scope:** Grounded read-only audit of `BACKEND-CHECKLIST.md`, ADRs `0001–0008`, `supabase/migrations/0001_init.sql`, application source, and worker templates.

---

## 1. Verification Discipline (Mandatory From `fba7e69` Onward)

1. **No premature checkmarks:** Nothing is ticked (`[x]`) in `BACKEND-CHECKLIST.md` until its **live acceptance test** passes against the real external service (**Track B**), with logs and screenshots saved under `.qa/<phase>/`.
2. **Track A separation:** Code, SQL migrations, PGLite database tests, and mocked Vitest suites (**Track A**) MUST remain unticked (`[ ]`) with an inline note (`Track A implemented & unit-tested; live Track B pending <key/service>`) until verified live.
3. **Existing Track A checkmarks:** Items ticked `[x]` during Phases 0–2 Track A are inventoried honestly in [§6 Audit Honesty Checks](#6-audit-honesty-checks-checklist-vs-code-discrepancies) and will only count as production-verified after their Track B logs land.

### Immediate Live Acceptance Tests (Next 3 Phases)

| Order | Target Phase | Urgent Owner Keys / Setup | Live Pass Gate & Evidence Directory |
|---|---|---|---|
| **1** | **Phase 1.1/1.5 + Phase 2 Track B** (Close Auth & Route Protection) | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, Auth Redirect URL, OTP Email Template `{{ .Token }}`, Google OAuth client, BotFather `/setdomain` | Push `0001_init.sql` cleanly; `npm run db:seed`; new user signs up via Email OTP & Google OAuth, `on_auth_user_created` creates `profiles` row, session survives refresh, `/library` is empty, cross-user RLS returns `0` rows, non-operator gets HTTP `403` on `/admin`, `DELETE /api/me` cascades all DB rows & auth user. Save logs/shots in `.qa/phase-2/`. |
| **2** | **Phase 3** (Storage, Uploads & Photo Pipeline) | Cloudflare R2 account + 3 buckets (`peach-uploads-*`, `peach-renders-*`, `peach-scenes-public-*`), R2 API tokens, CORS rules, public CDN domain | Browser uploads a real portrait JPEG directly via presigned PUT; background `photo.process` strips EXIF, converts sRGB, generates WebP + 256 px thumb, and detects 1 face (`face_count = 1`); photo survives reload; `10 s` ref MP4 is rejected by `ffprobe`; signed GET URLs expire after TTL and cross-user requests return `403`; `DELETE /api/me` purges R2 prefixes. Save logs/shots in `.qa/phase-3/`. |
| **3** | **Phase 4** (Peaches Ledger & Pricing Engine) | Live Supabase DB from #1 (`pg-boss` worker/cron or Next server against Postgres) | Account with `1,260` Peaches starts render (`400`) → UI shows `860` + `held` entry; failed render releases hold + restores `1,260`; `50` concurrent spend requests never drop balance `< 0`; expired flash lot leaves balance at `expires_at`; `GET /api/quote` matches `lib/pricing.ts` for every matrix case; `sum(peach_ledger.amount) === peach_balances.balance`. Save logs/shots in `.qa/phase-4/`. |

---

## 2. Checklist Progress at `fba7e69` (`BACKEND-CHECKLIST.md`)

| Section (Checklist Line) | Checklist Effort | Done | Open | Total | Notes |
|---|---:|---:|---:|---:|---|
| Build progress §0.2 (`localStorage` keys) & §0.3 (demo copy) (`L28–116`) | — | 0 | 15 | 15 | `0/8` storage keys retired, `0/7` demo copy sweeps |
| Target Architecture Golden Rules (`L117–170`) | — | 0 | 5 | 5 | No business data in `localStorage`, single ledger, R2 private, idempotent webhooks |
| Phase 0 — Foundation & Repo Hygiene (`L202`) | 0.5–1 w (2.5–5 d) | 9 | 3 | 12 | `npm` kept (checklist says `pnpm`); `test:e2e`, CI preview deploy, Sentry, `knip` remain |
| Phase 1 — Database & Data Model (`L223`) | 1 w (5 d) | 46 | 3 | 49 | Schema + Drizzle + PGLite tests done; live Supabase push/seed + `gen types` open |
| Phase 2 — Auth, Accounts & Route Protection (`L314`) | 1 w (5 d) | 10 | 5 | 15 | Track A server/UI routes done; Track B live verification, R2 purge, Resend, Google/TG setup open |
| Phase 3 — Storage, Uploads & Photo Pipeline (`L338`) | 1 w (5 d) | 0 | 19 | 19 | Blocked on R2 keys/buckets for live checks (Track A client/workers can start now) |
| Phase 4 — Peaches Ledger & Pricing Engine (`L375`) | 1 w (5 d) | 0 | 28 | 28 | `lib/pricing.ts` pure helpers exist; ledger engine, lots, holds, APIs completely open |
| Phase 5 — Scenes Backend & Catalog API (`L426`) | 0.5 w (2.5 d) | 0 | 9 | 9 | DB tables seeded in script; UI still reads static `lib/data.ts` |
| Phase 6 — Payments: Telegram Stars + Crypto (`L444`) | 1 w (5 d) | 0 | 28 | 28 | Zero real checkout/webhook code; `lib/crypto.ts` + `lib/stars-pricing.ts` are display helpers only |
| Phase 7 — Render Job System & Queue (`L492`) | 1 w (5 d) | 0 | 30 | 30 | `pg-boss` package installed (`package.json:21`), no worker queue/reaper/SSE/Realtime wired |
| Phase 8 — Video Processing Pipeline (`L553`) | 2.5–3 w (12.5–15 d) | 4 | 52 | 56 | Prep contracts/templates exist; 6 workflow templates have broken node/file bugs (§8 audit in `QUALITY-BAR.md`) |
| Phase 9 — Moderation, Safety & Consent (`L663`) | 1 w (5 d) | 0 | 12 | 12 | Only `renders.blocked` UI card + admin Approve/Reject UI exist (local state) |
| Phase 10 — Notifications & Messaging (`L684`) | 0.5–1 w (2.5–5 d) | 0 | 10 | 10 | `UserContext` reads DB notifications read-only in supabase mode; no write/email/TG push worker |
| Phase 11 — Frontend Integration (`L703`) | Interleaved | 0 | 23 | 23 | Only Auth/Profile/Telegram-link partially wired in supabase mode |
| Phase 12 — Admin Console, Analytics & Operator Tooling (`L740`) | 1 w (5 d) | 0 | 12 | 12 | `/admin` protected by middleware role check, but page renders mock/local state |
| Phase 13 — Security, Privacy & Compliance (`L760`) | 1 w (5 d) | 0 | 24 | 24 | Auth/webhook HMAC + safe-next + server-only admin client exist; CSP, privacy map, legal rewrite open |
| Phase 14 — Observability, Reliability & Ops (`L798`) | 0.5–1 w (2.5–5 d) | 0 | 11 | 11 | Not started |
| Phase 15 — Testing & QA (`L816`) | Continuous | 0 | 24 | 24 | 73 Vitest unit tests + `.qa/` scripts pass in demo mode; no live staging soak/webhook/ledger concurrency tests |
| Phase 16 — Deployment & Environments (`L858`) | 0.5–1 w (2.5–5 d) | 0 | 14 | 14 | Not started |
| Phase 17 — Launch Checklist & Post-Launch (`L879`) | 1 w (5 d) | 0 | 16 | 16 | Not started |
| Appendix F — Open Decisions (`L1131`) | — | 3 | 12 | 15 | Stack, adult content, and Stars+NOWPayments coins decided; 12 commercial/ops decisions open |
| **TOTAL** | **12-week plan (Appendix E)** | **72** | **355** | **427** | **16.9% done** (60 of the 72 `[x]` belong to Phases 0–2 & 8 prep Track A) |

---

## 3. Reality Matrix of the Running App Today (`HEAD fba7e69`)

Legend: **real now** (backed by live DB/API/auth when env set) · **hybrid** (live API in `supabase` mode + `localStorage`/demo fallback when env unset) · **mock now** (client seed/`localStorage`/`setInterval` only in both modes).

| Route / Module | Exact `file:line` Citations | Status Now | Current Behaviour | Target Production State (API + DB + Storage) |
|---|---|---|---|---|
| **Edge Middleware** (`middleware.ts`) | `middleware.ts`, `lib/supabase/middleware-auth.ts` | **hybrid** | Pass-through in `demo` mode; in `supabase` mode refreshes cookie, protects 8 route trees via `/signin?next=`, enforces `profiles.role in ('operator','admin')` on `/admin`. | Keep live `@supabase/ssr` middleware + extend rate limiting / CSP headers. |
| **Auth Pages** (`/signin`, `/signup`) | `app/[auth]/page.tsx:77,115-220`, `app/api/auth/**`, `lib/otp.ts`, `lib/safe-next.ts` | **hybrid** | `demo`: hardcoded OTP `123456` + `'Alex'` fallback (`:118`). `supabase`: real `POST /api/auth/otp/send` (60s cooldown), `otp/verify`, Google OAuth (`/api/auth/oauth/google` + `/auth/callback`), Telegram widget HMAC verification (`/api/auth/telegram/widget`). | Disable `demo` login in prod builds; Resend branded OTP & welcome emails; Telegram BotFather `/setdomain`. |
| **User / Balance / Notices Store** | `lib/user-context.tsx:4,52,77,81,123-128,155-187,217,234-355` | **hybrid** | Reads `/api/me` in `supabase` mode; `updateProfile` patches `/api/me`. However `spend` (`:234`), `add` (`:251`), `claimFreeTrial` (`:267`), `unlockClean` (`:273`), `setPlan` (`:275`), `markAllRead` (`:322`) return immediately when `mode !== 'demo'` (`peach-studio-user-v1`). | Replace context mutations with `GET /api/me/peaches`, ledger RPCs, `POST /api/notifications/read`, Realtime subscriptions; retire `peach-studio-user-v1`. |
| **Account Page** (`/account`) | `app/account/page.tsx:45,50,55,118-140,158,405-474`, `app/api/me/route.ts`, `app/api/me/export/route.ts` | **hybrid** | `supabase`: real `PATCH /api/me`, `GET /api/me/export`, `DELETE /api/me` (cascades DB + deletes auth user; `r2PurgeDeferred: true`), real Telegram deep-link token (`/api/auth/telegram/link`). Prefs/TG status fall back to `localStorage` (`peach-account-preferences-v1`, `peach-telegram-connected`, `peach-age-confirmed-at`); saved photos are client-only. | Wire `photos` CRUD + R2 purge inside `DELETE /api/me`; stop `localStorage` fallback for prefs/TG; record ledger anonymisation correctly (`on delete set null` on anonymized ledger or archive table — see §7). |
| **Photos Context & PhotoPicker** | `lib/photos-context.tsx:10-35`, `components/photo-picker.tsx:28-29` | **mock now** | Reads `peach-studio-photos-v1` (3 SVG/tint seeds in `demo`, `[]` in `supabase`). `file.size < 12000` determines "Low quality"; sample photo creates a fake text Blob `'sample photo'` named `'Sample portrait.jpg'`. | `POST /api/photos/presign` → direct R2 PUT → `POST /api/photos/:id/finalize` → worker `sharp` + InsightFace/ONNX `face_count/face_box` → `GET/DELETE /api/photos`, `PATCH /api/photos/:id/consent`; signed R2 thumb URLs; real sample asset in `public/samples/`. |
| **Renders Context** | `lib/renders-context.tsx:11-32` | **mock now** | `peach-studio-renders-v1`; seeds 5 demo renders (`render-4821`..`4819`) in `demo`, empty `[]` in `supabase`; `addRender`/`updateRender` mutate client state only. | `GET /api/renders`, `GET /api/renders/[id]`, `POST /api/renders`, `GET /api/renders/[id]/url`; Supabase Realtime subscription + `pg-boss` worker updating `renders` + `render_events` + `render_outputs`. |
| **Catalog & Scene Detail** (`/`, `/scenes/[slug]`) | `app/page.tsx`, `app/scenes/[slug]/page.tsx`, `lib/data.ts:47` | **mock now** | 48 scenes generated from hardcoded JS array; `VideoPlaceholder` renders CSS tint gradients; `/` pricing strip hardcodes `$9.99`/`$29.99`/`$49.99`. | `GET /api/scenes`, `GET /api/scenes/[slug]` (`scenes`, `scene_categories`, `scene_assets`, `scene_prices`) + public CDN preview MP4/WebP clips from `peach-scenes-public-{env}`. |
| **Preset Create** (`/create/[sceneId]`) | `app/create/[sceneId]/page.tsx:9-28`, `lib/pricing.ts:1-22` | **mock now** | Uses static `lib/data.ts` scene, client `quoteFor`, client `spend()`/`claimFreeTrial()`, creates `render-${Date.now()}` in `localStorage`. | `GET /api/quote` + `POST /api/renders` (idempotent, transactional `peach_holds` + `pg-boss` `render.orchestrate` enqueue + real R2 `photoIds`). |
| **Freeform Create** (`/create/freeform`) | `app/create/freeform/page.tsx:21-48` | **mock now** | String-template `enhance()` (`:30`); client `<video>` duration check (`:29`); client `spend()`, creates `render-${Date.now()}` locally. | `POST /api/prompts/enhance` (optional LLM/template), `/api/uploads/ref-video/presign` + `ffprobe` validation (`0.5–5.0 s`), server `freeformPlanLocked` + `freeformQuote` + `POST /api/renders`. |
| **Library** (`/library`) | `app/library/page.tsx:7-12` | **mock now** | Lists `useRenders()`; "Download" generates a client SVG poster (`downloadRenderPoster` `:11`); "Share" copies `/jobs/${id}` (no public share token). | `GET /api/renders` (cursor pagination & filters), signed `preview_720.mp4` / `clean_1080.mp4` playback/download URLs (`GET /api/renders/[id]/url`), `render_shares` if Phase 17/post-launch enables sharing. |
| **Job Detail** (`/jobs/[id]`) | `app/jobs/[id]/page.tsx:4-16` | **mock now** | `setInterval` ticks fake `rendering` → `ready`; "Unlock clean" calls client `u.unlockClean()`; email toggle is transient `useState`; `VideoPlaceholder` tint card instead of video player. | Realtime subscription + `GET /api/renders/[id]` (`renders`, `render_events`, `render_outputs`); `POST /api/renders/[id]/unlock` (transactional ledger spend → unlock clean R2 asset); `PATCH` `email_me_when_ready`. |
| **Peaches & Checkout** (`/peaches`) | `app/peaches/page.tsx:7-14` | **mock now** | Hardcoded `plans`/`packs` (`:12-13`), `CRYPTO_COINS` display list (`:7`), `starsForUsd` (`:8`), 1.5s `setTimeout` `"Secure checkout"` dialog, `"Taxes included..."`, client `peach-flash-expiry` & `peach-flash-claimed-${email}`. | `GET /api/me/peaches`, `POST /api/flash/claim` (`flash_campaigns` + `flash_claims`), `POST /api/checkout/crypto` (NOWPayments derived address + IPN webhook `/api/webhooks/nowpayments`), `POST /api/checkout/stars` (Telegram Bot API `createInvoiceLink` + webhook `successful_payment`), daily `ledger.expire` cron. |
| **Notifications Page & Popover** | `app/notifications/page.tsx:4-14`, `components/peach-ui.tsx` | **hybrid** | Reads `UserContext.notifications` (real `GET /api/me` rows in `supabase` mode, 3 seeds in `demo`). `markAllRead` only updates client state (`lib/user-context.tsx:322`). | `GET /api/notifications`, `POST /api/notifications/read`, transactional writes from `notify.send` worker + Resend email + Telegram Bot push. |
| **Operator Console** (`/admin`) | `app/admin/page.tsx:7-63` | **hybrid** | Middleware blocks non-operators with HTTP `403` in `supabase` mode; page UI itself reads mock data (`lib/data.ts`, `localStorage` `readEvents()`, hardcoded `'24,000'` revenue `:58`), and Approve/Reject/Restore mutate `RendersContext`. | `GET /api/admin/overview`, `/api/admin/renders` + `/moderate` + `/refund`, `/api/admin/scenes` CRUD, `/api/admin/users`, `/api/admin/audit-log` (every action recorded in `admin_audit_log`). |
| **Invite Page** (`/invite`) | `app/invite/page.tsx:12-23` | **mock now** | Hardcoded `ALEX100` code (`:23`) and 3 static mock friends (`:12`). | `GET /api/referrals`, `POST /api/referrals/apply` (`referrals` table, milestone reward `+200` on first paid/completed render). |
| **Support & Report** (`/support`, `/report`) | `app/support/page.tsx:8`, `app/report/page.tsx:5` | **mock now** | `/support` stores messages in `peach-support-messages` (`localStorage`) + displays `support@peachstudio.example`; `/report` returns hardcoded `'PS-48213'` locally. | `POST /api/support`, `POST /api/reports` (`support_tickets`, `reports` tables + Resend confirmation & ops alert email). |
| **Growth Overlays & Telemetry** | `components/growth-overlays.tsx:29-86`, `lib/analytics.ts:5-27`, `lib/flags.ts:1-9` | **mock/hybrid** | `AgeGate` persists `age_confirmed_at` via `/api/me` in `supabase` mode + `localStorage`; onboarding/install/announcement keys (`peach-visit-count`, `sessionStorage` `peach-session-counted`) are client cosmetic; `analytics.ts` stores up to `250` events in `localStorage`; `flags.ts` uses build-time booleans. | `POST /api/events` → `analytics_events` + consented PostHog SDK; `GET /api/flags` ← `feature_flags` table. Keep purely UI onboarding keys (`peach-welcome-complete`, `peach-language`, etc.) client-side (`§0.2`). |
| **Legal / FAQ Pages** (`/faq`, `/terms`, `/privacy`, `/safety`) | `app/faq/page.tsx`, `app/terms/page.tsx`, `app/privacy/page.tsx` | **mock copy** | Contains "in this demo" copy (payments not processed, photos not uploaded, deletion not built). | Final production legal copy matching R2/RunPod/Supabase/Resend/NOWPayments/Telegram Stars retention & 2257/18+ compliance. |

---

## 4. Phase-by-Phase Execution Plan (Phases 0–17 & Appendix F)

Checklist effort estimates follow `BACKEND-CHECKLIST.md` (`1 week = 5 working days`).

### Phase 0 — Foundation & Repo Hygiene (`9/12` — 3 open · Effort: 2.5–5 d)
- **Goal:** Repo that can safely grow a backend: strict types, tests, CI, env contract, and UI audit fixes folded in.
- **Dependencies:** GitLab repo settings (`main` branch protection & preview runner); Sentry DSN when created.
- **Ownership:** Agent (`test:e2e`, `knip`, Sentry SDK wiring, README cleanup) · Owner (GitLab branch protection & CI variables, Sentry org).
- **Ordered next actions:** (1) Wire `test:e2e` script to `.qa/run-qa.js` in `package.json` and add CI step; (2) Run dead-code sweep (`knip`/`ts-prune`); (3) Configure GitLab branch protection + MR preview deploy + `@sentry/nextjs` web skeleton; (4) Decide `npm` vs `pnpm` in checklist (repo standardises on `npm@11.21.3`).
- **Live acceptance test:** Open a dummy MR to `main` → GitLab CI runs `npm ci && npm run typecheck && npm run lint && npm test && npm run build && npm run test:e2e` green + deploys preview; deliberate thrown route error appears in Sentry test project. Log: `.qa/phase-0/ci-sentry.log`.

### Phase 1 — Database & Data Model (`46/49` — 3 open · Effort: 5 d)
- **Goal:** Complete Postgres schema on Supabase with RLS, indexes, migrations, and seed data matching the prototype.
- **Dependencies:** Owner Supabase project (`peach-staging`, later `peach-prod`) + `DATABASE_URL`.
- **Ownership:** Owner (create Supabase project, supply `DATABASE_URL`) · Agent (`db:push` `0001_init.sql`, fix `render_inputs` Trio constraint in `0002_*.sql`, wire `supabase gen types`, create Playwright fixture user `alex@example.com`).
- **Ordered next actions:** (1) Push `0001_init.sql` to `peach-staging`; (2) Author `0002_phase_fixes.sql` (`render_inputs.role in ('reference_1','reference_2','reference_3')` + ledger anonymisation vs `on delete cascade` resolution); (3) Run `npm run db:seed` (catalog only on prod, `--demo` on staging); (4) Create deterministic `alex@example.com` fixture via Admin API; (5) Generate `lib/db/types.ts` via `npx supabase gen types typescript`.
- **Live acceptance test:** `npx supabase db reset` / push + `npm run db:seed -- --demo` populates 48 scenes & demo user; anon-client cross-user read query on `renders`/`photos`/`peach_ledger` returns `0` rows; service role reads both users; `\d+ public.*` shows all 22 tables, 12 `CHECK`/unique constraints, and indexes. Log: `.qa/phase-1/db-verify.log`.

### Phase 2 — Auth, Accounts & Route Protection (`10/15` — 5 open · Effort: 5 d)
- **Goal:** Real accounts with real sessions; signed-out visitors browse; signed-in users see only own data; operators reach `/admin`.
- **Dependencies:** Phase 1 Supabase live DB; Google Cloud OAuth credentials; Telegram bot (`BotFather`); Resend (for transactional auth email later, or Supabase built-in SMTP first).
- **Ownership:** Owner (Supabase Auth URLs/OTP template, Google OAuth ID/secret, BotFather `/setdomain`) · Agent (`.qa/track-b-smoke.js`, bug fixes, finish `DELETE /api/me` R2 hook in Phase 3 & email in Phase 10).
- **Ordered next actions:** (1) Populate `.env.local` with 4 Supabase vars + `NEXT_PUBLIC_APP_URL`; (2) Restart dev server & verify `GET /api/me` returns `401` and `/library` returns `307` → `/signin?next=%2Flibrary`; (3) Execute `.qa/track-b-smoke.js` (trigger `profiles` insert, OTP/magiclink session persistence across reload, empty library for new user, RLS cross-user isolation, `/admin` `403` for `user` vs `200` for `operator`, `PATCH /api/me` immutability for `role`/`plan`/`peaches`, `GET /api/me/export`, `DELETE /api/me` cascade); (4) Owner manually verifies live inbox 6-digit OTP, Google consent redirect, and Telegram `/start <token>`.
- **Live acceptance test:** Smoke log `.qa/logs/18-track-b-smoke.log` passes all assertions + owner confirms 1 real inbox OTP + Google login + Telegram connect + screenshots in `.qa/phase-2/`.

### Phase 3 — Storage, Uploads & Photo Pipeline (`0/19` · Effort: 5 d)
- **Goal:** Real photo & ref-video uploads to R2 with server validation, face detection, thumbnails, and signed playback.
- **Dependencies:** Phase 2 Auth live; Cloudflare R2 3 buckets + tokens + CORS; Phase 7 `pg-boss` worker (or inline sharp/ONNX fast-path + async job).
- **Ownership:** Owner (Cloudflare card verification, R2 buckets/tokens/CDN domain) · Agent (`lib/storage/r2.ts`, `/api/photos/*`, `/api/uploads/ref-video/presign`, `photo.process` & ref-video `ffprobe` validation, real `/public/samples/`, wire R2 delete into `DELETE /api/me`, `scripts/upload-scene-assets.ts`).
- **Ordered next actions:** (1) Track A: implement `lib/storage/r2.ts`, `/api/photos/{presign,[id]/finalize,[id]/url,[id]/consent,[id]}`, `POST /api/uploads/ref-video/presign`, `sharp` EXIF-strip/WebP/thumb + InsightFace/ONNX `face_count/face_box` handler, update `DELETE /api/me` to delete prefixes, replace fake sample Blob in `components/photo-picker.tsx:28-29`; (2) Track B: configure R2 CORS & lifecycle 1-day multipart abort; run live upload/face-reject/URL-expiry/403 cross-user test.
- **Live acceptance test:** Upload real JPEG via `PhotoPicker` → R2 object stored, `sharp` WebP + 256 px thumb created, `face_count=1` shown cleanly; upload group photo → `rejected (multiple_faces)`; upload `10 s` MP4 ref video → HTTP `400/422` from `ffprobe`; signed URL expires after TTL; User B requesting User A's `/api/photos/:id/url` gets HTTP `403`. Save logs/shots in `.qa/phase-3/`.

### Phase 4 — Peaches Ledger & Pricing Engine (`0/28` · Effort: 5 d)
- **Goal:** Integer server-priced Peaches ledger with holds, captures, refunds, FIFO expiring lots, and monthly allowances.
- **Dependencies:** Phase 1 Postgres (`peach_ledger`, `peach_lots`, `peach_holds`, `peach_balances`, `flash_campaigns`, `flash_claims`); zero external paid API keys required for core engine!
- **Ownership:** Agent (`lib/server/ledger.ts`, `lib/server/catalog.ts`, `GET /api/quote`, `GET /api/me/peaches`, `POST /api/flash/claim`, `ledger.expire` & `reconcile.daily` crons, PGLite concurrency tests) · Owner (confirm ADR 0007 expiry & flash amount in Appendix F).
- **Ordered next actions:** (1) Build transactional `lib/server/ledger.ts` using `pg_advisory_xact_lock` + FIFO consumption by `(expires_at nulls last, created_at)`, `holdForRender`, `captureHold`, `releaseHoldAndRefund`, `grant*`; (2) Expose `GET /api/quote`, `GET /api/me/peaches`, `POST /api/flash/claim`; (3) Unit-test every branch of `lib/pricing.ts` + PGLite `50`-concurrent-spend race test + `peach_balances` reconciliation check; (4) Verify live against Supabase Postgres.
- **Live acceptance test:** User with `1,260` Peaches starts `400`-Peach render → `/api/me/peaches` shows `860` + `1` open hold; simulated failure releases hold and returns `1,260` (`render_refund` row); `50` parallel `holdForRender` calls leave `balance >= 0` with zero overdrafts; `ledger.expire` drops expired flash lot at `expires_at`. Save logs in `.qa/phase-4/`.

### Phase 5 — Scenes Backend & Catalog API (`0/9` · Effort: 2.5 d)
- **Goal:** 48 scenes & future recipes live in Postgres with versioned workflows and CDN media.
- **Dependencies:** Phase 1 `scenes`/`scene_*` tables; Phase 3 `peach-scenes-public-*` R2 CDN for real MP4 previews (Track A API routes need zero keys).
- **Ownership:** Agent (`GET /api/scenes`, `GET /api/scenes/[slug]`, admin CRUD `/api/admin/scenes*`, `scripts/upload-scene-assets.ts`, SSR/client switch off `lib/data.ts`) · Owner (approve generated/recorded hero preview clips for the 48 scenes).
- **Ordered next actions:** (1) Implement `GET /api/scenes` (filters/sort/pagination/ETag) & `GET /api/scenes/[slug]` (with `404` on unpublished/missing); (2) Wire `/` & `/scenes/[slug]` & `/create/[sceneId]` to DB catalog; (3) Upload real poster/preview assets to `peach-scenes-public-*` when Phase 3 + Phase 8 hero renders exist.
- **Live acceptance test:** Admin `POST /api/admin/scenes` publishes scene → appears on `/` & `/scenes/[slug]` with HTTP `200` poster & MP4 preview URLs from CDN; archiving removes it; unknown slug returns HTTP `404`. Save `.qa/phase-5/`.

### Phase 6 — Payments: Telegram Stars + Crypto (`0/28` · Effort: 5 d)
- **Goal:** Real Stars & non-custodial crypto payments granting entitlements idempotently with zero card processors.
- **Dependencies:** Phase 4 ledger grants; Telegram Bot token (`BotFather`); NOWPayments account + API key + IPN secret + 3 payout addresses (`USDT-TRC20`, `USDC-ERC20`, `ETH`); local tunnel (`cloudflared` / ngrok) for localhost webhooks; Domain if deploying webhook publicly.
- **Ownership:** Owner (Telegram Bot, Fragment/TON payout wallet, NOWPayments KYB/payout setup, confirm exact Stars SKUs in Appendix F) · Agent (payment adapters, `/api/checkout/{stars,crypto}`, `/api/webhooks/{telegram-stars,nowpayments}`, order status polling, subscription expiry cron, unit & live tests).
- **Ordered next actions:** (1) Build provider adapters & `orders` state machine (`pending → confirming → paid | partial | expired | refunded | failed`) + raw `payment_events` logging + HMAC-SHA512 / secret-token verification; (2) Wire `/peaches` modal to create real Stars `createInvoiceLink` / NOWPayments invoice, poll `/api/orders/[id]`, remove demo timeout/copy; (3) Test Telegram Stars in BotFather test mode / small real pack + NOWPayments sandbox & micro real tx + expired/partial/duplicate IPN replay.
- **Live acceptance test:** Small real Telegram Stars pack & small real NOWPayments tx credit Peaches **exactly once** (duplicate webhook replay is a no-op); `waiting` IPN leaves order `pending`/`confirming` without crediting; expired plan pass downgrades `profiles.plan` → `free` and expires allowance lot; zero card code anywhere. Save logs/receipts in `.qa/phase-6/`.

### Phase 7 — Render Job System & Queue (`0/30` · Effort: 5 d)
- **Goal:** Durable `pg-boss` job orchestrator replacing `/jobs/[id]` `setInterval` simulation.
- **Dependencies:** Phase 3 (photo inputs in R2), Phase 4 (transactional ledger hold/refund in `POST /api/renders`), always-on Node worker container (Railway Hobby `$5/mo` in Track B; local Node process in Track A).
- **Ownership:** Agent (`worker/` Node orchestrator with `pg-boss`, `POST /api/renders`, `GET /api/renders`, `GET /api/renders/[id]`, `POST /api/renders/[id]/{unlock,cancel,retry}`, `render.reaper` cron, Supabase Realtime/SSE progress) · Owner (Railway worker service setup for staging).
- **Ordered next actions:** (1) Build transactional `POST /api/renders` (validate plan/ownership/consent/photo ready/18+, `peach_holds`, enqueue `render.orchestrate` with Pro priority > Studio > Starter/free, handle free trial once via `free_trial_used`); (2) Build `pg-boss` consumer & stage transitions (`queued → preprocessing → rendering → postprocessing → moderating → ready | failed | blocked | canceled`) emitting `render_events`; (3) Implement reaper (fails stuck `rendering` > threshold → auto-refund) & clean unlock `POST /api/renders/[id]/unlock`; (4) Run with `MockProvider` first.
- **Live acceptance test:** Create render via UI → returns id immediately, progress advances across two browsers simultaneously; `SIGKILL` worker mid-render → reaper/retry recovers cleanly without double charge or lost refund; cancelling early refunds cleanly. Save `.qa/phase-7/`.

### Phase 8 — Video Processing Pipeline (`4/56` — 52 open · Effort: 12.5–15 d)
- **Goal:** Provider-agnostic ComfyUI/RunPod + fallback pipeline outputting compliant MP4/stills across 480p/720p/1080p, 5–30s, watermarked + clean master, with `provider_cost_usd` & quality checks.
- **Dependencies:** RunPod account + API key + `100 GB` network volume + card/crypto funding; HuggingFace token (`FX-FeiHou/wan2.2-Remix`, `Comfy-Org`, `NSFW-API`, `InstantX`, `SG161222`); `SpicyAPI` fallback key; `Phase 7` worker. **Per Appendix E, start RunPod image + bake-off immediately in parallel!**
- **Ownership:** Owner (RunPod funding, HF account, SpicyAPI account, bake-off visual acceptance & commercial license check on InsightFace/CodeFormer/Remix — see `QUALITY-BAR.md`) · Agent (fix the 6 workflow/manifest bugs found in repo, push Docker image, run bake-off & automated `ffprobe`/ArcFace quality gates, implement ffmpeg post-processing + watermark + H.264 faststart + fallback routing).
- **Ordered next actions:** (1) Track A: fix broken `worker/workflows/*.json` sockets (`ApplyInstantID`, `WanAnimateToVideo`, `codeformer-v0.1.0.pth`, `RIFE` int multiplier, Trio refs, `pix_fmt yuv420p`, batch frame chunking) & verify Wan dimension `mod 16`; (2) Track B: build RunPod worker Docker image, populate `100 GB` network volume, run 5-photo × 6-scene bake-off on RTX 4090 / A40 / L40S; (3) Wire ffmpeg post (`watermark_preview` 720p, Real-ESRGAN 1080p clean, RIFE/fps, optional audio mix); (4) Integrate `SpicyAPI` fallback adapter.
- **Live acceptance test:** End-to-end UI renders — (a) `8 s` Solo `scene_video`, (b) `15 s` Duo Studio `scene_video`, (c) `12 s` Freeform with `refVideo`, (d) `photo_still` — produce Chrome/Safari-playable `H.264 yuv420p +faststart` MP4/PNG in R2, watermarked 720p preview works, `200`/`400` Peach unlock releases clean 1080p, forced worker crash auto-refunds, `provider_cost_usd` & ArcFace score recorded in DB. Save golden clips & `.qa/phase-8/`.

### Phase 9 — Moderation, Safety & Consent (`0/12` · Effort: 5 d)
- **Goal:** Policy gating before `ready`, consent/18+ auditability, and working `blocked → approve / reject+refund` operator loop.
- **Dependencies:** Phase 7 worker & Phase 8 post-processing; self-hosted classifier/age-estimator weights or API key; `/admin` Moderation API.
- **Ownership:** Owner (confirm policy thresholds, 2257/minor-safety counsel & appeal workflow) · Agent (pre-upload/output classifier hooks, `moderation_reviews` persistence, `/api/admin/renders/[id]/moderate`, `/api/reports` & `/api/support`).
- **Ordered next actions:** (1) Implement `moderating` pipeline stage calling classifier (`MODERATION_NSFW_THRESHOLD_*`) + minor-risk check + celebrity guard; (2) Route borderline/failed outputs to `blocked` (`moderation_reviews` `pending`) instead of auto-exposing; (3) Wire `/admin` Moderation Approve (`ready`) / Reject (`failed` + `releaseHoldAndRefund`); (4) Wire `/support` and `/report` to DB.
- **Live acceptance test:** Deliberately trigger blocked threshold → render enters `blocked` in user UI and appears in `/admin` Moderation; operator Rejects → user gets refund & notification; another blocked item Approved → becomes `ready`; `/report` submits real ticket persisted in `reports`. Save `.qa/phase-9/`.

### Phase 10 — Notifications & Messaging (`0/10` · Effort: 2.5–5 d)
- **Goal:** Reliable event delivery across in-app notifications, Resend email, and linked Telegram bot.
- **Dependencies:** Resend API key + verified sending domain DNS (`SPF`/`DKIM`/`DMARC`); Telegram Bot token + webhook; Phase 7 `pg-boss` `notify.send` queue.
- **Ownership:** Owner (buy/configure domain DNS + Resend account) · Agent (`notify.send` worker, React Email / HTML templates, Resend webhook bounce handler, Realtime in-app toast/bell sync, respect `profiles.notification_prefs` & per-render `email_me_when_ready`).
- **Ordered next actions:** (1) Build transactional templates (OTP/welcome, render ready/failed/blocked, Peaches receipt, renewal/expiry, support reply); (2) Dispatch via `notify.send` idempotently; (3) Verify opt-out (`email_me_when_ready=false` suppresses email while keeping in-app/Telegram receipt).
- **Live acceptance test:** Close browser during render → finish creates row in `notifications`, delivers real email via Resend (visible in Resend Logs 200), pushes Telegram Bot message if linked; toggling email pref stops next email. Save `.qa/phase-10/`.

### Phase 11 — Frontend Integration (`0/23` · Effort: Interleaved with Phases 4–10)
- **Goal:** Zero `localStorage` business state remains; every route reads and writes live backend APIs.
- **Dependencies:** Phases 3–10 APIs as each route migrates.
- **Ownership:** Agent (migrate all pages listed in §3 Reality Matrix, replace `<VideoPlaceholder>` tint cards with `<video>`/`<img>`, enforce optimistic UI + real SSE/Realtime updates, delete demo seeds/strings from prod path).
- **Ordered next actions:** Wire `/account` photos (Phase 3) → `/peaches` ledger & checkout (Phases 4 & 6) → `/`, `/scenes/[slug]`, `/create/*` (Phases 4, 5, 7) → `/library`, `/jobs/[id]` (Phases 7, 8) → `/admin`, `/notifications`, `/invite`, `/support`, `/report` (Phases 9, 10, 12).
- **Live acceptance test:** Wipe `localStorage` & open two different browsers logged into the same account → both show identical balance, saved photos, library renders, progress, and notifications; grep for `"123456"` / `"demo"` / `"ALEX100"` in `app/` returns only explicit gated dev text (zero in prod). Save `.qa/phase-11/`.

### Phase 12 — Admin Console, Analytics & Operator Tooling (`0/12` · Effort: 5 d)
- **Goal:** Operators run moderation, refunds, scenes, feature flags, and ledger reconciliation without touching SQL.
- **Dependencies:** Phases 4, 5, 6, 8, 9 DB tables; PostHog project key; Phase 2 `/admin` role guard.
- **Ownership:** Agent (admin APIs under `/api/admin/*` writing `admin_audit_log`, `/api/events` + consented PostHog client, `/api/flags`, live SQL margin/cost/reconciliation queries) · Owner (create PostHog project, designate launch operator emails).
- **Ordered next actions:** (1) Ship `/api/events` & `/api/flags` first (no PostHog key required for DB storage); (2) Build `/api/admin/{overview,renders,scenes,users,payments,audit-log}`; (3) Replace `/admin` mock panels (`24,000`, `localStorage` events) with live tables, CSV export, and user/ledger inspection.
- **Live acceptance test:** Operator locates a failed render on `/admin`, inspects `render_events`, issues admin refund/grant → Peaches balance updates, `admin_audit_log` records actor + metadata, KPI numbers match SQL aggregate query. Save `.qa/phase-12/`.

### Phase 13 — Security, Privacy & Compliance (`0/24` · Effort: 5 d)
- **Goal:** Protect uploaded intimate photos and outputs to production security & legal standards.
- **Dependencies:** Phases 2–12 routes, legal review by owner.
- **Ownership:** Owner (review `/terms`, `/privacy`, `/safety`, 18+ age-verification depth, merchant descriptor, data residency region EU vs US) · Agent (strict CSP + security headers in `next.config.mjs`, log redaction filter, rate-limit Redis/DB store beyond in-memory Map, `docs/privacy/data-map.md`, `DELETE /api/me` R2 + accounting verification).
- **Ordered next actions:** (1) Lock CSP (zero violations on all routes), HSTS, `X-Frame-Options`, `Referrer-Policy`; (2) Move in-memory `lib/server/rate-limit.ts` to Upstash Redis or Postgres table so serverless instances share limits; (3) Rewrite `/terms`, `/privacy`, `/safety`, `/faq` for real processors & adult 18+/consent rules; (4) Cross-user & signature penetration suite on staging.
- **Live acceptance test:** Automated cross-user IDOR probe across all `/api/*` routes returns 0 leaks (`403`/`404`); signed URLs expire; CSP report-only → enforce logs 0 violations; account deletion deletes DB rows + R2 prefixes within job completion. Save `.qa/phase-13/`.

### Phase 14 — Observability, Reliability & Ops (`0/11` · Effort: 2.5–5 d)
- **Goal:** Detect failures (stuck jobs, webhook backlog, GPU overspend, DB issues) before users report them and rehearse recovery. *(Goal paraphrased — `BACKEND-CHECKLIST.md:798` omitted `**Goal:**` line.)*
- **Dependencies:** Sentry account, log drain / Railway logs, uptime monitor, backup policy, Telegram/email alert target.
- **Ownership:** Owner (Sentry account, uptime webhook/Telegram alert channel) · Agent (`@sentry/nextjs` + Python Sentry SDK in `worker/`, `pino` JSON logging, `/api/health` checking DB + R2 + queue + NOWPayments + Telegram API, `docs/runbooks/*.md`, cron alerts for `reconcile.daily`).
- **Ordered next actions:** (1) Build `/api/health` & `/health` on worker; (2) Wire Sentry + `pino` requestId/renderId logs; (3) Author runbooks & rehearse DB PITR restore drill (`docs/runbooks/restore.md`).
- **Live acceptance test:** Kill worker, set an active render row `updated_at` past reaper threshold, send invalid NOWPayments/Telegram webhook → alerts fire to ops channel and reaper recovers job cleanly; DB restore drill passes. Save `.qa/phase-14/`.

### Phase 15 — Testing & QA (`0/24` · Effort: Continuous)
- **Goal:** Automated verification gates covering pricing, ledger concurrency, RLS, workflow contracts, webhook idempotency, UI audit, and staging load soak.
- **Dependencies:** Builds continuously alongside Phases 1–14.
- **Ownership:** Agent (expand Vitest PGLite integration suites, Playwright live E2E replacing demo login mocks, `.qa/` contrast/tap-target checks on API-backed UI, k6/autocannon concurrency scripts) · Owner (review soak/visual regression passes).
- **Ordered next actions:** (1) Add PGLite concurrency/expiry tests in Phase 4; (2) Add live Playwright staging suite (`npm run test:e2e`); (3) Run staging 20-user burst soak prior to Phase 17.
- **Live acceptance test:** Full CI + staging E2E passes against live staging DB/R2 with `0` console errors, `0` contrast failures, `0` non-footer `<44px` tap targets, and soak test `p95` error rate within budget. Save `.qa/phase-15/`.

### Phase 16 — Deployment & Environments (`0/14` · Effort: 2.5–5 d)
- **Goal:** Separate `dev` / `staging` / `prod` environments with automated staging deploys, manual prod promotion, custom domain TLS, and `<10 min` rollback.
- **Dependencies:** Domain name (`peach.studio` or chosen domain), chosen hosts (Vercel Pro + Railway Hobby, or Railway full-stack — see `OWNER-SETUP-CHECKLIST.md`), staging/prod Supabase & R2 & RunPod projects.
- **Ownership:** Owner (buy domain, DNS on Cloudflare, host billing, prod secret isolation) · Agent (`.gitlab-ci.yml` staging/prod jobs, env parity check, smoke script on deploy).
- **Ordered next actions:** (1) Provision staging web + worker + R2 + Supabase + RunPod; (2) Point custom domain DNS + SSL + Resend SPF/DKIM/DMARC; (3) Rehearse deploy + `<10 min` rollback before opening prod.
- **Live acceptance test:** Merge to `main` deploys staging automatically; manual trigger deploys prod; rollback drill restores previous release `< 10 min`; post-deploy smoke (`/api/health`, `/api/quote`, `/api/scenes`) returns HTTP `200`. Save `.qa/phase-16/`.

### Phase 17 — Launch Checklist & Post-Launch (`0/16` · Effort: 5 d)
- **Goal:** Verified commercial readiness, mobile cross-browser sign-off, beta cohort validation, and 72 h launch monitoring.
- **Dependencies:** Phases 0–16 passing + owner legal/merchant sign-off.
- **Ownership:** Owner (final QA on mobile iOS Safari / Android Chrome, legal/merchant sign-off, beta invites, launch go/no-go) · Agent (48-scene media check, Lighthouse >= 90 / LCP < 2.5 s check, zero-demo-copy CI check, beta monitoring scripts).
- **Ordered next actions:** (1) Verify all 48 (or launch subset) scene preview clips return CDN `200`; (2) Execute 1 small real Stars + 1 real crypto purchase + 1 render per capability + 1 refund + 1 block/approve/reject; (3) Lighthouse + iOS Safari / Android Chrome walkthrough; (4) Onboard 10–20 beta users and watch first 72 h metrics (`>= 95%` render success rate).
- **Live acceptance test:** Complete end-to-end real-money + real-GPU checklist item `BACKEND-CHECKLIST.md:885` verified on `prod`, Lighthouse >= 90 & LCP < 2.5 s recorded, 0 critical alerts across beta sign-off. Save `.qa/phase-17/`.

### Appendix F — Open Owner Decisions (`3/15` resolved, 12 open)

| Item (`BACKEND-CHECKLIST.md` Line) | Current Status | Recommendation to Unblock Engineering |
|---|---|---|
| Stack confirmation (`:1133`), Adult content + Wan 2.2 (`:1134`), Stars + NOWPayments coins (`:1138`) | `[x]` Decided (`2026-12-20`) | Locked. |
| Fallback GPU strategy (`:1134` open part) | `[ ]` Open | Lock **SpicyAPI** (`spicyapi.ai`) as adult fallback (`fal.ai` & `Replicate` prohibit explicit adult content in their AUPs — keep them SFW-only or drop them). LTX-2.5 stays optional self-hosted Phase 8 backup. |
| Target GPU spend ceiling per render (`:1135`) | `[ ]` Open | Set `<= $0.15` for `8 s 720p`, `<= $0.40` for `15 s Duo` on RTX 4090 / A40 so Starter (`$9.99 / 1,200` = `~$0.0083/Peach` -> `200` Peaches = `$1.67`) keeps `>85%` gross margin. *(Verify on bake-off.)* |
| Output format & audio (`:1136`) | `[ ]` Open | Launch with **9:16 portrait** only (matching `Hero` & mobile card ratios + `resolveDimensions`), subtle optional ffmpeg ambient bed (`audio` track optional on scene config). |
| Bake-off fixtures (`:1137`) | `[ ]` Open | Lock 5 consenting 21+ / synthetic model-released portraits × 6 listed scenes (*Soft focus*, *Last light*, *Velvet evening*, *Night bloom*, *Two of a kind*, *Electric heart*). **Do not use Unsplash/Pexels photos for NSFW renders** (prohibited by their licenses). |
| Exact Stars pricing, auto-renew & backup crypto gateway (`:1139`) | `[ ]` Open | Current `lib/stars-pricing.ts` charges `ceil(usd / 0.02)` (`~$0.02/Star` buyer price). Note **~35% Fragment spread** (`~$0.013/Star` creator payout, 21-day hold) leaves Starter `500 ★` paying ~$6.50 net -> raise Stars SKUs by ~30–40% OR treat Stars as convenience channel; start with manual crypto renewal + Telegram Stars renewal; **Cryptomus** or self-hosted BTCPay as post-launch backup. |
| Age verification depth (`:1140`) | `[ ]` Open | Self-declaration (`age_confirmed_at` + IP/timestamp audit trail) for v1, review regional ID/age-estimation mandates (e.g. UK Online Safety / US state laws) with counsel prior to geo-targeted ads. |
| Allowance rollover, annual discount, pack expiry (`:1141`) | `[ ]` Open | Already implemented in copy & `ADR 0007`: no monthly rollover, `20%` annual discount (`9.6x` monthly), top-up packs never expire (`BUG-26`). Tick once live. |
| Free trial (`:1142`), Launch languages (`:1144`), Share links (`:1143`) | `[ ]` Open | Keep 1 free 8s 720p preview (`free_trial_used`); launch all 4 existing UI languages (`en/es/de/fr`, note Bangla is post-launch per `0001_init.sql`); defer public `render_shares` links to post-launch for NSFW privacy (`BACKEND-CHECKLIST.md:1164`). |
| Operator list (`:1145`), Data residency (`:1146`), Support email (`:1147`) | `[ ]` Open | Lock Supabase/R2 **EU (Frankfurt/WEUR) or US East** closest to RunPod GPU region (reduces R2 ↔ RunPod transfer latency); pick support email on verified domain (`support@<domain>`). |

---

## 5. Dependency Graph, Parallel Track A / Track B Plan & Next 5 Tasks

```
[Phase 1 DB Push/Seed] ──► [Phase 2 Auth Track B] ──┬──► [Phase 3 R2 + Photo Pipeline] ──► [Phase 7 pg-boss Queue] ──► [Phase 9 Moderation]
         │                                          │                                               ▲                         │
         ├──► [Phase 4 Ledger (Track A READY NOW)] ─┼──► [Phase 6 Payments: Stars + NOWPayments] ──┘                         ▼
         │                                          │                                                                 [Phase 10 Notify + Phase 11 UI]
         └──► [Phase 5 Scenes Catalog (Track A READY NOW)] ─────────────────────────────────────────┐                         │
                                                                                                    ▼                         ▼
[Phase 8 Workflow Fixes (Track A READY NOW)] ──► [RunPod Volume + 5x6 Bake-off (START IN PARALLEL)] ┴──► [Phases 12-17 Admin/Sec/Obs/Deploy/Launch]
```

### Parallel Execution Lanes
- **Track B (Owner keys unlock):** Supabase creds (`Phase 1.1` + `Phase 2 Track B`) → R2 keys (`Phase 3 Track B`) → BotFather + NOWPayments (`Phase 6`) + RunPod + HF + SpicyAPI (`Phase 8` bake-off — start as early as Week 2 in parallel per Appendix E!).
- **Track A (Zero secrets required — engineer can execute while owner sets up accounts):** Phase 4 pure ledger engine + PGLite concurrency tests; Phase 5 `/api/scenes` + `/api/quote` + `/api/flags` + `/api/events`; Phase 8 workflow JSON bug fixes; Phase 0 `test:e2e` / `knip` hygiene.

### Recommended Next 5 Tasks (From HEAD `fba7e69`)

1. **Close Phase 1 Live Push & Phase 2 Track B Auth (`1–2 d`, waits only on 4 Supabase env vars)** — Push `0001_init.sql` (+ `0002_phase_fixes.sql` for `reference_3` & ledger deletion policy), seed DB, run `.qa/track-b-smoke.js`, verify live inbox OTP + Google OAuth.
2. **Build Phase 4 Peaches Ledger & Pricing Engine — Track A (`3–4 d`, starts immediately offline)** — Transactional `lib/server/ledger.ts` (advisory locks, FIFO expiry lots, holds, auto-refunds), `GET /api/quote`, `GET /api/me/peaches`, `POST /api/flash/claim`, PGLite `50`-concurrent-spend test suite + `lib/pricing.ts` full branch unit suite.
3. **Build Phase 5 Scenes Catalog, Flags & Events APIs — Track A (`2–3 d`, starts immediately offline)** — `GET /api/scenes`, `GET /api/scenes/[slug]` (`404`), `GET /api/flags`, `POST /api/events` (DB write alongside consent-gated analytics), wire `/` + `/scenes/[slug]` read queries behind feature/mode boundary.
4. **Build Phase 3 R2 Client & Photo/Ref-Video Pipeline (`4–5 d`, Track A immediate + Track B on R2 keys)** — `lib/storage/r2.ts`, `/api/photos/*`, `/api/uploads/ref-video/presign`, `sharp` + ONNX face detection, replace `'sample photo'` fake Blob in `components/photo-picker.tsx`, complete R2 prefix purge inside `DELETE /api/me`.
5. **Phase 8 Early De-Risk: Fix Workflow Templates Offline + RunPod Bake-off Setup (`3–5 d` Track A + RunPod boot)** — Fix the 6 concrete bugs in `worker/workflows/*.json` and `worker/manifest.json` (`QUALITY-BAR.md §5`), align dimensions to `mod 16`, then immediately boot RunPod 4090/A40 + `100 GB` network volume once RunPod & HF tokens exist so workflow issues never stall Sprint 3–4.

---

## 6. Audit Honesty Checks (Checklist vs Code Discrepancies)

### A. Items Ticked `[x]` Where the Repo Does Not Fully Match
1. **Package manager (`BACKEND-CHECKLIST.md:207 [x]`):** Claims `pnpm` standardised and `package-lock.json` deleted. Repo actually uses `"packageManager": "npm@11.21.3"` (`package.json:5`), commits `package-lock.json`, and runs `npm ci` in `.gitlab-ci.yml:17`. *(Action: keep `npm` and amend checklist text.)*
2. **`test:e2e` script & CI `e2e` job (`:209 [x]`, `:212 [x]`):** Neither `test:e2e` in `package.json:6-17` nor an `e2e` job in `.gitlab-ci.yml:1-44` exists yet. *(Untick `:209` / `:212` or add script first.)*
3. **Env contract validated at boot (`:210 [x]`):** Severe drift between `.env.example` (61 vars), `lib/env.ts` (misses **28** vars from `.env.example` including `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RUNPOD_ENDPOINT_*`, `SPICYAPI_KEY`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `SENTRY_DSN`, `STARS_PRICE_*`, `PHOTO_MAX_BYTES`), `worker/handler.py:34-37,65` (**5** vars absent from `.env.example`: `COMFY_URL`, `COMFY_TIMEOUT_SECONDS`, `COMFY_POLL_INTERVAL_SECONDS`, `COMFY_INPUT_SUBFOLDER`, `PEACH_HTTP_TIMEOUT_SECONDS`), and Appendix A (lists 9 deprecated/unused keys like `CRYPTOMUS_*`, `BTCPAY_*`, `SUPABASE_DB_URL` while missing `CRYPTO_PAYOUT_ADDRESS_*`). *(See exact drift table in `OWNER-SETUP-CHECKLIST.md`.)*
4. **Demo framing removed from `README.md` (`:216 [x]`):** `README.md:71-75` still documents the `"Alex"` / `123456` demo credentials.
5. **`seeded` flag for demo rows (`:305 [x]`):** `0001_init.sql` has no `seeded` column; instead `lib/db/seed.ts:100` uses `--demo` gating (`buildDemoSeedSql`). Works via script split, not a DB flag.
6. **Phase 2 `[x]` checkmarks (`:320-326, :328, :330-331` & `README.md:61 [x]`):** Verified in Track A (`73` mocked/PGLite Vitest unit tests), **not** live Track B yet. Also `:323` states `"admin APIs double-check role server-side"` while **zero** `/api/admin/*` route handlers exist yet, and `0001_init.sql:160` sets `peach_ledger.user_id ... on delete cascade`, so `DELETE /api/me`'s pre-delete ledger anonymisation is a no-op until a migration switches FK to `on delete set null` (`user_id` nullable) or an archive strategy (`BACKEND-CHECKLIST` asks to "anonymise ledger").
7. **Phase 8.3 workflow templates (`:589 [x]`):** `tests/providers/contract.test.ts` checks JSON/placeholder syntax, NOT real upstream ComfyUI node sockets/models; 6 bugs block live execution on first GPU boot (detailed in `QUALITY-BAR.md §5`).

### B. Items Currently `[ ]` Open That Are Already Done in Code
1. **`themeColor` (`:733 [ ]`) & Spanish `"Español"` mojibake (`:734 [ ]`):** Already `#9E2A3B` in `app/layout.tsx:26` & `public/manifest.webmanifest`, and UTF-8 `Español` in `lib/i18n.tsx` (completed in Fix Pass 1/2).
2. **`blocked` status view on `/jobs/[id]` & `render-4819` refund text (`:672 [ ]`):** Implemented in `app/jobs/[id]/page.tsx:16` & `lib/storage-sanitize.ts` (Fix Pass 1/2).
3. **`scenes.reference_count` `1 | 2 | 3` for Trio (`:256`, `:601 [ ]`):** Already `'1|2|3'` in `0001_init.sql:260` and `lib/data.ts:47` — **except** `0001_init.sql:435` still restricts `render_inputs.role in ('reference_1', 'reference_2')` without `'reference_3'`.
4. **`Telegram` / `Notification` / `AgeGate` partial Phase 2 items:** Server routes already written (`PHASE-2` Track A), pending Track B verification only.

### C. Open Items Executable Offline Right Now (Zero External Secrets Needed)
1. **Phase 4 full Track A:** `lib/server/ledger.ts` (holds, FIFO lots, concurrency tests on PGLite), `/api/quote`, `/api/me/peaches`, `/api/flash/claim`.
2. **Phase 5 Track A:** `/api/scenes`, `/api/scenes/[slug]`, `/api/flags`, `/api/events`.
3. **Migration `0002` draft:** Add `'reference_3'` to `render_inputs.role` and settle `peach_ledger` retention (`on delete set null`).
4. **Phase 8 workflow & dimension repair:** Fix `ApplyInstantID`, `WanAnimateToVideo`, `ReActorFaceSwap`, `RIFE VFI`, missing ControlNet node, Trio multi-photo refs, `pix_fmt yuv420p`, batch frame chunking, and `mod 16` latent dims in `lib/providers/types.ts`.
5. **Phase 0 / 13 / 15 offline polish:** Wire `test:e2e`, run `knip`, add CSP headers + `docs/privacy/data-map.md`, and complete `.env.example` / `lib/env.ts` parity.
