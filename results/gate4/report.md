# Gate 4 Report — Beta Batch v0

> Pod: `8fw156b5pznxvk` (`peach-gate4`, Secure RTX PRO 6000 96 GB, `EU-RO-1`, `$2.69/hr` GPU / `$2.719/hr` incl. disk) — **removed** (`pod list: []`, `currentSpendPerHr: 0`).
> Budget: `$2.5052` → **`$0.8912`** (**total Gate 4 spend: `$1.6140`**, cap `<= $2.50`, floor `>= $0.60`).

## Pilot Outcome (`scripts/wan-batch.py` live)

- **First-try PASS** on `beta-explicit-solo/5s` (`seed=1101`, `prompt_id=9594f298-9b9c-4b9f-bdde-2c6dbece50f9`): `315.95 s` (cold load), `$0.2361`, peak VRAM `64,901 MiB`, `ffprobe` verified `720×1280`, `24 fps`, `121 frames`, silent H.264.
- Hardened `scripts/wan-batch.py` (`df68f3a`) before running 8 s SVI to match `_seg1`/`_seg2` outputs by filename instead of dict iteration order; `beta-explicit-solo/8s` then passed first try (`193 frames`, `8.04 s`).

## Per-Template Results

| Template | Seed | Wan gen s / `$` / VRAM | Face sizes / Warnings | Swap mode / s / VRAM / `$` | ArcFace / Drop / Flicker / Misrouted | 1080p Path E s / ΔArcFace | Audio | Acceptance Bar |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `beta-explicit-solo_5s` | `1101` | 315.9s / $0.2361 / 64901 MiB | [197] px / `[]` | `mask_crop` / 59.4s / 7445 MiB / $0.0444 | 0.6601 / 0.8243 / 0.0086 / 0 | 52.91s / -0.0112 | pending | **PASS** |
| `beta-duo_5s` | `2201` | 192.3s / $0.1437 / 64501 MiB | [195, 190] px / `[]` | `mask_first` / 64.2s / 8610 MiB / $0.0480 | 0.6716/0.7171 / 0.8505/0.9154 / 0.0259/0.0149 / 0 | 51.16s / -0.0106/-0.0001 | pending | **PASS** |
| `beta-trio_5s` | `3301` | 192.3s / $0.1437 / 64501 MiB | [172, 158, 166] px / `[]` | `mask_first` / 91.6s / 8618 MiB / $0.0685 | 0.6497/0.7375/0.6373 / 0.7173/0.7041/0.8486 / 0.0165/0.0227/0.0171 / 0 | 50.63s / -0.0091/-0.0168/-0.0053 | pending | **FAIL (marginal)**: face_size_px < 160 (actor_2=158px; hard floor is 128px) |
| `beta-explicit-solo_8s` | `1102` | 300.5s / $0.2246 / 65396 MiB | [197] px / `[]` | `mask_crop` / 42.5s / 8124 MiB / $0.0317 | 0.6421 / 0.8658 / 0.0183 / 0 | `null` (not run) | pending | **PASS** |
| `beta-duo_8s` | `null` | `null` (skipped) | `null` | `null` | `null` | `null` | pending | **SKIPPED** (balance floor) |
| `beta-trio_8s` | `null` | `null` (skipped) | `null` | `null` | `null` | `null` | pending | **SKIPPED** (balance floor) |

### Notes
- **Skipped 8 s clips (`beta-duo_8s`, `beta-trio_8s`):** Stopped Wan generation after `3× 5 s` + `beta-explicit-solo_8s` when live balance read `$1.3451` so B2 could finish strictly above the `$0.60` floor.
- **First-ever 8 s (193 f) swap:** `beta-explicit-solo_8s` swapped via `mask_crop` in **`42.49 s`** (`4.54 fps`), peak VRAM **`8,124 MiB`**, `$0.0317`, ArcFace **`0.6421`**, drop **`0.8658`**, flicker **`0.0183`**, misrouted **`0`**.
- **1080p Path E (`real_esrgan_x2` → Lanczos `1080×1920`):** Initial `beta-duo`/`beta-trio` re-eval used unscaled `720×1280` bboxes; re-evaluated with `1.5×`-scaled bboxes before teardown. Every delta is within `±0.02` (`-0.0168` worst on `beta-trio_5s` `actor_2`), `misrouted=0`.
- **Visual QA (4-up PNGs):**
  - `beta-explicit-solo_5s`: crisp and stable across all 4 frames.
  - `beta-duo_5s`: clean tracking across smiles/head turns, zero bleed or haloing.
  - `beta-trio_5s`: clean separation of all 3 identities, zero misrouting; marginal `actor_2 = 158 px` (`2 px` below `160 px` bar, `30 px` above `128 px` hard floor).
  - `beta-explicit-solo_8s`: quadrant 2 (~33%, ~frame 64) has a washed-out/hazy low-contrast frame in **both** before and after (originates from Wan SVI v2 PRO generation, not FaceFusion).
