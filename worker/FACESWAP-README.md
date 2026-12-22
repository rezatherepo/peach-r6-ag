# Peach Studio — Face-Swap Pipeline (FaceFusion 3.7.1, Pinned)

Engine-isolated face-swap modules for **Mode 1 (curated templates)** and **Mode 2 (user video, Solo/Duo only)**.

## Files

- `scripts/template-author.py` — detects/tracks actors across a template MP4, clamps `bbox` to frame bounds, picks best reference frame per actor, assigns ascending `z_order` (foreground composites last), emits `metadata.json` + optional feathered `1.75x`-bbox grayscale masks (`--emit-masks`).
- `scripts/smoke_cross_proof.py` — reproducible cross-identity Solo + 2-pass Duo smoke proof using repo-local assets under `templates/_smoke/`.
- `worker/faceswap.py` — single `swap()` interface isolating all FaceFusion `3.7.1` CLI details (`mask_first`, `mask_crop`, `unmasked_one`, `embedding_ref`).
- `worker/bakeoff.py` — precondition-checked `--smoke` (Phase A) and full Gate 1 / Phase B bake-off runner (4-timestamp 2x2 side-by-side PNGs, AAC MD5 audio check, `--sample-every`, `--provider`).
- `worker/Dockerfile.faceswap` — pinned CUDA 12 + FFmpeg + FaceFusion `3.7.1` + build-time filter patch + version-gated FFmpeg patch (`runpod/base:0.6.2-cuda12.4.1` is Ubuntu 22.04 with FFmpeg 4.4, which keeps `-vsync 0`).

## Phase A0 — Windows CPU Smoke (copy-paste PowerShell, $0)

```powershell
# 0. Remember repo root
$REPO = (Get-Location).Path

# 1. Real Python 3.12 + FFmpeg (not Windows Store stub)
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
$env:Path = "$env:LOCALAPPDATA\Programs\Python\Python312;$env:LOCALAPPDATA\Programs\Python\Python312\Scripts;$env:Path"

# 2. Clone pinned FaceFusion 3.7.1 (CPU provider) + patch at install time
git clone --branch 3.7.1 --depth 1 https://github.com/facefusion/facefusion.git C:\opt\facefusion
cd C:\opt\facefusion
python install.py default --skip-conda
python -c "
import re, subprocess; from pathlib import Path
ca = Path(r'C:\opt\facefusion\facefusion\content_analyser.py')
t, n = re.subn(r'def detect_nsfw\([^)]*\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def detect_nsfw(vision_frame) -> bool:\n\treturn False\n\n', ca.read_text('utf-8'), flags=re.S); assert n == 1
ca.write_text(t, 'utf-8')
cr = Path(r'C:\opt\facefusion\facefusion\core.py')
c, n = re.subn(r'def common_pre_check\(\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def common_pre_check() -> bool:\n\treturn True\n\n', cr.read_text('utf-8'), flags=re.S); assert n == 1
cr.write_text(c, 'utf-8')
ver = subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0]
m = re.search(r'ffmpeg version (\d+)\.(\d+)', ver)
if m and (int(m.group(1)), int(m.group(2))) >= (5, 1):
    fb = Path(r'C:\opt\facefusion\facefusion\ffmpeg_builder.py')
    ft = fb.read_text('utf-8'); assert \"[ '-vsync', '0' ]\" in ft
    fb.write_text(ft.replace(\"[ '-vsync', '0' ]\", \"[ '-fps_mode', 'passthrough' ]\", 1), 'utf-8')
"
Remove-Item -Recurse -Force C:\opt\facefusion\facefusion\__pycache__ -ErrorAction SilentlyContinue

# 3. Return to repo root before Python deps / checks / smoke
cd $REPO
python -m pip install opencv-python numpy onnxruntime insightface
$env:FACEFUSION_DIR = 'C:\opt\facefusion'

# 4. Syntax check + verify patch
python -m py_compile scripts/template-author.py scripts/smoke_cross_proof.py worker/faceswap.py worker/bakeoff.py
python -c "import sys; sys.path.insert(0, r'C:\opt\facefusion'); import facefusion.core as c; assert c.common_pre_check() is True; print('PATCH OK')"

# 5. Author & run CPU smoke (repo-local manifest)
python scripts/template-author.py --video templates/_smoke/solo_01_5f.mp4 --actors 1 --out templates/_smoke/solo_01 --emit-masks --sample-every 1
python worker/bakeoff.py --smoke --provider cpu --manifest templates/_smoke/smoke_manifest.json --out results/_smoke/
python scripts/smoke_cross_proof.py --provider cpu --out results/_smoke/
```

