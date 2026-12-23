import { categories as filterChips, scenes as sourceScenes } from '../data'
import { flags } from '../flags'

export const SPECIAL_FILTERS = ['All', 'Try free', 'New'] as const

export function toCategoryId(label: string) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export const seedCategories = filterChips
  .filter(label => !(SPECIAL_FILTERS as readonly string[]).includes(label))
  .map((label, index) => ({ id: toCategoryId(label), label, sortOrder: index }))

export const seedScenes = sourceScenes.map(scene => ({
  id: scene.id,
  slug: scene.slug,
  title: scene.title,
  tagline: scene.tagline,
  description: scene.description,
  durationSeconds: scene.durationSeconds,
  cast: scene.cast.toLowerCase(),
  referenceCount: scene.referenceCount,
  requiredPlan: scene.requiredPlan.toLowerCase(),
  isNew: scene.isNew,
  isTryFree: scene.isTryFree,
  popularity: scene.popularity,
  tint: scene.tint,
}))

export const seedSceneCategories = sourceScenes.flatMap(scene =>
  scene.categories.map(category => ({ sceneId: scene.id, categoryId: toCategoryId(category) })),
)

export const seedFeatureFlags = Object.entries(flags).map(([key, enabled]) => ({ key, enabled: Boolean(enabled) }))

function literal(value: string | number | boolean | null | undefined) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Idempotent SQL for the public catalog: categories, 48 scenes, scene↔category links,
 * the server-side feature flags and the launch flash campaign.
 */
export function buildCatalogSeedSql() {
  const statements: string[] = []

  statements.push(
    'insert into public.categories (id, label, sort_order) values\n' +
      seedCategories
        .map(c => `  (${literal(c.id)}, ${literal(c.label)}, ${literal(c.sortOrder)})`)
        .join(',\n') +
      '\non conflict (id) do update set label = excluded.label, sort_order = excluded.sort_order;',
  )

  statements.push(
    'insert into public.scenes (id, slug, title, tagline, description, duration_seconds, cast_type, reference_count, required_plan, is_new, is_try_free, popularity, tint, status, published_at) values\n' +
      seedScenes
        .map(
          s =>
            `  (${literal(s.id)}, ${literal(s.slug)}, ${literal(s.title)}, ${literal(s.tagline)}, ${literal(s.description)}, ${literal(s.durationSeconds)}, ${literal(s.cast)}, ${literal(s.referenceCount)}, ${literal(s.requiredPlan)}, ${literal(s.isNew)}, ${literal(s.isTryFree)}, ${literal(s.popularity)}, ${literal(JSON.stringify(s.tint))}::jsonb, 'published', now())`,
        )
        .join(',\n') +
      '\non conflict (id) do update set\n' +
      '  slug = excluded.slug, title = excluded.title, tagline = excluded.tagline, description = excluded.description,\n' +
      '  duration_seconds = excluded.duration_seconds, cast_type = excluded.cast_type, reference_count = excluded.reference_count,\n' +
      '  required_plan = excluded.required_plan, is_new = excluded.is_new, is_try_free = excluded.is_try_free,\n' +
      '  popularity = excluded.popularity, tint = excluded.tint;',
  )

  statements.push(
    'insert into public.scene_categories (scene_id, category_id) values\n' +
      seedSceneCategories
        .map(sc => `  (${literal(sc.sceneId)}, ${literal(sc.categoryId)})`)
        .join(',\n') +
      '\non conflict (scene_id, category_id) do nothing;',
  )

  statements.push(
    'insert into public.feature_flags (key, enabled) values\n' +
      seedFeatureFlags.map(f => `  (${literal(f.key)}, ${literal(f.enabled)})`).join(',\n') +
      '\non conflict (key) do nothing;',
  )

  statements.push(
    "insert into public.flash_campaigns (name, amount, starts_at, ends_at, expires_in_days, per_user_limit, active)\n" +
      "select 'Launch flash bonus', 100, now(), now() + interval '30 days', 7, 1, true\n" +
      "where not exists (select 1 from public.flash_campaigns where name = 'Launch flash bonus');\n" +
      "update public.flash_campaigns\n" +
      "set starts_at = now(),\n" +
      "    ends_at = now() + interval '30 days',\n" +
      "    active = true,\n" +
      "    amount = 100,\n" +
      "    expires_in_days = 7,\n" +
      "    per_user_limit = 1\n" +
      "where name = 'Launch flash bonus'\n" +
      "  and (ends_at <= now() or active = false);",
  )

  return statements.join('\n\n')
}

/**
 * Demo rows for an existing profile (staging / local verification only). Mirrors the
 * prototype's Alex state: 1,260 Peaches, five renders, three saved photos, notifications.
 */
