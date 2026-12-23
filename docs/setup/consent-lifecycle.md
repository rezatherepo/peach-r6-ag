# Consent & Legal Lifecycle Runbook (Gap #5)

Operational reference for trusted verifier consent intake, revocation, expiry enforcement, and automated R2 retention deletion with evidence.

- Schema: `supabase/migrations/0005_face_consent.sql`, `0007_consent_lifecycle.sql`, `0009_consent_lifecycle.sql`
- Server service: `lib/server/consent-api.ts`
- Staff API routes (`requireStaffRouteUser`, `profiles.role in ('operator', 'admin')`):
  - `GET /api/admin/consent` — list grants with lifecycle state, retention deadlines, and purge evidence
  - `POST /api/admin/consent` — create a verified consent grant
  - `GET /api/admin/consent/[id]` — inspect a grant and its append-only `consent_events` audit trail
  - `PATCH /api/admin/consent/[id]` — update mutable fields on an active/unrevoked, unpurged grant
  - `POST /api/admin/consent/[id]/revoke` — idempotent staff revocation with required audit reason
  - `POST /api/admin/consent/purge` — dry-run or on-demand execution of retention purge
- Operator CLI: `scripts/consent.ts`
- Scheduled purge job: `pg-boss` queue `consent.purge` (`15 * * * *`, hourly) wired in `lib/server/queue.ts`, `lib/server/renders/crons.ts`, and `scripts/worker.ts`

## 1. Evidence Classification & Retention Defaults

Every new grant created via the staff API or CLI must declare `verificationMethod`:

- `verified_identity`: independently verified real-person 18+ identity/liveness and signed likeness consent stored in a private vault.
- `owner_attested_synthetic`: owner-attested synthetic (non-real-person) reference used only for staging/benchmark validation.
- Legacy pre-0009 rows retain `verification_method = null` for backward compatibility and are filterable via `?verificationMethod=legacy`.

