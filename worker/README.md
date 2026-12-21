# Peach Studio — RunPod Serverless ComfyUI worker (Phase 8 prep)

This folder holds the GPU side of the video pipeline: a RunPod Serverless handler that
fills a ComfyUI API-format workflow from `workflows/`, runs it on a local ComfyUI server
and PUTs the produced file to the presigned R2 URL the orchestrator gives it.

```
worker/
├── handler.py              RunPod serverless handler (input contract → ComfyUI → R2 PUT)
├── manifest.json           workflow key → file, capability, defaults, numeric params, models, custom nodes
├── workflows/*.json        ComfyUI API-format templates with {{placeholders}}
├── requirements.txt        worker Python deps (ComfyUI deps are installed in the image)
├── Dockerfile              image: ComfyUI + custom nodes + handler
├── start.sh                boots ComfyUI, waits for /system_stats, starts the handler
└── extra_model_paths.yaml  points ComfyUI at /runpod-volume/models
```

The TypeScript contract lives in `lib/providers/types.ts` (`workerInputSchema`,
`workerOutputSchema`) and `lib/providers/workflow.ts` (manifest access, placeholder
substitution, param building). `tests/providers/contract.test.ts` keeps the two sides
in sync: every workflow must parse, every `{{placeholder}}` must have a default in the
manifest, every node reference must resolve, and the manifest must agree with the TS types.

> **Status: starting templates.** No GPU was available while writing these workflows.
> Node class names and model filenames follow the official Comfy-Org Wan 2.2 templates and
> the community Wan 2.2 Remix v3 guide, but the first GPU boot must confirm them (see
> "Validate on first GPU boot" below). Treat `worker/manifest.json` as the single place to
> fix filenames — `handler.py` reads defaults from there.

---

## 1. Request / response contract

Input (RunPod `job["input"]`):

```json
{
  "workflowKey": "wan22_remix_v3_scene_video",
  "capability": "scene_video",
  "inputs": {
    "photos": [{ "url": "https://r2…/photo.jpg?sig=…", "role": "identity" }],
    "sourceClipUrl": "https://r2…/scene-clip.mp4?sig=…",
    "refVideoUrl": "https://r2…/motion-ref.mp4?sig=…"
  },
  "prompt": "She turns toward the window, pauses, then looks back at the camera.",
  "negativePrompt": "",
  "config": { "width": 480, "height": 854, "frames": 129, "fps": 16, "seed": 42, "steps": 4, "cfg": 1.0, "shift": 8.0 },
  "output": { "putUrl": "https://r2…/renders/u/r/raw.mp4?sig=…", "key": "renders/u/r/raw.mp4", "contentType": "video/mp4" }
}
```

Response:

```json
{ "ok": true, "outputKey": "renders/u/r/raw.mp4", "contentType": "video/mp4", "width": 480, "height": 854, "frames": 129, "fps": 16, "durationMs": 73421,
  "comfyPromptId": "…", "workflowKey": "wan22_remix_v3_scene_video" }
```

Failure: `{ "ok": false, "error": { "code": "TIMEOUT", "message": "…", "retryable": true }, "durationMs": 1200000 }`.
Error codes: `BAD_INPUT`, `UNKNOWN_WORKFLOW`, `WORKFLOW_FILE_MISSING`, `MISSING_PLACEHOLDER`,
`BAD_NUMERIC`, `INPUT_DOWNLOAD_FAILED`, `COMFY_UPLOAD_FAILED`, `COMFY_REJECTED`,
`COMFY_EXECUTION_ERROR`, `TIMEOUT`, `NO_OUTPUT`, `COMFY_FETCH_FAILED`, `OUTPUT_UPLOAD_FAILED`, `INTERNAL`.

Placeholder mapping done by the handler before queuing:

