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

1. Create a private bucket for the photos — not the public gifts bucket:
   ```bash
   gsutil mb -p casamento-mari-joao -l southamerica-east1 -b on gs://photos-mari-joao
   gsutil pap set enforced gs://photos-mari-joao
   ```
2. Create a service account, grant it Firestore access plus object admin on that
   one bucket, and download a key:
   ```bash
   gcloud iam service-accounts create photos-pipeline \
     --display-name="Photos pipeline" --project casamento-mari-joao
   gcloud projects add-iam-policy-binding casamento-mari-joao \
     --member="serviceAccount:photos-pipeline@casamento-mari-joao.iam.gserviceaccount.com" \
     --role="roles/datastore.user"
   gsutil iam ch \
     serviceAccount:photos-pipeline@casamento-mari-joao.iam.gserviceaccount.com:objectAdmin \
     gs://photos-mari-joao
   gcloud iam service-accounts keys create ~/.secrets/photos-sa.json \
     --iam-account=photos-pipeline@casamento-mari-joao.iam.gserviceaccount.com
   ```
   Scoping storage to the one bucket keeps this key away from the gifts bucket.
3. Share the Drive photo folder with the service account's email address,
   **read-only**. The pipeline only ever reads from Drive — its OAuth scope is
   `drive.readonly`, so it cannot modify or delete anything there.

Do **not** grant `allUsers` any access to the bucket. The photos page is
admin-only, and Phase 2 serves short-lived signed URLs minted with this same
service account's private key.

## Configuration

```bash
cp .env.example .env
```

Then fill in `DRIVE_FOLDER_ID` and `GOOGLE_APPLICATION_CREDENTIALS`. The file is
gitignored; `.env.example` documents every variable and is not.

The `.env` is found relative to this directory, not your working directory, so
the stages read the same configuration wherever you run them from. A variable
exported in the shell overrides the file, which is the easy way to try one
threshold without editing anything:

```bash
CLUSTER_THRESHOLD=0.65 ./venv/bin/python 04_cluster.py
```

Every stage validates the configuration before doing any work. If something is
missing it names all of the missing variables at once and exits 1.

**The bucket must be private and must not be the gifts bucket.** `gifts-mari-joao`
grants `allUsers` read so gift images render publicly; photos and face crops are
admin-only and belong in their own bucket.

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
