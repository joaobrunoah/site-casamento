# Photos Pipeline (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import ~2000 photos from a Google Drive folder into GCS and Firestore, detect every face, and group the faces into people — so that later phases have real data to serve.

**Architecture:** A standalone Python package at `tools/photos/`, run by hand from a laptop, never deployed. Four numbered entry scripts run in sequence, each idempotent per photo so an interrupted run resumes. All decision logic lives in importable, cloud-free modules (`config`, `images`, `faces`, `clustering`, `drive_sync`) that are unit-tested; the numbered scripts are thin orchestrators that wire those functions to Firestore, GCS, and Drive.

**Tech Stack:** Python 3.12, InsightFace (`buffalo_l`) on onnxruntime CPU, scikit-learn agglomerative clustering, Pillow, `google-cloud-firestore`, `google-cloud-storage`, `google-api-python-client`, pytest. Plus one Node change: `firestore.rules` with a `@firebase/rules-unit-testing` test.

**Spec:** `docs/superpowers/specs/2026-09-09-photos-page-design.md`

## Global Constraints

- **Python 3.12 exactly.** Available at `/opt/homebrew/bin/python3.12`. The machine's default `python3` is 3.14, for which `onnxruntime` and `insightface` publish no wheels. Every command in this plan uses the venv at `tools/photos/venv`.
- **numpy pinned below 2.0.** `insightface==0.7.3` breaks against numpy 2.x.
- **Nothing in `tools/photos/` is imported by the Node build or deployed.** It has its own dependencies and lifecycle.
- **Face embeddings and person centroids are biometric data.** They live in Firestore but must never be reachable by a browser client and must never appear in an API response.
- **Stage 4 may only write to faces where `personId is None` and `assignedBy != "admin"`.** This preserves all manual corrections and is the single most important invariant in the phase.
- **Thresholds:** `MATCH_THRESHOLD = 0.55` (cosine similarity against a person centroid), `CLUSTER_THRESHOLD = 0.55` (agglomerative cosine distance). Both overridable by environment variable; both expected to need tuning.
- **Renditions:** `thumb` 500px long edge at JPEG quality 80; `large` 1600px long edge at quality 85. Neither ever upscales.
- **Face crops:** 30% padding on each side, stored at 200px.
- **GCS layout:** `photos/{driveFileId}/original.<ext>`, `.../large.jpg`, `.../thumb.jpg`, `.../faces/{faceId}.jpg`.
- **The bucket grants no public access.** The photos page is admin-only and Phase 2 serves short-lived V4 signed URLs. Do not add an `allUsers` binding at any point in this phase.
- **Firestore document ids:** a photo's id is its Drive file ID.
- **Commit after every task.**

---

### Task 1: Scaffold the pipeline package with validated configuration

The pipeline needs roughly a dozen settings (project, bucket, Drive folder, credentials, thresholds, sizes). Reading `os.environ` ad hoc in four scripts guarantees they drift apart and fail deep into a 40-minute run. One frozen dataclass, validated up front, fails in the first second instead.

**Files:**
- Create: `tools/photos/requirements.txt`
- Create: `tools/photos/pytest.ini`
- Create: `tools/photos/.gitignore`
- Create: `tools/photos/README.md`
- Create: `tools/photos/config.py`
- Test: `tools/photos/tests/test_config.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `Config` frozen dataclass with fields `project_id: str`, `bucket_name: str`, `drive_folder_id: str`, `credentials_path: Path`, `work_dir: Path`, `storage_prefix: str`, `thumb_edge: int`, `large_edge: int`, `face_crop_size: int`, `face_crop_padding: float`, `match_threshold: float`, `cluster_threshold: float`; classmethod `Config.from_env(env: Mapping[str, str] | None = None) -> Config`; exception `ConfigError(RuntimeError)`; properties `originals_dir: Path` and `Config.blob_path(*parts: str) -> str`.

- [ ] **Step 1: Create the venv and dependency manifest**

```bash
cd tools/photos 2>/dev/null || mkdir -p tools/photos && cd tools/photos
/opt/homebrew/bin/python3.12 -m venv venv
```

`tools/photos/requirements.txt`:

```
google-api-python-client==2.149.0
google-auth==2.35.0
google-cloud-firestore==2.19.0
google-cloud-storage==2.18.2
insightface==0.7.3
numpy==1.26.4
onnxruntime==1.19.2
opencv-python-headless==4.10.0.84
pillow==10.4.0
scikit-learn==1.5.2
pytest==8.3.3
```

```bash
./venv/bin/pip install -r requirements.txt
```

`insightface` builds a Cython extension and needs Xcode command line tools. If it fails, run `xcode-select --install` and retry. Do not "fix" it by loosening the numpy pin.

- [ ] **Step 2: Create pytest config and gitignore**

`tools/photos/pytest.ini`:

```ini
[pytest]
pythonpath = .
testpaths = tests
```

`tools/photos/.gitignore`:

```
venv/
__pycache__/
.work/
*.pyc
.pytest_cache/
```

- [ ] **Step 3: Write the failing test**

`tools/photos/tests/test_config.py`:

```python
from pathlib import Path

import pytest

from config import Config, ConfigError


def base_env(creds: Path) -> dict:
    return {
        "GCP_PROJECT": "casamento-mari-joao",
        "PHOTOS_BUCKET": "casamento-mari-joao.appspot.com",
        "DRIVE_FOLDER_ID": "1AbCdEf",
        "GOOGLE_APPLICATION_CREDENTIALS": str(creds),
    }


@pytest.fixture
def creds(tmp_path: Path) -> Path:
    path = tmp_path / "sa.json"
    path.write_text("{}")
    return path


def test_from_env_reads_required_values(creds):
    config = Config.from_env(base_env(creds))
    assert config.project_id == "casamento-mari-joao"
    assert config.bucket_name == "casamento-mari-joao.appspot.com"
    assert config.drive_folder_id == "1AbCdEf"
    assert config.credentials_path == creds


