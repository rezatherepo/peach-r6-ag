"""Unit tests for worker/qa_calibration.py (parity with frame_quality._measure, negatives, cutoffs, gates)."""

from __future__ import annotations

from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from frame_quality import EXPRESSION_MIN_MOTION, _features, _measure
from qa_calibration import (
    DEFAULT_CURRENT_LIMITS,
    compute_metrics_from_intermediates,
    evaluate_clip_gate,
    frame_reject_reason,
    generate_negative_sets,
    select_provisional_cutoffs,
    summarize_distribution,
)


def _synthetic_intermediates(n_frames: int = 12):
    """Build deterministic non-degenerate 106-landmark synthetic clip with smooth expression motion."""
    rng = np.random.default_rng(42)
    mask = np.zeros((160, 160), dtype=np.uint8)
    mask[30:130, 30:130] = 1
    kernel = np.ones((5, 5), np.uint8)
    inner = mask & ~cv2.erode(mask, kernel)
    outer = cv2.dilate(mask, kernel) & ~mask

    angles = np.linspace(0, 2 * np.pi, 106, endpoint=False)
    base_lmk = np.column_stack([80.0 + 28.0 * np.cos(angles), 80.0 + 34.0 * np.sin(angles)])
    ref_emb = np.zeros(512, dtype=np.float32)
    ref_emb[0] = 1.0
    orig_emb = np.zeros(512, dtype=np.float32)
    orig_emb[1] = 1.0
    wrong_emb = np.zeros(512, dtype=np.float32)
    wrong_emb[2] = 1.0

    crops, t_pts, s_pts, t_embs, o_embs, in_m, out_m, scales = [], [], [], [], [], [], [], []
    direct_rows = []
    previous = None

    for i in range(n_frames):
        # Smooth expression smile opening across frames
        delta = np.zeros((106, 2), dtype=float)
        delta[48:68, 1] = 0.8 * i  # mouth landmarks move smoothly
        src_lmk = base_lmk + delta
        tgt_lmk = base_lmk + delta * 0.9

        img = np.full((160, 160, 3), 120 + (i % 3), dtype=np.uint8)
        img[mask > 0] = 122 + (i % 3)

        # Slightly tilted swapped embedding (~0.85 sim to ref, ~0.20 to orig)
        t_emb = np.zeros(512, dtype=np.float32)
        t_emb[0] = 0.85
        t_emb[1] = 0.20
        t_emb[3] = float(np.sqrt(max(0.0, 1.0 - 0.85**2 - 0.20**2)))

        bbox = np.array([30.0, 30.0, 130.0, 130.0])
        orig_face = SimpleNamespace(kps=np.full((5, 2), 80.0), bbox=bbox, landmark_2d_106=src_lmk, normed_embedding=orig_emb)
        tgt_face = SimpleNamespace(kps=np.full((5, 2), 80.0), bbox=bbox, landmark_2d_106=tgt_lmk, normed_embedding=t_emb)

        crop, tp = _features(tgt_face, img)
        _, sp = _features(orig_face, img)
        direct, previous = _measure(img, mask, tgt_face, (sp, orig_emb), [ref_emb], 0, previous)
        direct_rows.append({"index": i, **direct})

        centered = tgt_lmk - tgt_lmk.mean(axis=0)
        rms = float(np.sqrt(np.mean(np.sum(centered * centered, axis=1))))

        crops.append(crop)
        t_pts.append(tp)
        s_pts.append(sp)
        t_embs.append(t_emb)
        o_embs.append(orig_emb)
        in_m.append(img[inner > 0].astype(float).mean(axis=0))
        out_m.append(img[outer > 0].astype(float).mean(axis=0))
        scales.append(np.array([rms * 3.6, rms * 3.6], dtype=float))

    arrs = {
        "crops": np.stack(crops),
        "target_points": np.stack(t_pts),
        "source_points": np.stack(s_pts),
        "target_embs": np.stack(t_embs),
        "orig_embs": np.stack(o_embs),
        "ref_emb": ref_emb,
        "inner_means": np.stack(in_m),
        "outer_means": np.stack(out_m),
        "target_scales": np.stack(scales),
    }
    _ = rng
    return arrs, direct_rows, wrong_emb


