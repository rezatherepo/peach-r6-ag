"""Per-slot measurements only. No images or embeddings leave the worker."""
from contextlib import ExitStack
from pathlib import Path

import cv2
import numpy as np


def _read(cap):
    ok, frame = cap.read()
    if not ok:
        raise ValueError("Missing QA frame")
    return frame


def _associate(faces, masks):
    if len(faces) != len(masks):
        raise ValueError("Unexpected QA face count")
    ordered = []
    for mask in masks:
        matches = []
        for i, face in enumerate(faces):
            x, y = np.rint(face.kps[2]).astype(int)
            if 0 <= y < mask.shape[0] and 0 <= x < mask.shape[1] and mask[y, x]:
                matches.append(i)
        if len(matches) != 1 or matches[0] in ordered:
            raise ValueError("Ambiguous QA slot")
        ordered.append(matches[0])
    return [faces[i] for i in ordered]


def _features(face, image):
    h, w = image.shape[:2]
    x, y, right, bottom = np.rint(face.bbox).astype(int)
    if not (0 <= x < right <= w and 0 <= y < bottom <= h):
        raise ValueError("Incomplete QA crop")
    crop = cv2.resize(image[y:bottom, x:right], (64, 64)).astype(float) / 255
    lmk = np.asarray(face.landmark_2d_106, dtype=float)
    centered = lmk - lmk.mean(axis=0)
    rms = float(np.sqrt(np.mean(np.sum(centered * centered, axis=1))))
    if rms > 0.1 * min(right - x, bottom - y):
        # Intrinsic landmark scale (~bbox side) removes SCRFD bbox quantization jitter.
        landmarks = centered / (rms * 3.6)
    else:
        landmarks = (lmk - [x, y]) / [right - x, bottom - y]
    return crop, landmarks


EXPRESSION_WINDOW_FRAMES = 5
EXPRESSION_MIN_MOTION = 0.05


def _measure(image, mask, face, original, references, slot, previous):
    kernel = np.ones((5, 5), np.uint8)
    inner = mask & ~cv2.erode(mask, kernel)
    outer = cv2.dilate(mask, kernel) & ~mask
    if not inner.any() or not outer.any():
        raise ValueError("Empty QA boundary")
    a, b = image[inner > 0].astype(float), image[outer > 0].astype(float)
    crop, points = _features(face, image)
    source_points = original[0]
    own = face.normed_embedding
    def cosine(vector):
        return float(np.clip(np.dot(own, vector), -1, 1))
    others = [cosine(v) for i, v in enumerate(references) if i != slot]
    others.append(cosine(original[1]))
    flicker, jitter, retention = 0., 0., 1.
    history = []
    if previous is not None:
        last_crop, last_points, last_source, history = previous
        flicker = float(np.abs(crop - last_crop).mean())
        change = points - last_points
        expected = source_points - last_source
        jitter = float(np.abs(change - expected).mean())
        # Ratio of non-rigid landmark movement after removing translation over a short window
        # so single-frame bbox quantization jitter on near-static frames does not dominate.
        def motion(delta):
            return np.linalg.norm(delta - delta.mean(axis=0))
        base_points, base_source = history[0]
        window_expected = source_points - base_source
        if motion(window_expected) > EXPRESSION_MIN_MOTION:
            retention = float(min(1., motion(points - base_points) / motion(window_expected)))
    next_history = (history + [(points, source_points)])[-EXPRESSION_WINDOW_FRAMES:]
    return {
        "arcfaceCosine": cosine(references[slot]), "runnerUpCosine": max(others),
        "flicker": flicker, "jitter": jitter, "expressionRetention": retention,
        "seam": float(abs(a.mean() - b.mean()) / 255),
        "skinDelta": float(np.linalg.norm(a.mean(axis=0) - b.mean(axis=0)) / 255),
    }, (crop, points, source_points, next_history)


def inspect_frames(source: Path, output: Path, photos, metadata, app=None):
    if app is None:
        from insightface.app import FaceAnalysis
        app = FaceAnalysis(name="buffalo_l", providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
        app.prepare(ctx_id=0, det_size=(640, 640))
    references = []
    for paths in photos:
        faces = app.get(cv2.imread(paths[0]))
        if len(faces) != 1:
            raise ValueError("Ambiguous QA reference")
        references.append(faces[0].normed_embedding)
    slots = [[] for _ in photos]
    previous = [None] * len(photos)
    with ExitStack() as stack:
        def video(path):
            stream = cv2.VideoCapture(str(path))
            stack.callback(stream.release)
            return stream
        before, after = video(source), video(output)
        streams = [video(source.parent / a["mask_video_path"]) for a in metadata["actors"]]
        for index in range(metadata["frame_count"]):
            base = _read(before)
            size = (base.shape[1], base.shape[0])
            result = cv2.resize(_read(after), size)
            masks = [(cv2.resize(_read(s), size)[:, :, 0] > 127).astype(np.uint8) for s in streams]
            originals = _associate(app.get(base), masks)
            targets = _associate(app.get(result), masks)
            for i, face in enumerate(targets):
                original = (_features(originals[i], base)[1], originals[i].normed_embedding)
                metrics, previous[i] = _measure(result, masks[i], face, original, references, i, previous[i])
                slots[i].append({"index": index, **metrics})
    return slots
