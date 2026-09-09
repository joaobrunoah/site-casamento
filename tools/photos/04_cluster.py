#!/usr/bin/env python3
"""Stage 4: group unassigned faces into people, preserving every admin decision."""

from __future__ import annotations

import sys
from collections import defaultdict

from google.cloud import firestore

from clustering import next_person_number, people_with_faces, plan_assignments, recompute_centroid
from config import Config, ConfigError
from gcp import chunked, firestore_client


def load_faces(db) -> list[dict]:
    return [doc.to_dict() | {"id": doc.id} for doc in db.collection("faces").stream()]


def load_people(db) -> list[dict]:
    return [doc.to_dict() | {"id": doc.id} for doc in db.collection("people").stream()]


def apply_matches(db, matched: dict[str, str]) -> None:
    for group in chunked(matched.items()):
        batch = db.batch()
        for face_id, person_id in group:
            batch.update(
                db.collection("faces").document(face_id),
                {"personId": person_id, "assignedBy": "cluster"},
            )
        batch.commit()


def create_people(db, groups, faces_by_id, existing_names) -> dict[str, str]:
    """Create one person per group. Returns face id -> new person id."""
    number = next_person_number(existing_names)
    assignments: dict[str, str] = {}

    for group in groups:
        members = [faces_by_id[face_id] for face_id in group]
        cover = max(members, key=lambda face: face.get("detScore", 0.0))

        person_ref = db.collection("people").document()
        person_ref.set(
            {
                "name": f"Pessoa {number}",
                "coverFacePath": cover.get("cropPath"),
                "photoCount": 0,
                "centroid": recompute_centroid([face["embedding"] for face in members]),
                "createdAt": firestore.SERVER_TIMESTAMP,
                "updatedAt": firestore.SERVER_TIMESTAMP,
            }
        )
        number += 1

        for face_id in group:
            assignments[face_id] = person_ref.id

    apply_matches(db, assignments)
    return assignments


def refresh_people_stats(db, faces: list[dict], people: list[dict]) -> None:
    """Recompute each person's centroid and photo count from the current faces.

    Covers every person, not just those with faces: a person an admin has
    emptied out (by detaching its last face) still gets its `photoCount`
    corrected to 0 and `updatedAt` bumped. Its `centroid` field is left
    untouched rather than cleared — the data stays available if the admin
    later reassigns faces to that person.
    """
    embeddings = defaultdict(list)
    photos = defaultdict(set)
    for face in faces:
        person_id = face.get("personId")
        if not person_id:
            continue
        if face.get("embedding"):
            embeddings[person_id].append(face["embedding"])
        photos[person_id].add(face["photoId"])

    all_person_ids = {person["id"] for person in people} | set(photos)

    for group in chunked(list(all_person_ids)):
        batch = db.batch()
        for person_id in group:
            update = {
                "photoCount": len(photos.get(person_id, ())),
                "updatedAt": firestore.SERVER_TIMESTAMP,
            }
            if embeddings.get(person_id):
                update["centroid"] = recompute_centroid(embeddings[person_id])
            batch.update(db.collection("people").document(person_id), update)
        batch.commit()


def backfill_photo_people(db, faces: list[dict]) -> None:
    """Rebuild photos.peopleIds from the faces collection, the source of truth."""
    by_photo: dict[str, list[str]] = defaultdict(list)
    for face in faces:
        person_id = face.get("personId")
        if person_id and person_id not in by_photo[face["photoId"]]:
            by_photo[face["photoId"]].append(person_id)

    for group in chunked(list(by_photo)):
        batch = db.batch()
        for photo_id in group:
            batch.update(
                db.collection("photos").document(photo_id),
                {"peopleIds": by_photo[photo_id]},
            )
        batch.commit()


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    db = firestore_client(config)

    faces = load_faces(db)
    people = load_people(db)
    if not faces:
        print("error: no faces found; run 03_detect_faces.py first", file=sys.stderr)
        return 1

    active_person_ids = people_with_faces(faces)
    centroids = {
        person["id"]: person["centroid"]
        for person in people
        if person.get("centroid") and person["id"] in active_person_ids
    }
    matched, groups = plan_assignments(
        faces, centroids, config.match_threshold, config.cluster_threshold
    )

    print(
        f"{len(faces)} faces, {len(people)} existing people -> "
        f"{len(matched)} matched, {len(groups)} new people"
    )

    apply_matches(db, matched)
    faces_by_id = {face["id"]: face for face in faces}
    created = create_people(db, groups, faces_by_id, [p.get("name", "") for p in people])

    for face_id, person_id in {**matched, **created}.items():
        faces_by_id[face_id]["personId"] = person_id

    refreshed = list(faces_by_id.values())
    refresh_people_stats(db, refreshed, people)
    backfill_photo_people(db, refreshed)

    unassigned = sum(1 for face in refreshed if not face.get("personId"))
    print(f"done: {len(people) + len(groups)} people total, {unassigned} faces unassigned")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
