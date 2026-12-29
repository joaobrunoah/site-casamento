#!/usr/bin/env bash
# Lets the guest photo page fetch() originals straight from the private bucket
# to build a zip in the browser. Reading still needs a signed URL; CORS only
# allows the site's own pages to read the bytes of a response they were given.
# One-time setup; re-run after editing bucket-cors.json.
set -euo pipefail
BUCKET="${PHOTOS_BUCKET:-photos-mari-joao}"
PROJECT="${GCP_PROJECT:-casamento-mari-joao}"
cd "$(dirname "$0")"
gcloud storage buckets update "gs://$BUCKET" --cors-file=bucket-cors.json --project "$PROJECT"
gcloud storage buckets describe "gs://$BUCKET" --format="default(cors_config)" --project "$PROJECT"
