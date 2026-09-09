import io
from datetime import datetime

import pytest
from PIL import Image

from images import (
    encode_jpeg,
    fit_long_edge,
    get_display_name_from_manifest,
    make_rendition,
    oriented_size,
    parse_exif_datetime,
    read_taken_at,
)


def test_parses_a_valid_exif_timestamp():
    assert parse_exif_datetime("2026:05:16 14:30:00") == datetime(2026, 5, 16, 14, 30)


@pytest.mark.parametrize("value", [None, "", "   ", "not a date", "2026-05-16 14:30:00"])
def test_unusable_exif_timestamps_become_none(value):
    assert parse_exif_datetime(value) is None


def test_read_taken_at_reads_the_exif_sub_ifd():
    """DateTimeOriginal (36867) lives in the Exif sub-IFD, not IFD0."""
    source = Image.new("RGB", (100, 80), "red")
    exif = source.getexif()
    exif[0x8769] = {36867: "2026:05:16 14:30:00"}

    buffer = io.BytesIO()
    source.save(buffer, format="JPEG", exif=exif.tobytes())
    buffer.seek(0)

    assert read_taken_at(Image.open(buffer)) == datetime(2026, 5, 16, 14, 30)


def test_read_taken_at_returns_none_without_exif():
    source = Image.new("RGB", (100, 80), "red")
    assert read_taken_at(source) is None


def test_landscape_scales_by_width():
    assert fit_long_edge((4000, 3000), 1600) == (1600, 1200)


def test_portrait_scales_by_height():
    assert fit_long_edge((3000, 4000), 1600) == (1200, 1600)


def test_square_scales_evenly():
    assert fit_long_edge((2000, 2000), 500) == (500, 500)


def test_small_images_are_never_upscaled():
    assert fit_long_edge((320, 240), 1600) == (320, 240)


def test_a_degenerate_size_is_rejected():
    with pytest.raises(ValueError):
        fit_long_edge((0, 100), 500)


def test_rendition_respects_the_long_edge():
    source = Image.new("RGB", (4000, 3000), "red")
    assert make_rendition(source, 500).size == (500, 375)


def test_rendition_of_a_palette_image_is_rgb():
    source = Image.new("P", (800, 600))
    assert make_rendition(source, 500).mode == "RGB"


def test_oriented_size_swaps_axes_for_a_rotated_photo():
    """A photo shot in portrait is stored landscape with an orientation tag."""
    source = Image.new("RGB", (4000, 3000), "red")
    exif = source.getexif()
    exif[274] = 6  # EXIF orientation: rotate 90 degrees clockwise

    buffer = io.BytesIO()
    source.save(buffer, format="JPEG", exif=exif.tobytes())
    buffer.seek(0)

    assert oriented_size(Image.open(buffer)) == (3000, 4000)


def test_encode_jpeg_produces_decodable_bytes():
    source = Image.new("RGB", (100, 80), "blue")

    data = encode_jpeg(source, 80)

    assert data[:2] == b"\xff\xd8"  # JPEG start-of-image marker
    assert Image.open(io.BytesIO(data)).size == (100, 80)


def test_gets_display_name_from_valid_manifest_entry():
    manifest = {"file123": {"name": "wedding_photo.jpg", "id": "file123"}}
    assert get_display_name_from_manifest(manifest, "file123") == "wedding_photo.jpg"


def test_raises_when_manifest_entry_is_missing():
    """Proves corrupt fileName (Drive ID form) cannot reach Firestore."""
    manifest = {"file123": {"name": "wedding_photo.jpg"}}
    with pytest.raises(ValueError, match="not in manifest"):
        get_display_name_from_manifest(manifest, "missing_file_id")
