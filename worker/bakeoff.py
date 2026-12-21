"""Peach Studio — FaceFusion 3.7.1 Swap Bake-Off Harness (RTX 5090).

Runs the locked test matrix against a manifest of authored templates + source
photos, computes EVERY mandatory metric per swapped actor track, and writes
`results/summary.json` and `results/report.md`.

Manifest JSON shape:
{
  "gpu_hourly_usd": 1.39,
  "clips": [
    {
      "id": "solo_01",
      "kind": "solo",
      "template": "templates/solo_01.mp4",
      "metadata": "templates/solo_01/metadata.json",
      "photos": [["photos/u1.jpg"]],
      "profile_2photo_extra": ["photos/u1_side.jpg"]
    }
  ]
}
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import subprocess
import sys
from pathlib import Path
from typing import Any, Optional

from faceswap import swap

VARIANTS = [
    "hyperswap_1c_256",
    "hyperswap_1a_256",
    "hyperswap_1b_256",
    "inswapper_128_fp16",
    "simswap_unofficial_512",
    "uniface_256",
]


def _write_summary(out_dir: Path, rows: list[dict[str, Any]]) -> None:
    """Rewrite summary.json incrementally and flush to disk."""
    summary_path = out_dir / "summary.json"
    with summary_path.open("w", encoding="utf-8") as fh:
        fh.write(json.dumps(rows, indent=2) + "\n")
        fh.flush()


def _write_report(out_dir: Path, rows: list[dict[str, Any]]) -> str:
    """Render report.md from summary rows (including any error rows)."""
    lines = [
        "| Clip | Mode | Variant | Boost | Photos | Startup ms | Total s | Peak MB | $/clip | Misrouted | Actors (mean/p10/drop/flicker) |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in rows:
        if "error" in r:
            lines.append(
                f"| {r.get('clip', '?')} | {r.get('mode', '?')} | {r.get('variant', '?')} | "
                f"{r.get('pixel_boost', '?')} | {r.get('photos_per_slot', '?')} | "
                f"ERROR | - | - | - | - | {r['error']} |"
            )
            continue
        astr = "; ".join(
            f"{a['actor_id']}: {a['arcface_mean']}/{a['arcface_p10']}/{a['swap_liveness_drop']}/{a['flicker_mean']}"
            for a in r["metrics"]["actors"]
        )
        startup_s = f"{r['startup_ms']}" if r.get("startup_ms") is not None else "n/a"
        total_s = f"{r['total_ms']/1000:.1f}" if r.get("total_ms") is not None else "n/a"
        disk_s = f"{r['peak_disk_mb']}" if r.get("peak_disk_mb") is not None else "n/a"
        cost_s = f"${r['cost_usd']:.4f}" if r.get("cost_usd") is not None else "n/a"
        lines.append(
            f"| {r['clip']} | {r['mode']} | {r['variant']} | {r['pixel_boost']} | {r['photos_per_slot']} | "
            f"{startup_s} | {total_s} | {disk_s} | {cost_s} | "
            f"{r['metrics']['trio_misrouted_frames']} | {astr} |"
        )
    text = "\n".join(lines) + "\n"
    (out_dir / "report.md").write_text(text, encoding="utf-8")
    return text


def _probe_frame_count(video_path: Path) -> Optional[int]:
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=nb_frames",
                "-of",
                "csv=p=0",
                str(video_path),
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
        val = res.stdout.strip()
        if res.returncode == 0 and val.isdigit():
            return int(val)
    except Exception:
        pass
    return None


def _audio_md5(video_path: Path) -> Optional[str]:
    try:
        res = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(video_path), "-map", "0:a:0", "-c:a", "copy", "-f", "md5", "-"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if res.returncode == 0 and "MD5=" in res.stdout:
            return res.stdout.strip().split("MD5=")[-1]
    except Exception:
        pass
    return None


def _resolve_sample_every(meta: dict[str, Any], override: Optional[int]) -> int:
    if override is not None and override >= 1:
        return override
    frames = int(meta.get("frame_count", 0) or 0)
    return 1 if frames <= 15 else 4


def _save_4up_sbs(before_mp4: Path, after_mp4: Path, out_png: Path, frame_count: int) -> None:
    """Save a 2x2 grid of side-by-side before/after frames at 4 timestamps."""
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    max_f = max(0, frame_count - 1)
    indices = sorted(set(int(round(max_f * frac)) for frac in (0.0, 0.33, 0.66, 1.0)))
    while len(indices) < 4:
        indices.append(indices[-1])

    cap_b = cv2.VideoCapture(str(before_mp4))
    cap_a = cv2.VideoCapture(str(after_mp4))
    tiles = []
    try:
        for fi in indices[:4]:
            cap_b.set(cv2.CAP_PROP_POS_FRAMES, fi)
            cap_a.set(cv2.CAP_PROP_POS_FRAMES, fi)
            ok_b, fb = cap_b.read()
            ok_a, fa = cap_a.read()
            if not (ok_b and ok_a):
                continue
            if fa.shape != fb.shape:
                fa = cv2.resize(fa, (fb.shape[1], fb.shape[0]))
            pair = np.hstack([fb, fa])
            # Downscale row width to 1280 for compact contact sheets
            tw = 1280
            th = max(1, int(round(pair.shape[0] * (tw / pair.shape[1]))))
            tiles.append(cv2.resize(pair, (tw, th)))
    finally:
        cap_b.release()
        cap_a.release()

    if len(tiles) >= 1:
        while len(tiles) < 4:
            tiles.append(tiles[-1])
        grid = np.vstack([np.hstack([tiles[0], tiles[1]]), np.hstack([tiles[2], tiles[3]])])
        out_png.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out_png), grid)


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _evaluate_clip(
    swapped_video: Path,
    source_photos: list[list[str]],
    meta: dict[str, Any],
    sample_every: int = 4,
) -> dict[str, Any]:
    """Compute ArcFace cosine (mean/p10), liveness drop, flicker, Trio routing."""
    import cv2  # type: ignore
    from insightface.app import FaceAnalysis  # type: ignore

    app = FaceAnalysis(
        name="buffalo_l", providers=["CUDAExecutionProvider", "CPUExecutionProvider"]
    )
    app.prepare(ctx_id=0, det_size=(640, 640))

    # User source embeddings (averaged per slot)
    user_embs: list[list[float]] = []
    for slot in source_photos:
        embs = []
        for p in slot:
            img = cv2.imread(p)
            faces = app.get(img) if img is not None else []
            if faces:
                faces.sort(key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]), reverse=True)
                embs.append(faces[0].normed_embedding.tolist())
        if not embs:
            user_embs.append([])
        else:
            dim = len(embs[0])
            avg = [sum(e[i] for e in embs) / len(embs) for i in range(dim)]
            norm = math.sqrt(sum(x * x for x in avg)) or 1.0
            user_embs.append([x / norm for x in avg])

    actors = meta["actors"][: len(source_photos)]
    tpl_embs = [a.get("embedding_norm", []) for a in actors]

    cap = cv2.VideoCapture(str(swapped_video))
    per_actor_sims: list[list[float]] = [[] for _ in actors]
    per_actor_orig_sims: list[list[float]] = [[] for _ in actors]
    per_actor_prev_emb: list[Optional[list[float]]] = [None for _ in actors]
    per_actor_flicker: list[list[float]] = [[] for _ in actors]
    trio_misrouted_frames = 0

    idx = 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if idx % sample_every == 0:
                faces = app.get(frame)
                for ai, actor in enumerate(actors):
                    if not faces or not user_embs[ai]:
                        continue
                    # Match nearest face to this actor's ref bbox center
                    ax = (actor["bbox"][0] + actor["bbox"][2]) * 0.5
                    ay = (actor["bbox"][1] + actor["bbox"][3]) * 0.5
                    best_f = min(
                        faces,
                        key=lambda f: ((f.bbox[0] + f.bbox[2]) * 0.5 - ax) ** 2
                        + ((f.bbox[1] + f.bbox[3]) * 0.5 - ay) ** 2,
                    )
                    emb = best_f.normed_embedding.tolist()
                    sim_self = _cosine(emb, user_embs[ai])
                    per_actor_sims[ai].append(sim_self)
                    if tpl_embs[ai]:
                        per_actor_orig_sims[ai].append(_cosine(emb, tpl_embs[ai]))
                    prev = per_actor_prev_emb[ai]
                    if prev is not None:
                        per_actor_flicker[ai].append(1.0 - _cosine(emb, prev))
                    per_actor_prev_emb[ai] = emb
                    if len(actors) == 3:
                        for j, other in enumerate(user_embs):
                            if j != ai and other and _cosine(emb, other) > sim_self:
                                trio_misrouted_frames += 1
            idx += 1
    finally:
        cap.release()

    actor_reports = []
    for ai, actor in enumerate(actors):
        sims = sorted(per_actor_sims[ai])
        p10 = sims[max(0, int(len(sims) * 0.1))] if sims else 0.0
        mean_sim = statistics.fmean(sims) if sims else 0.0
        orig_mean = statistics.fmean(per_actor_orig_sims[ai]) if per_actor_orig_sims[ai] else 0.0
        flicker = statistics.fmean(per_actor_flicker[ai]) if per_actor_flicker[ai] else 0.0
        actor_reports.append(
            {
                "actor_id": actor["actor_id"],
                "arcface_mean": round(mean_sim, 4),
                "arcface_p10": round(p10, 4),
                "orig_actor_sim_mean": round(orig_mean, 4),
                "swap_liveness_drop": round(1.0 - orig_mean, 4),
                "flicker_mean": round(flicker, 4),
            }
        )

    return {
        "actors": actor_reports,
        "trio_misrouted_frames": trio_misrouted_frames,
    }


def _save_side_by_side(before_mp4: Path, after_mp4: Path, out_png: Path, frame_idx: int) -> None:
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    cap_b = cv2.VideoCapture(str(before_mp4))
    cap_a = cv2.VideoCapture(str(after_mp4))
    try:
        cap_b.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        cap_a.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        ok_b, fb = cap_b.read()
        ok_a, fa = cap_a.read()
        if ok_b and ok_a:
            if fa.shape != fb.shape:
                fa = cv2.resize(fa, (fb.shape[1], fb.shape[0]))
            out_png.parent.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(out_png), np.hstack([fb, fa]))
    finally:
        cap_b.release()
        cap_a.release()


def _check_preconditions(manifest: dict[str, Any], smoke: bool) -> list[str]:
    """Return missing input checklist items so failures exit cleanly before GPU spend."""
    missing: list[str] = []
    clips = manifest.get("clips", [])
    if not clips:
        missing.append("manifest.clips is empty")
        return missing
    targets = [clips[0]] if smoke else clips
    for clip in targets:
        cid = clip.get("id", "<unnamed>")
        tpl_p = clip.get("template")
        meta_p = clip.get("metadata")
        if not tpl_p or not Path(tpl_p).exists():
            missing.append(f"[{cid}] missing template: {tpl_p}")
        if not meta_p or not Path(meta_p).exists():
            missing.append(f"[{cid}] missing metadata: {meta_p}")
        elif tpl_p and Path(tpl_p).exists():
            meta = json.loads(Path(meta_p).read_text(encoding="utf-8-sig"))
            meta_dir = Path(meta_p).parent
            actual_frames = _probe_frame_count(Path(tpl_p))
            meta_frames = int(meta.get("frame_count", -1))
            if actual_frames is not None and meta_frames != actual_frames:
                missing.append(
                    f"[{cid}] metadata frame_count ({meta_frames}) != template frame_count ({actual_frames})"
                )
            for actor in meta.get("actors", []):
                mrel = actor.get("mask_video_path")
                if not mrel:
                    missing.append(f"[{cid}] {actor.get('actor_id')} missing mask_video_path in metadata")
                    continue
                mp = Path(mrel)
                if not mp.is_absolute():
                    mp = meta_dir / mp
                if not mp.exists():
                    missing.append(f"[{cid}] missing mask video: {mp}")
        for si, slot in enumerate(clip.get("photos", [])):
            for pp in slot:
                if not Path(pp).exists():
                    missing.append(f"[{cid}] missing source photo slot {si + 1}: {pp}")
        for pp in clip.get("profile_2photo_extra", []):
            if not Path(pp).exists():
                missing.append(f"[{cid}] missing profile_2photo_extra: {pp}")
    return missing


def _run_smoke(
    manifest: dict[str, Any],
    out_dir: Path,
    execution_provider: str = "cuda",
    sample_every_override: Optional[int] = None,
) -> int:
    """Phase A: compare (a) mask_first blackout, (b) mask_crop, (c) unmasked_one."""
    clip = manifest["clips"][0]
    gpu_hr = float(manifest.get("gpu_hourly_usd", 0.34))
    meta = json.loads(Path(clip["metadata"]).read_text(encoding="utf-8-sig"))
    ref_frame = int(meta["actors"][0]["ref_frame"])
    sample_every = _resolve_sample_every(meta, sample_every_override)
    tpl_audio_md5 = _audio_md5(Path(clip["template"]))
    out_dir.mkdir(parents=True, exist_ok=True)

    rows = []
    for label, mode in (
        ("a_blackout", "mask_first"),
        ("b_crop", "mask_crop"),
        ("c_unmasked", "unmasked_one"),
    ):
        out_mp4 = out_dir / f"smoke_{label}.mp4"
        res = swap(
            clip["template"],
            clip["photos"],
            clip["metadata"],
            out_mp4,
            mode=mode,  # type: ignore[arg-type]
            variant="hyperswap_1c_256",
            pixel_boost="512x512",
            execution_provider=execution_provider,
        )
        _save_side_by_side(Path(clip["template"]), out_mp4, out_dir / f"smoke_{label}_sbs.png", ref_frame)
        _save_4up_sbs(Path(clip["template"]), out_mp4, out_dir / f"smoke_{label}_4up.png", int(meta.get("frame_count", 1)))
        metrics = _evaluate_clip(out_mp4, clip["photos"], meta, sample_every=sample_every)
        out_audio_md5 = _audio_md5(out_mp4)
        rows.append(
            {
                "variant_label": label,
                "mode": mode,
                "execution_provider": execution_provider,
                "startup_ms": res.startup_ms,
                "per_actor_ms": res.per_actor_ms,
                "total_ms": res.total_ms,
                "peak_disk_mb": round(res.peak_disk_bytes / (1024 * 1024), 1),
                "peak_vram_mb": res.peak_vram_mb,
                "cost_usd": round((res.total_ms / 1000.0) * (gpu_hr / 3600.0), 4),
                "audio_md5_match": (tpl_audio_md5 is not None and out_audio_md5 == tpl_audio_md5),
                "metrics": metrics,
            }
        )
    (out_dir / "smoke_summary.json").write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(rows, indent=2))
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Run FaceFusion 3.7.1 swap bake-off.")
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--smoke", action="store_true", help="Phase A: run Solo variants a/b/c only")
    parser.add_argument("--provider", default="cuda", choices=["cuda", "cpu"], help="ONNX execution provider")
    parser.add_argument(
        "--sample-every",
        type=int,
        default=None,
        help="Frame stride for ArcFace eval (default: 1 for <=15 frames, 4 otherwise)",
    )
    args = parser.parse_args(argv)

    if not args.manifest.exists():
        print(f"PRECONDITION FAILED: manifest not found: {args.manifest}", file=sys.stderr)
        return 2
    manifest = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
    missing = _check_preconditions(manifest, smoke=args.smoke)
    if missing:
        print("PRECONDITION CHECK FAILED — missing inputs:", file=sys.stderr)
        for item in missing:
            print(f"  [ ] {item}", file=sys.stderr)
        return 2
    if args.smoke:
        return _run_smoke(manifest, args.out, execution_provider=args.provider, sample_every_override=args.sample_every)
    gpu_hr = float(manifest.get("gpu_hourly_usd", 0.34))
    args.out.mkdir(parents=True, exist_ok=True)
    rows: list[dict[str, Any]] = []

    for clip in manifest["clips"]:
        meta = json.loads(Path(clip["metadata"]).read_text(encoding="utf-8-sig"))
        sample_every = _resolve_sample_every(meta, args.sample_every)
        frame_count = int(meta.get("frame_count", 1))
        tpl_audio_md5 = _audio_md5(Path(clip["template"]))
        kind = clip["kind"]
        if kind == "solo":
            modes = ["mask_first", "mask_crop", "unmasked_one", "embedding_ref"]
        elif kind == "duo":
            modes = ["mask_first", "mask_crop"]
        elif kind == "trio":
            modes = ["mask_first", "embedding_ref"]
        else:
            modes = ["mask_first"]

        for mode in modes:
            variants = VARIANTS if (kind == "solo" and mode == "mask_first") else ["hyperswap_1c_256"]
            for variant in variants:
                out_mp4 = args.out / f"{clip['id']}_{mode}_{variant}.mp4"
                try:
                    res = swap(
                        clip["template"],
                        clip["photos"],
                        clip["metadata"],
                        out_mp4,
                        mode=mode,  # type: ignore[arg-type]
                        variant=variant,
                        pixel_boost="512x512",
                        execution_provider=args.provider,
                    )
                    _save_4up_sbs(Path(clip["template"]), out_mp4, args.out / f"{clip['id']}_{mode}_{variant}_4up.png", frame_count)
                    metrics = _evaluate_clip(out_mp4, clip["photos"], meta, sample_every=sample_every)
                    out_audio_md5 = _audio_md5(out_mp4)
                    cost = (res.total_ms / 1000.0) * (gpu_hr / 3600.0)
                    rows.append(
                        {
                            "clip": clip["id"],
                            "kind": kind,
                            "mode": mode,
                            "variant": variant,
                            "pixel_boost": "512x512",
                            "photos_per_slot": 1,
                            "execution_provider": args.provider,
                            "startup_ms": res.startup_ms,
                            "per_actor_ms": res.per_actor_ms,
                            "total_ms": res.total_ms,
                            "peak_disk_mb": round(res.peak_disk_bytes / (1024 * 1024), 1),
                            "peak_vram_mb": res.peak_vram_mb,
                            "cost_usd": round(cost, 4),
                            "audio_md5_match": (tpl_audio_md5 is not None and out_audio_md5 == tpl_audio_md5),
                            "metrics": metrics,
                        }
                    )
                except Exception as exc:
                    rows.append(
                        {
                            "clip": clip["id"],
                            "kind": kind,
                            "mode": mode,
                            "variant": variant,
                            "pixel_boost": "512x512",
                            "photos_per_slot": 1,
                            "error": f"{type(exc).__name__}: {str(exc)[:300]}",
                        }
                    )
                _write_summary(args.out, rows)

        # Extra matrix checks: pixel_boost 1024 (Solo) & 2-photo avg (profile Solo)
        if kind == "solo" and clip.get("test_1024", True):
            out_1024 = args.out / f"{clip['id']}_1024_hyperswap_1c.mp4"
            try:
                res = swap(
                    clip["template"],
                    clip["photos"],
                    clip["metadata"],
                    out_1024,
                    mode="mask_first",
                    variant="hyperswap_1c_256",
                    pixel_boost="1024x1024",
                    execution_provider=args.provider,
                )
                _save_4up_sbs(Path(clip["template"]), out_1024, args.out / f"{clip['id']}_1024_hyperswap_1c_4up.png", frame_count)
                metrics = _evaluate_clip(out_1024, clip["photos"], meta, sample_every=sample_every)
                rows.append(
                    {
                        "clip": clip["id"],
                        "kind": kind,
                        "mode": "mask_first",
                        "variant": "hyperswap_1c_256",
                        "pixel_boost": "1024x1024",
                        "photos_per_slot": 1,
                        "execution_provider": args.provider,
                        "startup_ms": res.startup_ms,
                        "per_actor_ms": res.per_actor_ms,
                        "total_ms": res.total_ms,
                        "peak_disk_mb": round(res.peak_disk_bytes / (1024 * 1024), 1),
                        "peak_vram_mb": res.peak_vram_mb,
                        "cost_usd": round((res.total_ms / 1000.0) * (gpu_hr / 3600.0), 4),
                        "audio_md5_match": (tpl_audio_md5 is not None and _audio_md5(out_1024) == tpl_audio_md5),
                        "metrics": metrics,
                    }
                )
            except Exception as exc:
                rows.append(
                    {
                        "clip": clip["id"],
                        "kind": kind,
                        "mode": "mask_first",
                        "variant": "hyperswap_1c_256",
                        "pixel_boost": "1024x1024",
                        "photos_per_slot": 1,
                        "error": f"{type(exc).__name__}: {str(exc)[:300]}",
                    }
                )
            _write_summary(args.out, rows)
        if clip.get("profile_2photo_extra"):
            photos2 = [clip["photos"][0] + clip["profile_2photo_extra"]]
            out_2p = args.out / f"{clip['id']}_2photo_hyperswap_1c.mp4"
            try:
                res = swap(
                    clip["template"],
                    photos2,
                    clip["metadata"],
                    out_2p,
                    mode="mask_first",
                    variant="hyperswap_1c_256",
                    pixel_boost="512x512",
                    execution_provider=args.provider,
                )
                _save_4up_sbs(Path(clip["template"]), out_2p, args.out / f"{clip['id']}_2photo_hyperswap_1c_4up.png", frame_count)
                metrics = _evaluate_clip(out_2p, photos2, meta, sample_every=sample_every)
                rows.append(
                    {
                        "clip": clip["id"],
                        "kind": kind,
                        "mode": "mask_first",
                        "variant": "hyperswap_1c_256",
                        "pixel_boost": "512x512",
                        "photos_per_slot": 2,
                        "execution_provider": args.provider,
                        "startup_ms": res.startup_ms,
                        "per_actor_ms": res.per_actor_ms,
                        "total_ms": res.total_ms,
                        "peak_disk_mb": round(res.peak_disk_bytes / (1024 * 1024), 1),
                        "peak_vram_mb": res.peak_vram_mb,
                        "cost_usd": round((res.total_ms / 1000.0) * (gpu_hr / 3600.0), 4),
                        "audio_md5_match": (tpl_audio_md5 is not None and _audio_md5(out_2p) == tpl_audio_md5),
                        "metrics": metrics,
                    }
                )
            except Exception as exc:
                rows.append(
                    {
                        "clip": clip["id"],
                        "kind": kind,
                        "mode": "mask_first",
                        "variant": "hyperswap_1c_256",
                        "pixel_boost": "512x512",
                        "photos_per_slot": 2,
                        "error": f"{type(exc).__name__}: {str(exc)[:300]}",
                    }
                )
            _write_summary(args.out, rows)

    _write_summary(args.out, rows)
    print(_write_report(args.out, rows), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