def test_from_env_applies_documented_defaults(creds):
    config = Config.from_env(base_env(creds))
    assert config.thumb_edge == 500
    assert config.large_edge == 1600
    assert config.face_crop_size == 200
    assert config.face_crop_padding == 0.3
    assert config.match_threshold == 0.55
    assert config.cluster_threshold == 0.55
    assert config.storage_prefix == "photos"


def test_thresholds_are_overridable(creds):
    env = base_env(creds) | {"MATCH_THRESHOLD": "0.62", "CLUSTER_THRESHOLD": "0.48"}
    config = Config.from_env(env)
    assert config.match_threshold == 0.62
    assert config.cluster_threshold == 0.48


def test_missing_variables_are_all_reported_at_once(creds):
    env = base_env(creds)
    del env["GCP_PROJECT"]
    del env["DRIVE_FOLDER_ID"]
    with pytest.raises(ConfigError) as excinfo:
        Config.from_env(env)
    message = str(excinfo.value)
    assert "GCP_PROJECT" in message
    assert "DRIVE_FOLDER_ID" in message


def test_missing_credentials_file_is_rejected(tmp_path):
    env = base_env(tmp_path / "nope.json")
    with pytest.raises(ConfigError, match="not found"):
        Config.from_env(env)


def test_originals_dir_lives_under_work_dir(creds, tmp_path):
    env = base_env(creds) | {"PHOTOS_WORK_DIR": str(tmp_path / "work")}
    config = Config.from_env(env)
    assert config.originals_dir == tmp_path / "work" / "originals"


def test_blob_path_joins_under_the_storage_prefix(creds):
    config = Config.from_env(base_env(creds))
    assert config.blob_path("fileid", "thumb.jpg") == "photos/fileid/thumb.jpg"
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_config.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'config'`

- [ ] **Step 5: Write the implementation**

`tools/photos/config.py`:

```python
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
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_config.py -v`
Expected: PASS, 7 tests

- [ ] **Step 7: Write the README**

`tools/photos/README.md`:

````markdown
# Photo pipeline

Offline batch tooling that imports the wedding photos from Google Drive into
GCS + Firestore and catalogs the people in them. Run by hand from a laptop.
Never deployed; not part of the Node build.

Design: `docs/superpowers/specs/2026-09-09-photos-page-design.md`

## One-time setup

Requires Python 3.12 — `onnxruntime` and `insightface` have no wheels for 3.14.

```bash
/opt/homebrew/bin/python3.12 -m venv venv
./venv/bin/pip install -r requirements.txt
```

Then, in the Google Cloud console:

1. Create a service account with `roles/datastore.user` and
   `roles/storage.objectAdmin`. Download its JSON key.
2. Share the Drive photo folder with the service account's email address,
   read-only.

Do **not** grant `allUsers` any access to the bucket. The photos page is
admin-only, and Phase 2 serves short-lived signed URLs minted with this same
service account's private key.

## Configuration

```bash
export GCP_PROJECT=casamento-mari-joao
export PHOTOS_BUCKET=casamento-mari-joao.appspot.com
export DRIVE_FOLDER_ID=<the folder id from its Drive URL>
export GOOGLE_APPLICATION_CREDENTIALS=$HOME/.secrets/photos-sa.json
export PHOTOS_WORK_DIR=.work
```

Optional: `MATCH_THRESHOLD`, `CLUSTER_THRESHOLD` (both default 0.55).

## Running

Stages are idempotent per photo. Interrupt and re-run freely.

```bash
./venv/bin/python 01_sync_drive.py     # download originals
./venv/bin/python 02_process.py        # renditions + photos documents
./venv/bin/python 03_detect_faces.py   # face crops + embeddings
./venv/bin/python 04_cluster.py        # group faces into people
```

Only stage 4 is expected to be re-run for tuning. It never modifies a face that
an admin has touched, so re-running it cannot destroy manual corrections.

## Tests

```bash
./venv/bin/pytest -v
```
````

- [ ] **Step 8: Commit**

```bash
cd /Users/joaoabouhatemdeliz/Work/SideProject/site-casamento
git add tools/photos
git commit -m "Add photo pipeline scaffold with validated configuration"
```

---

### Task 2: Lock down Firestore rules

The current rules grant `allow read: if true` on every document. Face embeddings are biometric data, so shipping them into a database with a public read wildcard is not acceptable. The client bundles the Firebase JS SDK, which makes this directly exploitable from a browser console.

The obvious fix — adding `match /faces/{id} { allow read: if false; }` — does not work. Firestore evaluates rules as a union of allows: if *any* matching rule grants access, access is granted. A narrow deny cannot override a broad allow. The wildcard itself has to change.

That is safe here: `client/src` contains no Firestore imports and no `initializeApp` call, so the `firebase` dependency is currently unused. Every read already goes through the Nest API, which uses the Admin SDK and bypasses rules entirely.

**Files:**
- Modify: `firestore.rules` (entire file, 9 lines)
- Modify: `package.json` (add `test:rules` script and one devDependency)
- Test: `scripts/rules.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing importable. Guarantees that no browser client can read `photos`, `people`, or `faces`.

- [ ] **Step 1: Add the test dependency and script**

```bash
npm install --save-dev @firebase/rules-unit-testing@^3.0.4
```

Add to the `scripts` block of the root `package.json`:

```json
"test:rules": "firebase emulators:exec --only firestore --project demo-project 'node --test scripts/rules.test.mjs'"
```

`firebase-tools` is already a root devDependency, and `firebase.json` already puts the Firestore emulator on port 8081.

- [ ] **Step 2: Write the failing test**

`scripts/rules.test.mjs`:

