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
