"""Pure face-geometry helpers. No model loading, no cloud access."""

from __future__ import annotations

from typing import Sequence

BBox = Sequence[float]  # x1, y1, x2, y2 in pixels


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _ordered(bbox: BBox) -> tuple[float, float, float, float]:
    x1, y1, x2, y2 = bbox
    left, right = sorted((float(x1), float(x2)))
    top, bottom = sorted((float(y1), float(y2)))
    return left, top, right, bottom


def normalize_bbox(bbox: BBox, width: int, height: int) -> dict:
    """Convert a pixel bounding box to normalized x/y/w/h clamped to [0, 1]."""
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {(width, height)}")

    left, top, right, bottom = _ordered(bbox)
    x = _clamp(left / width)
    y = _clamp(top / height)
    return {
        "x": x,
        "y": y,
        "w": _clamp(right / width) - x,
        "h": _clamp(bottom / height) - y,
    }


def padded_crop_box(
    bbox: BBox, width: int, height: int, padding: float
) -> tuple[int, int, int, int]:
    """Expand a pixel box by `padding` of its size on each side, clamped to the image."""
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {(width, height)}")

    left, top, right, bottom = _ordered(bbox)
    pad_x = (right - left) * padding
    pad_y = (bottom - top) * padding

    return (
        max(0, int(left - pad_x)),
        max(0, int(top - pad_y)),
        min(width, int(right + pad_x)),
        min(height, int(bottom + pad_y)),
    )


def may_overwrite_face(existing: dict | None) -> bool:
    """Whether stage 3 may (re)write a face document.

    A face an admin has touched carries a human decision (an assignment, a
    detach, or a dismissal) that an unconditional set() would erase.
    """
    return existing is None or existing.get("assignedBy") != "admin"
