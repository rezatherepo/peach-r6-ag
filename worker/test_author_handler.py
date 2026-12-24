"""Unit tests for Gate 2 GPU template authoring worker helper."""

from __future__ import annotations

import json
from pathlib import Path
from worker.author_handler import handle_author_job


def test_author_handler_generates_metadata_and_uploads_masks(tmp_path: Path) -> None:
    uploads: list[tuple[str, str, bytes]] = []

    def fake_download(_url: str, dest: Path) -> int:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"fake-mp4-data")
        return 13

    def fake_author(_video: Path, actor_count: int, out_dir: Path, *, emit_masks: bool, sample_every: int):
        assert actor_count == 2
        assert emit_masks is True
        assert sample_every == 4
        (out_dir / "masks").mkdir(parents=True, exist_ok=True)
        for i in range(1, actor_count + 1):
            (out_dir / "masks" / f"actor_{i}.mp4").write_bytes(f"mask-{i}".encode())
        payload = {
            "template_path": "video.mp4",
            "width": 1080,
            "height": 1920,
            "fps": 24.0,
            "frame_count": 120,
            "duration_seconds": 5.0,
            "actor_count": 2,
            "authoring_warnings": [],
            "actors": [],
        }
        (out_dir / "metadata.json").write_text(json.dumps(payload), encoding="utf-8")
        return payload

    def fake_upload(url: str, src: Path, content_type: str) -> int:
        raw = src.read_bytes()
        uploads.append((url, content_type, raw))
        return len(raw)

    res = handle_author_job(
        {
            "input": {
                "templateSlug": "duo-test",
                "actorCount": 2,
                "templateVideoUrl": "https://r2.example/get/video.mp4",
                "metadataPutUrl": "https://r2.example/put/metadata.json",
                "maskPutUrls": [
                    "https://r2.example/put/actor_1.mp4",
                    "https://r2.example/put/actor_2.mp4",
                ],
                "sampleEvery": 4,
            }
        },
        author_fn=fake_author,
        downloader=fake_download,
        uploader=fake_upload,
    )

    assert res["status"] == "succeeded"
    assert res["actorCount"] == 2
    assert res["frameCount"] == 120
    assert res["warnings"] == []
    assert len(uploads) == 3
    assert uploads[0][0].endswith("metadata.json")
    assert uploads[1][2] == b"mask-1"
    assert uploads[2][2] == b"mask-2"


def test_author_handler_rejects_mismatched_mask_urls() -> None:
    res = handle_author_job(
        {
            "input": {
                "templateSlug": "solo-bad",
                "actorCount": 2,
                "templateVideoUrl": "https://r2.example/get/video.mp4",
                "metadataPutUrl": "https://r2.example/put/metadata.json",
                "maskPutUrls": ["https://r2.example/put/actor_1.mp4"],
            }
        }
    )
    assert res["status"] == "failed"
    assert "maskPutUrls" in res["error"]


def test_handler_dispatches_author_template_action_cleanly(tmp_path: Path) -> None:
    import sys
    worker_dir = str(Path(__file__).resolve().parent)
    if worker_dir not in sys.path:
        sys.path.insert(0, worker_dir)
    from faceswap_handler import handler

    res = handler(
        {
            "input": {
                "action": "author_template",
                "templateSlug": "",
                "actorCount": 1,
                "templateVideoUrl": "https://r2.example/v.mp4",
                "metadataPutUrl": "https://r2.example/m.json",
                "maskPutUrls": ["https://r2.example/m1.mp4"],
            }
        }
    )
    assert res["status"] == "failed"
    assert "templateSlug" in res["error"]


def test_author_handler_auto_attaches_shot_rules_and_acceptance(tmp_path: Path) -> None:
    written_meta: list[dict] = []

    def fake_dl(_url: str, dest: Path) -> int:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"mp4")
        return 3

    def fake_author(_video: Path, _ac: int, out_dir: Path, **_kw):
        (out_dir / "masks").mkdir(parents=True, exist_ok=True)
        (out_dir / "masks" / "actor_1.mp4").write_bytes(b"mask1")
        return {
            "width": 720,
            "height": 1280,
            "fps": 24,
            "frame_count": 121,
            "actor_count": 1,
            "authoring_warnings": [],
            "actors": [{"actor_id": "actor_1"}],
        }

    def fake_ul(url: str, src: Path, _ct: str) -> int:
        if url.endswith("metadata.json"):
            written_meta.append(json.loads(src.read_text(encoding="utf-8")))
        return src.stat().st_size

    res = handle_author_job(
        {
            "input": {
                "templateSlug": "solo-8s-test",
                "actorCount": 1,
                "templateVideoUrl": "https://r2.example/v.mp4",
                "metadataPutUrl": "https://r2.example/metadata.json",
                "maskPutUrls": ["https://r2.example/actor_1.mp4"],
                "maxYawDegrees": 22,
            }
        },
        author_fn=fake_author,
        downloader=fake_dl,
        uploader=fake_ul,
    )
    assert res["status"] == "succeeded"
    assert res["acceptance"]["status"] == "pass"
    assert written_meta[0]["shot_rules"]["maxYawDegrees"] == 22
    assert written_meta[0]["acceptance"]["status"] == "pass"
