"""Grouping face embeddings into people. Pure functions, no cloud access."""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Iterable, Sequence

import numpy as np
from sklearn.cluster import AgglomerativeClustering

ADMIN = "admin"
PERSON_NAME_PATTERN = re.compile(r"^Pessoa (\d+)$")


def is_pipeline_editable(face: dict) -> bool:
    """Whether stage 4 is allowed to set this face's person.

    The pipeline owns a face only while it is unassigned AND no admin has
    touched it. A face an admin detached keeps `assignedBy == "admin"` with a
    null `personId`, which is what stops the clusterer from silently
    re-attaching it to the person it was just removed from.
    """
    return (
        face.get("personId") is None
        and face.get("assignedBy") != ADMIN
        and not face.get("dismissed")
    )


def normalize(vectors: np.ndarray) -> np.ndarray:
    """L2-normalize each row, leaving zero rows untouched."""
    array = np.asarray(vectors, dtype=float)
    norms = np.linalg.norm(array, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return array / norms


def match_to_centroids(
    embedding: Sequence[float],
    centroids: dict[str, Sequence[float]],
    threshold: float,
) -> tuple[str | None, float]:
    """Find the closest person centroid.

    Returns (person_id, similarity) when the best cosine similarity reaches
    `threshold`, otherwise (None, best_similarity).
    """
    if not centroids:
        return None, 0.0

    person_ids = list(centroids)
    matrix = normalize(np.stack([np.asarray(centroids[pid], dtype=float) for pid in person_ids]))
    vector = normalize(np.asarray(embedding, dtype=float).reshape(1, -1))[0]

    similarities = matrix @ vector
    best = int(np.argmax(similarities))
    best_similarity = float(similarities[best])

    if best_similarity >= threshold:
        return person_ids[best], best_similarity
    return None, best_similarity


def cluster_embeddings(
    embeddings: Sequence[Sequence[float]], threshold: float, min_size: int = 2
) -> list[int | None]:
    """Group embeddings by cosine distance.

    Returns one label per input row. A row is labelled None when its group is
    smaller than `min_size` — a face seen once is not evidence of a person.
    """
    count = len(embeddings)
    if count == 0:
        return []
    if count == 1:
        return [None]

    model = AgglomerativeClustering(
        n_clusters=None,
        distance_threshold=threshold,
        metric="cosine",
        linkage="average",
    )
    labels = model.fit_predict(normalize(np.asarray(embeddings, dtype=float)))
    counts = np.bincount(labels)
    return [int(label) if counts[label] >= min_size else None for label in labels]


def recompute_centroid(embeddings: Sequence[Sequence[float]]) -> list[float]:
    """The unit-length mean direction of a person's face embeddings."""
    normalized = normalize(np.asarray(embeddings, dtype=float))
    mean = normalized.mean(axis=0, keepdims=True)
    return normalize(mean)[0].tolist()


def plan_assignments(
    faces: Iterable[dict],
    centroids: dict[str, Sequence[float]],
    match_threshold: float,
    cluster_threshold: float,
    min_cluster_size: int = 2,
) -> tuple[dict[str, str], list[list[str]]]:
    """Decide what stage 4 should write.

    `faces` are dicts with at least `id`, `embedding`, `personId`, `assignedBy`.
    Non-editable faces are dropped before anything else happens.

    Returns (matched, new_groups): `matched` maps face id to an existing person
    id; `new_groups` lists face ids that should each become a new person.
    """
    editable = [face for face in faces if is_pipeline_editable(face)]

    matched: dict[str, str] = {}
    leftovers: list[dict] = []
    for face in editable:
        person_id, _ = match_to_centroids(face["embedding"], centroids, match_threshold)
        if person_id is not None:
            matched[face["id"]] = person_id
        else:
            leftovers.append(face)

    if not leftovers:
        return matched, []

    labels = cluster_embeddings(
        [face["embedding"] for face in leftovers], cluster_threshold, min_cluster_size
    )

    groups: dict[int, list[str]] = {}
    for face, label in zip(leftovers, labels):
        if label is not None:
            groups.setdefault(label, []).append(face["id"])

    return matched, [groups[key] for key in sorted(groups)]


def photo_people(faces: Iterable[dict]) -> dict[str, list[str]]:
    """Map each photo id to the distinct person ids among its faces.

    Every photo referenced by a face is included, even one whose faces are
    all unassigned — its entry is an empty list, which is what lets a caller
    overwrite a stale `peopleIds` down to empty instead of leaving it dangling.
    """
    by_photo: dict[str, list[str]] = defaultdict(list)
    for face in faces:
        people = by_photo[face["photoId"]]
        person_id = face.get("personId")
        if person_id and person_id not in people:
            people.append(person_id)
    return dict(by_photo)


def people_with_faces(faces: Iterable[dict]) -> set[str]:
    """Person ids that currently have at least one face assigned to them.

    A person whose id is absent here has no members backing its centroid, so
    it must not be matched against — matching a new face to an empty
    person's stale centroid would silently resurrect a person an admin just
    cleared out.
    """
    return {face["personId"] for face in faces if face.get("personId")}


def next_person_number(names: Iterable[str]) -> int:
    """The next free N for a generated 'Pessoa N' name, so re-runs never collide."""
    used = [
        int(match.group(1))
        for match in (PERSON_NAME_PATTERN.match(name or "") for name in names)
        if match
    ]
    return max(used, default=0) + 1
