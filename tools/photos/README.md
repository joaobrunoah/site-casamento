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

Keep `.work/originals` on disk until stage 4 has completed — stage 3 rebuilds
its `large` rendition from the local original rather than reading it back from
GCS, so deleting it early makes stage 3 fail for every photo. Budget roughly
20GB of free space for it.

## Tests

```bash
./venv/bin/pytest -v
```
