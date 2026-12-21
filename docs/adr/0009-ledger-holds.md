# ADR 0009 — Peaches Hold Representation & Lot Reservation

- **Status:** Accepted
- **Date:** 2026-12-21

## Context
Renders take minutes asynchronously. When a render starts, Peaches must be reserved immediately so concurrent renders cannot overdraft a user's balance (`BACKEND-CHECKLIST.md` Phase 4 DoD), while avoiding polluting the user-facing `peach_ledger` statement with cancelled or un-captured tentative rows when jobs fail before completion (`peach_ledger` is append-only with no `status` column in `0001_init.sql`).

## Decision
1. **Reserve-from-lots without writing a ledger row until capture (`holdForRender`):**
   - Acquires a per-user advisory lock (`pg_advisory_xact_lock(hashtext(userId)::bigint)`) plus `SELECT ... FOR UPDATE` on `peach_balances`.
   - Sweeps any overdue lots (`expires_at <= now`) first, validates available balance (`>= amount`), and deducts slices FIFO by `(expires_at nulls last, created_at asc, id asc)` from `peach_lots.amount_remaining`.
   - Records the exact `[{ lotId, amount }]` slice list in `peach_holds.lot_allocations` (`0002_phase4_and_trio_inputs.sql`), decrements `peach_balances.balance`, and creates the `peach_holds` row (`status = 'held'`, `hold_idempotency_key = 'render:{id}:hold'`). No `peach_ledger` row is created yet.
2. **Capture (`captureHold`):**
   - Transitions `peach_holds.status` from `'held'` → `'captured'` inside the per-user lock and appends one negative `render_spend` entry to `peach_ledger` (`idempotency_key = 'render:{id}:capture'`) with `balance_after` matching current `peach_balances.balance`.
3. **Release (`releaseHold`):**
   - **Before capture (`status = 'held'`):** Returns each reserved slice in `peach_holds.lot_allocations` back to its original `peach_lots` row (preserving original `expires_at` metadata), increments `peach_balances.balance`, marks the hold `'released'` with `ledger_release_id = null`, and writes no ledger entry.
   - **After capture (`status = 'captured'`):** Appends a `render_refund` (or `admin_refund`) credit row to `peach_ledger` (`idempotency_key = 'refund:{id}'`), inserts a spendable refund lot in `peach_lots`, increments `peach_balances.balance`, and transitions the hold `'captured'` → `'released'` with `ledger_release_id` set.

## Invariants
- `peach_balances.balance === sum(peach_lots.amount_remaining)` holds unconditionally after every transaction.
- `sum(peach_ledger.amount) - sum(peach_holds.amount where status = 'held') === peach_balances.balance`.
- Whenever zero holds are open (`held = 0`), `sum(peach_ledger.amount) === peach_balances.balance === sum(peach_lots.amount_remaining)` strictly holds.
