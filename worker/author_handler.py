"""RunPod GPU worker helper for Gate 2 fast template authoring & mask generation."""

from __future__ import annotations

import importlib.util
import json
import statistics
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Callable, Optional
from urllib import request as url_request


DURATION_FRAMES = {"4s": 97, "5s": 121, "8s": 193}
HAZE_CONTRAST_RATIO = 0.60


def _load_template_author_module() -> Any:
    root = Path(__file__).resolve().parent.parent
    script_path = root / "scripts" / "template-author.py"
    spec = importlib.util.spec_from_file_location("template_author", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load template author script at {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["template_author"] = module
    spec.loader.exec_module(module)
    return module


def _default_download(url: str, dest: Path) -> int:
    with url_request.urlopen(url, timeout=120) as resp:
        data = resp.read()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return len(data)


def _default_upload(url: str, src: Path, content_type: str) -> int:
    data = src.read_bytes()
    req = url_request.Request(
        url,
        data=data,
        method="PUT",
        headers={"Content-Type": content_type, "Content-Length": str(len(data))},
    )
    with url_request.urlopen(req, timeout=120) as resp:
        if resp.status >= 300:
            raise RuntimeError(f"PUT upload failed with status {resp.status} for {src.name}")
    return len(data)


def _normalize_clip(raw_video: Path, norm_video: Path, target_frames: int) -> None:
    """Normalize arbitrary MP4 cleanly to 720x1280 @ 24fps with exact frame count."""
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-i", str(raw_video),
        "-vf", "fps=24,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280",
        "-t", f"{target_frames / 24.0:.6f}",
        "-frames:v", str(target_frames),
        "-an",
        "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        str(norm_video),
    ]
    subprocess.run(cmd, check=True)


def _check_haze_contrast(video_path: Path) -> tuple[bool, float]:
    """Check frame contrast ratio against max(median, frame0) matching scripts/template-qa.py."""
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return False, 0.0
    contrasts: list[float] = []
    try:
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            contrasts.append(float(np.std(gray)))
    finally:
        cap.release()
    if not contrasts:
        return False, 0.0
    baseline = max(statistics.median(contrasts), contrasts[0])
    min_ratio = min(contrasts) / baseline if baseline > 0 else 1.0
    return min_ratio < HAZE_CONTRAST_RATIO, round(min_ratio, 4)


def _extract_poster(video_path: Path, poster_path: Path) -> None:
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(video_path), "-frames:v", "1", "-q:v", "2", str(poster_path)],
        check=True,
    )


def _extract_audio(video_path: Path, audio_path: Path) -> bool:
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(video_path)],
        capture_output=True,
        text=True,
    )
    if "audio" not in (probe.stdout or ""):
        return False
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(video_path), "-vn", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(audio_path)],
        check=True,
    )
    return audio_path.is_file() and audio_path.stat().st_size > 0