Default retention policy (configurable via environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PEACH_CONSENT_DEFAULT_TTL_DAYS` | `30` | Default `expires_at` offset from intake when caller omits `expiresAt` |
| `PEACH_CONSENT_PURGE_GRACE_DAYS` | `7` | Default `purge_after` grace period after `expires_at` when caller omits `purgeAfter` |

Database and service invariants:
- `purge_after >= expires_at` (and `expires_at` is required whenever `purge_after` is set).
- Verification and grant timestamps (`owner18VerifiedAt`, `requester18VerifiedAt`, `likenessGrantedAt`, `explicitGrantedAt`, `benchmarkGrantedAt`) cannot be in the future.
- Photo must exist, belong to an active (non-deleted, non-suspended) profile, have `status = 'ready'`, `face_count = 1`, `deleted_at is null`, and `consent_confirmed_at is not null`.
- `slot` (`reference_1..3`) must not exceed `scenes.reference_count`.
- Only one unrevoked grant (`revoked_at is null`) may exist per `(photo_id, scene_id, slot)`; `evidence_ref` is globally unique.
- Revoked grants cannot be reactivated (`deny_grant_reactivation`), purged grants cannot be unpurged (`deny_grant_unpurge`), and `consent_events` rows cannot be updated (`deny_consent_event_update`).

## 2. Creating a Grant (Trusted Verifier Intake)

### Via Operator CLI

```powershell
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts create `
  --photo <photo-uuid> `
  --scene soft-focus `
  --slot reference_1 `
  --owner-ref "kyc:provider-case-12345" `
  --evidence-ref "r2://peach-uploads-dev/vault/kyc/case-12345.json" `
  --method verified_identity `
  --owner-18 2026-12-23T12:00:00Z `
  --requester-18 2026-12-23T12:00:00Z `
  --likeness 2026-12-23T12:00:00Z `
  --explicit 2026-12-23T12:00:00Z `
  --expires 2027-01-22T12:00:00Z `
  --purge-after 2027-01-29T12:00:00Z `
  --reason "Verified adult ID and signed model release"
```

### Via Staff API

`POST /api/admin/consent` (authenticated operator/admin session cookie, `Content-Type: application/json`):

```json
{
  "photoId": "<photo-uuid>",
  "sceneId": "soft-focus",
  "slot": "reference_1",
  "ownerRef": "kyc:provider-case-12345",
  "evidenceRef": "r2://peach-uploads-dev/vault/kyc/case-12345.json",
  "verificationMethod": "verified_identity",
  "owner18VerifiedAt": "2026-12-23T12:00:00Z",
  "requester18VerifiedAt": "2026-12-23T12:00:00Z",
  "likenessGrantedAt": "2026-12-23T12:00:00Z",
  "explicitGrantedAt": "2026-12-23T12:00:00Z",
  "expiresAt": "2027-01-22T12:00:00Z",
  "purgeAfter": "2027-01-29T12:00:00Z"
}
```

## 3. Revoking a Grant

Revocation is immediate and idempotent. Calling revoke on an already-revoked grant returns HTTP `200` with `replayed: true` and preserves the original `revoked_at` timestamp.

```powershell
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts revoke <consent-uuid> --reason "Subject requested withdrawal"
```

Or via staff API: `POST /api/admin/consent/<consent-uuid>/revoke` with `{ "reason": "Subject requested withdrawal" }`.

## 4. Retention Purge & Shared-Photo Safety Rule

The worker executes `consent.purge` hourly (and operators can inspect or trigger it via `scripts/consent.ts purge [--dry-run]` or `POST /api/admin/consent/purge`).

- **Candidate selection**: grants where `purged_at is null` and `purge_after is not null` and `purge_after <= now`.
- **Concurrency safety**: each candidate is locked with `FOR UPDATE SKIP LOCKED`, and photo-level deletion decisions are serialized with `pg_advisory_xact_lock(hashtext(photo_id))`.
- **Vault object deletion**: when `evidence_ref` points to a private object in the `uploads` bucket (`r2://<R2_BUCKET_UPLOADS>/vault/...` or `vault/...`), the job checks `HEAD` (recording bytes) and deletes it. External vault references (non-R2 URIs) are never deleted in R2 and are recorded with `vaultDisposition: "external_ref_not_in_r2"`.
- **Shared-photo safety rule**: a photo's R2 assets (`original_key`, `processed_key`, `thumb_key`) and DB row (`photos.status = 'deleted', deleted_at = now`) are deleted **only when no other active (non-revoked, non-expired, non-purged) grant and no active render still reference that `photo_id`** — i.e., once no active grant/render remains and the earliest `purge_after` has passed. While another active grant or active render remains, photo deletion is deferred (`purge_evidence.status = "deferred"`, `consent_events.action = "purge_deferred"`), and subsequent hourly runs re-check idempotently until safe.
- **Idempotency & deletion evidence**: every object deletion checks `HEAD` before `DELETE` (missing keys are recorded in `missingKeys` without failing). Once all required objects are removed, `consent.purged_at` and `consent.purge_evidence` (`purgedKeys`, `missingKeys`, `bytesRemoved`, `photoDeleted`, `vaultDeleted`, `evidenceRef`, `actor`) are committed alongside an append-only `consent_events` (`purged`) row.

### Verifying Deletion Evidence

```powershell
# Overview counts and last 20 purged grants with evidence
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts report

# List grants filtered by status (active | expired | revoked | pending_purge | purged)
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts list --status purged

# Full grant record + append-only consent_events audit log
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts get <consent-uuid>

# Dry-run upcoming purge candidates without touching R2 or Postgres
node --env-file=.env.local --conditions=react-server --import tsx scripts/consent.ts purge --dry-run
```

## 5. Runtime Enforcement & Signed-URL TTL Caveat

- **Expiry boundary**: `expires_at <= now` fails closed immediately across `bindFaces`, `requireFaces`, `createRenderJob` (live mode), `stageBenchmark`, `retryRender`, `orchestrateRender` (before hosted calls, swap submission, and capture/acceptance), `getRenderDetail`, and `unlockRenderClean`.
- **Revoked & purged grants**: any grant with `revoked_at is not null` or `purged_at is not null` fails closed across all of the same paths (`403 CONSENT_REQUIRED`).
- **Row Level Security**: `public.consent`, `public.consent_events`, and `public.faces` have RLS enabled and all privileges revoked from `anon` and `authenticated`; only server-side connections (`service_role` / privileged backend pool) can read or write them.
- **Signed-URL TTL caveat**: revoking, expiring, or purging a grant immediately prevents any **new** presigned delivery URL from being issued (`getRenderDetail`, `unlockRenderClean`, `getPhotoSignedUrl`). However, any presigned R2 URL that was already minted prior to revocation/expiry remains valid at Cloudflare R2 until its short TTL expires (`120` seconds for private render delivery in `lib/server/renders/queries.ts`). Do not attempt out-of-band URL revocation; keep render delivery TTLs short (`120 s`).

## 6. Gate 3 Quality Review CLI & Staging Happy-Path Verification

Live non-benchmark renders (for example, `soft-focus` 5s free trial -> `preview_720.mp4`, Real-ESRGAN x2 `clean_1080.mp4`, and `poster.jpg`) open a pending `public.moderation_reviews` row after all frames pass mandatory `PEACH_QA_LIMITS`. Approve or reject within the 300-second review window using `scripts/review.ts` after inspecting the rendered outputs:

```powershell
node --env-file=.env.local --conditions=react-server --import tsx scripts/review.ts `
  --render-id <render-uuid> `
  --character 94 --motion 91 --temporal 93 --scene 94 --lighting 93 `
  --decision approved `
  --notes "Verified 1080p clean master and poster"
```

- Refuses `--decision approved` if weighted score `(30*character + 25*motion + 20*temporal + 15*scene + 10*lighting) / 100 < 85`.
- Normal live staging path proven on `2026-12-23` (render `74a7973f-e453-4c27-8379-3dda1849da66`, consent `f03408db-a397-49bb-913f-a3579327dbc6`, RunPod job `6e3b31cf-6469-4bbe-b704-6767ff3ebce5-e2`, weighted score `92.95/100`).
- `npm run db:seed` idempotently re-arms the `Launch flash bonus` campaign (`+100` Peaches, 30-day window) whenever expired or inactive so real Supabase users can claim starter Peaches at `/peaches`.
