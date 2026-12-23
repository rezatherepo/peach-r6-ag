# Peach Studio

Turn one photo into a personalised video: pick a scene (or describe your own), add a photo, get a short studio-quality clip. Adult content (consenting adults); payments via Telegram Stars and crypto.

Built with **Next.js 16 (App Router)**, **React 19**, **TypeScript**, **Tailwind CSS v4**, **shadcn/ui (Base UI)**, **framer-motion**, **Supabase Postgres + RLS**, **Drizzle ORM**, **Cloudflare R2**, **pg-boss** and **RunPod Serverless (Wan 2.2)**.

> **Status** — Supabase mode uses backend APIs for accounts, photos and render jobs. Demo mode retains local browser data. The hybrid path has passed local mock tests only. Read the [decision, test plan and release blockers](docs/plan/HYBRID-ALIGNMENT.md) before enabling live work.

## Run locally

```bash
npm install            # Node 22+ (developed on Node 26 / npm 11)
cp .env.example .env.local
npm run dev -- -p 3110 # http://localhost:3110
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
  pg-boss queue ──► render orchestrator ──► approved template or injected hosted generation
                          │
                          └──► FaceFusion 3.7.1 ──► frame QA + review ──► private R2 delivery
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
| `lib/` | Demo and API contexts (`user-context`, `renders-context`, `photos-context`), catalog + pricing (`data.ts`, `pricing.ts`), `env.ts`, `flags.ts`, `analytics.ts`, `i18n.tsx` |
| `lib/db/` | Drizzle schema, DB client, seed SQL builders |
| `supabase/migrations/` | SQL migrations (0001–0008) |
| `scripts/` | Catalog seed and pg-boss worker |
| `tests/` | Vitest unit + DB migration/RLS tests |
| `docs/` | ADRs and schema docs |
| `public/` | Icons, manifest, service worker |

## Release status

The [backend checklist](BACKEND-CHECKLIST.md) tracks historical work. The current catalog maps three 5-second beta scenes. Live hosted generation, reviewer integration, verifier intake, calibration and GPU validation remain pending.

Apply migrations in order before starting the worker. Use `PIPELINE_MOCK=true` only for isolated demos. Live jobs need reviewed shot metadata, verified consent per slot, calibrated `PEACH_QA_LIMITS` and an independent reviewer. The isolated [staging benchmark](docs/plan/LIVE-BENCHMARK.md) registers hosted clients only for its designated render. See the [hybrid audit](docs/plan/HYBRID-ALIGNMENT.md) for the staged rollout.

## Demo mode (no Supabase env)

When `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are unset, the app boots in browser-only demo mode so reviewers can exercise the UI without live keys:

- A demo profile ("Alex") starts on Starter with 1,260 Peaches; demo OTP code `123456` works on `/signin` and "Reset demo data" appears in the avatar menu.
- In real Supabase mode, `123456` is rejected, protected routes require cookie sessions via `middleware.ts`, and APIs backed by Postgres/R2 return `503` if run without credentials.
- The try-free scene is **Soft focus** (`/create/soft-focus`). The browser age prompt is separate from verified adult evidence required for live jobs.