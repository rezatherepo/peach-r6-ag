"""Pure offline QA calibration helpers matching worker/frame_quality.py and lib/server/renders/quality.ts."""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np

from frame_quality import EXPRESSION_MIN_MOTION, EXPRESSION_WINDOW_FRAMES

METRIC_KEYS = (
    "similarity",
    "margin",
    "flicker",
    "jitter",
    "seam",
    "skinDelta",
    "expressionRetention",
)

LOWER_BOUND_METRICS = ("similarity", "margin", "expressionRetention")
UPPER_BOUND_METRICS = ("flicker", "jitter", "seam", "skinDelta")

DEFAULT_CURRENT_LIMITS: dict[str, float] = {
    "similarity": 0.6,
    "margin": 0.1,
    "flicker": 1.0,
    "jitter": 1.0,
    "seam": 1.0,
    "skinDelta": 1.0,
    "expressionRetention": 0.5,
}


def _motion(delta: np.ndarray) -> float:
    return float(np.linalg.norm(delta - delta.mean(axis=0)))


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.clip(np.dot(a, b), -1.0, 1.0))


def compute_metrics_from_intermediates(
    crops: np.ndarray,
    target_points: np.ndarray,
    source_points: np.ndarray,
    target_embs: np.ndarray,
    orig_embs: np.ndarray,
    ref_emb: np.ndarray,
    inner_means: np.ndarray,
    outer_means: np.ndarray,
    extra_other_embs: Sequence[np.ndarray] = (),
) -> list[dict[str, float | int]]:
    """Recompute per-frame metrics from cached intermediates using exact frame_quality._measure math."""
    n_frames = int(crops.shape[0])
    rows: list[dict[str, float | int]] = []
    history: list[tuple[np.ndarray, np.ndarray]] = []
    last_crop: np.ndarray | None = None
    last_points: np.ndarray | None = None
    last_source: np.ndarray | None = None

    for idx in range(n_frames):
        crop = crops[idx]
        points = target_points[idx]
        src_pts = source_points[idx]
        own = target_embs[idx]
        orig = orig_embs[idx]

        others = [_cosine(own, v) for v in extra_other_embs]
        others.append(_cosine(own, orig))
        arc = _cosine(own, ref_emb)
        runner = max(others)

        flicker, jitter, retention = 0.0, 0.0, 1.0
        if last_crop is not None and last_points is not None and last_source is not None:
            flicker = float(np.abs(crop - last_crop).mean())
            change = points - last_points
            expected = src_pts - last_source
            jitter = float(np.abs(change - expected).mean())
            base_points, base_source = history[0]
            window_expected = src_pts - base_source
            w_exp = _motion(window_expected)
            if w_exp > EXPRESSION_MIN_MOTION:
                retention = float(min(1.0, _motion(points - base_points) / w_exp))

        history = (history + [(points, src_pts)])[-EXPRESSION_WINDOW_FRAMES:]
        last_crop, last_points, last_source = crop, points, src_pts

        inner_rgb = inner_means[idx].astype(float)
        outer_rgb = outer_means[idx].astype(float)
        seam = float(abs(float(inner_rgb.mean()) - float(outer_rgb.mean())) / 255.0)
        skin_delta = float(np.linalg.norm(inner_rgb - outer_rgb) / 255.0)

        rows.append(
            {
                "index": idx,
                "arcfaceCosine": arc,
                "runnerUpCosine": runner,
                "margin": arc - runner,
                "flicker": flicker,
                "jitter": jitter,
                "seam": seam,
                "skinDelta": skin_delta,
                "expressionRetention": retention,
            }
        )
    return rows


