# Gate 4b Report — 8 s SVI Beta Clips & First 193-Frame Path E Measurement

> Pod: `f9gk14jotzdh3h` (Secure RTX PRO 6000 96 GB, `EUR-IS-1`, `$2.69/hr`) — **deleted** (`pod list: []`, `currentSpendPerHr: 0`).
> Budget: `$10.8771` → **`$8.5917`** (**spend: `$2.2854`**, `$0.085` above `$2.20` soft cap; stopped without re-roll).

## Results Table

| Clip | Seed | Gen s / `$` / VRAM | Faces / Warnings | Template QA (`self_sim` / `ratio_f0` / `haze`) | Swap mode / s / VRAM / `$` / ArcFace / Drop / Flicker / Misrouted | Path E 8s (193f) | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `beta-explicit-solo_8s` | `1103` | 324.8s / $0.2427 / 64211 MiB | [199] px / `[]` | `0.6582` / `0.319` / `True` (100f) | `mask_crop` / 276.5s / 7431 MiB / $0.2066 / 0.6503 / 0.9024 / 0.0171 / 0 | 89.93s / 6608 MiB / Δ-0.0173 | **FAIL (haze)** |
| `beta-duo_8s` | `2202` | 294.3s / $0.2199 / 63779 MiB | [196, 188] px / `[]` | `0.6390` / `0.463` / `True` (3f) | `mask_first` / 276.9s / 8060 MiB / $0.2069 / 0.6828/0.6920 / 0.8438/0.9007 / 0.0279/0.0256 / 0 | `null` | **FAIL (haze)** |
| `beta-trio_8s` | `3302` | 306.3s / $0.2289 / 63779 MiB | [168, 163, 144] px / `[]` | `0.5297` / `0.583` / `True` (3f) | `mask_first` / 450.1s / 8596 MiB / $0.3364 / 0.6479/0.7191/0.6514 / 0.7794/0.8068/0.8440 / 0.0248/0.0335/0.0305 / 0 | `null` | **FAIL (haze)** |

## Root Cause Discovered (Why Re-roll Still Washed Out)

All three 8 s clips (`beta-explicit-solo/8s` seed `1103`, `beta-duo/8s` `2202`, `beta-trio/8s` `3302`) show the **exact same washout in Segment 1** (top-right tile of every 4-up PNG, frames ~1–100) while **Segment 2** (bottom row, frames ~101–192) snaps right back to crisp normal contrast. The 5 s workflow (no SVI LoRA) has `0` haze frames across all 3 clips.

**Cause:** `templates/gate2/workflows/wan22_8s_svi_v2_pro.json` stacks **both** `LightX2V 4-step` and `SVI_v2_PRO` LoRAs onto the initial `WanImageToVideo` Segment 1 pass (`nodes 15/16`).
**Fix for Gate 4c:** Connect LightX2V-only models (nodes `3`/`4` → `ModelSamplingSD3`) to Segment 1 (`nodes 15/16`); apply `SVI_v2_PRO` LoRAs **only** to Segment 2 (`WanImageToVideoSVIPro`, `nodes 22/23`).

## First-Ever 193-Frame Path E Measurement

- `beta-explicit-solo/8s`: **`89.93 s`** (`87.32 s` ESRGAN + `2.61 s` Lanczos encode), peak VRAM **`6,608 MiB`**, `$0.0672` (`@ $2.69/hr`), ArcFace delta **`-0.0173`** (within `±0.02` bar).

## R2 & Catalog Status

- Synced **30/30** objects to `peach-scenes-public-dev` (all verified `HeadObject` + signed `GET 206`). See [r2_manifest.json](r2_manifest.json).
- `templates/beta/catalog_map.json` kept `beta-duo` and `beta-trio` at `["5s"]` so hazy 8 s clips are not served to users until Gate 4c fixes Segment 1 and re-renders.

## Correction after local replay analysis

The contrast check failed on 100 Solo frames (1-100) and only three frames each for Duo and Trio (2-4, zero-based). The shared Segment 1 SVI wiring is a hypothesis pending the Gate 4c controlled comparison. The earlier causal wording overstates the evidence.