```javascript
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  assertFails,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';

const PROTECTED_DOCS = ['photos/photo1', 'people/person1', 'faces/face1'];

async function testEnv() {
  return initializeTestEnvironment({
    projectId: 'demo-project',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8081,
    },
  });
}

test('an anonymous browser client cannot read the photo catalog', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const db = env.unauthenticatedContext().firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(db.doc(path).get());
  }
});

test('a signed-in browser client cannot read the photo catalog either', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const db = env.authenticatedContext('someone').firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(db.doc(path).get());
  }
});

test('no browser client can write the photo catalog', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const anonymous = env.unauthenticatedContext().firestore();
  const signedIn = env.authenticatedContext('someone').firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(anonymous.doc(path).set({ tampered: true }));
    await assertFails(signedIn.doc(path).set({ tampered: true }));
  }
});
```

The signed-in case matters on its own: the existing rules already allow any
authenticated write, so without that test a partial fix would look green.

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:rules`
Expected: FAIL. The current rules allow reads, so `assertFails` rejects with a message about the operation unexpectedly succeeding.

- [ ] **Step 4: Rewrite the rules**

`firestore.rules`, complete replacement:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Every read and write goes through the Nest API, which uses the Firebase
    // Admin SDK and bypasses these rules. No browser client touches Firestore
    // directly, so nothing here needs to be reachable from the web SDK.
    //
    // This must stay deny-all: the `faces` collection holds face embeddings and
    // `people` holds person centroids, both of which are biometric data. Rules
    // are a union of allows, so re-introducing any broad `allow read` grant
    // would expose them regardless of narrower deny rules added alongside it.
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:rules`
Expected: PASS, 3 tests

- [ ] **Step 6: Verify the running app still works**

Run: `npm run dev`, then load `http://localhost:3000` and confirm the home page, the gift list, and the RSVP form still populate. They read through the API, so deny-all rules must not affect them. Stop the dev server afterwards.

If anything breaks here, stop and report it rather than loosening the rules — a break would mean some client path reads Firestore directly, which contradicts the grep and needs investigating.

- [ ] **Step 7: Commit**

```bash
git add firestore.rules scripts/rules.test.mjs package.json package-lock.json
git commit -m "Lock down Firestore rules to deny all direct client access"
```

---

### Task 3: Drive listing and download (stage 1)

**Files:**
- Create: `tools/photos/gcp.py`
- Create: `tools/photos/drive_sync.py`
- Create: `tools/photos/01_sync_drive.py`
- Test: `tools/photos/tests/test_drive_sync.py`

**Interfaces:**
- Consumes: `Config` from Task 1.
- Produces:
  - `gcp.credentials(config, scopes=None)`, `gcp.firestore_client(config)`, `gcp.get_bucket(config)`, `gcp.drive_service(config)`, `gcp.upload_bytes(bucket, path: str, data: bytes, content_type: str) -> str`, `gcp.chunked(items, size=450)`
  - `drive_sync.list_folder_images(service, folder_id) -> Iterator[dict]` yielding `{"id", "name", "mimeType", "size"}`
  - `drive_sync.local_path_for(config, file_id: str, file_name: str) -> Path`
  - `drive_sync.download_file(service, file_id: str, destination: Path) -> Path`
  - `drive_sync.write_manifest(config, entries: Iterable[dict]) -> Path`
  - `drive_sync.read_manifest(config) -> dict[str, dict]` keyed by Drive file id

- [ ] **Step 1: Write the failing test**

`tools/photos/tests/test_drive_sync.py`. The Drive client is a chain of builder calls, so the fake mirrors that shape rather than using a mocking library — it keeps the test readable and asserts on the query actually sent.

```python
from pathlib import Path

from config import Config
from drive_sync import list_folder_images, local_path_for, read_manifest, write_manifest


class FakeRequest:
    def __init__(self, payload):
        self.payload = payload

    def execute(self):
        return self.payload


class FakeFiles:
    def __init__(self, pages):
        self.pages = pages
        self.calls = []

    def list(self, **kwargs):
        self.calls.append(kwargs)
        return FakeRequest(self.pages[len(self.calls) - 1])


class FakeService:
    def __init__(self, pages):
        self._files = FakeFiles(pages)

    def files(self):
        return self._files


def test_yields_every_image_across_pages():
    service = FakeService([
        {
            "files": [
                {"id": "a", "name": "1.jpg", "mimeType": "image/jpeg", "size": "10"},
            ],
            "nextPageToken": "page2",
        },
        {
            "files": [
                {"id": "b", "name": "2.png", "mimeType": "image/png", "size": "20"},
            ],
        },
    ])

    results = list(list_folder_images(service, "FOLDER"))

    assert [item["id"] for item in results] == ["a", "b"]


def test_skips_non_image_entries():
    service = FakeService([
        {
            "files": [
                {"id": "a", "name": "1.jpg", "mimeType": "image/jpeg", "size": "10"},
                {"id": "d", "name": "sub", "mimeType": "application/vnd.google-apps.folder"},
                {"id": "v", "name": "clip.mov", "mimeType": "video/quicktime"},
            ],
        },
    ])

    results = list(list_folder_images(service, "FOLDER"))

    assert [item["id"] for item in results] == ["a"]


def test_query_scopes_to_the_folder_and_excludes_trash():
    service = FakeService([{"files": []}])

    list(list_folder_images(service, "FOLDER"))

    query = service.files().calls[0]["q"]
    assert "'FOLDER' in parents" in query
    assert "trashed = false" in query


def test_second_page_is_requested_with_the_token():
    service = FakeService([
        {"files": [], "nextPageToken": "page2"},
        {"files": []},
    ])

    list(list_folder_images(service, "FOLDER"))

    calls = service.files().calls
    assert len(calls) == 2
    assert calls[0]["pageToken"] is None
    assert calls[1]["pageToken"] == "page2"


def test_local_path_is_keyed_by_file_id_and_keeps_the_extension(tmp_path):
    path = local_path_for(config_for(tmp_path), "abc123", "Foto Da Festa.JPG")

    assert path == tmp_path / "work" / "originals" / "abc123.jpg"


def test_manifest_roundtrips_the_original_drive_names(tmp_path):
    config = config_for(tmp_path)
    entries = [
        {"id": "abc123", "name": "Foto Da Festa.JPG", "mimeType": "image/jpeg", "size": "10"},
        {"id": "def456", "name": "Foto Da Festa.JPG", "mimeType": "image/jpeg", "size": "20"},
    ]

    write_manifest(config, entries)

    manifest = read_manifest(config)
    assert manifest["abc123"]["name"] == "Foto Da Festa.JPG"
    assert manifest["def456"]["name"] == "Foto Da Festa.JPG"


def test_a_missing_manifest_reads_as_empty(tmp_path):
    assert read_manifest(config_for(tmp_path)) == {}


def config_for(tmp_path) -> Config:
    return Config(
        project_id="p",
        bucket_name="b",
        drive_folder_id="f",
        credentials_path=tmp_path / "sa.json",
        work_dir=tmp_path / "work",
    )
```