def generate_negative_sets(
    intermediates: Mapping[str, np.ndarray],
    wrong_ref_emb: np.ndarray,
    cross_identity_emb: np.ndarray,
) -> dict[str, list[dict[str, float | int]]]:
    """Build deterministic N1..N5 negative metric series from cached positive intermediates."""
    crops = intermediates["crops"]
    target_points = intermediates["target_points"]
    source_points = intermediates["source_points"]
    target_embs = intermediates["target_embs"]
    orig_embs = intermediates["orig_embs"]
    ref_emb = intermediates["ref_emb"]
    inner_means = intermediates["inner_means"]
    outer_means = intermediates["outer_means"]
    target_scales = intermediates["target_scales"]
    n_frames = int(crops.shape[0])

    # N1a: wrong reference (Identity C)
    n1_wrong_c = compute_metrics_from_intermediates(
        crops, target_points, source_points, target_embs, orig_embs, wrong_ref_emb, inner_means, outer_means
    )
    # N1b: cross-identity (other clip's distinct identity embedding)
    n1_cross = compute_metrics_from_intermediates(
        crops, target_points, source_points, target_embs, orig_embs, cross_identity_emb, inner_means, outer_means
    )

    # N2: frozen expression (target landmarks locked to frame 0, source motion unchanged)
    frozen_points = np.repeat(target_points[0:1], n_frames, axis=0)
    n2_frozen = compute_metrics_from_intermediates(
        crops, frozen_points, source_points, target_embs, orig_embs, ref_emb, inner_means, outer_means
    )

    # N3: half-dampened expression (target non-rigid motion scaled 0.5 around frame 0)
    half_points = target_points[0:1] + 0.5 * (target_points - target_points[0:1])
    n3_half = compute_metrics_from_intermediates(
        crops, half_points, source_points, target_embs, orig_embs, ref_emb, inner_means, outer_means
    )

    # N4: temporal jitter (+-2 px alternating landmark shift) + flicker (+-3/255 alternating crop offset)
    signs = np.where((np.arange(n_frames) % 2) == 0, 1.0, -1.0)
    jitter_points = target_points.copy()
    for i in range(n_frames):
        scale = np.maximum(target_scales[i], 1.0)
        jitter_points[i] = target_points[i] + signs[i] * (2.0 / scale)
    flicker_crops = np.clip(crops + (signs[:, None, None, None] * (3.0 / 255.0)), 0.0, 1.0)
    n4_jitter_flicker = compute_metrics_from_intermediates(
        flicker_crops, jitter_points, source_points, target_embs, orig_embs, ref_emb, inner_means, outer_means
    )

    # N5: boundary seam (+-8/255 mean offset on inner/outer boundary colour stats)
    n5_inner = np.clip(inner_means + 8.0, 0.0, 255.0)
    n5_outer = np.clip(outer_means - 8.0, 0.0, 255.0)
    n5_seam = compute_metrics_from_intermediates(
        crops, target_points, source_points, target_embs, orig_embs, ref_emb, n5_inner, n5_outer
    )

    return {
        "N1_wrong_ref_C": n1_wrong_c,
        "N1_cross_identity": n1_cross,
        "N2_frozen_expression": n2_frozen,
        "N3_half_dampened": n3_half,
        "N4_temporal_jitter_flicker": n4_jitter_flicker,
        "N5_boundary_seam": n5_seam,
    }


def summarize_distribution(frames: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, float]]:
    """Compute min/p05/p25/median/p75/p95/max for each of the 7 QA metrics."""
    field_map = {
        "similarity": lambda f: float(f["arcfaceCosine"]),
        "margin": lambda f: float(f.get("margin", float(f["arcfaceCosine"]) - float(f["runnerUpCosine"]))),
        "flicker": lambda f: float(f["flicker"]),
        "jitter": lambda f: float(f["jitter"]),
        "seam": lambda f: float(f["seam"]),
        "skinDelta": lambda f: float(f["skinDelta"]),
        "expressionRetention": lambda f: float(f["expressionRetention"]),
    }
    summary: dict[str, dict[str, float]] = {}
    for key in METRIC_KEYS:
        vals = np.array([field_map[key](f) for f in frames], dtype=float)
        if vals.size == 0:
            summary[key] = {k: 0.0 for k in ("min", "p05", "p25", "median", "p75", "p95", "max")}
            continue
        p05, p25, med, p75, p95 = np.percentile(vals, [5, 25, 50, 75, 95])
        summary[key] = {
            "min": round(float(vals.min()), 6),
            "p05": round(float(p05), 6),
            "p25": round(float(p25), 6),
            "median": round(float(med), 6),
            "p75": round(float(p75), 6),
            "p95": round(float(p95), 6),
            "max": round(float(vals.max()), 6),
        }
    return summary


def frame_reject_reason(frame: Mapping[str, Any], limits: Mapping[str, float]) -> str | None:
    """Exact per-frame rejection precedence matching lib/server/renders/quality.ts rejectReason."""
    sim = float(frame["arcfaceCosine"])
    runner = float(frame["runnerUpCosine"])
    if sim <= float(limits["similarity"]) or (sim - runner) < float(limits["margin"]):
        return "identity"
    if float(frame["flicker"]) > float(limits["flicker"]) or float(frame["jitter"]) > float(limits["jitter"]):
        return "motion"
    if float(frame["seam"]) > float(limits["seam"]) or float(frame["skinDelta"]) > float(limits["skinDelta"]):
        return "boundary"
    if float(frame["expressionRetention"]) < float(limits["expressionRetention"]):
        return "expression"
    return None


def evaluate_clip_gate(frames: Sequence[Mapping[str, Any]], limits: Mapping[str, float]) -> dict[str, Any]:
    """Evaluate frame-level reject-reason counts and full-clip rejectReason (score assumed >= 85)."""
    counts = {"identity": 0, "motion": 0, "boundary": 0, "expression": 0}
    clip_reason: str | None = None
    rejected_frames = 0
    for f in frames:
        reason = frame_reject_reason(f, limits)
        if reason is not None:
            counts[reason] += 1
            rejected_frames += 1
            if clip_reason is None:
                clip_reason = reason
    n_frames = len(frames)
    return {
        "n_frames": n_frames,
        "rejected_frames": rejected_frames,
        "rejected_rate": round(rejected_frames / n_frames, 6) if n_frames else 0.0,
        "frame_reject_counts": counts,
        "clip_reject_reason": clip_reason,
        "clip_passed": clip_reason is None,
    }


