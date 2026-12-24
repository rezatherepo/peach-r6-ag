# QA Threshold Calibration Study (Gap #2)

Offline, zero-spend calibration study for `PEACH_QA_LIMITS` built from already-paid staging clips. Machine evidence lives locally at `.qa/logs/gap2-qa-calibration.json`, produced reproducibly by `scripts/qa-calibrate.py` and pure helpers in `worker/qa_calibration.py`.

## 1. Dataset & Authorization

| Split | Clip | Render / Photo ID | Scene & Output | Frames | Source Video (bytes / SHA-256) | Swapped Output (bytes / SHA-256) | Reference Photo (bytes / SHA-256) | Authorization |
|---|---|---|---|---:|---|---|---|---|
| Calibration | **A** | `74a7973f-e453-4c27-8379-3dda1849da66` / `4443e261-3b04-4bdc-8900-5483a8c82926` | `soft-focus` (`beta-explicit-solo/5s`, 720p→1080p Real-ESRGAN x2) | 121 | `1,497,013` / `1911a8c2ccc0` | `3,562,948` / `55c52a9b9ae3` | `100,044` / `1ef56c45ec49` | `owner_attested_synthetic` (consent `f03408db-a397-49bb-913f-a3579327dbc6`) |
| Validation (held out) | **B** | `a54b7871-3b9c-47ba-a197-fbddcacbd196` / `9d406834-cc92-421e-bde2-34620ce051cc` | `benchmark-solo` (Wan 2.2 8s 480p, no upscale) | 193 | `1,037,967` / `575993292c0c` | `964,832` / `2f2c28665b9a` | `100,044` / `1ef56c45ec49` | `owner_attested_synthetic` (consent `b142e764-db89-4878-b276-3ebfa1cadfbb`) |
| Wrong-ref negative | **C** | `public/samples/sample-portrait.jpg` | Synthetic portrait negative only | — | — | — | `96,096` / `99a46f801c77` | Repo-local synthetic sample fixture |

> **Identity overlap disclosure:** Clips **A** and **B** share the same synthetic target portrait (`cos(ref_A, ref_B) = 1.0`, identical processed WebP SHA-256 `1ef56c45ec49`) swapped onto two independent source template actors, scenes, and resolutions (explicit indoor 720p→1080p vs. clothed library 480p). Accordingly, `N1_wrong_ref_C` scores against independent Identity **C**, and `N1_cross_identity` scores each clip against the *other* clip's distinct unswapped template-actor mean embedding rather than against the shared target portrait.

## 2. Method & Parity Verification

1. **Exact extraction (`scripts/qa-calibrate.py`):** Runs `worker/frame_quality.py`'s exact `FaceAnalysis(name='buffalo_l', det_size=(640,640))` detection/2d106/ArcFace modules, resize-to-source, `_associate`, and `_features` over all 314 frames and caches per-frame intermediates to `.qa/calibration/cache/{A,B}.npz` (`20.6 min` initial CPU extraction; `0.66 s` cached rerun).
2. **Parity proof:** Recomputing all 7 metrics via `worker/qa_calibration.compute_metrics_from_intermediates` matches direct full-module `worker/frame_quality._measure` with `max_diff = 0.0` on both Clip A and Clip B (and `< 1e-6` unit test in `worker/test_qa_calibration.py`).
3. **Matched negatives (computed from cached intermediates):**
   - `N1_wrong_ref_C` / `N1_cross_identity`: target embeddings scored against Identity C and cross-template actor embeddings.
   - `N2_frozen_expression`: target landmarks locked at frame 0 (`expressionRetention = 0.0` on active-motion frames).
   - `N3_half_dampened`: target non-rigid landmark motion scaled `0.5×` around frame 0.
   - `N4_temporal_jitter_flicker`: alternating `±2 px` landmark shift + `±3/255` crop brightness offset.
   - `N5_boundary_seam`: `±8/255` opposing offset on inner/outer boundary colour means.
4. **Cutoff selection rule (strictly on Calibration Clip A):**
   - Lower-bound (`similarity`, `margin`, `expressionRetention`): rounded midpoint between worst positive and hardest negative clip minimum, capped at `worst_pos - 0.05` and never looser than current limits.
   - Upper-bound (`flicker`, `jitter`, `seam`, `skinDelta`): lowest round cutoff `>= 4× worst_pos` and `<= current`, checking whether it rejects the corresponding negative.

## 3. Calibration (A, 121f) vs. Validation (B, 193f) Distributions

