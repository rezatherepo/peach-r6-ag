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
