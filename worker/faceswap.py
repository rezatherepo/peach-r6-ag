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

Gate 1 locked routing rules (RTX 4090, FaceFusion 3.7.1, 192f @ 1080p/24fps):
  - Default mode (`mode=None`): `"mask_crop"` for Solo (1 photo slot),
    `"mask_first"` for Duo (2 slots) and Trio (3 slots).
  - Authoring rule: `mask_crop` is allowed for Duo ONLY when the two `2x` bbox
    crops do not overlap; otherwise use `mask_first`.
  - Guard: DO NOT use `embedding_ref` for Trio (Gate 1 measured 144/192
    misrouted frames and audio re-encoding). Kept callable only when passed
    explicitly for diagnostics/fallback.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Optional, Sequence, Union


PhotoSlot = Union[str, Path, Sequence[Union[str, Path]]]
SwapMode = Literal["mask_first", "mask_crop", "unmasked_one", "embedding_ref"]

DEFAULT_FACEFUSION_DIR = Path(os.environ.get("FACEFUSION_DIR", "/opt/facefusion"))
DEFAULT_VARIANT = "hyperswap_1c_256"
DEFAULT_PIXEL_BOOST = "512x512"
DEFAULT_SWAPPER_WEIGHT = 0.6
DEFAULT_OCCLUDER = "xseg_2"
DEFAULT_PARSER = "bisenet_resnet_34"
DEFAULT_TRACKER_SCORE = 0.3
DEFAULT_ENHANCER_MODEL = "gfpgan_1.4"
DEFAULT_ENHANCER_BLEND = 70
DEFAULT_EXPRESSION_MODEL = "live_portrait"
DEFAULT_EXPRESSION_FACTOR = 85
DEFAULT_FACE_MASK_REGIONS = [
    "skin",
    "left-eyebrow",
    "right-eyebrow",
    "left-eye",
    "right-eye",
    "nose",
    "mouth",
    "upper-lip",
    "lower-lip",
]
SUBTLE_FILM_GRADE_VF = "eq=contrast=1.03:saturation=1.02,unsharp=5:5:0.35:3:3:0.0,noise=alls=3:allf=t+u"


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
    peak_vram_mb: int = 0
    commands: list[list[str]] = field(default_factory=list)


def _sample_vram_mb() -> int:
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip():
            return max(int(line.strip()) for line in res.stdout.strip().splitlines() if line.strip().isdigit())
    except Exception:
        pass
    return 0


class _VramSampler:
    """Polls nvidia-smi in a background thread to capture peak VRAM in MiB."""

    def __init__(self, interval_s: float = 2.0) -> None:
        self.interval_s = interval_s
        self.peak_mb = 0
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def _poll(self) -> None:
        while not self._stop.is_set():
            self.peak_mb = max(self.peak_mb, _sample_vram_mb())
            self._stop.wait(self.interval_s)

    def __enter__(self) -> "_VramSampler":
        self.peak_mb = max(self.peak_mb, _sample_vram_mb())
        self._thread = threading.Thread(target=self._poll, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5.0)
        self.peak_mb = max(self.peak_mb, _sample_vram_mb())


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
        return [str(Path(slot).resolve())]
    paths = [str(Path(p).resolve()) for p in slot]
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
    frames_dir: Path,
    source_audio_video: Path,
    output_path: Path,
    fps: float,
    post_grade: Optional[str] = None,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    vf_args = ["-vf", SUBTLE_FILM_GRADE_VF] if post_grade == "film_subtle" else []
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
            *vf_args,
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
                raise RuntimeError("Truncated actor mask")
            else:
                gray = cv2.cvtColor(mask_bgr, cv2.COLOR_BGR2GRAY)
                if gray.shape[:2] != frame.shape[:2]:
                    gray = cv2.resize(gray, (frame.shape[1], frame.shape[0]))
                alpha = (gray.astype(np.float32) / 255.0)[..., None]
                out = (frame.astype(np.float32) * alpha).astype(np.uint8)
            cv2.imwrite(str(out_frames_dir / frame_file.name), out)
    finally:
        cap.release()


