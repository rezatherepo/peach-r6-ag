# Gate 2 Report — Wan 2.2 I2V-A14B fp8 + Locked Gate 1 Solo Swap

## Hardware
- Pod: `9e9w2i1xssprjb` (`peach-gate2`, Secure Cloud `EU-RO-1`, `$2.69/hr`)
- GPU: NVIDIA RTX PRO 6000 Blackwell Server Edition (96 GB VRAM, driver `595.112.07`, CUDA `12.8`)
- Template: `moem21s8xb` (`ls250824/run-comfyui-wan2:19092026`, ComfyUI `0.36.0`)

## Wan 2.2 I2V-A14B fp8 + LightX2V 4-step Generation
| Metric | Value |
| --- | --- |
| Start frame | `woman_a.jpg` → `720×1280` |
| Output | `templates/gate2/wan_clip_01.mp4` (`h264`, `720×1280`, `24 fps`, `121 frames`, `5.04 s`, no audio) |
| Model download (85.7 GB, 7 files) | `85.1 s` |
| Generation wall time | `327.37 s` |
| Peak VRAM | `64931 MiB` (~63.4 GiB) |
| Cost @ `$2.69/hr` | `$0.2446` |

## Template Author + Locked Solo Swap (`mode=None` → `mask_crop`)
| Metric | Value |
| --- | --- |
| Authored frames / fps | `121` / `24.0` |
| Actor bbox / face_size_px | `[219, 223, 680, 879]` / `461` |
| Authoring warnings | `[]` |
| Mode / Variant / Boost | `mask_crop` / `hyperswap_1c_256` / `512x512` |
| Startup ms / Total s | `855` ms / `61.8` s (`1.96` fps) |
| Peak VRAM (background `_VramSampler`) | `8146 MiB` |
| Peak disk | `296.9 MB` |
| Cost @ `$2.69/hr` | `$0.0462` |
| ArcFace mean / p10 | `0.6988` / `0.6885` |
| Swap liveness drop | `0.7757` |
| Flicker mean | `0.0155` |
| Misrouted frames | `0` |
| Audio check | `n/a` (Wan output has no audio stream) |

## Gate 2b — Explicit Solo + SVI v2 PRO 8 s + Duo + Trio (warm pod)

### Live NSFW-filter proof
```python
def detect_nsfw(vision_frame) -> bool:
	return False
```
Unpatched FaceFusion `3.7.1` runs NSFW `content_analyser` models and exits code `3` on explicit content. On `explicit_wan.mp4`, the patched swap exited **`0`**.

### Generation + authoring + locked-default swap summary (`720×1280`, `24 fps`, `$2.69/hr`)
| Scene | Wan wall s | Wan peak VRAM | Wan `$` | Frames / dur | Authors / warnings | Swap mode | Exit | Swap s (fps) | Swap VRAM | Swap `$` | Metrics (mean / p10 / drop / flicker) | Misrouted |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A. `explicit_wan`** | `339.4 s` | `64,933 MiB` | `$0.2536` | `121` / `5.04 s` | `1` (`face=198px`, `[]`) | `mask_crop` | **`0`** | `33.1 s` (`3.66`) | `8,786 MiB` | `$0.0247` | `a1: 0.6535 / 0.6359 / 0.8330 / 0.0123` | `0` |
| **B. `wan_clip_8s` (SVI v2 PRO)** | `309.4 s` | `64,901 MiB` | `$0.2312` | `193` / `8.04 s` | `1` (`face=426px`, `[]`) | — | — | — | — | — | — | — |
| **C. `duo_wan`** | `210.3 s` | `65,652 MiB` | `$0.1571` | `121` / `5.04 s` | `2` (`192px, 185px`, `[]`) | `mask_first` | **`0`** | `65.9 s` (`1.84`) | `8,945 MiB` | `$0.0492` | `a1: 0.6754/0.6664/0.7973/0.0293; a2: 0.7175/0.7008/0.8972/0.0218` | `0` |
| **D. `trio_wan`** | `198.2 s` | `66,101 MiB` | `$0.1481` | `121` / `5.04 s` | `3` (`170px, 155px, 162px`, `[]`) | `mask_first` | **`0`** | `100.9 s` (`1.20`) | `9,445 MiB` | `$0.0754` | `a1: 0.6676/0.6492/0.8229/0.0177; a2: 0.7359/0.7246/0.7110/0.0214; a3: 0.6518/0.6330/0.8370/0.0168` | `0` |

Audio check: `n/a` across all Wan 2.2 outputs (no audio stream).
Total Wan 2.2 generation cost (all 4 clips): **`$0.7900`** (warm-cache 5 s clips ran in `198–210 s` / `$0.15–$0.16`).

