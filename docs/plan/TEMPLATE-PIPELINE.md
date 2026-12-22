# Peach Studio — Template Production Pipeline & Beta Batch Spec

> Single source of truth for producing, validating, storing, and pricing curated templates (Mode 1).
> Every number below is **measured** from Gate 1 (`37cc25f`), Gate 2 (`f0ca7b1`), and Gate 2b (`0ee4ff7`).

---

## 1. Template Asset Contract

Each authored template lives under `templates/<scene_slug>/<duration>/` (where `<duration>` is `5s` or `8s` for Beta):

```text
templates/<scene_slug>/<duration>/
├── video.mp4            # 720×1280, 24 fps, H.264 yuv420p (silent from Wan; stereo AAC bed muxed separately)
├── metadata.json        # Emitted by scripts/template-author.py --emit-masks
├── poster.jpg           # Frame 0 JPEG thumbnail
└── masks/
    ├── actor_1.mp4      # Feathered 1.75×-bbox grayscale mask video
    ├── actor_2.mp4      # (Duo / Trio)
    └── actor_3.mp4      # (Trio)
```

### R2 Key Layout
Mirrors the local directory verbatim:
```text
templates/<scene_slug>/<duration>/video.mp4
templates/<scene_slug>/<duration>/metadata.json
templates/<scene_slug>/<duration>/poster.jpg
templates/<scene_slug>/<duration>/masks/actor_N.mp4
```

### `scene_assets` Rows
Use these exact `kind` values (matching the application loader):

| `kind` | File | Notes |
| --- | --- | --- |
| `template_video` | `templates/<scene_slug>/<duration>/video.mp4` | Final muxed template MP4 |
| `template_metadata` | `templates/<scene_slug>/<duration>/metadata.json` | Actor bboxes, `ref_frame`, `ref_pos`, `z_order`, `gender_guess`, `mask_video_path` |
| `template_mask` | `templates/<scene_slug>/<duration>/masks/actor_N.mp4` | One row per actor (`N = 1..actor_count`) |
| `poster` | `templates/<scene_slug>/<duration>/poster.jpg` | Frame 0 preview |

---

## 2. Template Acceptance Bar (Measured Thresholds)

A template **passes** and may be uploaded to R2 only when ALL gates pass:

| Gate | Threshold | Basis |
| --- | --- | --- |
| `face_size_px` at `ref_frame` | **>= 160 px** (hard fail `< 128 px` = `LOW_QUALITY_MIN_FACE_PX`); **prefer >= 250 px** | Gate 2b Trio passed cleanly at `155–170 px`, Duo at `185–192 px`, Solo at `198–461 px`. **Waiver rule:** bar stays `160` (target) / `128` (hard floor); marginal misses between `128–159 px` may carry `acceptance: { status: "pass_with_waiver", waiver: "<justification>" }` in `metadata.json` and should be re-framed closer in the 48-batch. |
| `template_self_similarity_min` | **>= 0.50** (min over frames sampled every 24 vs `ref_frame` per actor) | Computed locally by `scripts/template-qa.py` (CPU YuNet + InsightFace `buffalo_l`); catches Wan/SVI identity or appearance drift (e.g. `beta-explicit-solo/8s` mid-clip washout). |
| `haze_flag` | `== false` (no frame with grayscale contrast `std < 60%` of `max(clip_median, frame_0)`) | Computed locally by `scripts/template-qa.py`; catches both single-frame haze dips and clip-wide SVI washout (`beta-explicit-solo/8s`: `f0=51.74`, `med=18.96`, `min=16.11` → `0.311`). |
| Framing guidance | Waist-up / medium close-up, faces in upper third, un-occluded, separated | Minimizes mask overlap & keeps `face_size_px >= 250` |
| `authoring_warnings` | `== []` (empty) | Clean single-track lock per actor |
| `trio_misrouted_frames` | `== 0` | Mandatory on multi-actor clips (Gate 1: `mask_first` = `0/192`, `embedding_ref` = `144/192`) |
| `arcface_mean` (curator smoke) | `>= 0.45` | Gate 1/2/2b passed at `0.65–0.76` with `hyperswap_1c_256` |
| `swap_liveness_drop` | `>= 0.30` | Cross-identity swap confirmed (`0.47–0.90` measured) |
| `flicker_mean` | `<= 0.05` | Measured `0.0001` (static) to `0.012–0.029` (Wan 2.2 motion) |
| `actor_count` match | Exact (`1` Solo / `2` Duo / `3` Trio) | No missing or ghost tracks |

**Informational (not a gate):** Template actor gender should match the intended user upload — cross-gender swaps work cleanly (`0.65–0.74` ArcFace) but read as androgynous when retaining the template actor's hair/outfit.

### Locked Swap Defaults (`worker/faceswap.py`)
- **Solo (1 slot):** `mode=None` → `mask_crop`, `hyperswap_1c_256`, `512x512`
- **Duo (2 slots):** `mode=None` → `mask_first`, `hyperswap_1c_256`, `512x512` (`mask_crop` allowed *only* when the two `2×` bbox crops do not overlap)
- **Trio (3 slots):** `mode=None` → `mask_first`, `hyperswap_1c_256`, `512x512` (**never** `embedding_ref`)

---

## 3. Durations

