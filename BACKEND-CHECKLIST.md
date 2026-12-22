# Peach Studio — Backend, Database & Video Pipeline Build Checklist

**Next phase:** turn the frontend-only prototype into a production product — real auth, database, Peaches ledger, payments, storage, render queue, GPU video processors, moderation, notifications and operator tooling.

- **Project folder:** `peach-r6-ag/`
- **Companion docs:** `UI-UX-AUDIT.md` (UI fixes), `PALETTES.md` (colour tokens)
- **Current build:** Next.js 16.4.6 (App Router), React 19, Tailwind v4, Base UI / shadcn — 100% client-side, everything mocked in `localStorage`
- **Tick syntax:** `- [ ]` todo · `- [x]` done. Every phase ends with **DoD (Definition of Done)** — do not start the next phase until the DoD passes.

---

## এক নজরে (বাংলা সারাংশ)

এই ডকুমেন্টে ১৮টা ফেজ আছে। মূল কাজগুলো:

1. **Phase 0–2:** রিপো ফাউন্ডেশন, Supabase Postgres ডাটাবেজ + RLS, আর আসল Auth (Google, Telegram, email OTP)।
2. **Phase 3–6:** Cloudflare R2 স্টোরেজ + ফটো আপলোড/ফেস-চেক পাইপলাইন, Peaches লেজার (hold → capture → refund, expiry), Scene ক্যাটালগ DB-তে, আর Telegram Stars + crypto (NOWPayments) দিয়ে আসল পেমেন্ট/সাবস্ক্রিপশন (কোনো কার্ড/Stripe নয়)।
3. **Phase 7–9:** Render Job Queue + state machine, GPU ভিডিও পাইপলাইন (face detect → identity → image-to-video → face swap → upscale → watermark → transcode → moderation), আর safety/moderation।
4. **Phase 10–12:** নোটিফিকেশন (in-app, email, Telegram), ফ্রন্টএন্ডের সব `localStorage` context সরিয়ে আসল API-তে নেওয়া, আর Admin/Analytics backend।
5. **Phase 13–17:** Security/privacy/compliance, observability, testing, deployment, launch checklist।

**শুরুর আগে সিদ্ধান্ত নিতে হবে:** DB/Auth (Supabase recommended), Storage (Cloudflare R2), Queue, GPU provider (self-hosted Wan 2.2 on RunPod Serverless ComfyUI — adult কনটেন্টের জন্য recommended; adult-friendly API fallback), Payment (Telegram Stars + crypto — NOWPayments; কোনো কার্ড/Stripe নয়), Email (Resend)। বিস্তারিত §2-এ।

---

---

## Build progress

### 2026-12-21 — Live Track B: YuNet Face Detection, Phase 4 Ledger, Phase 5 Catalog + Phase 6 Payments (Track A)

- **Found & fixed real `postgres.js` double-encoding `jsonb` bug:** `sql.unsafe(text, params)` double-encoded `JSON.stringify(obj)` into JSON strings for `$N::jsonb` slots (`photos.face_box`, `peach_holds.lot_allocations`, `admin_audit_log.meta`, `analytics_events.props`). Changed all 6 casts to `($N::text)::jsonb` so both `postgres.js` and `PGLite` store real JSON objects/arrays.
- **YuNet live ONNX face detection:** installed `onnxruntime-node`, downloaded & SHA-256 verified `face_detection_yunet_2023mar.onnx` (MIT, `232,589 B`), implemented CHW BGR `[1,3,640,640]` inference + NMS in `lib/server/photo-process.ts`, added `serverExternalPackages: ['onnxruntime-node', 'sharp']` in `next.config.mjs`. Live R2 smoke (`.qa/logs/20-track-b-r2-smoke.log`): **16/16 PASS** (`faceStatus=ready, faceCount=1, faceScore=0.9555, faceBox={"h":412,"w":294,"x":232,"y":174}`). Offline test also verifies 0 faces on gradient.
- **Phase 2 smoke repeatability (`.qa/logs/20-track-b-smoke.log`, 19/19 PASS):** `.qa/track-b-smoke.js` now waits for `/library` client hydration (`No renders yet`), expects `r2PurgeDeferred=false` (live R2 purge), asserts `allTotal=48` and `trioTotal=3`, and handles Supabase's project-wide built-in SMTP quota (`over_email_send_rate_limit` → first send 429 "Please wait a minute...", second still rejected by our own in-memory cooldown 429 "Please wait 60 seconds...", `retryAfter=60`); `18-track-b-smoke.log` remains the clean `first=200 second=429 retryAfter=59` run. Runbook note added to `docs/setup/supabase.md` to raise **Authentication → Rate Limits → Emails per hour** (or attach Resend SMTP).
- **Phase 4 live Postgres verification (`.qa/logs/21-track-b-phase4.log`):** **12/12 PASS** via Supavisor transaction mode port `6543` (`prepare: false`) — note session mode `5432` caps at `pool_size: 15`. Verified grant/replay, `GET /api/me/peaches`, `POST /api/quote` (`6/6`), `GET /api/flash` + idempotent claim, `GET /api/referral`, hold/capture/release-after-capture/release-before-capture, `spendInstant` replay, `expireLots`, **50 concurrent holds** (`3` ok / `47` `INSUFFICIENT_PEACHES`, `reconcile ok: true`), and admin grant/refund (`403` user, `200` operator, `409` duplicate refund, `auditJsonb=object,object`, `holdJsonb=array`).
- **Phase 5 live DB verification (`.qa/logs/22-track-b-phase5.log`):** **7/7 PASS** — `48` live scenes, filter/sort/cursor parity (`POV` total `9`, `starterTotal=24`), `/api/scenes/soft-focus` `200`, unknown `404`, `6` flags, `POST /api/events` `201` (`propsJsonb=object`) + invalid `400`.
- **Phase 6 Track A (offline, keys pending):** `lib/server/payments/stars.ts`, `lib/server/payments/nowpayments.ts`, `app/api/checkout/{stars,crypto}/route.ts`, `app/api/webhooks/{telegram,nowpayments}/route.ts`, `tests/payments/payments.test.ts` (`5/5 PASS`).

### 2026-12-21 — Phase 2 Track B (Live Supabase) + Phase 8 Workflow Repairs + Phase 3 Storage & Photo Pipeline (Live R2)