def _extract_crop_box(
    bbox: Sequence[int], width: int, height: int, crop_scale: float = 2.0
) -> tuple[int, int, int, int]:
    """Compute an even-dimension padded crop box around the target actor bbox."""
    x1, y1, x2, y2 = [float(v) for v in bbox]
    bw = max(32.0, x2 - x1)
    bh = max(32.0, y2 - y1)
    cx = (x1 + x2) * 0.5
    cy = (y1 + y2) * 0.5
    cw = min(float(width), max(256.0, bw * crop_scale))
    ch = min(float(height), max(256.0, bh * crop_scale))
    cx1 = int(round(max(0.0, min(width - cw, cx - cw * 0.5)))) & ~1
    cy1 = int(round(max(0.0, min(height - ch, cy - ch * 0.5)))) & ~1
    cx2 = min(width, cx1 + (int(round(cw)) & ~1))
    cy2 = min(height, cy1 + (int(round(ch)) & ~1))
    return cx1, cy1, cx2, cy2


def _extract_mask_crop_box(
    actor: dict[str, Any],
    meta_dir: Optional[Path],
    width: int,
    height: int,
    crop_scale: float = 2.0,
    feather_px: int = 24,
) -> tuple[int, int, int, int]:
    """Union the reference bbox crop with full-clip mask extent + feather padding.

    Prevents moving faces from clipping or entering the `_paste_cropped_swap`
    feather border on frames distant from `ref_frame`.
    """
    bx1, by1, bx2, by2 = _extract_crop_box(actor["bbox"], width, height, crop_scale=crop_scale)
    mask_rel = actor.get("mask_video_path")
    if not mask_rel:
        return bx1, by1, bx2, by2
    mask_path = Path(mask_rel)
    if not mask_path.is_absolute() and meta_dir is not None:
        mask_path = meta_dir / mask_path
    if not mask_path.is_file():
        return bx1, by1, bx2, by2

    import cv2  # type: ignore
    import numpy as np  # type: ignore

    cap = cv2.VideoCapture(str(mask_path))
    if not cap.isOpened():
        return bx1, by1, bx2, by2
    min_x, min_y, max_x, max_y = width, height, 0, 0
    found = False
    try:
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
            if gray.shape[:2] != (height, width):
                gray = cv2.resize(gray, (width, height))
            ys, xs = np.where(gray > 127)
            if xs.size:
                found = True
                min_x = min(min_x, int(xs.min()))
                max_x = max(max_x, int(xs.max()) + 1)
                min_y = min(min_y, int(ys.min()))
                max_y = max(max_y, int(ys.max()) + 1)
    finally:
        cap.release()
    if not found:
        return bx1, by1, bx2, by2

    ux1 = max(0, min(bx1, min_x - feather_px)) & ~1
    uy1 = max(0, min(by1, min_y - feather_px)) & ~1
    ux2 = min(width, (max(bx2, max_x + feather_px) + 1) & ~1)
    uy2 = min(height, (max(by2, max_y + feather_px) + 1) & ~1)
    if ux2 - ux1 < 2 or uy2 - uy1 < 2:
        return bx1, by1, bx2, by2
    return ux1, uy1, ux2, uy2


def _write_cropped_frames(
    src_frames_dir: Path, crop_box: tuple[int, int, int, int], out_frames_dir: Path
) -> None:
    """Variant b: crop around target actor bbox without blacking out context."""
    import cv2  # type: ignore

    x1, y1, x2, y2 = crop_box
    out_frames_dir.mkdir(parents=True, exist_ok=True)
    for frame_file in sorted(src_frames_dir.glob("*.png")):
        frame = cv2.imread(str(frame_file))
        if frame is None:
            continue
        cv2.imwrite(str(out_frames_dir / frame_file.name), frame[y1:y2, x1:x2])


