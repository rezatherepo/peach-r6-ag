# Peach Studio — Owner Setup Checklist

> **Verification Discipline:** Nothing is ticked (`[x]`) in `BACKEND-CHECKLIST.md` until its Track B live acceptance test passes against the real service with logs/screenshots saved under `.qa/<phase>/`. Track A (code, migrations, PGLite, mocked unit tests) remains `[ ]` with a short inline note.

**All pricing, quotas, and policies verified on `2026-12-21` (items needing console confirmation are marked *"verify at signup"*).**

---

## Master Owner Progress Table

| Priority | Service / Asset | Unlocks Phase | Free / Launch Cost | Card or Crypto? | Bangladesh (No AWS) | Owner Status |
|---|---|---|---|---|---|---|
| **P0** | Supabase Project (`staging` first) | Ph 1, Ph 2 Track B | `$0/mo` Free (`$25/mo` Pro) | Card for Pro only | Yes | `[ ]` |
| **P0** | Cloudflare R2 (3 buckets + CORS) | Ph 3, `DELETE /api/me` R2 purge | `$0` free tier (`$0.0185/GB-mo` std from `2027-01-01`) | Card required to activate | Yes (BD dual-currency) | `[ ]` |
| **P0/P1** | Custom Domain (e.g. `peach.studio`) | Ph 6, Ph 10, Ph 16 | `~$10–$15/yr` (verify at signup) | Card / crypto registrar | Yes | `[ ]` |
| **P0** | Sample + Bake-off Model-Released Photos | Ph 3, Ph 8 gate | `$0` (consenting 21+ / synthetic) | N/A | Local | `[ ]` |
| **P1** | Telegram Bot (`@BotFather`) + Fragment TON | Ph 2 TG, Ph 6 Stars, Ph 10 | `$0` (`~35%` Stars-to-TON spread) | None (TON wallet only) | Yes | `[ ]` |
| **P1** | NOWPayments + 3 Payout Wallets | Ph 6 Crypto checkout | `1%` same-coin / `2%` cross-coin | Crypto payouts; verify merchant approval | Check §14 adult policy | `[ ]` |
| **P1** | Resend (Verified Domain + SMTP/API) | Ph 2 emails, Ph 10 | `$0/mo` Free (3k/mo; Pro `$20/mo`) | Card on paid tier | Yes | `[ ]` |
| **P1** | Google Cloud OAuth Client | Ph 2 Google login | `$0` Free | Usually none (`$0` OAuth) | Yes | `[ ]` |
| **P1** | TryCloudflare (`cloudflared`) Quick Tunnel | Ph 2/6 local webhooks | `$0` Free | None | Yes | `[ ]` |
| **P2** | RunPod Serverless + 100 GB Network Vol | Ph 8 GPU core | `~$7/mo` vol + `$0.34–$1.09/hr` GPU | Dual-currency card OR crypto (KYC) | Yes | `[ ]` |
| **P2** | HuggingFace Token (weights bootstrap) | Ph 8 model volume | `$0` Free | None | Yes | `[ ]` |
| **P2** | SpicyAPI (Adult-friendly fallback) | Ph 8 fallback | `~$0.03–$0.04/s` ref (verify at signup) | Verify at signup | Verify at signup | `[ ]` |
| **P3** | Hosting: Railway Hobby + Vercel Pro (or Railway only) | Ph 7 worker, Ph 16 web | `$5/mo` Railway (+ `$25/mo` Vercel Pro) | Dual-currency card | Yes | `[ ]` |
| **P3** | PostHog Cloud + Sentry | Ph 12, Ph 14 | `$0/mo` Free tiers (no card for PostHog) | Optional for paid | Yes | `[ ]` |

### Bangladesh Card & Payment Practicality (`2026-12-21`)
- All Stripe-billed platforms above (`Supabase Pro`, `Cloudflare R2`, `Vercel Pro`, `Railway`, `Resend`, `RunPod`, `Google Cloud`, `Sentry`) work from Bangladesh without an AWS account using a **passport-endorsed dual-currency Visa or Mastercard** (`E-Commerce` International enabled, subject to Bangladesh Bank's **USD 300 per-transaction cap** and your bank's annual USD travel/e-commerce quota — source: `https://www.bb.org.bd/`). Keep individual top-ups/invoices `<= $250–$299`.
- **No-card paths where needed:** RunPod also accepts **crypto** (requires RunPod KYC first); PostHog Free needs no card; Telegram Bot/Fragment and NOWPayments use TON/USDT/USDC/ETH wallets only.

