import type { SqlExecutor } from '@/lib/server/ledger'
import { bindFaces } from './consent'

// Staging only. The grant must explicitly cover the benchmark and its retention period.
export async function stageBenchmark(db: SqlExecutor, renderId: string, consentId: string, now?: Date) {
  const nowIso = now ? now.toISOString() : null
  await db.transaction(async tx => {
    const created = await tx.query<{ photo_id: string }>(
      `with approved as (
        select p.user_id,p.id photo_id,c.scene_id from public.consent c
        join public.photos p on p.id=c.photo_id
        join public.scenes s on c.scene_id=s.id
        where c.id=$1 and c.slot='reference_1'
          and c.benchmark_granted_at<=coalesce($3::timestamptz,now())
          and c.revoked_at is null and c.purged_at is null
          and c.expires_at>coalesce($3::timestamptz,now())
          and c.purge_after is not null
          and p.face_count=1 and s.reference_count=1
          and p.processed_key is not null and p.status='ready'
          and p.deleted_at is null and p.consent_confirmed_at is not null
        for share of p,c
       ), job as (
        insert into public.renders(id,user_id,kind,source,scene_id,quality,status,duration_seconds,has_photo,idempotency_key)
        select $2::uuid,user_id,'video','scene',scene_id,'480p','queued',8,true,'benchmark:'||$2::text from approved
        returning id
       )
       insert into public.render_inputs(render_id,role,photo_id)
       select job.id,'reference_1',approved.photo_id from job cross join approved returning photo_id`,
      [consentId, renderId, nowIso])
    if (created.rows.length !== 1) throw Error('Approved benchmark grant required')
    await bindFaces(tx, renderId, now)
    await tx.query(`insert into public.render_outbox(queue, render_id, payload)
      values ('render.orchestrate',$1,jsonb_build_object('renderId',$1::uuid))`, [renderId])
  })
}
