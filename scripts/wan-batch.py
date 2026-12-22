#!/usr/bin/env python3
"""Peach Studio — Batch Wan 2.2 I2V-A14B (5 s) / SVI v2 PRO (8 s) generator.

Reads a JSON manifest of template specs, injects prompt/seed/image/dimensions
into the exact Gate 2 API-format ComfyUI workflows under
`templates/gate2/workflows/`, POSTs to `--comfy-url` (default
`http://127.0.0.1:8188`), polls `/history/<prompt_id>`, downloads the rendered
MP4(s) via `/view` into `templates/<slug>/<duration>/video.mp4`, and writes a
run record JSON (`run_record.json`) alongside the video.

Manifest JSON shape:
{
  "gpu_hourly_usd": 2.69,
  "clips": [
    {
      "slug": "solo_window_smile",
      "duration": 5,
      "start_image": "templates/gate2/start/explicit_720x1280.png",
      "prompt": "...",
      "negative": "...",
      "seed": 42,
      "width": 720,
      "height": 1280
    }
  ]
}
"""

from __future__ import annotations

import argparse
import copy
import json
import mimetypes
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
WF_5S = REPO_ROOT / "templates" / "gate2" / "workflows" / "wan22_5s_i2v_a14b_4step.json"
WF_8S = REPO_ROOT / "templates" / "gate2" / "workflows" / "wan22_8s_svi_v2_pro.json"
DEFAULT_NEGATIVE = (
    "blurry, distorted, deformed face, extra limbs, low quality, static, "
    "watermark, text, jpeg artifacts, worst quality, oversaturated, mutated"
)
REQUIRED_CLIP_KEYS = ("slug", "duration", "start_image", "prompt")


def _resolve_workflow_path(duration: int, explicit: Optional[str] = None) -> Path:
    if explicit:
        p = Path(explicit)
        return p if p.is_absolute() else (REPO_ROOT / p)
    if duration == 5:
        return WF_5S
    if duration == 8:
        return WF_8S
    raise ValueError(f"Unsupported duration={duration}s (Beta supports 5 or 8).")


def validate_manifest(manifest_path: Path) -> tuple[dict[str, Any], list[str]]:
    """Offline validation for --validate dry-run and pre-flight checks."""
    errors: list[str] = []
    if not manifest_path.exists():
        return {}, [f"manifest not found: {manifest_path}"]
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        return {}, [f"invalid JSON in manifest: {exc}"]
    clips = manifest.get("clips")
    if not isinstance(clips, list) or not clips:
        return manifest, ["manifest.clips must be a non-empty list"]
    for i, clip in enumerate(clips):
        cid = clip.get("slug", f"clip[{i}]")
        for key in REQUIRED_CLIP_KEYS:
            if not clip.get(key):
                errors.append(f"[{cid}] missing required field: {key}")
        dur = clip.get("duration")
        if dur not in (5, 8):
            errors.append(f"[{cid}] duration must be 5 or 8 (got {dur!r})")
        else:
            try:
                wf = _resolve_workflow_path(int(dur), clip.get("workflow_file"))
                if not wf.exists():
                    errors.append(f"[{cid}] workflow file not found: {wf}")
            except Exception as exc:
                errors.append(f"[{cid}] {exc}")
        img_raw = clip.get("start_image")
        if img_raw:
            img_path = Path(img_raw)
            if not img_path.is_absolute():
                img_path = REPO_ROOT / img_path
            if not img_path.exists():
                errors.append(f"[{cid}] start_image not found: {img_path}")
        w = int(clip.get("width", 720))
        h = int(clip.get("height", 1280))
        if w % 16 != 0 or h % 16 != 0:
            errors.append(f"[{cid}] width/height must be multiples of 16 (got {w}x{h})")
    return manifest, errors


