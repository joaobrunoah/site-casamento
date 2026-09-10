"""Environment-driven configuration for the photo pipeline."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from dotenv import load_dotenv

# Anchored to this file rather than the working directory, so every stage finds
# the same .env no matter where it is invoked from.
ENV_FILE = Path(__file__).resolve().parent / ".env"

# Drive downloads run concurrently. Measured against a real ~1700-photo folder:
# each stream sits at roughly 2.1 MB/s no matter how many run in parallel, so
# the limit is per-connection on Drive's side rather than local bandwidth or a
# per-user quota. Throughput scaled linearly from 6 to 15 workers
# (12.5 -> 21.8 -> 30.8 MB/s) against a line measured at ~43.5 MB/s.
#
# 12 therefore saturates an ordinary connection, and the cap is set where the
# measured ceiling lands (~43.5 / 2.1) rather than by feel — it exists to stop a
# typo spawning hundreds of threads, not to ration throughput.
DEFAULT_DOWNLOAD_WORKERS = 12
MAX_DOWNLOAD_WORKERS = 24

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
    download_workers: int = DEFAULT_DOWNLOAD_WORKERS

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Config":
        if env is None:
            # override=False: a variable exported in the shell beats the .env,
            # so a single value can be changed for one run without editing it.
            load_dotenv(ENV_FILE, override=False)
            env = os.environ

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
            download_workers=min(
                MAX_DOWNLOAD_WORKERS,
                max(1, int(env.get("DOWNLOAD_WORKERS", DEFAULT_DOWNLOAD_WORKERS))),
            ),
        )

    @property
    def originals_dir(self) -> Path:
        return self.work_dir / "originals"

    def blob_path(self, *parts: str) -> str:
        return "/".join((self.storage_prefix, *parts))
