"""Listing and downloading the source photos from Google Drive."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable, Iterator

from googleapiclient.http import MediaIoBaseDownload

from config import Config

MANIFEST_NAME = "manifest.json"
IMAGE_MIME_PREFIX = "image/"
PAGE_SIZE = 1000
DOWNLOAD_CHUNK_BYTES = 8 * 1024 * 1024
LIST_FIELDS = "nextPageToken, files(id, name, mimeType, size)"


def list_folder_images(service, folder_id: str) -> Iterator[dict]:
    """Yield metadata for every image directly inside `folder_id`."""
    query = f"'{folder_id}' in parents and trashed = false"
    page_token = None

    while True:
        response = (
            service.files()
            .list(
                q=query,
                pageSize=PAGE_SIZE,
                fields=LIST_FIELDS,
                pageToken=page_token,
                supportsAllDrives=True,
                includeItemsFromAllDrives=True,
            )
            .execute()
        )

        for entry in response.get("files", []):
            if entry.get("mimeType", "").startswith(IMAGE_MIME_PREFIX):
                yield entry

        page_token = response.get("nextPageToken")
        if not page_token:
            return


def local_path_for(config: Config, file_id: str, file_name: str) -> Path:
    """Local cache path for a Drive file, keyed by id so duplicate names are safe."""
    suffix = Path(file_name).suffix.lower() or ".jpg"
    return config.originals_dir / f"{file_id}{suffix}"


def pending_entries(config: Config, entries: Iterable[dict]) -> list[dict]:
    """The entries still needing download.

    A `.part` file is an interrupted download, not a finished one, so it does
    not count as present — only the renamed destination does.
    """
    return [
        entry
        for entry in entries
        if not local_path_for(config, entry["id"], entry["name"]).exists()
    ]


def download_file(service, file_id: str, destination: Path) -> Path:
    """Download a Drive file, writing atomically so a crash cannot leave a partial."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + ".part")

    request = service.files().get_media(fileId=file_id)
    try:
        with open(partial, "wb") as handle:
            downloader = MediaIoBaseDownload(handle, request, chunksize=DOWNLOAD_CHUNK_BYTES)
            done = False
            while not done:
                _, done = downloader.next_chunk()
    except Exception:
        partial.unlink(missing_ok=True)
        raise

    partial.rename(destination)
    return destination


def write_manifest(config: Config, entries: Iterable[dict]) -> Path:
    """Record Drive metadata so later stages can recover each photo's real name."""
    path = config.work_dir / MANIFEST_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({entry["id"]: entry for entry in entries}, ensure_ascii=False, indent=2)
    )
    return path


def read_manifest(config: Config) -> dict[str, dict]:
    """Load the stage 1 manifest, or an empty mapping if it was never written."""
    path = config.work_dir / MANIFEST_NAME
    if not path.is_file():
        return {}
    return json.loads(path.read_text())
