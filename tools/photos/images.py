"""Pure image transforms used by the pipeline. No cloud access."""

from __future__ import annotations

import io
from datetime import datetime

from PIL import Image, ImageOps

EXIF_DATETIME_ORIGINAL = 36867
EXIF_FORMAT = "%Y:%m:%d %H:%M:%S"
EXIF_IFD = 0x8769


def parse_exif_datetime(value: str | None) -> datetime | None:
    """Parse an EXIF DateTimeOriginal string, returning None if unusable."""
    if not value or not value.strip():
        return None
    try:
        return datetime.strptime(value.strip(), EXIF_FORMAT)
    except ValueError:
        return None


def read_taken_at(image: Image.Image) -> datetime | None:
    exif = image.getexif()
    if not exif:
        return None
    sub = exif.get_ifd(EXIF_IFD)
    return parse_exif_datetime(sub.get(EXIF_DATETIME_ORIGINAL) or exif.get(EXIF_DATETIME_ORIGINAL))


def fit_long_edge(size: tuple[int, int], long_edge: int) -> tuple[int, int]:
    """Scale a (width, height) so its longest side is `long_edge`. Never upscales."""
    width, height = size
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {size}")

    longest = max(width, height)
    if longest <= long_edge:
        return (width, height)

    scale = long_edge / longest
    return (max(1, round(width * scale)), max(1, round(height * scale)))


def oriented_size(image: Image.Image) -> tuple[int, int]:
    """Dimensions after the EXIF orientation tag has been applied."""
    return ImageOps.exif_transpose(image).size


def make_rendition(image: Image.Image, long_edge: int) -> Image.Image:
    """Apply EXIF orientation, convert to RGB, and downscale to `long_edge`."""
    oriented = ImageOps.exif_transpose(image).convert("RGB")
    target = fit_long_edge(oriented.size, long_edge)
    if target == oriented.size:
        return oriented
    return oriented.resize(target, Image.LANCZOS)


def encode_jpeg(image: Image.Image, quality: int) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def get_display_name_from_manifest(manifest: dict, file_id: str) -> str:
    """Get the display name from a manifest entry, raising if not found.

    Raises ValueError if file_id is not in the manifest. This prevents corrupt
    fileName values (Drive file IDs) from reaching Firestore documents.
    """
    if file_id not in manifest:
        raise ValueError(f"photo {file_id} not in manifest")
    return manifest[file_id]["name"]
