import { z } from 'zod'

// Client-safe values. Next.js only inlines NEXT_PUBLIC_* when read statically.
const publicSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional(),
  NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_HOST: z.string().optional(),
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
})

export const publicEnv = publicSchema.parse({
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME,
  NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
})

// Server-only values. Everything is optional so the app builds before every
// integration is wired; `requireEnv()` enforces presence at the point of use.
const serverSchema = z.object({
  DATABASE_URL: z.string().optional(),
  WORKER_DATABASE_URL: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),

  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET_UPLOADS: z.string().optional(),
  R2_BUCKET_RENDERS: z.string().optional(),
  R2_BUCKET_SCENES: z.string().optional(),
  R2_PUBLIC_SCENES_URL: z.string().optional(),
  R2_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(900),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  STARS_PRICE_PACK_500: z.coerce.number().int().positive().optional(),
  STARS_PRICE_PACK_1200: z.coerce.number().int().positive().optional(),
  STARS_PRICE_PACK_3000: z.coerce.number().int().positive().optional(),
  STARS_PRICE_STARTER_MONTHLY: z.coerce.number().int().positive().optional(),
  STARS_PRICE_STUDIO_MONTHLY: z.coerce.number().int().positive().optional(),
  STARS_PRICE_PRO_MONTHLY: z.coerce.number().int().positive().optional(),

  NOWPAYMENTS_API_KEY: z.string().optional(),
  NOWPAYMENTS_IPN_SECRET: z.string().optional(),
  NOWPAYMENTS_API_URL: z.string().optional(),
  CRYPTO_PAYOUT_ADDRESS_USDT_TRC20: z.string().optional(),
  CRYPTO_PAYOUT_ADDRESS_USDC_ERC20: z.string().optional(),
  CRYPTO_PAYOUT_ADDRESS_ETH: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_REPLY_TO: z.string().optional(),

  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  RUNPOD_API_KEY: z.string().optional(),
  RUNPOD_ENDPOINT_ID: z.string().optional(),
  RUNPOD_ENDPOINT_SCENE: z.string().optional(),
  RUNPOD_ENDPOINT_FREEFORM: z.string().optional(),
  RUNPOD_ENDPOINT_REFVIDEO: z.string().optional(),
  RUNPOD_ENDPOINT_PHOTO: z.string().optional(),
  RUNPOD_WEBHOOK_SECRET: z.string().optional(),
  PROVIDER_WEBHOOK_SECRET: z.string().optional(),

  SPICYAPI_KEY: z.string().optional(),
  FAL_KEY: z.string().optional(),
  REPLICATE_API_TOKEN: z.string().optional(),

  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  WORKER_HEARTBEAT_SECONDS: z.coerce.number().int().positive().default(30),
  RENDER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(1320),
  PIPELINE_MOCK: z.enum(['true', 'false']).default('false'),
  PEACH_BENCHMARK_PRIOR_CALLS: z.coerce.number().int().min(0).max(10).default(0),
  PEACH_BENCHMARK_PRIOR_USD: z.coerce.number().min(0).max(4).default(0),
  PIPELINE_MOCK_MS: z.coerce.number().int().nonnegative().default(10000),
  PIPELINE_POLL_MS: z.coerce.number().int().positive().default(3000),
  PIPELINE_MAX_POLLS: z.coerce.number().int().positive().default(360),
  FFMPEG_PATH: z.string().optional(),
  FFPROBE_PATH: z.string().optional(),
  COMFY_URL: z.string().optional(),
  COMFY_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(1200),
  COMFY_POLL_INTERVAL_SECONDS: z.coerce.number().positive().default(2),
  COMFY_INPUT_SUBFOLDER: z.string().optional(),
  PEACH_HTTP_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(300),

  MODERATION_NSFW_THRESHOLD_PASS: z.coerce.number().min(0).max(1).default(0.35),
  MODERATION_NSFW_THRESHOLD_REVIEW: z.coerce.number().min(0).max(1).default(0.65),
  IDENTITY_SIMILARITY_MIN: z.coerce.number().min(0).max(1).default(0.55),
  FACE_MIN_PIXELS: z.coerce.number().int().positive().default(160),
  PHOTO_MAX_BYTES: z.coerce.number().int().positive().default(15728640),
  REFVIDEO_MAX_SECONDS: z.coerce.number().positive().default(5),
  REFVIDEO_MAX_BYTES: z.coerce.number().int().positive().default(52428800),

  SENTRY_DSN: z.string().optional(),
})

export const ENV_SCHEMA_KEYS = [
  ...Object.keys(publicSchema.shape),
  ...Object.keys(serverSchema.shape),
] as const

export type ServerEnv = z.infer<typeof serverSchema>

let cached: ServerEnv | null = null

export function getServerEnv(): ServerEnv {
  if (!cached) {
    const result = serverSchema.safeParse(process.env)
    if (!result.success) {
      const details = result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
      throw new Error(`Invalid server environment: ${details}`)
    }
    cached = result.data
  }
  return cached
}

export function requireEnv<K extends keyof ServerEnv>(key: K): NonNullable<ServerEnv[K]> {
  const value = getServerEnv()[key]
  if (value === undefined || value === '') throw new Error(`Missing required environment variable: ${String(key)}`)
  return value as NonNullable<ServerEnv[K]>
}
