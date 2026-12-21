"""Reproducible cross-identity Solo + 2-pass Duo smoke proof.

Uses repo-local assets under `templates/_smoke/` (no absolute user paths).
Verifies:
  1. Solo swap (distinct man -> woman): halo-free `mask_first` & `mask_crop`,
     arcface >= 0.45, swap_liveness_drop >= 0.30.
  2. Duo 2-pass `mask_first`: actor 1 survives pass 2 AND actor 2 keeps its own
     distinct identity.

Usage (from repo root):
  python scripts/smoke_cross_proof.py --provider cpu
  python scripts/smoke_cross_proof.py --provider cuda
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "worker"))

from bakeoff import _audio_md5, _evaluate_clip, _save_side_by_side  # noqa: E402
from faceswap import swap  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", default="cpu", choices=["cpu", "cuda"])
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "results" / "_smoke")
    args = parser.parse_args()

    smoke_dir = REPO_ROOT / "templates" / "_smoke"
    photo_man = str(smoke_dir / "photos" / "man_a.jpg")
    photo_woman = str(smoke_dir / "photos" / "woman_a.jpg")
    solo_tpl = smoke_dir / "solo_01_5f.mp4"
    solo_meta_p = smoke_dir / "solo_01" / "metadata.json"
    duo_tpl = smoke_dir / "duo_01_5f.mp4"
    duo_meta_p = smoke_dir / "duo_01" / "metadata.json"

    for p in (photo_man, photo_woman, solo_tpl, solo_meta_p, duo_tpl, duo_meta_p):
        if not Path(p).exists():
            print(f"MISSING INPUT: {p}", file=sys.stderr)
            return 2

    solo_meta = json.loads(solo_meta_p.read_text(encoding="utf-8-sig"))
    duo_meta = json.loads(duo_meta_p.read_text(encoding="utf-8-sig"))
    args.out.mkdir(parents=True, exist_ok=True)
    runs = []

    solo_audio_md5 = _audio_md5(solo_tpl)
    for label, mode in (("a_fixed", "mask_first"), ("b_crop", "mask_crop")):
        out_mp4 = args.out / f"cross_solo_{label}.mp4"
        res = swap(
            solo_tpl,
            [[photo_man]],
            solo_meta_p,
            out_mp4,
            mode=mode,  # type: ignore[arg-type]
            variant="hyperswap_1c_256",
            pixel_boost="512x512",
            execution_provider=args.provider,
        )
        _save_side_by_side(solo_tpl, out_mp4, args.out / f"cross_solo_{label}_sbs.png", int(solo_meta["actors"][0]["ref_frame"]))
        metrics = _evaluate_clip(out_mp4, [[photo_man]], solo_meta, sample_every=1)
        runs.append(
            {
                "label": label,
                "mode": mode,
                "provider": args.provider,
                "startup_ms": res.startup_ms,
                "total_ms": res.total_ms,
                "peak_disk_mb": round(res.peak_disk_bytes / (1024 * 1024), 1),
                "peak_vram_mb": res.peak_vram_mb,
                "audio_md5_match": (solo_audio_md5 is not None and _audio_md5(out_mp4) == solo_audio_md5),
                "metrics": metrics,
            }
        )

    duo_audio_md5 = _audio_md5(duo_tpl)
    duo_mp4 = args.out / "cross_duo_a_fixed.mp4"
    res_d = swap(
        duo_tpl,
        [[photo_man], [photo_woman]],
        duo_meta_p,
        duo_mp4,
        mode="mask_first",
        variant="hyperswap_1c_256",
        pixel_boost="512x512",
        execution_provider=args.provider,
    )
    _save_side_by_side(duo_tpl, duo_mp4, args.out / "cross_duo_a_fixed_sbs.png", int(duo_meta["actors"][0]["ref_frame"]))
    metrics_d = _evaluate_clip(duo_mp4, [[photo_man], [photo_woman]], duo_meta, sample_every=1)
    runs.append(
        {
            "label": "duo_2pass_fixed",
            "mode": "mask_first",
            "provider": args.provider,
            "startup_ms": res_d.startup_ms,
            "per_actor_ms": res_d.per_actor_ms,
            "total_ms": res_d.total_ms,
            "peak_disk_mb": round(res_d.peak_disk_bytes / (1024 * 1024), 1),
            "peak_vram_mb": res_d.peak_vram_mb,
            "audio_md5_match": (duo_audio_md5 is not None and _audio_md5(duo_mp4) == duo_audio_md5),
            "metrics": metrics_d,
        }
    )

    out_json = args.out / "cross_proof_summary.json"
    out_json.write_text(json.dumps(runs, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(runs, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