---

## Things We Do NOT Need
**No Stripe, no PayPal, no credit/debit card merchant processor (no CCBill/SegPay), no AWS (no S3/IAM/Cognito/SES/SQS), no Clerk/Auth0, no Kubernetes, no paid Redis cluster at launch, no Google Analytics, and no NSFW-banning video APIs (`fal.ai` / `Replicate`) in the adult path.**

---

## P0 — Emergency Now (Needed to Finish Phase 2 Track B & Start Phase 3)

### 1. Supabase Project (`peach-staging` now; `peach-prod` in Phase 16)
- **Purpose:** Postgres DB, RLS, `auth.users`, Email OTP, Google OAuth, Realtime (Phases 1, 2, 4, 5, 7, 10, 12).
- **Exact env vars (`.env.example:5-11`):**
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `DATABASE_URL` (use the direct / session-pooler Postgres URI with `?sslmode=require` so `postgres.js` migrations & `pg-boss` work)
  - `NEXT_PUBLIC_APP_URL=http://localhost:3110` (must match local browser URL during Track B)
- **Sign up:** `https://supabase.com/dashboard`
- **Pricing (`https://supabase.com/pricing`, checked `2026-12-21`):** **Free `$0/mo`** (2 active projects, 50,000 MAUs, 500 MB database, 5 GB egress; projects pause after 7 days of inactivity — no card required). **Pro `$25/mo`** adds 8 GB disk, 250 GB egress, 100k MAUs, `$10` compute credit, custom SMTP/email branding, and 7-day daily backups (upgrade when launching staging/prod).
- **Dashboard Steps:**
  1. Create project `peach-staging` in the region closest to your planned RunPod DC (US-East or EU-Central/Frankfurt; keep same region across Supabase & R2!).
  2. Copy `Project URL`, `anon` public key, and `service_role` secret from **Project Settings -> API**; copy Transaction/Session Pooler `DATABASE_URL` from **Connect** (also check `pg_cron` or worker compatibility — direct `db.<ref>.supabase.co:5432` or Supavisor session mode `:5432` is required by `pg-boss` advisory locks).
  3. **Authentication -> URL Configuration:** Set **Site URL** to `http://localhost:3110`; add `http://localhost:3110/auth/callback` to **Redirect URLs**.
  4. **Authentication -> Email Templates -> Magic Link / Confirm Signup:** Ensure the email body prints **`{{ .Token }}`** explicitly as a 6-digit code and set **Email OTP length = 6** under **Authentication -> Providers -> Email**.

### 2. Cloudflare Account + R2 Object Storage (Phase 3 + completing `DELETE /api/me` R2 purge)
- **Purpose:** Private user photo uploads, private generated renders/masters/posters, public scene preview CDN (`ADR 0003`).
- **Exact env vars (`.env.example:14-20`):**
  - `R2_ACCOUNT_ID`
  - `R2_ACCESS_KEY_ID`
  - `R2_SECRET_ACCESS_KEY`
  - `R2_BUCKET_UPLOADS=peach-uploads-dev` (use `-staging` / `-prod` per env)
  - `R2_BUCKET_RENDERS=peach-renders-dev`
  - `R2_BUCKET_SCENES_PUBLIC=peach-scenes-public-dev`
  - `R2_PUBLIC_BASE_URL` (custom domain or `r2.dev` public URL mapped to `peach-scenes-public-*`)
