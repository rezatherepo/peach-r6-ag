# Gate 3 Report — Packaging the Spine (T0 / T1 / T2)

> Budget cap: `<= $2.00` RunPod spend. **Actual Gate 3 spend: `$0.1838`** (`$2.7155` → **`$2.5317`**, `currentSpendPerHr: $0`, `pod list: []`).

---

## T0 — Gate 2b Capture & Teardown (Committed `6fe40c6`)

- Captured all 5 raw ComfyUI `/history/<prompt_id>` JSONs + `all_history.json` + all 5 driver scripts from pod `9e9w2i1xssprjb` before terminating it.
- Note: the in-pod `sleep 7200; runpodctl pod stop` guard did **not** fire on `9e9w2i1xssprjb` (uptime reached `14,417 s` / ~4 h before teardown, dropping balance to `$2.7155`). Fix for future pods: verify `RUNPOD_API_KEY` or run auto-stop from an external watcher rather than relying solely on a detached in-pod `sleep`.
- Committed exact API-format workflows (`templates/gate2/workflows/wan22_5s_i2v_a14b_4step.json`, `templates/gate2/workflows/wan22_8s_svi_v2_pro.json`), run records (`templates/gate2/gate2b_wan_runs.json`), and `scripts/wan-batch.py` (`--validate` offline dry-run verified, `py_compile` exit `0`).
- Removed `9e9w2i1xssprjb` (`pod list: []`, `currentSpendPerHr: 0`).

---

## T1 — 1080p "Clean" Delivery Path (Secure RTX 4090 `hlyq6z1mpvomtl`, `$0.89/hr`, removed)

Local CPU check: Path L (`ffmpeg scale=1080:1920:flags=lanczos`) ran in `4.34–4.96 s/clip` locally; even InsightFace 1080p eval took >2 min/clip on CPU, so Path E (`real_esrgan_x2`) was run on a single Secure RTX 4090 (`hlyq6z1mpvomtl`, passed `UVM OK` / `cuInit 0` / `count 1` and real `CUDAExecutionProvider` gate in 95 s; deleted immediately after pulling results).

### Comparison Table (`121 frames`, `1080×1920`, `@ $0.89/hr`)

| Clip | Path | Wall s | ESRGAN s | Ratio vs 720p swap | Peak VRAM | Cost `$` | ArcFace mean (delta vs 720p) | Flicker mean | Flags |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `explicit_wan` | **720p base** | `33.1 s` | — | `1.00×` | `8,786 MiB` | `$0.0082`* | `0.6535` | `0.0123` | `[]` |
| `explicit_wan` | **Path L** (Lanczos) | `2.02 s` | — | `0.06×` | CPU | `$0.0005` | `0.6528` (`-0.0007`) | `0.0135` | `[]` |
| `explicit_wan` | **Path E** (`real_esrgan_x2`) | `81.35 s` | `79.23 s` | **`2.46×`** | `4,061 MiB` | `$0.0201` | `0.6426` (`-0.0109`) | `0.0154` | `[]` |
| `explicit_wan` | **Reverse** (1080p tpl → swap) | `80.90 s` (+`2.04 s` up) | — | **`2.44×`** | `7,031 MiB` | `$0.0200` | `0.6562` (`+0.0027`) | `0.0129` | `[]` |
| `duo_wan` | **720p base** | `65.9 s` | — | `1.00×` | `8,945 MiB` | `$0.0163`* | `a1: 0.6754`, `a2: 0.7175` | `0.0293 / 0.0218` | `[]` |
| `duo_wan` | **Path L** (Lanczos) | `2.04 s` | — | `0.03×` | CPU | `$0.0005` | `a1: 0.6731` (`-0.0023`), `a2: 0.7159` (`-0.0016`) | `0.0309 / 0.0229` | `[]` |
| `duo_wan` | **Path E** (`real_esrgan_x2`) | `72.57 s` | `70.48 s` | **`1.10×`** | `4,061 MiB` | `$0.0179` | `a1: 0.6628` (`-0.0126`), `a2: 0.7182` (`+0.0007`) | `0.0350 / 0.0259` | `[]` |
| `trio_wan` | **720p base** | `100.9 s` | — | `1.00×` | `9,445 MiB` | `$0.0249`* | `a1: 0.6676`, `a2: 0.7359`, `a3: 0.6518` | `0.0177 / 0.0214 / 0.0168` | `[]` |
| `trio_wan` | **Path L** (Lanczos) | `2.04 s` | — | `0.02×` | CPU | `$0.0005` | `a1: 0.6670` (`-0.0006`), `a2: 0.7353` (`-0.0006`), `a3: 0.6506` (`-0.0012`) | `0.0187 / 0.0235 / 0.0176` | `[]` |
| `trio_wan` | **Path E** (`real_esrgan_x2`) | `72.09 s` | `69.96 s` | **`0.71×`** | `4,061 MiB` | `$0.0178` | `a1: 0.6606` (`-0.0070`), `a2: 0.7216` (`-0.0143`), `a3: 0.6482` (`-0.0036`) | `0.0217 / 0.0274 / 0.0199` | `[]` |

*\*720p swap times measured on PRO 6000 in Gate 2b; `$` normalized here to `$0.89/hr` Secure RTX 4090 for apples-to-apples comparison.*

### Order-of-Operations Finding (Reverse Test)
- **Swap at 720p → Path L upscale:** `33.1 s + 2.0 s = 35.1 s` total.
- **Upscale template to 1080p → swap:** `2.04 s + 80.9 s = 82.9 s` total (**`2.44×` slower** swap, higher disk `341.3 MB` vs `178.4 MB`, virtually identical ArcFace `0.6562` vs `0.6528`).
- **Conclusion:** always **swap at 720p first**, then upscale.

### Locked Delivery Tier Decision
Rule: *Path E = "clean 1080p" tier iff ArcFace is within `0.02` of 720p AND cost/time `<= 3×` swap time; otherwise Lanczos for both.*
- **ArcFace delta within `±0.02` across all clips/actors:** **`PASS`** (worst delta: `-0.0143` on `trio_wan` `actor_2`).
- **Time `<= 3×` 720p swap across all modes:** **`PASS`** (`2.46×` Solo, `1.10×` Duo, `0.71×` Trio).
- **Decision (locked):**
  - **720p tier:** Native `720×1280` swapped output (or Path L Lanczos if `1080p` requested without ESRGAN).
  - **"Clean 1080p" paid tier:** **Path E** (`real_esrgan_x2` → Lanczos `1080×1920` → `libx264 crf 19 yuv420p`, `-c:a copy`). Adds `~$0.018–$0.020` per 5 s clip on Secure 4090 (`~$0.007–$0.008` on Community 4090).

### Visual Note (`duo_wan_pathE_1080p_4up.png`)
- Crisp hair strands, eyelashes, and beard detail across all 4 quadrants with natural skin texture and no ringing, halos, or waxy smoothing.

---

## T2 — Template Production Contract & Beta Batch Spec

- Created [docs/plan/TEMPLATE-PIPELINE.md](../../docs/plan/TEMPLATE-PIPELINE.md) covering asset contract, R2 key layout, `scene_assets` kinds, measured acceptance bar, 5 s / 8 s / 15 s durations, corrected cost table (`~$8` for 48×5 s, `~$19` for 48×(5 s+8 s)), audio muxing, and the 5-template Beta batch checklist + owner inputs required.
- Linked from [worker/FACESWAP-README.md](../../worker/FACESWAP-README.md).