- **Audio:** Wan 2.2 / SVI outputs are silent (`0` audio streams); no stereo beds supplied — listed as `pending`.

## R2 Upload Verification

- Bucket: `peach-scenes-public-dev`
- Uploaded & verified: **19/19** (`HeadObject` size match + signed `GET` `Range: bytes=0-0` → `HTTP 206`).
- Full key/ETag manifest: [r2_manifest.json](r2_manifest.json).

| Key | Bytes | Kind | ETag | GET |
| --- | --- | --- | --- | --- |
| `templates/beta-duo/5s/video.mp4` | 1842904 | `template_video` | `"efd09c33ef5122c757f322ce62d51f80"` | `206` |
| `templates/beta-duo/5s/metadata.json` | 19937 | `template_metadata` | `"c48b399c68d5a4b5dd1129b7eab3dcc1"` | `206` |
| `templates/beta-duo/5s/poster.jpg` | 86583 | `poster` | `"e7b07d186343ea197fb391442278f4c0"` | `206` |
| `templates/beta-duo/5s/masks/actor_1.mp4` | 89196 | `template_mask` | `"cd7b156d6650b866ddc9a315c01d9cf7"` | `206` |
| `templates/beta-duo/5s/masks/actor_2.mp4` | 90672 | `template_mask` | `"fffd04965422f8f48f5fc2ec413cef8d"` | `206` |
| `templates/beta-explicit-solo/5s/video.mp4` | 1497013 | `template_video` | `"ca3cac08f5ae006baa78c16ff047f61b"` | `206` |
| `templates/beta-explicit-solo/5s/metadata.json` | 10106 | `template_metadata` | `"53e3a839a72d9ec1fb85fbda5944b304"` | `206` |
| `templates/beta-explicit-solo/5s/poster.jpg` | 73991 | `poster` | `"f02442c343f51d9b48654ce0104d1d76"` | `206` |
| `templates/beta-explicit-solo/5s/masks/actor_1.mp4` | 84684 | `template_mask` | `"7d536b4846b7e749729f65c18583f3ab"` | `206` |
| `templates/beta-explicit-solo/8s/video.mp4` | 2073700 | `template_video` | `"8049e74c0e9cc26bfeb7ee8070004a47"` | `206` |
| `templates/beta-explicit-solo/8s/metadata.json` | 10110 | `template_metadata` | `"9355a12d17eb30b83c54b521716273a8"` | `206` |
| `templates/beta-explicit-solo/8s/poster.jpg` | 76375 | `poster` | `"cc13d2b3b11ece917b13d04017540b15"` | `206` |
| `templates/beta-explicit-solo/8s/masks/actor_1.mp4` | 124313 | `template_mask` | `"f053e57c140178673fef81d8fb6cbe06"` | `206` |
| `templates/beta-trio/5s/video.mp4` | 2470731 | `template_video` | `"5293d86fa34ff0be94be491a59e8a521"` | `206` |
| `templates/beta-trio/5s/metadata.json` | 29800 | `template_metadata` | `"a4ead3bed13829de5fc1e8bba865c411"` | `206` |
| `templates/beta-trio/5s/poster.jpg` | 89824 | `poster` | `"13461fb21c8dbfdb13f53cf92442fa43"` | `206` |
| `templates/beta-trio/5s/masks/actor_1.mp4` | 58748 | `template_mask` | `"0a4ee7da1074bf4bd14c0081a5d64bdd"` | `206` |
| `templates/beta-trio/5s/masks/actor_2.mp4` | 67162 | `template_mask` | `"5158096bfb6769953a76042f247c0b3e"` | `206` |
| `templates/beta-trio/5s/masks/actor_3.mp4` | 68764 | `template_mask` | `"9a69068be2ad699e75353339489c49de"` | `206` |
