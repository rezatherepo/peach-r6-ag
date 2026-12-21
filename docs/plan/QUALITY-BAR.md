# Peach Studio — Video Quality Bar, Pipeline Upgrades & Workflow Audit

**Checked & dated:** `2026-12-21` · **Baseline commit:** `fba7e69` · **Sources cross-checked:** `docs/adr/0005-self-hosted-wan22-on-runpod.md`, `lib/providers/types.ts`, `lib/providers/routing.ts`, `worker/manifest.json`, `worker/workflows/*.json`, plus live HuggingFace, GitHub, ComfyUI docs, and competitor pages.

---

## 1. Product Reference & Competitive Position (`2026-12-21`)

### What Peach Studio Is Modelled On
Per `README.md:3`, `BACKEND-CHECKLIST.md:50,151–185`, and `ADR 0005`, Peach Studio delivers **preset-scene and freeform portrait-to-video generation for consenting explicit adult (18+) content** using uploaded user photos (`Solo`, `Duo`, `Trio`). In UI/UX terms it pairs a **preset scene catalog with mobile-first 9:16 portrait previews** (similar to scene-preset consumer studios such as **Higgsfield**) with **self-hosted open weights (`Wan 2.2` / `Wan 2.2 Remix v3`) + adult-friendly fallback (`SpicyAPI`)** because mainstream hosted APIs moderate or ban adult outputs (`ADR 0005`).

### Live Competitive Comparison (`2026-12-21`)

| Platform / Model | Adult (18+) Content | Resolution & Max Length | FPS & Audio | Verified Price Benchmark (`2026-12-21`) | Key Strength / Gap vs Peach Studio |
|---|---|---|---|---|---|
| **Peach Studio (Target)** (`app/peaches/page.tsx:12`, `ADR 0005`) | **Yes (primary focus, private buckets)** | `480p` / `720p` preview → **`1080p` clean master**; `8–15 s` scenes, `5–30 s` freeform | `16` native → **`32/30` (Pro `60`) fps**; optional ambient audio | Plans `$9.99 / $29.99 / $49.99` (`$0.0083–$0.0042/Peach`); `8 s 720p` = `200` Peaches (`$0.83–$1.67` billed vs `~$0.04–$0.12` GPU cost) | Owns full adult workflow, identity polish, watermark preview → clean master unlock; **must match commercial face/skin cleanliness via upgrades below**. |
| **Higgsfield** (`https://higgsfield.ai/pricing`) | Blocked (hosted frontier API moderation) | `720p` / `1080p` / `4K` (routes Seedance, Kling, Veo, Wan) | Up to `30 fps` + native audio on Veo/Kling | Starter `$19/mo` (`270` cr), Plus `$47/$59` (`1,200` cr), Ultra `$79–$225` (`3k–9k` cr). `Wan 2.2` ~`7 cr/5s`; `Seedance 2.5` `35 cr/5s` | Great preset UX & fast UI; **strict SFW filtering** and high per-clip cost on top models (`Seedance 2.5 1080p` = `80 cr/5s`). |
| **Runway Gen-4.5** (`https://help.runwayml.com/hc/en-us/articles/46974685288467-Creating-with-Gen-4-5`) | Prohibited | `720p` native; `2–10 s` | `24` or `25 fps`; silent/separate | API `$0.12/s` (`$0.60 / 5 s`, `12` credits/s) | Top camera/cinematic physics, but **720p base cap**, start-frame/text only (no multi-person Trio swap), strict moderation. |
| **Kling 3.0** (`https://kling3.io/`, `tryleap.ai`, `3daistudio.com`) | Prohibited | `1080p` / `4K`; `5–15 s` | `30 fps`; optional synced audio | `$29.90–$129.90/mo` consumer; `$0.57 / 5 s` API w/o sound (`~96 s` latency) | Very strong 15 s motion physics & subject locking, **closed moderated platform**. |
| **Seedance 2.0 / 2.5** (`tryleap.ai`, `3daistudio.com`) | Prohibited | Up to `1080p` (`2.0` `4K`); `5–15 s` | Native motion/multi-shot | `$1.55 / 5 s` 720p default run on Leap; `$0.44+/s` premium | Strong multi-shot coherence, **expensive & SFW-only**. |
| **Google Veo 3.1** (`tryleap.ai`, `3daistudio.com`) | Prohibited | Up to `1080p` (`4K Fast`); `4–8 s` | Native audio default | `$1.04–$4.00 / 8 s` (`Lite` `$0.27 / 4 s` 720p) | Best integrated sound, **8 s hard cap & heavy safety filters**. |
| **Raw Wan 2.2 Spicy APIs** (`comfy.icu`, `WaveSpeed` benchmark) | **Yes** | `480p` / `720p`; `5–8 s` typical | `16 fps` raw unless post-processed | `$0.03–$0.04/s` (`~$0.15–$0.32` per clip) | Cheap uncensored fallback, **but** suffers from raw `16 fps` choppiness, identity drift without multi-stage face polish, and no crisp `1080p` upscaled master. |

