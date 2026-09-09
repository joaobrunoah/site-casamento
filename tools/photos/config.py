"""Environment-driven configuration for the photo pipeline."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

REQUIRED_VARS = (
    "GCP_PROJECT",
    "PHOTOS_BUCKET",
    "DRIVE_FOLDER_ID",
    "GOOGLE_APPLICATION_CREDENTIALS",
)


class ConfigError(RuntimeError):
    """Raised when the environment cannot produce a usable Config."""


@dataclass(frozen=True)
class Config:
    project_id: str
    bucket_name: str
    drive_folder_id: str
    credentials_path: Path
    work_dir: Path
    storage_prefix: str = "photos"
    thumb_edge: int = 500
    large_edge: int = 1600
    face_crop_size: int = 200
    face_crop_padding: float = 0.3
    match_threshold: float = 0.55
    cluster_threshold: float = 0.55

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Config":
        env = os.environ if env is None else env

        missing = [name for name in REQUIRED_VARS if not env.get(name)]
        if missing:
            raise ConfigError(
                "Missing required environment variables: " + ", ".join(missing)
            )

        credentials_path = Path(env["GOOGLE_APPLICATION_CREDENTIALS"]).expanduser()
        if not credentials_path.is_file():
            raise ConfigError(f"Credentials file not found: {credentials_path}")

        return cls(
            project_id=env["GCP_PROJECT"],
            bucket_name=env["PHOTOS_BUCKET"],
            drive_folder_id=env["DRIVE_FOLDER_ID"],
            credentials_path=credentials_path,
            work_dir=Path(env.get("PHOTOS_WORK_DIR", ".work")).expanduser(),
            match_threshold=float(env.get("MATCH_THRESHOLD", 0.55)),
            cluster_threshold=float(env.get("CLUSTER_THRESHOLD", 0.55)),
        )

    @property
    def originals_dir(self) -> Path:
        return self.work_dir / "originals"

    def blob_path(self, *parts: str) -> str:
        return "/".join((self.storage_prefix, *parts))
