import pytest

from faces import may_overwrite_face, normalize_bbox, padded_crop_box


def test_normalizes_a_centered_box():
    result = normalize_bbox((100, 50, 300, 250), width=400, height=400)
    assert result == {"x": 0.25, "y": 0.125, "w": 0.5, "h": 0.5}


def test_clamps_a_box_that_runs_off_the_edge():
    result = normalize_bbox((-40, -20, 440, 420), width=400, height=400)
    assert result == {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}


def test_inverted_corners_are_reordered():
    normal = normalize_bbox((100, 50, 300, 250), width=400, height=400)
    inverted = normalize_bbox((300, 250, 100, 50), width=400, height=400)
    assert inverted == normal


def test_padding_expands_the_crop_on_every_side():
    assert padded_crop_box((100, 100, 200, 200), 400, 400, 0.3) == (70, 70, 230, 230)


def test_padding_is_clamped_at_the_image_edges():
    assert padded_crop_box((10, 10, 110, 110), 120, 120, 0.3) == (0, 0, 120, 120)


def test_zero_padding_returns_the_original_box():
    assert padded_crop_box((10.4, 20.6, 110.2, 120.9), 400, 400, 0.0) == (10, 20, 110, 120)


@pytest.mark.parametrize("width,height", [(0, 100), (100, 0)])
def test_a_degenerate_image_size_is_rejected(width, height):
    with pytest.raises(ValueError):
        normalize_bbox((0, 0, 10, 10), width=width, height=height)


def test_stage3_may_write_a_new_face():
    assert may_overwrite_face(None) is True


def test_stage3_may_rewrite_a_face_the_pipeline_owns():
    assert may_overwrite_face({"personId": "p1", "assignedBy": "cluster"}) is True


def test_stage3_never_rewrites_a_face_an_admin_touched():
    assert may_overwrite_face({"personId": None, "assignedBy": "admin"}) is False
