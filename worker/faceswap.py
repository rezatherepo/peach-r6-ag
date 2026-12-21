"""Peach Studio — Engine-Isolated Face-Swap Interface.

Callers import ONLY `swap(...)` and `SwapResult`. All FaceFusion 3.7.1 CLI
internals, flags, step-key rules, and mask-first compositing stay inside
`_FaceFusion371Adapter`.

Verified against FaceFusion 3.7.1 source:
  - `job-add-step` registers per-step face-selector keys (`reference_frame_number`,
    `reference_face_position`, `reference_face_distance`, `face_tracker_score`).
    CRITICAL: `job_runner.finalize_steps()` concatenates steps sharing the same
    `output_path`; chained passes MUST use distinct `output_path`s.
  - `-s / --source-paths` accepts multiple images (`nargs='+'`) and averages
    embeddings in `face_creator.average_face_identity()` (`numpy.mean`).
  - `face_masker.py` has NO external mask video input — mask-first isolation
    masks the frame stack per actor before FaceFusion runs, then alpha-composites
    back onto the lossless original PNG stack and encodes once.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Optional, Sequence, Union


PhotoSlot = Union[str, Path, Sequence[Union[str, Path]]]
SwapMode = Literal["mask_first", "embedding_ref"]

DEFAULT_FACEFUSION_DIR = Path(os.environ.get("FACEFUSION_DIR", "/opt/facefusion"))
DEFAULT_VARIANT = "hyperswap_1c_256"
DEFAULT_PIXEL_BOOST = "512x512"
DEFAULT_OCCLUDER = "xseg_2"
DEFAULT_PARSER = "bisenet_resnet_34"
DEFAULT_TRACKER_SCORE = 0.3


@dataclass
class SwapResult:
    output_path: str
    mode: SwapMode
    actor_count: int
    variant: str
    pixel_boost: str
    startup_ms: int
    per_actor_ms: list[int]
    total_ms: int
    peak_disk_bytes: int
    commands: list[list[str]] = field(default_factory=list)


def _dir_size_bytes(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for root, _, files in os.walk(path):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                pass
    return total


def _normalize_photo_slot(slot: PhotoSlot) -> list[str]:
    if isinstance(slot, (str, Path)):
        return [str(slot)]
    paths = [str(p) for p in slot]
    if not paths:
        raise ValueError("Empty source photo slot.")
    return paths


def _extract_png_sequence(video_path: Path, out_dir: Path) -> float:
    out_dir.mkdir(parents=True, exist_ok=True)
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=r_frame_rate",
            "-of",
            "csv=p=0",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    rate_str = probe.stdout.strip()
    num, den = rate_str.split("/") if "/" in rate_str else (rate_str, "1")
    fps = float(num) / float(den) if float(den) else 24.0
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(video_path), str(out_dir / "%06d.png")],
        check=True,
        capture_output=True,
    )
    return fps


def _encode_png_sequence(
    frames_dir: Path, source_audio_video: Path, output_path: Path, fps: float
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-framerate",
            f"{fps:.6f}",
            "-i",
            str(frames_dir / "%06d.png"),
            "-i",
            str(source_audio_video),
            "-map",
            "0:v:0",
            "-map",
            "1:a?",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
        check=True,
        capture_output=True,
    )


def _apply_mask_to_frames(
    src_frames_dir: Path, mask_video_path: Path, out_frames_dir: Path
) -> None:
    """Keep only pixels inside actor i's mask so other faces cannot be detected."""
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    out_frames_dir.mkdir(parents=True, exist_ok=True)
    cap = cv2.VideoCapture(str(mask_video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open mask video: {mask_video_path}")
    try:
        for frame_file in sorted(src_frames_dir.glob("*.png")):
            ok, mask_bgr = cap.read()
            frame = cv2.imread(str(frame_file))
            if frame is None:
                continue
            if not ok or mask_bgr is None:
                out = np.zeros_like(frame)
            else:
                gray = cv2.cvtColor(mask_bgr, cv2.COLOR_BGR2GRAY)
                if gray.shape[:2] != frame.shape[:2]:
                    gray = cv2.resize(gray, (frame.shape[1], frame.shape[0]))
                alpha = (gray.astype(np.float32) / 255.0)[..., None]
                out = (frame.astype(np.float32) * alpha).astype(np.uint8)
            cv2.imwrite(str(out_frames_dir / frame_file.name), out)
    finally:
        cap.release()


def _composite_masked_swap(
    base_frames_dir: Path, swapped_video_path: Path, mask_video_path: Path
) -> None:
    """Alpha-blend actor i's swapped frames onto the lossless base stack in-place."""
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    cap_sw = cv2.VideoCapture(str(swapped_video_path))
    cap_mk = cv2.VideoCapture(str(mask_video_path))
    if not cap_sw.isOpened() or not cap_mk.isOpened():
        raise RuntimeError("Failed to open swapped video or mask video for compositing.")
    try:
        for frame_file in sorted(base_frames_dir.glob("*.png")):
            ok_s, sw_frame = cap_sw.read()
            ok_m, mk_bgr = cap_mk.read()
            if not ok_s or not ok_m:
                break
            base = cv2.imread(str(frame_file))
            if base is None:
                continue
            if sw_frame.shape[:2] != base.shape[:2]:
                sw_frame = cv2.resize(sw_frame, (base.shape[1], base.shape[0]))
            gray = cv2.cvtColor(mk_bgr, cv2.COLOR_BGR2GRAY)
            if gray.shape[:2] != base.shape[:2]:
                gray = cv2.resize(gray, (base.shape[1], base.shape[0]))
            alpha = (gray.astype(np.float32) / 255.0)[..., None]
            blended = sw_frame.astype(np.float32) * alpha + base.astype(np.float32) * (1.0 - alpha)
            cv2.imwrite(str(frame_file), np.clip(blended, 0, 255).astype(np.uint8))
    finally:
        cap_sw.release()
        cap_mk.release()


class _FaceFusion371Adapter:
    """Isolated adapter encapsulating every FaceFusion 3.7.1 CLI detail."""

    def __init__(self, ff_dir: Path = DEFAULT_FACEFUSION_DIR) -> None:
        self.ff_dir = ff_dir
        self.python_bin = os.environ.get("FACEFUSION_PYTHON", "python")

    def build_headless_cmd(
        self,
        *,
        source_paths: list[str],
        target_path: Path,
        output_path: Path,
        variant: str,
        pixel_boost: str,
        selector_mode: str,
        ref_frame: int = 0,
        ref_pos: int = 0,
        ref_distance: float = 0.3,
        gender_filter: Optional[str] = None,
        tracker_score: float = DEFAULT_TRACKER_SCORE,
    ) -> list[str]:
        cmd = [
            self.python_bin,
            str(self.ff_dir / "facefusion.py"),
            "headless-run",
            "--processors",
            "face_swapper",
            "--execution-providers",
            "cuda",
            "--face-swapper-model",
            variant,
            "--face-swapper-pixel-boost",
            pixel_boost,
            "--face-mask-types",
            "occlusion",
            "region",
            "--face-occluder-model",
            DEFAULT_OCCLUDER,
            "--face-parser-model",
            DEFAULT_PARSER,
            "--face-selector-mode",
            selector_mode,
            "--face-tracker-score",
            f"{tracker_score:.2f}",
            "--output-video-encoder",
            "libx264",
            "--output-video-quality",
            "95",
            "--log-level",
            "warn",
            "-s",
            *source_paths,
            "-t",
            str(target_path),
            "-o",
            str(output_path),
        ]
        if selector_mode == "reference":
            cmd += [
                "--face-selector-order",
                "left-right",
                "--reference-frame-number",
                str(ref_frame),
                "--reference-face-position",
                str(ref_pos),
                "--reference-face-distance",
                f"{ref_distance:.2f}",
            ]
            if gender_filter in ("male", "female"):
                cmd += ["--face-selector-gender", gender_filter]
        return cmd

    def measure_cold_startup_ms(self) -> int:
        """Measures cold CLI startup + parser import latency."""
        t0 = time.perf_counter()
        subprocess.run(
            [self.python_bin, str(self.ff_dir / "facefusion.py"), "--version"],
            check=True,
            capture_output=True,
            cwd=str(self.ff_dir),
        )
        return int((time.perf_counter() - t0) * 1000)

    def run(self, cmd: list[str]) -> int:
        t0 = time.perf_counter()
        res = subprocess.run(cmd, cwd=str(self.ff_dir), capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(
                f"FaceFusion 3.7.1 failed (exit {res.returncode}): {res.stderr[-1200:]}"
            )
        return int((time.perf_counter() - t0) * 1000)


def _load_metadata(meta_input: Union[str, Path, dict[str, Any]]) -> tuple[dict[str, Any], Optional[Path]]:
    if isinstance(meta_input, dict):
        return meta_input, None
    p = Path(meta_input)
    return json.loads(p.read_text(encoding="utf-8")), p.parent


def swap(
    template_path: Union[str, Path],
    source_photos: Sequence[PhotoSlot],
    template_metadata: Union[str, Path, dict[str, Any]],
    output_path: Optional[Union[str, Path]] = None,
    *,
    mode: SwapMode = "mask_first",
    variant: Optional[str] = None,
    pixel_boost: str = DEFAULT_PIXEL_BOOST,
    tracker_score: float = DEFAULT_TRACKER_SCORE,
    ref_distance: Optional[float] = None,
    keep_temp: bool = False,
) -> SwapResult:
    """Swap 1, 2, or 3 user photo slots onto a template MP4.

    `source_photos`: `[photo_A]`, `[photo_A, photo_B]`, or `[photo_A, photo_B, photo_C]`.
    Each slot may also be a list of 2+ photos for native embedding averaging.
    """
    tpl = Path(template_path)
    meta, meta_dir = _load_metadata(template_metadata)
    actors = meta.get("actors", [])
    if not (1 <= len(source_photos) <= 3):
        raise ValueError(f"source_photos must contain 1..3 slots (got {len(source_photos)})")
    if len(source_photos) > len(actors):
        raise ValueError(
            f"Provided {len(source_photos)} photo slots but template metadata defines {len(actors)} actor(s)."
        )

    out_path = Path(output_path) if output_path else tpl.with_name(f"{tpl.stem}_swapped.mp4")
    adapter = _FaceFusion371Adapter()
    t_total = time.perf_counter()
    work_dir = Path(tempfile.mkdtemp(prefix="peach_swap_"))
    commands: list[list[str]] = []
    per_actor_ms: list[int] = []
    peak_disk = 0
    chosen_variant = variant or actors[0].get("best_hyperswap_variant", DEFAULT_VARIANT)

    try:
        startup_ms = adapter.measure_cold_startup_ms()
        base_frames = work_dir / "base_frames"
        fps = _extract_png_sequence(tpl, base_frames)
        peak_disk = max(peak_disk, _dir_size_bytes(work_dir))

        if mode == "mask_first":
            for idx, slot in enumerate(source_photos):
                actor = actors[idx]
                src_list = _normalize_photo_slot(slot)
                mask_rel = actor.get("mask_video_path")
                if not mask_rel:
                    raise ValueError(
                        f"mask_first requires mask_video_path for {actor.get('actor_id', idx)}"
                    )
                mask_path = Path(mask_rel)
                if not mask_path.is_absolute() and meta_dir is not None:
                    mask_path = meta_dir / mask_path
                if not mask_path.exists():
                    raise FileNotFoundError(f"Actor mask not found: {mask_path}")

                actor_frames = work_dir / f"actor_{idx + 1}_masked"
                actor_video_in = work_dir / f"actor_{idx + 1}_in.mp4"
                actor_video_out = work_dir / f"actor_{idx + 1}_swapped.mp4"
                _apply_mask_to_frames(base_frames, mask_path, actor_frames)
                _encode_png_sequence(actor_frames, tpl, actor_video_in, fps)

                actor_variant = variant or actor.get("best_hyperswap_variant", DEFAULT_VARIANT)
                cmd = adapter.build_headless_cmd(
                    source_paths=src_list,
                    target_path=actor_video_in,
                    output_path=actor_video_out,
                    variant=actor_variant,
                    pixel_boost=pixel_boost,
                    selector_mode="one",  # single isolated face inside mask!
                    tracker_score=tracker_score,
                )
                commands.append(cmd)
                elapsed = adapter.run(cmd)
                per_actor_ms.append(elapsed)
                peak_disk = max(peak_disk, _dir_size_bytes(work_dir))

                _composite_masked_swap(base_frames, actor_video_out, mask_path)
                shutil.rmtree(actor_frames, ignore_errors=True)
                actor_video_in.unlink(missing_ok=True)
                actor_video_out.unlink(missing_ok=True)

            _encode_png_sequence(base_frames, tpl, out_path, fps)
        else:
            # embedding_ref fallback: distinct output_path per pass (avoids FF 3.7.1 concat bug!)
            current_target = tpl
            for idx, slot in enumerate(source_photos):
                actor = actors[idx]
                src_list = _normalize_photo_slot(slot)
                pass_out = work_dir / f"pass_{idx + 1}.mp4" if idx < len(source_photos) - 1 else out_path
                actor_variant = variant or actor.get("best_hyperswap_variant", DEFAULT_VARIANT)
                dist = ref_distance if ref_distance is not None else float(actor.get("ref_face_distance", 0.3))
                cmd = adapter.build_headless_cmd(
                    source_paths=src_list,
                    target_path=current_target,
                    output_path=pass_out,
                    variant=actor_variant,
                    pixel_boost=pixel_boost,
                    selector_mode="reference",
                    ref_frame=int(actor.get("ref_frame", 0)),
                    ref_pos=int(actor.get("ref_pos", 0)),
                    ref_distance=dist,
                    gender_filter=actor.get("gender_guess"),
                    tracker_score=tracker_score,
                )
                commands.append(cmd)
                elapsed = adapter.run(cmd)
                per_actor_ms.append(elapsed)
                peak_disk = max(peak_disk, _dir_size_bytes(work_dir))
                current_target = pass_out

        total_ms = int((time.perf_counter() - t_total) * 1000)
        return SwapResult(
            output_path=str(out_path),
            mode=mode,
            actor_count=len(source_photos),
            variant=chosen_variant,
            pixel_boost=pixel_boost,
            startup_ms=startup_ms,
            per_actor_ms=per_actor_ms,
            total_ms=total_ms,
            peak_disk_bytes=peak_disk,
            commands=commands,
        )
    finally:
        if not keep_temp:
            shutil.rmtree(work_dir, ignore_errors=True)
