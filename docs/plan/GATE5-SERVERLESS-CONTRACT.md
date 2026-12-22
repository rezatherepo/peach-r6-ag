# Gate 5 — Runpod Serverless Face-Swap Contract (v2) & Deploy Runbook

> Matches `buildRunpodSubmitPayload()` in [lib/server/providers/swap.ts](../../lib/server/providers/swap.ts) and [worker/faceswap_handler.py](../../worker/faceswap_handler.py) field-for-field.

---

## 1. Input Payload (`POST https://api.runpod.ai/v2/<ENDPOINT_ID>/run`)

```json
{
  "input": {
    "contract_version": 2,
    "render_id": "<uuid>",
    "template_slug": "beta-explicit-solo",
    "duration": "5s",
    "template_video_url": "<presigned GET URL from R2_BUCKET_SCENES, TTL >= 1800s>",
    "metadata_url": "<presigned GET URL from R2_BUCKET_SCENES, TTL >= 1800s>",
    "mask_urls": [
      "<presigned GET URL for masks/actor_1.mp4, TTL >= 1800s>"
    ],
    "audio_url": null,
    "photos": [
      "<presigned GET URL from R2_BUCKET_UPLOADS, TTL >= 1800s>"
    ],
    "quality": "720p",
    "produce_both_masters": true,
    "upscale_path": "path_e_real_esrgan_x2",
    "swap_defaults": {
      "mode": "mask_crop",
      "variant": "hyperswap_1c_256",
      "pixel_boost": "512x512",
      "photos_per_actor": 1
    },
    "output_keys": {
      "preview_720": "renders/<render_id>/preview_720.mp4",
      "clean_1080": "renders/<render_id>/clean_1080.mp4",
      "poster": "renders/<render_id>/poster.jpg"
    },
    "output_put_urls": {
      "preview_720": "<presigned PUT URL (video/mp4) into R2_BUCKET_RENDERS, TTL >= 1800s>",
      "clean_1080": "<presigned PUT URL (video/mp4) into R2_BUCKET_RENDERS, TTL >= 1800s>",
      "poster": "<presigned PUT URL (image/jpeg) into R2_BUCKET_RENDERS, TTL >= 1800s>"
    }
  }
}
```

### Locked Rules
- `swap_defaults.mode`: `"mask_crop"` for Solo (`1` actor), `"mask_first"` for Duo/Trio (`2–3` actors).
- `swap_defaults.variant`: `"hyperswap_1c_256"`, `pixel_boost`: `"512x512"`, `photos_per_actor`: `1`.
- Both `720p` and `1080p` requests produce **both** `preview_720` (720×1280) and `clean_1080` (Path E `real_esrgan_x2` → Lanczos `1080×1920` → `libx264 crf 19`). Unlocking clean 1080p never re-renders.
- If `audio_url` is non-null, the handler muxes `-c:v copy -c:a aac -b:a 192k -shortest` before Path E.

---

## 2. Output Payload (`COMPLETED` response `.output`)

```json
{
  "preview_720_key": "renders/<render_id>/preview_720.mp4",
  "clean_1080_key": "renders/<render_id>/clean_1080.mp4",
  "poster_key": "renders/<render_id>/poster.jpg",
  "cost_usd": 0.025,
  "wall_s": 101.4,
  "output_bytes": { "preview_720": 1234, "clean_1080": 5678, "poster": 900 },
  "arcface_mean": 0.6601
}
```

All three files are uploaded via HTTP `PUT` directly to `output_put_urls.*` before returning.

---

## 3. Timeouts & Poll Budget

| Setting | Default | Purpose |
| --- | --- | --- |
| `PRESIGN_WORKER_TTL_SECONDS` | `1800` | Presigned template GET & output PUT URL TTL |
| `PIPELINE_POLL_MS` | `3000` | Poll interval for `RealSwapProvider` |
| `PIPELINE_MAX_POLLS` | `360` | 1080 s of intervals, 1200 s wall deadline |
| `render.orchestrate` `expireInSeconds` | `max(1320, pollBudget + 240)` | pg-boss job expiry strictly exceeds poll budget |
| `render.reaper` default timeout | `max(1320, RENDER_TIMEOUT_SECONDS, pollBudget + 240)` | Prevents reaping healthy in-flight Runpod jobs |

---

## 4. Deploy (Gate 5 Runbook)

1. **Build & push image (linux/amd64):**
   ```bash
   docker build --platform linux/amd64 -f worker/Dockerfile.faceswap -t <DOCKERHUB_USER>/peach-faceswap:3.7.1 .
   docker push <DOCKERHUB_USER>/peach-faceswap:3.7.1
   ```
2. **Create Runpod Serverless Endpoint:**
   - Image: `<DOCKERHUB_USER>/peach-faceswap:3.7.1`
   - GPU: **RTX 4090 (24 GB)** (peak VRAM ~10.6 GB measured in Gate 1)
   - Min workers: `0` (scale-to-zero), Max workers: `2–3`
   - Idle timeout: `10–15 s`, Execution timeout: `900 s`
   - FlashBoot: enabled
   - Env: `GPU_HOURLY_USD=0.89`, `FACEFUSION_DIR=/opt/facefusion`, `FACEFUSION_PYTHON=python3.11`
3. **Configure app & worker env:**
   ```env
   RUNPOD_API_KEY=<key>
   RUNPOD_ENDPOINT_ID=<endpoint_id>
   PIPELINE_MOCK=false
   PIPELINE_POLL_MS=3000
   PIPELINE_MAX_POLLS=360
   ```
4. **Live smoke test:**
   ```bash
   node --conditions=react-server --import tsx .qa/runpod-swap-smoke.ts
   ```
   Verifies one `beta-explicit-solo/5s` swap + Path E clean 1080p PUT upload to `R2_BUCKET_RENDERS`, prints `cost_usd`, `wall_s`, `arcface_mean`, and cleans up test objects.
