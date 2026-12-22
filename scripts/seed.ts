import { config } from 'dotenv'
import postgres from 'postgres'
import { buildCatalogSeedSql } from '../lib/db/seed'

config({ path: '.env.local' })
config()

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set (see .env.example)')
  const sql = postgres(url, { max: 1, prepare: false })
  try {
    await sql.unsafe(buildCatalogSeedSql())
    await sql`update public.scenes set content_label = case when slug='soft-focus' then 'explicit' else 'adult' end
              where content_label='unreviewed' and slug in ('soft-focus','somewhere-together','holiday-at-home')`
    const [{ categories }] = await sql`select count(*)::int as categories from public.categories`
    const [{ scenes }] = await sql`select count(*)::int as scenes from public.scenes`
    const [{ links }] = await sql`select count(*)::int as links from public.scene_categories`
    const [{ flags }] = await sql`select count(*)::int as flags from public.feature_flags`
    console.log(`seeded catalog: ${categories} categories, ${scenes} scenes, ${links} scene-category links, ${flags} feature flags`)
  } finally {
    await sql.end()
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})