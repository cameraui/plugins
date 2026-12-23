from __future__ import annotations

from collections.abc import Sequence
from typing import Any, cast

import numpy as np

NDArray = np.ndarray[Any, Any]

REG_MAX = 16  # DFL bins per box side (64 regression channels = 4 * REG_MAX)
MASK_COEFFICIENTS = 32


def _softmax(x: NDArray, axis: int) -> NDArray:
    e = np.exp(x - np.max(x, axis=axis, keepdims=True))
    return cast(NDArray, e / np.sum(e, axis=axis, keepdims=True))


def _dfl(x: NDArray) -> NDArray:
    b, _, a = x.shape
    x = x.reshape(b, 4, REG_MAX, a).transpose(0, 2, 1, 3)
    x = _softmax(x, axis=1)
    weights = np.arange(REG_MAX, dtype=np.float32).reshape(1, REG_MAX, 1, 1)
    return cast(NDArray, np.sum(weights * x, axis=1).reshape(b, 4, a))


def _make_anchors(
    feats_hw: list[tuple[int, int]], strides: list[int], offset: float = 0.5
) -> tuple[NDArray, NDArray]:
    points: list[NDArray] = []
    strd: list[NDArray] = []
    for (h, w), stride in zip(feats_hw, strides, strict=False):
        sx = np.arange(w, dtype=np.float32) + offset
        sy = np.arange(h, dtype=np.float32) + offset
        gy, gx = np.meshgrid(sy, sx, indexing="ij")
        points.append(np.stack((gx, gy), axis=-1).reshape(-1, 2))
        strd.append(np.full((h * w, 1), stride, dtype=np.float32))
    return np.concatenate(points), np.concatenate(strd)


def _dist2bbox(distance: NDArray, anchor_points: NDArray) -> NDArray:
    lt, rb = np.split(distance, 2, axis=1)
    anchor_points = anchor_points.transpose(0, 2, 1)
    x1y1 = anchor_points - lt
    x2y2 = anchor_points + rb
    cxy = (x1y1 + x2y2) / 2
    wh = x2y2 - x1y1
    return np.concatenate((cxy, wh), axis=1)


def decode_yolov9_sep(outputs: Sequence[NDArray], input_size: int) -> list[NDArray]:
    # one tensor per stride and head, the channel count tells the heads apart
    heads: dict[int, list[NDArray]] = {}
    for output in sorted(outputs, key=lambda o: -o.size // o.shape[-1]):
        heads.setdefault(output.shape[-1], []).append(output)

    reg = heads.pop(4 * REG_MAX)
    masks = heads.pop(MASK_COEFFICIENTS, [])
    cls = next(iter(heads.values()))

    anchor_counts = [o.size // o.shape[-1] for o in reg]
    strides = [int(round((input_size * input_size / count) ** 0.5)) for count in anchor_counts]
    dims = [(input_size // s, input_size // s) for s in strides]
    anchors, strd = _make_anchors(dims, strides, 0.5)

    boxes = _dist2bbox(_dfl(_flatten(reg)[None]), anchors[None, ...])[0] * strd.T
    # tanh form of the sigmoid, exp overflows on large logits
    scores = 0.5 * (1.0 + np.tanh(_flatten(cls) / 2.0))
    if not masks:
        return [np.concatenate((boxes, scores))]

    protos, *coefficients = masks
    candidates = np.concatenate((boxes, scores, _flatten(coefficients)))
    return [candidates, protos[0].transpose(2, 0, 1)]


def _flatten(outputs: Sequence[NDArray]) -> NDArray:
    return cast(NDArray, np.concatenate([o.reshape(-1, o.shape[-1]) for o in outputs]).T)
