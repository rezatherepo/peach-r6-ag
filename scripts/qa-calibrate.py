#!/usr/bin/env python3
"""Offline QA threshold calibration harness (Gap #2).

Reuses worker/frame_quality.py's exact FaceAnalysis config, resize-to-source,
_associate, and _features logic; caches per-frame intermediates to .npz so
subsequent reruns take seconds; generates N1..N5 negatives; selects provisional
cutoffs on the calibration split (Identity A) and validates on the held-out
split (Identity B).
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = REPO_ROOT / "worker"
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from frame_quality import _associate, _features, _measure  # noqa: E402
from qa_calibration import (  # noqa: E402
    DEFAULT_CURRENT_LIMITS,
    compute_metrics_from_intermediates,
    evaluate_clip_gate,
    generate_negative_sets,
    select_provisional_cutoffs,
    summarize_distribution,
)


def _create_face_app(full_modules: bool = False, intra_threads: int | None = None):
    import onnxruntime as ort
    from insightface.app import FaceAnalysis

    if intra_threads is not None:
        orig_session = ort.InferenceSession

        def _bounded_session(path_or_bytes, sess_options=None, **kwargs):
            opts = sess_options or ort.SessionOptions()
            opts.intra_op_num_threads = intra_threads
            opts.inter_op_num_threads = 1
            return orig_session(path_or_bytes, sess_options=opts, **kwargs)

        ort.InferenceSession = _bounded_session
        try:
            kwargs: dict[str, Any] = {"name": "buffalo_l", "providers": ["CPUExecutionProvider"]}
            if not full_modules:
                kwargs["allowed_modules"] = ["detection", "landmark_2d_106", "recognition"]
            app = FaceAnalysis(**kwargs)
            app.prepare(ctx_id=-1, det_size=(640, 640))
            return app
        finally:
            ort.InferenceSession = orig_session

    kwargs = {"name": "buffalo_l", "providers": ["CPUExecutionProvider"]}
    if not full_modules:
        kwargs["allowed_modules"] = ["detection", "landmark_2d_106", "recognition"]
    app = FaceAnalysis(**kwargs)
    app.prepare(ctx_id=-1, det_size=(640, 640))
    return app


def _extract_reference_embedding(image_path: str) -> np.ndarray:
    app = _create_face_app(full_modules=False)
    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"Unable to read reference image: {image_path}")
    faces = app.get(img)
    if len(faces) != 1:
        raise ValueError(f"Expected 1 face in {image_path}, got {len(faces)}")
    return np.asarray(faces[0].normed_embedding, dtype=np.float32)


def _extract_chunk(args: tuple[str, str, str, int, int, int]) -> dict[str, Any]:
    """Process frames [start, end) in a worker process with exact frame_quality logic."""
    source_path, output_path, mask_path, start, end, intra_threads = args
    app = _create_face_app(full_modules=False, intra_threads=intra_threads)
    kernel = np.ones((5, 5), np.uint8)

    cap_src = cv2.VideoCapture(source_path)
    cap_out = cv2.VideoCapture(output_path)
    cap_msk = cv2.VideoCapture(mask_path)
    try:
        # Advance sequentially to `start` (exact frame decode parity with VideoCapture sequential read)
        for _ in range(start):
            if not (cap_src.grab() and cap_out.grab() and cap_msk.grab()):
                raise ValueError(f"Failed seeking to frame {start}")

        count = end - start
        crops = np.zeros((count, 64, 64, 3), dtype=np.float64)
        target_points = np.zeros((count, 106, 2), dtype=np.float64)
        source_points = np.zeros((count, 106, 2), dtype=np.float64)
        target_embs = np.zeros((count, 512), dtype=np.float32)
        orig_embs = np.zeros((count, 512), dtype=np.float32)
        inner_means = np.zeros((count, 3), dtype=np.float64)
        outer_means = np.zeros((count, 3), dtype=np.float64)
        target_scales = np.zeros((count, 2), dtype=np.float64)

        for local_i in range(count):
            ok_s, base = cap_src.read()
            ok_o, out_raw = cap_out.read()
            ok_m, msk_raw = cap_msk.read()
            if not (ok_s and ok_o and ok_m):
                raise ValueError(f"Missing frame at index {start + local_i}")
            size = (base.shape[1], base.shape[0])
            result = cv2.resize(out_raw, size)
            mask = (cv2.resize(msk_raw, size)[:, :, 0] > 127).astype(np.uint8)

            orig_face = _associate(app.get(base), [mask])[0]
            tgt_face = _associate(app.get(result), [mask])[0]

            inner = mask & ~cv2.erode(mask, kernel)
            outer = cv2.dilate(mask, kernel) & ~mask
            if not inner.any() or not outer.any():
                raise ValueError(f"Empty QA boundary at frame {start + local_i}")
            inner_means[local_i] = result[inner > 0].astype(float).mean(axis=0)
            outer_means[local_i] = result[outer > 0].astype(float).mean(axis=0)

            crop, t_pts = _features(tgt_face, result)
            _, s_pts = _features(orig_face, base)
            crops[local_i] = crop
            target_points[local_i] = t_pts
            source_points[local_i] = s_pts
            target_embs[local_i] = tgt_face.normed_embedding
            orig_embs[local_i] = orig_face.normed_embedding

            # Record effective landmark normalization scale in px so N4 +-2px shift is exact
            x, y, right, bottom = np.rint(tgt_face.bbox).astype(int)
            lmk = np.asarray(tgt_face.landmark_2d_106, dtype=float)
            centered = lmk - lmk.mean(axis=0)
            rms = float(np.sqrt(np.mean(np.sum(centered * centered, axis=1))))
            if rms > 0.1 * min(right - x, bottom - y):
                target_scales[local_i] = np.array([rms * 3.6, rms * 3.6], dtype=np.float64)
            else:
                target_scales[local_i] = np.array([float(right - x), float(bottom - y)], dtype=np.float64)

        return {
            "start": start,
            "end": end,
            "crops": crops,
            "target_points": target_points,
            "source_points": source_points,
            "target_embs": target_embs,
            "orig_embs": orig_embs,
            "inner_means": inner_means,
            "outer_means": outer_means,
            "target_scales": target_scales,
        }
    finally:
        cap_src.release()
        cap_out.release()
        cap_msk.release()


def _load_or_extract_clip(
    clip: dict[str, Any],
    cache_dir: Path,
    jobs: int,
    max_frames: int | None = None,
) -> tuple[dict[str, np.ndarray], bool]:
    clip_id = clip["id"]
    meta = json.loads((REPO_ROOT / clip["metadata"]["path"]).read_text(encoding="utf-8"))
    n_frames = min(int(meta["frame_count"]), max_frames) if max_frames else int(meta["frame_count"])
    suffix = f"_{n_frames}f" if max_frames else ""
    cache_path = cache_dir / f"{clip_id}{suffix}.npz"

    if cache_path.is_file():
        data = np.load(cache_path)
        if int(data["crops"].shape[0]) == n_frames:
            return {k: data[k] for k in data.files}, True

    source_path = str((REPO_ROOT / clip["source_video"]["path"]).resolve())
    output_path = str((REPO_ROOT / clip["output_video"]["path"]).resolve())
    mask_path = str((REPO_ROOT / clip["mask_video"]["path"]).resolve())
    ref_path = str((REPO_ROOT / clip["reference_photo"]["path"]).resolve())

    ref_emb = _extract_reference_embedding(ref_path)

    workers = max(1, min(jobs, n_frames))
    intra_threads = 1 if workers >= 4 else max(1, min(2, (os.cpu_count() or 4) // workers))
    chunk_size = (n_frames + workers - 1) // workers
    ranges = [(i, min(n_frames, i + chunk_size)) for i in range(0, n_frames, chunk_size)]
    task_args = [(source_path, output_path, mask_path, s, e, intra_threads) for s, e in ranges]

    t_clip = time.monotonic()
    print(f"[qa-calibrate] extracting clip {clip_id} ({n_frames} frames, jobs={workers}, intra_threads={intra_threads})...", flush=True)
    if workers == 1:
        parts = [_extract_chunk(a) for a in task_args]
    else:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            parts = list(pool.map(_extract_chunk, task_args))
    parts.sort(key=lambda p: p["start"])
    print(f"[qa-calibrate] clip {clip_id} done in {time.monotonic() - t_clip:.1f}s", flush=True)

    arrays = {
        "crops": np.concatenate([p["crops"] for p in parts], axis=0),
        "target_points": np.concatenate([p["target_points"] for p in parts], axis=0),
        "source_points": np.concatenate([p["source_points"] for p in parts], axis=0),
        "target_embs": np.concatenate([p["target_embs"] for p in parts], axis=0),
        "orig_embs": np.concatenate([p["orig_embs"] for p in parts], axis=0),
        "inner_means": np.concatenate([p["inner_means"] for p in parts], axis=0),
        "outer_means": np.concatenate([p["outer_means"] for p in parts], axis=0),
        "target_scales": np.concatenate([p["target_scales"] for p in parts], axis=0),
        "ref_emb": ref_emb,
    }
    cache_dir.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(cache_path, **arrays)
    return arrays, False


def _verify_measure_parity(
    clip: dict[str, Any],
    recomputed: list[dict[str, float | int]],
    sample_count: int = 8,
) -> float:
    """Verify recomputed positive metrics match frame_quality._measure directly on the first N frames."""
    source_path = str((REPO_ROOT / clip["source_video"]["path"]).resolve())
    output_path = str((REPO_ROOT / clip["output_video"]["path"]).resolve())
    mask_path = str((REPO_ROOT / clip["mask_video"]["path"]).resolve())
    ref_path = str((REPO_ROOT / clip["reference_photo"]["path"]).resolve())

    app = _create_face_app(full_modules=True)
    ref_emb = app.get(cv2.imread(ref_path))[0].normed_embedding
    cap_src = cv2.VideoCapture(source_path)
    cap_out = cv2.VideoCapture(output_path)
    cap_msk = cv2.VideoCapture(mask_path)
    previous = None
    max_diff = 0.0
    n = min(sample_count, len(recomputed))
    try:
        for idx in range(n):
            _, base = cap_src.read()
            _, out_raw = cap_out.read()
            _, msk_raw = cap_msk.read()
            size = (base.shape[1], base.shape[0])
            result = cv2.resize(out_raw, size)
            mask = (cv2.resize(msk_raw, size)[:, :, 0] > 127).astype(np.uint8)
            orig_face = _associate(app.get(base), [mask])[0]
            tgt_face = _associate(app.get(result), [mask])[0]
            original = (_features(orig_face, base)[1], orig_face.normed_embedding)
            direct, previous = _measure(result, mask, tgt_face, original, [ref_emb], 0, previous)
            rec = recomputed[idx]
            for k in ("arcfaceCosine", "runnerUpCosine", "flicker", "jitter", "seam", "skinDelta", "expressionRetention"):
                max_diff = max(max_diff, abs(float(direct[k]) - float(rec[k])))
    finally:
        cap_src.release()
        cap_out.release()
        cap_msk.release()
    return max_diff


def main() -> int:
    parser = argparse.ArgumentParser(description="Offline QA threshold calibration harness (Gap #2)")
    parser.add_argument("--manifest", default=".qa/calibration/manifest.json")
    parser.add_argument("--out", default=".qa/logs/gap2-qa-calibration.json")
    parser.add_argument("--cache-dir", default=".qa/calibration/cache")
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument("--max-frames", type=int, default=None, help="Optional smoke limit per clip")
    parser.add_argument("--skip-parity", action="store_true")
    args = parser.parse_args()

    t0 = time.monotonic()
    manifest_path = REPO_ROOT / args.manifest
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    cache_dir = REPO_ROOT / args.cache_dir
    current_limits = {**DEFAULT_CURRENT_LIMITS, **(manifest.get("current_limits") or {})}

    # Cache Identity C wrong reference embedding
    wrong_ref_cache = cache_dir / "ref_C.npy"
    if wrong_ref_cache.is_file():
        wrong_ref_emb = np.load(wrong_ref_cache)
    else:
        cache_dir.mkdir(parents=True, exist_ok=True)
        wrong_ref_emb = _extract_reference_embedding(str((REPO_ROOT / manifest["wrong_reference"]["path"]).resolve()))
        np.save(wrong_ref_cache, wrong_ref_emb)

    clip_arrays: dict[str, dict[str, np.ndarray]] = {}
    cache_hits: dict[str, bool] = {}
    for clip in manifest["clips"]:
        arrs, hit = _load_or_extract_clip(clip, cache_dir, jobs=args.jobs, max_frames=args.max_frames)
        clip_arrays[clip["id"]] = arrs
        cache_hits[clip["id"]] = hit

    # Compute mean original actor embedding + normalized reference per clip for dynamic cross-identity matching
    mean_orig_by_id: dict[str, np.ndarray] = {}
    ref_by_id: dict[str, np.ndarray] = {}
    for cid, arrs in clip_arrays.items():
        ref_by_id[cid] = arrs["ref_emb"]
        m_orig = arrs["orig_embs"].mean(axis=0)
        mean_orig_by_id[cid] = m_orig / max(1e-8, float(np.linalg.norm(m_orig)))

    def pick_cross_identity(cid: str) -> np.ndarray:
        my_ref = ref_by_id[cid]
        for other_id, other_ref in ref_by_id.items():
            if other_id != cid and float(np.clip(np.dot(my_ref, other_ref), -1.0, 1.0)) <= 0.85:
                return other_ref
        for other_id, other_orig in mean_orig_by_id.items():
            if other_id != cid:
                return other_orig
        return mean_orig_by_id[cid]

    cal_clips = [c for c in manifest["clips"] if c.get("split") == "calibration"]
    val_clips = [c for c in manifest["clips"] if c.get("split") == "validation"]
    if not cal_clips or not val_clips:
        raise ValueError("Manifest must contain at least one 'calibration' clip and one 'validation' clip.")

    ref_a = ref_by_id[cal_clips[0]["id"]]
    ref_b = ref_by_id[val_clips[0]["id"]]
    ref_ab_cosine = float(np.clip(np.dot(ref_a, ref_b), -1.0, 1.0))
    distinct_identities = 0
    seen_refs: list[np.ndarray] = []
    for r in ref_by_id.values():
        if all(float(np.clip(np.dot(r, prev), -1.0, 1.0)) <= 0.90 for prev in seen_refs):
            seen_refs.append(r)
    distinct_identities = len(seen_refs)
    same_target_identity = distinct_identities < 2

    cross_emb_for = {cid: pick_cross_identity(cid) for cid in clip_arrays}

    # Compute positives & negatives for every clip
    per_clip_series: dict[str, dict[str, list[dict[str, float | int]]]] = {}
    parity_max_diff: dict[str, float | None] = {}
    for clip in manifest["clips"]:
        cid = clip["id"]
        arrs = clip_arrays[cid]
        pos = compute_metrics_from_intermediates(
            arrs["crops"],
            arrs["target_points"],
            arrs["source_points"],
            arrs["target_embs"],
            arrs["orig_embs"],
            arrs["ref_emb"],
            arrs["inner_means"],
            arrs["outer_means"],
        )
        if not args.skip_parity:
            diff = _verify_measure_parity(clip, pos, sample_count=3)
            parity_max_diff[cid] = round(diff, 12)
            if diff > 1e-6:
                raise RuntimeError(f"Parity violation on clip {cid}: max_diff={diff}")
        else:
            parity_max_diff[cid] = None

        negs = generate_negative_sets(arrs, wrong_ref_emb=wrong_ref_emb, cross_identity_emb=cross_emb_for[cid])
        per_clip_series[cid] = {"positive": pos, **negs}

    # Select candidate limits STRICTLY across all calibration-split clips combined
    cal_positive_all: list[dict[str, float | int]] = []
    cal_negatives_all: dict[str, list[dict[str, float | int]]] = {}
    for cal_clip in cal_clips:
        cal_series = per_clip_series[cal_clip["id"]]
        cal_positive_all.extend(cal_series["positive"])
        for k, v in cal_series.items():
            if k != "positive":
                cal_negatives_all.setdefault(k, []).extend(v)

    candidate_limits, selection_rationale = select_provisional_cutoffs(
        cal_positive_all, cal_negatives_all, current_limits=current_limits
    )

    # Evaluate distributions and gates under BOTH current and candidate limits for every clip & series
    clips_report: dict[str, Any] = {}
    for clip in manifest["clips"]:
        cid = clip["id"]
        series_map = per_clip_series[cid]
        series_report: dict[str, Any] = {}
        for sname, frames in series_map.items():
            series_report[sname] = {
                "n_frames": len(frames),
                "distribution": summarize_distribution(frames),
                "under_current": evaluate_clip_gate(frames, current_limits),
                "under_candidate": evaluate_clip_gate(frames, candidate_limits),
            }
        clips_report[cid] = {
            "split": clip["split"],
            "render_id": clip["render_id"],
            "photo_id": clip["photo_id"],
            "scene": clip["scene"],
            "authorization": clip["authorization"],
            "cache_hit": cache_hits[cid],
            "parity_max_diff": parity_max_diff[cid],
            "series": series_report,
        }

    # Validation summary & recommendation across ALL held-out validation clips combined
    val_pos_false_rejects_cur = sum(
        clips_report[c["id"]]["series"]["positive"]["under_current"]["rejected_frames"] for c in val_clips
    )
    val_pos_false_rejects_cand = sum(
        clips_report[c["id"]]["series"]["positive"]["under_candidate"]["rejected_frames"] for c in val_clips
    )
    sample_val_rep = clips_report[val_clips[0]["id"]]["series"]
    val_neg_names = [k for k in sample_val_rep.keys() if k != "positive"]
    val_neg_total = len(val_neg_names) * len(val_clips)
    val_neg_caught_cur = sum(
        1 for c in val_clips for k in val_neg_names if not clips_report[c["id"]]["series"][k]["under_current"]["clip_passed"]
    )
    val_neg_caught_cand = sum(
        1 for c in val_clips for k in val_neg_names if not clips_report[c["id"]]["series"][k]["under_candidate"]["clip_passed"]
    )

    if val_pos_false_rejects_cand == 0 and val_neg_caught_cand > val_neg_caught_cur:
        recommendation = "tighten"
    else:
        recommendation = "keep_current"

    wall_s = round(time.monotonic() - t0, 2)
    report = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "wall_seconds": wall_s,
        "manifest": args.manifest,
        "jobs": args.jobs,
        "max_frames": args.max_frames,
        "clip_count": len(manifest["clips"]),
        "distinct_identities": distinct_identities,
        "identity_overlap_check": {
            "cos_ref_A_ref_B": round(ref_ab_cosine, 6),
            "same_target_identity": same_target_identity,
            "distinct_identities": distinct_identities,
            "cross_identity_source": "other_clip_ref_embedding" if not same_target_identity else "other_clip_mean_template_actor_embedding",
            "note": (
                f"Evaluated across {len(manifest['clips'])} clips sharing {distinct_identities} distinct target identity embeddings."
                if not same_target_identity
                else "Clips share fewer than 2 distinct target identities; N1_cross_identity uses distinct template actor embeddings."
            ),
        },
        "current_limits": current_limits,
        "candidate_limits": candidate_limits,
        "selection_rationale": selection_rationale,
        "validation_summary": {
            "validation_clip_id": val_clips[0]["id"] if len(val_clips) == 1 else [c["id"] for c in val_clips],
            "validation_clips": len(val_clips),
            "positive_false_reject_frames_current": val_pos_false_rejects_cur,
            "positive_false_reject_frames_candidate": val_pos_false_rejects_cand,
            "negatives_total": val_neg_total,
            "negatives_rejected_current": val_neg_caught_cur,
            "negatives_rejected_candidate": val_neg_caught_cand,
            "per_negative_validation": {
                k: {
                    "current_clip_reason": sample_val_rep[k]["under_current"]["clip_reject_reason"],
                    "current_frame_detect_rate": sample_val_rep[k]["under_current"]["rejected_rate"],
                    "candidate_clip_reason": sample_val_rep[k]["under_candidate"]["clip_reject_reason"],
                    "candidate_frame_detect_rate": sample_val_rep[k]["under_candidate"]["rejected_rate"],
                }
                for k in val_neg_names
            },
        },
        "recommendation": {
            "action": recommendation,
            "recommended_limits": candidate_limits if recommendation == "tighten" else current_limits,
        },
        "clips": clips_report,
    }

    out_path = REPO_ROOT / args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "out": args.out,
                "wall_seconds": wall_s,
                "parity_max_diff": parity_max_diff,
                "recommendation": report["recommendation"],
                "validation_summary": report["validation_summary"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
