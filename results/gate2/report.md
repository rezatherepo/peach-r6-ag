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
