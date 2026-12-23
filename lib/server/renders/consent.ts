import type { SqlQueryClient } from '@/lib/server/ledger'

export class MissingConsent extends Error {
  constructor() { super('Verified adult consent required for every reference') }
}

export async function bindFaces(db: SqlQueryClient, renderId: string) {
  await db.query(
    `insert into public.faces(render_id,slot,consent_id)
     select i.render_id,i.role,c.id from public.render_inputs i
     join public.renders r on r.id=i.render_id
     join public.consent c on c.photo_id=i.photo_id and c.slot=i.role and c.scene_id=r.scene_id
     where r.id=$1 and c.revoked_at is null on conflict do nothing`, [renderId])
  await requireFaces(db, renderId)
}

export async function requireFaces(db: SqlQueryClient, renderId: string, expected?: string[]) {
  const result = await db.query<{ photo_id: string; slot: string; total: number }>(
    `select i.photo_id, f.slot, (select count(*)::int from public.render_inputs where render_id=$1) total
     from public.faces f
     join public.renders r on r.id=f.render_id
     join public.scenes s on s.id=r.scene_id
     join public.render_inputs i on i.render_id=r.id and i.role=f.slot
     join public.photos p on p.id=i.photo_id and p.user_id=r.user_id
     join public.consent c on c.id=f.consent_id and c.slot=f.slot and c.photo_id=p.id and c.scene_id=s.id
     where r.id=$1 and c.revoked_at is null and p.status='ready' and p.deleted_at is null
       and (c.expires_at is null or c.expires_at>now())
       and (r.idempotency_key is distinct from 'benchmark:'||r.id::text or
         (c.benchmark_granted_at<=now() and c.expires_at>now() and c.purge_after is not null))
       and p.consent_confirmed_at is not null and c.owner_18_verified_at<=now()
       and c.requester_18_verified_at<=now() and c.likeness_granted_at<=now()
       and (s.content_label='adult' or (s.content_label='explicit' and c.explicit_granted_at<=now()))
     order by f.slot for share of c,p,i,f,s`, [renderId])
  const rows = result.rows
  if (!rows.length || rows.length !== rows[0].total || (expected && rows.length !== expected.length) ||
      rows.some((row, i) => row.slot !== 'reference_' + (i + 1) || (expected && row.photo_id !== expected[i]))) {
    throw new MissingConsent()
  }
}