- **Sign up:** `https://dash.cloudflare.com/` -> **R2 Object Storage**
- **Pricing (`https://developers.cloudflare.com/r2/pricing/`, checked `2026-12-21`):** Free tier includes **10 GB-months storage**, **1 million Class A ops/mo**, **10 million Class B ops/mo**, and **$0 egress forever**. Overages on Standard storage are `$0.015–$0.0185/GB-mo` (`$0.0185/GB-mo` effective `2027-01-01`), `$4.50/million` Class A, `$0.36/million` Class B. **Requires a payment card on file to activate R2 even within the free tier.**
- **Dashboard Steps:**
  1. Enable R2 billing (dual-currency Visa/MC works from Bangladesh).
  2. Create 3 buckets (`peach-uploads-dev`, `peach-renders-dev`, `peach-scenes-public-dev`) selecting **Automatic** or same continent hint as Supabase (`EEUR`/`WEUR` or `ENAM`).
  3. On `peach-uploads-*` and `peach-renders-*`: keep **Public Access disabled**; add an **Object Lifecycle Rule** to abort incomplete multipart uploads after **1 day**; configure **CORS Policy** allowing `PUT` and `GET`/`HEAD` from `http://localhost:3110` (plus staging/prod origins) with `AllowedHeaders: ["content-type", "x-amz-*"]`.
  4. On `peach-scenes-public-*`: enable Public Development URL (`pub-*.r2.dev`) or attach custom CDN subdomain (`cdn.<domain>`).
  5. Go to **R2 -> Manage R2 API Tokens -> Create API Token** with **Object Read & Write** scoped to those 3 buckets -> save `Access Key ID` & `Secret Access Key` plus your `Account ID`.

### 3. Custom Domain Name (Becomes Required in Phases 6, 10, 16)
- **When required:** Not needed to run Phase 2 on `http://localhost:3110`. Required before Resend production DNS (`SPF`/`DKIM`/`DMARC` in Phase 10), verified Google OAuth branding, BotFather production `/setdomain`, R2 custom `cdn.<domain>`, and clean production webhooks (`Phase 6/16`).
- **Recommendation:** Register through **Cloudflare Registrar** (`https://www.cloudflare.com/products/registrar/`) at wholesale cost (typically `~$10–$15/yr` for `.studio`/`.app`/`.com`, **verify exact TLD renewal price at checkout**; dual-currency Visa/MC). Zero markup and instant DNS/R2 integration.

### 4. Phase 3 Sample Photo, Golden Test Photos & Face-Detection Assets (Zero Extra Accounts)
- **No external account needed:** `sharp` (Node) and `ffprobe`/`ffmpeg` execute cleanly in Next/worker containers without cloud APIs.
- **Commercial License Alert for Face Detection & Sample Photos:**
  - **Do NOT use Unsplash or Pexels stock images** for NSFW testing or `public/samples/`: Unsplash's License (`https://help.unsplash.com/en/collections/1463188-unsplash-license`, checked `2026-12-21`) and Pexels prohibit compiling photos into competing services or depicting identifiable people in sexually explicit/offensive contexts. Instead, commit **1 consenting 21+ model-released portrait** or an **offline-generated photoreal synthetic 21+ portrait** to `public/samples/portrait-sample.jpg`.
  - **Face detection (`Phase 3.2`):** **InsightFace** pretrained models (`antelopev2` / `buffalo_l` / `inswapper_128.onnx`) carry **NON-COMMERCIAL RESEARCH ONLY** licenses (`https://raw.githubusercontent.com/nttstar/insightface-resources/refs/heads/master/README.md`, checked `2026-12-21`). For the Phase 3 photo upload quality gate alone, prefer **Apache-2.0 MediaPipe BlazeFace / MediaPipe Face Detector (`~2–6 MB`)** or **YuNet (`OpenCV MIT`, `~0.3 MB`)** for bounding-box/count validation until commercial InsightFace licensing is resolved (`QUALITY-BAR.md §5`).

---

## P1 — Next (Phases 4–7: Payments, OAuth & Messaging)

### 5. Telegram Bot (`@BotFather`) & Fragment TON Payout (Phases 2, 6, 10)
- **Exact env vars (`.env.example:28-31,80-86`):**
  - `TELEGRAM_BOT_TOKEN`
  - `TELEGRAM_BOT_USERNAME` / `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` (without `@`)
  - `TELEGRAM_WEBHOOK_SECRET` (random 32+ hex string)
  - Optional SKU overrides: `STARS_PRICE_PACK_500`, `STARS_PRICE_PACK_1200`, `STARS_PRICE_PACK_3000`, `STARS_PRICE_STARTER_MONTHLY`, `STARS_PRICE_STUDIO_MONTHLY`, `STARS_PRICE_PRO_MONTHLY`
