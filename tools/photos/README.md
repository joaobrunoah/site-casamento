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

Stage 1 downloads several files at once. Drive caps each individual stream at
roughly 2.1 MB/s, so throughput scales almost linearly with the worker count
until your connection saturates — on a ~1700-photo folder, 6 workers gave
12.5 MB/s, 10 gave 21.8, and 15 gave 30.8. `DOWNLOAD_WORKERS` controls it
(default 12, capped at 24); lower it if Drive starts returning 403 rate-limit
errors. A file that fails is counted and named rather than aborting the run, so
re-running retries just those.

```bash
./venv/bin/python 01_sync_drive.py     # download originals
./venv/bin/python 02_process.py        # renditions + photos documents (parallel)
./venv/bin/python 03_detect_faces.py   # face crops + embeddings
./venv/bin/python 04_cluster.py        # group faces into people
```

Stage 2 also runs several photos at once, set by `PROCESS_WORKERS` (default 6,
capped at 12). It is a mix of CPU work (decode, two resizes, two re-encodes) and
network (~16.5MB uploaded per photo), and threads suit it because Pillow
releases the GIL while decoding and resizing. The cap is set by memory rather
than cores: each worker holds a decoded bitmap, around 70-100MB for a 16MP JPEG.

Only stage 4 is expected to be re-run for tuning. It never modifies a face that
an admin has touched, so re-running it cannot destroy manual corrections.

### Disk space

`.work/originals` holds a full copy of the Drive folder — budget for the whole
thing, plus headroom. Stage 3 rebuilds its `large` rendition from the local
original rather than reading it back from GCS, so the originals must survive
until **stage 3** finishes. Stage 4 touches only Firestore, so once stage 3
reports done you can reclaim the space immediately:

```bash
rm -rf .work/originals
```

`PHOTOS_WORK_DIR` can point anywhere, including an external drive, if the
internal disk is tight.

To find out what you actually need before downloading anything, total the folder
from Drive's own listing — it reports sizes, so this costs one API call and no
bandwidth:

```bash
./venv/bin/python -c "
from config import Config
from gcp import drive_service
from drive_sync import list_folder_images
cfg = Config.from_env()
sizes = [int(e.get('size', 0)) for e in list_folder_images(drive_service(cfg), cfg.drive_folder_id)]
print(f'{len(sizes)} images, {sum(sizes) / 1e9:.1f} GB')
"
```

Stage 1 is resumable and writes each file atomically, so running out of disk
mid-download is recoverable: free space and run it again.

## Tests

```bash
./venv/bin/pytest -v
```