def _paste_cropped_swap(
    base_frames_dir: Path,
    swapped_video_path: Path,
    crop_box: tuple[int, int, int, int],
    feather_px: int = 24,
) -> None:
    """Feather-paste swapped crop back onto the lossless base stack in-place."""
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    x1, y1, x2, y2 = crop_box
    cw, ch = x2 - x1, y2 - y1
    mask = np.ones((ch, cw), dtype=np.float32)
    f = max(2, min(feather_px, cw // 6, ch // 6))
    for i in range(f):
        w = (i + 1) / f
        mask[i, :] = np.minimum(mask[i, :], w)
        mask[ch - 1 - i, :] = np.minimum(mask[ch - 1 - i, :], w)
        mask[:, i] = np.minimum(mask[:, i], w)
        mask[:, cw - 1 - i] = np.minimum(mask[:, cw - 1 - i], w)
    alpha = mask[..., None]

    cap_sw = cv2.VideoCapture(str(swapped_video_path))
    if not cap_sw.isOpened():
        raise RuntimeError(f"Failed to open cropped swap output: {swapped_video_path}")
    try:
        for frame_file in sorted(base_frames_dir.glob("*.png")):
            ok, sw_frame = cap_sw.read()
            if not ok:
                break
            base = cv2.imread(str(frame_file))
            if base is None:
                continue
            if sw_frame.shape[:2] != (ch, cw):
                sw_frame = cv2.resize(sw_frame, (cw, ch))
            roi = base[y1:y2, x1:x2].astype(np.float32)
            base[y1:y2, x1:x2] = np.clip(
                sw_frame.astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255
            ).astype(np.uint8)
            cv2.imwrite(str(frame_file), base)
    finally:
        cap_sw.release()


def _composite_masked_swap(
    base_frames_dir: Path, swapped_video_path: Path, mask_video_path: Path
) -> None:
    """Alpha-blend actor i's swapped frames onto the lossless base stack in-place.

    Uses only the un-darkened interior of the input mask (gray >= 245, eroded
    and re-feathered inward) so feathered black pixels from `_apply_mask_to_frames`
    never bleed back as a dark premultiplied-alpha halo ring.
    """
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    cap_sw = cv2.VideoCapture(str(swapped_video_path))
    cap_mk = cv2.VideoCapture(str(mask_video_path))
    if not cap_sw.isOpened() or not cap_mk.isOpened():
        raise RuntimeError("Failed to open swapped video or mask video for compositing.")
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    try:
        for frame_file in sorted(base_frames_dir.glob("*.png")):
            ok_s, sw_frame = cap_sw.read()
            ok_m, mk_bgr = cap_mk.read()
            if not ok_s or not ok_m:
                raise RuntimeError("Truncated actor swap or mask")
            base = cv2.imread(str(frame_file))
            if base is None:
                continue
            if sw_frame.shape[:2] != base.shape[:2]:
                sw_frame = cv2.resize(sw_frame, (base.shape[1], base.shape[0]))
            gray = cv2.cvtColor(mk_bgr, cv2.COLOR_BGR2GRAY)
            if gray.shape[:2] != base.shape[:2]:
                gray = cv2.resize(gray, (base.shape[1], base.shape[0]))
            inner = (gray >= 245).astype(np.uint8) * 255
            inner = cv2.erode(inner, kernel, iterations=2)
            inner = cv2.GaussianBlur(inner, (31, 31), 0)
            alpha = (inner.astype(np.float32) / 255.0)[..., None]
            sw_f = sw_frame.astype(np.float32)
            base_f = base.astype(np.float32)
            ring = (inner > 8) & (inner < 240)
            if np.any(ring):
                delta = np.clip(base_f[ring].mean(axis=0) - sw_f[ring].mean(axis=0), -8.0, 8.0)
                sw_f = sw_f + delta
            blended = sw_f * alpha + base_f * (1.0 - alpha)
            cv2.imwrite(str(frame_file), np.clip(blended, 0, 255).astype(np.uint8))
    finally:
        cap_sw.release()
        cap_mk.release()


class _FaceFusion371Adapter:
    """Isolated adapter encapsulating every FaceFusion 3.7.1 CLI detail."""

    def __init__(self, ff_dir: Path = DEFAULT_FACEFUSION_DIR) -> None:
        self.ff_dir = ff_dir
        self.python_bin = os.environ.get("FACEFUSION_PYTHON", "python")
        self.last_peak_vram_mb = 0

    def build_headless_cmd(
        self,
        *,
        source_paths: list[str],
        target_path: Path,
        output_path: Path,
        variant: str,
        pixel_boost: str,
        selector_mode: str,
        execution_provider: str = "cuda",
        ref_frame: int = 0,
        ref_pos: int = 0,
        ref_distance: float = 0.3,
        gender_filter: Optional[str] = None,
        tracker_score: float = DEFAULT_TRACKER_SCORE,
        isolated: bool = False,
        expression_restorer: bool = False,
        expression_factor: int = DEFAULT_EXPRESSION_FACTOR,
        region_mask: bool = False,
        enhancer_model: str = DEFAULT_ENHANCER_MODEL,
        enhancer_blend: Optional[int] = None,
        swapper_weight: Optional[float] = None,
        face_mask_blur: Optional[float] = None,
    ) -> list[str]:
        processors = ["face_swapper"]
        if expression_restorer:
            processors.append("expression_restorer")
        if isolated:
            processors.append("face_enhancer")

        mask_types = ["box", "occlusion", *(["region"] if region_mask else [])]
        resolved_weight = DEFAULT_SWAPPER_WEIGHT if swapper_weight is None else swapper_weight

        cmd = [
            self.python_bin,
            str(self.ff_dir / "facefusion.py"),
            "headless-run",
            "--processors",
            *processors,
            *(["--expression-restorer-model", DEFAULT_EXPRESSION_MODEL, "--expression-restorer-factor", str(int(expression_factor))] if expression_restorer else []),
            *(["--face-enhancer-model", enhancer_model, *(["--face-enhancer-blend", str(int(enhancer_blend))] if enhancer_blend is not None else [])] if isolated else []),
            "--execution-providers",
            execution_provider,
            "--face-swapper-model",
            variant,
            "--face-swapper-pixel-boost",
            pixel_boost,
            "--face-swapper-weight",
            f"{resolved_weight:g}",
            "--face-mask-types",
            *mask_types,
            *(["--face-mask-regions", *DEFAULT_FACE_MASK_REGIONS] if region_mask else []),
            *(["--face-mask-blur", f"{face_mask_blur:g}"] if face_mask_blur is not None else []),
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
        with _VramSampler() as sampler:
            subprocess.run(
                [self.python_bin, str(self.ff_dir / "facefusion.py"), "--version"],
                check=True,
                capture_output=True,
                cwd=str(self.ff_dir),
            )
        self.last_peak_vram_mb = max(self.last_peak_vram_mb, sampler.peak_mb)
        return int((time.perf_counter() - t0) * 1000)

    def run(self, cmd: list[str]) -> int:
        t0 = time.perf_counter()
        with _VramSampler() as sampler:
            res = subprocess.run(cmd, cwd=str(self.ff_dir), capture_output=True, text=True)
        self.last_peak_vram_mb = max(self.last_peak_vram_mb, sampler.peak_mb)
        if res.returncode != 0:
            raise RuntimeError(
                f"FaceFusion 3.7.1 failed (exit {res.returncode}): {res.stderr[-1200:]}"
            )
        return int((time.perf_counter() - t0) * 1000)


def _load_metadata(meta_input: Union[str, Path, dict[str, Any]]) -> tuple[dict[str, Any], Optional[Path]]:
    if isinstance(meta_input, dict):
        return meta_input, None
    p = Path(meta_input)
    return json.loads(p.read_text(encoding="utf-8-sig")), p.parent


def swap(
    template_path: Union[str, Path],
    source_photos: Sequence[PhotoSlot],
    template_metadata: Union[str, Path, dict[str, Any]],
    output_path: Optional[Union[str, Path]] = None,
    *,
    mode: Optional[SwapMode] = None,
    variant: Optional[str] = None,
    pixel_boost: str = DEFAULT_PIXEL_BOOST,
    tracker_score: float = DEFAULT_TRACKER_SCORE,
    ref_distance: Optional[float] = None,
    execution_provider: str = "cuda",
    keep_temp: bool = False,
    expression_restorer: bool = False,
    expression_factor: int = DEFAULT_EXPRESSION_FACTOR,
    region_mask: bool = False,
    enhancer_model: str = DEFAULT_ENHANCER_MODEL,
    enhancer_blend: Optional[int] = None,
    swapper_weight: Optional[float] = None,
    face_mask_blur: Optional[float] = None,
    post_grade: Optional[str] = None,
) -> SwapResult:
    """Swap 1, 2, or 3 user photo slots onto a template MP4.

    `source_photos`: `[photo_A]`, `[photo_A, photo_B]`, or `[photo_A, photo_B, photo_C]`.
    Each slot may also be a list of 2+ photos for native embedding averaging.
    When `mode` is `None`, defaults to `"mask_crop"` for Solo (1 slot) and
    `"mask_first"` for Duo/Trio (2–3 slots). Avoid `embedding_ref` for Trio
    (Gate 1: 144/192 misrouted frames); kept callable only if explicitly passed.
    """
    tpl = Path(template_path).resolve()
    meta, meta_dir = _load_metadata(template_metadata)
    actors = meta.get("actors", [])
    if not (1 <= len(source_photos) <= 3):
        raise ValueError(f"source_photos must contain 1..3 slots (got {len(source_photos)})")
    if len(source_photos) > len(actors):
        raise ValueError(
            f"Provided {len(source_photos)} photo slots but template metadata defines {len(actors)} actor(s)."
        )

    resolved_mode: SwapMode = (
        mode if mode is not None else ("mask_crop" if len(source_photos) == 1 else "mask_first")
    )
    out_path = (Path(output_path) if output_path else tpl.with_name(f"{tpl.stem}_swapped.mp4")).resolve()
    adapter = _FaceFusion371Adapter()
    t_total = time.perf_counter()
    work_dir = Path(tempfile.mkdtemp(prefix="peach_swap_"))
    commands: list[list[str]] = []
    per_actor_ms: list[int] = []
    peak_disk = 0
    peak_vram = _sample_vram_mb()
    chosen_variant = variant or actors[0].get("best_hyperswap_variant", DEFAULT_VARIANT)

    # Deterministic composite order: ascending z_order (background -> foreground)
    ordered_pairs = sorted(
        list(enumerate(source_photos)),
        key=lambda pair: int(actors[pair[0]].get("z_order", pair[0])),
    )

    try:
        startup_ms = adapter.measure_cold_startup_ms()
        peak_vram = max(peak_vram, adapter.last_peak_vram_mb)
        base_frames = work_dir / "base_frames"
        fps = _extract_png_sequence(tpl, base_frames)
        peak_disk = max(peak_disk, _dir_size_bytes(work_dir))

        if resolved_mode == "mask_first":
            for idx, slot in ordered_pairs:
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
                    isolated=True,
                    selector_mode="one",  # single isolated face inside mask!
                    execution_provider=execution_provider,
                    tracker_score=tracker_score,
                    expression_restorer=expression_restorer,
                    expression_factor=expression_factor,
                    region_mask=region_mask,
                    enhancer_model=enhancer_model,
                    enhancer_blend=enhancer_blend,
                    swapper_weight=swapper_weight,
                    face_mask_blur=face_mask_blur,
                )
                commands.append(cmd)
                elapsed = adapter.run(cmd)
                per_actor_ms.append(elapsed)
                peak_disk = max(peak_disk, _dir_size_bytes(work_dir))
                peak_vram = max(peak_vram, adapter.last_peak_vram_mb, _sample_vram_mb())

                _composite_masked_swap(base_frames, actor_video_out, mask_path)
                shutil.rmtree(actor_frames, ignore_errors=True)
                actor_video_in.unlink(missing_ok=True)
                actor_video_out.unlink(missing_ok=True)

            _encode_png_sequence(base_frames, tpl, out_path, fps, post_grade=post_grade)
        elif resolved_mode == "mask_crop":
            w = int(meta.get("width", 1920))
            h = int(meta.get("height", 1080))
            for idx, slot in ordered_pairs:
                actor = actors[idx]
                src_list = _normalize_photo_slot(slot)
                crop_box = _extract_mask_crop_box(actor, meta_dir, w, h, crop_scale=2.0)
                actor_frames = work_dir / f"actor_{idx + 1}_crop"
                actor_video_in = work_dir / f"actor_{idx + 1}_crop_in.mp4"
                actor_video_out = work_dir / f"actor_{idx + 1}_crop_out.mp4"
                _write_cropped_frames(base_frames, crop_box, actor_frames)
                _encode_png_sequence(actor_frames, tpl, actor_video_in, fps)

                actor_variant = variant or actor.get("best_hyperswap_variant", DEFAULT_VARIANT)
                cmd = adapter.build_headless_cmd(
                    source_paths=src_list,
                    target_path=actor_video_in,
                    output_path=actor_video_out,
                    variant=actor_variant,
                    pixel_boost=pixel_boost,
                    isolated=True,
                    selector_mode="one",
                    execution_provider=execution_provider,
                    tracker_score=tracker_score,
                    expression_restorer=expression_restorer,
                    expression_factor=expression_factor,
                    region_mask=region_mask,
                    enhancer_model=enhancer_model,
                    enhancer_blend=enhancer_blend,
                    swapper_weight=swapper_weight,
                    face_mask_blur=face_mask_blur,
                )
                commands.append(cmd)
                elapsed = adapter.run(cmd)
                per_actor_ms.append(elapsed)
                peak_disk = max(peak_disk, _dir_size_bytes(work_dir))
                peak_vram = max(peak_vram, adapter.last_peak_vram_mb, _sample_vram_mb())

                _paste_cropped_swap(base_frames, actor_video_out, crop_box)
                shutil.rmtree(actor_frames, ignore_errors=True)
                actor_video_in.unlink(missing_ok=True)
                actor_video_out.unlink(missing_ok=True)

            _encode_png_sequence(base_frames, tpl, out_path, fps, post_grade=post_grade)
        elif resolved_mode == "unmasked_one":
            if len(source_photos) != 1:
                raise ValueError("unmasked_one supports Solo (1 photo slot) only.")
            src_list = _normalize_photo_slot(source_photos[0])
            cmd = adapter.build_headless_cmd(
                source_paths=src_list,
                target_path=tpl,
                output_path=out_path,
                variant=chosen_variant,
                pixel_boost=pixel_boost,
                selector_mode="one",
                execution_provider=execution_provider,
                tracker_score=tracker_score,
            )
            commands.append(cmd)
            elapsed = adapter.run(cmd)
            per_actor_ms.append(elapsed)
            peak_disk = max(peak_disk, _dir_size_bytes(work_dir))
            peak_vram = max(peak_vram, adapter.last_peak_vram_mb, _sample_vram_mb())
        else:
            # embedding_ref fallback: distinct output_path per pass (avoids FF 3.7.1 concat bug!)
            current_target = tpl
            for step_i, (idx, slot) in enumerate(ordered_pairs):
                actor = actors[idx]
                src_list = _normalize_photo_slot(slot)
                pass_out = work_dir / f"pass_{step_i + 1}.mp4" if step_i < len(ordered_pairs) - 1 else out_path
                actor_variant = variant or actor.get("best_hyperswap_variant", DEFAULT_VARIANT)
                dist = ref_distance if ref_distance is not None else float(actor.get("ref_face_distance", 0.3))
                cmd = adapter.build_headless_cmd(
                    source_paths=src_list,
                    target_path=current_target,
                    output_path=pass_out,
                    variant=actor_variant,
                    pixel_boost=pixel_boost,
                    selector_mode="reference",
                    execution_provider=execution_provider,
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
                peak_vram = max(peak_vram, adapter.last_peak_vram_mb, _sample_vram_mb())
                current_target = pass_out

        total_ms = int((time.perf_counter() - t_total) * 1000)
        return SwapResult(
            output_path=str(out_path),
            mode=resolved_mode,
            actor_count=len(source_photos),
            variant=chosen_variant,
            pixel_boost=pixel_boost,
            startup_ms=startup_ms,
            per_actor_ms=per_actor_ms,
            total_ms=total_ms,
            peak_disk_bytes=peak_disk,
            peak_vram_mb=peak_vram,
            commands=commands,
        )
    finally:
        if not keep_temp:
            shutil.rmtree(work_dir, ignore_errors=True)