def handle_author_job(
    job: dict[str, Any],
    *,
    author_fn: Optional[Callable[..., Any]] = None,
    downloader: Optional[Callable[[str, Path], int]] = None,
    uploader: Optional[Callable[[str, Path, str], int]] = None,
) -> dict[str, Any]:
    """
    Runs Gate 2 template normalization & authoring on the GPU worker for an uploaded clip.

    Expected job['input']:
      - templateSlug: str
      - actorCount: 1 | 2 | 3
      - templateVideoUrl: str (presigned GET)
      - metadataPutUrl: str (presigned PUT for metadata.json)
      - maskPutUrls: list[str] (presigned PUTs for masks/actor_N.mp4)
      - normalizeDuration: '4s' | '5s' | '8s' (optional FFmpeg normalization + PUT)
      - normalizedVideoPutUrl: str (optional presigned PUT for normalized video.mp4)
      - posterPutUrl: str (optional presigned PUT for poster.jpg)
      - audioPutUrl: str (optional presigned PUT for audio.mp4)
      - maxYawDegrees: int (optional override; else estimated cleanly)
      - emitMasks: bool (default True)
      - sampleEvery: int (default 4)
    """
    t0 = time.perf_counter()
    inp = job.get("input") or {}
    slug = str(inp.get("templateSlug") or "").strip()
    if not slug:
        return {"status": "failed", "error": "templateSlug is required"}

    actor_count = int(inp.get("actorCount") or 1)
    if actor_count not in (1, 2, 3):
        return {"status": "failed", "error": f"actorCount must be 1, 2, or 3 (got {actor_count})"}

    video_url = str(inp.get("templateVideoUrl") or "").strip()
    metadata_put_url = str(inp.get("metadataPutUrl") or "").strip()
    mask_put_urls = list(inp.get("maskPutUrls") or [])
    emit_masks = bool(inp.get("emitMasks", True))
    sample_every = max(1, int(inp.get("sampleEvery") or 4))
    norm_dur = str(inp.get("normalizeDuration") or "").strip()
    norm_video_put_url = str(inp.get("normalizedVideoPutUrl") or "").strip()
    poster_put_url = str(inp.get("posterPutUrl") or "").strip()
    audio_put_url = str(inp.get("audioPutUrl") or "").strip()

    if not video_url or not metadata_put_url:
        return {"status": "failed", "error": "templateVideoUrl and metadataPutUrl are required"}
    if emit_masks and len(mask_put_urls) != actor_count:
        return {
            "status": "failed",
            "error": f"Expected {actor_count} maskPutUrls when emitMasks=True, got {len(mask_put_urls)}",
        }
    if norm_dur and norm_dur not in DURATION_FRAMES:
        return {"status": "failed", "error": f"Invalid normalizeDuration: {norm_dur}"}

    dl = downloader or _default_download
    ul = uploader or _default_upload
    is_custom_author = author_fn is not None
    if author_fn is None:
        mod = _load_template_author_module()
        author_fn = mod.author_template

    with tempfile.TemporaryDirectory(prefix=f"author-{slug}-") as tmp:
        work = Path(tmp)
        raw_video_path = work / "raw_video.mp4"
        video_path = work / "video.mp4"
        out_dir = work / "out"
        dl(video_url, raw_video_path)

        if norm_dur and not is_custom_author:
            _normalize_clip(raw_video_path, video_path, DURATION_FRAMES[norm_dur])
        else:
            video_path = raw_video_path

        meta = author_fn(
            video_path,
            actor_count,
            out_dir,
            emit_masks=emit_masks,
            sample_every=sample_every,
        )
        meta_dict = meta if isinstance(meta, dict) else asdict(meta)
        meta_path = out_dir / "metadata.json"

        haze_flag, min_contrast_ratio = (False, 1.0) if is_custom_author else _check_haze_contrast(video_path)
        warnings_list = list(meta_dict.get("authoring_warnings") or [])
        if not meta_dict.get("shot_rules"):
            max_yaw = int(inp.get("maxYawDegrees") or 30)
            meta_dict["shot_rules"] = {
                "maxYawDegrees": max(0, min(45, max_yaw)),
                "slowHeadMotion": True,
                "facesVisible": True,
                "handsClear": True,
            }
        if not meta_dict.get("acceptance"):
            if haze_flag:
                meta_dict["acceptance"] = {
                    "status": "fail_haze",
                    "reason": f"Contrast dropped to {min_contrast_ratio:.4f} (<{HAZE_CONTRAST_RATIO})",
                }
            elif warnings_list:
                meta_dict["acceptance"] = {
                    "status": "needs_review",
                    "reason": "; ".join(warnings_list),
                }
            else:
                meta_dict["acceptance"] = {"status": "pass"}

        out_dir.mkdir(parents=True, exist_ok=True)
        meta_path.write_text(json.dumps(meta_dict, indent=2) + "\n", encoding="utf-8")

        meta_bytes = ul(metadata_put_url, meta_path, "application/json")
        mask_bytes: list[int] = []
        if emit_masks:
            for idx, put_url in enumerate(mask_put_urls, start=1):
                mask_file = out_dir / "masks" / f"actor_{idx}.mp4"
                if not mask_file.exists():
                    return {"status": "failed", "error": f"Missing generated mask file: {mask_file.name}"}
                mask_bytes.append(ul(put_url, mask_file, "video/mp4"))

        extra_bytes: dict[str, int] = {}
        if norm_video_put_url and video_path.exists():
            extra_bytes["video"] = ul(norm_video_put_url, video_path, "video/mp4")
        if poster_put_url:
            poster_path = work / "poster.jpg"
            _extract_poster(video_path, poster_path)
            extra_bytes["poster"] = ul(poster_put_url, poster_path, "image/jpeg")
        if audio_put_url:
            audio_path = work / "audio.mp4"
            if _extract_audio(raw_video_path, audio_path):
                extra_bytes["audio"] = ul(audio_put_url, audio_path, "audio/mp4")

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "status": "succeeded",
            "templateSlug": slug,
            "actorCount": actor_count,
            "frameCount": int(meta_dict.get("frame_count") or 0),
            "hazeFlag": haze_flag,
            "minContrastRatio": min_contrast_ratio,
            "acceptance": meta_dict["acceptance"],
            "warnings": warnings_list,
            "bytes": {"metadata": meta_bytes, "masks": mask_bytes, **extra_bytes},
            "elapsedMs": elapsed_ms,
        }
