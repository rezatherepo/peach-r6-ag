# ADR 0004 — Job queue: pg-boss on the same Postgres

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Renders take minutes and must survive browser closes, worker crashes and deploys. The queue should be transactional with the render row and not add another managed service at launch.

## Decision
Use **pg-boss** (Postgres-backed) for `render.orchestrate`, `photo.process`, `notify.send` and cron queues (`ledger.expire`, `render.reaper`, `reconcile.daily`). A separate long-running worker container runs the orchestrator, queue consumers and ffmpeg. Priority lanes: Pro > Studio > Starter/free.

## Consequences
- Render row + Peach hold + enqueue happen in one database transaction.
- If Vercel/serverless limits ever bite, the queue can be swapped for Inngest/QStash behind the same enqueue interface.
- Every stage transition writes `render_events`; the reaper fails stale jobs and triggers refunds.