- **Setup URLs:** Telegram chat with `@BotFather` (`https://t.me/BotFather`) · Stars withdrawal at `https://fragment.com/` (connect Telegram + non-custodial TON wallet such as **Tonkeeper**).
- **Cost & Economics (`https://telegram.org/blog/star-messages-gateway-2-0-and-more` & `https://starsearn.com/guides/what-are-telegram-stars`, checked `2026-12-21`):** Free to create bot. Users buy Stars at `~$0.02/★` in-app; creators withdraw in **TON** on Fragment after a **21-day settlement hold**, **1,000 ★ minimum withdrawal**, earning roughly **`~$0.013/★`** (`~35%` platform/app-store spread). Always verify current Fragment TON payout quote live before updating `STARS_PRICE_*`.
- **Dashboard / Chat Steps:**
  1. Send `/newbot` to `@BotFather` -> copy bot HTTP API token (`TELEGRAM_BOT_TOKEN`).
  2. Run `/setdomain` on your bot and set `localhost` (for dev) or your domain (later staging/prod) so the Telegram Login Widget passes origin validation.
  3. Register webhook via HTTPS call once tunnel/domain is up: `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<HOST>/api/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`.
  4. Enable Payments / Stars capability (Telegram Bot API `createInvoiceLink` with currency `"XTR"` uses built-in Stars without third-party provider tokens).

### 6. NOWPayments + Three Non-Custodial Payout Wallets (Phase 6 Crypto Checkout)
- **Exact env vars (`.env.example:38-46`):**
  - `NOWPAYMENTS_API_KEY`
  - `NOWPAYMENTS_IPN_SECRET`
  - `NOWPAYMENTS_SANDBOX=true` (staging/dev) -> `false` (prod)
  - `CRYPTO_PAYOUT_ADDRESS_USDT_TRC20` (your TRON TRC-20 wallet)
  - `CRYPTO_PAYOUT_ADDRESS_USDC_ERC20` (your Ethereum ERC-20 wallet)
  - `CRYPTO_PAYOUT_ADDRESS_ETH` (your Ethereum wallet)
- **Sign up:** `https://account.nowpayments.io/create-account` (Sandbox: `https://account-sandbox.nowpayments.io/`)
- **Pricing (`https://nowpayments.io/pricing`, checked `2026-12-21`):** **1%** transaction fee on same-coin payments (`USDT -> USDT` etc.); **+1% exchange fee (2% total)** if auto-converting coins (`Fixed Rate: 1%`). Network gas fees borne by sender/payout per coin rules.
- **KYC & Bangladesh Compliance Note (`https://nowpayments.io/doc/fd-tos.pdf?v=1.7` ToS `v10_final` `2026-12-08`, `https://nowpayments.io/help/security/kyc-aml/kyc-aml-procedure`, checked `2026-12-21`):**
  - Using non-custodial **`Payments`** mode (direct pass-through to your payout wallets rather than Custody balances) usually avoids upfront KYC at signup, **but** ChangeNOW/NOWPayments AML screening can trigger mandatory KYB/KYC before releasing flagged funds (§25.3).
  - **Geographic & Adult-Content Caution:** Bangladesh is **not** listed among §15.1 prohibited jurisdictions (EU/UK/US/UAE/RU/sanctioned regions), **however** §15.2 makes local legality the merchant's responsibility and §14.1.1 / §14.1.5 restrict obscene/adult businesses unless pre-cleared. **Verify adult-merchant eligibility in writing with NOWPayments onboarding/support before launching live payouts**, and keep **Cryptomus** or self-hosted **BTCPay** (`ADR 0006`) ready as backup.
- **Dashboard Steps:**
  1. Complete account signup; in **Store Settings -> Payment Settings**, create and save your **API Key**.
  2. Set **Outcome Wallet / Payout Addresses** per currency (`USDTTRC20`, `USDC`, `ETH`) — never reuse unverified exchange deposit memos that expire.
  3. Generate **IPN Secret Key** (`NOWPAYMENTS_IPN_SECRET`) and enable IPN callbacks for HMAC-SHA512 verification.

### 7. Resend (Auth & Render Transactional Emails — Phases 2, 10)
- **Exact env vars (`.env.example:34-36`):** `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`.
- **Sign up:** `https://resend.com/signup`
- **Pricing (`https://resend.com/pricing`, checked `2026-12-21`):** **Free `$0/mo`** (3,000 emails/mo, **100 emails/day cap**, up to 3 domains, no card required for Free; **Pro `$20/mo`** lifts the 100/day cap up to 50,000/mo, dual-currency Visa/MC works).
- **Dashboard Steps:**
  1. Add and verify your sending domain (copy the **DKIM TXT**, **SPF MX/TXT**, and **DMARC** records into Cloudflare DNS).
  2. Create a sending-only API key (`RESEND_API_KEY`).
  3. Optional/recommended: also configure Supabase **Custom SMTP** with Resend SMTP (`smtp.resend.com`, port `465`, user `resend`, password `<RESEND_API_KEY>`) so Supabase Auth stops using its low shared built-in rate limits in production.

