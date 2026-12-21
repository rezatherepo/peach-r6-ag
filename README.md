# Peach Studio

Turn one photo into a personalised video: pick a scene (or describe your own), add a photo, get a short studio-quality clip. Adult content (consenting adults); payments via Telegram Stars and crypto.

Built with **Next.js 16 (App Router)**, **React 19**, **TypeScript**, **Tailwind CSS v4**, **shadcn/ui (Base UI)**, **framer-motion**, **Supabase Postgres + RLS**, **Drizzle ORM**, **Cloudflare R2**, **pg-boss** and **RunPod Serverless (Wan 2.2)**.

> **Status:** the UI is a working frontend; business data is still mocked in `localStorage` until Phase 11 of the backend roadmap wires the API routes. The full plan is in [`BACKEND-CHECKLIST.md`](BACKEND-CHECKLIST.md); UI fixes are in [`UI-UX-AUDIT.md`](UI-UX-AUDIT.md) and colour tokens in [`PALETTES.md`](PALETTES.md).

## Run locally

```bash
npm install            # Node 20+ (developed on Node 26 / npm 11)
cp .env.example .env.local
npm run dev            # http://localhost:3000 (or 3110: next dev -p 3110)
```

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server / production build / serve |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run lint` | ESLint 9 flat config (`eslint-config-next` core-web-vitals + TypeScript) |
| `npm test` | Vitest: pricing rules, scene catalog source, DB migration + RLS on PGLite |
| `npm run db:seed` | Idempotent catalog seed against `DATABASE_URL` (categories, 48 scenes, flags, flash campaign) |
| `npm run db:generate` / `db:migrate` | Drizzle Kit (SQL in `supabase/migrations` stays the source of truth) |

## Architecture (target)

```
Browser (Next.js) ──► /api/* route handlers ──► Supabase Postgres (RLS) + Auth
        │                     │                         │
        │                     ├──► Cloudflare R2 (uploads, renders, scene assets)
        │                     └──► Telegram Stars / NOWPayments (USDT-TRC20, USDC, ETH) webhooks
        ▼
  pg-boss queue ──► orchestrator worker ──► RunPod Serverless ComfyUI (Wan 2.2 Remix v3)
                                        └──► ffmpeg / RIFE / Real-ESRGAN post-processing
```

- Decisions and rationale: [`docs/adr/`](docs/adr)
- Database schema, invariants and RLS: [`docs/db-schema.md`](docs/db-schema.md)
- Supabase & Auth setup runbook: [`docs/setup/supabase.md`](docs/setup/supabase.md)
- Environment contract: [`.env.example`](.env.example) + `lib/env.ts`

## Project layout

| Path | What lives there |
|---|---|
| `app/` | Routes (App Router): home, scenes, create, jobs, library, peaches, account, invite, notifications, auth, help, admin |
| `components/` | Shared UI (`peach-ui.tsx`, `photo-picker.tsx`, `growth-overlays.tsx`, `ui/*`) |
| `lib/` | Prototype contexts (`user-context`, `renders-context`, `photos-context`), catalog + pricing (`data.ts`, `pricing.ts`), `env.ts`, `flags.ts`, `analytics.ts`, `i18n.tsx` |
| `lib/db/` | Drizzle schema, DB client, seed SQL builders |
| `supabase/migrations/` | SQL migrations (`0001_init.sql`) |
| `scripts/` | `seed.ts` (catalog seed) |
| `tests/` | Vitest unit + DB migration/RLS tests |
| `docs/` | ADRs and schema docs |
| `public/` | Icons, manifest, service worker |

## Roadmap progress

- [x] **Phase 0** — repo hygiene, strict TS build, lint, tests, env contract, ADRs, CI
- [x] **Phase 1** — schema, RLS, triggers, seed, Drizzle mirror, PGLite validation
- [ ] Phase 2 — auth & accounts (Supabase, Google, Telegram, email OTP)
- [ ] Phase 3 — R2 uploads + photo pipeline
- [ ] Phase 4 — Peaches ledger & pricing engine
- [ ] Phase 5 — scenes backend
- [ ] Phase 6 — Telegram Stars + crypto payments (NOWPayments derived addresses)
- [ ] Phase 7–9 — render queue, Wan 2.2 pipeline, moderation
- [ ] Phase 10–12 — notifications, frontend integration, admin & analytics
- [ ] Phase 13–17 — security, observability, testing, deployment, launch

## Demo mode (no Supabase env)

When `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are unset, the app boots in browser-only demo mode so reviewers can exercise the UI without live keys:

- A demo profile ("Alex") starts on Starter with 1,260 Peaches; demo OTP code `123456` works on `/signin` and "Reset demo data" appears in the avatar menu.
- In real Supabase mode, `123456` is rejected, protected routes require cookie sessions via `middleware.ts`, and APIs backed by Postgres/R2 return `503` if run without credentials.
- The try-free scene is **Soft focus** (`/create/soft-focus`). Age confirmation, welcome tour, install banner and announcement dismissal stay client-side in `localStorage`.