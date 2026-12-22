#!/usr/bin/env python3
"""Peach Studio — Local CPU Template QA Metric (scripts/template-qa.py).

Checks an authored template directory (templates/<slug>/<dur>/) using:
  1. Repo YuNet ONNX (.cache/models/face_detection_yunet_2023mar.onnx) for fast
     per-frame face detection verification.
  2. Local InsightFace (buffalo_l, CPUExecutionProvider) for ArcFace identity
     consistency against each actor's ref_frame embedding:
       template_self_similarity = min_{f in sampled} cosine(emb_ref, emb_f)
     sampled every N frames (default: 24).
  3. Per-frame grayscale luma mean & contrast (std) across ALL frames:
       haze_flag = True if any frame has contrast < 0.60 * median(contrast)

Usage:
  python scripts/template-qa.py templates/beta/beta-explicit-solo/5s ...
  python scripts/template-qa.py --out results/gate4/template_qa.json \
    templates/beta/beta-explicit-solo/5s \
    templates/beta/beta-duo/5s \
    templates/beta/beta-trio/5s \
    templates/beta/beta-explicit-solo/8s
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from pathlib import Path
from typing import Any, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_YUNET = REPO_ROOT / ".cache" / "models" / "face_detection_yunet_2023mar.onnx"
SELF_SIM_THRESHOLD = 0.50
HAZE_CONTRAST_RATIO = 0.60
SAMPLE_EVERY_DEFAULT = 24


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _load_yunet(yunet_path: Path, width: int, height: int):
    import cv2  # type: ignore

    if not yunet_path.exists():
        raise FileNotFoundError(f"YuNet ONNX not found: {yunet_path}")
    return cv2.FaceDetectorYN_create(
        str(yunet_path),
        "",
        (width, height),
        score_threshold=0.5,
        nms_threshold=0.3,
        top_k=10,
    )


def _match_nearest_face(faces: list[Any], bbox: list[float]) -> Optional[Any]:
    if not faces:
        return None
    ax = (bbox[0] + bbox[2]) * 0.5
    ay = (bbox[1] + bbox[3]) * 0.5
    return min(
        faces,
        key=lambda f: ((f.bbox[0] + f.bbox[2]) * 0.5 - ax) ** 2
        + ((f.bbox[1] + f.bbox[3]) * 0.5 - ay) ** 2,
    )


def analyze_template(
    tpl_dir: Path,
    app: Any,
    yunet_path: Path,
    sample_every: int = SAMPLE_EVERY_DEFAULT,
) -> dict[str, Any]:
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    video_path = tpl_dir / "video.mp4"
    meta_path = tpl_dir / "metadata.json"
    if not video_path.exists() or not meta_path.exists():
        raise FileNotFoundError(f"Missing video.mp4 or metadata.json in {tpl_dir}")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    actors = meta.get("actors", [])
    width = int(meta["width"])
    height = int(meta["height"])
    yunet = _load_yunet(yunet_path, width, height)

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open {video_path}")

    frame_contrasts: list[float] = []
    frame_lumas: list[float] = []
    sampled_frames: dict[int, Any] = {}
    ref_frame_set = {int(a["ref_frame"]) for a in actors}

    idx = 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            frame_lumas.append(float(np.mean(gray)))
            frame_contrasts.append(float(np.std(gray)))
            if idx % sample_every == 0 or idx in ref_frame_set:
                sampled_frames[idx] = frame.copy()
            idx += 1
    finally:
        cap.release()

    frame_count = len(frame_contrasts)
    median_contrast = statistics.median(frame_contrasts) if frame_contrasts else 0.0
    frame0_contrast = frame_contrasts[0] if frame_contrasts else 0.0
    # Use max(clip_median, frame0) so clip-wide SVI washout (e.g. beta-explicit-solo/8s
    # where median=18.96 vs f0=51.74) cannot mask itself behind a collapsed median.
    baseline_contrast = max(median_contrast, frame0_contrast)
    contrast_cutoff = baseline_contrast * HAZE_CONTRAST_RATIO
    haze_frames = [
        {"frame": fi, "luma_mean": round(frame_lumas[fi], 2), "contrast_std": round(c, 2)}
        for fi, c in enumerate(frame_contrasts)
        if c < contrast_cutoff
    ]
    min_contrast_idx = int(min(range(frame_count), key=lambda i: frame_contrasts[i])) if frame_count else 0
    min_contrast = frame_contrasts[min_contrast_idx] if frame_count else 0.0
    haze_flag = len(haze_frames) > 0

    # Sample indices every `sample_every` (plus last frame if far from previous)
    sample_indices = sorted(fi for fi in sampled_frames if fi % sample_every == 0)

    # Compute YuNet detections + InsightFace embeddings on sampled frames
    yunet_counts: dict[str, int] = {}
    actor_embs_ref: dict[str, list[float]] = {}
    actor_sims: dict[str, list[dict[str, Any]]] = {a["actor_id"]: [] for a in actors}

    for actor in actors:
        rf = int(actor["ref_frame"])
        frame = sampled_frames.get(rf)
        if frame is not None:
            faces = app.get(frame)
            best = _match_nearest_face(faces, actor["bbox"])
            if best is not None:
                actor_embs_ref[actor["actor_id"]] = best.normed_embedding.tolist()
        if actor["actor_id"] not in actor_embs_ref and actor.get("embedding_norm"):
            actor_embs_ref[actor["actor_id"]] = list(actor["embedding_norm"])

    for fi in sample_indices:
        frame = sampled_frames[fi]
        _, dets = yunet.detect(frame)
        yunet_counts[str(fi)] = int(len(dets)) if dets is not None else 0
        faces = app.get(frame)
        for actor in actors:
            aid = actor["actor_id"]
            ref_emb = actor_embs_ref.get(aid)
            if not ref_emb:
                continue
            best = _match_nearest_face(faces, actor["bbox"])
            if best is None:
                actor_sims[aid].append({"frame": fi, "cosine": 0.0, "face_missing": True})
                continue
            sim = _cosine(ref_emb, best.normed_embedding.tolist())
            actor_sims[aid].append({"frame": fi, "cosine": round(sim, 4), "face_missing": False})

    actor_reports = []
    min_all = 1.0
    for actor in actors:
        aid = actor["actor_id"]
        series = actor_sims[aid]
        if series:
            worst = min(series, key=lambda x: x["cosine"])
            mean_sim = statistics.fmean(x["cosine"] for x in series)
            self_sim_min = float(worst["cosine"])
            worst_frame = int(worst["frame"])
            min_all = min(min_all, self_sim_min)
        else:
            self_sim_min = 0.0
            mean_sim = 0.0
            worst_frame = -1
            min_all = 0.0
        actor_reports.append(
            {
                "actor_id": aid,
                "ref_frame": int(actor["ref_frame"]),
                "face_size_px": int(actor["face_size_px"]),
                "template_self_similarity_min": round(self_sim_min, 4),
                "template_self_similarity_mean": round(mean_sim, 4),
                "worst_frame": worst_frame,
                "samples": series,
            }
        )

    self_sim_pass = min_all >= SELF_SIM_THRESHOLD
    overall_pass = self_sim_pass and (not haze_flag)

    return {
        "template_dir": tpl_dir.as_posix(),
        "slug": tpl_dir.parent.name,
        "duration": tpl_dir.name,
        "frame_count": frame_count,
        "sample_every": sample_every,
        "sample_indices": sample_indices,
        "yunet_face_counts": yunet_counts,
        "luma_mean_clip": round(statistics.fmean(frame_lumas), 2) if frame_lumas else 0.0,
        "contrast_frame0": round(frame0_contrast, 2),
        "contrast_median": round(median_contrast, 2),
        "contrast_cutoff_60pct": round(contrast_cutoff, 2),
        "contrast_min": round(min_contrast, 2),
        "contrast_min_frame": min_contrast_idx,
        "contrast_min_ratio_vs_median": round(min_contrast / median_contrast, 4) if median_contrast > 0 else 0.0,
        "contrast_min_ratio_vs_frame0": round(min_contrast / frame0_contrast, 4) if frame0_contrast > 0 else 0.0,
        "contrast_min_ratio": round(min_contrast / baseline_contrast, 4) if baseline_contrast > 0 else 0.0,
        "haze_flag": haze_flag,
        "haze_frame_count": len(haze_frames),
        "haze_frames_sample": haze_frames[:10],
        "template_self_similarity_min": round(min_all, 4),
        "actors": actor_reports,
        "thresholds": {
            "template_self_similarity_min": SELF_SIM_THRESHOLD,
            "haze_contrast_ratio": HAZE_CONTRAST_RATIO,
        },
        "self_similarity_pass": self_sim_pass,
        "pass": overall_pass,
    }


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="CPU template QA: ArcFace self-similarity + haze/contrast check.")
    parser.add_argument("templates", nargs="+", type=Path, help="Template directories (each with video.mp4 + metadata.json)")
    parser.add_argument("--out", type=Path, default=None, help="Output JSON path")
    parser.add_argument("--yunet", type=Path, default=DEFAULT_YUNET, help="Path to YuNet ONNX model")
    parser.add_argument("--sample-every", type=int, default=SAMPLE_EVERY_DEFAULT, help="Embedding sample stride in frames")
    parser.add_argument("--strict", action="store_true", help="Exit 1 on any failed template")
    args = parser.parse_args(argv)

    from insightface.app import FaceAnalysis  # type: ignore

    app = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
    app.prepare(ctx_id=-1, det_size=(640, 640))

    results = []
    for tpl_dir in args.templates:
        res = analyze_template(tpl_dir, app, args.yunet, sample_every=args.sample_every)
        print(
            f"[{'PASS' if res['pass'] else 'FAIL'}] {res['slug']}/{res['duration']}: "
            f"self_sim_min={res['template_self_similarity_min']:.4f} "
            f"(worst_f={[a['worst_frame'] for a in res['actors']]}), "
            f"contrast_min_ratio={res['contrast_min_ratio']:.3f} (f={res['contrast_min_frame']}), "
            f"haze_flag={res['haze_flag']} ({res['haze_frame_count']}f)",
            flush=True,
        )
        results.append(res)

    payload = {
        "thresholds": {
            "template_self_similarity_min": SELF_SIM_THRESHOLD,
            "haze_contrast_ratio": HAZE_CONTRAST_RATIO,
        },
        "yunet_model": str(args.yunet.relative_to(REPO_ROOT)) if args.yunet.is_relative_to(REPO_ROOT) else str(args.yunet),
        "templates": results,
    }
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(f"WROTE {args.out}")
    return int(args.strict and any(not r["pass"] for r in results))


if __name__ == "__main__":
    raise SystemExit(main())
