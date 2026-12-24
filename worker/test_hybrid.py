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


def test_expression_retention_ignores_subpixel_noise_and_measures_real_motion():
    from types import SimpleNamespace
    import numpy as np
    from frame_quality import EXPRESSION_MIN_MOTION, EXPRESSION_WINDOW_FRAMES, _measure

    mask = np.zeros((20, 20), np.uint8)
    mask[4:16, 4:16] = 1
    image = np.zeros((20, 20, 3), np.uint8)
    image[mask > 0] = 255
    base_lmk = np.full((106, 2), 10.0)
    emb = np.array([1.0, 0.0])
    other = np.array([0.0, 1.0])
    refs = [emb, other]

    def make_face(lmk):
        return SimpleNamespace(kps=np.full((5, 2), 10), bbox=np.array([4, 4, 16, 16]),
                               landmark_2d_106=lmk, normed_embedding=emb)

    # Frame 0 baseline
    src0 = (base_lmk - [4, 4]) / [12, 12]
    _, prev = _measure(image, mask, make_face(base_lmk), (src0, other), refs, 0, None)

    # Tiny sub-pixel source jitter below EXPRESSION_MIN_MOTION must not penalise retention
    tiny_src = src0.copy()
    tiny_src[0, 0] += EXPRESSION_MIN_MOTION * 0.25
    noisy, prev = _measure(image, mask, make_face(base_lmk), (tiny_src, other), refs, 0, prev)
    assert noisy["expressionRetention"] == 1.0

    # Real multi-frame expression onset exceeding EXPRESSION_MIN_MOTION yields true ratio
    prev_real = None
    for step in range(EXPRESSION_WINDOW_FRAMES + 1):
        delta = np.zeros((106, 2))
        delta[0, 1] = 0.04 * step  # total non-rigid delta over 5 frames = ~0.20 >> 0.05
        src_step = src0 + delta
        # Target retains 70% of the expression in landmark pixel coords (scale * 12)
        dst_lmk = base_lmk + (delta * 0.7) * 12.0
        sample, prev_real = _measure(image, mask, make_face(dst_lmk), (src_step, other), refs, 0, prev_real)
    assert 0.68 <= sample["expressionRetention"] <= 0.72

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


def test_expression_retention_invariant_to_bbox_quantization_jitter():
    from types import SimpleNamespace
    import numpy as np
    from frame_quality import _features, _measure

    mask = np.zeros((200, 200), np.uint8)
    mask[40:160, 40:160] = 1
    image = np.zeros((200, 200, 3), np.uint8)
    image[mask > 0] = 255
    angles = np.linspace(0, 2 * np.pi, 106, endpoint=False)
    base_lmk = np.column_stack([100.0 + 35.0 * np.cos(angles), 100.0 + 45.0 * np.sin(angles)])
    emb = np.array([1.0, 0.0])
    other = np.array([0.0, 1.0])
    refs = [emb, other]

    f_ref = SimpleNamespace(kps=np.full((5, 2), 100), bbox=np.array([40, 40, 160, 160]),
                            landmark_2d_106=base_lmk, normed_embedding=emb)
    # Source detector bbox shrinks 4 px horizontally & 3 px vertically while face landmarks do not move
    f_jit = SimpleNamespace(kps=np.full((5, 2), 100), bbox=np.array([42, 42, 158, 159]),
                            landmark_2d_106=base_lmk, normed_embedding=emb)
    _, src0 = _features(f_ref, image)
    _, src_jit = _features(f_jit, image)
    assert np.allclose(src0, src_jit, atol=1e-9)

    _, prev = _measure(image, mask, f_ref, (src0, other), refs, 0, None)
    sample, _ = _measure(image, mask, f_ref, (src_jit, other), refs, 0, prev)
    assert sample["expressionRetention"] == 1.0


def test_mask_crop_covers_full_mask_motion_and_swapper_weight(tmp_path):
    import cv2
    import numpy as np
    from faceswap import _FaceFusion371Adapter, _extract_mask_crop_box

    masks_dir = tmp_path / "masks"
    masks_dir.mkdir()
    mask_mp4 = masks_dir / "actor_1.mp4"
    writer = cv2.VideoWriter(str(mask_mp4), cv2.VideoWriter_fourcc(*"mp4v"), 24.0, (720, 1280))
    for x1 in (210, 360):
        frame = np.zeros((1280, 720, 3), dtype=np.uint8)
        frame[100:600, x1:x1 + 260] = 255
        writer.write(frame)
    writer.release()

    actor = {"bbox": [371, 243, 568, 535], "mask_video_path": "masks/actor_1.mp4"}
    ux1, uy1, ux2, uy2 = _extract_mask_crop_box(actor, tmp_path, 720, 1280, crop_scale=2.0, feather_px=24)
    assert ux1 <= 210 - 24
    assert ux2 >= 360 + 260 + 24
    assert uy1 <= 100 - 24
    assert uy2 >= 600 + 24

    cmd = _FaceFusion371Adapter().build_headless_cmd(
        source_paths=["x.jpg"], target_path=Path("in.mp4"), output_path=Path("out.mp4"),
        variant="hyperswap_1c_256", pixel_boost="512x512", selector_mode="one", isolated=True,
    )
    assert "--face-swapper-weight" in cmd
    assert cmd[cmd.index("--face-swapper-weight") + 1] == "0.6"