def _round_to_step(value: float, step: float, mode: str = "nearest") -> float:
    scaled = value / step
    if mode == "floor":
        out = math.floor(scaled + 1e-12) * step
    elif mode == "ceil":
        out = math.ceil(scaled - 1e-12) * step
    else:
        out = round(scaled) * step
    decimals = max(0, int(round(-math.log10(step))))
    return round(out, decimals)


def select_provisional_cutoffs(
    cal_positive: Sequence[Mapping[str, Any]],
    cal_negatives: Mapping[str, Sequence[Mapping[str, Any]]],
    current_limits: Mapping[str, float] = DEFAULT_CURRENT_LIMITS,
) -> tuple[dict[str, float], dict[str, dict[str, Any]]]:
    """Select provisional cutoffs strictly on the calibration split.

    Rules:
    - Lower-bound metrics (similarity, margin, expressionRetention): rounded midpoint
      between worst positive and highest-scoring negative that must fail (worst-case
      frame of that negative clip, i.e. min across frames), capped at (worst_pos - 0.05)
      and never looser than current limits if positive allows.
    - Upper-bound metrics (flicker, jitter, seam, skinDelta): lowest round cutoff that
      rejects its negative (strictly below negative's max frame) while >= 4x worst
      positive and never looser than current limits. If 4x worst positive already
      exceeds the negative's max (no feasible cutoff satisfies both), keep the tightest
      safe round value >= 4x worst positive (capped at current limit) and flag it.
    """
    pos_dist = summarize_distribution(cal_positive)
    neg_dists = {name: summarize_distribution(frames) for name, frames in cal_negatives.items()}

    candidate: dict[str, float] = {}
    rationale: dict[str, dict[str, Any]] = {}

    # Lower-bound: similarity, margin (vs N1), expressionRetention (vs N2 + N3)
    lower_specs = [
        ("similarity", ["N1_wrong_ref_C", "N1_cross_identity"], 0.01),
        ("margin", ["N1_wrong_ref_C", "N1_cross_identity"], 0.01),
        ("expressionRetention", ["N2_frozen_expression", "N3_half_dampened"], 0.01),
    ]
    for metric, neg_names, step in lower_specs:
        worst_pos = pos_dist[metric]["min"]
        # For a negative clip to be rejected on at least one frame, threshold must exceed its min frame.
        # Highest-scoring negative that must fail = max over negative clips of each negative's min frame.
        neg_mins = {n: neg_dists[n][metric]["min"] for n in neg_names if n in neg_dists}
        hardest_neg = max(neg_mins.values())
        cap = worst_pos - 0.05
        midpoint = (worst_pos + hardest_neg) / 2.0
        raw_pick = min(midpoint, cap)
        chosen = _round_to_step(raw_pick, step, mode="floor")
        chosen = max(chosen, float(current_limits[metric]))
        if chosen > cap:
            chosen = _round_to_step(cap, step, mode="floor")
        candidate[metric] = chosen
        rationale[metric] = {
            "direction": "lower_bound",
            "worst_positive": worst_pos,
            "hardest_negative_clip_min": hardest_neg,
            "negative_clip_mins": neg_mins,
            "cap_worst_pos_minus_0_05": round(cap, 6),
            "midpoint": round(midpoint, 6),
            "chosen": chosen,
            "current": float(current_limits[metric]),
            "rejects_hardest_negative": chosen > hardest_neg,
        }

    # Upper-bound: flicker, jitter (vs N4), seam, skinDelta (vs N5)
    upper_specs = [
        ("flicker", "N4_temporal_jitter_flicker", 0.01),
        ("jitter", "N4_temporal_jitter_flicker", 0.005),
        ("seam", "N5_boundary_seam", 0.01),
        ("skinDelta", "N5_boundary_seam", 0.01),
    ]
    for metric, neg_name, step in upper_specs:
        worst_pos = pos_dist[metric]["max"]
        neg_max = neg_dists[neg_name][metric]["max"]
        floor_4x = 4.0 * worst_pos
        cur = float(current_limits[metric])
        lowest_safe = min(cur, _round_to_step(floor_4x, step, mode="ceil"))
        feasible = lowest_safe < neg_max
        chosen = lowest_safe
        candidate[metric] = chosen
        rationale[metric] = {
            "direction": "upper_bound",
            "worst_positive": worst_pos,
            "floor_4x_positive": round(floor_4x, 6),
            "negative_clip_max": neg_max,
            "negative_name": neg_name,
            "chosen": chosen,
            "current": cur,
            "rejects_negative": chosen < neg_max,
            "feasible_under_4x_guardrail": feasible,
        }

    return candidate, rationale
