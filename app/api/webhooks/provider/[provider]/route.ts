import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createPostgresExecutor } from '@/lib/server/ledger'
import { handleProviderWebhook, verifyWebhookSignature } from '@/lib/server/renders/orchestrator'

const webhookSchema = z.object({
  jobId: z.string().min(1),
  status: z.enum(['succeeded', 'failed']),
  outputs: z
    .object({
      preview720Key: z.string().min(1),
      clean1080Key: z.string().min(1),
      posterKey: z.string().optional(),
      audioKey: z.string().nullable().optional(),
      bytes: z
        .object({
          preview720: z.number().int().nonnegative().optional(),
          clean1080: z.number().int().nonnegative().optional(),
          poster: z.number().int().nonnegative().optional(),
        })
        .optional(),
    })
    .optional(),
  error: z.string().optional(),
  costUsd: z.number().nonnegative().optional(),
})

export async function POST(request: NextRequest, context: { params: Promise<{ provider: string }> }) {
  // Only the RunPod relay has a raw-body HMAC contract. Hosted clients poll.
  const { provider } = await context.params
  if (provider !== 'runpod') return NextResponse.json({ code: 'UNKNOWN_PROVIDER' }, { status: 404 })
  const secret = process.env.RUNPOD_WEBHOOK_SECRET?.trim() || process.env.PROVIDER_WEBHOOK_SECRET?.trim() || ''
  const rawBody = await request.text()
  const sig = request.headers.get('x-peach-signature') ?? request.headers.get('x-webhook-signature')

  if (!secret || !verifyWebhookSignature(rawBody, sig, secret)) {
    return NextResponse.json({ code: 'INVALID_SIGNATURE', error: 'Invalid webhook signature.' }, { status: 401 })
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', error: 'Invalid JSON.' }, { status: 400 })
  }

  const parsed = webhookSchema.safeParse(parsedBody)
  if (!parsed.success) {
    return NextResponse.json({ code: 'INVALID_PAYLOAD', error: parsed.error.message }, { status: 400 })
  }

  const executor = createPostgresExecutor()
  const result = await handleProviderWebhook({
    executor,
    provider,
    providerJobId: parsed.data.jobId,
    status: parsed.data.status,
    outputs: parsed.data.outputs,
    error: parsed.data.error,
    costUsd: parsed.data.costUsd,
  })
  return NextResponse.json(result, { status: result.handled ? 200 : 404 })
}
