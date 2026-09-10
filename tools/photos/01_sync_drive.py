#!/usr/bin/env python3
"""Stage 1: download every image in the Drive folder to the local work directory."""

from __future__ import annotations

import sys
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed

from config import Config, ConfigError
from drive_sync import (
    download_file,
    list_folder_images,
    local_path_for,
    pending_entries,
    write_manifest,
)
from gcp import drive_service

# googleapiclient builds on httplib2, which is NOT thread-safe: sharing one
# service across workers yields interleaved, corrupted responses rather than a
# clean error. Each thread therefore builds and keeps its own client.
_thread_state = threading.local()


def _service_for_this_thread(config: Config):
    service = getattr(_thread_state, "service", None)
    if service is None:
        service = drive_service(config)
        _thread_state.service = service
    return service


def _download_entry(config: Config, entry: dict) -> dict:
    destination = local_path_for(config, entry["id"], entry["name"])
    download_file(_service_for_this_thread(config), entry["id"], destination)
    return entry


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    service = drive_service(config)
    config.originals_dir.mkdir(parents=True, exist_ok=True)

    # Materialise the listing and record it before downloading anything, so an
    # interrupted run still leaves a complete manifest for stage 2.
    entries = list(list_folder_images(service, config.drive_folder_id))
    write_manifest(config, entries)

    pending = pending_entries(config, entries)
    skipped = len(entries) - len(pending)
    if not pending:
        print(f"done: nothing to download, {skipped} already present")
        return 0

    print(
        f"{len(pending)} to download ({skipped} already present), "
        f"{config.download_workers} at a time"
    )

    downloaded = failed = 0
    with ThreadPoolExecutor(max_workers=config.download_workers) as pool:
        futures = {
            pool.submit(_download_entry, config, entry): entry for entry in pending
        }
        for position, future in enumerate(as_completed(futures), start=1):
            entry = futures[future]
            try:
                future.result()
            except Exception as error:
                # One transient Drive error across ~2000 requests must not
                # abandon the run. Re-running picks up whatever failed.
                failed += 1
                print(
                    f"[{position}/{len(pending)}] FAILED {entry['name']}: {error}",
                    file=sys.stderr,
                )
            else:
                downloaded += 1
                print(f"[{position}/{len(pending)}] {entry['name']}")

    print(f"done: {downloaded} downloaded, {skipped} already present, {failed} failed")
    if failed:
        print("re-run to retry the failures", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
