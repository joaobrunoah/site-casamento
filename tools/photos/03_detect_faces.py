#!/usr/bin/env python3
"""Stage 3: detect faces in each photo, storing a crop and an embedding per face."""

from __future__ import annotations

import sys

import cv2
import numpy as np
from google.cloud import firestore
from insightface.app import FaceAnalysis
from PIL import Image
from pillow_heif import register_heif_opener

from config import Config, ConfigError
from faces import may_overwrite_face, normalize_bbox, padded_crop_box
from gcp import firestore_client, get_bucket, upload_bytes
from images import encode_jpeg, make_rendition

register_heif_opener()

CROP_QUALITY = 88
DETECTION_SIZE = (640, 640)
MODEL_NAME = "buffalo_l"


def build_analyzer() -> FaceAnalysis:
    """Load InsightFace. Downloads ~300MB into ~/.insightface on first run."""
    analyzer = FaceAnalysis(name=MODEL_NAME, providers=["CPUExecutionProvider"])
    analyzer.prepare(ctx_id=0, det_size=DETECTION_SIZE)
    return analyzer


def detect_in_photo(path, analyzer, config: Config):
    """Run detection against the `large` rendition, rebuilt locally to avoid a download.

    Returns (rendition, detected_faces).
    """
    with Image.open(path) as raw:
        rendition = make_rendition(raw, config.large_edge)

    bgr = cv2.cvtColor(np.asarray(rendition), cv2.COLOR_RGB2BGR)
    return rendition, analyzer.get(bgr)


def store_face(face, index, rendition, drive_file_id, config, bucket, db) -> str:
    width, height = rendition.size
    face_id = f"{drive_file_id}-{index}"
    ref = db.collection("faces").document(face_id)

    existing = ref.get()
    if existing.exists and not may_overwrite_face(existing.to_dict()):
        return face_id

    box = padded_crop_box(face.bbox, width, height, config.face_crop_padding)
    crop = rendition.crop(box)
    crop.thumbnail((config.face_crop_size, config.face_crop_size), Image.LANCZOS)

    crop_path = upload_bytes(
        bucket,
        config.blob_path(drive_file_id, "faces", f"{face_id}.jpg"),
        encode_jpeg(crop, CROP_QUALITY),
        "image/jpeg",
    )

    ref.set(
        {
            "photoId": drive_file_id,
            "personId": None,
            "bbox": normalize_bbox(face.bbox, width, height),
            "cropPath": crop_path,
            "embedding": [float(value) for value in face.normed_embedding],
            "detScore": float(face.det_score),
            "source": "detected",
            "assignedBy": "cluster",
            "createdAt": firestore.SERVER_TIMESTAMP,
        }
    )
    return face_id


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    bucket = get_bucket(config)
    db = firestore_client(config)

    pending = [
        doc
        for doc in db.collection("photos").stream()
        if doc.to_dict().get("facesDetectedAt") is None
    ]
    if not pending:
        print("done: every photo has already been scanned")
        return 0

    print(f"loading {MODEL_NAME}...")
    analyzer = build_analyzer()

    total_faces = failed = 0
    for index, doc in enumerate(pending, start=1):
        data = doc.to_dict()
        try:
            path = _find_original(config, doc.id)
            rendition, detected = detect_in_photo(path, analyzer, config)
            for face_index, face in enumerate(detected):
                store_face(face, face_index, rendition, doc.id, config, bucket, db)

            doc.reference.update(
                {
                    "faceCount": len(detected),
                    "facesDetectedAt": firestore.SERVER_TIMESTAMP,
                }
            )
            total_faces += len(detected)
            print(f"[{index}/{len(pending)}] {data['fileName']}: {len(detected)} faces")
        except Exception as error:
            failed += 1
            print(f"[{index}/{len(pending)}] FAILED {doc.id}: {error}", file=sys.stderr)

    print(f"done: {total_faces} faces across {len(pending) - failed} photos, {failed} failed")
    return 1 if failed else 0


def _find_original(config: Config, drive_file_id: str):
    matches = sorted(config.originals_dir.glob(f"{drive_file_id}.*"))
    if not matches:
        raise FileNotFoundError(f"no local original for {drive_file_id}")
    return matches[0]


if __name__ == "__main__":
    raise SystemExit(main())
