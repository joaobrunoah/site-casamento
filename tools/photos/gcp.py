"""Authenticated Google Cloud and Drive clients, built from a Config."""

from __future__ import annotations

from typing import Iterable, Iterator, Sequence, TypeVar

from google.cloud import firestore, storage
from google.oauth2 import service_account
from googleapiclient.discovery import build

from config import Config

DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
FIRESTORE_BATCH_LIMIT = 450

T = TypeVar("T")


def credentials(config: Config, scopes: Sequence[str] | None = None):
    return service_account.Credentials.from_service_account_file(
        str(config.credentials_path), scopes=list(scopes) if scopes else None
    )


def firestore_client(config: Config) -> firestore.Client:
    return firestore.Client(
        project=config.project_id, credentials=credentials(config)
    )


def get_bucket(config: Config):
    client = storage.Client(
        project=config.project_id, credentials=credentials(config)
    )
    return client.bucket(config.bucket_name)


def drive_service(config: Config):
    return build(
        "drive",
        "v3",
        credentials=credentials(config, DRIVE_SCOPES),
        cache_discovery=False,
    )


def upload_bytes(bucket, path: str, data: bytes, content_type: str) -> str:
    """Upload bytes to `path` in the bucket and return that path."""
    blob = bucket.blob(path)
    blob.upload_from_string(data, content_type=content_type)
    return path


def chunked(items: Iterable[T], size: int = FIRESTORE_BATCH_LIMIT) -> Iterator[list[T]]:
    """Split an iterable into lists no larger than a Firestore batch allows.

    Note that Firestore caps a transaction by total size, not only by write
    count, and index entries count towards it. A batch of 450 deletes against
    documents holding a 512-element array field once failed with "Transaction
    too big" because it also had to tear down ~230,000 index entries. The
    embedding and centroid fields are exempted from indexing in
    firestore.indexes.json for exactly this reason; if a batch of writes ever
    hits that error again, a large indexed field is the first thing to check.
    """
    batch: list[T] = []
    for item in items:
        batch.append(item)
        if len(batch) >= size:
            yield batch
            batch = []
    if batch:
        yield batch