### 8. Google Cloud OAuth Client (Phase 2 Google Sign-In)
- **Exact env vars (`.env.example:64-65`):** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- **Sign up / Console:** `https://console.cloud.google.com/apis/credentials`
- **Cost:** `$0` (free OAuth client creation; if your consent screen uses only basic `email`/`profile`/`openid` scopes, brand review usually requires no paid CASA audit — add privacy/terms URLs when moving out of Testing status).
- **Dashboard Steps:**
  1. Create project -> **Google Auth Platform / OAuth consent screen** -> External -> add support email & your domain (`Authorized domains`). While in Testing, add test user Gmail addresses; submit for Publishing once domain & Privacy Policy are live.
  2. **Clients -> Create Client -> Web application:** add **Authorized JavaScript origins** (`http://localhost:3110` + prod domain) and **Authorized redirect URIs** (`https://<YOUR_SUPABASE_REF>.supabase.co/auth/v1/callback`).
  3. Paste Client ID & Secret into **both** `.env.local` **and** Supabase Dashboard -> **Authentication -> Sign In / Providers -> Google**.

### 9. Local Webhook Tunnel (Phases 2 & 6 Development Only)
- **Tool:** `cloudflared` Quick Tunnel (`https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/`, checked `2026-12-21`).
- **Command:** `cloudflared tunnel --url http://localhost:3110`
- **Cost / Account:** `$0`, **no account or domain needed** — gives an instant `https://<random>.trycloudflare.com` URL for testing NOWPayments IPN and Telegram Bot webhooks locally (note: URL rotates each restart, so re-run `setWebhook` after restarting).

---

## P2 — GPU & Video Core (Phases 8–9 — Start Early in Parallel!)

### 10. RunPod Account, `100 GB` Network Volume & 4 Serverless Endpoints
- **Exact env vars (`.env.example:68-73` + `.env` drift note for handler vars):**
  - `RUNPOD_API_KEY`
  - `RUNPOD_ENDPOINT_SCENE`
  - `RUNPOD_ENDPOINT_FREEFORM`
  - `RUNPOD_ENDPOINT_REFVIDEO`
  - `RUNPOD_ENDPOINT_PHOTO`
  - `RUNPOD_WEBHOOK_SECRET`
- **Sign up:** `https://www.runpod.io/console`
- **Pricing (`https://docs.runpod.io/serverless/pricing` & live GPU table, checked `2026-12-21`):**
  - **Serverless compute:** billed per second (`Flex` zero-idle scale to 0, optional `Active` keep-warm discount).
  - **Network Volume (shared across workers, persistent):** **`$0.07/GB-mo`** (< 1 TB -> `100 GB` = **`~$7.00/mo`**). Container runtime disk: `~$0.10/GB-mo` while active.
  - **Live Serverless / Pod GPU rates (`/hr`, checked `2026-12-21`):**

| GPU Tier | VRAM | Secure Cloud / hr | Community Cloud / hr | Role in Bake-Off |
|---|---:|---:|---:|---|
| `RTX 4090` | 24 GB | `$0.89` (`~$0.00025/s`) | `$0.34` | Baseline FP8 / Lightning I2V & Photo still |
| `A40` | 48 GB | `$0.59` (`~$0.00016/s`) | `$0.35` | **Best price/VRAM for 48 GB** (`Wan 2.2` un-offloaded 720p & `Wan Animate BF16` `34.55 GB`) |
| `RTX A6000` | 48 GB | `$0.69` | `$0.33` | Alternative 48 GB high-VRAM tier |
| `L40S` | 48 GB | `$1.09` (`~$0.00030/s`) | `$0.79` | Fast Ada Lovelace 48 GB FP8/BF16 throughput tier |
| `H100 PCIe` | 80 GB | `$2.89` | `$1.99` | Heavy high-concurrency benchmark reference only |