**How Peach Studio Beats Competitors:** Combining (1) **curated scene recipes** (`scene_versions` tested per camera angle), (2) **uncensored open weights (`Wan 2.2 Remix`) + uncensored text encoder**, (3) **dedicated face-identity injection + high-res `1080p` super-res + `RIFE` `32/30 fps` temporal polish**, and (4) **two-tier preview (`720p` watermarked) → clean master (`1080p` unlock)** lets Peach deliver sharper close-up identity and smoother playback than generic `$0.04/s` Wan Spicy wrappers at `< 1/5th` of closed flagship API costs.

---

## 2. Measurable Output Quality Gates Per Capability

Every capability in `lib/providers/types.ts:3-12` (`CAPABILITIES`) MUST pass automated `ffprobe` / CV checks in Phase 8.9 before moving from `moderating` → `ready`.

| Capability | Resolution (`portrait` / `landscape`) & Latent Note | FPS Target | Duration & Frame Rule (`wanFrames`) | Codec / Container / Bitrate Cap | Poster & Visual Artifact Gates | Identity & Temporal Thresholds |
|---|---|---|---|---|---|---|
| **`scene_video`** | Preview `720x1280` (`1280x720`) · Clean **`1080x1920`** (`1920x1080`) after `upscale_1080p` *(Note: run diffusion at `480x848` or `720x1280` — `854` is NOT `mod 16`!)* | `16` raw → **`32 fps` or `30 fps`** (`RIFE 2x` -> conform) | `8 s` (`129` raw frames) or `15 s` (`241` raw frames) | H.264 High L4.1, `yuv420p`, `movflags +faststart`; AAC `128k` if audio present; `720p <= 4 Mbps`, `1080p <= 9 Mbps` | WebP poster `>= 720px` short edge, `<= 300 KB`, Laplacian sharpness `>= 60`, 0 black/solid-green frames | ArcFace cosine similarity **`>= 0.45`** hard floor (**`>= 0.55`** hero target) sampled at 0%, 25%, 50%, 75%, 95% frames; detected faces `== scene.cast` count; inter-frame flow flicker delta `< 0.08` |
| **`freeform_video`** | `480p` (`480x848` padded/scaled to `480x854`), `720p` (`720x1280`), `1080p` (`1080x1920` Studio/Pro) | `16` raw → **`32 fps`** (`RIFE 2x`) | `5–30 s` (`wanFrames(dur, 16)`); `> 8 s` locked to Studio/Pro (`lib/pricing.ts:21`) | Same H.264 `yuv420p +faststart`; `480p <= 2 Mbps`, `720p <= 4 Mbps`, `1080p <= 9 Mbps` | Same non-blank poster, no edge tiling seams, duration matches request within `±0.25 s` | When `has_photo = true`, ArcFace cosine **`>= 0.42`** (wider allowance for user-prompt camera motion); text-only stays free of multi-head/extra-limb collapses |
| **`freeform_video_ref`** | Driven by ref aspect / clamped `480p`/`720p` latent → optional `1080p` upscale | Matches target `30/32 fps` | Driven by `ref_video` (`0.5–5.0 s` cap per Phase 3.3, repeated/trimmed to `duration_seconds`) | Same H.264 `yuv420p +faststart`; preserve motion clarity without macroblocking (`CRF <= 21`) | Clean background/pose continuity from frame 1; no phantom edge ghosting | ArcFace cosine **`>= 0.45`**; pose-to-reference temporal alignment verified during golden test |
| **`photo_still`** | `720p` = `720x1280` (`1024px+` SDXL latent downscaled), `1080p` = **`1080x1920` / high-res `<= 2048px`** *(480p blocked in UI)* | N/A (still image) | N/A | Clean `PNG` (`lossless`) or `WebP` (`q=92`), `<= 8 MB`, EXIF stripped, sRGB ICC | Zero clipped highlights `> 5%` area, `1` clean face (or `N` expected), no extra-finger/double-pupil artifacts | ArcFace cosine **`>= 0.55`** (`InstantID` + `RealVisXL` excels here); crisp eye/tooth/skin-pore sharpness |
| **`face_swap`** | Intermediate step operating on face crops (`>= 256px` crop) before `upscale_1080p` | Inherits clip | Per-frame chunked (`<= 32` frames/batch to avoid VRAM OOM) | Intermediate lossless PNG/uncompressed frame tensors | Zero rectangular face-mask border halo, colour temperature match within `Delta-E < 6` | ArcFace similarity bump `>= +0.10` over base I2V without smoothing skin into plastic |
| **`upscale_1080p`** | **Definition of "Clean 1080p":** `1080x1920` (portrait) / `1920x1080` (landscape), **even pixel dimensions**, **no watermark**, supersampled via `RealESRGAN_x4plus` (`2x–4x` then Lanczos downsample) | Matches input | Exact frame count preservation | H.264 High L4.1, `yuv420p`, `CRF 18–20`, cap `9 Mbps`, `movflags +faststart` | No ringing/halos around high-contrast lashes/hair, crisp edge acuity vs bilinear `ffmpeg` zoom | SSIM >= `0.90` structure preservation vs native `720p` downsample; no frame drops |
| **`interpolate`** | Preserves input resolution | `16 fps` → `32 fps` (`2x` `RIFE`) or `60 fps` (`4x` Pro) | Preserves duration (`frames_out = frames_in * mult`) | Same master H.264 pipeline | Zero jelly/warping artifacts on fast hand/body sweeps | Motion smoothness score visually clean on fast limb traversal |
| **`watermark_preview`** | **`720x1280`** (`1280x720`) max (`480p` stays `480p`) | `<= 30/32 fps` | Exact match to clean render | H.264 Main `yuv420p +faststart`, `CRF 23`, cap **`3.5 Mbps`** (fast mobile load) | Bottom-right or subtle diagonal vector SVG/PNG brand mark (`~30–40%` opacity, >= 12px margin), **non-destructive to face**, fast poster `WebP <= 250 KB` | Identical motion/identity to clean master (`preview` is transcode + overlay ONLY — **never** a second cheap diffusion run!) |