The duplicate-name case in the manifest test is the whole reason local files are
keyed by Drive id: two photos really can share a display name.

Naming the local file by Drive id rather than by display name matters: Drive
allows duplicate names in a folder, and the id is what the Firestore document is
keyed on. Stage 2 recovers the id from the filename stem.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_drive_sync.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'drive_sync'`

- [ ] **Step 3: Write the GCP client factories**

`tools/photos/gcp.py`:

```python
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
    """Split an iterable into lists no larger than a Firestore batch allows."""
    batch: list[T] = []
    for item in items:
        batch.append(item)
        if len(batch) >= size:
            yield batch
            batch = []
    if batch:
        yield batch
```

The batch limit is 450 rather than Firestore's hard 500 to leave room for the
extra writes that stage 4 attaches to a batch alongside each face update.

- [ ] **Step 4: Write the Drive sync module**

`tools/photos/drive_sync.py`:

```python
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


def download_file(service, file_id: str, destination: Path) -> Path:
    """Download a Drive file, writing atomically so a crash cannot leave a partial."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + ".part")

    request = service.files().get_media(fileId=file_id)
    with open(partial, "wb") as handle:
        downloader = MediaIoBaseDownload(handle, request, chunksize=DOWNLOAD_CHUNK_BYTES)
        done = False
        while not done:
            _, done = downloader.next_chunk()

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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_drive_sync.py -v`
Expected: PASS, 7 tests

- [ ] **Step 6: Write the stage 1 entry script**

`tools/photos/01_sync_drive.py`:

```python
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

    entries = []
    downloaded = skipped = 0
    for index, entry in enumerate(list_folder_images(service, config.drive_folder_id), start=1):
        entries.append(entry)
        destination = local_path_for(config, entry["id"], entry["name"])
        if destination.exists():
            skipped += 1
            continue

        print(f"[{index}] downloading {entry['name']} -> {destination.name}")
        download_file(service, entry["id"], destination)
        downloaded += 1

    write_manifest(config, entries)
    print(f"done: {downloaded} downloaded, {skipped} already present")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```

The manifest is what carries each photo's human-readable Drive name forward.
Local files are named by Drive id (names are not unique in a Drive folder), so
without it stage 2 would have no way to recover the real filename and would
store `1AbCdEf.jpg` as the photo's `fileName`.

- [ ] **Step 7: Commit**

```bash
git add tools/photos
git commit -m "Add Drive listing and download for photo pipeline stage 1"
```

---

### Task 4: Image renditions and the photos documents (stage 2)

**Files:**
- Create: `tools/photos/images.py`
- Create: `tools/photos/02_process.py`
- Test: `tools/photos/tests/test_images.py`

**Interfaces:**
- Consumes: `Config`, `gcp.get_bucket`, `gcp.firestore_client`, `gcp.upload_bytes`, `Config.blob_path`.
- Produces:
  - `images.parse_exif_datetime(value: str | None) -> datetime | None`
  - `images.read_taken_at(image: Image.Image) -> datetime | None`
  - `images.fit_long_edge(size: tuple[int, int], long_edge: int) -> tuple[int, int]`
  - `images.oriented_size(image: Image.Image) -> tuple[int, int]`
  - `images.make_rendition(image: Image.Image, long_edge: int) -> Image.Image`
  - `images.encode_jpeg(image: Image.Image, quality: int) -> bytes`
  - Firestore `photos/{driveFileId}` documents matching the spec schema.

- [ ] **Step 1: Write the failing test**

`tools/photos/tests/test_images.py`:

```python
import io
from datetime import datetime

import pytest
from PIL import Image

from images import (
    encode_jpeg,
    fit_long_edge,
    make_rendition,
    oriented_size,
    parse_exif_datetime,
)


def test_parses_a_valid_exif_timestamp():
    assert parse_exif_datetime("2026:05:16 14:30:00") == datetime(2026, 5, 16, 14, 30)


@pytest.mark.parametrize("value", [None, "", "   ", "not a date", "2026-05-16 14:30:00"])
def test_unusable_exif_timestamps_become_none(value):
    assert parse_exif_datetime(value) is None


def test_landscape_scales_by_width():
    assert fit_long_edge((4000, 3000), 1600) == (1600, 1200)


def test_portrait_scales_by_height():
    assert fit_long_edge((3000, 4000), 1600) == (1200, 1600)


def test_square_scales_evenly():
    assert fit_long_edge((2000, 2000), 500) == (500, 500)


def test_small_images_are_never_upscaled():
    assert fit_long_edge((320, 240), 1600) == (320, 240)


def test_a_degenerate_size_is_rejected():
    with pytest.raises(ValueError):
        fit_long_edge((0, 100), 500)


def test_rendition_respects_the_long_edge():
    source = Image.new("RGB", (4000, 3000), "red")
    assert make_rendition(source, 500).size == (500, 375)


def test_rendition_of_a_palette_image_is_rgb():
    source = Image.new("P", (800, 600))
    assert make_rendition(source, 500).mode == "RGB"


def test_oriented_size_swaps_axes_for_a_rotated_photo():
    """A photo shot in portrait is stored landscape with an orientation tag."""
    source = Image.new("RGB", (4000, 3000), "red")
    exif = source.getexif()
    exif[274] = 6  # EXIF orientation: rotate 90 degrees clockwise

    buffer = io.BytesIO()
    source.save(buffer, format="JPEG", exif=exif.tobytes())
    buffer.seek(0)

    assert oriented_size(Image.open(buffer)) == (3000, 4000)


def test_encode_jpeg_produces_decodable_bytes():
    source = Image.new("RGB", (100, 80), "blue")

    data = encode_jpeg(source, 80)

    assert data[:2] == b"\xff\xd8"  # JPEG start-of-image marker
    assert Image.open(io.BytesIO(data)).size == (100, 80)
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_images.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'images'`

- [ ] **Step 3: Write the implementation**

`tools/photos/images.py`:

```python
"""Pure image transforms used by the pipeline. No cloud access."""

from __future__ import annotations

import io
from datetime import datetime

from PIL import Image, ImageOps

EXIF_DATETIME_ORIGINAL = 36867
EXIF_FORMAT = "%Y:%m:%d %H:%M:%S"


def parse_exif_datetime(value: str | None) -> datetime | None:
    """Parse an EXIF DateTimeOriginal string, returning None if unusable."""
    if not value or not value.strip():
        return None
    try:
        return datetime.strptime(value.strip(), EXIF_FORMAT)
    except ValueError:
        return None


def read_taken_at(image: Image.Image) -> datetime | None:
    exif = image.getexif()
    if not exif:
        return None
    return parse_exif_datetime(exif.get(EXIF_DATETIME_ORIGINAL))


def fit_long_edge(size: tuple[int, int], long_edge: int) -> tuple[int, int]:
    """Scale a (width, height) so its longest side is `long_edge`. Never upscales."""
    width, height = size
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {size}")

    longest = max(width, height)
    if longest <= long_edge:
        return (width, height)

    scale = long_edge / longest
    return (max(1, round(width * scale)), max(1, round(height * scale)))


def oriented_size(image: Image.Image) -> tuple[int, int]:
    """Dimensions after the EXIF orientation tag has been applied."""
    return ImageOps.exif_transpose(image).size


def make_rendition(image: Image.Image, long_edge: int) -> Image.Image:
    """Apply EXIF orientation, convert to RGB, and downscale to `long_edge`."""
    oriented = ImageOps.exif_transpose(image).convert("RGB")
    target = fit_long_edge(oriented.size, long_edge)
    if target == oriented.size:
        return oriented
    return oriented.resize(target, Image.LANCZOS)


def encode_jpeg(image: Image.Image, quality: int) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_images.py -v`
Expected: PASS, 15 tests

- [ ] **Step 5: Write the stage 2 entry script**

`tools/photos/02_process.py`:

```python
#!/usr/bin/env python3
"""Stage 2: build renditions, upload them, and write the photos documents."""

from __future__ import annotations

import sys
from pathlib import Path

from google.cloud import firestore
from PIL import Image

from config import Config, ConfigError
from drive_sync import read_manifest
from gcp import firestore_client, get_bucket, upload_bytes
from images import encode_jpeg, make_rendition, oriented_size, read_taken_at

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

    originals = sorted(p for p in config.originals_dir.iterdir() if p.suffix != ".part")
    if not originals:
        print(f"error: no originals in {config.originals_dir}; run 01_sync_drive.py first", file=sys.stderr)
        return 1

    imported = skipped = failed = 0
    for index, path in enumerate(originals, start=1):
        display_name = manifest.get(path.stem, {}).get("name", path.name)
        try:
            if process_one(path, display_name, config, bucket, db):
                imported += 1
                print(f"[{index}/{len(originals)}] imported {display_name}")
            else:
                skipped += 1
        except Exception as error:  # keep going; one bad file must not stop 2000
            failed += 1
            print(f"[{index}/{len(originals)}] FAILED {display_name}: {error}", file=sys.stderr)

    print(f"done: {imported} imported, {skipped} already present, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
```

The broad `except` is deliberate and is the one place in this plan where it is
correct: a single corrupt JPEG out of 2000 must not abandon the run. It counts
the failure, names the file, and exits non-zero so failures are not silent.

- [ ] **Step 6: Commit**

```bash
git add tools/photos
git commit -m "Add rendition building and photo document import for stage 2"
```

---

### Task 5: Face detection and crops (stage 3)

**Files:**
- Create: `tools/photos/faces.py`
- Create: `tools/photos/03_detect_faces.py`
- Test: `tools/photos/tests/test_faces.py`

**Interfaces:**
- Consumes: `Config`, `images.make_rendition`, `gcp.upload_bytes`, `gcp.firestore_client`, `gcp.get_bucket`.
- Produces:
  - `faces.normalize_bbox(bbox, width: int, height: int) -> dict` with keys `x`, `y`, `w`, `h`
  - `faces.padded_crop_box(bbox, width: int, height: int, padding: float) -> tuple[int, int, int, int]`
  - Firestore `faces/{faceId}` documents matching the spec schema, and `facesDetectedAt` / `faceCount` set on each photo.

InsightFace returns bounding boxes as `[x1, y1, x2, y2]` in pixels, and they can
fall outside the image or arrive with inverted corners. Both helpers are pure so
that clamping is tested without loading a 300MB model.

- [ ] **Step 1: Write the failing test**

`tools/photos/tests/test_faces.py`:

```python
import pytest

from faces import normalize_bbox, padded_crop_box


def test_normalizes_a_centered_box():
    result = normalize_bbox((100, 50, 300, 250), width=400, height=400)
    assert result == {"x": 0.25, "y": 0.125, "w": 0.5, "h": 0.5}


def test_clamps_a_box_that_runs_off_the_edge():
    result = normalize_bbox((-40, -20, 440, 420), width=400, height=400)
    assert result == {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}


def test_inverted_corners_are_reordered():
    normal = normalize_bbox((100, 50, 300, 250), width=400, height=400)
    inverted = normalize_bbox((300, 250, 100, 50), width=400, height=400)
    assert inverted == normal


def test_padding_expands_the_crop_on_every_side():
    assert padded_crop_box((100, 100, 200, 200), 400, 400, 0.3) == (70, 70, 230, 230)


def test_padding_is_clamped_at_the_image_edges():
    assert padded_crop_box((10, 10, 110, 110), 120, 120, 0.3) == (0, 0, 120, 120)


def test_zero_padding_returns_the_original_box():
    assert padded_crop_box((10.4, 20.6, 110.2, 120.9), 400, 400, 0.0) == (10, 20, 110, 120)


@pytest.mark.parametrize("width,height", [(0, 100), (100, 0)])
def test_a_degenerate_image_size_is_rejected(width, height):
    with pytest.raises(ValueError):
        normalize_bbox((0, 0, 10, 10), width=width, height=height)
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_faces.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'faces'`

- [ ] **Step 3: Write the implementation**

`tools/photos/faces.py`:

```python
"""Pure face-geometry helpers. No model loading, no cloud access."""

from __future__ import annotations

from typing import Sequence

BBox = Sequence[float]  # x1, y1, x2, y2 in pixels


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _ordered(bbox: BBox) -> tuple[float, float, float, float]:
    x1, y1, x2, y2 = bbox
    left, right = sorted((float(x1), float(x2)))
    top, bottom = sorted((float(y1), float(y2)))
    return left, top, right, bottom


def normalize_bbox(bbox: BBox, width: int, height: int) -> dict:
    """Convert a pixel bounding box to normalized x/y/w/h clamped to [0, 1]."""
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {(width, height)}")

    left, top, right, bottom = _ordered(bbox)
    x = _clamp(left / width)
    y = _clamp(top / height)
    return {
        "x": x,
        "y": y,
        "w": _clamp(right / width) - x,
        "h": _clamp(bottom / height) - y,
    }


def padded_crop_box(
    bbox: BBox, width: int, height: int, padding: float
) -> tuple[int, int, int, int]:
    """Expand a pixel box by `padding` of its size on each side, clamped to the image."""
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid image size: {(width, height)}")

    left, top, right, bottom = _ordered(bbox)
    pad_x = (right - left) * padding
    pad_y = (bottom - top) * padding

    return (
        max(0, int(left - pad_x)),
        max(0, int(top - pad_y)),
        min(width, int(right + pad_x)),
        min(height, int(bottom + pad_y)),
    )
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_faces.py -v`
Expected: PASS, 8 tests

- [ ] **Step 5: Write the stage 3 entry script**

`tools/photos/03_detect_faces.py`:

```python
#!/usr/bin/env python3
"""Stage 3: detect faces in each photo, storing a crop and an embedding per face."""

from __future__ import annotations

import sys

import cv2
import numpy as np
from google.cloud import firestore
from insightface.app import FaceAnalysis
from PIL import Image

from config import Config, ConfigError
from faces import normalize_bbox, padded_crop_box
from gcp import firestore_client, get_bucket, upload_bytes
from images import encode_jpeg, make_rendition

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

    box = padded_crop_box(face.bbox, width, height, config.face_crop_padding)
    crop = rendition.crop(box)
    crop.thumbnail((config.face_crop_size, config.face_crop_size), Image.LANCZOS)

    crop_path = upload_bytes(
        bucket,
        config.blob_path(drive_file_id, "faces", f"{face_id}.jpg"),
        encode_jpeg(crop, CROP_QUALITY),
        "image/jpeg",
    )

    db.collection("faces").document(face_id).set(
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
```

`face.normed_embedding` is already L2-normalized by InsightFace, which is what
the clustering in Task 6 expects.

- [ ] **Step 6: Commit**

```bash
git add tools/photos
git commit -m "Add face detection and crop storage for stage 3"
```

---

### Task 6: Clustering faces into people (stage 4)

This is the task that carries the phase's most important invariant. Everything that decides *which* face becomes *which* person lives in one pure module so the invariant is tested directly, with no Firestore involved.

**Files:**
- Create: `tools/photos/clustering.py`
- Create: `tools/photos/04_cluster.py`
- Test: `tools/photos/tests/test_clustering.py`

**Interfaces:**
- Consumes: `Config`, `gcp.firestore_client`, `gcp.chunked`.
- Produces:
  - `clustering.is_pipeline_editable(face: dict) -> bool`
  - `clustering.normalize(vectors: np.ndarray) -> np.ndarray`
  - `clustering.match_to_centroids(embedding, centroids: dict[str, list[float]], threshold: float) -> tuple[str | None, float]`
  - `clustering.cluster_embeddings(embeddings, threshold: float, min_size: int = 2) -> list[int | None]`
  - `clustering.recompute_centroid(embeddings) -> list[float]`
  - `clustering.plan_assignments(faces, centroids, match_threshold, cluster_threshold, min_cluster_size=2) -> tuple[dict[str, str], list[list[str]]]`
  - `clustering.next_person_number(names: Iterable[str]) -> int`
  - Firestore `people/{personId}` documents, `personId` set on `faces`, and `peopleIds` backfilled on `photos`.

- [ ] **Step 1: Write the failing test**

`tools/photos/tests/test_clustering.py`. Note that the first four tests are the invariant from the Global Constraints — they are the reason this module exists.

```python
import numpy as np
import pytest

from clustering import (
    cluster_embeddings,
    is_pipeline_editable,
    match_to_centroids,
    next_person_number,
    plan_assignments,
    recompute_centroid,
)


def vector(*values) -> list[float]:
    """A unit-length embedding pointing in the given direction."""
    array = np.array(values, dtype=float)
    return (array / np.linalg.norm(array)).tolist()


EAST = vector(1, 0, 0)
NEAR_EAST = vector(0.98, 0.2, 0)
NORTH = vector(0, 1, 0)
NEAR_NORTH = vector(0.2, 0.98, 0)
UP = vector(0, 0, 1)


def face(face_id, embedding, person_id=None, assigned_by="cluster") -> dict:
    return {
        "id": face_id,
        "embedding": embedding,
        "personId": person_id,
        "assignedBy": assigned_by,
    }


# --- The invariant: stage 4 only ever touches faces it owns -------------------


def test_an_unassigned_clustered_face_is_editable():
    assert is_pipeline_editable(face("f1", EAST)) is True


def test_a_face_an_admin_detached_is_never_reclaimed():
    """personId None + assignedBy admin means the admin removed it deliberately."""
    assert is_pipeline_editable(face("f1", EAST, assigned_by="admin")) is False


def test_an_already_assigned_face_is_left_alone():
    assert is_pipeline_editable(face("f1", EAST, person_id="p1")) is False


def test_an_admin_assigned_face_is_left_alone():
    assert is_pipeline_editable(face("f1", EAST, person_id="p1", assigned_by="admin")) is False


def test_plan_ignores_every_non_editable_face():
    faces = [
        face("detached", EAST, assigned_by="admin"),
        face("assigned", NEAR_EAST, person_id="p1"),
        face("admin-assigned", EAST, person_id="p2", assigned_by="admin"),
    ]

    matched, groups = plan_assignments(faces, {"p1": EAST}, 0.55, 0.55)

    assert matched == {}
    assert groups == []


# --- Matching against existing people ----------------------------------------


def test_matches_a_face_to_a_similar_centroid():
    person_id, similarity = match_to_centroids(NEAR_EAST, {"p1": EAST}, 0.55)
    assert person_id == "p1"
    assert similarity > 0.55


def test_refuses_to_match_a_dissimilar_face():
    person_id, _ = match_to_centroids(NORTH, {"p1": EAST}, 0.55)
    assert person_id is None


def test_picks_the_closest_of_several_centroids():
    person_id, _ = match_to_centroids(NEAR_NORTH, {"p1": EAST, "p2": NORTH}, 0.55)
    assert person_id == "p2"


def test_matching_against_no_people_returns_nothing():
    assert match_to_centroids(EAST, {}, 0.55) == (None, 0.0)


# --- Clustering the leftovers -------------------------------------------------


def test_separates_two_distinct_groups():
    labels = cluster_embeddings([EAST, NEAR_EAST, NORTH, NEAR_NORTH], 0.55)
    assert labels[0] == labels[1]
    assert labels[2] == labels[3]
    assert labels[0] != labels[2]


def test_a_lone_face_is_left_unassigned():
    labels = cluster_embeddings([EAST, NEAR_EAST, UP], 0.55)
    assert labels[2] is None


def test_clustering_nothing_returns_nothing():
    assert cluster_embeddings([], 0.55) == []


def test_a_single_face_cannot_form_a_group():
    assert cluster_embeddings([EAST], 0.55) == [None]


# --- The two halves together --------------------------------------------------


def test_editable_faces_match_existing_people_before_new_groups_form():
    faces = [face("f1", NEAR_EAST), face("f2", NORTH), face("f3", NEAR_NORTH)]

    matched, groups = plan_assignments(faces, {"p1": EAST}, 0.55, 0.55)

    assert matched == {"f1": "p1"}
    assert groups == [["f2", "f3"]]


def test_a_singleton_leftover_produces_no_group():
    faces = [face("f1", EAST), face("f2", NEAR_EAST), face("f3", UP)]

    _, groups = plan_assignments(faces, {}, 0.55, 0.55)

    assert groups == [["f1", "f2"]]


# --- Centroids and naming -----------------------------------------------------


def test_a_recomputed_centroid_is_unit_length():
    centroid = recompute_centroid([EAST, NEAR_EAST])
    assert np.linalg.norm(centroid) == pytest.approx(1.0)


def test_a_recomputed_centroid_sits_between_its_members():
    centroid = recompute_centroid([EAST, NORTH])
    assert centroid[0] == pytest.approx(centroid[1])


def test_person_numbering_continues_past_existing_names():
    assert next_person_number(["Pessoa 1", "Pessoa 7", "Vovó Lúcia"]) == 8


def test_person_numbering_starts_at_one():
    assert next_person_number([]) == 1
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_clustering.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'clustering'`

- [ ] **Step 3: Write the implementation**

`tools/photos/clustering.py`:

```python
"""Grouping face embeddings into people. Pure functions, no cloud access."""

from __future__ import annotations

import re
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
    return face.get("personId") is None and face.get("assignedBy") != ADMIN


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


def next_person_number(names: Iterable[str]) -> int:
    """The next free N for a generated 'Pessoa N' name, so re-runs never collide."""
    used = [
        int(match.group(1))
        for match in (PERSON_NAME_PATTERN.match(name or "") for name in names)
        if match
    ]
    return max(used, default=0) + 1
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd tools/photos && ./venv/bin/pytest tests/test_clustering.py -v`
Expected: PASS, 19 tests

- [ ] **Step 5: Run the whole suite**

Run: `cd tools/photos && ./venv/bin/pytest -v`
Expected: PASS, 56 tests across five files

- [ ] **Step 6: Write the stage 4 entry script**

`tools/photos/04_cluster.py`:

```python
#!/usr/bin/env python3
"""Stage 4: group unassigned faces into people, preserving every admin decision."""

from __future__ import annotations

import sys
from collections import defaultdict

from google.cloud import firestore

from clustering import next_person_number, plan_assignments, recompute_centroid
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


def refresh_people_stats(db, faces: list[dict]) -> None:
    """Recompute each person's centroid and photo count from the current faces."""
    embeddings = defaultdict(list)
    photos = defaultdict(set)
    for face in faces:
        person_id = face.get("personId")
        if not person_id:
            continue
        if face.get("embedding"):
            embeddings[person_id].append(face["embedding"])
        photos[person_id].add(face["photoId"])

    for group in chunked(list(photos)):
        batch = db.batch()
        for person_id in group:
            update = {
                "photoCount": len(photos[person_id]),
                "updatedAt": firestore.SERVER_TIMESTAMP,
            }
            if embeddings[person_id]:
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

    centroids = {person["id"]: person["centroid"] for person in people if person.get("centroid")}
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
    refresh_people_stats(db, refreshed)
    backfill_photo_people(db, refreshed)

    unassigned = sum(1 for face in refreshed if not face.get("personId"))
    print(f"done: {len(people) + len(groups)} people total, {unassigned} faces unassigned")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```

- [ ] **Step 7: Commit**

```bash
git add tools/photos
git commit -m "Add face clustering and person assignment for stage 4"
```

---

### Task 7: Run the pipeline against the real folder and tune the thresholds

No new code. This is where the phase either works or reveals what it got wrong, and it produces the fixture data the API plan depends on.

**Files:**
- Modify: `tools/photos/README.md` (record the tuned thresholds)

- [ ] **Step 1: Confirm the cloud-side prerequisites**

Both must be true before running anything:

1. A service account exists with `roles/datastore.user` and `roles/storage.objectAdmin`, and its JSON key is on disk.
2. The Drive photo folder is shared read-only with that service account's email.

There is deliberately no public-access step. After the first upload, confirm the bucket is closed by opening a `thumb.jpg` URL in a private browser window:

```
https://storage.googleapis.com/<bucket>/photos/<driveFileId>/thumb.jpg
```

A **403 is the correct result**. If it renders, the bucket has a public binding that must be removed before going further — gating the page achieves nothing if the images are publicly reachable.

- [ ] **Step 2: Run stage 1 and confirm the count**

```bash
cd tools/photos
export GCP_PROJECT=casamento-mari-joao
export PHOTOS_BUCKET=casamento-mari-joao.appspot.com
export DRIVE_FOLDER_ID=<folder id>
export GOOGLE_APPLICATION_CREDENTIALS=$HOME/.secrets/photos-sa.json
./venv/bin/python 01_sync_drive.py
ls .work/originals | wc -l
```

Expected: roughly 2000 files, no `.part` files left behind. A count far below expectation usually means the folder has subfolders — `list_folder_images` only reads direct children by design.

- [ ] **Step 3: Run stage 2 and spot-check**

```bash
./venv/bin/python 02_process.py
```

Expected: `imported` roughly equals the file count, `failed` is 0 or a small handful of genuinely corrupt files.

Then spot-check orientation. The bucket is private, so mint a signed URL rather
than opening a public one — this doubles as an early check that signing works
with this key, which Phase 2 depends on entirely:

```bash
./venv/bin/python -c "
import sys
from datetime import timedelta
from config import Config
from gcp import get_bucket
cfg = Config.from_env()
blob = get_bucket(cfg).blob(cfg.blob_path(sys.argv[1], 'large.jpg'))
print(blob.generate_signed_url(version='v4', expiration=timedelta(hours=1)))
" <driveFileId>
```

Open the printed URL and confirm the photo renders right-way-up. A sideways
image means EXIF orientation is not being applied and is a bug in
`make_rendition`, not a data problem.

If signing raises an error about credentials lacking a private key, the JSON key
is wrong or the client was built from ADC — resolve it here rather than
discovering it in Phase 2, where signing 2000 URLs per request is on the
critical path.

- [ ] **Step 4: Run stage 3**

```bash
time ./venv/bin/python 03_detect_faces.py
```

Expected: 30-45 minutes, several thousand faces. The first run additionally downloads ~300MB of model weights.

- [ ] **Step 5: Run stage 4 and judge the clustering**

```bash
./venv/bin/python 04_cluster.py
```

Then read the output. The two failure signatures:

- **Far more people than real guests** (say 300 for a 120-person wedding) — over-splitting. Raise `CLUSTER_THRESHOLD` toward 0.65.
- **Too few people, and spot-checks show two different guests merged** — under-splitting. Lower `CLUSTER_THRESHOLD` toward 0.45.

Some over-splitting is expected and correct to leave alone; merging in the admin UI is cheap, whereas an under-split catalog is actively wrong and tedious to unpick.

To retune, clear only the pipeline's own work and re-run — this is safe at this point precisely because no admin edits exist yet:

```bash
./venv/bin/python -c "
from config import Config
from gcp import firestore_client, chunked
db = firestore_client(Config.from_env())
for group in chunked([d.reference for d in db.collection('people').stream()]):
    batch = db.batch()
    for ref in group: batch.delete(ref)
    batch.commit()