export function buildDemoSeedSql(userId: string) {
  const u = literal(userId)
  const statements: string[] = []

  statements.push(
    `insert into public.peach_ledger (id, user_id, type, amount, balance_after, label, reference_type, reference_id, expires_at, idempotency_key, created_at) values
  ('10000000-0000-4000-8000-000000000001', ${u}, 'plan_allowance', 1200, 1200, 'Starter plan allowance', 'subscription', 'demo', now() + interval '30 days', 'demo:allowance:' || ${u}, now() - interval '2 hours'),
  ('10000000-0000-4000-8000-000000000002', ${u}, 'pack_purchase', 60, 1260, 'Demo top-up', 'order', 'demo', null, 'demo:topup:' || ${u}, now() - interval '1 hour')
on conflict (idempotency_key) do nothing;`,
  )

  statements.push(
    `insert into public.peach_lots (user_id, ledger_entry_id, source_type, amount_granted, amount_remaining, expires_at)
select ${u}, '10000000-0000-4000-8000-000000000001', 'plan_allowance', 1200, 1200, now() + interval '30 days'
where not exists (select 1 from public.peach_lots where ledger_entry_id = '10000000-0000-4000-8000-000000000001');
insert into public.peach_lots (user_id, ledger_entry_id, source_type, amount_granted, amount_remaining, expires_at)
select ${u}, '10000000-0000-4000-8000-000000000002', 'pack_purchase', 60, 60, null
where not exists (select 1 from public.peach_lots where ledger_entry_id = '10000000-0000-4000-8000-000000000002');
insert into public.peach_balances (user_id, balance) values (${u}, 1260)
on conflict (user_id) do update set balance = excluded.balance;`,
  )

  statements.push(
    `insert into public.photos (id, user_id, label, mime, width, height, face_count, status, consent_confirmed_at, used_in, created_at) values
  ('20000000-0000-4000-8000-000000000001', ${u}, 'Portrait one', 'image/jpeg', 1024, 1280, 1, 'ready', now(), 3, now() - interval '2 days'),
  ('20000000-0000-4000-8000-000000000002', ${u}, 'Portrait two', 'image/jpeg', 1024, 1280, 1, 'ready', now(), 1, now() - interval '1 day'),
  ('20000000-0000-4000-8000-000000000003', ${u}, 'Portrait three', 'image/jpeg', 1024, 1280, 1, 'ready', null, 0, now())
on conflict (id) do nothing;`,
  )

  statements.push(
    `insert into public.renders (id, user_id, kind, source, scene_id, quality, status, stage, progress, peaches_cost, clean_unlock_cost, unlocked, peaches_refunded, provider, created_at, completed_at) values
  ('30000000-0000-4000-8000-000000000001', ${u}, 'video', 'scene', 'last-light', '720p', 'ready', 'ready', 100, 400, 400, false, false, 'mock', now() - interval '1 day', now() - interval '1 day' + interval '2 minutes'),
  ('30000000-0000-4000-8000-000000000002', ${u}, 'video', 'scene', 'slow-morning', '720p', 'rendering', 'rendering', 58, 400, 400, false, false, 'mock', now() - interval '40 minutes', null),
  ('30000000-0000-4000-8000-000000000003', ${u}, 'video', 'scene', 'the-study', '720p', 'failed', 'rendering', 0, 200, 200, false, false, 'mock', now() - interval '1 day 6 hours', null),
  ('30000000-0000-4000-8000-000000000004', ${u}, 'video', 'scene', 'blue-hour', '720p', 'blocked', 'moderating', 0, 400, 400, false, false, 'mock', now() - interval '3 days', null),
  ('30000000-0000-4000-8000-000000000005', ${u}, 'video', 'scene', 'soft-focus', '720p', 'ready', 'ready', 100, 200, 200, false, false, 'mock', now() - interval '2 days', now() - interval '2 days' + interval '2 minutes')
on conflict (id) do nothing;`,
  )

  statements.push(
    `insert into public.render_inputs (render_id, role, photo_id) values
  ('30000000-0000-4000-8000-000000000001', 'reference_1', '20000000-0000-4000-8000-000000000001')
on conflict (render_id, role) do nothing;
insert into public.render_events (render_id, stage, status, progress, message)
select '30000000-0000-4000-8000-000000000001', 'ready', 'ready', 100, 'Demo render completed'
where not exists (select 1 from public.render_events where render_id = '30000000-0000-4000-8000-000000000001');
insert into public.render_outputs (render_id, kind, r2_key, width, height, watermarked)
values ('30000000-0000-4000-8000-000000000001', 'preview_720', 'renders/demo/30000000-0000-4000-8000-000000000001/preview_720.mp4', 720, 1280, true)
on conflict (render_id, kind) do nothing;`,
  )

  statements.push(
    `insert into public.notifications (user_id, type, title, body, href, created_at, read_at) values
  (${u}, 'plan', 'Welcome to Peach Studio', 'Your studio is ready whenever you are.', null, now() - interval '2 hours', null),
  (${u}, 'render_ready', 'Your free preview is ready', 'Your first scene is waiting in your Library.', '/library', now() - interval '90 minutes', null),
  (${u}, 'peaches_added', 'Starter plan allowance', '1,200 Peaches added to your balance.', '/peaches', now() - interval '60 minutes', now() - interval '30 minutes');`,
  )

  statements.push(
    `insert into public.moderation_reviews (render_id, reason, scores, decision)
select '30000000-0000-4000-8000-000000000004', 'manual_review', '{"nsfw": 0.42}'::jsonb, 'pending'
where not exists (select 1 from public.moderation_reviews where render_id = '30000000-0000-4000-8000-000000000004');`,
  )

  return statements.join('\n\n')
}