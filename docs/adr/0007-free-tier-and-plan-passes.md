# ADR 0007 — Free tier, plan passes and Peaches expiry

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
The prototype starts every visitor on "Starter" with 1,200 Peaches. With no card subscriptions, plans are prepaid passes and the default unpaid state needs a clear definition.

## Decision
- `profiles.plan` is one of `free | starter | studio | pro`. **free** gets Starter-level entitlements: browse, **one free 8 s 720p trial render** on the try-free scene, and can buy packs a-la-carte. **starter / studio / pro** are time-boxed passes (`plan_expires_at`, `current_period_end`) that grant a monthly allowance lot.
- Monthly allowance lots expire at period end and do **not** roll over. Packs (`pack_purchase`) never expire. Flash (7 days) and referral bonuses carry expiry.
- Spends consume lots FIFO by soonest expiry, then never-expiring lots.
- When a pass lapses without renewal, `profiles.plan` → `free`, `plan_status` → `expired`, and the allowance lot expires.

## Consequences
- No proration engine: upgrades charge the difference with a new invoice and switch immediately; downgrades apply at period end.
- Server pricing lives in `lib/pricing.ts` (shared pure functions) + `lib/server/catalog.ts`; client prices are display only.