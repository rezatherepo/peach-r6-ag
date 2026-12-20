# ADR 0006 — Payments: Telegram Stars + crypto only (no cards)

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Card networks and Stripe-style processors restrict or reject adult digital goods. The owner decided: **no Stripe, no cards** — only Telegram Stars and crypto.

## Decision
- **Telegram Stars (XTR)** for all in-Telegram sales (packs + 30-day plan subscriptions). Telegram requires digital goods sold inside Telegram to be paid in Stars. Prices account for the spread: buyers pay ≈ $0.02/★, sellers withdraw ≈ $0.013/★ via Fragment (TON, ~21-day hold).
- **Crypto on the web:** **NOWPayments in derived-address (non-custodial) mode** with **USDT-TRC20, USDC (ERC-20) and ETH** only at launch. Payout addresses are configured per coin and mirrored in env (`CRYPTO_PAYOUT_ADDRESS_*`). Cryptomus / BTCPay stay behind the same adapter as backups.
- Entitlements change only on verified webhooks/IPNs: Telegram `successful_payment`; NOWPayments `confirmed` / `finished` (HMAC-SHA512 verified), never on `waiting`.
- Plans are **prepaid period passes** (30 days; annual = 365 days); renewals come from Stars subscriptions or crypto renewal invoices.

## Consequences
- No chargebacks and no adult-content processor risk; lower conversion for card-only users is accepted.
- Order lifecycle (`pending → confirming → paid | partial | expired | refunded | failed`) and raw callbacks (`payment_events`) are stored for audit.
- Underpayment / overpayment / late-payment rules are handled server-side; accounting records USD fair value at receipt.