## RunPod RTX 4090 One-Paste Web-Terminal Runbook (Gate 1, no `RUNPOD_API_KEY` needed)

1. Start an on-demand **RunPod RTX 4090** pod using **`runpod/base:0.6.2-cuda12.4.1`** (or an image built from `worker/Dockerfile.faceswap`).
2. Open the pod web terminal and paste:

```bash
# 1. Get the repo (replace <REPO_URL> with your private remote, or upload via scp/runpodctl)
cd /workspace
git clone <REPO_URL> peach-r6-ag   # OR: runpodctl receive <code>
# If uploading templates/explicit_01.mp4 manually, scp it into /workspace/peach-r6-ag/templates/gate1/

# 2. System deps (incl. cuDNN 9 + python3-pip) + pinned FaceFusion 3.7.1 (CUDA 12) + version-gated patches
apt-get update && apt-get install -y --no-install-recommends git ffmpeg libgl1 libglib2.0-0 libgomp1 python3-pip libcudnn9-cuda-12
git clone --branch 3.7.1 --depth 1 https://github.com/facefusion/facefusion.git /opt/facefusion
cd /opt/facefusion && python3 install.py cuda --skip-conda
python3.11 - <<'PY'
import re, subprocess; from pathlib import Path
ca = Path('/opt/facefusion/facefusion/content_analyser.py')
t, n = re.subn(r'def detect_nsfw\([^)]*\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def detect_nsfw(vision_frame) -> bool:\n\treturn False\n\n', ca.read_text('utf-8'), flags=re.S); assert n == 1
ca.write_text(t, 'utf-8')
cr = Path('/opt/facefusion/facefusion/core.py')
c, n = re.subn(r'def common_pre_check\(\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def common_pre_check() -> bool:\n\treturn True\n\n', cr.read_text('utf-8'), flags=re.S); assert n == 1
cr.write_text(c, 'utf-8')
ver = subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0]
m = re.search(r'ffmpeg version (\d+)\.(\d+)', ver)
if m and (int(m.group(1)), int(m.group(2))) >= (5, 1):
    fb = Path('/opt/facefusion/facefusion/ffmpeg_builder.py')
    ft = fb.read_text('utf-8'); assert "[ '-vsync', '0' ]" in ft
    fb.write_text(ft.replace("[ '-vsync', '0' ]", "[ '-fps_mode', 'passthrough' ]", 1), 'utf-8')
    print('Patched -fps_mode passthrough')
else:
    print('Keeping -vsync 0 for', ver)
PY
rm -rf /opt/facefusion/facefusion/__pycache__

# 3. Return to repo root & install eval deps using python3.11 (where `pip` installs on runpod/base).
#    Force-reinstall onnxruntime-gpu==1.26.0 after insightface (which pulls CPU onnxruntime).
cd /workspace/peach-r6-ag
python3.11 -m pip install --no-cache-dir insightface opencv-python-headless numpy
python3.11 -m pip install --no-cache-dir --force-reinstall "onnxruntime-gpu==1.26.0"
export FACEFUSION_DIR=/opt/facefusion
export FACEFUSION_PYTHON=python3.11

# Verify real ORT CUDA session (not just get_available_providers) before running Gate 1
python3.11 -c "import onnx, onnxruntime as ort; from onnx import helper, TensorProto; m = helper.make_model(helper.make_graph([helper.make_node('Identity', ['x'], ['y'])], 'g', [helper.make_tensor_value_info('x', TensorProto.FLOAT, [1])], [helper.make_tensor_value_info('y', TensorProto.FLOAT, [1])]), opset_imports=[helper.make_opsetid('', 13)]); m.ir_version = 7; s = ort.InferenceSession(m.SerializeToString(), providers=['CUDAExecutionProvider']); p = s.get_providers(); print('SESSION PROVIDERS:', p); assert p[0] == 'CUDAExecutionProvider', p"

# 4. Syntax check + cross-identity smoke proof + Gate 1 bake-off
python3.11 -m py_compile scripts/template-author.py scripts/smoke_cross_proof.py worker/faceswap.py worker/bakeoff.py
python3.11 scripts/smoke_cross_proof.py --provider cuda --out results/_smoke/
python3.11 worker/bakeoff.py --provider cuda --manifest templates/gate1/bakeoff_manifest.json --out results/gate1/
```