| Metric | Clip A Pos (min / med / max) | Clip A Hardest Neg (worst) | Clip B Pos (min / med / max) | Clip B Hardest Neg (worst) | Current Limit | Candidate Limit |
|---|---:|---:|---:|---:|---:|---:|
| `similarity` (≥) | `0.7364 / 0.7556 / 0.7756` | `0.3426` (`N1_C` min) | `0.7202 / 0.7369 / 0.7557` | `0.3989` (`N1_C` min) | `0.60` | **`0.60`** |
| `margin` (≥) | `0.2229 / 0.2753 / 0.3456` | `-0.1622` (`N1_C` min) | `0.4150 / 0.4992 / 0.5769` | `0.1398` (`N1_C` min) | `0.10` | **`0.10`** |
| `expressionRetention` (≥) | `0.6870 / 1.0000 / 1.0000` | `0.3435` (`N3` min) | `0.5960 / 1.0000 / 1.0000` | `0.2980` (`N3` min) | `0.50` | **`0.51`** |
| `flicker` (≤) | `0.0000 / 0.0106 / 0.0285` | `0.0378` (`N4` max) | `0.0000 / 0.0072 / 0.0226` | `0.0344` (`N4` max) | `1.00` | **`0.12`** |
| `jitter` (≤) | `0.0000 / 0.0007 / 0.0020` | `0.0140` (`N4` max) | `0.0000 / 0.0004 / 0.0027` | `0.0142` (`N4` max) | `1.00` | **`0.01`** |
| `seam` (≤) | `0.0002 / 0.0056 / 0.0098` | `0.0625` (`N5` max) | `0.0002 / 0.0046 / 0.0068` | `0.0695` (`N5` max) | `1.00` | **`0.04`** |
| `skinDelta` (≤) | `0.0017 / 0.0097 / 0.0170` | `0.1083` (`N5` max) | `0.0018 / 0.0080 / 0.0118` | `0.1204` (`N5` max) | `1.00` | **`0.07`** |

> Note on `flicker`: under the `4× worst positive` safety floor (`4 × 0.02855 = 0.1142 → 0.12`), a mild `±3/255` crop brightness offset (`N4` flicker max `0.0378`) is below `0.12`; `N4` is instead reliably caught on `99.5%` of frames via `jitter > 0.01`, while `flicker: 0.12` still tightens the old `1.0` placeholder by `8.3×` to block visible luminance pumping without false rejects.

## 4. Gate Outcomes (Current vs. Candidate)

| Split / Series | Current `rejectReason` (frames rejected) | Candidate `rejectReason` (frames rejected) |
|---|---|---|
| **A (cal) — Positive (121f)** | `pass` (`0/121`) | `pass` (`0/121`) |
| **A (cal) — N1 Wrong Ref C / Cross** | `identity` (`121/121`) / `identity` (`121/121`) | `identity` (`121/121`) / `identity` (`121/121`) |
| **A (cal) — N2 Frozen / N3 Half** | `expression` (`48/121`) / `expression` (`28/121`) | `expression` (`48/121`) / `expression` (`33/121`) |
| **A (cal) — N4 Jitter+Flicker** | `pass` (`0/121` — **missed**) | `motion` (`120/121`, `99.2%`) |
| **A (cal) — N5 Boundary Seam** | `pass` (`0/121` — **missed**) | `boundary` (`121/121`, `100%`) |
| **B (val) — Positive (193f)** | `pass` (`0/193`) | **`pass` (`0/193` false rejects)** |
| **B (val) — N1 Wrong Ref C / Cross** | `identity` (`193/193`) / `identity` (`193/193`) | `identity` (`193/193`) / `identity` (`193/193`) |
| **B (val) — N2 Frozen / N3 Half** | `expression` (`35/193`) / `expression` (`28/193`) | `expression` (`35/193`) / `expression` (`31/193`) |
| **B (val) — N4 Jitter+Flicker** | `pass` (`0/193` — **missed**) | `motion` (`192/193`, `99.5%`) |
| **B (val) — N5 Boundary Seam** | `pass` (`0/193` — **missed**) | `boundary` (`193/193`, `100%`) |

## 5. Recommendation

**Tighten** `PEACH_QA_LIMITS` from the uncalibrated `1.0` upper-bound placeholders to the provisional JSON below (owner applies manually to `.env.local` / secret manager; not applied automatically by this study):

```json
{"similarity":0.6,"margin":0.1,"flicker":0.12,"jitter":0.01,"seam":0.04,"skinDelta":0.07,"expressionRetention":0.51}
```

- On held-out Validation Clip **B**: **0 false-reject frames** on the positive clip, while negative detection improves from **`4/6` (current)** to **`6/6` (candidate)** by activating the motion (`jitter`) and boundary (`seam`/`skinDelta`) gates that were previously disabled at `1.0`.

## 6. Explicit Limitations

- **Small sample / shared target identity:** Only 2 paid clips (314 frames total) sharing one synthetic target portrait across two scenes/actors, plus 1 wrong-reference portrait. These thresholds are **provisional** — one or two passing clips cannot establish production ROC cutoffs.
- **Synthetic negative perturbations:** N2–N5 are mathematical perturbations over cached intermediates, not real broken GPU renders (e.g., real lighting mismatches, occlusion failures, or jaw-line halos).
- **Proxy metrics only:** ArcFace, 2D landmarks, and 5 px mask rings cannot inspect neck colour transitions, hair artifacts, teeth/eye realism, or natural micro-expressions. Independent human Gate 3 review (`>= 85` weighted) remains mandatory before delivery.
- **Re-calibration trigger:** Re-run `scripts/qa-calibrate.py` once >= 10 authorized multi-identity clips (including Duo/Trio casts and real failed takes) are collected.
