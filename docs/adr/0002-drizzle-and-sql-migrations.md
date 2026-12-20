# ADR 0002 — ORM and migrations: Drizzle with SQL as source of truth

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Schema changes must be reviewable, testable and reversible; typed queries are needed on the server and worker.

## Decision
Hand-written SQL in `supabase/migrations/*.sql` is the **source of truth**. `lib/db/schema.ts` mirrors it with **Drizzle ORM** for typed queries. `drizzle.config.ts` points at the same folder so future diffs can be generated with `npm run db:generate`. Migrations are validated on a real Postgres engine (PGLite) in `tests/db/migrations.test.ts`.

## Consequences
- Pull requests show plain SQL: tables, constraints, indexes, RLS policies and grants together.
- Status columns are `text` + `CHECK` constraints instead of Postgres enums (cheap to evolve).
- `cast` is a keyword — the column is named `cast_type`.