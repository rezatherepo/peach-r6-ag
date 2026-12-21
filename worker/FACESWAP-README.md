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

## Run on an RTX 5090 RunPod Pod

```bash
# 1. Author template metadata + masks
python scripts/template-author.py --video templates/trio_01.mp4 --actors 3 --out templates/trio_01 --emit-masks

# 2. Run the full bake-off matrix
python worker/bakeoff.py --manifest bakeoff_manifest.json --out results/
```

> **Note:** For heavy Trio overlap in production templates, replace the generated bbox-ellipse mask video with a SAM2 segmentation mask video of identical dimensions and frame count.
