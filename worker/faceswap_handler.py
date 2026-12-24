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
        return dest.stat().st_size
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


def _run_path_e_1080p(
    swapped_720: Path,
    out_1080: Path,
    work_dir: Path,
    post_grade: Optional[str] = "film_subtle",
) -> None:
    """Path E: FaceFusion real_esrgan_x2 -> Lanczos 1080x1920 (+ optional micro-grade) -> libx264 crf 19."""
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

    vf = "scale=1080:1920:flags=lanczos"
    if post_grade == "film_subtle":
        vf = (
            f"{vf},eq=contrast=1.03:saturation=1.02,"
            "unsharp=5:5:0.35:3:3:0.0,noise=alls=3:allf=t+u"
        )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(tmp_esrgan),
            "-vf", vf,
            "-c:v", "libx264", "-crf", "19", "-pix_fmt", "yuv420p",
            "-c:a", "copy", "-movflags", "+faststart",
            str(out_1080),
        ],
        check=True,
    )
    tmp_esrgan.unlink(missing_ok=True)


def _disclose(path: Path, render_id: str) -> None:
    temp = path.with_name("labeled_" + path.name)
    font = ("C\\:/Windows/Fonts/arial.ttf" if os.name == "nt"
            else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-i", str(path),
        "-vf", f"drawtext=fontfile='{font}':text='AI-generated':fontsize=h/48:fontcolor=white:box=1:"
               "boxcolor=black@0.65:boxborderw=4:x=w-tw-16:y=h-th-16",
        "-metadata", f"comment=AI-generated | Peach Studio | {render_id}",
        "-c:v", "libx264", "-crf", "17", "-c:a", "copy", "-movflags", "+faststart", str(temp),
    ], check=True)
    temp.replace(path)


def _check_face_map(face_map: list, meta: dict, mode: str) -> None:
    expected = [{"slot": i, "actor": actor["actor_id"], "frame": actor["ref_frame"],
                 "position": actor["ref_pos"]} for i, actor in enumerate(meta["actors"])]
    if (face_map != expected or len({entry["position"] for entry in expected}) != len(expected)
            or mode != ("mask_crop" if len(expected) == 1 else "mask_first")):
        raise ValueError("Invalid face map or isolation mode")


