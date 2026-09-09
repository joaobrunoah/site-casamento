#!/usr/bin/env python3
"""Stage 1: download every image in the Drive folder to the local work directory."""

from __future__ import annotations

import sys

from config import Config, ConfigError
from drive_sync import download_file, list_folder_images, local_path_for, write_manifest
from gcp import drive_service


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    service = drive_service(config)
    config.originals_dir.mkdir(parents=True, exist_ok=True)

    # Materialize the listing before downloading
    entries = list(list_folder_images(service, config.drive_folder_id))

    # Write manifest immediately, before download loop
    write_manifest(config, entries)

    # Download the files
    downloaded = skipped = 0
    for index, entry in enumerate(entries, start=1):
        destination = local_path_for(config, entry["id"], entry["name"])
        if destination.exists():
            skipped += 1
            continue

        print(f"[{index}/{len(entries)}] downloading {entry['name']} -> {destination.name}")
        download_file(service, entry["id"], destination)
        downloaded += 1

    print(f"done: {downloaded} downloaded, {skipped} already present")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