---

## 3. Pipeline Upgrades Over Baseline (`Wan 2.2` + `RealVisXL`)

Costs below use RunPod `2026-12-21` rates (`RTX 4090` Secure `$0.89/hr` = `$0.000247/s`; `A40` Secure `$0.59/hr` = `$0.000164/s`; `L40S` Secure `$1.09/hr` = `$0.000303/s`). **Runtime ranges are engineering estimates to validate during the Phase 8 bake-off.**

| Upgrade Over Baseline Workflow | Problem Solved | Est. Extra Time (`8 s` clip) | Est. Extra GPU Cost / Clip | Tier / Shipping Scope |
|---|---|---:|---:|---|
| **1. Deterministic seeds + `mod 16` Wan latents (`480x848` / `720x1280`) + `FastUnsharpSharpen`** *(as in official FeiHou Remix workflow)* | Prevents blurry VAE edges and Wan `4k+1` / latent-dimension tensor crashes without adding LoRA interference | `~0–1 s` | `< $0.001` | **Launch Default** (all plans) |
| **2. Color / Film-Grain / S-Curve FFmpeg Micro-Grade** (`eq=contrast=1.04:saturation=1.03`, subtle `noise` grain, `+faststart`, `yuv420p`) | Fixes flat washed-out Wan skin tones & kills AI plastic look during H.264 compression | `< 2 s` CPU (worker) | `~$0.000` (worker container) | **Launch Default** (all plans) |
| **3. Identity Conditioning *During* Diffusion (`Phantom`/`PuLID` bake-off + front-reference portrait framing)** | Reduces reliance on post-only face swap (`ReActor`), preserving side-profile ear/jaw consistency | `+3–8 s` | `~$0.001–$0.002` | **Launch Default** (pending bake-off win & commercial license clearance) |
| **4. Batched Skin-Aware Face Restore (`chunk <= 32 frames`)** | Prevents `129`-frame `ReActor`/restore VRAM OOM and avoids full-frame plastic skin smoothing | `+8–15 s` | `~$0.002–$0.004` | **Launch Default on `1080p`** / Hero scenes |
| **5. `RealESRGAN_x4plus` Supersampled `1080p` Master (`x2/x4` tiled -> Lanczos `1080x1920`)** | Delivers genuine crisp `1080p` worthy of `200`/`400`-Peach clean unlock rather than upscaled blur | `+15–30 s` | `~$0.004–$0.009` | **Launch Default for Clean `1080p` / Studio & Pro** *(never burned on free `720p` previews)* |
| **6. `RIFE v4.9` `2x` (`16 → 32 fps`) & `4x` (`16 → 64 → 60 fps`)** | Eliminates Wan's robotic `16 fps` cadence; `60 fps` gives ultra-fluid Studio/Pro motion | `2x`: `+4–8 s` · `4x`: `+12–20 s` | `2x`: `~$0.001–$0.002` · `4x`: `~$0.004–$0.006` | **`2x` (`30/32 fps`) = Launch Default** · **`60 fps` = Pro-Only Extra** |
| **7. `48 GB VRAM` Tier (`A40` / `L40S`) for `15 s` & `720p` Un-offloaded Diffusion + `Wan Animate BF16`** | Eliminates CPU offload throttling on 14B models (`241` frames) & fits `34.55 GB` Animate BF16 cleanly | Faster wall-clock (`-25–40%` vs offloaded 24GB) | `A40` `$0.59/hr` is actually **cheaper/hr** than 4090 Secure `$0.89/hr`! *(Bench speed vs `L40S` in bake-off)* | **`A40`/`L40S` = Studio/Pro & Duo/Trio & Ref-Video Default** |
| **8. Preview-First Smart Unlock Architecture** | User pays `200`/`400` Peaches -> `720p` clean master already rendered OR `upscale_1080p` runs on demand at unlock -> protects margin on un-unlocked previews | Saves `~15–30 s` on un-unlocked jobs | Saves `~40%` post-GPU spend | **Launch Default (`ADR 0005` + Appendix G)** |