def test_recomputed_metrics_match_frame_quality_measure_within_1e6():
    arrs, direct_rows, _ = _synthetic_intermediates(12)
    recomputed = compute_metrics_from_intermediates(
        arrs["crops"],
        arrs["target_points"],
        arrs["source_points"],
        arrs["target_embs"],
        arrs["orig_embs"],
        arrs["ref_emb"],
        arrs["inner_means"],
        arrs["outer_means"],
    )
    assert len(recomputed) == len(direct_rows) == 12
    for d, r in zip(direct_rows, recomputed, strict=True):
        for k in ("arcfaceCosine", "runnerUpCosine", "flicker", "jitter", "seam", "skinDelta", "expressionRetention"):
            assert abs(float(d[k]) - float(r[k])) < 1e-6, f"Mismatch on {k} frame {d['index']}: {d[k]} vs {r[k]}"


def test_negatives_trigger_expected_metric_degradations_and_cutoff_selection():
    arrs, _, wrong_emb = _synthetic_intermediates(12)
    cross_emb = np.zeros(512, dtype=np.float32)
    cross_emb[4] = 1.0

    pos = compute_metrics_from_intermediates(
        arrs["crops"],
        arrs["target_points"],
        arrs["source_points"],
        arrs["target_embs"],
        arrs["orig_embs"],
        arrs["ref_emb"],
        arrs["inner_means"],
        arrs["outer_means"],
    )
    negs = generate_negative_sets(arrs, wrong_ref_emb=wrong_emb, cross_identity_emb=cross_emb)

    pos_dist = summarize_distribution(pos)
    n1_dist = summarize_distribution(negs["N1_wrong_ref_C"])
    n2_dist = summarize_distribution(negs["N2_frozen_expression"])
    n3_dist = summarize_distribution(negs["N3_half_dampened"])
    n4_dist = summarize_distribution(negs["N4_temporal_jitter_flicker"])
    n5_dist = summarize_distribution(negs["N5_boundary_seam"])

    # N1 wrong identity drops cosine to ~0 and margin < 0
    assert n1_dist["similarity"]["max"] < 0.05
    assert n1_dist["margin"]["max"] < 0.0
    # N2 frozen expression hits 0.0 on active frames; N3 half-dampened is ~0.5x positive
    assert n2_dist["expressionRetention"]["min"] == 0.0
    assert 0.40 <= n3_dist["expressionRetention"]["min"] <= 0.50
    # N4 jitter+flicker jumps well above positive
    assert n4_dist["jitter"]["max"] > pos_dist["jitter"]["max"] * 5
    assert n4_dist["flicker"]["max"] > pos_dist["flicker"]["max"] * 2
    # N5 boundary seam jumps well above positive
    assert n5_dist["seam"]["max"] > pos_dist["seam"]["max"] * 4
    assert n5_dist["skinDelta"]["max"] > pos_dist["skinDelta"]["max"] * 4

    candidate, rationale = select_provisional_cutoffs(pos, negs, DEFAULT_CURRENT_LIMITS)
    # Positive must have 0 false rejects under both current and candidate limits
    assert evaluate_clip_gate(pos, DEFAULT_CURRENT_LIMITS)["rejected_frames"] == 0
    assert evaluate_clip_gate(pos, candidate)["rejected_frames"] == 0

    # Candidate must obey caps: lower bounds <= worst_pos - 0.05, upper bounds >= 4x worst_pos & <= current
    assert candidate["similarity"] <= pos_dist["similarity"]["min"] - 0.05 + 1e-9
    assert candidate["margin"] <= pos_dist["margin"]["min"] - 0.05 + 1e-9
    assert candidate["expressionRetention"] <= pos_dist["expressionRetention"]["min"] - 0.05 + 1e-9
    for u in ("flicker", "jitter", "seam", "skinDelta"):
        assert candidate[u] <= DEFAULT_CURRENT_LIMITS[u]
        assert candidate[u] >= 4.0 * pos_dist[u]["max"] - 1e-9

    # Candidate catches N1, N2, N3, N4, and N5 on this clean synthetic clip
    assert evaluate_clip_gate(negs["N1_wrong_ref_C"], candidate)["clip_reject_reason"] == "identity"
    assert evaluate_clip_gate(negs["N2_frozen_expression"], candidate)["clip_reject_reason"] == "expression"
    assert evaluate_clip_gate(negs["N3_half_dampened"], candidate)["clip_reject_reason"] == "expression"
    assert evaluate_clip_gate(negs["N4_temporal_jitter_flicker"], candidate)["clip_reject_reason"] == "motion"
    assert evaluate_clip_gate(negs["N5_boundary_seam"], candidate)["clip_reject_reason"] == "boundary"
    assert rationale["seam"]["rejects_negative"] is True


