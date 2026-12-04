import numpy as np
import pytest

from clustering import (
    cluster_embeddings,
    is_pipeline_editable,
    match_to_centroids,
    next_person_number,
    people_with_faces,
    photo_people,
    plan_assignments,
    recompute_centroid,
)


def vector(*values) -> list[float]:
    """A unit-length embedding pointing in the given direction."""
    array = np.array(values, dtype=float)
    return (array / np.linalg.norm(array)).tolist()


EAST = vector(1, 0, 0)
NEAR_EAST = vector(0.98, 0.2, 0)
NORTH = vector(0, 1, 0)
NEAR_NORTH = vector(0.2, 0.98, 0)
UP = vector(0, 0, 1)


def face(face_id, embedding, person_id=None, assigned_by="cluster") -> dict:
    return {
        "id": face_id,
        "embedding": embedding,
        "personId": person_id,
        "assignedBy": assigned_by,
    }


# --- The invariant: stage 4 only ever touches faces it owns -------------------


def test_an_unassigned_clustered_face_is_editable():
    assert is_pipeline_editable(face("f1", EAST)) is True


def test_a_face_an_admin_detached_is_never_reclaimed():
    """personId None + assignedBy admin means the admin removed it deliberately."""
    assert is_pipeline_editable(face("f1", EAST, assigned_by="admin")) is False


def test_an_already_assigned_face_is_left_alone():
    assert is_pipeline_editable(face("f1", EAST, person_id="p1")) is False


def test_an_admin_assigned_face_is_left_alone():
    assert is_pipeline_editable(face("f1", EAST, person_id="p1", assigned_by="admin")) is False


def test_plan_ignores_every_non_editable_face():
    faces = [
        face("detached", EAST, assigned_by="admin"),
        face("assigned", NEAR_EAST, person_id="p1"),
        face("admin-assigned", EAST, person_id="p2", assigned_by="admin"),
    ]

    matched, groups = plan_assignments(faces, {"p1": EAST}, 0.55, 0.55)

    assert matched == {}
    assert groups == []


# --- Matching against existing people ----------------------------------------


def test_matches_a_face_to_a_similar_centroid():
    person_id, similarity = match_to_centroids(NEAR_EAST, {"p1": EAST}, 0.55)
    assert person_id == "p1"
    assert similarity > 0.55


def test_refuses_to_match_a_dissimilar_face():
    person_id, _ = match_to_centroids(NORTH, {"p1": EAST}, 0.55)
    assert person_id is None


def test_picks_the_closest_of_several_centroids():
    person_id, _ = match_to_centroids(NEAR_NORTH, {"p1": EAST, "p2": NORTH}, 0.55)
    assert person_id == "p2"


def test_matching_against_no_people_returns_nothing():
    assert match_to_centroids(EAST, {}, 0.55) == (None, 0.0)


# --- Clustering the leftovers -------------------------------------------------


def test_separates_two_distinct_groups():
    labels = cluster_embeddings([EAST, NEAR_EAST, NORTH, NEAR_NORTH], 0.55)
    assert labels[0] == labels[1]
    assert labels[2] == labels[3]
    assert labels[0] != labels[2]


def test_a_lone_face_is_left_unassigned():
    labels = cluster_embeddings([EAST, NEAR_EAST, UP], 0.55)
    assert labels[2] is None


def test_clustering_nothing_returns_nothing():
    assert cluster_embeddings([], 0.55) == []


def test_a_single_face_cannot_form_a_group():
    assert cluster_embeddings([EAST], 0.55) == [None]


# --- The two halves together --------------------------------------------------


def test_editable_faces_match_existing_people_before_new_groups_form():
    faces = [face("f1", NEAR_EAST), face("f2", NORTH), face("f3", NEAR_NORTH)]

    matched, groups = plan_assignments(faces, {"p1": EAST}, 0.55, 0.55)

    assert matched == {"f1": "p1"}
    assert groups == [["f2", "f3"]]


def test_a_singleton_leftover_produces_no_group():
    faces = [face("f1", EAST), face("f2", NEAR_EAST), face("f3", UP)]

    _, groups = plan_assignments(faces, {}, 0.55, 0.55)

    assert groups == [["f1", "f2"]]


# --- Centroids and naming -----------------------------------------------------


def test_a_recomputed_centroid_is_unit_length():
    centroid = recompute_centroid([EAST, NEAR_EAST])
    assert np.linalg.norm(centroid) == pytest.approx(1.0)


def test_a_recomputed_centroid_sits_between_its_members():
    centroid = recompute_centroid([EAST, NORTH])
    assert centroid[0] == pytest.approx(centroid[1])


def test_person_numbering_continues_past_existing_names():
    assert next_person_number(["Pessoa 1", "Pessoa 7", "Vovó Lúcia"]) == 8


def test_person_numbering_starts_at_one():
    assert next_person_number([]) == 1


# --- Which people are still in use --------------------------------------------


def test_people_with_faces_includes_a_person_with_an_assigned_face():
    faces = [face("f1", EAST, person_id="p1")]
    assert people_with_faces(faces) == {"p1"}


def test_people_with_faces_excludes_a_person_whose_last_face_was_detached():
    """An admin detaching a person's only face must drop it from the active set."""
    faces = [face("f1", EAST, assigned_by="admin")]
    assert people_with_faces(faces) == set()


def test_people_with_faces_returns_nothing_for_no_faces():
    assert people_with_faces([]) == set()


# --- Rebuilding photos.peopleIds from faces ------------------------------------


def test_photo_people_collects_distinct_people_on_one_photo():
    faces = [
        {"photoId": "photo1", "personId": "p1"},
        {"photoId": "photo1", "personId": "p2"},
    ]
    assert photo_people(faces) == {"photo1": ["p1", "p2"]}


def test_photo_people_collapses_duplicate_person_ids_on_one_photo():
    faces = [
        {"photoId": "photo1", "personId": "p1"},
        {"photoId": "photo1", "personId": "p1"},
    ]
    assert photo_people(faces) == {"photo1": ["p1"]}


def test_photo_people_keeps_a_photo_with_only_unassigned_faces():
    """The case that lets a re-run clear a photo's stale peopleIds down to empty."""
    faces = [
        {"photoId": "photo1", "personId": None},
        {"photoId": "photo1", "personId": None},
    ]
    assert photo_people(faces) == {"photo1": []}


def test_a_dismissed_face_is_never_editable_even_if_cluster_owned():
    face = {"personId": None, "assignedBy": "cluster", "dismissed": True}
    assert is_pipeline_editable(face) is False


def test_a_face_an_admin_dismissed_is_left_alone():
    face = {"personId": None, "assignedBy": "admin", "dismissed": True}
    assert is_pipeline_editable(face) is False
