import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from 'dotenv'
import postgres from 'postgres'

config({ path: '.env.local' })
config()

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set (check .env.local)')

  const sql = postgres(url, { max: 1, prepare: false })
  try {
    await sql.unsafe(`
      create table if not exists public._peach_migrations (
        filename text primary key,
        applied_at timestamptz not null default now()
      );
      alter table public._peach_migrations enable row level security;
      revoke all on public._peach_migrations from anon, authenticated;
    `)

    const appliedRows = await sql<{ filename: string }[]>`select filename from public._peach_migrations`
    const applied = new Set(appliedRows.map(r => r.filename))

    const migrationsDir = join(process.cwd(), 'supabase', 'migrations')
    const files = readdirSync(migrationsDir)
      .filter(name => name.endsWith('.sql'))
      .sort()

    // If 0001 tables were already pushed manually before tracking, record 0001 without re-running it
    const [{ hasProfiles }] = await sql<{ hasProfiles: boolean }[]>`
      select exists (
        select 1 from information_schema.tables
        where table_schema = 'public' and table_name = 'profiles'
      ) as "hasProfiles"
    `
    if (hasProfiles && !applied.has('0001_init.sql')) {
      await sql`insert into public._peach_migrations (filename) values ('0001_init.sql') on conflict do nothing`
      applied.add('0001_init.sql')
      console.log('Recorded pre-existing 0001_init.sql')
    }

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Skipping already applied migration: ${file}`)
        continue
      }
      const body = readFileSync(join(migrationsDir, file), 'utf8')
      console.log(`Applying migration: ${file} ...`)
      await sql.begin(async tx => {
        await tx.unsafe(body)
        await tx`insert into public._peach_migrations (filename) values (${file})`
      })
      console.log(`Applied: ${file}`)
    }

    const tables = await sql<{ tablename: string; rowsecurity: boolean }[]>`
      select tablename, rowsecurity
      from pg_tables
      where schemaname = 'public' and tablename <> '_peach_migrations'
      order by tablename
    `
    const triggers = await sql<{ tgname: string; relname: string }[]>`
      select t.tgname, c.relname
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'auth' and c.relname = 'users' and not t.tgisinternal
    `
    const policies = await sql<{ tablename: string; count: number }[]>`
      select tablename, count(*)::int as count
      from pg_policies
      where schemaname = 'public'
      group by tablename
      order by tablename
    `
    const ledgerChecks = await sql<{ conname: string; def: string }[]>`
      select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
      where conrelid = 'public.peach_ledger'::regclass and contype = 'c'
      order by conname
    `
    const renderInputChecks = await sql<{ conname: string; def: string }[]>`
      select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
      where conrelid = 'public.render_inputs'::regclass and contype = 'c'
      order by conname
    `

    const host = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname : 'unknown'
    console.log(`\nSupabase project host: ${host}`)
    console.log(`Public tables (${tables.length}): ${tables.map(t => t.tablename).join(', ')}`)
    console.log(`Tables without RLS: ${tables.filter(t => !t.rowsecurity).map(t => t.tablename).join(', ') || 'NONE'}`)
    console.log(`auth.users triggers: ${triggers.map(t => t.tgname).join(', ') || 'NONE'}`)
    console.log(`RLS policies (${policies.reduce((s, p) => s + p.count, 0)} total across ${policies.length} tables):`)
    for (const p of policies) console.log(`  - ${p.tablename}: ${p.count}`)
    console.log('peach_ledger CHECK constraints:')
    for (const c of ledgerChecks) console.log(`  - ${c.conname}: ${c.def}`)
    console.log('render_inputs CHECK constraints:')
    for (const c of renderInputChecks) console.log(`  - ${c.conname}: ${c.def}`)
  } finally {
    await sql.end()
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