def test_frame_reject_reason_matches_quality_ts_boundaries_and_precedence():
    limits = DEFAULT_CURRENT_LIMITS
    base = {
        "arcfaceCosine": 0.75,
        "runnerUpCosine": 0.30,
        "flicker": 0.02,
        "jitter": 0.005,
        "seam": 0.01,
        "skinDelta": 0.02,
        "expressionRetention": 0.80,
    }
    assert frame_reject_reason(base, limits) is None
    # Exact boundary: arcfaceCosine <= similarity rejects; margin < margin rejects
    assert frame_reject_reason({**base, "arcfaceCosine": 0.6}, limits) == "identity"
    assert frame_reject_reason({**base, "arcfaceCosine": 0.61, "runnerUpCosine": 0.511}, limits) == "identity"
    assert frame_reject_reason({**base, "flicker": 1.0001}, limits) == "motion"
    assert frame_reject_reason({**base, "jitter": 1.0001}, limits) == "motion"
    assert frame_reject_reason({**base, "seam": 1.0001}, limits) == "boundary"
    assert frame_reject_reason({**base, "skinDelta": 1.0001}, limits) == "boundary"
    assert frame_reject_reason({**base, "expressionRetention": 0.4999}, limits) == "expression"
    # Precedence: identity > motion > boundary > expression
    assert frame_reject_reason({**base, "arcfaceCosine": 0.5, "flicker": 2.0, "seam": 2.0, "expressionRetention": 0.0}, limits) == "identity"
    assert frame_reject_reason({**base, "flicker": 2.0, "seam": 2.0, "expressionRetention": 0.0}, limits) == "motion"
    assert frame_reject_reason({**base, "seam": 2.0, "expressionRetention": 0.0}, limits) == "boundary"
    assert EXPRESSION_MIN_MOTION == pytest.approx(0.05)


def test_multi_identity_calibration_and_validation_aggregation():
    arrs_cal_1, _, wrong_emb = _synthetic_intermediates(12)
    arrs_cal_2, _, _ = _synthetic_intermediates(12)
    arrs_val_1, _, _ = _synthetic_intermediates(12)

    cross_emb = np.zeros(512, dtype=np.float32)
    cross_emb[5] = 1.0

    cal_pos: list[dict] = []
    cal_negs: dict[str, list[dict]] = {}
    for arrs in (arrs_cal_1, arrs_cal_2):
        pos = compute_metrics_from_intermediates(
            arrs["crops"], arrs["target_points"], arrs["source_points"],
            arrs["target_embs"], arrs["orig_embs"], arrs["ref_emb"],
            arrs["inner_means"], arrs["outer_means"],
        )
        cal_pos.extend(pos)
        negs = generate_negative_sets(arrs, wrong_ref_emb=wrong_emb, cross_identity_emb=cross_emb)
        for k, v in negs.items():
            cal_negs.setdefault(k, []).extend(v)

    candidate, _ = select_provisional_cutoffs(cal_pos, cal_negs, DEFAULT_CURRENT_LIMITS)
    val_pos = compute_metrics_from_intermediates(
        arrs_val_1["crops"], arrs_val_1["target_points"], arrs_val_1["source_points"],
        arrs_val_1["target_embs"], arrs_val_1["orig_embs"], arrs_val_1["ref_emb"],
        arrs_val_1["inner_means"], arrs_val_1["outer_means"],
    )
    assert evaluate_clip_gate(val_pos, candidate)["rejected_frames"] == 0
