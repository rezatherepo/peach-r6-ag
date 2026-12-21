import { safeNextPath } from '@/lib/safe-next'
import type { AuthMode } from './mode'

const PROTECTED_PREFIXES = [
  '/library',
  '/account',
  '/peaches',
  '/notifications',
  '/jobs',
  '/create',
  '/invite',
  '/admin',
] as const

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

export function isAdminPath(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/')
}

export function isStaffRole(role: string | null | undefined): boolean {
  return role === 'operator' || role === 'admin'
}

export function buildSignInRedirectUrl(pathname: string, search = ''): string {
  const next = safeNextPath(`${pathname}${search}`, '/library')
  return `/signin?next=${encodeURIComponent(next)}`
}

export type AccessDecision =
  | { action: 'allow' }
  | { action: 'redirect'; location: string }
  | { action: 'forbidden' }

export function evaluateRouteAccess(params: {
  mode: AuthMode
  pathname: string
  search?: string
  authenticated: boolean
  role?: string | null
}): AccessDecision {
  if (params.mode === 'demo') return { action: 'allow' }
  if (!isProtectedPath(params.pathname)) return { action: 'allow' }
  if (!params.authenticated) {
    return { action: 'redirect', location: buildSignInRedirectUrl(params.pathname, params.search ?? '') }
  }
  if (isAdminPath(params.pathname) && !isStaffRole(params.role)) {
    return { action: 'forbidden' }
  }
  return { action: 'allow' }
}
