import 'dotenv/config'
import { defineConfig } from 'drizzle-kit'

// The hand-written SQL in supabase/migrations is the source of truth.
// Use `npm run db:generate` after editing lib/db/schema.ts to diff future changes.
export default defineConfig({
  schema: './lib/db/schema.ts',
  out: './supabase/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54322/postgres',
  },
  strict: true,
  verbose: false,
})