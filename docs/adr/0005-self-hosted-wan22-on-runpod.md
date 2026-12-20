# ADR 0005 — Video generation: self-hosted Wan 2.2 on RunPod Serverless (adult content)

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Peach Studio renders **explicit adult content** (consenting adults, uploader's photo). Hosted APIs (Kling, Seedance, Veo, Runway, Luma, Pixverse) ban or moderate adult content, and Wan 2.5/2.7 are API-only while Wan 3.0 is closed. Quality must be judged, not assumed.

## Decision
**Primary:** self-hosted **Wan 2.2** (Apache 2.0) on **RunPod Serverless ComfyUI** — Wan 2.2 14B I2V fp8 + **Wan 2.2 Remix v3** (native NSFW) + LightX2V 4-step Lightning LoRA, umT5-XXL text encoder. Identity: ReActor/InsightFace face swap plus PuLID/InstantID/Phantom where the bake-off shows a win; **Wan 2.2 Animate-2** for reference-video motion. Post: RIFE interpolation, Real-ESRGAN 1080p, ffmpeg watermark preview + clean H.264/AAC master.
**Fallback:** an adult-friendly API (e.g. SpicyAPI) or LTX-2.5 (22B, synced audio, uncensored Gemma encoder) behind one provider adapter interface.
A bake-off (5 fixture photos × 6 representative scenes) picks the final provider per scene family before launch. GPU: 24 GB RTX 4090 for fp8 4-step; 48 GB tier for fp16 / 720p without offload. Install a keep-warm pool at peak (cold start observed 110–190 s).

## Consequences
- No vendor moderation surprises, lowest cost per render, full reproducibility via `scene_versions` (workflow_key, prompt template, model_config, seed).
- We own the worker image, model weights (network volume), upgrades and failure handling.
- Render cost and timings are tracked per render (`provider_cost_usd`, `render_events`) and reviewed against the Peach margin.