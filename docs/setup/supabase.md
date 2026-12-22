# Supabase & Auth Setup Runbook

Short reference for provisioning and verifying Supabase Auth, Postgres migrations, Google OAuth, and Telegram Login / Webhook on local dev (`http://localhost:3110`), staging, and production.

## 1. Where Each `.env.local` Value Comes From

| Variable | Source in Dashboard |
|---|---|
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3110` locally; your staging/prod origin in deployed environments |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Dashboard → **Project Settings → Data API** (Project URL, `https://<ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase Dashboard → **Project Settings → API Keys** (`anon` public JWT key) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Dashboard → **Project Settings → API Keys** (`service_role` secret JWT key — server only, never `NEXT_PUBLIC_`) |
| `DATABASE_URL` | Currently configured as the **Session pooler (`:5432`)** in `.env.local`. **Recommended for API routes/serverless:** switch `DATABASE_URL` to Supabase Dashboard → **Connect → Transaction pooler (`:6543`)** with `?sslmode=require` (`postgres.js` already runs with `prepare: false`). Why: under concurrent load the `:5432` session pooler raises **`EMAXCONNSESSION`** (session slot exhaustion). For the long-running worker (`pg-boss`), if `:6543` causes advisory-lock trouble, set `WORKER_DATABASE_URL` to Supabase's **DIRECT** non-pooler connection (`db.<ref>.supabase.co:5432`) — never the `:5432` session pooler. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud Console → **APIs & Services → Credentials** (Web application OAuth client) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_BOT_USERNAME` / `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` | `@BotFather` (`/newbot`); omit `@` from username |
| `TELEGRAM_WEBHOOK_SECRET` | Any random 32+ character hex string (`openssl rand -hex 24`) |

Never commit `.env.local` (already ignored by `.gitignore`).

## 2. Supabase Auth Dashboard Configuration

1. **URL Configuration** (**Authentication → URL Configuration**):
   - **Site URL:** `http://localhost:3110` (staging/prod: your deployed HTTPS origin).
   - **Redirect URLs:** add `http://localhost:3110/auth/callback` (plus `https://<staging>/auth/callback` and `https://<prod>/auth/callback`).
2. **Email 6-Digit OTP** (**Authentication → Providers → Email** & **Email Templates**):
   - Keep Email provider enabled and confirm **Email OTP length** is `6`.
   - In **Magic Link** (and **Confirm signup**), include `{{ .Token }}` prominently in the body so users receive a 6-digit verification code rather than a magic-link-only email.
   - Raise **Authentication → Rate Limits → Emails per hour** (the built-in SMTP default is only a couple of emails per hour; our smoke run hit `over_email_send_rate_limit` after three sends), or attach custom SMTP (Resend) before launch.
3. **Google OAuth** (**Authentication → Providers → Google**):
   - Create a Web Application OAuth client in Google Cloud Console with **Authorized redirect URI**: `https://<ref>.supabase.co/auth/v1/callback`.
   - Configure the OAuth consent screen (`email`, `profile`, `openid` scopes; add test users while in Testing mode).
   - Paste `Client ID` and `Client Secret` into Supabase **Google** provider settings and save.
4. **Telegram Login Widget & Deep-Link Webhook**:
   - In `@BotFather`, run `/setdomain` for your bot and set `localhost` (dev) or your production domain.
   - Expose `http://localhost:3110` over HTTPS during local webhook testing (e.g. `cloudflared tunnel --url http://localhost:3110`), then register the webhook:
     ```bash
     curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook?url=https://<HTTPS_HOST>/api/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>"
     ```

## 3. Pushing Migrations & Seeding the Catalog

Never edit an already-pushed migration file (`supabase/migrations/0001_init.sql`, `0002_phase4_and_trio_inputs.sql`); add a new numbered migration instead.

```bash
# Apply pending SQL migrations in supabase/migrations/ (incl. 0003_phase7_renders_templates_realtime.sql)
npx tsx scripts/db-push.ts

# Seed the public catalog (idempotent: 13 categories, 48 scenes, 89 links, 6 feature flags, flash campaign)
npm run db:seed

# Attach Gate 4 beta template assets to the 3 mapped catalog scenes (idempotent)
npx tsx scripts/seed-beta-templates.ts
```

## 4. Realtime Publication (Phase 7)

`supabase/migrations/0003_phase7_renders_templates_realtime.sql` adds `public.renders` and `public.render_events` to the `supabase_realtime` publication (idempotently). Existing RLS policies restrict Realtime rows to the owning `user_id = auth.uid()`. Clients subscribe to `renders` updates on `/jobs/[id]` and `/library` with a 3 s HTTP polling fallback.