- **Payment methods (`https://docs.runpod.io/accounts-billing/billing`, checked `2026-12-21`):** Dual-currency Visa/Mastercard (`<= $250/top-up` recommended for BD) **OR Cryptocurrency** (RunPod **requires identity verification/KYC** prior to your first crypto top-up).
- **Dashboard Steps:**
  1. Top up `$25–$50` credit and set hard **Spend Limit / Max Workers cap** (`BACKEND-CHECKLIST.md:892`).
  2. Create a **100 GB Network Volume** in your chosen DC (`EU-RO-1` / `US-TX-3` etc., ideally matching Cloudflare/Supabase side) — `~48–50 GB` needed for core Wan Remix v3 + RealVisXL/InstantID + post-process models, rising to `~67–85 GB` once Wan Animate BF16/INT8 + headroom for swaps are added (`100 GB` fits cleanly with zero resize churn).
  3. Build & push `worker/Dockerfile` to GHCR/Docker Hub (GitLab Container Registry is free with GitLab repo!), mount the Network Volume at `/runpod-volume`, download the verified models below onto the volume once via a temporary Community Pod (`$0.34/hr`), then attach the 4 Serverless Endpoints (`scene`, `freeform`, `refvideo`, `photo`) with `Max Workers = 3–5` for staging.

### 11. HuggingFace Token & Exact Model Inventory + License Alerts
- **Sign up:** `https://huggingface.co/settings/tokens` (`Read` token — `$0`, free). Used ONLY inside your one-time volume downloader Pod/script (never stored in Next.js env).
- **Verified Model List, Sizes & Licenses (`2026-12-21`, checked against HF Hub & upstream repos):**

| Role | Repo / Upstream Source | Exact Model File | Size | License & **Commercial Flag** |
|---|---|---|---:|---|
| I2V Primary (High/Low) | `FX-FeiHou/wan2.2-Remix` | `Wan2.2_Remix_NSFW_i2v_14b_high_lighting_v2.0.safetensors` & `..._low_lighting_v2.0.safetensors` | `~28.6 GB` total (split fp8/lighting) | HF frontmatter `other` (`not-for-all-audiences` tag on Hub) — **verify creator commercial terms** |
| Base Wan 2.2 VAE + Vision | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` + **`Comfy-Org/Wan-2.1`** | `wan_2.1_vae.safetensors` (`~0.25 GB`, Wan 2.2 repo) · `clip_vision_h.safetensors` (`1.26 GB`, **lives in `Wan-2.1` repo!**) | `~1.51 GB` | `apache-2.0` |
| Uncensored Text Encoder | `NSFW-API/NSFW-Wan-UMT5-XXL` | `nsfw_wan_umt5-xxl_fp8_scaled.safetensors` | `6.74 GB` | **No explicit license declared on HF repo** (fallback: standard Apache-2.0 `umt5_xxl_fp8_e4m3fn_scaled.safetensors` if uncensored prompt encoding isn't blocked) |
| Ref-Video Motion | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` | `wan2.2_animate_14B_bf16.safetensors` (`34.55 GB`, needs 48 GB VRAM) **OR** `quant` `int8_convrot` (`18.41 GB`) | `18.4–34.6 GB` | `apache-2.0` |
| Lightning LoRA (4-step) | **`Kijai/WanVideo_comfy`** *(verify vs `lightx2v/Wan2.2-Lightning`!)* | `Wan2.2-Lightning_I2V-A14B-4steps-lora_HIGH_fp16.safetensors` *(not needed if `Remix_..._lighting` already distills 4–8 steps)* | `~2.45 GB` | `apache-2.0` (`Wan2.2-Lightning`) |
| Photo Mode Base SDXL | `SG161222/RealVisXL_V5.0` | `RealVisXL_V5.0_fp16.safetensors` *(HF name differs from Civitai baked-VAE name in `manifest.json`!)* | `6.94 GB` | `openrail++` (commercial allowed w/ use restrictions) |
| InstantID Adapter & ControlNet | `InstantX/InstantID` | `ip-adapter.bin` (`1.69 GB`) + `ControlNetModel/diffusion_pytorch_model.safetensors` (`2.50 GB`, put in **`controlnet/`**) | `4.19 GB` | `apache-2.0` |
| Face Swap & Restore + Analysis | `deepinsight/insightface` / `sczhou/CodeFormer` / `xinntao/GFPGAN` | `antelopev2` (`0.36 GB`), `inswapper_128.onnx` (`~0.55 GB`), `codeformer-v0.1.0.pth` (`~0.37 GB`) | `~1.28 GB` | **CRITICAL: NON-COMMERCIAL!** `InsightFace` weights are non-commercial research only (`contact@insightface.ai`); `CodeFormer` is `S-Lab License 1.0` (non-commercial); `GFPGAN` embeds `NVIDIA License` StyleGAN2 (non-commercial) & `CC BY-NC-SA` DFDNet! Must negotiate commercial license OR pivot to Apache-2.0/MIT identity/restore alternatives (`PuLID-FLUX`/Wan Phantom or licensed SDK) before prod revenue! |
| Upscale + Interpolation | `github.com/xinntao/Real-ESRGAN/releases` & `ComfyUI-Frame-Interpolation` | `RealESRGAN_x4plus.pth` (`~67 MB`, hosted on GitHub Releases — HF `404`), `rife49.pth` | `~0.1 GB` | `Real-ESRGAN` **`BSD-3-Clause`** (Commercial OK!) |

