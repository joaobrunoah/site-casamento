#!/usr/bin/env python3
"""Stage 2: build renditions, upload them, and write the photos documents."""

from __future__ import annotations

import sys
from pathlib import Path

from google.cloud import firestore
from PIL import Image
from pillow_heif import register_heif_opener

from config import Config, ConfigError
from drive_sync import read_manifest
from gcp import firestore_client, get_bucket, upload_bytes
from images import encode_jpeg, get_display_name_from_manifest, make_rendition, oriented_size, read_taken_at

register_heif_opener()

THUMB_QUALITY = 80
LARGE_QUALITY = 85
CONTENT_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".heic": "image/heic",
    ".webp": "image/webp",
}


def process_one(path: Path, display_name: str, config: Config, bucket, db) -> bool:
    """Import one local original. Returns False if it was already imported."""
    drive_file_id = path.stem
    document = db.collection("photos").document(drive_file_id)
    if document.get().exists:
        return False

    with Image.open(path) as raw:
        taken_at = read_taken_at(raw)
        width, height = oriented_size(raw)
        large = encode_jpeg(make_rendition(raw, config.large_edge), LARGE_QUALITY)
        thumb = encode_jpeg(make_rendition(raw, config.thumb_edge), THUMB_QUALITY)

    suffix = path.suffix.lower()
    paths = {
        "original": upload_bytes(
            bucket,
            config.blob_path(drive_file_id, f"original{suffix}"),
            path.read_bytes(),
            CONTENT_TYPES.get(suffix, "application/octet-stream"),
        ),
        "large": upload_bytes(
            bucket, config.blob_path(drive_file_id, "large.jpg"), large, "image/jpeg"
        ),
        "thumb": upload_bytes(
            bucket, config.blob_path(drive_file_id, "thumb.jpg"), thumb, "image/jpeg"
        ),
    }

    document.set(
        {
            "driveFileId": drive_file_id,
            "fileName": display_name,
            "paths": paths,
            "width": width,
            "height": height,
            "takenAt": taken_at,
            "peopleIds": [],
            "faceCount": 0,
            "facesDetectedAt": None,
            "createdAt": firestore.SERVER_TIMESTAMP,
        }
    )
    return True


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    bucket = get_bucket(config)
    db = firestore_client(config)
    manifest = read_manifest(config)

    if not config.originals_dir.is_dir():
        print(f"error: no originals in {config.originals_dir}; run 01_sync_drive.py first", file=sys.stderr)
        return 1

    originals = sorted(
        p
        for p in config.originals_dir.iterdir()
        if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in CONTENT_TYPES
    )
    if not originals:
        print(f"error: no originals in {config.originals_dir}; run 01_sync_drive.py first", file=sys.stderr)
        return 1

    imported = skipped = failed = 0
    for index, path in enumerate(originals, start=1):
        file_name_for_display = path.name  # fallback for error messages only
        try:
            display_name = get_display_name_from_manifest(manifest, path.stem)
            if process_one(path, display_name, config, bucket, db):
                imported += 1
                print(f"[{index}/{len(originals)}] imported {display_name}")
            else:
                skipped += 1
        except Exception as error:  # keep going; one bad file must not stop 2000
            failed += 1
            print(f"[{index}/{len(originals)}] FAILED {file_name_for_display}: {error}", file=sys.stderr)

    print(f"done: {imported} imported, {skipped} already present, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