for group in chunked([d.reference for d in db.collection('faces').stream()]):
    batch = db.batch()
    for ref in group: batch.update(ref, {'personId': None, 'assignedBy': 'cluster'})
    batch.commit()
print('reset')
"
CLUSTER_THRESHOLD=0.65 ./venv/bin/python 04_cluster.py
```

Do not use this reset once Phase 3 ships and real corrections exist — it deletes people wholesale and would destroy them.

- [ ] **Step 6: Record the tuned values and commit**

Add the chosen thresholds and the resulting counts to `tools/photos/README.md` under a `## Results` heading, so the next run starts from what actually worked.

```bash
git add tools/photos/README.md
git commit -m "Record tuned clustering thresholds from the first full pipeline run"
```

---

## Phase Complete

At this point Firestore holds `photos`, `faces`, and `people`; GCS holds three renditions per photo plus a crop per face, reachable only with credentials; and the rules deny all direct client access. That is everything Phase 2 (the API) needs.

Carry into Phase 2: Cloud Run must receive this service account's JSON key as a
Secret Manager secret. Signed-URL generation there must use that key locally —
falling back to Application Default Credentials makes `getSignedUrl` issue one
IAM `signBlob` call per URL, which at 2000 URLs will time the request out.

Phases 2 and 3 get their own plans, written once this one has run — the API plan's fixtures should be modelled on the data this phase actually produced rather than on what it was predicted to produce.
