"""Peach Studio — Mode 1 Template Authoring Script.

Given a pre-rendered template MP4 and expected actor count (1, 2, or 3):
  1. Probes video metadata (width, height, fps, frame_count).
  2. Extracts frames losslessly (or reads via OpenCV) and detects faces on
     sampled frames using InsightFace (buffalo_l).
  3. Tracks/clusters detections into K actor slots using spatial IoU +
     ArcFace cosine similarity.
  4. Selects the best reference frame per actor (maximizing det_score * area *
     frontalness, penalizing actor overlap).
  5. Checks authoring quality rules (face size >= 128px, actor separation,
     extreme pose/turn-away, > 8s / 15s tracking drift warnings).
  6. Optionally emits per-actor grayscale mask videos (feathered white-on-black)
     for mask-first Trio/Duo compositing.

Usage:
  python scripts/template-author.py \\
    --video templates/trio_01.mp4 \\
    --actors 3 \\
    --out templates/trio_01 \\
    --emit-masks
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Optional


MIN_FACE_SIZE_PX = 128
MIN_SEPARATION_IOU = 0.05
SAMPLE_EVERY_N_FRAMES = 4
DEFAULT_REF_FACE_DISTANCE = 0.3
DEFAULT_HYPERSWAP_VARIANT = "hyperswap_1c_256"
DEFAULT_MASK_SCALE = 1.75  # 1.5-2.0x bbox so FaceFusion detector/landmarker never clips


@dataclass
class Detection:
    frame_idx: int
    bbox: list[float]  # [x1, y1, x2, y2]
    score: float
    yaw_proxy: float  # 0.0 = frontal, higher = turned away
    gender_guess: str
    embedding: list[float]
    ref_pos: int  # left-to-right index within frame (0-based)

    @property
    def width(self) -> float:
        return max(0.0, self.bbox[2] - self.bbox[0])

    @property
    def height(self) -> float:
        return max(0.0, self.bbox[3] - self.bbox[1])

    @property
    def min_side(self) -> float:
        return min(self.width, self.height)

    @property
    def area(self) -> float:
        return self.width * self.height


@dataclass
class ActorSlot:
    actor_id: str
    ref_frame: int
    ref_pos: int
    bbox: list[int]
    face_size_px: int
    gender_guess: str
    best_hyperswap_variant: str = DEFAULT_HYPERSWAP_VARIANT
    ref_face_distance: float = DEFAULT_REF_FACE_DISTANCE
    mask_video_path: Optional[str] = None
    mask_scale: float = DEFAULT_MASK_SCALE
    z_order: int = 0  # ascending composite order: higher renders on top on overlap
    embedding_norm: list[float] = field(default_factory=list)


@dataclass
class TemplateMetadata:
    template_path: str
    width: int
    height: int
    fps: float
    frame_count: int
    duration_seconds: float
    actor_count: int
    authoring_warnings: list[str]
    actors: list[ActorSlot]


def _bbox_iou(a: list[float], b: list[float]) -> float:
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0.0 else 0.0


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


def _norm_vec(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v))
    if n == 0.0:
        return v
    return [round(x / n, 6) for x in v]


def _mean_vec(vecs: list[list[float]]) -> list[float]:
    if not vecs:
        return []
    dim = len(vecs[0])
    out = [0.0] * dim
    for v in vecs:
        for i, val in enumerate(v):
            out[i] += val
    return _norm_vec([x / len(vecs) for x in out])


def _probe_video(video_path: Path) -> tuple[int, int, float, int]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate,nb_frames,duration",
        "-of",
        "json",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    stream = json.loads(res.stdout)["streams"][0]
    w = int(stream["width"])
    h = int(stream["height"])
    num, den = stream["r_frame_rate"].split("/")
    fps = float(num) / float(den) if float(den) else 24.0
    if stream.get("nb_frames") and str(stream["nb_frames"]).isdigit():
        frames = int(stream["nb_frames"])
    else:
        frames = int(round(float(stream.get("duration", 0.0)) * fps))
    return w, h, fps, frames


def _estimate_yaw_proxy(kps: Any) -> float:
    """Simple landmark asymmetry proxy: 0.0 = frontal, >0.35 = turned."""
    if kps is None or len(kps) < 3:
        return 0.5
    left_eye, right_eye, nose = kps[0], kps[1], kps[2]
    eye_dist = abs(float(right_eye[0]) - float(left_eye[0]))
    if eye_dist < 1e-3:
        return 1.0
    eye_mid_x = (float(left_eye[0]) + float(right_eye[0])) * 0.5
    return min(1.0, abs(float(nose[0]) - eye_mid_x) / (eye_dist * 0.5))


def _load_face_app() -> Any:
    try:
        from insightface.app import FaceAnalysis  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "insightface is required for template authoring. "
            "Install on the GPU worker: pip install insightface onnxruntime-gpu opencv-python-headless"
        ) from exc

    app = FaceAnalysis(
        name="buffalo_l",
        providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
    )
    app.prepare(ctx_id=0, det_size=(640, 640))
    return app


def _detect_video_faces(
    video_path: Path, sample_every: int = SAMPLE_EVERY_N_FRAMES
) -> tuple[dict[int, list[Detection]], int]:
    import cv2  # type: ignore

    app = _load_face_app()
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open video: {video_path}")

    by_frame: dict[int, list[Detection]] = {}
    idx = 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if idx % sample_every == 0:
                raw_faces = app.get(frame)
                dets: list[Detection] = []
                for f in raw_faces:
                    bbox = [float(v) for v in f.bbox.tolist()]
                    gender_raw = getattr(f, "gender", None)
                    gender = "male" if gender_raw == 1 else "female" if gender_raw == 0 else "unknown"
                    emb = f.normed_embedding.tolist() if getattr(f, "normed_embedding", None) is not None else []
                    yaw = _estimate_yaw_proxy(getattr(f, "kps", None))
                    dets.append(
                        Detection(
                            frame_idx=idx,
                            bbox=bbox,
                            score=float(getattr(f, "det_score", 0.0)),
                            yaw_proxy=yaw,
                            gender_guess=gender,
                            embedding=emb,
                            ref_pos=0,
                        )
                    )
                # Assign left-to-right ordering matching FaceFusion's left-right selector
                dets.sort(key=lambda d: (d.bbox[0] + d.bbox[2]) * 0.5)
                for pos, d in enumerate(dets):
                    d.ref_pos = pos
                by_frame[idx] = dets
            idx += 1
    finally:
        cap.release()

    return by_frame, idx


def _cluster_tracks(
    by_frame: dict[int, list[Detection]], actor_count: int
) -> list[list[Detection]]:
    """Assign detections into persistent actor tracks via embedding + IoU."""
    tracks: list[list[Detection]] = []
    centroids: list[list[float]] = []

    for frame_idx in sorted(by_frame):
        dets = by_frame[frame_idx]
        used_tracks: set[int] = set()
        for det in dets:
            best_tid = -1
            best_score = 0.0
            for tid, track in enumerate(tracks):
                if tid in used_tracks:
                    continue
                sim = _cosine(det.embedding, centroids[tid]) if det.embedding and centroids[tid] else 0.0
                iou = _bbox_iou(det.bbox, track[-1].bbox)
                combined = 0.65 * max(0.0, sim) + 0.35 * iou
                if combined > best_score and (sim >= 0.32 or iou >= 0.25):
                    best_score = combined
                    best_tid = tid
            if best_tid >= 0:
                tracks[best_tid].append(det)
                used_tracks.add(best_tid)
                embs = [d.embedding for d in tracks[best_tid][-12:] if d.embedding]
                if embs:
                    centroids[best_tid] = _mean_vec(embs)
            else:
                tracks.append([det])
                used_tracks.add(len(tracks) - 1)
                centroids.append(det.embedding)

    # Keep the K longest / highest-confidence tracks
    tracks.sort(key=lambda t: (len(t), sum(d.score for d in t)), reverse=True)
    selected = tracks[:actor_count]
    # Canonical left-to-right ordering by median center-x
    selected.sort(
        key=lambda t: sorted((d.bbox[0] + d.bbox[2]) * 0.5 for d in t)[len(t) // 2]
    )
    return selected


def _pick_best_ref(
    track: list[Detection], by_frame: dict[int, list[Detection]]
) -> Detection:
    def _quality(d: Detection) -> float:
        peers = by_frame.get(d.frame_idx, [])
        max_iou = max(
            (_bbox_iou(d.bbox, p.bbox) for p in peers if p is not d),
            default=0.0,
        )
        overlap_penalty = max(0.1, 1.0 - max_iou)
        frontal_bonus = max(0.2, 1.0 - d.yaw_proxy)
        return d.score * math.sqrt(max(1.0, d.area)) * frontal_bonus * overlap_penalty

    return max(track, key=_quality)


def _interpolate_bbox(
    frame_idx: int, track: list[Detection]
) -> Optional[list[float]]:
    if not track:
        return None
    if frame_idx <= track[0].frame_idx:
        return track[0].bbox
    if frame_idx >= track[-1].frame_idx:
        return track[-1].bbox
    for i in range(len(track) - 1):
        a, b = track[i], track[i + 1]
        if a.frame_idx <= frame_idx <= b.frame_idx:
            span = max(1, b.frame_idx - a.frame_idx)
            t = (frame_idx - a.frame_idx) / span
            return [a.bbox[k] + (b.bbox[k] - a.bbox[k]) * t for k in range(4)]
    return None


def _emit_actor_mask_video(
    out_path: Path,
    width: int,
    height: int,
    fps: float,
    frame_count: int,
    track: list[Detection],
    mask_scale: float = DEFAULT_MASK_SCALE,
) -> None:
    """Write a soft white-on-black grayscale mask video for one actor track.

    `mask_scale` sets total ellipse diameter relative to the face bbox (1.75x
    default, inside the 1.5-2.0x band required so FaceFusion's detector and
    landmarker do not clip on masked frames). For heavy Trio overlap, replace
    with a SAM2 segmentation mask video of identical dimensions/frame count.
    """
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="peach_mask_"))
    try:
        for idx in range(frame_count):
            mask = np.zeros((height, width), dtype=np.uint8)
            bbox = _interpolate_bbox(idx, track)
            if bbox is not None:
                x1, y1, x2, y2 = bbox
                bw = x2 - x1
                bh = y2 - y1
                cx = int(round((x1 + x2) * 0.5))
                cy = int(round((y1 + y2) * 0.5))
                rx = max(24, int(round(bw * 0.5 * mask_scale)))
                ry = max(24, int(round(bh * 0.5 * mask_scale)))
                cv2.ellipse(mask, (cx, cy), (rx, ry), 0, 0, 360, 255, -1)
                ksize = max(5, (min(rx, ry) // 3) | 1)
                mask = cv2.GaussianBlur(mask, (ksize, ksize), 0)
            cv2.imwrite(str(tmp_dir / f"{idx:06d}.png"), mask)

        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-framerate",
                f"{fps:.6f}",
                "-i",
                str(tmp_dir / "%06d.png"),
                "-c:v",
                "libx264",
                "-crf",
                "10",
                "-pix_fmt",
                "gray",
                "-movflags",
                "+faststart",
                str(out_path),
            ],
            check=True,
            capture_output=True,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def author_template(
    video_path: Path,
    actor_count: int,
    out_dir: Path,
    *,
    emit_masks: bool = False,
    sample_every: int = SAMPLE_EVERY_N_FRAMES,
) -> TemplateMetadata:
    if actor_count not in (1, 2, 3):
        raise ValueError(f"actor_count must be 1, 2, or 3 (got {actor_count})")

    w, h, fps, probed_frames = _probe_video(video_path)
    by_frame, read_frames = _detect_video_faces(video_path, sample_every=sample_every)
    frame_count = read_frames or probed_frames
    duration = frame_count / fps if fps > 0 else 0.0

    warnings: list[str] = []
    if duration > 10.0 and actor_count == 3:
        warnings.append(
            f"Trio template is {duration:.1f}s (>8s recommended Beta limit); verify tracking drift across entire clip."
        )

    tracks = _cluster_tracks(by_frame, actor_count)
    if len(tracks) < actor_count:
        warnings.append(
            f"Expected {actor_count} actors but only tracked {len(tracks)} distinct face cluster(s)."
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    actors: list[ActorSlot] = []
    for i, track in enumerate(tracks, start=1):
        best = _pick_best_ref(track, by_frame)
        if best.min_side < MIN_FACE_SIZE_PX:
            warnings.append(
                f"actor_{i}: best face size is {best.min_side:.0f}px (< {MIN_FACE_SIZE_PX}px minimum)."
            )
        if best.yaw_proxy > 0.35:
            warnings.append(
                f"actor_{i}: reference frame {best.frame_idx} is strongly turned (yaw_proxy={best.yaw_proxy:.2f})."
            )
        peers = [p for p in by_frame.get(best.frame_idx, []) if p is not best]
        if any(_bbox_iou(best.bbox, p.bbox) > MIN_SEPARATION_IOU for p in peers):
            warnings.append(
                f"actor_{i}: faces overlap on reference frame {best.frame_idx}; generate SAM2 mask video."
            )

        mask_rel: Optional[str] = None
        if emit_masks:
            mask_rel = f"masks/actor_{i}.mp4"
            _emit_actor_mask_video(
                out_dir / mask_rel, w, h, fps, frame_count, track
            )

        clamped_bbox = [
            max(0, min(w, int(round(best.bbox[0])))),
            max(0, min(h, int(round(best.bbox[1])))),
            max(0, min(w, int(round(best.bbox[2])))),
            max(0, min(h, int(round(best.bbox[3])))),
        ]
        clamped_min_side = min(clamped_bbox[2] - clamped_bbox[0], clamped_bbox[3] - clamped_bbox[1])

        actors.append(
            ActorSlot(
                actor_id=f"actor_{i}",
                ref_frame=best.frame_idx,
                ref_pos=best.ref_pos,
                bbox=clamped_bbox,
                face_size_px=int(clamped_min_side),
                gender_guess=best.gender_guess,
                best_hyperswap_variant=DEFAULT_HYPERSWAP_VARIANT,
                ref_face_distance=DEFAULT_REF_FACE_DISTANCE,
                mask_video_path=mask_rel,
                mask_scale=DEFAULT_MASK_SCALE,
                z_order=0,
                embedding_norm=_norm_vec(best.embedding) if best.embedding else [],
            )
        )

    # Deterministic composite order: smaller/background faces first, larger/foreground faces last
    for z, actor in enumerate(sorted(actors, key=lambda a: a.face_size_px)):
        actor.z_order = z

    meta = TemplateMetadata(
        template_path=str(video_path),
        width=w,
        height=h,
        fps=round(fps, 4),
        frame_count=frame_count,
        duration_seconds=round(duration, 3),
        actor_count=actor_count,
        authoring_warnings=warnings,
        actors=actors,
    )
    meta_path = out_dir / "metadata.json"
    meta_path.write_text(json.dumps(asdict(meta), indent=2) + "\n", encoding="utf-8")
    return meta


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Author Peach Studio Mode 1 template metadata.")
    parser.add_argument("--video", required=True, type=Path, help="Template MP4 path")
    parser.add_argument("--actors", required=True, type=int, choices=[1, 2, 3], help="Number of actors")
    parser.add_argument("--out", required=True, type=Path, help="Output directory for metadata.json (+ masks/)")
    parser.add_argument("--emit-masks", action="store_true", help="Write per-actor grayscale mask videos")
    parser.add_argument("--sample-every", type=int, default=SAMPLE_EVERY_N_FRAMES, help="Frame sampling stride")
    args = parser.parse_args(argv)

    meta = author_template(
        args.video,
        args.actors,
        args.out,
        emit_masks=args.emit_masks,
        sample_every=args.sample_every,
    )
    print(json.dumps(asdict(meta), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