| Placeholder | Value |
| --- | --- |
| `input_image`, `ref_image`, `source_image`, `photo_0` | first uploaded photo (`photo_0`, ComfyUI input name) |
| `ref_image_2`, `photo_1` | second uploaded photo (`photo_1`) |
| `ref_image_3`, `photo_2` | third uploaded photo (`photo_2`) |
| `ref_video` | uploaded `inputs.refVideoUrl` (`wan22_animate_ref_video` driving clip) |
| `input_video` | uploaded `inputs.sourceClipUrl` (`rife_interpolate` and `upscale_real_esrgan`; falls back to `ref_video` if set). Note: `wan22_scene_video` and `wan22_remix_v3_scene_video` intentionally ignore `input_video` (pure I2V from uploaded photos). |
| `prompt`, `negative_prompt` | request prompt fields (defaults from manifest) |
| `width`, `height`, `frames`, `fps`, `seed`, `steps`, `cfg`, `shift`, `split_step`, … | manifest defaults overridden by `config` (numeric placeholders are coerced to numbers) |
| `output_prefix` | manifest default + `-<random>` |
| `model_*`, `reactor_swap_model` | manifest defaults (override via `config` if you add them to `defaults`) |

---

## 2. Workflows in `manifest.json`

| workflowKey | capability | Notes |
| --- | --- | --- |
| `wan22_scene_video` | `scene_video` | Wan 2.2 14B I2V fp8 (high/low-noise experts) + LightX2V 4-step Lightning LoRA. 4 steps, CFG 1, euler/simple, 16 fps, frames = 4k+1 (`wanFrames()`). |
| `wan22_remix_v3_scene_video` | `scene_video` | Wan 2.2 Remix v3 NSFW I2V 14B fp8 (high/low-lighting experts) + Wan2.2-Lightning 4-step LoRAs, then `ReActorFaceSwap` from the identity photo. |
| `wan22_animate_ref_video` | `freeform_video_ref` | Wan 2.2 Animate 14B: driving clip (`VHS_LoadVideo`) + identity photo → `WanAnimateToVideo`. |
| `instantid_photo_still` | `photo_still` | SDXL photoreal checkpoint + InstantID. No unlock step; PNG output. |
| `upscale_real_esrgan` | `upscale_1080p` | Post step: `VHS_LoadVideo` → Real-ESRGAN x2 → Lanczos resize to 1080×1920 / 1920×1080 → `VHS_VideoCombine` MP4. Runs without photos (`photos: []` + `sourceClipUrl`). |
| `rife_interpolate` | `interpolate` | Post step: RIFE VFI (`multiplier` = target_fps / source_fps). |

Resolution per quality tier comes from `resolveDimensions()` in `lib/providers/types.ts`:
480p → 480×854 / 854×480 · 720p → 720×1280 / 1280×720 · 1080p → 1080×1920 / 1920×1080.

---

## 3. Models on the RunPod network volume

Put the files under `/runpod-volume/models/<dir>/` (`extra_model_paths.yaml` maps the folders).

| Workflow | dir | file | source |
| --- | --- | --- | --- |
| `wan22_scene_video` | `diffusion_models` | `wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors` | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` (HF) |
| | `diffusion_models` | `wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors` | same |
| | `loras` | `wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors` | `lightx2v/Wan2.2-Lightning` (HF) |
| | `loras` | `wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors` | same |
| | `text_encoders` | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` |
| | `vae` | `wan_2.1_vae.safetensors` | same |
| `wan22_remix_v3_scene_video` | `diffusion_models` | `Wan2.2_Remix_NSFW_i2v_14b_high_lighting_fp8_e4m3fn_v3.0.safetensors` | Wan 2.2 Remix v3 release (confirm URL at download) |
| | `diffusion_models` | `Wan2.2_Remix_NSFW_i2v_14b_low_lighting_fp8_e4m3fn_v3.0.safetensors` | same |
| | `loras` | `Wan2.2-Lightning_I2V-A14B-4steps-lora_HIGH_fp16.safetensors` / `…_LOW_fp16.safetensors` | `lightx2v/Wan2.2-Lightning` (referenced by the template) |
| | `text_encoders` | `nsfw_wan_umt5-xxl_fp8_scaled.safetensors` | Wan 2.2 Remix v3 release |
| | `face_restore` | `codeformer.pth` | ReActor / CodeFormer |
| `wan22_animate_ref_video` | `diffusion_models` | `wan2.2_animate_14B_bf16.safetensors` | `Comfy-Org/Wan-2.2` (HF) |
| | `clip_vision` | `clip_vision_h.safetensors` | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` |
| `instantid_photo_still` | `checkpoints` | `realvisxlV50_v50Bakedvae.safetensors` | `SG161222/RealVisXL_V5.0` (any SDXL photoreal checkpoint) |
| | `instantid` | `ip-adapter.bin` + `ControlNetModel/diffusion_pytorch_model.safetensors` | `InstantX/InstantID` |
| `upscale_real_esrgan` | `upscale_models` | `RealESRGAN_x2plus.pth` | `xinntao/Real-ESRGAN` |
| `rife_interpolate` | `frame_interpolation` | `rife47.pth` | ComfyUI-Frame-Interpolation (auto-downloads on first use) |

ReActor also needs `inswapper_128.onnx` in the ReActor models folder (`models/reactor/` or
whichever `facedetection` path your ReActor build expects).

Custom nodes: `ComfyUI-VideoHelperSuite`, `ComfyUI-Frame-Interpolation`, `ComfyUI_InstantID`,
`ComfyUI-ReActor` (ReActor pulls InsightFace/ONNX Runtime at build time — it is the slowest
part of the image build; verify the repo URL + pinned commit on the first build).

---

## 4. Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `COMFY_URL` | `http://127.0.0.1:8188` | local ComfyUI server |
| `COMFY_TIMEOUT_SECONDS` | `1200` | max wait for `/history` (must be ≤ RunPod execution timeout) |
| `COMFY_POLL_INTERVAL_SECONDS` | `2` | `/history` polling interval |
| `COMFY_INPUT_SUBFOLDER` | `peach` | ComfyUI input subfolder for uploaded media |
| `PEACH_HTTP_TIMEOUT_SECONDS` | `300` | download / upload / PUT timeout |