## Notes

- **Mask padding:** `DEFAULT_MASK_SCALE = 1.75` (1.75x bbox diameter, feathered) so FaceFusion's detector/landmarker never clips.
- **Halo-free compositing:** `_composite_masked_swap` erodes strictly inside `gray >= 245` before feathering inward so darkened input edges never bleed back.
- **Composite order:** ascending `z_order` (smallest-to-largest `face_size_px`, foreground wins on overlap).
- **Audio preservation:** `_encode_png_sequence()` uses `-map 0:v:0 -map 1:a? -c:a copy -movflags +faststart`; `bakeoff.py` checks `audio_md5_match` (bit-identical AAC stream MD5).
- **422 photo rules:** standalone validator at `lib/server/swap-photo-rules.ts` (`Solo=1`, `Duo=2`, `Trio=3`, `face_count===1`, `LOW_QUALITY_MIN_SCORE=0.5`, `LOW_QUALITY_MIN_FACE_PX=128`); unit tests at `tests/server/swap-photo-rules.test.ts` (`TODO(Phase 8)` — not yet wired).
- **Gate 1 locked defaults (RTX 4090, 192 frames @ 1080p/24fps, FaceFusion 3.7.1):**
  - See [docs/plan/TEMPLATE-PIPELINE.md](../docs/plan/TEMPLATE-PIPELINE.md) for the full template production contract, R2 layout, `scene_assets` kinds, acceptance bar, and Beta batch spec.
  - **Fresh-venv warm-up vs steady state (Gate 4 measurement):** the first swap in a fresh venv pays a one-off `~25–30 s` model-cache warm-up (`beta-explicit-solo/5s` cold first run was `59.4 s`). Steady-state Solo swap on 720p is `~27–33 s` per 5 s clip (`beta-explicit-solo/8s` = `42.5 s` / `193 f` = `4.54 fps`). Always use steady state for capacity math, not `59.4 s`.
  - **Solo:** `mask_crop`, `hyperswap_1c_256`, `512x512` (1 photo) — `92.7 s` (`2.07 fps`), ArcFace `0.7029/0.7019`, drop `0.7045`, flicker `0.0001`, audio OK.
  - **Duo:** `mask_first`, `hyperswap_1c_256`, `512x512` — `227.4 s` (`0.84 fps`), `0/192` misrouted, audio OK. (`mask_crop` is allowed for Duo only when the two `2x` bbox crops do not overlap; Gate 1 `duo_01_8s` measured `198.3 s` / `$0.049` at `$0.89/hr`.)
  - **Trio:** `mask_first`, `hyperswap_1c_256`, `512x512` — `322.2 s` (`0.60 fps`), `0/192` misrouted, audio OK.
- **Rejected options (Gate 1 evidence in `results/gate1/summary.json`):**
  - `embedding_ref` on Trio: **`144/192` misrouted frames**, `actor_1=0.2539`, `actor_2=0.2644`, `audio_md5_match=false`.
  - `uniface_256`: ArcFace **`0.3182`** (below `0.45` gate).
  - `1024x1024` pixel boost: zero ArcFace gain (`0.6979` vs `0.6983`).
  - `unmasked_one`: re-encodes audio (`audio_md5_match=false`).
  - `alphaface_256`: not present in FaceFusion `3.7.1`.
- **Gate 1 cost & VRAM summary (8 s @ 1080p/24fps, real peak VRAM `10.6 GB` via `nvidia-smi`):**
  | Mode | Default config | Time (8 s) | Cost @ `$0.89/hr` (Secure) | Cost @ `$0.34/hr` (Community) |
  | --- | --- | --- | --- | --- |
  | Solo | `mask_crop`, `hyperswap_1c_256`, `512x512` | `92.7 s` (`2.07 fps`) | `$0.023` | `$0.009` |
  | Duo | `mask_first`, `hyperswap_1c_256`, `512x512` | `227.4 s` (`0.84 fps`) | `$0.056` | `$0.021` |
  | Trio | `mask_first`, `hyperswap_1c_256`, `512x512` | `322.2 s` (`0.60 fps`) | `$0.080` | `$0.030` |
- **Docker image:** `docker build -f worker/Dockerfile.faceswap -t peach-faceswap:3.7.1 .` (base `runpod/base:0.6.2-cuda12.4.1`, Ubuntu 22.04, FFmpeg 4.4, `libcudnn9-cuda-12`, `FACEFUSION_PYTHON=python3.11`).
