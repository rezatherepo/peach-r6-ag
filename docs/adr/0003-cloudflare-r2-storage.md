# ADR 0003 — Object storage: Cloudflare R2 (private buckets + signed URLs)

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
User photos and rendered videos are large, read repeatedly and must stay private. Card-free, adult-friendly operation favours zero-egress storage.

## Decision
Use **Cloudflare R2** with private buckets `peach-uploads-{env}`, `peach-renders-{env}` and a public CDN bucket `peach-scenes-public-{env}` for scene previews/posters. Browser uploads use presigned PUT URLs; playback and downloads use short-lived signed GET URLs (default 900 s) issued only after an ownership check.

## Consequences
- No public user media URLs; "Share render" (if enabled) uses revocable share tokens.
- Key layout: `uploads/{userId}/{photoId}/…`, `renders/{userId}/{renderId}/…`, `scenes/{sceneId}/v{n}/…`.
- Deleting an account or render purges the matching R2 prefix.