### 12. ComfyUI Custom Nodes Required in `worker/Dockerfile`
- **`ComfyUI-VideoHelperSuite`** (`Kosinkadink/ComfyUI-VideoHelperSuite` — `VHS_LoadVideo`, `VHS_VideoCombine`)
- **`ComfyUI-KJNodes`** (`kijai/ComfyUI-KJNodes` — `GetImageSizeAndCount` etc., plus `FastUnsharpSharpen` / Wan helpers)
- **`comfyui-reactor`** (`Gourieff/ComfyUI-ReActor` — note Registry ID is `comfyui-reactor`, not `comfyui-reactor-node`; see InsightFace/CodeFormer commercial license warning above)
- **`ComfyUI_InstantID`** (`cubiq/ComfyUI_InstantID` — `InstantIDModelLoader`, `InstantIDFaceAnalysis`, `ApplyInstantID`, paired with core `ControlNetLoader`)
- **`ComfyUI-Frame-Interpolation`** (`Fannovel16/ComfyUI-Frame-Interpolation` v1.0.11+ — `RIFE VFI`, `rife49.pth`)

### 13. Adult-Friendly Fallback Provider (`SPICYAPI_KEY`)
- **Primary recommendation:** **SpicyAPI** (`https://spicyapi.ai`, `SPICYAPI_KEY`) — explicitly positioned for adult (18+) image & I2V/Wan generation; Wan 2.2 Spicy API benchmarked around `$0.03–$0.04/s` on aggregators (`https://comfy.icu/node/SpicyAPI_alibaba_wan_2_2_animate_character_animation`, checked `2026-12-21`; **verify exact direct pricing, SLA & payment methods at signup**).
- **Why NOT `fal.ai` or `Replicate` for explicit scenes:** Checked `2026-12-21` — `fal.ai` Acceptable Use Policy (`https://fal.ai/legal/acceptable-use-policy`) prohibits sexually explicit / pornographic outputs, and `Replicate` Terms/AUP (`https://replicate.com/terms`) likewise ban pornographic/explicit sexual content. Keep `FAL_KEY` / `REPLICATE_API_TOKEN` out of adult routing (use only if adding SFW helper tasks).

---

## P3 — Later (Phases 10–17: Hosting, Analytics, Monitoring & Launch)

### 14. Production Hosting (Recommended: **Vercel Pro + Railway Hobby**, or **Railway Single-Platform**)
- **Important Terms Catch (`https://vercel.com/pricing`, checked `2026-12-21`):** **Vercel Hobby (`$0`) prohibits commercial use.** Once charging users, Vercel requires **Vercel Pro (`$25/mo`**, promo `$10` 1st month, includes `$20` usage credit + Flat Rate CDN; dual-currency Visa/MC works).
- **Always-on Worker Host (`https://railway.com/pricing`, checked `2026-12-21`):** Vercel functions are short-lived and cannot host `pg-boss` + long-running `ffmpeg` jobs (`ADR 0004`). Use **Railway Hobby (`$5/mo` minimum**, includes `$5` compute/RAM credit; idle worker container `~512 MB–1 GB` uses `~$3–$5/mo`, Pro starts at `$20/mo`; Stripe dual-currency card).
- **Cost-saving alternative:** Run **both** Next.js web container + Node `pg-boss` worker on **Railway Hobby (`$5–$10/mo` combined during closed beta -> Railway Pro `$20/mo` at public launch)** so you pay one `$5–$20/mo` invoice instead of `$30/mo` across two hosts, with Cloudflare R2 serving media zero-egress directly to browsers.