---

## 5. RunPod endpoint configuration (recommended starting point)

- **Template**: this Docker image; **container disk** 30–50 GB (ComfyUI + custom nodes + wheels).
- **Network volume**: mounted at `/runpod-volume` (models above; one volume can serve all workers).
- **GPU**: RTX 4090 24 GB for `wan22_scene_video` / `wan22_remix_v3_scene_video` / `instantid_photo_still` / post steps; 48 GB tier (L40S / RTX 6000 Ada) for `wan22_animate_ref_video` (bf16) and 720p without offloading.
- **Workers**: `min 0–1` (keep-warm during daytime), `max 2–4`, **idle timeout** 60–120 s, **execution timeout** ≥ `COMFY_TIMEOUT_SECONDS` + model load (start at 1800 s), **flashboot** on.
- **Cold start**: expect 110–190 s on a fresh worker (ComfyUI boot + model load) — keep-warm or a longer execution timeout avoids timeouts on the first job.
- **Concurrency**: 1 (one ComfyUI queue per worker).

Benchmark cold start, execution time, $/render and failure rate per workflow with
`scripts/runpod-bench.ts` (Phase 8.3) and record them in `docs/pipeline-benchmarks.md`.

---

## 6. Validate on first GPU boot

1. `docker build -f worker/Dockerfile -t peach-worker .` then push to your registry.
2. Start the endpoint with `min workers = 1` for the smoke test.
3. Send `wan22_scene_video` with one fixture photo + `prompt` + a presigned `output.putUrl`
   (5 s → `frames: 81`). Confirm the MP4 lands in R2 and the returned top-level `width`/`height`/`frames`/`fps` match the request.
4. Check the Remix v3 workflow: confirm the two UNet filenames in `manifest.json` match the files
   you actually downloaded, and that `ReActorFaceSwap` appears in `/object_info` (node inputs can
   change between ReActor releases — fix `workflows/wan22_remix_v3_scene_video.json` if needed).
5. Check `wan22_animate_ref_video`: confirm `WanAnimateToVideo` exists and its input names match
   the template (it is a newer core node and its signature has changed before).
6. Run the bake-off fixtures (5 photos × 6 scenes) and record the numbers.

Until step 4–5 pass, treat `wan22_remix_v3_scene_video` and `wan22_animate_ref_video` as
"draft" and keep `wan22_scene_video` as the known-good fallback.

---

## 7. Local smoke test without RunPod

`handler.py` only needs `requests`; point `COMFY_URL` at any ComfyUI instance:

```bash
pip install -r worker/requirements.txt
COMFY_URL=http://127.0.0.1:8188 python -c "import sys; sys.path.insert(0,'worker'); import handler, json; print(json.dumps(handler.handler({'input': json.load(open('fixture.json'))}), indent=2))"
```

Unit-level checks (workflow JSON, placeholders, node references, manifest ↔ TS parity) run in CI
via `npm test` → `tests/providers/contract.test.ts`.