def test_worker_v2_expression_restorer_region_mask_and_film_grade(tmp_path):
    import json
    import shutil
    from faceswap import _encode_png_sequence, _FaceFusion371Adapter
    from faceswap_handler import handle_job

    cmd = _FaceFusion371Adapter().build_headless_cmd(
        source_paths=["front.jpg", "angle.jpg"],
        target_path=Path("in.mp4"),
        output_path=Path("out.mp4"),
        variant="hyperswap_1b_256",
        pixel_boost="512x512",
        selector_mode="one",
        isolated=True,
        expression_restorer=True,
        expression_factor=85,
        region_mask=True,
        enhancer_blend=70,
        swapper_weight=0.7,
    )
    p_idx = cmd.index("--processors") + 1
    assert cmd[p_idx:p_idx + 3] == ["face_swapper", "expression_restorer", "face_enhancer"]
    m_idx = cmd.index("--face-mask-types") + 1
    assert cmd[m_idx:m_idx + 3] == ["box", "occlusion", "region"]
    assert cmd[cmd.index("--expression-restorer-model") + 1] == "live_portrait"
    assert cmd[cmd.index("--expression-restorer-factor") + 1] == "85"
    assert cmd[cmd.index("--face-enhancer-blend") + 1] == "70"
    assert cmd[cmd.index("--face-swapper-weight") + 1] == "0.7"
    assert "--face-mask-regions" in cmd

    # Verify film_subtle ffmpeg filtergraph + 4s (97f) handler support + multi-photo slots
    frames_dir = tmp_path / "frames"
    frames_dir.mkdir()
    clip_4s = tmp_path / "clip4s.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=black:s=64x64:r=24",
         "-frames:v", "97", "-c:v", "libx264", str(clip_4s)],
        check=True,
    )
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(clip_4s), "-frames:v", "2", str(frames_dir / "%06d.png")],
        check=True,
    )
    graded = tmp_path / "graded.mp4"
    _encode_png_sequence(frames_dir, clip_4s, graded, 24.0, post_grade="film_subtle")
    assert graded.is_file() and graded.stat().st_size > 0

    meta = tmp_path / "meta.json"
    meta.write_text(json.dumps({
        "width": 720, "height": 1280, "fps": 24, "frame_count": 97,
        "actor_count": 1, "acceptance": {"status": "pass"}, "authoring_warnings": [],
        "actors": [{"actor_id": "actor_1", "ref_frame": 0, "ref_pos": 0, "mask_video_path": "masks/actor_1.mp4"}],
    }))
    p1 = tmp_path / "front.jpg"
    p2 = tmp_path / "angle.jpg"
    p1.write_bytes(b"FRONT")
    p2.write_bytes(b"ANGLE")

    captured_slots = []

    def fake_swap(video, slots, info, out, *args):
        captured_slots.append(slots)
        shutil.copyfile(video, out)

    res = handle_job(
        {
            "input": {
                "render_id": "4s-multi-photo",
                "duration": "4s",
                "quality": "720p",
                "template_slug": "soft-focus",
                "template_video_url": clip_4s.as_uri(),
                "metadata_url": meta.as_uri(),
                "photos": [[p1.as_uri(), p2.as_uri()]],
                "mask_urls": [clip_4s.as_uri()],
                "output_keys": {"preview_720": "p720.mp4", "clean_1080": "c1080.mp4", "poster": "p.jpg"},
                "output_put_urls": {
                    "preview_720": (tmp_path / "out720.mp4").as_uri(),
                    "clean_1080": (tmp_path / "out1080.mp4").as_uri(),
                    "poster": (tmp_path / "out.jpg").as_uri(),
                },
            }
        },
        swap_runner=fake_swap,
        upscale_runner=lambda src, dst, wd: shutil.copyfile(src, dst),
        compute_arcface=False,
    )
    assert res["preview_720_key"] == "p720.mp4"
    assert len(captured_slots) == 1 and len(captured_slots[0][0]) == 2



def test_associate_overlapping_trio_and_ambiguity():
    import numpy as np
    import pytest
    from types import SimpleNamespace
    from frame_quality import _associate

    def make_face(cx: float, cy: float):
        return SimpleNamespace(
            kps=np.array([[cx - 20, cy - 20], [cx + 20, cy - 20], [cx, cy]], dtype=float),
            bbox=np.array([cx - 40, cy - 50, cx + 40, cy + 50], dtype=float),
        )

    m0 = np.zeros((200, 300), dtype=np.uint8)
    m1 = np.zeros((200, 300), dtype=np.uint8)
    m2 = np.zeros((200, 300), dtype=np.uint8)
    # Dilated overlapping actor masks where face_1's nose lies in the overlap of m0 and m1
    m0[20:160, 10:150] = 1
    m1[20:160, 110:210] = 1
    m2[20:160, 190:290] = 1

    f0 = make_face(70, 90)
    f1 = make_face(145, 90)  # inside BOTH m0 and m1
    f2 = make_face(245, 90)

    # Shuffled detection order still maps cleanly back to [f0, f1, f2]
    assert _associate([f2, f0, f1], [m0, m1, m2]) == [f0, f1, f2]

    # Completely symmetric ambiguity (identical faces/masks) still raises Ambiguous QA slot
    with pytest.raises(ValueError, match="Ambiguous QA slot"):
        _associate([make_face(70, 90), make_face(70, 90)], [m0.copy(), m0.copy()])