### 15. Analytics (`PostHog`) & Error Monitoring (`Sentry`)
- **PostHog (`NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`):** Sign up at `https://app.posthog.com/signup` -> select EU or US Cloud matching Supabase residency. **Free `$0/mo` (no credit card required):** `1,000,000` events/mo, `5,000` session replays, `1,000,000` feature flag requests, hard-capped on free tier (`https://posthog.com/pricing`, checked `2026-12-21`).
- **Sentry (`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`):** Sign up at `https://sentry.io/signup/` -> Next.js + Python projects. **Developer Free `$0/mo`:** 1 user, 5,000 errors/mo, 1 uptime monitor, 1 cron monitor (Team `$29/mo`; `https://sentry.io/pricing/`, checked `2026-12-21`).

### 16. Uptime, Support & Compliance Readiness
- Create support mailbox on your domain (`support@<domain>`), wire Telegram alert group/bot for Phase 14 ops alerts, enable Supabase PITR / daily backups (included in Pro `$25/mo`), and maintain a monthly TON/Fragment + NOWPayments USD receipt spreadsheet (`Phase 13.4`).

---

## Env Var Drift Report (Code vs `.env.example` vs `BACKEND-CHECKLIST.md` Appendix A)

Reconcile these before Phase 16 CI strict boot checks:

| Drift Category | Exact Variable Names | Where Found Today | Recommended Action |
|---|---|---|---|
| **Used in Python worker, missing from `.env.example` & `lib/env.ts`** | `COMFY_URL`, `COMFY_TIMEOUT_SECONDS`, `COMFY_POLL_INTERVAL_SECONDS`, `COMFY_INPUT_SUBFOLDER`, `PEACH_HTTP_TIMEOUT_SECONDS` | `worker/handler.py:34-37,65` | Document in `.env.example` (under RunPod worker section) and `worker/README.md`. |
| **Present in `.env.example` (28 vars), missing from `lib/env.ts` Zod schema** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TELEGRAM_BOT_USERNAME`, `EMAIL_REPLY_TO`, `RUNPOD_ENDPOINT_SCENE`, `RUNPOD_ENDPOINT_FREEFORM`, `RUNPOD_ENDPOINT_REFVIDEO`, `RUNPOD_ENDPOINT_PHOTO`, `SPICYAPI_KEY`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `PHOTO_MAX_BYTES`, `FACE_MIN_PIXELS`, `IDENTITY_SIMILARITY_MIN`, `REFVIDEO_MAX_BYTES`, `REFVIDEO_MAX_SECONDS`, `FFMPEG_PATH`, `FFPROBE_PATH`, `MODERATION_NSFW_THRESHOLD_PASS`, `MODERATION_NSFW_THRESHOLD_REVIEW`, `STARS_PRICE_PACK_500`, `STARS_PRICE_PACK_1200`, `STARS_PRICE_PACK_3000`, `STARS_PRICE_STARTER_MONTHLY`, `STARS_PRICE_STUDIO_MONTHLY`, `STARS_PRICE_PRO_MONTHLY`, `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | `.env.example:29-93` | Add optional/phase-gated zod fields to `lib/env.ts` so deploy-time validation catches typos in later phases. |
| **Present in `BACKEND-CHECKLIST.md` Appendix A (`L906-1010`), removed from `.env.example`** | `BTCPAY_API_KEY`, `BTCPAY_STORE_ID`, `BTCPAY_URL`, `BTCPAY_WEBHOOK_SECRET`, `CRYPTOMUS_API_KEY`, `CRYPTOMUS_MERCHANT_UUID`, `CRYPTO_USD_RATES_URL`, `SUPABASE_DB_URL`, `NODE_ENV` | `BACKEND-CHECKLIST.md:920-954` | Update Appendix A to match `.env.example` (`DATABASE_URL` replaced `SUPABASE_DB_URL`; Cryptomus/BTCPay deferred post-launch). |
| **Present in `.env.example` & `lib/env.ts`, missing from Appendix A** | `CRYPTO_PAYOUT_ADDRESS_USDT_TRC20`, `CRYPTO_PAYOUT_ADDRESS_USDC_ERC20`, `CRYPTO_PAYOUT_ADDRESS_ETH` | `.env.example:44-46`, `lib/env.ts:43-45` | Add these 3 non-custodial NOWPayments payout vars to Appendix A. |