- **Phase 2 Track B (live Supabase `txqqjfndmknzypltzsss.supabase.co`, `682674c`):** pushed `0001_init.sql` + `0002_phase4_and_trio_inputs.sql` via `scripts/db-push.ts` (`31` public tables, `0` without RLS, `on_auth_user_created` trigger, `36` RLS policies), seeded catalog (`13` categories, `48` scenes, `89` links, `6` flags), and passed `.qa/track-b-smoke.js` (`19/19 PASS`, `.qa/logs/18-track-b-smoke.log`). Owner runbook added at `docs/setup/supabase.md`.
- **Phase 8 offline de-risk (`bff5d57`):** repaired all upstream node/model/dimension bugs documented in `docs/plan/QUALITY-BAR.md` §5 (`WanAnimateToVideo` sockets, `ApplyInstantID` `insightface` + `ControlNetLoader`, `ReActorFaceSwap` `codeformer-v0.1.0.pth` + Trio `ref_image_2`/`ref_image_3`, `RIFE VFI` integer multiplier + `force_rate: 0`, `upscale_real_esrgan` chunking + `pix_fmt`/`crf` + GitHub Releases URL, `resolveDimensions` strictly `mod 16` + `resolveDeliveryDimensions`). Enforced in `tests/providers/contract.test.ts` (`21/21 PASS`).
- **Phase 3 Track A + Live R2 (`peach-uploads-dev`, `peach-renders-dev`, `peach-scenes-public-dev`):**
  - Built `lib/storage/r2.ts` (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`), `lib/server/photo-process.ts` (`sharp` EXIF-strip/sRGB/resize/WebP/256px thumb, OpenCV Zoo YuNet MIT face rules + typed `model_unavailable`, `ffprobe` ref-video check), `scripts/download-models.ts`, `lib/server/photos-api.ts`, and all 8 photo/ref-video API routes (`app/api/photos/**`, `app/api/uploads/ref-video/**`), wired live R2 purge into `DELETE /api/me` (`r2PurgeDeferred: false`), and replaced the fake sample photo Blob in `components/photo-picker.tsx` with `public/samples/sample-portrait.jpg`.
  - Offline tests: `tests/storage/r2.test.ts`, `tests/storage/photo-process.test.ts`, `tests/storage/photos-api.test.ts`. Live R2 + API smoke: `.qa/track-b-r2-smoke.js` (`16/16 PASS`, `.qa/logs/19-track-b-r2-smoke.log`).

### 2026-12-21 — Migration 0002 + Phase 4 Ledger & Pricing + Phase 5 Catalog/Flags/Events (Track A)

- Landed offline backend Track A slices with PGLite + mocked unit tests; **live Track B verification remains pending `.env.local` credentials** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`):
  - `supabase/migrations/0002_phase4_and_trio_inputs.sql` (`reference_3` Trio constraint on `render_inputs`, hold `lot_allocations` + `hold_idempotency_key` on `peach_holds`, refund lot source types, explicit ledger cascade retention note) + `docs/adr/0009-ledger-holds.md`.
  - Phase 4 Track A: `lib/server/ledger.ts`, `lib/server/catalog.ts`, `lib/server/peaches-api.ts`, `lib/supabase/api-auth.ts`, `lib/pricing.ts` (`hasPhoto` `+30`), `/api/quote`, `/api/me/peaches`, `/api/flash`, `/api/flash/claim`, `/api/referral`, `/api/admin/users/[id]/peaches`, `/api/admin/renders/[id]/refund` (all DB routes return `503` in demo mode; verified via PGLite concurrency/FIFO/expiry/reconciliation & quote-matrix tests).
  - Phase 5 Track A: `lib/scenes-query.ts`, `lib/server/catalog-api.ts`, `STUDIO_EVENTS`, `/api/scenes`, `/api/scenes/[slug]`, `/api/flags`, `/api/events`, seed-parity test (`48` scenes & category counts vs `lib/db/seed.ts`).
  - Env contract parity (`66` vars in `.env.example`, `lib/env.ts`, `Appendix A`, `tests/env-contract.test.ts`) + checklist honesty fixes.

### 2026-12-20 — Phase 0 + Phase 1 (schema) landed

| Item | Status | Evidence |
|---|---|---|
| Git repo, `.gitignore`, baseline commit | done | `main` branch, baseline commit before backend work |
| Package manager standardised on **npm** (pnpm lock removed) | done | `package.json` → `"packageManager": "npm@11.21.3"` |
| Strict build (`typescript.ignoreBuildErrors` removed) | done | `next.config.mjs`; `npm run build` green with strict `tsc` |
| Scripts: `typecheck`, `lint`, `test`, `db:generate`, `db:migrate`, `db:seed` | done | `package.json`, `eslint.config.mjs`, `vitest.config.mts`, `drizzle.config.ts` |
| Env contract | done | `.env.example`, `lib/env.ts` (zod, lazy server validation) |
| ADRs for all locked decisions | done | `docs/adr/0001` … `0008` |
| CI (typecheck → lint → test → build) | done | `.gitlab-ci.yml` |
| Database schema: 31 tables, indexes, constraints, triggers, 31 RLS-enabled tables, grants | done | `supabase/migrations/0001_init.sql` |
| Drizzle mirror + DB client | done | `lib/db/schema.ts`, `lib/db/client.ts` |
| Seed: 13 categories, 48 scenes, links, 6 flags, launch flash campaign + demo rows builder | done | `lib/db/seed.ts`, `scripts/seed.ts` |
| Migration/RLS/trigger/constraint tests on real Postgres (PGLite) | done | `tests/db/migrations.test.ts` — 8 tests |
| Pricing + catalog unit tests | done | `tests/pricing.test.ts`, `tests/scenes.test.ts` — 14 tests |
| Supabase projects created / migration pushed | **pending** | needs Supabase credentials → `supabase link && supabase db push` |
| GitLab: protect `main`, MR + preview deploy, Sentry skeleton | **pending** | repo settings / Phase 14 |
| UI/UX audit token pass (palette, contrast, nav, signed-out gates) | **done — Phase 0b (2026-12-21)** | `app/globals.css` (Velvet Rouge / Noir Champagne), `.shots/v2/audit-v2.json`: 0 contrast failures, 0 text < 12px across 15 routes × 2 viewports |

**Locked decisions (2026-12-20):** adult content → self-hosted **Wan 2.2 Remix v3 on RunPod Serverless** (primary) + adult-friendly API fallback · payments → **Telegram Stars + crypto only**, **NOWPayments derived-address (non-custodial)** with **USDT-TRC20, USDC (ERC-20), ETH** · free tier → **browse + one free 8 s trial render**, then packs/plans.

### 2026-12-21 — Phase 0b (UI/UX token pass) + Phase 8 prep (workflows + RunPod contract)

| Item | Status | Evidence |
|---|---|---|
| Velvet Rouge light `:root` + Noir Champagne `.dark` tokens | done | `app/globals.css` (exact blocks from `PALETTES.md`), `app/layout.tsx` (`themeColor: #9E2A3B`) |
| Hardcoded hex → semantic tokens (40× `#e88969`, `#ff8a65`, `#fff0e9`, `#b65f42`, …) | done | `app/**`, `components/**`; only decorative avatar tints remain in `lib/photos-context.tsx` |
| Dual-primary `bg-foreground` → `bg-primary` / outline buttons | done | no non-toast `bg-foreground` buttons left |
| Contrast re-audit (15 routes × desktop 1280×900 + mobile 390×844) | done | **0 failures** (was 119 desktop / 116 mobile on `/`), **0** text < 12px, 0 console errors — `.shots/v2/audit-v2.json`, `.shots/v2/*.png` |
| Tap targets ≥ 44px (header icons, nav, filters, tabs, chips, menu items) | done (partial) | `/` desktop 23/87 (was 53/89), mobile 24/97 (was 51/87); footer text links still < 44px |
| Signed-out gates on private routes | done | `components/sign-in-required.tsx` on `/library`, `/account`, `/peaches`, `/notifications` |
| Nav cleanup: duplicate mobile links, `/admin` out of customer nav/footer, duplicate FAQ | done | `components/peach-ui.tsx` |
| Truthful copy + payment methods: demo checkout, OTP hint, mock disclaimers; card fields removed | done | `app/peaches` (Crypto: USDT-TRC20 / USDC-ERC20 / ETH + Telegram Stars), `app/[auth]` (any 6-digit code), `app/report`, `app/support`, `app/admin` |
| Job status views: `blocked` ("on hold") + refund copy gated on `r.refunded` | done | `app/jobs/[id]/page.tsx`, `app/library/page.tsx` |
| Create flow: inline guidance, saved-photo default tab, proportional slider ticks, styled checkbox | done | `app/create/*`, `components/photo-picker.tsx` |
| Onboarding: first visit = AgeGate only, tour on visit 2, install banner after tour | done | `components/growth-overlays.tsx` |
| Phase 8 prep: provider contract, capabilities, routing table, Wan frame/dimension math | done | `lib/providers/types.ts`, `lib/providers/routing.ts`, `lib/providers/workflow.ts` |
| Phase 8 prep: ComfyUI API-format workflow templates + `manifest.json` | done | `worker/workflows/*.json`, `worker/manifest.json` |
| Phase 8 prep: RunPod serverless handler, Dockerfile, requirements, model paths | done | `worker/handler.py`, `worker/Dockerfile`, `worker/requirements.txt`, `worker/extra_model_paths.yaml`, `worker/README.md` |
| Phase 8 prep: contract tests (workflow JSON, placeholder parity, zod input, routing, frame math) | done | `tests/providers/contract.test.ts` |
| Validate workflow node class names + model filenames on a real ComfyUI boot | **pending** | needs RunPod endpoint + network volume (Phase 8.3) |

---

## 0. Where The Project Stands Today

### 0.1 What is mocked right now → what must become real

| Area | Current state (file) | Target in this phase |
|---|---|---|
| Auth | `app/[auth]/page.tsx` — any email + hard-coded OTP `123456`, Google/Telegram buttons are stubs, `signIn()` is local state | Supabase Auth: email OTP, Google OAuth, Telegram Login Widget, real sessions in httpOnly cookies |
| User & plan | `lib/user-context.tsx` — seeded "Alex", Starter, 1,260 Peaches, `localStorage` key `peach-studio-user-v1` | `profiles` + `subscriptions` tables, `/api/me` |
| Peaches ledger | Plain number in `localStorage`; `add()`/`spend()` mutate client state; `expiresAt` stored but never enforced | Server ledger with holds, capturable/refundable entries, expiry lots, monthly allowance |
| Renders | `lib/renders-context.tsx` — 5 seeded renders, `localStorage` `peach-studio-renders-v1`; progress faked with `setInterval` on `app/jobs/[id]/page.tsx` | `renders` table + queue + real GPU pipeline + real output files in R2 |
| Photos | `lib/photos-context.tsx` — 3 seeded tint circles, `localStorage` `peach-studio-photos-v1`; "upload" only stores filename, "Face detected" is fake | R2 upload (presigned), server-side face detection, thumbnails, real saved photos |
| Scenes | `lib/data.ts` — 48 scenes generated in code from a title list; `tint` gradients only, 48 placeholder cards | `scenes` + `scene_versions` + `scene_assets` tables; real preview clips/posters; admin CRUD/publish |
| Pricing | `lib/pricing.ts` (scene quote, clean unlock, freeform quote, plan lock) | Same rules as server source of truth (§4.3), exposed via `/api/quote`; client copy stays as pure shared module |
| Checkout | `app/peaches/page.tsx` — "SECURE DEMO CHECKOUT", fake 1.5s `setTimeout`, no payment | Telegram Stars invoices (bot/Mini App) + crypto invoices (NOWPayments) + webhooks |
| Flash bonus | `localStorage` `peach-flash-expiry`, `peach-flash-claimed-{email}` | `flash_campaigns` + `flash_claims` tables, server-side one-per-account |
| Notifications | `localStorage` `peach-studio-notifications-v1` | `notifications` table + realtime; email + Telegram delivery |
| Analytics | `lib/analytics.ts` — 250-event buffer in `localStorage`, Vercel Analytics only | Server events table + PostHog (or equivalent), same 16 event names, consent-gated |
| Admin | `app/admin/page.tsx` — local state only; refund/restore mutate `localStorage` | Role-protected `/admin` backed by real queries + admin APIs + audit log |
| Invite / Support / Report | `app/invite/page.tsx` (hard-coded `ALEX100`, 3 friends), `app/support/page.tsx` (local messages), `app/report/page.tsx` (local success, fake ref `PS-48213`) | `referrals`, `support_tickets`, `reports` tables + real IDs + email |
| Flags | `lib/flags.ts` — build-time constants | Server-side `feature_flags` table + `/api/flags` (or edge config) |
| Offline / PWA | `public/sw.js` — pass-through fetch, `public/manifest.webmanifest` exists | Real caching strategy + (optional) web push |
| Account deletion / export | `app/account/page.tsx` — UI only | Real cascade delete + R2 purge + cancel Stars sub / auto-renew + data export JSON |

### 0.2 `localStorage` keys to retire (replace with API/DB)

- [ ] `peach-studio-user-v1` (user, plan, peaches, ledger, notifications)
- [ ] `peach-studio-renders-v1` · `peach-studio-notifications-v1`
- [ ] `peach-studio-photos-v1` · `peach-account-removed-photos-v1`
- [ ] `peach-studio-analytics-v1`
- [ ] `peach-flash-expiry` · `peach-flash-claimed-{email}`
- [ ] `peach-telegram-connected` · `peach-account-preferences-v1`
- [ ] `peach-support-messages`
- [ ] Keep purely cosmetic/device keys client-side: `peach-age-confirmed` (mirror server-side), `peach-announcement-dismissed`, `peach-install-dismissed`, `peach-visit-count`, `peach-welcome-complete`, `peach-language`

### 0.3 Copy that must stop saying "demo / prototype"

- [ ] `app/peaches/page.tsx` — "SECURE DEMO CHECKOUT", "Mock checkout — no payment is processed."
- [ ] `app/[auth]/page.tsx` — "Use 123456 for this demo", "Telegram confirmation sent for this demo"
- [ ] `app/report/page.tsx` — "This prototype displays a local success state; reports are not sent to a server."
- [ ] `app/faq/page.tsx` — every "in this demo…" answer (photos not uploaded, Peaches demo balance, refunds illustrated, deletion not built)
- [ ] `app/terms/page.tsx` · `app/privacy/page.tsx` · `app/support/page.tsx` · `app/admin/page.tsx` ("Demo account", "Review the demo queue")
- [ ] `lib/user-context.tsx` menu item "Reset demo data" → dev-only or removed
- [ ] `README.md` demo notes section

---

## 1. Target Architecture

```
                              ┌─────────────────────────────────────────────┐
  Browser (Next.js 16 App Router, RSC + client islands)                     │
  ├─ auth session cookie (Supabase SSR)                                     │
  ├─ direct upload → R2 presigned PUT (photos, ref videos)                  │
  └─ Realtime / SSE subscribe to render progress                            │
                              │                                             │
                              ▼                                             │
  ┌──────────────────────────────────────────────────────────────────────┐  │
  │ Next.js server: Route Handlers (/api/*) + Server Actions             │  │
  │  • session middleware, RBAC        • quote + ledger service         │  │
  │  • render creation + Peach hold    • payment webhooks (raw body)    │  │
  │  • photo finalize + face detect    • Telegram webhook               │  │
  │  • admin APIs + audit log          • signed URL issuing             │  │
  └───────┬───────────────────────┬───────────────────┬──────────────────┘  │
          │                       │                   │                     │
          ▼                       ▼                   ▼                     │
  ┌───────────────┐      ┌─────────────────┐   ┌───────────────────────┐   │
  │ Supabase      │      │ Cloudflare R2   │   │ Stars / Crypto /      │   │
  │ Postgres +RLS │      │ uploads/ renders│   │ NOWPayments · Resend  │   │
  │ Auth/Realtime │      │ scene-assets    │   └───────────────────────┘   │
  └───────┬───────┘      └─────────────────┘                               │
          │  pg-boss (or QStash/Inngest) job queue + cron jobs            │
          ▼                                                               │
  ┌──────────────────────────────────────────────────────────────────────┐  │
  │ Orchestrator worker (Node/TS)                                        │  │
  │  claim job → preprocess → call provider → postprocess → moderate →   │  │
  │  upload → capture/refund Peach hold → notify → emit analytics        │  │
  └───────┬───────────────────────────────────┬──────────────────────────┘  │
          ▼                                   ▼                             │
  ┌───────────────────────────┐   ┌──────────────────────────────────┐     │
  │ RunPod Serverless (GPU)   │   │ ffmpeg / Python post-process     │     │
  │ ComfyUI + Wan 2.2 Remix   │   │ (RIFE, Real-ESRGAN, watermark,   │     │
  │ workflows per capability  │   │  H.264/AAC mux, poster, checks)  │     │
  └───────────────────────────┘   └──────────────────────────────────┘     │
          │ fallback / specialised capabilities                           │
          ▼                                                                │
  ┌──────────────────────────────────────────────────────────────────────┐  │
  │ Adult-friendly APIs (SpicyAPI, fal/Replicate uncensored, …) fallback │  │
  └──────────────────────────────────────────────────────────────────────┘  │
```

**Golden rules**

- [ ] The **server** is the only source of truth for prices, balances, plans, render state and entitlements. The client never sends a price or a Peach amount it expects to be charged.
- [ ] Every money/Peach mutation is **idempotent** (client key or provider event id) and written to an immutable ledger.
- [ ] Private media (photos, renders) is **never public**; access is always through short-lived signed URLs scoped to the owner.
- [ ] The pipeline keeps a **clean master** for every video; the watermarked 720p preview is derived from it. "Unlock clean 1080p" grants access to the clean master/upscaled export — it does not silently re-render a different video.
- [ ] Nothing in the UI waits on a GPU call inside an HTTP request. Render creation returns `202` + `renderId` immediately.

---

## 2. Decisions To Lock Before Coding

| # | Decision | Options | Recommendation | Why |
|---|---|---|---|---|
| D1 | Database + Auth | Supabase (Postgres + Auth + Realtime + Storage) · Neon + Auth.js · PlanetScale + Clerk | **Supabase** (already named in `README.md`) | Auth (Google + email OTP), RLS, Realtime and PITR backups in one place; no separate auth migration |
| D2 | ORM / migrations | Drizzle ORM + drizzle-kit · raw SQL via `supabase db push` · Prisma | **Drizzle** (typed SQL, plain SQL migrations) + Supabase generated types | Keeps pricing/ledger logic testable in TS; RLS policies in SQL migrations |
| D3 | Object storage | Cloudflare R2 · Supabase Storage · AWS S3 | **Cloudflare R2** (zero egress, already in `README.md`) | Video outputs are large and read repeatedly; egress costs matter |
| D4 | Job queue | **pg-boss** (Postgres) · Upstash QStash · Inngest · BullMQ + Redis | **pg-boss** to start (one less service, transactional enqueue with the render row); Inngest/QStash if serverless function time limits bite | Atomic `INSERT render + hold + enqueue`; cron for expiry/reconcile/reaper |
| D5 | GPU execution | **RunPod Serverless ComfyUI (self-hosted open weights)** · adult-friendly API (SpicyAPI / uncensored endpoints) · managed SFW APIs (Kling, Seedance, Veo) | **Self-hosted Wan 2.2 on RunPod Serverless (primary)** + adult-friendly API fallback behind one adapter interface | Hosted SFW APIs block/moderate adult content; open weights have no filter, lowest per-render cost, full control |
| D6 | Payments | **Telegram Stars** (inside Telegram) · **crypto** (NOWPayments / Cryptomus / BTCPay) · cards (Stripe / CCBill / SegPay) | **LOCKED 2026-12-20: Telegram Stars + crypto only — NO cards/Stripe.** NOWPayments in **derived-address (non-custodial) mode**; launch coins **USDT-TRC20, USDC (ERC-20), ETH**; Cryptomus/BTCPay as backup | Adult digital goods get rejected by card networks; Stars is mandatory for digital goods sold inside Telegram; crypto fees ~0.5–1 % with no adult restriction; derived addresses pay straight to our wallets (see ADR 0006) |
| D7 | Transactional email | **Resend** · Postmark · SES | **Resend** + React Email templates | Simple DX, good deliverability, works with Supabase SMTP |
| D8 | Product analytics | **PostHog** · Plausible · GA4 · self-hosted events table | **PostHog** (EU or US) + keep server `analytics_events` | Funnels/retention without building a BI tool; same 16 events as `lib/analytics.ts` |
| D9 | Face identity model | ReActor/InsightFace face-swap · PuLID · InstantID · Phantom (Wan) · Wan 2.2 Animate-2 (reference-video motion) · per-scene LoRA | **Wan 2.2 Remix v3 I2V + ReActor/InsightFace refinement (+ PuLID/Phantom if it wins the bake-off)**, locked per scene in `scene_versions` | Quality varies hugely per scene style; scene-level versioning makes results reproducible |
| D10 | Video model(s) | **Wan 2.2 Remix v3 / Wan 2.2 14B I2V — Apache 2.0, self-hosted** · LTX-2.5 (+ uncensored Gemma encoder) · hosted APIs (Kling, Seedance, Veo — SFW only) | **Wan 2.2 Remix v3 primary for adult I2V**; LTX-2.5 as audio-capable alternative; adult-friendly API as fallback; bake-off on 5 fixture photos × 6 scenes | Wan 2.2 is the one top family with a real NSFW Remix/LoRA ecosystem (Wan 2.5/2.7 are API-only, Wan 3.0 closed); Kling/Seedance/Veo moderate adult content out |
| D11 | Moderation model | NSFW image/video classifier + minor-age estimator + face/public-figure lookup | Self-hosted NSFW classifier in worker + face-similarity to public-figure set (optional) | Adult product needs a hard gate before "ready" |
| D12 | Deployment | Vercel (web) + RunPod (GPU) · Fly.io · self-hosted | **Vercel for Next.js, RunPod for GPU, Supabase + R2 managed** | Zero-ops for web; GPU scales to zero |
| D13 | Worker host | Separate long-running Node container (Fly/Railway/Render/VPS) vs Vercel cron + durable functions | **Separate container** running pg-boss + orchestrator + ffmpeg | Vercel function limits are hostile to 2–10 min orchestration and ffmpeg |

> **Owner action:** confirm D1, D5, D6, D10 before Phase 1 starts. Everything else can be revisited.

---

## 3. How To Use This Checklist

- Work top-to-bottom. Each phase lists **Goal**, **Tasks**, **Frontend touchpoints**, and **DoD**.
- A task is done only when its code is merged, tested (Phase 15 tests added as you go), and deployed to staging.
- When a requirement is ambiguous, write the decision into `docs/adr/NNN-title.md` and link it from the task.
- Keep the demo seeds (`seed data` in §1.6) available behind a script so staging and screenshots never break.
- Target calendar at the end: **12 weeks, 2-week sprints** (§Appendix E) — phases overlap where noted.
---

## Phase 0 — Foundation & Repo Hygiene (0.5–1 week)

**Goal:** a repo that can safely grow a backend: strict types, tests, CI, env contract and the UI audit fixes folded in.

- [x] Create a clean Git repository from `peach-r6-ag/` (not `peach-studio/`), `.gitignore` already covers `.next`, `node_modules`, `.shots` (verify; add `.env*.local`, `*.tsbuildinfo`)
- [x] Pick one package manager: standardise on **npm** (`"packageManager": "npm@11.21.3"` in `package.json`, `package-lock.json` committed, `.gitlab-ci.yml` runs `npm ci`)
- [x] `next.config.mjs`: remove `typescript.ignoreBuildErrors: true`; fix every type error it was hiding
- [ ] Add scripts: `typecheck` (`tsc --noEmit`), `lint` (ESLint `next/core-web-vitals` + `@typescript-eslint`), `test` (Vitest), `test:e2e` (Playwright), `db:generate`, `db:migrate`, `db:seed` — *Phase 15 (`typecheck`, `lint`, `test`, `db:generate`, `db:migrate`, `db:seed` present; `test:e2e` deferred to Phase 15)*
- [x] Add `.env.example` (see Appendix A) and validate env at boot with `zod` (`lib/env.ts`, parity-tested in `tests/env-contract.test.ts`)
- [x] Add `docs/adr/0001-...` for each decision in §2 (one file per decision)
- [ ] CI pipeline (GitLab `.gitlab-ci.yml` — repo is `confirmx-group/peach-studio`): install → typecheck → lint → unit test → build → e2e (on MR/preview) — *Phase 15 (`npm ci`, `typecheck`, `lint`, `test`, `build` green; `e2e` job deferred to Phase 15)*
- [ ] Branches: `main` protected, MR required, preview deploy per MR
- [ ] Error monitoring skeleton: `@sentry/nextjs` initialised for web (worker added in Phase 14)
- [x] Resolve the UI/UX audit before backend wiring (or in a parallel branch): `UI-UX-AUDIT.md` Top 5 — token pass from `PALETTES.md`, signed-in/out gating, duplicate mobile nav, `/admin` removed from customer footer, `render-4819` refund copy, `blocked` status view on `/jobs/[id]`, slider tick math
- [x] Update `README.md`: setup, env, scripts, architecture link, demo credentials moved under `Demo mode (no Supabase env)` heading
- [ ] Optional but recommended: `knip` or `ts-prune` to remove dead exports before adding more code

**DoD:** fresh clone → `npm ci && npm run typecheck && npm run lint && npm test && npm run build` passes; CI green; no `ignoreBuildErrors`; no `any` introduced.

---

## Phase 1 — Database & Data Model (1 week)

**Goal:** the complete Postgres schema on Supabase, with RLS, indexes, migrations and seed data that matches the current prototype.

### 1.1 Project setup

- [x] Create Supabase projects: `peach-staging` (`txqqjfndmknzypltzsss.supabase.co`, pushed `0001_init.sql` + `0002_phase4_and_trio_inputs.sql` via `scripts/db-push.ts` & seeded `13` categories / `48` scenes / `89` links / `6` flags on `2026-12-21`; `peach-prod` provisioned in Phase 16)
- [x] Install `@supabase/supabase-js`, `@supabase/ssr`, `drizzle-orm`, `drizzle-kit`, `postgres` (plus `server-only`; `package.json`, `lib/supabase/{client,server,admin,route,mode}.ts`)
- [x] Migrations live in `supabase/migrations/` (SQL) — never edit a pushed migration
- [ ] `supabase gen types typescript` wired into `db:generate`; DB types imported from `lib/db/types.ts`
- [x] Conventions: `snake_case` tables/columns, `uuid` PKs (`gen_random_uuid()`), `timestamptz` everywhere (`created_at default now()`), `text` + `CHECK` constraints instead of Postgres enums for evolving statuses, `updated_at` trigger
- [x] Every user-owned table has `user_id uuid references auth.users(id) on delete cascade` and an RLS policy `user_id = auth.uid()`; service-role key only on the server

### 1.2 Core tables

**Identity & billing**

- [x] `profiles` — `id (=auth.users.id)`, `display_name`, `email`, `locale` (en/es/de/fr), `role` (`user|operator|admin`), `plan` (`starter|studio|pro`), `plan_status`, `free_trial_used boolean default false`, `age_confirmed_at timestamptz`, `terms_version`, `privacy_version`, `telegram_user_id`, `telegram_username`, `telegram_link_token`, `notification_prefs jsonb` (marketing / product / email), `created_at`, `updated_at`, `deleted_at`
- [x] `subscriptions` — `id`, `user_id`, `provider` (`telegram_stars|crypto|manual`), `provider_customer_id`, `provider_subscription_id unique`, `plan`, `billing_interval` (`monthly|annual`), `status` (`pending|active|past_due|expired|canceled`), `current_period_start`, `current_period_end`, `cancel_at_period_end`, `created_at`, `updated_at`
- [x] `orders` — `id`, `user_id`, `provider` (`telegram_stars|nowpayments|cryptomus|btcpay|manual`), `provider_invoice_id`, `provider_payment_id`, `kind` (`plan|pack`), `sku` (`starter|studio|pro|pack_500|pack_1200|pack_3000`), `pay_currency`, `pay_amount`, `amount_usd_cents`, `status` (`pending|confirming|paid|partial|expired|refunded|failed`), `raw_payload jsonb`, `paid_at`, `created_at`
- [x] Trigger `on auth.users insert → create profile` (display name/email copied), plus backfill script

**Peaches ledger (append-only)**

- [x] `peach_ledger` — `id`, `user_id`, `type` (`plan_allowance|pack_purchase|flash_bonus|referral_bonus|admin_grant|render_spend|clean_unlock_spend|render_refund|admin_refund|expiry|chargeback|adjustment`), `amount bigint` (signed, integer Peaches), `balance_after bigint`, `label text`, `reference_type` (`render|order|referral|flash|admin|subscription`), `reference_id`, `expires_at timestamptz`, `idempotency_key text unique`, `created_at`; **no UPDATE/DELETE grants** for app role
- [x] `peach_lots` — `id`, `user_id`, `ledger_entry_id`, `source_type`, `amount_granted`, `amount_remaining`, `expires_at` (null = never), `created_at` — FIFO consumption order by `(expires_at nulls last, created_at)`
- [x] `peach_holds` — `id`, `user_id`, `render_id`, `amount`, `status` (`held|captured|released`), `ledger_capture_id`, `ledger_release_id`, `created_at`, `resolved_at`; `unique(render_id)` for one active hold per render
- [x] `peach_balances` (materialised view or trigger-maintained cache) — `user_id`, `balance`, `updated_at`; recount job proves equality with `sum(peach_ledger.amount)`
- [x] `flash_campaigns` — `id`, `name`, `amount`, `starts_at`, `ends_at`, `expires_in_days` (7), `per_user_limit` (1), `active`
- [x] `flash_claims` — `id`, `campaign_id`, `user_id`, `ledger_entry_id`, `claimed_at`, `unique(campaign_id, user_id)`

**Scenes**

- [x] `scenes` — `id`, `slug unique`, `title`, `tagline`, `description`, `duration_seconds` (`8|15`), `cast` (`solo|duo|trio`), `reference_count` (`1|2`), `required_plan` (`starter|studio`), `is_new`, `is_try_free`, `popularity`, `tint jsonb`, `status` (`draft|published|archived`), `published_at`, `created_at`, `updated_at`
- [x] `scene_categories` (`scene_id`, `category`) + `categories` lookup (POV, Solo, Duo, Trio, You in it, Close-up, Standing, Slow, Intense, Goth, E-girl, Holiday, Night; special filters All / Try free / New stay client-side or computed)
- [x] `scene_assets` — `id`, `scene_id`, `kind` (`preview_mp4|poster|preview_webm|source_clip`), `r2_key`, `width`, `height`, `duration_ms`, `bytes`, `created_at`
- [x] `scene_versions` — `id`, `scene_id`, `version int`, `status` (`draft|active|retired`), `capability` (`scene_video`), `provider` (`runpod|spicyapi|fal|replicate|...`), `workflow_key` (ComfyUI workflow id), `workflow_json jsonb`, `prompt_template text`, `negative_prompt text`, `model_config jsonb` (model, steps, cfg, seed, resolution), `notes`, `created_at`; `unique(scene_id, version)`
- [x] `scene_prices` (optional override) — `scene_id`, `duration_seconds`, `peaches_cost_720p`, `peaches_cost_1080p`, `clean_unlock_cost`; default from pricing rules if absent

**Photos & uploads**

- [x] `photos` — `id`, `user_id`, `label`, `original_key`, `processed_key`, `thumb_key`, `mime`, `width`, `height`, `bytes`, `face_count int`, `face_box jsonb`, `face_score numeric`, `quality_score numeric`, `status` (`uploading|processing|ready|rejected|deleted`), `reject_reason`, `consent_confirmed_at`, `used_in int default 0`, `created_at`, `deleted_at`
- [x] `render_inputs` — `render_id`, `photo_id` (nullable for freeform-without-photo), `role` (`reference_1|reference_2`), `face_bbox jsonb`
- [x] `upload_sessions` — `id`, `user_id`, `purpose` (`photo|ref_video`), `r2_key`, `content_type`, `max_bytes`, `expires_at`, `completed_at` (for presigned URL bookkeeping + orphan cleanup)

**Renders (jobs)**

- [x] `renders` — `id` (short human id e.g. `render-4821`-style sequence OR uuid + `short_id`), `user_id`, `kind` (`video|photo`), `source` (`scene|freeform|photo`), `scene_id`, `scene_version_id`, `quality` (`480p|720p|1080p`), `status` (`queued|preprocessing|rendering|postprocessing|moderating|ready|failed|blocked|canceled`), `stage text`, `progress smallint`, `prompt`, `enhanced_prompt`, `negative_prompt`, `duration_seconds`, `reference_video_key`, `has_photo`, `peaches_cost`, `clean_unlock_cost`, `unlocked boolean default false`, `unlocked_at`, `peaches_refunded boolean default false`, `refund_ledger_id`, `email_me_when_ready boolean default true`, `output_key_clean`, `output_key_preview`, `poster_key`, `provider`, `provider_job_id`, `provider_cost_usd numeric`, `attempt_count int default 0`, `error_code`, `error_message`, `moderation jsonb`, `priority int`, `queued_at`, `started_at`, `completed_at`, `created_at`, `updated_at`
- [x] `render_events` — `id`, `render_id`, `stage`, `status`, `progress`, `message`, `data jsonb`, `created_at` (append-only; powers timeline, debugging and admin)
- [x] `render_outputs` — `id`, `render_id`, `kind` (`preview_720|clean_1080|clean_720|photo|poster|thumb`), `r2_key`, `width`, `height`, `bytes`, `duration_ms`, `watermarked bool`, `codec`, `created_at`
- [x] `moderation_reviews` — `id`, `render_id`, `reason`, `scores jsonb`, `decision` (`pending|approved|rejected`), `reviewer_id`, `notes`, `created_at`, `decided_at`

**Engagement**

- [x] `notifications` — `id`, `user_id`, `type` (`render_ready|refund|peaches_added|plan|referral|system`), `title`, `body`, `href`, `read_at`, `created_at`
- [x] `referrals` — `id`, `code unique`, `inviter_id`, `invitee_id`, `status` (`invited|joined|first_render_done|rewarded`), `inviter_ledger_id`, `invitee_ledger_id`, `created_at`, `rewarded_at`; `unique(invitee_id)`
- [x] `support_tickets` — `id`, `reference` (`PS-#####`), `user_id`, `email`, `subject`, `render_id`, `body`, `status` (`open|pending|resolved`), `created_at`
- [x] `reports` — `id`, `reference`, `user_id`, `email`, `reason`, `body`, `render_id`, `status` (`open|reviewing|resolved`), `created_at`
- [x] `analytics_events` — `id bigserial`, `user_id`, `anon_id`, `event`, `props jsonb`, `path`, `created_at`; index on `(event, created_at)`
- [x] `feature_flags` — `key`, `enabled`, `value jsonb`, `updated_at` (migrate `lib/flags.ts`)
- [x] `admin_audit_log` — `id`, `actor_id`, `action`, `target_type`, `target_id`, `meta jsonb`, `created_at`

### 1.3 Indexes & constraints

- [x] `renders (user_id, created_at desc)`, `renders (status) where status in ('queued','rendering',...)`, `renders (provider_job_id)`
- [x] `peach_ledger (user_id, created_at desc)`, `peach_lots (user_id, expires_at) where amount_remaining > 0`
- [x] `photos (user_id, created_at desc) where deleted_at is null`
- [x] `notifications (user_id, created_at desc)`, partial index for unread
- [x] `CHECK (amount <> 0)` on ledger; `CHECK (progress between 0 and 100)` on renders; `CHECK (peaches_cost >= 0)`
- [x] `updated_at` triggers on mutable tables

### 1.4 RLS matrix

- [x] `profiles`: select/update own row (only safe columns — enforce via column grant or RPC); `role` not client-writable
- [x] `renders`, `render_events`, `render_outputs`, `photos`, `notifications`, `peach_ledger`, `peach_lots`, `orders`, `subscriptions`, `referrals`, `support_tickets`, `reports`: select own rows only
- [x] All writes in Phase 1–2 go through server (service role / security-definer RPCs); client gets select-only policies
- [x] `scenes`, `scene_categories`, `scene_assets` (published): public select
- [x] Admin/operator access via server APIs that check `profiles.role` (not via broad RLS)

### 1.5 Seed & fixtures

- [x] `supabase/seed.sql` / `db:seed` script: 48 scenes from `lib/data.ts` (same ids/slugs), Alex profile, 1,260 Peaches ledger, 5 renders (ready/processing/failed/blocked), 3 saved photos, 3 notifications, 3 referrals, flash campaign *(live `db:seed` run pending Supabase credentials)*
- [x] Mark seed data with a separate staging-only `--demo` script flag (`lib/db/seed.ts` `buildDemoSeedSql` + `scripts/seed.ts`) so prod never gets demo rows *(script split used instead of DB `seeded` column)*
- [ ] Deterministic fixture user for Playwright (`alex@example.com`) created via Supabase admin API

**DoD:** `supabase db reset` + `db:seed` yields the same demo state the prototype shows; RLS tests prove user A cannot read user B's render/photo/ledger; index and constraint list present; ER diagram (`docs/db-schema.md` or dbdiagram export) committed.

**Frontend touchpoints:** none yet — but note every `useUser()`, `useRenders()`, `usePhotos()` field must map 1:1 to the tables above.

---

## Phase 2 — Auth, Accounts & Route Protection (1 week)

**Goal:** real accounts with real sessions; signed-out users can browse, signed-in users get their own data, operators reach `/admin`.

- [ ] Supabase Auth settings: email OTP (6-digit code, not magic-link-only) + Google OAuth provider (consent screen, redirect URLs for local/staging/prod) — *`http://localhost:3110/auth/callback` & OTP verify tested live (`.qa/logs/18-track-b-smoke.log`); manual owner inbox OTP & Google consent click-through pending*
- [ ] Telegram Login Widget: bot created via BotFather, `/setdomain`, verify HMAC, link to `telegram_user_id`; `/start <link-token>` deep link flow to connect from `/account` — *server HMAC/link routes verified (`tests/auth/telegram-auth.test.ts`); pending BotFather token, `/setdomain` & manual `/start <token>`*
- [x] Replace `app/[auth]/page.tsx`: real `signInWithOtp`, `verifyOtp`, `signInWithOAuth('google')`, Telegram widget; remove `123456`; keep 6-box OTP UI (add paste support — audit item); resend cooldown from Supabase rate limits *(Verified live Track B: `.qa/logs/18-track-b-smoke.log` 19/19 PASS)*
- [x] `signup` flow: name/email/password → OTP → profile; "One free 8-second preview included" copy stays truthful (`free_trial_used` default false) *(Verified live Track B: trigger creates `profiles` row with `free_trial_used=false`, `.qa/logs/18-track-b-smoke.log`)*
- [x] Middleware (`middleware.ts` using `@supabase/ssr`): refresh session cookie; protect `/library`, `/account`, `/peaches`, `/notifications`, `/jobs/*`, `/create/*`, `/invite`, `/admin`; redirect to `/signin?next=…` preserving path *(Verified live Track B: `/library` → 307 `/signin?next=%2Flibrary`, `.qa/logs/18-track-b-smoke.log`)*
- [x] `/admin`: requires `role in (operator, admin)`; 403 page otherwise; admin APIs double-check role server-side *(Verified live Track B: 403 `"Operators only"` for `user`, 200 for `operator`, `.qa/phase-2/admin-403.png`, `.qa/phase-2/admin-200.png`)*
- [x] Sign-out: server `signOut()`, clear cookies, redirect `/`; sign out of all devices option in account *(Verified live Track B: local & global sign-out clear cookies & revoke session, `.qa/logs/18-track-b-smoke.log`)*
- [x] Age confirmation: `AgeGate` writes `age_confirmed_at` to profile when signed in (and keeps local fallback for signed-out browsing); signup requires 18+ checkbox; store `terms_version`/`privacy_version` accepted *(Verified live Track B + unit tests)*
- [x] Profile API: `GET/PATCH /api/me` (display name, locale, notification prefs), `GET /api/me/export` (JSON of profile, ledger, renders metadata, photos) *(Verified live Track B: `PATCH` ignores `role`/`plan`/`peaches`, 400 on bad locale, JSON attachment download, `.qa/logs/18-track-b-smoke.log`)*
- [ ] Account deletion: `DELETE /api/me` → cancel Telegram Stars subscription / stop auto-renew (or immediately per policy), purge R2 objects (photos + outputs), cascade DB rows + `peach_ledger` (`ON DELETE CASCADE`, privacy-clean default), send confirmation email — *DB cascade, auth deletion, and live R2 prefix purge verified (`.qa/logs/19-track-b-r2-smoke.log`, `r2PurgeDeferred: false`); confirmation email in Phase 10*
- [x] Telegram connect/disconnect, notification preferences persisted in `profiles.notification_prefs` *(Track A unit tests + live `/api/me` prefs verified; manual BotFather `/start` pending)*
- [ ] Auth emails: OTP code template, welcome email (Resend or Supabase SMTP) — SPF/DKIM/DMARC configured (Phase 16) — *pending Resend custom domain setup*
- [x] Session-aware header (`Navbar`): signed-out shows Sign in / Get started; signed-in shows Peaches, plan, menu; "Operator console" link only for operator/admin and removed from customer footer *(Verified live Track B: `.qa/phase-2/library-empty.png`)*
- [x] Rate limiting on auth endpoints (Supabase built-in + edge middleware for OTP resend) *(Verified live Track B: `POST /api/auth/otp/send` → 200 then 429 with `Retry-After`, `.qa/logs/18-track-b-smoke.log`)*
- [x] E2E: signup → OTP → profile created → protected route reachable; signed-out redirected; RLS isolation proven *(Verified live Track B: `.qa/track-b-smoke.js` 19/19 PASS, `.qa/logs/18-track-b-smoke.log`, `.qa/phase-2/*.png`)*

**DoD:** a brand-new user can sign up with Google and with email OTP, stays signed in across refresh, sees their own empty library (no Alex seed leaking), cannot open `/admin`, and can delete their account with all R2 objects gone.

---

## Phase 3 — Storage, Uploads & Photo Pipeline (1 week)

**Goal:** real photo and reference-video uploads to R2 with server-side validation, face detection, thumbnails and signed playback.

### 3.1 R2 setup

- [x] Buckets (private): `peach-uploads-{env}`, `peach-renders-{env}`, `peach-scenes-public-{env}` *(Dev buckets provisioned live on Cloudflare R2 and verified in `.qa/logs/19-track-b-r2-smoke.log`)*
- [x] Key layout: `uploads/{userId}/{photoId}/original.{ext}`, `uploads/{userId}/{photoId}/processed.webp`, `.../thumb.webp`, `uploads/{userId}/{refVideoId}/ref.mp4`; `renders/{userId}/{renderId}/clean_1080.mp4`, `preview_720.mp4`, `poster.webp`; `scenes/{sceneId}/v{n}/preview.mp4`, `poster.webp`, `source.mp4` *(Helpers in `lib/storage/r2.ts`, tested in `tests/storage/r2.test.ts` + live `.qa/logs/19-track-b-r2-smoke.log`)*
- [x] R2 CORS for direct browser PUT from localhost/staging/prod origins; lifecycle rule to abort incomplete multipart uploads after 1 day *(Applied via Wrangler on `peach-uploads-dev` and `peach-renders-dev`; staging/prod origins added in Phase 16)*
- [x] `lib/storage/r2.ts`: `createPresignedPutUrl`, `createPresignedGetUrl` (TTL 10–15 min), `head`, `delete`, `copy`; server-only *(Verified via `tests/storage/r2.test.ts` and live `.qa/logs/19-track-b-r2-smoke.log`)*
- [ ] Signed URLs scoped to owner: `GET /api/photos/:id/url`, `GET /api/renders/:id/url?kind=preview|clean|poster|download` checks ownership before signing — *`GET /api/photos/[id]/url` verified live (owner 200, cross-user 403, `.qa/logs/19-track-b-r2-smoke.log`); `GET /api/renders/:id/url` in Phase 7-8*

### 3.2 Photo upload

- [x] `POST /api/photos/presign` → validates auth, mime allowlist (`image/jpeg|png|webp|heic`), max 15 MB, returns `{photoId, uploadUrl, key}` + creates `photos` row `status=uploading` *(Verified live in `.qa/logs/19-track-b-r2-smoke.log` + `tests/storage/photos-api.test.ts`)*
- [ ] Client `PhotoPicker` uploads directly to R2 with progress; then `POST /api/photos/:id/finalize` — *Server `POST /api/photos/[id]/finalize` verified live (`.qa/logs/19-track-b-r2-smoke.log`); client UI switches from localStorage to API in Phase 11*
- [ ] Finalize enqueues `photo.process` job: download from R2 → ffprobe/sharp validate (min 512px shortest side, max 20 MP) → EXIF strip + auto-orient → sRGB → resize longest side 2048 → processed WebP + 256px thumb → upload → update row `ready` — *Track A + live synchronous sharp pipeline done (`lib/server/photo-process.ts`, `tests/storage/photo-process.test.ts`, `.qa/logs/19-track-b-r2-smoke.log`); pg-boss async queue in Phase 7*
- [x] Face detection in the same job (InsightFace/ONNX or MediaPipe): `face_count`, `face_box`, `face_score`; rules: 0 faces → `rejected` (`no_face`); >1 face → `rejected` (`multiple_faces`, message "Use a photo with one person"); small/low-quality face → `rejected` (`low_quality`) or warn (`quality_score` < threshold) *(Verified live with `onnxruntime-node` + YuNet MIT on `public/samples/sample-portrait.jpg`: `faceCount=1, faceScore=0.9555, faceBox={"h":412,"w":294,"x":232,"y":174}` in `.qa/logs/20-track-b-r2-smoke.log` 16/16 PASS; 0-face gradient test in `tests/storage/photo-process.test.ts`)*
- [ ] Surface real result in `PhotoPicker`: "Face detected · {name}" only when `face_count = 1`; low-quality message uses `quality_score`; remove the fake `file.size < 12000` heuristic — *Pending Phase 11 frontend-to-API migration*
- [x] "Use sample photo": ship a real sample image in `public/samples/` and run it through the same pipeline (or use a stock photo id) — no fake `new File(['sample photo'])` *(Shipped synthetic `public/samples/sample-portrait.jpg` 768×960 JPEG, wired in `components/photo-picker.tsx`)*
- [ ] Saved photos: `GET/POST/DELETE /api/photos`, `PATCH /api/photos/:id/consent`; `used_in` incremented transactionally on render creation; `consent_confirmed_at` set when the consent checkbox is ticked — *`GET/POST/DELETE /api/photos` + `PATCH /api/photos/[id]/consent` verified live (`.qa/logs/19-track-b-r2-smoke.log`); `used_in` increment in Phase 7*
- [x] Delete photo → remove DB row (soft delete) + R2 objects; block delete if a render is currently using it (or copy input) *(Verified live 3-object R2 purge in `.qa/logs/19-track-b-r2-smoke.log` + 409 active-render block in `tests/storage/photos-api.test.ts`)*
- [ ] Orphan cleanup cron: `photos` stuck in `uploading` > 24 h, deleted rows' objects, `upload_sessions` expired — *Pending Phase 7 worker cron*

### 3.3 Reference video (Freeform)

- [x] Presigned upload, allowlist `video/mp4|quicktime|webm`, max 50 MB *(Verified live in `.qa/logs/19-track-b-r2-smoke.log` + `tests/storage/photos-api.test.ts`)*
- [ ] Server-side `ffprobe` duration check (≤ 5 s, ≥ 0.5 s), resolution cap; store `duration_ms`; reject with clear error (currently client-side `video.duration > 5` only) — *Track A done (`lib/server/photo-process.ts`, `app/api/uploads/ref-video/finalize/route.ts`, 10 s clip 422 tested in `tests/storage/photos-api.test.ts`); live check pending host `ffprobe` binary*
- [ ] Extract poster strip or first frame for preview

### 3.4 Scene assets

- [ ] Upload script (`scripts/upload-scene-assets.ts`) → R2 `peach-scenes-public`; writes `scene_assets` rows
- [ ] Public CDN URL for scene previews/posters; autoplay muted `loop` previews in `SceneCard` / scene detail / create page (replaces `VideoPlaceholder` tint gradients)

**DoD:** uploading a real JPEG shows a real thumbnail, real "Face detected", appears in Saved photos, and survives refresh; a 10 s reference video is rejected server-side; signed URLs expire; another user's photo URL returns 403.---

## Phase 4 — Peaches Ledger & Pricing Engine (1 week)

**Goal:** Peaches become real money-like credits: integer, server-priced, held when a render starts, captured on success, refunded on failure, with expiry and monthly allowances.

### 4.1 Ledger behaviour

- [x] One service module `lib/server/ledger.ts` with a single Postgres transaction per operation (use `SELECT … FOR UPDATE` on `peach_balances` or a per-user advisory lock) *(Verified live in `.qa/logs/21-track-b-phase4.log` 12/12 PASS via Supavisor 6543)*
- [x] Credit operations: `grantAllowance`, `grantPurchase`, `grantFlash`, `grantReferral`, `grantAdmin` → insert `peach_ledger` (+) + create `peach_lots` with `expires_at` *(Verified live in `.qa/logs/21-track-b-phase4.log` + `tests/ledger/ledger.test.ts`)*
- [x] Spend operations: `holdForRender(userId, renderId, amount)` → create hold + reserve from lots FIFO without writing the final ledger row yet (reserve `lot_allocations` on `peach_holds`; documented in `docs/adr/0009-ledger-holds.md`) *(Verified live: `afterHold=860, ledRowsOnHold=1, holdJsonb=array` in `.qa/logs/21-track-b-phase4.log`)*
- [x] `captureHold(renderId)` → convert hold to `render_spend` ledger entry; `releaseHold(renderId, reason)` → `render_refund` ledger entry when the hold had already been captured, or just release reserved lots if still held *(Verified live in `.qa/logs/21-track-b-phase4.log`)*
- [x] `spendInstant(userId, amount, type, ref)` for clean unlock and photo mode *(Verified live replay idempotency in `.qa/logs/21-track-b-phase4.log`)*
- [x] Expiry: `expireLots()` cron (hourly) → for each lot `expires_at < now()` with remaining > 0: write `expiry` ledger row (−remaining), zero lot *(Function verified live: `lotsExpired=1, before=1160, after=1060, expiryRows=1` in `.qa/logs/21-track-b-phase4.log`; cron schedule wiring in Phase 7)*
- [x] `peach_ledger` `balance_after` computed inside the same transaction; `peach_balances` updated atomically *(Verified live in `.qa/logs/21-track-b-phase4.log`)*
- [x] `assertNoNegativeBalance` guard; `idempotency_key` unique per operation (`render:{id}:hold`, `render:{id}:capture`, `order:{providerPaymentId}`, `flash:{campaignId}:{userId}`, `refund:{renderId}`) *(Verified live: 50 concurrent holds -> `ok=3, insufficient=47` in `.qa/logs/21-track-b-phase4.log`)*
- [x] Reconciliation script: `sum(ledger.amount) == balance`, `sum(open lots) == balance`, no hold stuck > 24 h → cron + admin alert *(Function verified live `reconcile ok: true` in `.qa/logs/21-track-b-phase4.log`; cron alert wiring in Phase 14)*
- [ ] Insufficient funds → typed error `INSUFFICIENT_PEACHES` with `{required, available}`; UI shows "Add Peaches" CTA (never a generic toast) — *Server error verified live (`47/50` in `.qa/logs/21-track-b-phase4.log`); UI CTA wiring in Phase 11*

### 4.2 Monthly allowance & expiry policy

- [ ] Plan allowance grant on `invoice.paid` (and on first subscription creation): Starter 1,200 · Studio 6,000 · Pro 12,000; lot expires at `current_period_end` (or 30 days) — decide & document: does unused allowance roll over? (no rollover, `ADR 0007`) *(Phase 6 webhook triggers `grantAllowance`)*
- [ ] Plan change: upgrade → pay difference via a new Stars/crypto invoice, grant full/difference allowance immediately; downgrade → apply when the paid period ends
- [x] `expiresAt` on flash bonus = claim time + 7 days (`flash_campaigns.expires_in_days`), shown in the ledger row *(Verified live in `.qa/logs/21-track-b-phase4.log`)*
- [x] Peaches-spend order: soonest-expiring lot first, then never-expiring purchased Peaches (document in `docs/adr`) *(ADR 0007 + `docs/adr/0009-ledger-holds.md` + `tests/ledger/ledger.test.ts` + live `.qa/logs/21-track-b-phase4.log`)*
- [x] `GET /api/me/peaches` → `{balance, allowance, usedThisCycle, cycleStart, cycleEnd, lots, ledger}` — replaces the client-side `usedThisMonth` computation in `app/peaches/page.tsx` *(Endpoint verified live in `.qa/logs/21-track-b-phase4.log`; UI switch in Phase 11)*

### 4.3 Pricing engine (server source of truth)

- [x] Extract pricing rules into `lib/pricing.ts` as pure functions usable on client **and** server; unit-test every branch: scene `8s=200`, `15s=400`; `1080p = ×2`; clean unlock `8s=200`, `15s=400`; freeform video per second `480p=12`, `720p=25`, `1080p=50`; reference video `min(5, sec) × 110`; photo kind `1080p=60` else `30`; `+30` when a photo is attached to a freeform video; Starter lock: `1080p` or video `> 8s` *(`lib/pricing.ts`, `tests/pricing.test.ts`, live parity `.qa/logs/21-track-b-phase4.log`)*
- [x] `POST /api/quote` `{source, sceneId?, durationSeconds?, quality, kind, refVideoSeconds?, hasPhoto?}` → `{peachesCost, cleanUnlockCost, locked, lockReason, trialAvailable, canAfford}`; client uses it for display, server re-computes on create and ignores any client-sent amount *(Verified live `6/6` exact matches in `.qa/logs/21-track-b-phase4.log`)*
- [x] Plans/packs/price table from config (cents): Starter 999 / Studio 2999 / Pro 4999 monthly + annual equivalents; packs 500/499, 1200/999, 3000/2499 — single module `lib/server/catalog.ts` shared by Stars/crypto invoicing and UI *(`lib/server/catalog.ts`, `tests/ledger/ledger.test.ts`, live `.qa/logs/21-track-b-phase4.log`)*
- [ ] Prices versioned: `renders.peaches_cost` stores what was actually charged even if rules change later *(Phase 7 render creation)*
- [ ] Free trial: `free_trial_used` flipped atomically with render creation (`UPDATE … WHERE free_trial_used = false RETURNING`), only for `is_try_free` scenes, 720p, 8 s, video *(Phase 7 render creation)*

### 4.4 Flash bonus & referrals (server)

- [x] `POST /api/flash/claim` → validates campaign window, `active`, one per user, inserts `flash_claims` + `flash_bonus` lot with 7-day expiry, returns new balance *(Verified live idempotent double-claim in `.qa/logs/21-track-b-phase4.log`)*
- [x] `GET /api/flash` → `{active, claimed, endsAt, amount}` — countdown comes from server `ends_at`, no more localStorage timer *(Verified live in `.qa/logs/21-track-b-phase4.log`)*
- [x] Referral: `GET /api/referral` → code (e.g. `ALEX100`-style, unique, generated once), invite list with real statuses (`invited`, `joined`, `first_render_done`, `rewarded`), counts *(Verified live `code=PS9D7724B0` in `.qa/logs/21-track-b-phase4.log`)*
- [ ] Signup with `?ref=CODE` or `/invite/[code]` → creates `referrals` row (`joined`) *(pending signup hook)*
- [ ] On invitee's **first render ready**: grant 100 Peaches to inviter + 100 to invitee (lots, `referral_bonus`), mark `rewarded`; idempotent; notify both *(Phase 7)*
- [ ] Anti-abuse: same email domain / device fingerprint / self-referral limits (document policy)

### 4.5 Admin

- [x] `POST /api/admin/users/:id/peaches` (`amount`, `label`, `type: admin_grant|admin_refund`) → ledger row + audit log *(Verified live: user `403`, operator `200`, `auditJsonb=object` in `.qa/logs/21-track-b-phase4.log`)*
- [ ] `POST /api/admin/renders/:id/refund` → only for `failed` & `!peaches_refunded`; releases/captures per rules; sets `peaches_refunded = true`; ledger + audit + notification + email — *Verified live (user `403`, operator `200`, duplicate `409`, `auditJsonb=object`, `.qa/logs/21-track-b-phase4.log`); Resend email dispatch in Phase 10*

**DoD:** a render started with 1,260 Peaches immediately shows 860 balance and one open hold; when it fails the hold is released and ledger shows the refund; balance never goes negative under a 50-concurrent-request test; expired flash lot drops out after `expires_at`; quote endpoint matches `lib/pricing.ts` for all combinations.

---

## Phase 5 — Scenes Backend & Catalog API (0.5 week)

**Goal:** the 48 scenes (and future ones) live in Postgres with real media and versioned generation recipes.

- [x] Migrate `lib/data.ts` scenes to DB seed (ids/slugs identical so existing links work) *(Verified live `total=48` in `.qa/logs/22-track-b-phase5.log` + `tests/catalog/seed-parity.test.ts`)*
- [x] `GET /api/scenes?category=&length=&cast=&sort=&includedForPlan=&limit=&cursor=` (or server component reading DB directly) → published scenes with `durationSeconds`, `cast`, `referenceCount`, `requiredPlan`, `isNew`, `isTryFree`, `popularity`, `categories`, `posterUrl`, `previewUrl` *(Verified live filter/sort/cursor parity `POV total=9`, `starterTotal=24` in `.qa/logs/22-track-b-phase5.log`)*
- [x] `GET /api/scenes/:slug` → scene + active `scene_versions` capability info + related scenes *(Verified live `soft-focus` `200`, `related=4`, unknown `404` in `.qa/logs/22-track-b-phase5.log`)*
- [ ] Replace `findScene(id)` usages (`app/scenes/[slug]`, `app/create/[sceneId]`, `app/jobs/[id]`, `app/library`, `app/admin`, `app/page.tsx`) with DB fetches; keep a tiny pure helper for pricing/profile filters
- [ ] Real preview media per scene: 3–5 s looping silent preview clip + poster (R2 public CDN); `VideoPlaceholder` retired or kept only as loading skeleton
- [ ] Home filters: keep client-side filtering over the 48-item payload OR move to query params — pick one (recommend query params + RSC for shareable URLs)
- [ ] `SceneCard` hover/autoplay preview video, respects `prefers-reduced-motion`, poster fallback
- [ ] Admin scene CRUD: `POST/PATCH /api/admin/scenes`, publish/unpublish/archive, reorder `popularity`, toggle `is_new`/`is_try_free`, set `required_plan`; attaching assets; `scene_versions` editor (workflow, prompt template, config) + "set active"
- [ ] Public sitemap (`app/sitemap.ts`) + `robots.ts`; metadata per scene (`generateMetadata`)

**DoD:** adding a scene in `/admin` makes it appear on `/` and `/scenes/[slug]` without deploy; archiving removes it; each published scene has a poster and preview URL that return 200 from the CDN.

---

## Phase 6 — Payments: Telegram Stars + Crypto (1 week)

**Goal:** real money in, real entitlements out, no fake checkout — and **no card processor**. Adult digital goods are frequently rejected or restricted by card networks, so the payment layer is built on **Telegram Stars** (inside Telegram) and **crypto** (web + Telegram where allowed) from day one. Stripe/cards are explicitly out of scope.

### 6.1 Telegram Stars (in-Telegram payments)

- [ ] Telegram bot (`@PeachStudioBot`) + Mini App (or bot deep links). Telegram requires digital goods and services sold inside Telegram to be paid **exclusively in Stars** (Bot API currency `XTR`; enforced since Nov 2026)
- [ ] SKUs in Stars: packs 500 / 1,200 / 3,000 Peaches and plans Starter / Studio / Pro as **recurring Stars subscriptions** (`createInvoiceLink` with `subscription_period` = 30 days) or 30-day passes if subscriptions don't fit the flow
- [ ] Bot handlers: `/start`, `/buy`, `/balance`, `/library`, `/invite`, `/help`; on `successful_payment` → credit the matching order; on `pre_checkout_query` → answer OK/error after validating user + SKU
- [ ] Stars price table in `lib/server/catalog.ts`: buyers pay ≈ **$0.02/Star**, sellers withdraw ≈ **$0.013/Star** via Fragment (TON payout, ~21-day hold) → price with the ~35 % spread in mind (e.g. a 1,200-Peach pack ≈ 800–900 ★, not 500 ★)
- [ ] Web user flow: "Pay with Telegram Stars" → deep link `t.me/<bot>?start=buy_<sku>` or Mini App invoice → `successful_payment` webhook grants the order → web polls `GET /api/billing/orders/:id` and shows "Peaches added"
- [ ] `POST /api/webhooks/telegram` with `X-Telegram-Bot-Api-Secret-Token`; idempotent on `telegram_payment_charge_id`; store raw update in `payment_events` *(Track A done — `lib/server/payments/stars.ts`, `app/api/webhooks/telegram/route.ts`, `tests/payments/payments.test.ts`; pending `TELEGRAM_BOT_TOKEN` & `TELEGRAM_WEBHOOK_SECRET`)*
- [ ] Auto-renew: Stars subscription renewals arrive as `successful_payment` with a recurring payload → grant the new cycle's `plan_allowance` lot (expires at period end); cancel/expire via `/cancel` bot command + Telegram events
- [ ] Withdrawal runbook: Fragment withdrawal (TON), 21-day hold, TON FX exposure, monthly reconciliation against bot Stars revenue stats

### 6.2 Crypto (web checkout)

- [ ] Gateway adapter `lib/payments/crypto/`: **NOWPayments** as primary (0.5 % same-coin / 1 % with exchange, adult-friendly vertical, USDT-TRC20/USDC/BTC/ETH/TON, non-custodial payout option); **Cryptomus** (0.4–2 %) or **BTCPay Server** (0 %, self-custodial) as backup — same interface
- [ ] `POST /api/billing/crypto-invoice` `{sku, interval?}` → create `orders` row (`pending`) → provider invoice (`order_id` = our order id, `ipn_callback_url`, `success_url`, `cancel_url`) → return `{orderId, payAddress, payAmount, payCurrency, expiresAt, checkoutUrl}`
- [ ] Launch assets: keep it to 3–5 — USDT (TRC-20), USDC, BTC, ETH, TON; show USD equivalent at invoice creation (Peaches prices stay USD-denominated)
- [ ] Webhook `POST /api/webhooks/nowpayments` — verify HMAC-SHA512 (`x-nowpayments-sig` on sorted JSON), statuses `waiting → confirming → confirmed → sending → finished`; credit only on `confirmed`/`finished` per policy (never on `waiting`) *(Track A done — `lib/server/payments/nowpayments.ts`, `app/api/webhooks/nowpayments/route.ts`, `app/api/checkout/crypto/route.ts`, `tests/payments/payments.test.ts`; pending `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`, `CRYPTO_PAYOUT_ADDRESS_*`)*
- [ ] Edge cases: underpayment (`partially_paid` → credit proportionally or flag `partial`), overpayment (credit full SKU, note excess), invoice expiry (auto-cancel order), late payment after expiry (credit if funds arrive, else manual review), duplicate IPN → no double grant
- [ ] Checkout screen: QR + address + exact amount + countdown, "I've paid" → poll `GET /api/billing/orders/:id` (5 s interval, 20 min max) → success screen only when `paid`
- [ ] Refunds: admin marks order `refunded` with tx hash / policy note; manual `admin_refund` ledger logic; no chargeback type needed
- [ ] Custody choice: NOWPayments default (could be custodial) vs BTCPay self-custodial — decide who holds keys and document the wallet/treasury process

### 6.3 Plans without card subscriptions

- [ ] A plan = a prepaid **period pass** (30 days) that creates a `plan_allowance` lot expiring at `current_period_end`; renewals stack/extend the period
- [ ] Recurring = Telegram Stars subscription (automatic) or crypto renewal invoice (reminder email + bot message 3 days before expiry, `POST /api/billing/renew`)
- [ ] Annual toggle → 365-day pass (recommend ~2 months free), same lot logic
- [ ] Upgrade mid-period: charge the difference via a new Stars/crypto invoice → switch plan immediately, grant full new allowance (or difference — document); downgrade → next period
- [ ] Periodic job: when `current_period_end` passes without renewal → plan → `expired`, downgrade to default; allowance lot expires by `expireLots()` (§4.2)
- [ ] Default/free experience: decide what an unpaid user gets (recommend: browse + one free 8 s trial render + can buy packs a-la-carte) — replace the demo's "Starter with 1,200 Peaches for everyone"

### 6.4 Display, accounting & reconciliation

- [ ] `orders` columns as in §1.2 (`provider`, `provider_invoice_id`, `provider_payment_id`, `pay_currency`, `pay_amount`, `amount_usd_cents`, `status`, `raw_payload jsonb`, `paid_at`)
- [ ] `/peaches` page: plan/pack cards with "Pay with Telegram Stars" and "Pay with crypto" buttons; order status screens; ledger refreshes after grant
- [ ] Remove the `[checkout, method, paying, success]` fake state and "SECURE DEMO CHECKOUT" copy from `app/peaches/page.tsx`
- [ ] Show USD price + "≈ N ★" on cards; crypto shows USD amount and coin amount
- [ ] Daily reconciliation: gateway reported revenue vs `orders` vs ledger grants vs Stars revenue stats; alert on mismatch
- [ ] Accounting note: record USD fair value at receipt for crypto and Stars; refunds are manual; keep `payment_events` raw payloads for audit

**DoD:** in the Telegram test bot a Stars invoice for a pack (and a Studio subscription) credits Peaches exactly once; a NOWPayments sandbox/testnet (then one small real) crypto payment credits on webhook and shows "pending" until confirmed; expired/partial/duplicate webhooks behave as specified; a plan pass expiring downgrades the plan and expires its allowance lot; no card processor appears anywhere in the flow.

---

## Phase 7 — Render Job System & Queue (1 week)

**Goal:** replace the `setInterval` simulation with a durable, observable job pipeline.

### 7.1 State machine

```
   created ──► queued ──► preprocessing ──► rendering ──► postprocessing ──► moderating ──► ready
                  │            │                 │                │               │
                  │            └──────────► failed ◄──────────────┘               ├──► blocked ──► ready (admin approve)
                  │                         (hold released → refund)               └──► failed  (moderation reject → refund)
                  └──► canceled (user cancels while queued)
```

- [x] Single `lib/server/renders/state-machine.ts`: allowed transitions, side effects per transition (ledger, notification, email, analytics, realtime) *(Verified: `tests/server/renders.test.ts`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Terminal states: `ready`, `failed`, `canceled`; `blocked` is non-terminal (admin resolves to `ready` or `failed`) *(Verified: `tests/server/renders.test.ts`)*
- [x] Every transition writes `render_events` + updates `renders.status/stage/progress/updated_at` in one transaction *(Verified: `lib/server/renders/state-machine.ts`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Progress weights per stage: preprocessing 0–15, rendering 15–80, postprocessing 80–92, moderating 92–97, ready 100 (UI stages "Uploading / Matching your photo / Rendering / Finishing" map to these) *(Verified: `tests/server/renders.test.ts`)*

### 7.2 Creating a render

- [x] `POST /api/renders` body: `{source: 'scene' | 'freeform' | 'photo', sceneId?, photoIds[], quality, durationSeconds?, prompt?, refVideoId?, hasPhoto?, idempotencyKey}` *(Verified: `app/api/renders/route.ts`, `lib/server/renders/create.ts`)*
- [x] Server validates: scene published; photo count = `scene.reference_count` (or ≥1 freeform); photos belong to user and `status=ready`; consent confirmed; plan entitlement (`locked` → 402 `PLAN_LOCKED`); freeform duration 5–30 s (Starter ≤ 8 s); reference video ≤ 5 s; prompt length 1–500; quality allowed *(Plus `409 TEMPLATE_UNAVAILABLE` and `validateSwapPhotos`; verified: `tests/server/renders.test.ts`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Server prices via `lib/pricing.ts`; creates `renders` (`queued`), `render_inputs`, Peach hold, `peach_ledger` reference, `render_events` (`queued`), increments `photos.used_in`, flips `free_trial_used` if trial *(Verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] Atomic: render row + hold + enqueue in one DB transaction (pg-boss `send` inside tx) or outbox table *(Transactional `public.render_outbox` drained by worker; verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] `idempotencyKey` prevents double-charge on double-click/retry *(Verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] Returns `202 {renderId, status:'queued', peachesCost, balanceAfter}` *(Verified: `app/api/renders/route.ts`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Concurrency cap per user by plan (e.g. Starter 1, Studio 2, Pro 3 active renders) → `429 TOO_MANY_ACTIVE_RENDERS` *(Verified: `.qa/logs/24-track-b-phase7.log`)*

### 7.3 Queue (pg-boss on the same Postgres)

- [x] Queues: `render.orchestrate` (priority), `photo.process`, `notify.send`, `ledger.expire`, `render.reaper`, `reconcile.daily` *(Verified: `lib/server/queue.ts`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Priority lanes: Pro > Studio > Starter (pg-boss priority or separate queues with weighted fetch) *(Verified: `lib/server/queue.ts`)*
- [x] Retry policy per stage: provider call retries 2× with exponential backoff; postprocess retries 3×; moderation 2×; dead-letter queue after max attempts → `failed` + refund *(Configured in `lib/server/queue.ts` with `deadLetter: 'render.dead_letter'`)*
- [x] Job timeout per stage (e.g. render 12 min for 15 s scene, 20 min for 30 s freeform) → reaper fails the render, releases GPU, refunds *(Verified: `runRenderReaper`, `.qa/logs/24-track-b-phase7.log`)*
- [x] Worker container: `worker/` package with `pg-boss` consumer, graceful shutdown (finish in-flight, release), health endpoint, structured logs *(`scripts/worker.ts` graceful shutdown & logs verified in `.qa/logs/24-track-b-phase7.log`; container deploy in Phase 8+)*
- [x] Stuck-job reaper cron (every minute): renders in non-terminal state with `updated_at` older than stage timeout → mark `failed` (`timeout`) or re-enqueue once if provider id known *(Verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] Local dev: `pnpm worker:dev` + `pnpm dev` share local Postgres; mock provider completes in ~10 s *(`npm run worker:dev` verified live against Supabase Postgres + R2 in `.qa/logs/24-track-b-phase7.log`)*

### 7.4 Orchestrator (worker side)

- [x] `orchestrator.ts`: load render + inputs + scene_version → `preprocessing` (download inputs, face detect/validate already done at upload — recheck) → `rendering` (call provider adapter, persist `provider_job_id`, poll or await callback, emit progress) → `postprocessing` (download raw output, ffmpeg steps) → `moderating` → upload outputs → `ready` *(MockSwapProvider live verified in `.qa/logs/24-track-b-phase7.log`; real Runpod provider in Phase 8)*
- [x] Provider callbacks: `POST /api/webhooks/provider/:provider` (HMAC secret) updates progress/result; orchestrator handles both webhook-driven and polling providers *(Verified: `app/api/webhooks/provider/[provider]/route.ts`, `tests/server/renders.test.ts`)*
- [x] `captureHold` on `ready`; `notify` (in-app + email + Telegram if connected); `track('render_completed')`; referral first-render hook; analytics event *(In-app notification, captureHold, analytics, and idempotent referral +100/+100 verified in `.qa/logs/24-track-b-phase7.log`; email/Telegram delivery in Phase 10)*
- [x] On any terminal failure: `releaseHold`/refund ledger, `peaches_refunded = true`, notification type `refund`, email, `track('render_failed')` *(Verified: `tests/server/renders.test.ts`, `.qa/logs/24-track-b-phase7.log`; email delivery in Phase 10; moderation reject flow in Phase 9)*
- [x] Unlock clean 1080p: `POST /api/renders/:id/unlock` → checks `status=ready`, not already unlocked, balance ≥ `clean_unlock_cost` → `spendInstant('clean_unlock_spend')` → sets `unlocked=true`, `unlocked_at` → returns signed clean URL. **No re-render** (clean master already exists) *(Verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] Delete render: `DELETE /api/renders/:id` → removes R2 outputs + row (soft delete or hard delete, document); blocks if processing *(Hard delete + R2 prefix delete; verified: `tests/server/renders.test.ts`)*
- [x] Cancel render while `queued` (and optionally `rendering` if provider supports cancel) → refund hold *(Verified: `.qa/logs/24-track-b-phase7.log`)*
- [x] "Email me when it's ready" toggle: `PATCH /api/renders/:id {emailMeWhenReady}` persisted in `renders.email_me_when_ready` *(Route wired: `app/api/renders/[id]/route.ts`)*

### 7.5 Progress transport

- [x] Supabase Realtime: subscribe to `renders` row for the owner (RLS-protected) or `render_events` inserts; fallback polling `GET /api/renders/:id` every 3 s *(Publication applied via `0003_phase7_renders_templates_realtime.sql`; wired in `app/jobs/[id]/page.tsx` & `app/library/page.tsx`)*
- [x] `app/jobs/[id]/page.tsx`: remove the `setInterval` progress simulation; read real `status/stage/progress`; handle `queued`, `processing`, `ready`, `failed`, `blocked`, `canceled` *(Live mode uses API + Realtime + 3 s fallback; demo mode preserves localStorage)*
- [x] Reconnect: leaving and returning to the page resumes from server state; progress never goes backwards *(Live mode loads authoritative server state on mount)*
- [x] `app/library/page.tsx`: live list from `GET /api/renders` with pagination + status filter + search; processing cards update via realtime *(Wired in `app/library/page.tsx`; demo mode preserves localStorage)*

**DoD:** creating a render immediately returns an id; the job moves through every stage with real progress; killing the worker mid-render recovers (reaper or retry) without double-charging or losing the refund; closing the browser does not stop the render; `/jobs/[id]` shows identical state on two devices.

---

## Phase 8 — Video Processing Pipeline (2.5–3 weeks) — the core

**Goal:** one provider-agnostic pipeline that turns photos + a recipe into a real MP4 (or still), at 480p/720p/1080p, 5–30 s, with watermark preview and clean master, plus cost and quality tracking.

### 8.1 Pipeline overview

```
 inputs (R2)                GPU generation                    post-processing (CPU/GPU)                 delivery
 ───────────                ───────────────                    ─────────────────────────                 ────────
 source clip (scene)  ─┐
 reference photo(s)  ──┼─►  workflow: identity inject  ──►  raw clip (e.g. 720p, 16–24 fps)   ──►  RIFE interpolate → 24/30 fps
 prompt / ref video  ──┘    + image-to-video (Wan 2.2 Remix v3) (per scene_version or freeform)         Real-ESRGAN / upscale → 1080p (if clean tier)
                                                                                                    face restore (optional) + light grade
                                                                                                    clean master → H.264/AAC faststart
                                                                                                    preview = scale 720p + watermark overlay
                                                                                                    poster + thumb (WebP)
                                                                                                    moderation (NSFW / face / artifacts)
                                                                                                    upload → render_outputs → ready
```

### 8.2 Provider adapter interface

- [x] `lib/providers/types.ts` (interface + zod worker contract shipped in Phase 8 prep; implementations in 8.3+):
  `generate(capability, inputs, config) → {providerJobId, provider}`
  `poll(providerJobId) → {status, progress, outputUrl?, error?}`
  `parseWebhook(req) → {providerJobId, status, progress, outputUrl?, error?}`
  `estimateCostUsd(capability, config) → number`
- [x] Capabilities enum: `scene_video`, `freeform_video`, `freeform_video_ref`, `photo_still`, `face_swap`, `upscale_1080p`, `interpolate`, `watermark_preview` (last three usually local ffmpeg/GPU steps, not providers)
- [ ] Implementations: `RunPodProvider` (primary — self-hosted Wan 2.2 Remix v3 workflows), `SpicyApiProvider` / `FalProvider` / `ReplicateProvider` adult-safe endpoints (fallback, at least one), `MockProvider` (local dev + tests, returns fixture MP4). Hosted SFW APIs (Kling / Seedance / Veo) are **not** used as primary because they moderate adult content out
- [ ] Routing table `lib/providers/routing.ts`: capability + scene_version → ordered provider list; automatic fallback if primary fails/times out before first byte; record `provider`, `provider_cost_usd` on the render
- [ ] Contract tests for each adapter against recorded fixtures; MockProvider keeps CI free of GPU calls

### 8.3 RunPod Serverless ComfyUI worker

- [ ] Custom Docker image: ComfyUI + pinned custom nodes + API wrapper (e.g. `runpod` worker handler) that accepts `{workflow_key, inputs: signed URLs, config}` and returns `{output_url or base64→R2 signed PUT}`
- [ ] Pin model weights in a RunPod network volume (or bake into image): **Wan 2.2 14B I2V fp8 (Apache 2.0) + Wan 2.2 Remix v3 (native NSFW, final release) + LightX2V 4-step Lightning LoRA** (umT5-XXL text encoder refuses nothing), identity (ReActor/InsightFace face swap, PuLID / InstantID / Phantom per bake-off), **Wan 2.2 Animate-2 14B** for reference-video motion, RIFE, Real-ESRGAN, face restore, NSFW classifier. Note: Wan 2.5/2.7 are API-only and Wan 3.0 is closed — Wan 2.2 stays the self-hosted generation
- [x] Workflow JSON templates in repo under `worker/workflows/` (starting templates, versioned via `worker/manifest.json`, offline upstream node/Trio/chunking/mod-16 repairs verified in `tests/providers/contract.test.ts` `bff5d57`); confirm live on first GPU boot — uploaded to ComfyUI API format; `workflow_key` stored in `scene_versions`
- [x] Worker API contract (`lib/providers/types.ts` + `worker/handler.py`): input = presigned GET URLs (photos, source clip, ref video) + prompt/config; output = upload directly to presigned R2 PUT (avoid huge base64 responses); progress via ComfyUI websocket → RunPod `/status` or progress callback
- [ ] RunPod endpoint config: GPU type per workflow — 24 GB RTX 4090 for Wan 2.2 14B fp8 + 4-step LoRA (640×640), 48 GB tier (L40S / RTX 6000 Ada) for fp16 or 720p without offloading, RTX 5090 / A100 for overflow; keep-warm/min workers for daytime, max workers, idle timeout, execution timeout ≥ longest job, flashboot enabled
- [ ] `scripts/runpod-bench.ts`: benchmark each workflow (cold start, execution time, $/render, failure rate) and write results to `docs/pipeline-benchmarks.md`
- [ ] Bake-off (D10): 5 fixture photos (2 diverse faces × 2 genders + 1 difficult lighting) × 6 representative scenes × (Wan 2.2 Remix v3 vs Wan 2.2 14B + NSFW LoRAs vs LTX-2.5 with uncensored Gemma encoder vs one adult-friendly API) → side-by-side grid reviewed by owner; pick primary + fallback per scene family
- [ ] Prompt templates per scene family: subject/identity preservation, motion description, camera, lighting, negatives (extra fingers, warped face, text, watermark); store in `scene_versions.prompt_template`
- [ ] Seed captured per scene version for reproducibility; keep it in `model_config`
- [ ] Reference numbers (Dec 2026, verify on your account): Wan 2.2 14B 5 s clip @ 640×640 on 24 GB ≈ 71 s with 4-step Lightning LoRA vs ≈ 513 s at 20 steps; Serverless ≈ $1.34/hr RTX 4090, $1.89/hr 48 GB tier, $5.89/hr H100 SXM (Nov 2026) → budget roughly $0.03–0.25 GPU per 8 s clip; first cold start of a fresh worker measured 110–190 s (weight fetch) → keep-warm at peak, honest ETA in UI
- [ ] Audio: Wan 2.2 has no native audio → use scene audio bed / licensed ambient; if lip-synced audio is required, evaluate **LTX-2.5** (22B, Aug 2026, synced audio, uncensored encoder swap, gated licence free under $10 M revenue) as an additional capability rather than the default

### 8.4 Capability: preset scene render (`scene_video`)

- [ ] Inputs: `referenceCount` photos (1 for Solo, 2 for Duo/Trio) + scene `source_clip` + prompt template/config from active `scene_version`
- [ ] Duration: 8 s or 15 s (from `scenes.duration_seconds`); render at project native resolution (e.g. 720×1280 portrait 9:16 or 1280×720 landscape — decide per scene, store in `scene_assets`)
- [ ] Identity: run identity injection / face swap; verify face similarity ≥ threshold (8.10)
- [ ] Output: clean master (no watermark) stored privately + watermarked 720p preview derived from it
- [ ] Try-free scene (`is_try_free`, 8 s, 720p, once per account): same pipeline, cost 0 Peaches to user, provider cost still tracked
- [ ] Starter lock: scenes with `required_plan = studio` return `402 PLAN_LOCKED` with upsell data

### 8.5 Capability: Freeform video (`freeform_video` / `freeform_video_ref`)

- [ ] Prompt 1–500 chars; server-side enhancer (LLM or the existing deterministic `enhance` logic moved server-side) optional, but the **final** prompt used is stored on the render
- [ ] Length 5–30 s (Starter ≤ 8 s): for long clips either one long generation (if model supports) or chunked generation with last-frame continuation + cross-fade stitch — document strategy in ADR; ffmpeg concat
- [ ] Quality tiers: `480p` (fast preview), `720p`, `1080p` (Studio+); map to generation resolution + post-upscale
- [ ] Reference video ≤ 5 s: motion/pose transfer (e.g. Wan VACE / V2V / Animate-style workflow) + identity from photo; cost `min(5, sec) × 110` Peaches reflected in pricing
- [ ] Optional photo attached to video (+30 Peaches) → identity injection; without photo → pure text-to-video
- [ ] Prompt content safety pre-check (blocked terms + moderation after render)

### 8.6 Capability: Freeform photo mode (`photo_still`)

- [ ] Text-to-image / image-to-image with identity from the photo; 30 Peaches (≤720p) / 60 Peaches (1080p)
- [ ] Output: PNG/WebP still (+ optional JPEG) at 1080p max; stored as render output with `kind='photo'`
- [ ] `/jobs/[id]` and `/library` show a real still image with download; no unlock step for photo mode (it is already "clean")

### 8.7 Post-processing (ffmpeg / Python in worker image)

- [ ] Frame interpolation RIFE → 24 or 30 fps (configurable per workflow; disable if native already smooth)
- [ ] Upscale path for clean tier: Real-ESRGAN (×2) or equivalent → 1080p (portrait 1080×1920 / landscape 1920×1080); fallback Lanczos + light sharpen if upscaler unavailable
- [ ] Optional face restoration (CodeFormer/GFPGAN) when face similarity score is low — with strength limit to avoid uncanny results
- [ ] Colour: sRGB, optional light grade + film grain consistent with scene
- [ ] Audio: scene `source_clip` audio if present (or licensed ambient bed per scene); loudness normalise −14 LUFS; if no audio, add silent AAC track for player compatibility
- [ ] Clean master encode: H.264 High, yuv420p, CRF 18–20, `+faststart`, AAC 128–192 kbps, 30 fps; portrait/landscape per scene
- [ ] Preview encode: scale to 720p (shorter side 720), CRF 23–26, target ≤ ~4–6 MB for an 8 s clip / ≤ ~10 MB for 15 s; **watermark overlay** via ffmpeg `drawtext`/PNG overlay (logo bottom-right + subtle repeated mark every N seconds, opacity configurable)
- [ ] Poster: first non-black frame or best-scoring frame at 0.5–1 s → WebP 1280 px + 480 px thumb
- [ ] Faststart + moov atom verified (`ffprobe`/`qtfaststart` check); duration/size/stream checks in automated gate
- [ ] Temp disk discipline: download → process → upload → delete temp files; per-job scratch directory; disk usage metric

### 8.8 Packaging, storage & delivery

- [ ] Upload outputs to `renders/{userId}/{renderId}/`: `clean_1080.mp4` (or `clean_720.mp4` if scene max is 720), `preview_720.mp4`, `poster.webp`, `thumb.webp`; insert `render_outputs`
- [ ] `renders.output_key_clean`, `output_key_preview`, `poster_key` set; `ready` transition after all uploads verified by HEAD
- [ ] Playback: `<video>` with poster, `playsInline`, `muted` autoplay preview on cards, controls on job page; streaming via signed URL (R2 supports range requests); optional HLS later
- [ ] Download: signed URL with `Content-Disposition: attachment; filename="peach-{renderId}.mp4"`; clean download only if unlocked (or preview 720p free)
- [ ] Share: `/jobs/[id]` link is private (owner-only) by default; "Share render" creates a share token (`render_shares` table) with revocable public signed link — decide whether sharing is in scope for launch (audit flagged the fake "Share link copied" toast)

### 8.9 Quality gates (automated, per render)

- [ ] Face similarity (identity embed of output frame vs reference photo) ≥ per-scene threshold → else retry once with fallback provider/seed, then fail with `IDENTITY_LOW`
- [ ] Moderation score under limit (§9) → else `blocked` (auto) or `failed` (`moderation_reject`)
- [ ] Technical checks: duration within ±0.5 s of requested; ≥ requested resolution; audio stream present; not all-black; file size sane; ffprobe exit 0
- [ ] Golden set regression: `tests/pipeline/golden/` — 5 photos × 3 scenes, scores recorded; any model/config change must re-run and be compared
- [ ] Human review sheet (contact sheet of golden set) attached to each model upgrade MR

### 8.10 Cost, quotas & performance

- [ ] Every render stores `provider`, `provider_job_id`, `provider_cost_usd`, stage timings (in `render_events.data`)
- [ ] Admin cost dashboard: $/render by capability/scene, Peach revenue vs provider cost, margin per plan
- [ ] Provider budget alert (RunPod + fallback API) when daily spend exceeds threshold; auto-pause non-essential freeform tiers if needed
- [ ] Queue wait SLA: Studio/Pro priority; show honest ETA on `/jobs/[id]` from rolling average stage times (replaces the fake "in about two minutes" if reality differs — update marketing copy to match measured p50/p90)
- [ ] Target perf budget on RunPod: p50 end-to-end ≤ 2 min for 8 s scene (warm), p90 ≤ 4 min; cold start measured and mitigated with keep-warm

**DoD:** three renders created from the UI — (a) preset 8 s scene with 1 photo, (b) 15 s Duo scene with 2 photos on Studio, (c) freeform 12 s with reference video, plus (d) photo mode — produce downloadable MP4/still files in R2 that play in Chrome/Safari with audio, preview is watermarked 720p, clean 1080p becomes downloadable after unlock (200/400 Peaches), failures refund automatically, and `provider_cost_usd` is recorded for each.
---

## Phase 9 — Moderation, Safety & Consent (1 week, starts with Phase 8)

**Goal:** adult-adjacent product safety: nothing reaches "ready" without a policy check, and the `blocked` state becomes a real workflow.

- [ ] Input checks at upload: NSFW classifier on photos (store scores on `photos`), face count/quality, optional minor-age estimator (err on safe side → flag for review), optional public-figure similarity (store score; policy: allow or flag — document)
- [ ] Output checks before publishing: sample frames (e.g. 1 fps) through NSFW + artifact classifier, face similarity, dark/black frames; aggregate score into `renders.moderation jsonb`
- [ ] Thresholds in config (`lib/server/moderation/config.ts`): pass / review / reject bands; scene-level overrides if a scene is intentionally sensual
- [ ] Auto `blocked`: score in review band or rule hit → status `blocked`, reason in `moderation_reviews`, user sees "Under review" on `/jobs/[id]` with honest ETA; Peaches remain held (not captured) until decision
- [ ] Admin moderation queue (real data): list `blocked` renders with poster frame, scores, user, scene; actions **Approve** (`blocked → ready`, capture hold, notify) and **Reject** (`blocked → failed`, refund, notify with reason); audit log
- [ ] `/jobs/[id]` `blocked` view (fixes audit issue: blocked render currently falls through to unlock CTA)
- [ ] Text moderation for freeform prompts (blocked-word list + optional LLM check): reject before spending Peaches with clear message and no charge
- [ ] Report flow: `POST /api/reports` (real `PS-#####` reference, email confirmation, admin queue); "Report a problem" on a render; take-down workflow removes outputs from R2/CDN and marks render `removed`
- [ ] Consent: `photos.consent_confirmed_at` stamped when user ticks the consent box; consent text version recorded; copy "Only upload photos of adults who have given you permission" stays
- [ ] 18+ enforcement: age confirmation required before first render (server check: `age_confirmed_at` not null, else 403 `AGE_NOT_CONFIRMED` → AgeGate); region-specific age-verification needs noted (e.g. UK/US states) — decide scope
- [ ] Retention: policy for inputs (keep while render exists / allow delete any time), deleted accounts purge within X days, logs contain no PII
- [ ] Abuse limits: max uploads/day, max freeform prompt length, rate limits, duplicate-submission detection, banned-user flag (`profiles.suspended_at`)

**DoD:** a deliberately bad output is auto-blocked, appears in `/admin` Moderation, and can be approved (user gets it) or rejected (user refunded); the user's `/jobs/[id]` always shows a truthful state; a report creates a real ticket with reference and reaches the admin queue.

---

## Phase 10 — Notifications & Messaging (0.5–1 week)

**Goal:** every event that matters reaches the user in-app, by email, and (if connected) on Telegram.

- [ ] `POST /api/notifications` internal service: insert row → Supabase Realtime broadcast to owner → optional email/Telegram fan-out queued as `notify.send`
- [ ] `GET /api/notifications?cursor=`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read`
- [ ] `app/notifications/page.tsx`: real data, unread styling, links (`href`), mark-all-read; Navbar bell badge from real unread count
- [ ] Events wired: `render_ready`, `render_failed` + `refund`, `render_blocked`, `peaches_added` (purchase, allowance, flash, referral), `plan` change, `payment_failed`, `invite_reward`, `account_deleted`, `support_reply`
- [ ] Email (Resend + React Email templates in `emails/`): OTP code (or Supabase SMTP), welcome, render ready (with poster + link), render failed/refunded, receipt/payment failed, plan change/cancel, referral reward, account deletion confirmation, support acknowledgment
- [ ] "Email me when it's ready" per-render flag respected (checked in `notify.send`)
- [ ] Notification preferences (`profiles.notification_prefs`: product updates, email receipts/transactional always on, marketing opt-in) honoured by `notify.send`; unsubscribe link (tokenised) for marketing
- [ ] Telegram bot (flag `telegramBot`): account link (`/start <token>`), signed-in login via Login Widget, "Your render is ready" message with deep link `/jobs/:id`, disconnect; bot webhook `POST /api/webhooks/telegram` with secret token
- [ ] Web push (optional): VAPID keys, `public/sw.js` push handler + `push_subscriptions` table; or explicitly defer to post-launch
- [ ] Announcement / flash offer: `flash_campaigns.ends_at` drives the 48 h countdown; announcement bar copy driven by flag/campaign not hard-coded

**DoD:** a render finishing while the tab is closed produces an in-app notification on next open + an email (test inbox) + a Telegram message if linked; turning "Email me when it's ready" off suppresses the email only; clicking a notification opens the right page.

---

## Phase 11 — Frontend Integration (runs 6–9, interleaved with Phases 4–10)

**Goal:** no `localStorage` business state remains; every screen reads/writes the API.

### 11.1 Data layer

- [ ] Add TanStack Query (or SWR) + typed API client `lib/api/client.ts` with error normalisation (`INSUFFICIENT_PEACHES`, `PLAN_LOCKED`, `AGE_NOT_CONFIRMED`, …)
- [ ] `UserProvider` → thin wrapper over `GET /api/me` (profile, plan, balance, unread count) + Supabase auth session; mutations call APIs and invalidate
- [ ] `RendersProvider` → `GET /api/renders` + realtime subscription on the user's `renders`; `updateRender` mutations gone from client
- [ ] `PhotosProvider` → `GET /api/photos` + upload flow (presign → PUT → finalize → poll `photo` status)
- [ ] `track()` (`lib/analytics.ts`) → `POST /api/events` (batched, `sendBeacon`) + PostHog client, same 16 `StudioEvent` names; server emits the authoritative business events
- [ ] `flags.ts` → server flags (`/api/flags`, cached); kill-switches work without deploy
- [ ] Remove `resetDemo` from the signed-in menu (or gate behind `?demo=1` + staging seed)
- [ ] Error boundaries + loading skeletons per route; optimistic updates only for safe UI state (e.g. read toggles)

### 11.2 Route-by-route

- [ ] `/` (home): scenes from DB/RSC; category/length/cast/sort/plan filters; pricing section copy matches server pricing; "Try free" badge real
- [ ] `/scenes/[slug]`: real preview video/poster, related scenes, CTA respects plan lock
- [ ] `/create/[sceneId]`: real photo pick (saved/upload), quote from `/api/quote`, plan-lock upsell, consent required, `POST /api/renders` → `/jobs/:id`; handle `INSUFFICIENT_PEACHES` with top-up link
- [ ] `/create/freeform`: real quote incl. reference video seconds, server-side length/quality locks per plan, photo + prompt validation, photo mode; fix slider tick math (audit)
- [ ] `/jobs/[id]`: realtime progress, real player, download (signed), unlock clean (server charge), email toggle (persisted), `blocked` / `failed` / `canceled` / `queued` views, share (if in scope), retry action (new render from same inputs)
- [ ] `/library`: server pagination, filters, search, delete with confirm dialog, real posters; empty state for new users
- [ ] `/peaches`: balance + ledger from API, plans/packs from catalog, Telegram Stars invoice deep-link + crypto invoice modal (address/QR + status polling), renewal/cancel controls, flash claim from server, referral summary, checkout success/cancel banners
- [ ] `/account`: profile edit, saved photos CRUD, privacy & data (export download, delete account flow), 18+ status, Telegram connect, preferences, language (persist to `profiles.locale`)
- [ ] `/invite` (and `/invite/[code]`): real referral link and stats, share buttons with real URL
- [ ] `/notifications`, `/support` (real tickets + history from API), `/report` (real submit), `/faq` `/safety` `/terms` `/privacy` copy updated
- [ ] `/[auth]`: real sign-in/up (Google, Telegram, email OTP); `next` redirect preserved; signed-in user visiting `/signin` redirects
- [ ] `/admin`: real Overview/Scenes/Jobs/Events/Moderation/Settings (see Phase 12)
- [ ] `AgeGate`, `GrowthOverlays`: server-aware (age status from profile), no double-modal stacking (audit issue), install prompt real
- [ ] PWA: `public/sw.js` cache strategy for shell/static assets, offline fallback page, manifest icons/theme colour updated to final palette; `viewport.themeColor` in `app/layout.tsx` currently `#FF8A65` → update with token pass
- [ ] i18n: keep client-side dictionary or move to URL-prefixed routes (`/es`, `/de`, `/fr`) for SEO — decide; at minimum persist locale and translate new strings; note `lib/i18n.tsx` has encoding mojibake in source ("EspaÃ±ol") — fix to proper UTF-8

**DoD:** wiping browser storage does not change any account state; two browsers show the same library/balance/notifications; no page reads or writes business data from `localStorage`; search for `"demo"` / `"prototype"` in `app/` returns only intentional dev copy.

---

## Phase 12 — Admin Console, Analytics & Operator Tooling (1 week)

**Goal:** operators can run the business without touching SQL.

- [ ] Admin APIs under `/api/admin/*` — all check `role in (operator, admin)`; mutations write `admin_audit_log`
- [ ] **Overview:** users, active subscriptions, MRR, renders today/7 d, success rate, queue depth, p50/p90 render time, provider spend today/7 d, margin, blocked count, open reports/support — all real queries
- [ ] **Jobs:** paginated renders with filters (status, source, provider, user, date), detail drawer with `render_events` timeline, outputs, moderation scores, provider cost; actions: retry (new attempt), requeue, cancel, refund, unlock, force-fail
- [ ] **Moderation:** queue of `blocked` renders with frames + scores; approve/reject with note
- [ ] **Scenes:** CRUD, publish/archive, assets, `scene_versions` (set active, compare, rollback)
- [ ] **Users:** search, view profile/subscription/balance/ledger, grant/refund Peaches, suspend/unsuspend, impersonate (read-only)
- [ ] **Events:** real analytics events (filter by event/user/date) + PostHog link
- [ ] **Reports & Support:** ticket lists with status changes, reply (email via Resend), internal notes
- [ ] **Settings:** feature flags, flash campaign dates/amount, pricing catalog view, provider routing view, moderation thresholds
- [ ] Events schema documented (`docs/analytics-events.md`) matching `StudioEvent` list + new ones (`render_failed`, `render_blocked`, `render_refunded`, `render_stage_changed`, `plan_changed`, `subscription_canceled`, `photo_uploaded`, `photo_rejected`, `flash_bonus_claimed`…)
- [ ] Funnels/dashboards in PostHog: visit → signup → create_started → render_started → render_completed → unlock_clicked → checkout_completed; retention; referral conversion
- [ ] Admin console usable on mobile (tables → cards; audit item about `/admin` mobile tables)

**DoD:** operator can find a failed render, see why it failed from `render_events`, refund it, and see the audit log entry — all in the UI; numbers on Overview match SQL reconciliation.
---

## Phase 13 — Security, Privacy & Compliance (1 week, ongoing)

**Goal:** user photos and intimate renders are as protected as a bank would keep them.

### 13.1 Application security

- [ ] All API inputs validated with `zod` schemas; shared schemas between client and server; reject unknown fields on money/render routes
- [ ] Authn on every route handler + ownership checks (`render.user_id === user.id`) — never rely on UUID secrecy
- [ ] RLS enabled on every table; test with anon key that cross-user reads return 0 rows
- [ ] Service-role key only in server env (never `NEXT_PUBLIC_`); Supabase anon key is the only public key
- [ ] Signed URL TTL 10–15 min; no permanent public URLs for user media; R2 bucket private + no listing
- [ ] Rate limiting: auth OTP, render creation, upload presign, quote, report, support, flash claim (edge middleware or Upstash/Postgres bucket)
- [ ] CSRF/origin checks on state-changing handlers; webhook signature verification (NOWPayments HMAC-SHA512, Telegram secret token, provider, Resend events if used)
- [ ] Security headers in `next.config.mjs` (`headers()` exists — extend): CSP (script/style/img/media/connect allowlists incl. R2, Supabase, PostHog, Telegram), `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS; add `Content-Security-Policy-Report-Only` first
- [ ] Prompt injection hygiene: user freeform prompts never reach shell/ffmpeg without allowlisted parameters; filenames sanitised; ffmpeg args built as arrays, never string-concatenated
- [ ] Dependency audit (`pnpm audit`), secret scanning in CI (gitleaks), no secrets in client bundle
- [ ] Suspicious-activity rules: many signups same device, OTP brute force (per-email + per-IP limits), balance manipulation attempts logged
- [ ] Admin action audit log covers every mutation; admin sessions shorter-lived
- [ ] Webhook + callback URL allowlist for provider callbacks; verify HMAC

### 13.2 Privacy & data protection

- [ ] Data map (`docs/privacy/data-map.md`): what is collected, why, where stored (Supabase region, R2 location), who processes it (NOWPayments/Cryptomus/BTCPay, Fragment, Resend, RunPod, PostHog, Telegram, Vercel), retention
- [ ] Photos: "used only to create your video" — inputs kept until user deletes them or account deletion; no training on user photos without opt-in (state it)
- [ ] Renders: stored until user deletes; deleted account purge within 30 days; R2 object lifecycle + DB purge job for soft-deleted rows
- [ ] User rights: export (JSON + media zip links), deletion (full cascade), correction (profile edit), consent withdrawal
- [ ] Encryption: TLS everywhere, R2 + Supabase encryption at rest; database backups encrypted
- [ ] Logging: no photo URLs with tokens, no emails in plain logs (mask), Sentry `beforeSend` scrubbing
- [ ] Cookie/consent: analytics consent respected (`peach-account-preferences-v1` → `profiles.notification_prefs` / consent table); PostHog only after consent if required in region
- [ ] Adult content specifics: confirmation of 18+ on signup and before render; consent that uploader has permission; recording/retention of both; statement of no-real-people-without-consent
- [ ] Legal pages updated: `/terms` (subscription, Peaches expiry, refund policy, acceptable use, adult content), `/privacy` (real processors, retention, rights, region), `/safety`, `/faq` — remove all "prototype/demo" text; add Processing Agreement links (Sub-processors)
- [ ] Payment compliance: crypto invoice USD fair-value accounting at receipt, Stars revenue + withdrawal records (Fragment/TON, ~21-day hold), refund policy, adult-content rules and 18+ verification requirements in target markets (no card-network rules needed)
- [ ] Take-down / DMCA / likeness complaint workflow documented + support email alias (e.g. support@ and legal@)

**DoD:** security checklist executed on staging (cross-user access, signed URL expiry, OTP brute force, webhook signature, CSP violations = 0), legal pages reviewed and free of demo copy, deletion of a test account removes every DB row and R2 object within the job run.

---

## Phase 14 — Observability, Reliability & Ops (0.5–1 week, ongoing)

- [ ] Sentry for Next.js (client, server, edge) and worker (`worker/`), release tagging, source maps
- [ ] Structured JSON logs (pino) with `requestId`, `userId`, `renderId`; shipped to log drain (Axiom/Better Stack/Grafana Loki)
- [ ] Metrics: queue depth, renders by status, stage durations p50/p95, provider error rate, provider spend, photo pipeline failures, webhook failures, checkout conversion (Stars vs crypto)
- [ ] Dashboards: "Pipeline health" (queue depth, failure %, p95 time, provider costs), "Business" (signups, renders, revenue, refunds), "Infra" (DB connections, R2 ops, worker restarts)
- [ ] Alerts (to email/Telegram/Slack): queue stuck > 5 min, failed render rate > 10 % (15 min window), provider error spike, payment webhook failures (Stars / NOWPayments), stuck `processing` > timeout, daily provider spend > budget, DB disk > 80 %, expired cert
- [ ] Uptime checks on `/`, `/api/health` (checks DB, R2, queue, Telegram Bot API + crypto gateway reachability), worker `/health`; public or internal status page
- [ ] Backups: Supabase PITR / daily backups, R2 versioning (or replication for renders), monthly restore drill documented in `docs/runbooks/restore.md`
- [ ] Runbooks: stuck render, provider outage (switch routing to fallback), payment webhook backlog (Stars / NOWPayments), refund storm, leaked key rotation, R2 outage, Supabase failover, Telegram bot down
- [ ] Cron health: `ledger.expire`, `render.reaper`, `reconcile.daily` (ledger balance check, orphan R2 objects, stuck `uploading` photos, stale `queued` renders, subscription vs profile plan mismatch) with alert on mismatch
- [ ] Cost monitoring: RunPod GPU-hours, provider API spend, R2 storage/ops, Supabase, Resend, Vercel — monthly budget alerts
- [ ] On-call rotation / escalation (even if solo: documented "who gets the alert")

**DoD:** killing the worker, corrupting a render row to `processing` with old `updated_at`, and sending a fake NOWPayments IPN / Telegram Stars payment all produce visible alerts or successful automatic recovery; restore drill from backup succeeds.

---

## Phase 15 — Testing & QA (continuous; gate at end of each phase)

### 15.1 Unit (Vitest)

- [ ] Pricing: every branch of `quoteFor`, `cleanUnlockCost`, `freeformQuote`, `freeformPlanLocked` (table-driven)
- [ ] Ledger: hold → capture; hold → release; hold after capture → refund; expiry FIFO; lots soonest-expiry first; idempotent replays; concurrency (50 parallel spends, balance never negative)
- [ ] State machine: legal/illegal transitions; side effects fire once
- [ ] Referral: reward only on invitee's first ready render; self-referral blocked
- [ ] Provider adapter: response parsing, error mapping, cost estimate
- [ ] Quota/entitlement: Starter vs Studio vs Pro locks for every capability

### 15.2 Integration (test DB: local Supabase, test queue, MinIO/S3 mock or real R2 test bucket)

- [ ] Route handler tests: `/api/renders` create (validation, hold, idempotency, 402 paths), `/api/quote`, `/api/photos/*`, `/api/renders/:id/unlock`, `/api/flash/claim`, `/api/admin/*`
- [ ] Payment webhook fixtures: NOWPayments `waiting|confirming|confirmed|finished|partially_paid|expired|failed`, Telegram `pre_checkout_query` + `successful_payment` (incl. recurring), duplicate delivery, bad HMAC
- [ ] Orchestrator integration with MockProvider + real ffmpeg: full state progression, artifact existence in R2, DB rows correct
- [ ] RLS tests: user A vs user B vs anon for every table
- [ ] Cron function tests: expiry, reaper, reconcile

### 15.3 End-to-end (Playwright — reuse the existing capture tooling in `.shots/`)

- [ ] Signup (OTP) → age gate → free trial render on Soft focus → job page → preview plays → unlock clean → library shows render → download
- [ ] Top-up pack purchase (Telegram Stars test bot + NOWPayments sandbox/testnet invoice) → balance updated → freeform 12 s (Studio upgrade flow) renders → photo mode works
- [ ] Failure path: simulated provider failure → refund visible in ledger + notification + email
- [ ] Blocked path: auto-block → `/jobs/[id]` blocked view → admin approve → ready; admin reject → refund
- [ ] Referral: invite link → second user signs up → completes first render → both get 100 Peaches
- [ ] Account deletion → signed out → login shows fresh empty state
- [ ] Signed-out gates on `/library`, `/account`, `/peaches`, `/admin`
- [ ] Language switch persists across reload; locale-specific strings render without mojibake
- [ ] Accessibility: axe scan on all 20 routes (0 critical), contrast + 44 px tap-target audit re-run with the existing audit script and compared against `UI-UX-AUDIT.md` baseline

### 15.4 Pipeline quality & load

- [ ] Golden-set test (5 photos × 3 scenes) run on every model/workflow change; scores recorded; visual contact sheet reviewed
- [ ] Load test: 50 concurrent render creations drain within SLA; 200 concurrent quote requests p95 < 300 ms
- [ ] Long-run soak: 24 h staging queue with mixed traffic — no stuck jobs, no leaked temp files, no balance drift
- [ ] Billing reconciliation script runs nightly in CI/staging and passes

**DoD:** CI runs unit + integration on every MR; e2e suite green on preview deploy; staging soak test passes; UI audit script shows contrast failures 0 and tap-target failures 0.

---

## Phase 16 — Deployment & Environments (0.5–1 week)

- [ ] Environments: `local` · `preview` (MR) · `staging` · `production`
- [ ] Vercel project (web) with env vars per environment; preview URLs passed to Supabase redirect allowlist and Telegram/Google callbacks dynamically
- [ ] Supabase: staging + prod projects; migrations applied via CI (`supabase db push --linked` or drizzle migrate) with manual approval for prod
- [ ] R2: buckets + CORS + lifecycle per environment; separate API tokens for staging/prod
- [ ] Worker: container image (GitHub/GitLab registry) deployed to Fly.io/Railway/Render/VPS for staging + prod; rollback = previous image tag; single-instance lock for cron queues (pg-boss handles)
- [ ] RunPod: separate endpoints/network volumes per env (or single prod endpoint with staging quota); spend limits set
- [ ] Telegram bot: separate dev/staging/prod bots (or env-prefixed payloads) + webhook secret per env; NOWPayments: sandbox key for staging, live key for prod, IPN URL per env; local tunnel (cloudflared/ngrok) documented for webhooks
- [ ] Domain, DNS, TLS; email DNS records SPF/DKIM/DMARC for Resend; reply-to support address; DMARC p=none → quarantine after warmup
- [ ] Telegram bot webhook set to prod URL; Google OAuth redirect URIs for all envs
- [ ] PostHog project per env (or env super-property); Sentry env tags
- [ ] CI/CD (`.gitlab-ci.yml`): lint → typecheck → unit → build → integration (with service containers) → deploy staging → e2e staging → manual promote prod → smoke tests prod
- [ ] Feature flags default-off for risky features (freeform 30 s, photo mode, sharing) → staged rollout
- [ ] Rollback plan: Vercel instant rollback, worker image tag, forward-only DB migrations (expand → migrate → contract)
- [ ] Seed staging with demo/sample scenes + sample users (never prod)

**DoD:** merge to `main` deploys staging automatically; promoting to prod is one manual step; a rollback of web + worker is rehearsed in < 10 minutes; prod smoke test (health + quote + scene list) passes after deploy.

---

## Phase 17 — Launch Checklist & Post-Launch (final week)

### 17.1 Launch readiness

- [ ] All "demo/prototype/mock/123456" copy gone from `app/` (grep check in CI)
- [ ] All 48 scenes (or launch subset) have real preview video + poster; the 3–5 hero scenes used in marketing are pipeline-tested
- [ ] Real end-to-end live-mode test: one small real Telegram Stars payment (pack), one small real crypto payment (pack), one plan pass purchase, one refund, one real render per capability (scene 8 s, scene 15 s Duo, freeform 8 s, freeform 15 s, freeform 30 s with ref video, photo mode), one unlock, one forced failure → auto-refund, one blocked → approve, one blocked → reject → refund
- [ ] Pricing page, FAQ, Terms, Privacy, Safety, Support, Report pages final; support email monitored; auto-reply on
- [ ] Legal entity / merchant descriptor / tax settings final; invoices correct
- [ ] Performance: Lighthouse ≥ 90 performance/accessibility on `/`, `/scenes/[slug]`, `/create/*`; LCP < 2.5 s; scene previews lazy-load; no CLS from video cards
- [ ] Mobile: full happy path on iOS Safari + Android Chrome (video playback, uploads, checkout)
- [ ] Security checklist re-run on prod config; CSP live; secrets rotated from any dev values
- [ ] Backups on + restore verified; alerts routed to a channel someone reads
- [ ] Provider credits/limits sufficient; RunPod max workers + budget cap set; fallback provider key active
- [ ] Status page / incident comms template ready
- [ ] Rollback rehearsed; on-call named for launch week

### 17.2 Soft launch → public launch

- [ ] Beta cohort (10–20 users): invite by code, watch funnel, collect feedback, fix top 3 issues
- [ ] Measure: render success rate (target ≥ 95 %), p50/p90 time, provider cost per render, identity-likeness complaints, refund rate, checkout conversion, activation (first render within 24 h of signup)
- [ ] First 72 h watch: queue depth, failures, payment webhooks (Stars / NOWPayments), emails deliverability (bounces/spam), support inbox, provider spend vs budget
- [ ] Post-launch backlog: HLS streaming, share links, web push, annual plans promo, more languages, scene requests, batch renders, 4K tier

**Project is "complete" when:** every box in Phases 0–17 is ticked, the DoD of each phase was demonstrated on staging, and a real user can go from landing page → sign up → pay → upload photo → get a real personalized video → unlock clean 1080p in their library without any mocked data.
---

## Appendix A — Environment Variables (`.env.example`)

```bash
# App
NEXT_PUBLIC_APP_URL=http://localhost:3110

# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=            # server only, never NEXT_PUBLIC_
DATABASE_URL=                         # Postgres connection string (Drizzle / worker / scripts)

# Cloudflare R2
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_UPLOADS=peach-uploads-dev
R2_BUCKET_RENDERS=peach-renders-dev
R2_BUCKET_SCENES=peach-scenes-public-dev
R2_PUBLIC_SCENES_URL=
R2_SIGNED_URL_TTL_SECONDS=900

# Payments — Telegram Stars (in-Telegram, XTR)
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
TELEGRAM_WEBHOOK_SECRET=
NEXT_PUBLIC_TELEGRAM_BOT_USERNAME=
# Per-SKU Star prices live in lib/server/catalog.ts; optional overrides:
STARS_PRICE_PACK_500=
STARS_PRICE_PACK_1200=
STARS_PRICE_PACK_3000=
STARS_PRICE_STARTER_MONTHLY=
STARS_PRICE_STUDIO_MONTHLY=
STARS_PRICE_PRO_MONTHLY=
# Withdrawal is manual via Fragment (TON); no API key required

# Payments — Crypto: NOWPayments derived-address (non-custodial) mode
NOWPAYMENTS_API_KEY=
NOWPAYMENTS_IPN_SECRET=
NOWPAYMENTS_API_URL=https://api.nowpayments.io/v1
CRYPTO_PAYOUT_ADDRESS_USDT_TRC20=
CRYPTO_PAYOUT_ADDRESS_USDC_ERC20=
CRYPTO_PAYOUT_ADDRESS_ETH=

# Email (Resend)
RESEND_API_KEY=
EMAIL_FROM="Peach Studio <hello@peach.studio>"
EMAIL_REPLY_TO=support@peach.studio
# Supabase Auth SMTP can point at Resend SMTP instead of RESEND_API_KEY in auth

# Telegram Login Widget — same bot token as Payments above
# After linking, store per-user telegram_user_id in profiles

# Google OAuth (configured in Supabase dashboard; listed for reference)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Providers — RunPod Serverless (primary: Wan 2.2 Remix v3 / ComfyUI)
RUNPOD_API_KEY=
RUNPOD_ENDPOINT_SCENE=
RUNPOD_ENDPOINT_FREEFORM=
RUNPOD_ENDPOINT_REFVIDEO=
RUNPOD_ENDPOINT_PHOTO=
RUNPOD_WEBHOOK_SECRET=

# Providers — adult-friendly fallback (at least one; hosted SFW APIs like Kling/Seedance block adult content)
SPICYAPI_KEY=
FAL_KEY=
REPLICATE_API_TOKEN=

# Worker
WORKER_CONCURRENCY=2
WORKER_HEARTBEAT_SECONDS=30
RENDER_TIMEOUT_SECONDS=900
PIPELINE_MOCK=false
PIPELINE_MOCK_MS=10000
FFMPEG_PATH=ffmpeg
FFPROBE_PATH=ffprobe
COMFY_URL=http://127.0.0.1:8188
COMFY_TIMEOUT_SECONDS=1200
COMFY_POLL_INTERVAL_SECONDS=2
COMFY_INPUT_SUBFOLDER=peach
PEACH_HTTP_TIMEOUT_SECONDS=300

# Moderation & media limits
MODERATION_NSFW_THRESHOLD_PASS=0.35
MODERATION_NSFW_THRESHOLD_REVIEW=0.65
IDENTITY_SIMILARITY_MIN=0.55
FACE_MIN_PIXELS=160
PHOTO_MAX_BYTES=15728640
REFVIDEO_MAX_SECONDS=5
REFVIDEO_MAX_BYTES=52428800

# Analytics & errors
NEXT_PUBLIC_POSTHOG_KEY=
NEXT_PUBLIC_POSTHOG_HOST=
SENTRY_DSN=
NEXT_PUBLIC_SENTRY_DSN=
```

---

## Appendix B — API Surface (v1)

| Method | Route | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | public | DB + R2 + queue + Telegram + crypto gateway reachability |
| GET | `/api/flags` | public | feature flags |
| GET | `/api/scenes` | public | published scenes (filters: category, length, cast, sort, plan, cursor) |
| GET | `/api/scenes/[slug]` | public | scene detail + related |
| POST | `/api/quote` | public | server price for a scene/freeform/photo request (+ lock + trial + affordability) |
| GET | `/api/billing/catalog` | public | plans, packs, prices, intervals (cents) |
| GET | `/api/me` | user | profile, plan, balance, unread count, flags |
| PATCH | `/api/me` | user | display name, locale, notification prefs |
| GET | `/api/me/export` | user | JSON data export |
| DELETE | `/api/me` | user | delete account (cascade + R2 purge + cancel Stars sub / auto-renew) |
| GET | `/api/me/peaches` | user | balance, allowance, cycle, lots, ledger (paginated) |
| POST | `/api/events` | public/user | analytics batch (consent-gated) |
| POST | `/api/photos/presign` | user | presigned R2 PUT for a photo |
| POST | `/api/photos/[id]/finalize` | user | process uploaded photo (face detect, thumb) |
| GET | `/api/photos` | user | saved photos |
| DELETE | `/api/photos/[id]` | user | delete photo + objects |
| PATCH | `/api/photos/[id]` | user | consent / label |
| GET | `/api/photos/[id]/url` | user | signed URL (thumb / processed) |
| POST | `/api/uploads/ref-video/presign` | user | presigned PUT for freeform reference video |
| POST | `/api/uploads/ref-video/[id]/finalize` | user | ffprobe duration validation |
| POST | `/api/renders` | user | create render (validate, price, hold, enqueue) → 202 |
| GET | `/api/renders` | user | library list (status, source, search, cursor) |
| GET | `/api/renders/[id]` | user | render detail + events + outputs + signed URLs |
| PATCH | `/api/renders/[id]` | user | email-me-when-ready toggle |
| POST | `/api/renders/[id]/unlock` | user | unlock clean 1080p (charge 200/400) |
| POST | `/api/renders/[id]/retry` | user | new render from same inputs |
| POST | `/api/renders/[id]/cancel` | user | cancel while queued |
| DELETE | `/api/renders/[id]` | user | delete render + outputs |
| GET | `/api/renders/[id]/url` | user | signed URL `kind=preview|clean|poster|download` (clean requires unlocked) |
| POST | `/api/renders/[id]/share` | user | create/revoke share token (if in scope) |
| GET | `/api/share/[token]` | public | read-only shared render metadata + signed URL |
| GET | `/api/notifications` | user | list |
| POST | `/api/notifications/read-all` | user | mark all read |
| POST | `/api/notifications/[id]/read` | user | mark one read |
| POST | `/api/flash/claim` | user | claim flash bonus (server campaign window) |
| GET | `/api/flash` | user | campaign status + claimed + endsAt |
| GET | `/api/referral` | user | code, stats, invited list |
| POST | `/api/referral/claim?ref=` | public/user | record signup attribution |
| POST | `/api/billing/stars-invoice` | user | Telegram Stars invoice link (`createInvoiceLink`, XTR) for a pack or plan pass/subscription |
| POST | `/api/billing/crypto-invoice` | user | NOWPayments (or backup) invoice for a pack or plan; returns address/amount/QR/expiry |
| GET | `/api/billing/orders/:id` | user | order status polling (pending → confirming → paid) for checkout screens |
| POST | `/api/billing/renew` | user | start a renewal invoice for an expiring plan pass |
| POST | `/api/webhooks/nowpayments` | signed | Crypto IPN (HMAC-SHA512) → confirm order → grant Peaches/plan |
| POST | `/api/webhooks/telegram` | signed | Telegram bot updates |
| POST | `/api/webhooks/provider/[provider]` | signed | GPU provider job callbacks |
| POST | `/api/support` | user/public | create ticket (`PS-#####`) → email + admin queue |
| GET | `/api/support` | user | own tickets |
| POST | `/api/reports` | user/public | create report (real reference) |
| GET | `/api/admin/overview` | operator | KPIs |
| GET | `/api/admin/renders` | operator | paginated jobs + filters |
| GET | `/api/admin/renders/[id]` | operator | job detail + events + outputs |
| POST | `/api/admin/renders/[id]/refund` | operator | refund failed render |
| POST | `/api/admin/renders/[id]/retry` | operator | requeue / new attempt |
| POST | `/api/admin/renders/[id]/decision` | operator | moderation approve/reject |
| GET/POST/PATCH | `/api/admin/scenes[/:id]` | operator | scene CRUD, publish/archive |
| POST | `/api/admin/scenes/[id]/versions` | admin | add/activate scene version |
| GET | `/api/admin/users` | operator | search users |
| POST | `/api/admin/users/[id]/peaches` | operator | grant / refund Peaches |
| POST | `/api/admin/users/[id]/suspend` | operator | suspend / unsuspend |
| GET | `/api/admin/events` | operator | analytics events |
| GET/PATCH | `/api/admin/flags` | admin | feature flags |
| GET | `/api/admin/audit` | operator | audit trail |

---

## Appendix C — Database Tables At A Glance

| Group | Tables |
|---|---|
| Identity | `profiles`, `subscriptions`, `orders` |
| Peaches | `peach_ledger`, `peach_lots`, `peach_holds`, `peach_balances` (cache), `flash_campaigns`, `flash_claims` |
| Catalog | `scenes`, `scene_categories`, `categories`, `scene_assets`, `scene_versions`, `scene_prices` |
| Uploads | `photos`, `upload_sessions` |
| Renders | `renders`, `render_inputs`, `render_events`, `render_outputs`, `moderation_reviews`, `render_shares` (optional) |
| Engagement | `notifications`, `referrals`, `support_tickets`, `reports`, `analytics_events`, `feature_flags`, `admin_audit_log`, `payment_events` |

---

## Appendix D — Enums & State Machines

**`renders.status`** — `queued → preprocessing → rendering → postprocessing → moderating → ready`; branches: `failed` (any stage), `blocked` (moderation review; resolves to `ready` or `failed`), `canceled` (queued only).

**`renders.source`** — `scene` · `freeform` · `photo`. **`renders.kind`** — `video` · `photo`. **`renders.quality`** — `480p` · `720p` · `1080p`.

**`peach_ledger.type`** — `plan_allowance` · `pack_purchase` · `flash_bonus` · `referral_bonus` · `admin_grant` · `render_spend` · `clean_unlock_spend` · `render_refund` · `admin_refund` · `expiry` · `chargeback` · `adjustment`.

**`peach_holds.status`** — `held` → `captured` | `released`.

**`photos.status`** — `uploading` → `processing` → `ready` | `rejected`; `deleted` (soft delete).

**`profiles.role`** — `user` · `operator` · `admin`. **`profiles.plan`** — `starter` · `studio` · `pro`.

**`subscriptions.status`** — `pending` · `active` · `past_due` · `expired` · `canceled`. **`orders.provider`** — `telegram_stars` · `nowpayments` · `cryptomus` · `btcpay` · `manual`. **`orders.status`** — `pending` → `confirming` → `paid` | `partial` | `expired` | `refunded` | `failed`.

**`referrals.status`** — `invited` → `joined` → `first_render_done` → `rewarded`.

**Compute costs in Peaches vs storage:** Peaches are integers only (never floats). Provider costs are stored in USD separately (`provider_cost_usd`).

---

## Appendix E — Suggested 12-Week Sprint Plan

| Sprint | Weeks | Phases | Milestone / demo at the end |
|---|---|---|---|
| S0 | 0 | Decisions (§2), Phase 0 | Clean repo, CI green, strict TS |
| S1 | 1–2 | Phase 1, Phase 2 | Supabase schema live; real Google/OTP sign-in; RLS proven |
| S2 | 3–4 | Phase 3, Phase 4, Phase 5 | Real photo upload + face detect; ledger with holds/expiry; scenes in DB |
| S3 | 5–6 | Phase 6, Phase 7 (start), Phase 8.2–8.3 | Telegram Stars + crypto test purchase works; pg-boss queue + orchestrator running with MockProvider; RunPod Wan 2.2 endpoint benchmarked |
| S4 | 7–8 | Phase 8.4–8.10, Phase 9 | First real generated scene video from the UI, watermarked preview + clean master, auto-refund on failure, moderation queue |
| S5 | 9–10 | Phase 10, Phase 11 (bulk), Phase 12 | Frontend fully on APIs; notifications/email/Telegram; admin console live on real data |
| S6 | 11–12 | Phase 13–17 | Security/compliance pass, observability, e2e + soak, staging → prod soft launch → public launch |

> Phases 8 (pipeline) is the highest-risk phase — start the RunPod bake-off and model comparison in **week 2 in parallel**, not week 5. The first real end-to-end render (even ugly) should exist by end of week 5.

---

## Appendix F — Open Decisions For The Owner

- [x] Confirm stack: Supabase + Drizzle + R2 + pg-boss + RunPod Serverless (Wan 2.2 primary) + Telegram Stars + NOWPayments + Resend + PostHog — no Stripe/cards?
- [x] **Adult content confirmed (2026-12-20)** → primary = self-hosted Wan 2.2 Remix v3 on RunPod; fallback still open (adult-friendly API such as SpicyAPI vs LTX-2.5 self-hosted) + GPU budget per render
- [ ] Target GPU spend ceiling per render: Wan 2.2 14B on 24 GB Serverless (≈ $1.34/hr) ≈ $0.03–0.25 for an 8 s clip depending on steps/resolution — set ceiling (e.g. ≤ $0.25 for 8 s, ≤ $0.60 for 15 s)
- [ ] Output format: portrait 9:16 only, or per-scene orientation? Audio: scene audio vs generated/ambient?
- [ ] Bake-off fixtures: pick 5 fixture photos + 6 representative scenes (suggested: Soft focus, Last light, Velvet evening, Night bloom, Two of a kind, Electric heart)
- [x] **Payments confirmed (2026-12-20):** Telegram Stars + crypto, no cards. **Gateway: NOWPayments derived-address (non-custodial) mode. Coins: USDT-TRC20 / USDC (ERC-20) / ETH only.** Free tier: browse + one free 8 s trial render, then packs/plans.
- [ ] Still open: exact Stars prices (buyer ≈ $0.02/★ vs payout ≈ $0.013/★ via Fragment, ~21-day hold), auto-renew via Stars subscription vs manual crypto renewal, fallback gateway (Cryptomus vs BTCPay)
- [ ] Age verification depth: self-declaration checkbox vs regional ID/age-estimation vendors
- [ ] Allowance rollover policy (recommend: no rollover, expires at period end), annual plan discount (recommend: ~2 months free), Peaches expiry on purchased packs (recommend: never expire)
- [ ] Free trial: keep one free 8 s preview on one try-free scene? Any card required? (currently no)
- [ ] Share links: in launch scope or post-launch?
- [ ] Languages at launch: all 4 current (EN/ES/DE/FR) or English first?
- [ ] Operator team: who gets `/admin` roles at launch?
- [ ] Data residency: Supabase + R2 region (EU vs US) based on first market
- [ ] Support channel: hi@peach.studio / Telegram / in-app only?

---

## Appendix G — Risk Register

| Risk | Impact | Mitigation |
|---|---|---|
| GPU provider cold starts / outages | Renders stuck, refunds | Keep-warm pool, fallback provider via routing table, reaper + auto-fail/refund, honest ETA copy |
| Identity quality below expectation (uncanny face) | Churn, refunds | Bake-off before building UI, per-scene version pinning, identity similarity gate + retry, face restore, golden-set regression |
| Provider cost exceeds Peach margin | Loss per render | `provider_cost_usd` tracked per render, admin margin dashboard, budget alerts, cheaper preview-first pipeline |
| Crypto gateway / custody risk (adult-friendly) | Payments blocked or funds stuck | NOWPayments primary (adult-friendly, 0.5–1 %), non-custodial payout option, Cryptomus/BTCPay backup, invoice expiry + underpayment rules, USD value recorded at receipt |
| Telegram Stars economics (~$0.02 buy / ~$0.013 payout, 21-day hold, TON FX) | Lower margin, cash-flow lag | Price Stars SKUs with the ~35 % spread, monitor TON/Fragment withdrawal rate, do not treat Stars as primary margin source |
| Peaches double-spend / race conditions | Balance drift | Row locks / advisory locks, holds, idempotency keys, reconciliation cron + tests |
| Webhook loss leading to unpaid entitlements | Angry users | Idempotent handlers, provider retries/IPN re-send, outbox/retry queue, alerting, manual admin grant |
| Privacy leak of user photos/renders | Trust damage, legal | Private buckets, RLS, short-lived signed URLs, no-list logged tokens, cross-user tests |
| Frontend still has audit issues (contrast, tap targets, duplicate nav) | Poor conversion | Phase 0 folds `UI-UX-AUDIT.md` fixes in before wiring backend |
| Scope creep into 30 s freeform / 4K / share before core works | Delay | Launch scope = preset scenes + 8/15 s + freeform 8 s + photo mode; flag the rest off |

---

*End of checklist — tick as you go; every phase's DoD is the gate to the next phase.*