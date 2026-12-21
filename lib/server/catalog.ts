import 'server-only'

import { starsForUsd } from '@/lib/stars-pricing'

export type PlanSku = 'starter' | 'studio' | 'pro'
export type PackSku = 'pack_500' | 'pack_1200' | 'pack_3000'
export type DbPlan = 'free' | PlanSku

export type PlanCatalogEntry = {
  sku: PlanSku
  name: 'Starter' | 'Studio' | 'Pro'
  monthlyPriceCents: number
  annualPriceCents: number
  monthlyAllowance: number
  starsEnvVar: string
  features: readonly string[]
}

export type PackCatalogEntry = {
  sku: PackSku
  peaches: number
  priceCents: number
  starsEnvVar: string
}

export const PLAN_CATALOG: Record<PlanSku, PlanCatalogEntry> = {
  starter: {
    sku: 'starter',
    name: 'Starter',
    monthlyPriceCents: 999,
    annualPriceCents: 9590,
    monthlyAllowance: 1200,
    starsEnvVar: 'STARS_PRICE_STARTER_MONTHLY',
    features: ['Every scene', '8-second watermarked previews', 'One free trial'],
  },
  studio: {
    sku: 'studio',
    name: 'Studio',
    monthlyPriceCents: 2999,
    annualPriceCents: 28790,
    monthlyAllowance: 6000,
    starsEnvVar: 'STARS_PRICE_STUDIO_MONTHLY',
    features: ['Clean 1080p and 15-second scenes', 'Priority queue'],
  },
  pro: {
    sku: 'pro',
    name: 'Pro',
    monthlyPriceCents: 4999,
    annualPriceCents: 47990,
    monthlyAllowance: 12000,
    starsEnvVar: 'STARS_PRICE_PRO_MONTHLY',
    features: ['Everything in Studio', 'Early access to new scenes'],
  },
} as const

export const PACK_CATALOG: Record<PackSku, PackCatalogEntry> = {
  pack_500: {
    sku: 'pack_500',
    peaches: 500,
    priceCents: 499,
    starsEnvVar: 'STARS_PRICE_PACK_500',
  },
  pack_1200: {
    sku: 'pack_1200',
    peaches: 1200,
    priceCents: 999,
    starsEnvVar: 'STARS_PRICE_PACK_1200',
  },
  pack_3000: {
    sku: 'pack_3000',
    peaches: 3000,
    priceCents: 2499,
    starsEnvVar: 'STARS_PRICE_PACK_3000',
  },
} as const

export const BONUS_CATALOG = {
  flashDefaultAmount: 100,
  flashDefaultExpiresInDays: 7,
  referralInviterPeaches: 100,
  referralInviteePeaches: 100,
} as const

export function planAllowanceFor(plan: string | null | undefined): number {
  const key = (plan || 'free').trim().toLowerCase()
  if (key === 'starter' || key === 'studio' || key === 'pro') {
    return PLAN_CATALOG[key].monthlyAllowance
  }
  return 0
}

export function getPlanCatalogEntry(sku: string): PlanCatalogEntry | null {
  const key = sku.trim().toLowerCase() as PlanSku
  return Object.hasOwn(PLAN_CATALOG, key) ? PLAN_CATALOG[key] : null
}

export function getPackCatalogEntry(sku: string): PackCatalogEntry | null {
  const key = sku.trim().toLowerCase() as PackSku
  return Object.hasOwn(PACK_CATALOG, key) ? PACK_CATALOG[key] : null
}

export function resolveStarsPriceForCents(cents: number, envVarName?: string): number {
  if (envVarName) {
    const raw = process.env[envVarName]?.trim()
    if (raw) {
      const parsed = Number(raw)
      if (Number.isInteger(parsed) && parsed > 0) return parsed
    }
  }
  return starsForUsd(cents / 100)
}
