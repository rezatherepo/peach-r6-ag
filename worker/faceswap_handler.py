#!/usr/bin/env python3
"""Peach Studio — Runpod Serverless Face-Swap Handler (Contract v2).

Matches `docs/plan/GATE5-SERVERLESS-CONTRACT.md` and `buildRunpodSubmitPayload()`
in `lib/server/providers/swap.ts` field-for-field.

Locked defaults (Gate 1 / docs/plan/TEMPLATE-PIPELINE.md):
  - Solo (1 actor):   mask_crop, hyperswap_1c_256, 512x512, 1 photo/actor
  - Duo/Trio (2-3):   mask_first, hyperswap_1c_256, 512x512, 1 photo/actor
  - Clean 1080p tier: Path E (real_esrgan_x2 -> Lanczos 1080x1920 -> libx264 crf 19)
  - Optional audio:   muxed with `-c:v copy -c:a aac -b:a 192k -shortest` only when audio_url is set
  - Output delivery:  HTTP PUT directly to presigned R2 output_put_urls
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Callable, Optional

WORKER_ROOT = Path(__file__).resolve().parent
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

DEFAULT_FF_DIR = Path(os.environ.get("FACEFUSION_DIR", "/opt/facefusion"))
DEFAULT_FF_PY = os.environ.get("FACEFUSION_PYTHON", "python3.11")
GPU_HOURLY_USD = float(os.environ.get("GPU_HOURLY_USD", "0.89"))


def _download_url(url: str, dest: Path, timeout_s: int = 120) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if url.startswith("file://"):
        src = Path(urllib.request.url2pathname(url[7:]))
        shutil.copy2(src, dest)
        return dest
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        dest.write_bytes(resp.read())
    return dest


def _put_url(url: str, src: Path, content_type: str, timeout_s: int = 180) -> int:
    data = src.read_bytes()
    if url.startswith("file://"):
        dest = Path(urllib.request.url2pathname(url[7:]))
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        return len(data)
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": content_type, "Content-Length": str(len(data))},
        method="PUT",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        status = getattr(resp, "status", resp.getcode())
        if status < 200 or status >= 300:
            raise RuntimeError(f"PUT {content_type} failed with HTTP {status}")
    return len(data)


def _extract_poster(video_path: Path, poster_path: Path) -> None:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(video_path),
            "-frames:v", "1", "-q:v", "2",
            str(poster_path),
        ],
        check=True,
    )


def _mux_audio(video_in: Path, audio_in: Path, video_out: Path) -> None:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(video_in),
            "-i", str(audio_in),
            "-c:v", "copy",
            "-c:a", "aac",
            "-b:a", "192k",
            "-shortest",
            "-movflags", "+faststart",
            str(video_out),
        ],
        check=True,
    )


def _run_path_e_1080p(swapped_720: Path, out_1080: Path, work_dir: Path) -> None:
    """Path E: FaceFusion real_esrgan_x2 -> Lanczos 1080x1920 -> libx264 crf 19."""
    tmp_esrgan = work_dir / "_esrgan_2x.mp4"
    cmd_esrgan = [
        DEFAULT_FF_PY,
        str(DEFAULT_FF_DIR / "facefusion.py"),
        "headless-run",
        "--processors", "frame_enhancer",
        "--execution-providers", "cuda",
        "--frame-enhancer-model", "real_esrgan_x2",
        "--frame-enhancer-blend", "100",
        "--output-video-encoder", "libx264",
        "--output-video-quality", "95",
        "--log-level", "warn",
        "-t", str(swapped_720),
        "-o", str(tmp_esrgan),
    ]
    res = subprocess.run(cmd_esrgan, cwd=str(DEFAULT_FF_DIR), capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Path E real_esrgan_x2 failed ({res.returncode}): {res.stderr[-1000:]}")

    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(tmp_esrgan),
            "-vf", "scale=1080:1920:flags=lanczos",
            "-c:v", "libx264", "-crf", "19", "-pix_fmt", "yuv420p",
            "-c:a", "copy", "-movflags", "+faststart",
            str(out_1080),
        ],
        check=True,
    )
    tmp_esrgan.unlink(missing_ok=True)


def _default_swap_runner(
    template_video: Path,
    photo_slots: list[list[str]],
    meta_path: Path,
    out_720: Path,
    mode: str,
    variant: str,
    pixel_boost: str,
) -> dict[str, Any]:
    from faceswap import swap  # type: ignore

    sr = swap(
        template_video,
        photo_slots,
        meta_path,
        out_720,
        mode=mode,
        variant=variant,
        pixel_boost=pixel_boost,
        execution_provider="cuda",
    )
    return {
        "mode": sr.mode,
        "variant": sr.variant,
        "pixel_boost": sr.pixel_boost,
        "peak_vram_mb": sr.peak_vram_mb,
        "swap_ms": sr.total_ms,
    }


def _default_upscale_runner(swapped_720: Path, out_1080: Path, work_dir: Path) -> None:
    _run_path_e_1080p(swapped_720, out_1080, work_dir)


def _default_poster_runner(video_path: Path, poster_path: Path) -> None:
    _extract_poster(video_path, poster_path)


def _compute_arcface_mean(swapped_720: Path, photo_slots: list[list[str]], meta_path: Path) -> Optional[float]:
    try:
        from bakeoff import _evaluate_clip  # type: ignore

        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        metrics = _evaluate_clip(swapped_720, photo_slots, meta, sample_every=8)
        actors = metrics.get("actors", [])
        if not actors:
            return None
        return round(sum(float(a["arcface_mean"]) for a in actors) / len(actors), 4)
    except Exception:
        return None


def handle_job(
    event: dict[str, Any],
    *,
    swap_runner: Optional[Callable[..., dict[str, Any]]] = None,
    upscale_runner: Optional[Callable[[Path, Path, Path], None]] = None,
    poster_runner: Optional[Callable[[Path, Path], None]] = None,
    compute_arcface: bool = True,
) -> dict[str, Any]:
    """Process one Contract v2 swap request (injected runners allow local unit tests)."""
    t0 = time.monotonic()
    inp = event.get("input") or {}

    render_id = str(inp["render_id"])
    template_video_url = str(inp["template_video_url"])
    metadata_url = str(inp["metadata_url"])
    mask_urls = [str(u) for u in inp.get("mask_urls", [])]
    audio_url = inp.get("audio_url")
    photo_urls = [str(u) for u in inp.get("photos", [])]
    if not photo_urls:
        raise ValueError("input.photos must contain at least 1 photo URL")

    output_keys = inp.get("output_keys") or {}
    output_put_urls = inp.get("output_put_urls") or {}
    defaults = inp.get("swap_defaults") or {}

    actor_count = len(photo_urls)
    mode = str(defaults.get("mode") or ("mask_crop" if actor_count == 1 else "mask_first"))
    variant = str(defaults.get("variant") or "hyperswap_1c_256")
    pixel_boost = str(defaults.get("pixel_boost") or "512x512")

    work_dir = Path(tempfile.mkdtemp(prefix=f"peach_job_{render_id[:8]}_"))
    try:
        tpl_dir = work_dir / "template"
        masks_dir = tpl_dir / "masks"
        photos_dir = work_dir / "photos"
        out_dir = work_dir / "out"
        for d in (tpl_dir, masks_dir, photos_dir, out_dir):
            d.mkdir(parents=True, exist_ok=True)

        template_video = _download_url(template_video_url, tpl_dir / "video.mp4")
        meta_path = _download_url(metadata_url, tpl_dir / "metadata.json")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))

        for i, murl in enumerate(mask_urls):
            actor_meta = meta.get("actors", [])[i] if i < len(meta.get("actors", [])) else None
            rel_name = actor_meta["mask_video_path"] if actor_meta and actor_meta.get("mask_video_path") else f"masks/actor_{i + 1}.mp4"
            _download_url(murl, tpl_dir / rel_name)

        photo_slots: list[list[str]] = []
        for i, purl in enumerate(photo_urls):
            pfile = _download_url(purl, photos_dir / f"actor_{i + 1}.jpg")
            photo_slots.append([str(pfile)])

        swapped_raw = out_dir / "swapped_720_raw.mp4"
        swapped_720 = out_dir / "preview_720.mp4"
        clean_1080 = out_dir / "clean_1080.mp4"
        poster_jpg = out_dir / "poster.jpg"

        runner = swap_runner or _default_swap_runner
        runner(template_video, photo_slots, meta_path, swapped_raw, mode, variant, pixel_boost)

        if audio_url:
            audio_file = _download_url(str(audio_url), tpl_dir / "audio.mp4")
            _mux_audio(swapped_raw, audio_file, swapped_720)
        else:
            shutil.copy2(swapped_raw, swapped_720)

        up_runner = upscale_runner or _default_upscale_runner
        up_runner(swapped_720, clean_1080, work_dir)

        post_runner = poster_runner or _default_poster_runner
        post_runner(swapped_720, poster_jpg)

        # Upload all 3 outputs to presigned PUT URLs
        preview_put = output_put_urls.get("preview_720")
        clean_put = output_put_urls.get("clean_1080")
        poster_put = output_put_urls.get("poster")
        if preview_put:
            _put_url(str(preview_put), swapped_720, "video/mp4")
        if clean_put:
            _put_url(str(clean_put), clean_1080, "video/mp4")
        if poster_put:
            _put_url(str(poster_put), poster_jpg, "image/jpeg")

        arcface_mean = _compute_arcface_mean(swapped_720, photo_slots, meta_path) if compute_arcface else None
        wall_s = round(time.monotonic() - t0, 2)
        cost_usd = round((wall_s / 3600.0) * GPU_HOURLY_USD, 4)

        return {
            "preview_720_key": output_keys.get("preview_720", f"renders/{render_id}/preview_720.mp4"),
            "clean_1080_key": output_keys.get("clean_1080", f"renders/{render_id}/clean_1080.mp4"),
            "poster_key": output_keys.get("poster", f"renders/{render_id}/poster.jpg"),
            "cost_usd": cost_usd,
            "wall_s": wall_s,
            "arcface_mean": arcface_mean,
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def handler(event: dict[str, Any]) -> dict[str, Any]:
    return handle_job(event)


if __name__ == "__main__":
    import runpod  # type: ignore

    runpod.serverless.start({"handler": handler})