def build_prompt_graph(clip: dict[str, Any], comfy_image_name: str) -> tuple[dict[str, Any], Path]:
    duration = int(clip["duration"])
    wf_path = _resolve_workflow_path(duration, clip.get("workflow_file"))
    graph = copy.deepcopy(json.loads(wf_path.read_text(encoding="utf-8")))
    prompt_text = str(clip["prompt"])
    negative = str(clip.get("negative") or DEFAULT_NEGATIVE)
    seed = int(clip.get("seed", 42))
    width = int(clip.get("width", 720))
    height = int(clip.get("height", 1280))
    slug = str(clip["slug"])
    prefix = f"peach_{slug}_{duration}s"

    graph["10"]["inputs"]["image"] = comfy_image_name
    graph["12"]["inputs"]["text"] = prompt_text
    graph["13"]["inputs"]["text"] = negative
    graph["14"]["inputs"]["width"] = width
    graph["14"]["inputs"]["height"] = height
    graph["15"]["inputs"]["noise_seed"] = seed
    graph["16"]["inputs"]["noise_seed"] = seed

    if duration == 5:
        graph["14"]["inputs"]["length"] = int(clip.get("frames", 121))
        graph["18"]["inputs"]["filename_prefix"] = prefix
    else:
        seg_len = int(clip.get("segment_length", 101))
        motion_latents = int(clip.get("motion_latent_count", 1))
        graph["14"]["inputs"]["length"] = seg_len
        graph["18"]["inputs"]["filename_prefix"] = f"{prefix}_seg1"
        graph["21"]["inputs"]["length"] = seg_len
        graph["21"]["inputs"]["motion_latent_count"] = motion_latents
        graph["22"]["inputs"]["noise_seed"] = seed + 1
        graph["23"]["inputs"]["noise_seed"] = seed + 1
        graph["25"]["inputs"]["filename_prefix"] = f"{prefix}_seg2"

    return graph, wf_path


def _upload_image(base_url: str, image_path: Path) -> str:
    """Upload start_image to ComfyUI /upload/image and return its server filename."""
    boundary = f"----peach{uuid.uuid4().hex}"
    ctype = mimetypes.guess_type(image_path.name)[0] or "image/png"
    body = b"".join(
        [
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="image"; filename="{image_path.name}"\r\n'.encode(),
            f"Content-Type: {ctype}\r\n\r\n".encode(),
            image_path.read_bytes(),
            f"\r\n--{boundary}\r\n".encode(),
            b'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n',
            f"--{boundary}--\r\n".encode(),
        ]
    )
    req = urllib.request.Request(
        f"{base_url}/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    resp = json.loads(urllib.request.urlopen(req, timeout=60).read().decode("utf-8"))
    return str(resp["name"])


def _download_output(base_url: str, item: dict[str, Any], dest: Path) -> None:
    params = urllib.parse.urlencode(
        {
            "filename": item["filename"],
            "subfolder": item.get("subfolder", ""),
            "type": item.get("type", "output"),
        }
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(f"{base_url}/view?{params}", timeout=120) as r:
        dest.write_bytes(r.read())


def _concat_svi_segments(seg1: Path, seg2: Path, out_mp4: Path, target_frames: int = 193) -> None:
    tmp_trim = out_mp4.parent / "_seg2_trim.mp4"
    tmp_list = out_mp4.parent / "_svi_concat.txt"
    try:
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-i", str(seg2),
                "-vf", "select='gte(n\\,1)'", "-vsync", "0",
                "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
                str(tmp_trim),
            ],
            check=True,
        )
        tmp_list.write_text(
            f"file '{seg1.resolve().as_posix()}'\nfile '{tmp_trim.resolve().as_posix()}'\n",
            encoding="utf-8",
        )
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                "-i", str(tmp_list), "-frames:v", str(target_frames),
                "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
                "-movflags", "+faststart", str(out_mp4),
            ],
            check=True,
        )
    finally:
        tmp_trim.unlink(missing_ok=True)
        tmp_list.unlink(missing_ok=True)


