import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

export type Database = ReturnType<typeof createDatabase>

function createDatabase(url: string) {
  const sql = postgres(url, { max: 5, prepare: false })
  return drizzle(sql, { schema })
}

let instance: Database | null = null

/** Lazy singleton. Server-only: never import this from a client component. */
export function getDb(): Database {
  if (!instance) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set (see .env.example)')
    instance = createDatabase(url)
  }
  return instance
}