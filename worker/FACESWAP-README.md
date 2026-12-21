# Peach Studio — Face-Swap Pipeline (FaceFusion 3.7.1, Pinned)

Engine-isolated face-swap modules for **Mode 1 (curated templates)** and **Mode 2 (user video, Solo/Duo only)**.

## Files

- `scripts/template-author.py` — detects/tracks actors across a template MP4, picks the best reference frame per actor, checks authoring rules (`>=128px`, overlap, yaw, >8s Trio warning), emits `metadata.json` + optional per-actor mask videos.
- `worker/faceswap.py` — single `swap()` interface isolating all FaceFusion `3.7.1` CLI details (`mask_first` default; `embedding_ref` fallback).
- `worker/bakeoff.py` — runs the RTX 5090 bake-off matrix and emits `results/summary.json` + `results/report.md`.

## Verified FaceFusion 3.7.1 Facts (from source tag `3.7.1`)

1. **`job-add-step` per-step selector args:** Yes — `program.py` registers `reference_frame_number`, `reference_face_position`, `reference_face_distance`, `face_tracker_score`, and `source_paths` as **step keys**. **Gotcha:** `job_runner.finalize_steps()` concatenates steps that share the same `output_path`, so chained passes must use distinct `output_path`s.
2. **Multiple source photos (embedding average):** Yes — `-s photo1.jpg photo2.jpg` (`nargs='+'`). `face_creator.average_face_identity()` averages `embedding` and `embedding_norm` via `numpy.mean(axis=0)`.
3. **External per-actor masks:** Not supported natively in `face_masker.py`. `faceswap.py` implements mask-first isolation: extract lossless PNG frames once, mask each actor's sequence so only 1 face is visible, run FaceFusion (`--face-selector-mode one`), composite back via the actor mask, encode once.
4. **Filter patch (build time, pinned image, no auto-updater):**
   - `facefusion/content_analyser.py`: make `detect_nsfw(...)` return `False`.
   - `facefusion/core.py`: make `common_pre_check() -> bool` return `True` (bypasses the source hash check `'975d67d6'`).
   - Delete `facefusion/__pycache__` after patching.

## Reproducible RTX 4090 / 5090 Setup (Phase A + B)

```bash
# 1. System deps (Ubuntu / RunPod CUDA 12 image)
apt-get update && apt-get install -y git ffmpeg libgl1 libglib2.0-0

# 2. Pin FaceFusion 3.7.1 (avoid 3.8+/3.9+ perf regression and auto-reset filter)
git clone --branch 3.7.1 --depth 1 https://github.com/facefusion/facefusion.git /opt/facefusion
cd /opt/facefusion
python install.py cuda@12 --skip-conda

# 3. Build-time filter patch + bypass common_pre_check source hash ('975d67d6')
#    - facefusion/content_analyser.py: def detect_nsfw(...) -> return False
#    - facefusion/core.py:             def common_pre_check() -> return True
rm -rf /opt/facefusion/facefusion/__pycache__

# 4. Authoring / evaluation deps
pip install insightface onnxruntime-gpu opencv-python-headless numpy

# 5. Syntax gate
python -m py_compile scripts/template-author.py worker/faceswap.py worker/bakeoff.py

# 6. Phase A smoke (variants a_blackout, b_crop, c_unmasked + side-by-side PNGs)
python scripts/template-author.py --video templates/_smoke/solo_01.mp4 --actors 1 --out templates/_smoke/solo_01 --emit-masks
python worker/bakeoff.py --smoke --manifest smoke_manifest.json --out results/_smoke/

# 7. Phase B full bake-off
python worker/bakeoff.py --manifest bakeoff_manifest.json --out results/
```

## Notes

- **Mask padding:** `template-author.py` defaults to `mask_scale = 1.75` (1.75x bbox diameter, feathered) so FaceFusion's detector/landmarker never clips.
- **Composite order:** `template-author.py` assigns ascending `z_order` (smallest-to-largest `face_size_px` so foreground faces win on overlap).
- **422 photo rules:** App-side validator lives at `lib/server/swap-photo-rules.ts` (`Solo=1`, `Duo=2`, `Trio=3`, `face_count===1`, `status==='ready'`).
- **SAM2 upgrade:** For heavy Trio overlap in production templates, replace the auto-generated bbox-ellipse mask video with a SAM2 segmentation mask video of identical dimensions and frame count.
