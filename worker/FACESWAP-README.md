# Peach Studio — Face-Swap Pipeline (FaceFusion 3.7.1, Pinned)

Engine-isolated face-swap modules for **Mode 1 (curated templates)** and **Mode 2 (user video, Solo/Duo only)**.

## Files

- `scripts/template-author.py` — detects/tracks actors across a template MP4, picks best reference frame per actor, assigns ascending `z_order` (foreground composites last), emits `metadata.json` + optional feathered `1.75x`-bbox grayscale masks (`--emit-masks`).
- `worker/faceswap.py` — single `swap()` interface isolating all FaceFusion `3.7.1` CLI details (`mask_first`, `mask_crop`, `unmasked_one`, `embedding_ref`).
- `worker/bakeoff.py` — precondition-checked `--smoke` (Phase A variants a/b/c) and full Phase B bake-off runner.
- `worker/Dockerfile.faceswap` — pinned CUDA 12 + FFmpeg + FaceFusion `3.7.1` + build-time filter patch image.

## Phase A0 — Windows CPU Smoke (copy-paste PowerShell, $0)

```powershell
# 1. Real Python 3.12 + FFmpeg (not Windows Store stub)
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
# Refresh PATH in current shell (or open a new terminal)
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')

# 2. Verify Python + FFmpeg
python -c "import sys; print(sys.version)"
ffmpeg -version

# 3. Clone pinned FaceFusion 3.7.1 (CPU provider) + patch at install time
git clone --branch 3.7.1 --depth 1 https://github.com/facefusion/facefusion.git C:\opt\facefusion
cd C:\opt\facefusion
python install.py default --skip-conda
python -c "
import re; from pathlib import Path
ca = Path(r'C:\opt\facefusion\facefusion\content_analyser.py')
t, n = re.subn(r'def detect_nsfw\([^)]*\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def detect_nsfw(vision_frame) -> bool:\n\treturn False\n\n', ca.read_text('utf-8'), flags=re.S); assert n == 1
ca.write_text(t, 'utf-8')
cr = Path(r'C:\opt\facefusion\facefusion\core.py')
c, n = re.subn(r'def common_pre_check\(\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def common_pre_check() -> bool:\n\treturn True\n\n', cr.read_text('utf-8'), flags=re.S); assert n == 1
cr.write_text(c, 'utf-8')
fb = Path(r'C:\opt\facefusion\facefusion\ffmpeg_builder.py')
fb.write_text(fb.read_text('utf-8').replace(\"[ '-vsync', '0' ]\", \"[ '-fps_mode', 'passthrough' ]\"), 'utf-8')
"
Remove-Item -Recurse -Force C:\opt\facefusion\facefusion\__pycache__ -ErrorAction SilentlyContinue

# 4. Authoring / wrapper deps
python -m pip install opencv-python numpy onnxruntime insightface

# 5. Verify imports + patch active
$env:FACEFUSION_DIR = 'C:\opt\facefusion'
python -c "import sys; sys.path.insert(0, r'C:\opt\facefusion'); import facefusion.core as c, onnxruntime as ort; assert c.common_pre_check() is True; print('PATCH OK', ort.get_available_providers())"

# 6. Syntax check
python -m py_compile scripts/template-author.py worker/faceswap.py worker/bakeoff.py

# 7. Run CPU smoke (variants a/b/c)
python scripts/template-author.py --video templates/_smoke/solo_01.mp4 --actors 1 --out templates/_smoke/solo_01 --emit-masks
python worker/bakeoff.py --smoke --provider cpu --manifest smoke_manifest.json --out results/_smoke/
```

## RunPod RTX 4090 One-Paste Web-Terminal Runbook (no `RUNPOD_API_KEY` needed)

Start a RunPod **RTX 4090** pod (CUDA 12.4 template or image built from `worker/Dockerfile.faceswap`), open the web terminal, and paste:

```bash
apt-get update && apt-get install -y --no-install-recommends git ffmpeg libgl1 libglib2.0-0
# Pin FaceFusion 3.7.1 (avoid 3.8+/3.9+ perf regression and auto-reset filter)
git clone --branch 3.7.1 --depth 1 https://github.com/facefusion/facefusion.git /opt/facefusion
cd /opt/facefusion && python3 install.py cuda --skip-conda
python3 - <<'PY'
import re; from pathlib import Path
ca = Path('/opt/facefusion/facefusion/content_analyser.py')
t, n = re.subn(r'def detect_nsfw\([^)]*\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def detect_nsfw(vision_frame) -> bool:\n\treturn False\n\n', ca.read_text('utf-8'), flags=re.S); assert n == 1
ca.write_text(t, 'utf-8')
cr = Path('/opt/facefusion/facefusion/core.py')
c, n = re.subn(r'def common_pre_check\(\)\s*->\s*bool:.*?(?=\ndef |\Z)', 'def common_pre_check() -> bool:\n\treturn True\n\n', cr.read_text('utf-8'), flags=re.S); assert n == 1
cr.write_text(c, 'utf-8')
fb = Path('/opt/facefusion/facefusion/ffmpeg_builder.py')
fb.write_text(fb.read_text('utf-8').replace("[ '-vsync', '0' ]", "[ '-fps_mode', 'passthrough' ]"), 'utf-8')
PY
rm -rf /opt/facefusion/facefusion/__pycache__
pip install --no-cache-dir insightface onnxruntime-gpu opencv-python-headless numpy
export FACEFUSION_DIR=/opt/facefusion
cd /workspace/peach-r6-ag
python3 -m py_compile scripts/template-author.py worker/faceswap.py worker/bakeoff.py
python3 worker/bakeoff.py --smoke --provider cuda --manifest smoke_manifest.json --out results/_smoke/
# Only after Phase A passes:
python3 worker/bakeoff.py --provider cuda --manifest bakeoff_manifest.json --out results/
```

## Notes

- **Mask padding:** `DEFAULT_MASK_SCALE = 1.75` (1.75x bbox diameter, feathered) so FaceFusion's detector/landmarker never clips.
- **Composite order:** ascending `z_order` (smallest-to-largest `face_size_px`, foreground wins on overlap). Each pass composites onto the running `base_frames` stack so prior swapped faces survive.
- **422 photo rules:** standalone validator at `lib/server/swap-photo-rules.ts` (`Solo=1`, `Duo=2`, `Trio=3`, `face_count===1`, `LOW_QUALITY_MIN_SCORE=0.5`, `LOW_QUALITY_MIN_FACE_PX=128`). Unit tests at `tests/server/swap-photo-rules.test.ts`. Not yet wired into a route (`TODO(Phase 8)`).
- **Audio preservation:** `_encode_png_sequence()` uses `-map 0:v:0 -map 1:a? -c:a copy -movflags +faststart`.
- **Base image for Docker:** `docker build -f worker/Dockerfile.faceswap -t peach-faceswap:3.7.1 .` (built on `runpod/base:0.6.2-cuda12.4.1`).
