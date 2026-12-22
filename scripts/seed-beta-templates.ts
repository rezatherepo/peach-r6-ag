/**
 * Idempotently attaches Gate 4 Beta template assets to the 3 mapped catalog
 * scenes in `public.scene_assets` (templates/beta/catalog_map.json).
 *
 * Kinds written: template_video, template_metadata, template_mask, poster.
 * Usage: npx tsx scripts/seed-beta-templates.ts
 */
import 'dotenv/config'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.local', override: false })

import { createPostgresExecutor } from '@/lib/server/ledger'
import { buildTemplateSceneAssetRows, loadCatalogMap } from '@/lib/server/templates'

async function main() {
  const executor = createPostgresExecutor()
  const catalogMap = loadCatalogMap()

  let totalUpserted = 0
  for (const [sceneSlug, entry] of Object.entries(catalogMap.mappings)) {
    const sceneRes = await executor.query<{ id: string; slug: string; reference_count: number }>(
      'select id, slug, reference_count from public.scenes where slug = $1 limit 1',
      [sceneSlug],
    )
    const scene = sceneRes.rows[0]
    if (!scene) {
      throw new Error(`Mapped catalog scene not found in DB: ${sceneSlug}`)
    }
    if (Number(scene.reference_count) !== entry.actorCount) {
      throw new Error(
        `Actor count mismatch for ${sceneSlug}: DB reference_count=${scene.reference_count}, map=${entry.actorCount}`,
      )
    }

    for (const dur of entry.availableDurations) {
      const assetRows = buildTemplateSceneAssetRows(scene.id, entry, dur)
      for (const row of assetRows) {
        await executor.query(
          `insert into public.scene_assets (scene_id, kind, r2_key, width, height, duration_ms, bytes)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (scene_id, kind, r2_key) do update set
             width = excluded.width,
             height = excluded.height,
             duration_ms = excluded.duration_ms,
             bytes = excluded.bytes`,
          [row.sceneId, row.kind, row.r2Key, row.width, row.height, row.durationMs, row.bytes],
        )
        totalUpserted++
        console.log(`[UPSERT] ${sceneSlug} (${entry.templateSlug}/${dur}) ${row.kind} -> ${row.r2Key}`)
      }
    }
  }

  console.log(`Done: ${totalUpserted} scene_assets rows upserted.`)
  process.exit(0)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
