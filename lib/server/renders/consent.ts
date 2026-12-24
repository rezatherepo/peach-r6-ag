import type { SqlQueryClient } from '@/lib/server/ledger'

export class MissingConsent extends Error {
  constructor() { super('Verified adult consent required for every reference') }
}

export async function bindFaces(db: SqlQueryClient, renderId: string, now?: Date) {
  const nowIso = now ? now.toISOString() : null
  await db.query(
    `insert into public.faces(render_id,slot,consent_id)
     select i.render_id,i.role,c.id from public.render_inputs i
     join public.renders r on r.id=i.render_id
     join public.consent c on c.photo_id=i.photo_id and c.slot=i.role and c.scene_id=r.scene_id
     where r.id=$1 and r.scene_id is not null and c.revoked_at is null and c.purged_at is null
       and (c.expires_at is null or c.expires_at>coalesce($2::timestamptz,now()))
     on conflict do nothing`, [renderId, nowIso])
  await db.query(
    `insert into public.faces(render_id,slot,consent_id)
     select distinct on (i.render_id, i.role) i.render_id, i.role, c.id
     from public.render_inputs i
     join public.renders r on r.id=i.render_id
     join public.consent c on c.photo_id=i.photo_id and c.slot=i.role
     where r.id=$1 and r.scene_id is null and c.revoked_at is null and c.purged_at is null
       and (c.expires_at is null or c.expires_at>coalesce($2::timestamptz,now()))
       and c.owner_18_verified_at<=coalesce($2::timestamptz,now())
       and c.requester_18_verified_at<=coalesce($2::timestamptz,now())
       and c.likeness_granted_at<=coalesce($2::timestamptz,now())
       and (r.source='photo' or c.explicit_granted_at<=coalesce($2::timestamptz,now()))
     order by i.render_id, i.role, c.explicit_granted_at desc nulls last, c.created_at desc
     on conflict do nothing`, [renderId, nowIso])
  await requireFaces(db, renderId, undefined, now)
}

export async function requireFaces(db: SqlQueryClient, renderId: string, expected?: string[], now?: Date) {
  const nowIso = now ? now.toISOString() : null
  const result = await db.query<{ photo_id: string; slot: string; total: number }>(
    `select i.photo_id, f.slot, (select count(*)::int from public.render_inputs where render_id=$1) total
     from public.faces f
     join public.renders r on r.id=f.render_id
     left join public.scenes s on s.id=r.scene_id
     join public.render_inputs i on i.render_id=r.id and i.role=f.slot
     join public.photos p on p.id=i.photo_id and p.user_id=r.user_id
     join public.consent c on c.id=f.consent_id and c.slot=f.slot and c.photo_id=p.id
     where r.id=$1 and c.revoked_at is null and c.purged_at is null
       and p.status='ready' and p.deleted_at is null
       and (c.expires_at is null or c.expires_at>coalesce($2::timestamptz,now()))
       and (r.idempotency_key is distinct from 'benchmark:'||r.id::text or
         (c.benchmark_granted_at<=coalesce($2::timestamptz,now())
          and c.expires_at>coalesce($2::timestamptz,now())
          and c.purge_after is not null))
       and p.consent_confirmed_at is not null
       and c.owner_18_verified_at<=coalesce($2::timestamptz,now())
       and c.requester_18_verified_at<=coalesce($2::timestamptz,now())
       and c.likeness_granted_at<=coalesce($2::timestamptz,now())
       and (
         (r.scene_id is not null and c.scene_id=s.id
           and (s.content_label='adult' or (s.content_label='explicit' and c.explicit_granted_at<=coalesce($2::timestamptz,now()))))
         or
         (r.scene_id is null and (r.source='photo' or c.explicit_granted_at<=coalesce($2::timestamptz,now())))
       )
     order by f.slot for share of c,p,i,f`, [renderId, nowIso])
  const rows = result.rows
  if (!rows.length || rows.length !== rows[0].total || (expected && rows.length !== expected.length) ||
      rows.some((row, i) => row.slot !== 'reference_' + (i + 1) || (expected && row.photo_id !== expected[i]))) {
    throw new MissingConsent()
  }
}
