#!/usr/bin/env python3
"""Local unit test for worker/faceswap_handler.py (Contract v2, no GPU/network)."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from faceswap_handler import handle_job  # noqa: E402


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="peach_handler_test_") as td:
        root = Path(td)
        src = root / "src"
        dst = root / "dst"
        (src / "masks").mkdir(parents=True)
        dst.mkdir(parents=True)

        tpl_video = src / "video.mp4"
        meta_file = src / "metadata.json"
        mask_file = src / "masks" / "actor_1.mp4"
        photo_file = src / "photo.jpg"
        tpl_video.write_bytes(b"FAKE_MP4_VIDEO_BYTES")
        mask_file.write_bytes(b"FAKE_MASK_BYTES")
        photo_file.write_bytes(b"FAKE_PHOTO_BYTES")
        meta_file.write_text(
            json.dumps(
                {
                    "width": 720,
                    "height": 1280,
                    "fps": 24,
                    "frame_count": 121,
                    "duration_seconds": 5.04,
                    "actor_count": 1,
                    "actors": [
                        {
                            "actor_id": "actor_1",
                            "ref_frame": 0,
                            "ref_pos": 0,
                            "bbox": [100, 100, 300, 350],
                            "face_size_px": 200,
                            "mask_video_path": "masks/actor_1.mp4",
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        out_720 = dst / "preview_720.mp4"
        out_1080 = dst / "clean_1080.mp4"
        out_poster = dst / "poster.jpg"

        event = {
            "input": {
                "contract_version": 2,
                "render_id": "unit-render-001",
                "template_slug": "beta-explicit-solo",
                "duration": "5s",
                "template_video_url": tpl_video.as_uri(),
                "metadata_url": meta_file.as_uri(),
                "mask_urls": [mask_file.as_uri()],
                "audio_url": None,
                "photos": [photo_file.as_uri()],
                "quality": "720p",
                "produce_both_masters": True,
                "upscale_path": "path_e_real_esrgan_x2",
                "swap_defaults": {
                    "mode": "mask_crop",
                    "variant": "hyperswap_1c_256",
                    "pixel_boost": "512x512",
                    "photos_per_actor": 1,
                },
                "output_keys": {
                    "preview_720": "renders/unit-render-001/preview_720.mp4",
                    "clean_1080": "renders/unit-render-001/clean_1080.mp4",
                    "poster": "renders/unit-render-001/poster.jpg",
                },
                "output_put_urls": {
                    "preview_720": out_720.as_uri(),
                    "clean_1080": out_1080.as_uri(),
                    "poster": out_poster.as_uri(),
                },
            }
        }

        captured: dict[str, object] = {}

        def fake_swap(tv, photos, mp, out_path, mode, variant, pixel_boost):
            captured["mode"] = mode
            captured["variant"] = variant
            captured["pixel_boost"] = pixel_boost
            captured["photo_count"] = len(photos)
            assert tv.read_bytes() == b"FAKE_MP4_VIDEO_BYTES"
            assert Path(mp).exists()
            assert (Path(mp).parent / "masks" / "actor_1.mp4").read_bytes() == b"FAKE_MASK_BYTES"
            out_path.write_bytes(b"SWAPPED_720_MP4")
            return {"mode": mode}

        def fake_upscale(in_720, out_path, _work_dir):
            assert in_720.read_bytes() == b"SWAPPED_720_MP4"
            out_path.write_bytes(b"UPSCALED_1080_MP4")

        def fake_poster(in_720, out_path):
            assert in_720.read_bytes() == b"SWAPPED_720_MP4"
            out_path.write_bytes(b"POSTER_JPG")

        res = handle_job(
            event,
            swap_runner=fake_swap,
            upscale_runner=fake_upscale,
            poster_runner=fake_poster,
            compute_arcface=False,
        )

        assert captured == {
            "mode": "mask_crop",
            "variant": "hyperswap_1c_256",
            "pixel_boost": "512x512",
            "photo_count": 1,
        }, captured
        assert out_720.read_bytes() == b"SWAPPED_720_MP4"
        assert out_1080.read_bytes() == b"UPSCALED_1080_MP4"
        assert out_poster.read_bytes() == b"POSTER_JPG"
        assert res["preview_720_key"] == "renders/unit-render-001/preview_720.mp4"
        assert res["clean_1080_key"] == "renders/unit-render-001/clean_1080.mp4"
        assert res["poster_key"] == "renders/unit-render-001/poster.jpg"
        assert isinstance(res["cost_usd"], float)
        assert isinstance(res["wall_s"], float)
        assert res["arcface_mean"] is None

        print("HANDLER_UNIT_TEST_PASS", json.dumps(res))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