def _default_swap_runner(
    template_video: Path,
    photo_slots: list[list[str]],
    meta_path: Path,
    out_720: Path,
    mode: str,
    variant: str,
    pixel_boost: str,
    *,
    defaults: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    from faceswap import swap  # type: ignore

    cfg = defaults or {}
    v2_enabled = os.environ.get("PEACH_WORKER_REALISM_V2", "1") != "0"
    expression_restorer = bool(cfg.get("expression_restorer", v2_enabled))
    expression_factor = int(cfg.get("expression_factor", 94))
    region_mask = bool(cfg.get("region_mask", v2_enabled))
    enhancer_model = str(cfg.get("enhancer_model", "gfpgan_1.4"))
    enhancer_blend = int(cfg.get("enhancer_blend", 70)) if cfg.get("enhancer_blend") is not None or v2_enabled else None
    swapper_weight = float(cfg.get("swapper_weight", 0.7)) if cfg.get("swapper_weight") is not None or v2_enabled else None
    face_mask_blur = (
        float(cfg["face_mask_blur"])
        if cfg.get("face_mask_blur") is not None
        else (0.35 if region_mask else None)
    )
    post_grade = str(cfg.get("post_grade", "film_subtle")) if (cfg.get("post_grade") or v2_enabled) else None

    sr = swap(
        template_video,
        photo_slots,
        meta_path,
        out_720,
        mode=mode,
        variant=variant,
        pixel_boost=pixel_boost,
        execution_provider="cuda",
        expression_restorer=expression_restorer,
        expression_factor=expression_factor,
        region_mask=region_mask,
        enhancer_model=enhancer_model,
        enhancer_blend=enhancer_blend,
        swapper_weight=swapper_weight,
        face_mask_blur=face_mask_blur,
        post_grade=post_grade,
    )
    return {
        "mode": sr.mode,
        "variant": sr.variant,
        "pixel_boost": sr.pixel_boost,
        "peak_vram_mb": sr.peak_vram_mb,
        "swap_ms": sr.total_ms,
    }


def _default_upscale_runner(swapped_720: Path, out_1080: Path, work_dir: Path) -> None:
    _run_path_e_1080p(
        swapped_720,
        out_1080,
        work_dir,
        post_grade="film_subtle" if os.environ.get("PEACH_WORKER_REALISM_V2", "1") != "0" else None,
    )


def _default_poster_runner(video_path: Path, poster_path: Path) -> None:
    _extract_poster(video_path, poster_path)


def _compute_arcface_mean(swapped_720: Path, photo_slots: list[list[str]], meta_path: Path) -> float:
    from bakeoff import _evaluate_clip

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    actors = _evaluate_clip(swapped_720, photo_slots, meta, sample_every=8)["actors"]
    if not actors or len(actors) != len(photo_slots):
        raise ValueError("Incomplete ArcFace evaluation")
    return round(sum(float(a["arcface_mean"]) for a in actors) / len(actors), 4)


def _check_frames(path: Path, expected: int) -> None:
    probe = subprocess.run([
        "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
        "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(path),
    ], capture_output=True, text=True, check=True)
    if probe.stderr.strip() or probe.stdout.strip() != str(expected):
        raise ValueError(f"Corrupt or truncated stream: {path.name}")


def _check_trial_size(path: Path) -> None:
    probe = subprocess.run([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height", "-of", "csv=p=0", str(path),
    ], capture_output=True, text=True, check=True)
    if probe.stdout.strip() != "480,854":
        raise ValueError("Benchmark requires a 480x854 stream")


def _check_metadata(meta: dict, count: int, duration: str) -> None:
    approval = meta.get("acceptance") or {}
    if not (approval.get("status") == "pass" or
            (approval.get("status") == "pass_with_waiver" and
             isinstance(approval.get("waiver"), str) and approval["waiver"].strip())):
        raise ValueError("Template not approved")
    actors = meta.get("actors", [])
    if (count not in (1, 2, 3) or meta.get("actor_count") != count or len(actors) != count
            or meta.get("authoring_warnings") != [] or meta.get("fps") != 24
            or meta.get("frame_count") != {"4s": 97, "5s": 121, "8s": 193}.get(duration, -1)):
        raise ValueError("Invalid template or photo count")
    for i, actor in enumerate(actors, 1):
        if actor.get("actor_id") != f"actor_{i}" or actor.get("mask_video_path") != f"masks/actor_{i}.mp4":
            raise ValueError("Invalid actor or mask order")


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
    raw_photos = inp.get("photos") or []
    photo_slot_urls: list[list[str]] = []
    for item in raw_photos:
        if isinstance(item, list):
            urls = [str(u).strip() for u in item if str(u).strip()]
            photo_slot_urls.append(urls)
        elif isinstance(item, str) and item.strip():
            photo_slot_urls.append([item.strip()])
        else:
            photo_slot_urls.append([])
    if not photo_slot_urls:
        raise ValueError("input.photos must contain at least 1 photo URL")

    output_keys = inp.get("output_keys") or {}
    output_put_urls = inp.get("output_put_urls") or {}
    trial = inp.get("template_slug") == "benchmark-solo"
    if trial and (inp.get("quality") != "480p" or inp.get("produce_both_masters") is not False
                  or inp.get("upscale_path") or not inp.get("face_map") or len(photo_slot_urls) != 1
                  or inp.get("duration") != "8s"):
        raise ValueError("Invalid 480p benchmark contract")
    required = ("preview_480", "poster") if trial else ("preview_720", "clean_1080", "poster")
    for mapping in (output_keys, output_put_urls):
        if any(not isinstance(mapping.get(k), str) or not mapping[k].strip() for k in required):
            raise ValueError("Missing output key or PUT URL")
        if len({mapping[k] for k in required}) != len(required):
            raise ValueError("Duplicate output targets")
    if len(mask_urls) != len(photo_slot_urls) or any(not urls for urls in photo_slot_urls) or any(not u.strip() for u in mask_urls):
        raise ValueError("Missing photo or mask")
    defaults = inp.get("swap_defaults") or {}

    actor_count = len(photo_slot_urls)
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

        meta_path = _download_url(metadata_url, tpl_dir / "metadata.json")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        _check_metadata(meta, actor_count, inp["duration"])
        if "face_map" in inp:
            _check_face_map(inp["face_map"], meta, mode)
        template_video = _download_url(template_video_url, tpl_dir / "video.mp4")
        _check_frames(template_video, meta["frame_count"])
        if trial:
            _check_trial_size(template_video)
        for actor, murl in zip(meta["actors"], mask_urls, strict=True):
            mask = _download_url(murl, tpl_dir / actor["mask_video_path"])
            _check_frames(mask, meta["frame_count"])

        photo_slots: list[list[str]] = []
        for i, urls in enumerate(photo_slot_urls):
            slot_files: list[str] = []
            for j, purl in enumerate(urls):
                suffix = f"actor_{i + 1}.jpg" if j == 0 else f"actor_{i + 1}_{j + 1}.jpg"
                pfile = _download_url(purl, photos_dir / suffix)
                slot_files.append(str(pfile))
            photo_slots.append(slot_files)

        swapped_raw = out_dir / "swapped_720_raw.mp4"
        swapped_720 = out_dir / "preview_720.mp4"
        clean_1080 = out_dir / "clean_1080.mp4"
        poster_jpg = out_dir / "poster.jpg"

        if swap_runner is not None:
            swap_runner(template_video, photo_slots, meta_path, swapped_raw, mode, variant, pixel_boost)
        else:
            _default_swap_runner(
                template_video,
                photo_slots,
                meta_path,
                swapped_raw,
                mode,
                variant,
                pixel_boost,
                defaults=defaults,
            )

        if audio_url:
            audio_file = _download_url(str(audio_url), tpl_dir / "audio.mp4")
            _mux_audio(swapped_raw, audio_file, swapped_720)
        else:
            shutil.copy2(swapped_raw, swapped_720)

        if not trial:
            up_runner = upscale_runner or _default_upscale_runner
            up_runner(swapped_720, clean_1080, work_dir)

        if "face_map" in inp:
            _disclose(swapped_720, render_id)
            if not trial:
                _disclose(clean_1080, render_id)
        post_runner = poster_runner or _default_poster_runner
        post_runner(swapped_720, poster_jpg)

        _check_frames(swapped_720, meta["frame_count"])
        if trial:
            _check_trial_size(swapped_720)
        else:
            _check_frames(clean_1080, meta["frame_count"])
        frame_metrics = None
        if compute_arcface and "face_map" in inp:
            from frame_quality import inspect_frames
            frame_metrics = inspect_frames(template_video, swapped_720 if trial else clean_1080, photo_slots, meta)
            values = [sample["arcfaceCosine"] for slot in frame_metrics for sample in slot]
            arcface_mean = sum(values) / len(values)
        else:
            arcface_mean = _compute_arcface_mean(swapped_720, photo_slots, meta_path) if compute_arcface else None
        sizes = {}
        targets = [("preview_480" if trial else "preview_720", swapped_720, "video/mp4")]
        if not trial:
            targets.append(("clean_1080", clean_1080, "video/mp4"))
        targets.append(("poster", poster_jpg, "image/jpeg"))
        for key, path, mime in targets:
            size = path.stat().st_size
            if not size or _put_url(output_put_urls[key], path, mime) != size:
                raise RuntimeError(f"Upload length mismatch: {key}")
            sizes[key] = size
        wall_s = round(time.monotonic() - t0, 2)
        cost_usd = round((wall_s / 3600.0) * GPU_HOURLY_USD, 4)

        return {
            "disclosure": "AI-generated" if "face_map" in inp else None,
            **{key + "_key": output_keys[key] for key in required if key != "poster"},
            "poster_key": output_keys["poster"],
            "output_bytes": sizes,
            "cost_usd": cost_usd,
            "wall_s": wall_s,
            "arcface_mean": arcface_mean,
            "frame_metrics": frame_metrics,
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def handler(event: dict[str, Any]) -> dict[str, Any]:
    if (event.get("input") or {}).get("action") == "author_template":
        from author_handler import handle_author_job  # type: ignore

        return handle_author_job(event)
    return handle_job(event)


def _require_cuda() -> None:
    """A real GPU kernel must run before the worker accepts any jobs."""
    import numpy as np
    import onnxruntime as ort
    from onnx import TensorProto, helper

    def tensor(name):
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, [2, 2])

    graph = helper.make_graph([helper.make_node("MatMul", ["x", "y"], ["z"])],
                              "cuda_probe", [tensor("x"), tensor("y")], [tensor("z")])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
    model.ir_version = 7
    opts = ort.SessionOptions()
    opts.add_session_config_entry("session.disable_cpu_ep_fallback", "1")
    session = ort.InferenceSession(model.SerializeToString(), sess_options=opts,
                                   providers=["CUDAExecutionProvider"])
    session.disable_fallback()
    if session.get_providers()[0] != "CUDAExecutionProvider":
        raise RuntimeError("CUDA session initialization failed")
    x = np.array([[1, 2], [3, 4]], dtype=np.float32)
    np.testing.assert_allclose(session.run(None, {"x": x, "y": x})[0], x @ x)


if __name__ == "__main__":
    _require_cuda()
    import runpod  # type: ignore

    runpod.serverless.start({"handler": handler})