---

## 4. Golden Test & Bake-Off Protocol (Phase 8 Prerequisite)

### Fixed Fixture Set (Legal & Diverse)
- **5 Golden Portrait Photos (`21+`):** **Zero Unsplash/Pexels stock photos** (their licenses ban adult/competing dataset use — `help.unsplash.com`, checked `2026-12-21`). Source **5 consenting 21+ model-released photos** (or verified synthetic 21+ photoreal portraits) covering:
  1. Warm indoor soft frontal light (female, wavy hair partial brow occlusion)
  2. Low-key moody side light / deep shadows (female, dark skin tone)
  3. Bright daylight outdoor / cool skin tone (male/androgenous or partner 2 for Duo)
  4. Glasses / jewelry / bangs edge case (occlusion stress test)
  5. Trio fixture (`3` distinct adult subjects) + `1` clean `4 s` vertical dance/motion `ref_video.mp4`
- **6 Representative Scenes (`BACKEND-CHECKLIST.md:1137`) + Freeform:**
  1. `soft-focus` (`Solo 8 s`, intimate close-up baseline — `try-free` hero)
  2. `last-light` (`Solo 8 s`, warm golden backlight / flare stress)
  3. `velvet-evening` (`Solo 15 s`, moody low-key skin tone test)
  4. `night-bloom` (`Solo 8 s`, dark background + neon highlight flicker test)
  5. `two-of-a-kind` (`Duo 15 s`, 2-identity consistency without face bleed)
  6. `electric-heart` (`Solo 8 s`, higher motion dynamics)
  7. *Additional Trio & Ref check:* `holiday-at-home` (`Trio`) + `freeform_video_ref` (`12 s`) + `photo_still` (`1080p`)
- **Fixed Seeds & Prompts:** Lock exact `seed` values `[4201, 4202, 4203]` per fixture and identical English prompts across candidate workflows (`RTX 4090` vs `A40` vs `L40S`, baseline vs upgrades, `RunPod` vs `SpicyAPI`).

