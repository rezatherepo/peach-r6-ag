"""RunPod GPU worker helper for Gate 2 fast template authoring & mask generation."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Callable, Optional
from urllib import request as url_request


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


def handle_author_job(
    job: dict[str, Any],
    *,
    author_fn: Optional[Callable[..., Any]] = None,
    downloader: Optional[Callable[[str, Path], int]] = None,
    uploader: Optional[Callable[[str, Path, str], int]] = None,
) -> dict[str, Any]:
    """
    Runs Gate 2 template authoring on the GPU worker for an uploaded raw clip.

    Expected job['input']:
      - templateSlug: str
      - actorCount: 1 | 2 | 3
      - templateVideoUrl: str (presigned GET)
      - metadataPutUrl: str (presigned PUT for metadata.json)
      - maskPutUrls: list[str] (presigned PUTs for masks/actor_N.mp4)
      - emitMasks: bool (default True)
      - sampleEvery: int (default 5)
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
    sample_every = max(1, int(inp.get("sampleEvery") or 5))

    if not video_url or not metadata_put_url:
        return {"status": "failed", "error": "templateVideoUrl and metadataPutUrl are required"}
    if emit_masks and len(mask_put_urls) != actor_count:
        return {
            "status": "failed",
            "error": f"Expected {actor_count} maskPutUrls when emitMasks=True, got {len(mask_put_urls)}",
        }

    dl = downloader or _default_download
    ul = uploader or _default_upload
    if author_fn is None:
        mod = _load_template_author_module()
        author_fn = mod.author_template

    with tempfile.TemporaryDirectory(prefix=f"author-{slug}-") as tmp:
        work = Path(tmp)
        video_path = work / "video.mp4"
        out_dir = work / "out"
        dl(video_url, video_path)

        meta = author_fn(
            video_path,
            actor_count,
            out_dir,
            emit_masks=emit_masks,
            sample_every=sample_every,
        )
        meta_dict = meta if isinstance(meta, dict) else asdict(meta)
        meta_path = out_dir / "metadata.json"
        if not meta_path.exists():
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

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "status": "succeeded",
            "templateSlug": slug,
            "actorCount": actor_count,
            "frameCount": int(meta_dict.get("frame_count") or 0),
            "warnings": list(meta_dict.get("authoring_warnings") or []),
            "bytes": {"metadata": meta_bytes, "masks": mask_bytes},
            "elapsedMs": elapsed_ms,
        }