| Tier | Duration | Frames @ 24 fps | Pipeline | Status |
| --- | --- | --- | --- | --- |
| Beta | **5 s** | `121` | `templates/gate2/workflows/wan22_5s_i2v_a14b_4step.json` (Wan 2.2 I2V-A14B fp8 + LightX2V 4-step) | Verified (Gate 2 & 2b) |
| Beta | **8 s** | `193` | `templates/gate2/workflows/wan22_8s_svi_v2_pro.json` (2-segment SVI v2 PRO + LightX2V 4-step) | Verified (Gate 2b) |
| Post-Beta | **15 s** | ~`361` | 3-segment SVI v2 PRO | Deferred (untested) |

---

## 4. Measured Cost Table

### Template Generation (Wan 2.2 I2V-A14B fp8 on Secure RTX PRO 6000 96 GB @ `$2.69/hr`)
- **Model download (85.7 GB, 7 files):** `~85 s` (`~1.0–1.3 GB/s`)
- **First clip (cold model load):** `~330 s` (`327–339 s` measured)
- **Warm 5 s clip (121 f, 720×1280):** `~200 s` (`198–210 s` measured) → **`~$0.15–$0.16 / clip`**
- **Warm 8 s clip (193 f, SVI v2 PRO):** `~310 s` (`309.4 s` measured) → **`~$0.23 / clip`**
- **Peak VRAM:** **`64.9–66.1 GiB`** (requires 80–96 GB class GPU; 24 GB RTX 4090 / 32 GB 5090 / 48 GB A6000 cannot hold un-offloaded fp8)

> **Budget correction:** Prior planning estimate of *"$5–$10 for all 48 scenes"* applies **only to 5 s warm clips**.
> - **48 scenes × 5 s only:** `~3 h` warm → **`~$7.7` generation** (`~$8` incl. cold load/downloads)
> - **48 scenes × (5 s + 8 s):** `~7 h` warm → **`~$19` generation**

### Per-User Face-Swap Cost (720×1280, 121 f, Locked Defaults)
| Mode | Measured time | `@ $2.69/hr` (PRO 6000) | `@ $0.89/hr` (Secure 4090) | `@ $0.34/hr` (Community 4090) |
| --- | --- | --- | --- | --- |
| **Solo** (`mask_crop`) | **`33.1 s`** (`3.66 fps`) | `$0.025` | `$0.008` | `$0.003` |
| **Duo** (`mask_first`) | **`65.9 s`** (`1.84 fps`) | `$0.049` | `$0.016` | `$0.006` |
| **Trio** (`mask_first`) | **`100.9 s`** (`1.20 fps`) | `$0.075` | `$0.025` | `$0.010` |

*(For reference, Gate 1's 1080p 192-frame clips took `92.7 s` Solo / `227.4 s` Duo / `322.2 s` Trio on Secure RTX 4090 — rendering Wan at 720p is ~2.2× faster to swap.)*

---

## 5. Audio Handling

- Wan 2.2 / SVI v2 PRO outputs **no audio stream**.
- Template audio is a **separate authoring step** after video approval.
- **Beta:** mux a per-template stereo bed losslessly onto video:
  ```bash
  ffmpeg -y -i video_silent.mp4 -i bed.wav -c:v copy -c:a aac -b:a 192k -shortest -movflags +faststart video.mp4
  ```
- **Swap:** `worker/faceswap.py` preserves audio bit-identically with `-c:a copy` (verified `audio_md5_match: true` across all Gate 1 `mask_crop` and `mask_first` rows).
- **Post-Beta:** LTX-2.5 foley/audio pass.

---

## 6. Beta Content Batch Spec (5 Templates — Do NOT Run Full 48 Yet)

**Scope:** 5 curated templates (owner picks final slugs and art direction):
- **2 Solo** (1 SFW, 1 explicit)
- **1 Duo**
- **1 Trio**
- *(Plus 1 bonus/flex slot — owner chooses Solo/Duo/Trio)*

Each template produced at **5 s (121 f)** and **8 s (193 f)** = 10 clips total (`~$2.00` warm Wan gen + ~15 min FaceFusion authoring/smoke on one session).

### Per-Template Production Checklist
1. Resize/crop start frame to `720×1280` (portrait) or `1280×720` (landscape).
2. Validate offline: `python scripts/wan-batch.py --validate <manifest.json>`.
3. Generate on PRO 6000 96 GB (`moem21s8xb`, models loaded once): `python scripts/wan-batch.py <manifest.json> --comfy-url http://127.0.0.1:8188`.
4. Extract poster (frame 0): `ffmpeg -y -i video.mp4 -frames:v 1 -q:v 2 poster.jpg`.
5. Mux Beta stereo audio bed (`-c:v copy -c:a aac -b:a 192k -shortest`).
6. Author masks & metadata: `python3.11 scripts/template-author.py --video video.mp4 --actors <N> --out templates/<slug>/<dur>/ --emit-masks`.
7. Run one curator swap smoke (`mode=None`, `execution_provider="cuda"`).
8. Verify every gate in **§2 Acceptance Bar** (incl. manual 4-up visual check).
9. Upload all 4 asset kinds to R2 and insert `scene_assets` rows.

### Inputs Required from Owner Before Running the Beta Batch
1. **Final start frames** (or explicit approval to generate them) — 5 images, waist-up medium close-up, faces separated and in upper third.
2. **Scene slugs** (5 kebab-case slugs matching `templates/<scene_slug>/<duration>/`).
3. **Prompts** (motion description per scene for 5 s and 8 s).
4. **Audio beds** (5 royalty-free stereo WAV/MP3 loops, >= 8 s, or confirm silent Beta launch).
