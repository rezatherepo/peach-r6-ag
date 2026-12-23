import 'server-only'

import { NextResponse, type NextRequest } from 'next/server'

export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  try {
    return new URL(trimmed).origin.toLowerCase()
  } catch {
    return null
  }
}

function allowedOriginsFor(request: NextRequest): Set<string> {
  const allowed = new Set<string>()
  const reqOrigin = normalizeOrigin(request.nextUrl.origin)
  if (reqOrigin) allowed.add(reqOrigin)

  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host')?.trim()
  if (host) {
    const proto =
      request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
      request.nextUrl.protocol.replace(/:$/, '') ||
      'https'
    const derived = normalizeOrigin(`${proto}://${host}`)
    if (derived) allowed.add(derived)
  }

  const appOrigin = normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL)
  if (appOrigin) allowed.add(appOrigin)
  return allowed
}

/**
 * Lightweight CSRF defense-in-depth for cookie-authenticated state-changing routes.
 * - Safe methods (`GET`/`HEAD`/`OPTIONS`) always pass.
 * - Rejects `Sec-Fetch-Site: cross-site` with 403.
 * - Rejects `Origin: null` or any `Origin` outside the request/app host set with 403.
 * - Permits non-browser server/test requests that omit both `Origin` and `Sec-Fetch-Site`.
 */
export function checkSameOrigin(request: NextRequest): NextResponse | null {
  if (SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
    return null
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (fetchSite === 'cross-site') {
    return NextResponse.json(
      { code: 'CSRF_FORBIDDEN', error: 'Cross-site request rejected.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const rawOrigin = request.headers.get('origin')
  if (rawOrigin !== null) {
    const origin = normalizeOrigin(rawOrigin)
    const allowed = allowedOriginsFor(request)
    if (!origin || !allowed.has(origin)) {
      return NextResponse.json(
        { code: 'CSRF_FORBIDDEN', error: 'Cross-origin request rejected.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } },
      )
    }
  }

  return null
}

/**
 * Reads a request body as UTF-8 text while enforcing a maximum byte ceiling.
 */
export async function readBoundedText(
  request: Request,
  maxBytes: number = MAX_WEBHOOK_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: 413; error: string }> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsed = Number(declaredLen)
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false, status: 413, error: 'Payload too large' }
    }
  }

  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large' }
  }
  return { ok: true, text }
}
