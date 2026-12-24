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