### Judge, Blind Scorecard & Numeric Pass Line
- **Judges:** Automated QA script (`ffprobe` + InsightFace/ArcFace score + GPU wall-clock cost) + **Owner** scoring blind A/B side-by-side renders against Higgsfield/Runway quality expectation and raw Wan Spicy baseline.
- **Scorecard (`1–5` scale per axis, 25 points max per sample):**
  1. **Identity Similarity** (`30%` weight — looks unmistakably like fixture photo)
  2. **Skin & Lighting Realism** (`25%` weight — no waxy/over-sharpened texture or dead eyes)
  3. **Motion & Anatomy** (`20%` weight — natural limbs, lips, hands, hair inertia)
  4. **Temporal Stability** (`15%` weight — zero strobe flicker, zero face popping across turns)
  5. **Prompt & Scene Adherence** (`10%` weight — mood, angle, camera rhythm match scene card)
- **Ship Gate (Minimum Numeric Pass Line):**
  - **100%** pass on automated format/artifact/`ffprobe` checks + **ArcFace cosine `>= 0.45`** (scene avg `>= 0.52`).
  - **Owner Weighted Mean Score `>= 4.0 / 5.0`** across the `5 x 6` matrix, with **zero renders scoring `<= 2`** on Identity or Anatomy.
  - **Observed GPU Cost Ceiling:** `8 s 720p <= $0.15/clip`, `15 s Duo 1080p <= $0.40/clip` (`Provider Cost USD` logged per clip).

---

## 5. Exact Cross-Check of Repo Workflows (`worker/workflows/*.json` & `worker/manifest.json`)

Checked line-by-line on `2026-12-21` against upstream ComfyUI built-in nodes, `cubiq/ComfyUI_InstantID/InstantID.py`, `Gourieff/ComfyUI-ReActor`, `Fannovel16/ComfyUI-Frame-Interpolation`, `FX-FeiHou/wan2.2-Remix`, and HuggingFace repos (`P2` setup notes in `OWNER-SETUP-CHECKLIST.md` incorporate all weights/nodes/license findings below). Offline template and dimension repairs were applied in `worker/workflows/*.json`, `worker/manifest.json`, `worker/extra_model_paths.yaml`, and `lib/providers/types.ts` (enforced by `tests/providers/contract.test.ts`); live GPU validation remains for Phase 8 Track B.

