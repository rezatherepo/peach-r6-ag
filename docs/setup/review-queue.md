# Operator Review Queue (Gap #3a)

Peach Studio pauses live pipeline runs on persistent `public.moderation_reviews` rows at three operator gates:

| Gate | Trigger | Row `scores` shape | `needsScores` | Default wait window |
| --- | --- | --- | --- | --- |
| Gate 1 (First frame) | Hosted still before I2V | `{ "assetKey": "renders/..." }` | `false` | 180 s |
| Gate 2 (Prepared template) | Normalized video + masks | `{ "assetKey": "renders/..." }` | `false` | 600 s |
| Gate 3 (Quality review) | Post-swap QA pass | `{ "assetKey": "renders/...", "jobId": "..." }` | `true` | 300 s |

## Staff HTTP Endpoints

Both endpoints enforce `requireStaffRouteUser` (`profiles.role in ('operator', 'admin')`), same-origin CSRF checks on `POST`, and `Cache-Control: no-store`.

- `GET /api/admin/reviews?status=pending|decided|all&renderId=<uuid>&limit=<1..100>`
  - Default `status=pending`, `limit=50` (max `100`).
  - Pending rows sort oldest-first (`created_at asc`) so expiring gates surface at the top; decided rows sort newest-first (`decided_at desc`).
  - Attaches `assetPreviewUrl` (120 s presigned GET on the private `renders` bucket) **only** when R2 is configured and `scores.assetKey` is a safe `renders/...` path with no traversal or URL metacharacters, alongside `assetMediaType` (`image` | `video` | `null`).
- `POST /api/admin/reviews/[id]/decision`
  - Body: `{ decision: 'approved' | 'rejected', character?, motion?, temporal?, scene?, lighting?, notes? }`.
  - Uses `SELECT ... FOR UPDATE` inside a transaction.
  - Same decision on an already-decided row returns `200` with `replayed: true`; conflicting decision returns `409 REVIEW_ALREADY_DECIDED`; missing id returns `404 REVIEW_NOT_FOUND`.
  - Scored rows (`needsScores: true`) require all five `0..100` finite axes (`400 REVIEW_AXES_INVALID`) and reject approvals whose weighted score `(30*character + 25*motion + 20*temporal + 15*scene + 10*lighting) / 100` is below `85` (`422 REVIEW_SCORE_BELOW_THRESHOLD`). Axes merge into `scores` without overwriting `assetKey` or `jobId`.

## Operator UI & CLI

- **Web UI**: `/admin/reviews` polls `GET /api/admin/reviews?status=pending` every 2 seconds, renders the presigned image or video preview, calculates the live weighted score with an `< 85` warning, and submits decisions via `POST /api/admin/reviews/[id]/decision`.
- **CLI fallback**: `scripts/review.ts` remains supported for headless Gate 3 scoring:
  ```powershell
  node --env-file=.env.local --conditions=react-server --import tsx scripts/review.ts `
    --render-id <uuid> --character 92 --motion 90 --temporal 91 --scene 90 --lighting 92 --decision approved
  ```