def run_batch(
    manifest: dict[str, Any],
    base_url: str,
    out_root: Path,
    timeout_s: int = 900,
    poll_s: float = 3.0,
) -> int:
    base_url = base_url.rstrip("/")
    gpu_hr = float(manifest.get("gpu_hourly_usd", 2.69))
    for clip in manifest["clips"]:
        slug = str(clip["slug"])
        duration = int(clip["duration"])
        img_path = Path(clip["start_image"])
        if not img_path.is_absolute():
            img_path = REPO_ROOT / img_path
        clip_dir = out_root / slug / f"{duration}s"
        clip_dir.mkdir(parents=True, exist_ok=True)

        comfy_name = _upload_image(base_url, img_path)
        graph, wf_path = build_prompt_graph(clip, comfy_name)
        t0 = time.monotonic()
        req = urllib.request.Request(
            f"{base_url}/prompt",
            data=json.dumps({"prompt": graph}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            resp = json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"[{slug}] /prompt HTTP {exc.code}: {exc.read().decode()[:800]}")
        prompt_id = str(resp["prompt_id"])
        print(f"[{slug}/{duration}s] submitted prompt_id={prompt_id}", flush=True)

        hist_entry: Optional[dict[str, Any]] = None
        while True:
            time.sleep(poll_s)
            elapsed = time.monotonic() - t0
            history = json.loads(urllib.request.urlopen(f"{base_url}/history/{prompt_id}", timeout=15).read().decode("utf-8"))
            if prompt_id in history:
                hist_entry = history[prompt_id]
                break
            if elapsed > timeout_s:
                raise TimeoutError(f"[{slug}/{duration}s] exceeded timeout {timeout_s}s")

        wall_s = time.monotonic() - t0
        status = hist_entry.get("status", {})
        if status.get("status_str") != "success":
            raise RuntimeError(f"[{slug}/{duration}s] failed: {json.dumps(status)[:800]}")

        items: list[dict[str, Any]] = []
        for nout in hist_entry.get("outputs", {}).values():
            for key in ("gifs", "videos", "images"):
                for item in nout.get(key, []):
                    if str(item.get("filename", "")).endswith(".mp4"):
                        items.append(item)
        if not items:
            raise FileNotFoundError(f"[{slug}/{duration}s] no mp4 output in history")

        out_mp4 = clip_dir / "video.mp4"
        if duration == 5:
            _download_output(base_url, items[-1], out_mp4)
        else:
            if len(items) < 2:
                raise RuntimeError(f"[{slug}/8s] expected 2 SVI segments, got {len(items)}")
            seg1_item = next((it for it in items if "_seg1" in str(it.get("filename", ""))), None)
            seg2_item = next((it for it in items if "_seg2" in str(it.get("filename", ""))), None)
            if seg1_item is None or seg2_item is None:
                # Fallback to deterministic filename sort if custom prefix omitted _seg1/_seg2
                items_sorted = sorted(items, key=lambda it: str(it.get("filename", "")))
                seg1_item, seg2_item = items_sorted[0], items_sorted[1]
            seg1 = clip_dir / "_seg1.mp4"
            seg2 = clip_dir / "_seg2.mp4"
            try:
                _download_output(base_url, seg1_item, seg1)
                _download_output(base_url, seg2_item, seg2)
                _concat_svi_segments(seg1, seg2, out_mp4, target_frames=int(clip.get("frames", 193)))
            finally:
                seg1.unlink(missing_ok=True)
                seg2.unlink(missing_ok=True)

        record = {
            "clip": f"{slug}_{duration}s",
            "slug": slug,
            "duration": duration,
            "workflow_file": wf_path.relative_to(REPO_ROOT).as_posix() if wf_path.is_relative_to(REPO_ROOT) else str(wf_path),
            "prompt_id": prompt_id,
            "seed": int(clip.get("seed", 42)),
            "prompt_text": str(clip["prompt"]),
            "negative": str(clip.get("negative") or DEFAULT_NEGATIVE),
            "resolution": f"{int(clip.get('width', 720))}x{int(clip.get('height', 1280))}",
            "fps": 24,
            "start_image": str(clip["start_image"]),
            "wall_s": round(wall_s, 2),
            "cost_usd": round((wall_s / 3600.0) * gpu_hr, 4),
            "output_video": str(out_mp4),
        }
        (clip_dir / "run_record.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
        print(f"[{slug}/{duration}s] saved {out_mp4} ({wall_s:.1f}s, ${record['cost_usd']:.4f})", flush=True)
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Batch Wan 2.2 I2V-A14B / SVI v2 PRO generator via ComfyUI API.")
    parser.add_argument("manifest", nargs="?", type=Path, help="Path to batch manifest JSON.")
    parser.add_argument("--validate", type=Path, help="Offline dry-run: validate manifest & workflows without ComfyUI.")
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188", help="ComfyUI base URL.")
    parser.add_argument("--out-root", type=Path, default=REPO_ROOT / "templates", help="Root output directory.")
    parser.add_argument("--timeout", type=int, default=900, help="Per-clip timeout in seconds.")
    args = parser.parse_args(argv)

    manifest_path = args.validate or args.manifest
    if manifest_path is None:
        parser.error("Provide a manifest path or --validate <manifest>.")

    manifest, errors = validate_manifest(manifest_path)
    if errors:
        print("VALIDATION FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 2
    if args.validate:
        print(f"VALIDATION OK: {len(manifest['clips'])} clip(s)")
        for clip in manifest["clips"]:
            dur = int(clip["duration"])
            wf = _resolve_workflow_path(dur, clip.get("workflow_file"))
            print(f"  - {clip['slug']} ({dur}s): workflow={wf.name}, start_image={clip['start_image']}")
        return 0
    return run_batch(manifest, args.comfy_url, args.out_root, timeout_s=args.timeout)


if __name__ == "__main__":
    sys.exit(main())
