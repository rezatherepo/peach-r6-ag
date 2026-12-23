import subprocess
from pathlib import Path
import pytest
from faceswap import _FaceFusion371Adapter
from faceswap_handler import _check_face_map, _disclose
from test_faceswap_handler import main


def test_contract_v2():
    assert main() == 0


def test_slots():
    actors = [{"actor_id": f"actor_{n+1}", "ref_frame": 4, "ref_pos": n} for n in range(3)]
    mapping = [{"slot": n, "actor": f"actor_{n+1}", "frame": 4, "position": n} for n in range(3)]
    _check_face_map(mapping, {"actors": actors}, "mask_first")
    with pytest.raises(ValueError):
        _check_face_map(mapping[::-1], {"actors": actors}, "mask_first")


def test_masked_enhancement():
    def command(isolated):
        return _FaceFusion371Adapter().build_headless_cmd(source_paths=["x"], target_path=Path("input"),
            output_path=Path("output"), variant="hyperswap_1c_256", pixel_boost="512x512",
            selector_mode="one", isolated=isolated)
    cmd = command(True)
    start = cmd.index("--face-mask-types") + 1
    assert cmd[start:start+2] == ["box", "occlusion"]
    assert "gfpgan_1.4" in cmd and "face_enhancer" not in command(False)


def test_disclosure(tmp_path):
    clip = tmp_path / "black.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=320x480",
                    "-frames:v", "2", str(clip)], check=True)
    _disclose(clip, "fixture")
    assert b"AI-generated | Peach Studio | fixture" in clip.read_bytes()

def test_frame_metrics():
    from types import SimpleNamespace
    import numpy as np
    from frame_quality import _measure, _associate
    mask = np.zeros((20, 20), np.uint8)
    mask[4:16, 4:16] = 1
    image = np.zeros((20, 20, 3), np.uint8)
    image[mask > 0] = 255
    face = SimpleNamespace(kps=np.full((5, 2), 10), bbox=np.array([4, 4, 16, 16]),
                           landmark_2d_106=np.ones((106, 2)), normed_embedding=np.array([1., 0.]))
    assert _associate([face], [mask]) == [face]
    with pytest.raises(ValueError):
        _associate([face, face], [mask, mask])
    source = np.ones((106, 2))
    other = np.array([0., 1.])
    refs = [face.normed_embedding, other]
    sample, prev = _measure(image, mask, face, (source, other), refs, 0, None)
    assert sample["arcfaceCosine"] == 1 and sample["runnerUpCosine"] == 0
    assert sample["seam"] == 1 and sample["skinDelta"] > 1
    change = source.copy()
    change[0] += 1
    frozen, _ = _measure(255-image, mask, face, (change, other), refs, 0, prev)
    assert frozen["expressionRetention"] == 0 and frozen["flicker"] == 1 and frozen["jitter"] > 0

def test_trial_only_delivers_480p(tmp_path):
    import json
    import shutil
    from faceswap_handler import handle_job
    clip = tmp_path / "source.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=480x854:r=24",
                    "-frames:v", "193", "-c:v", "libx264", str(clip)], check=True)
    meta = tmp_path / "meta.json"
    meta.write_text(json.dumps({"width": 480, "height": 854, "fps": 24, "frame_count": 193,
        "actor_count": 1, "acceptance": {"status": "pass"}, "authoring_warnings": [],
        "actors": [{"actor_id": "actor_1", "ref_frame": 0, "ref_pos": 0, "mask_video_path": "masks/actor_1.mp4"}]}))
    event = {"input": {"render_id": "trial", "duration": "8s", "quality": "480p", "template_slug": "benchmark-solo",
        "template_video_url": clip.as_uri(), "metadata_url": meta.as_uri(), "produce_both_masters": False,
        "photos": [meta.as_uri()], "mask_urls": [clip.as_uri()],
        "face_map": [{"slot": 0, "actor": "actor_1", "frame": 0, "position": 0}],
        "output_keys": {"preview_480": "preview_480.mp4", "poster": "poster.jpg"},
        "output_put_urls": {"preview_480": (tmp_path / "trial.mp4").as_uri(), "poster": (tmp_path / "poster.jpg").as_uri()}}}
    result = handle_job(event, swap_runner=lambda video, photos, info, out, *args: shutil.copyfile(video, out),
                        upscale_runner=lambda *args: pytest.fail("upscale attempted"), compute_arcface=False)
    assert set(result["output_bytes"]) == {"preview_480", "poster"}
    assert "clean_1080_key" not in result
    event["input"]["produce_both_masters"] = True
    with pytest.raises(ValueError, match="480p"):
        handle_job(event)