| File / Node (`worker/`) | Original Issue Found | Upstream Verification (`2026-12-21`) | Status & Fix Applied / Remaining |
|---|---|---|---|
| `worker/workflows/wan22_animate_ref_video.json` — Node `9` (`WanAnimateToVideo`) | Passed `"video": ["8", 0]` (`VHS_LoadVideo` image output) | Upstream `WanAnimateToVideo` (`docs.comfy.org/built-in-nodes/WanAnimateToVideo`) has **NO `video` input socket**; accepts `pose_video`, `face_video`, `background_video`, `character_mask`. | **FIXED offline:** Removed `"video"`, wired `pose_video`, `face_video`, `background_video` (confirm face-crop preprocessing on first GPU boot). |
| `worker/workflows/instantid_photo_still.json` — Node `7` (`ApplyInstantID`) | Passed `"face_analysis": ["3", 0]`; omitted `control_net` input (`manifest.json` put ControlNet inside `instantid/`) | Upstream `cubiq/ComfyUI_InstantID/InstantID.py` requires **`"insightface"`** **AND** **`"control_net"`** from `ControlNetLoader` (`models/controlnet/`). | **FIXED offline:** Renamed to `"insightface"`, added Node `12` (`ControlNetLoader`), moved ControlNet weight to `dir: "controlnet"` in `manifest.json` & `extra_model_paths.yaml`. |
| `worker/manifest.json` (`instantid_photo_still` checkpoint) | Listed `realvisxlV50_v50Bakedvae.safetensors` on HF `SG161222/RealVisXL_V5.0` | HF `SG161222/RealVisXL_V5.0` names the file **`RealVisXL_V5.0_fp16.safetensors`** (`6.94 GB`). | **FIXED offline:** Standardised to `RealVisXL_V5.0_fp16.safetensors` in `manifest.json`. |
| `worker/workflows/wan22_remix_v3_scene_video.json` — Node `20` (`ReActorFaceSwap`) | Passed `"face_restore_model": "codeformer.pth"`, listed `comfyui-reactor-node`, unchunked 129-frame pass | Upstream `ComfyUI-ReActor` downloads **`codeformer-v0.1.0.pth`**; Registry ID is **`comfyui-reactor`**; 129-frame unchunked pass risks 24 GB OOM; InsightFace/CodeFormer are **non-commercial**. | **FIXED offline (schema/filenames):** Updated to `codeformer-v0.1.0.pth`, `inswapper_128.onnx` in `manifest.json`, `comfyui-reactor`, documented `<=32`-frame chunking. **Remaining:** resolve commercial licensing before billing. |
| `worker/workflows/wan22_remix_v3_scene_video.json` + `manifest.json` (Lightning LoRAs) | Cited Lightning LoRAs to `lightx2v` instead of `Kijai/WanVideo_comfy`; double-LoRA over Remix lighting | Official `FX-FeiHou/wan2.2-Remix` workflow loads no external Lightning LoRA (targets ~8 steps); `FX-FeiHou` is `license: other`. | **FIXED offline (attribution):** Updated HF source to `Kijai/WanVideo_comfy`. **Remaining (Phase 8 GPU bake-off):** compare 4-step double-LoRA vs official 8-step Remix graph. |
| `worker/workflows/wan22_remix_v3_scene_video.json` + `manifest.json` (Duo/Trio) | `ref_image_2` & `ref_image_3` defaults existed in `manifest.json` but were unwired in the graph | Duo (`2` photos) and Trio (`3` photos, BUG-17) need `reference_1..3` wired to face swap slots. | **FIXED offline:** Added Nodes `61`/`62` (`LoadImage` for `{{ref_image_2}}`/`{{ref_image_3}}`) + `63`/`64` (`ImageBatch`) + `reactor_input_faces_index` / `reactor_source_faces_index` placeholders. |
| `worker/workflows/rife_interpolate.json` — Nodes `1` & `2` | `VHS_LoadVideo` hardcoded `"force_rate": 16`; `manifest.json` suggested float `1.5` | `Fannovel16/ComfyUI-Frame-Interpolation` defines `multiplier` as strictly **`INT`** (`min: 2`). | **FIXED offline:** Set `force_rate: 0`, integer `interp_multiplier: 2` (`z.number().int().min(2).max(4)`), updated `rife49.pth`. |
| `worker/workflows/upscale_real_esrgan.json` — Nodes `1`, `3`, `5` | Unchunked full batch OOM risk; omitted `pix_fmt`/`crf`; wrong HF repo `xinntao/Real-ESRGAN` | Full 129–241 frame `x4` tensor batch triggers CUDA OOM; `RealESRGAN_x4plus.pth` (`BSD-3-Clause`) is on GitHub Releases. | **FIXED offline:** Added `chunk_frames` (`24`) / `skip_first_frames` (`0`), `"pix_fmt": "yuv420p"`, `"crf": 19`, and GitHub Releases URL in `manifest.json`. |
| `worker/manifest.json` (`wan22_animate_ref_video`) | Listed `clip_vision_h.safetensors` under `Comfy-Org/Wan_2.2_ComfyUI_Repackaged`; 34.55 GB BF16 on 24 GB | `clip_vision_h.safetensors` (`1.26 GB`) resides in **`Comfy-Org/Wan-2.1`** (`split_files/clip_vision/`); BF16 requires 48 GB tier. | **FIXED offline:** Updated source to `Comfy-Org/Wan-2.1` and documented 48 GB tier requirement. |
| `lib/providers/types.ts` (`resolveDimensions`) | `'480p' portrait = 480x854`, `'1080p' portrait = 1080x1920` (not `mod 16`) | Wan 2.2 VAE + patch stride expects dimensions divisible by `16` (`480x848`, `720x1280`, `1088x1920`). | **FIXED offline:** `resolveDimensions` now returns strictly `mod 16` latent dims (`480x848`, `720x1280`, `1088x1920`); added `resolveDeliveryDimensions` (`480x854`, `720x1280`, `1080x1920`) for final `ffmpeg` delivery. |
