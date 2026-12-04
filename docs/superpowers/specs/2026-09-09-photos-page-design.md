# Photos Page — Design

Date: 2026-09-09
Status: Approved. Frontend section superseded by 2026-12-04-photos-admin-and-guest-pages-design.md

## Problem

~2000 wedding photos sit in a Google Drive folder. They need to be browsable on
the wedding site, filterable by who appears in them, with the people cataloged
automatically and correctable by hand.

Four capabilities:

1. Import the Drive folder into the site's own storage and index it in Firestore.
2. Serve resized versions so a 2000-photo grid loads.
3. A public `/photos` page with a "Pessoas na foto" filter.
4. Automatic face detection and grouping, plus admin tools to fix the grouping.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Face recognition engine | Local Python script using InsightFace (`buffalo_l`) | Best accuracy of the options, free, no new cloud account. Google Cloud Vision only returns bounding boxes and cannot match identities across photos. |
| Where image bytes live | Bulk-copy originals from Drive into GCS; Drive is never read at runtime | ~20GB is ~$0.40/month. Avoids Drive API quotas and link expiry on every page view. |
| Thumbnail generation | Pre-generated during import | A purely lazy endpoint would make the first visitor wait on ~2000 resizes and would hold multi-MB images in Cloud Run memory under concurrency. |
| Page access | Admin-only for now; login required | Deferred decision. Opening it to guests later is a scoped change to the route guard and the URL strategy, not a redesign. |
| Image access | Private bucket, short-lived signed URLs | A login-gated page served from public URLs would be unlisted, not private. Signed URLs make a leaked link expire on its own. |
| Admin operations | Merge people, rename, detach a face, assign an unassigned face | Clustering over-splits; without merge the catalog is unusable. |
| Lightbox people display | Sidebar list with cropped face thumbnails | Needed to tell which face a name refers to when correcting mistakes. |
| Grid data delivery | Whole index in one cached response | 2000 rows is ~80KB gzipped. Makes filtering instant. Pagination would add index config and cursor state for no benefit at this size. |

Where ML runs: only in the offline script, never in Cloud Run. The server reads
what the script wrote.

## Data Model

Three new Firestore collections.

### `photos/{photoId}`

Document id is the Drive file ID — stable and unique, so re-imports dedupe for free.

```
driveFileId: string
fileName: string
paths: { original: string, large: string, thumb: string }   // GCS object paths
width: number
height: number
takenAt: Timestamp | null      // EXIF DateTimeOriginal
peopleIds: string[]            // denormalized; this is what the filter reads
faceCount: number
facesDetectedAt: Timestamp | null   // stage-3 marker; null means not yet scanned
createdAt: Timestamp
```

`facesDetectedAt` exists because `faceCount: 0` is ambiguous — it cannot
distinguish "not scanned yet" from "scanned, no faces found", which would make
stage 3 rescan every crowd-free photo on each run.

### `people/{personId}`

```
name: string                   // "Pessoa 12" until renamed
coverFacePath: string          // GCS path of a representative crop
photoCount: number
centroid: number[]             // 512 floats, mean of member face embeddings
createdAt: Timestamp
updatedAt: Timestamp
```

`centroid` is the person's biometric signature. It exists so a later import can
match new photos to people already named, instead of re-clustering everything.
It is recomputed on merge, assign, and detach. **It is never included in a public
API response.**

### `faces/{faceId}`

One document per detected face. Expected volume: ~8000.

```
photoId: string
personId: string | null        // null means unassigned
bbox: { x, y, w, h } | null    // normalized 0-1; null for manual entries
cropPath: string | null        // GCS path of the face crop
embedding: number[]            // 512 floats
detScore: number
source: 'detected' | 'manual'
assignedBy: 'cluster' | 'admin'
createdAt: Timestamp
```

Top-level rather than a subcollection of `photos`, because the admin tools need
"every face belonging to person X" — a query a subcollection cannot answer
without a collection-group index.

A row with `source: 'manual'` and `bbox: null` represents a person present in a
photo whose face was not detected (facing away, background, motion blur). This is
how "add a person to a photo" works in the general case rather than only when the
camera caught a usable face.

### Consistency rule

`photos.peopleIds` is redundant with the `faces` collection. It exists so the
public filter is a single cheap read. Every write that changes a face's
`personId` must update the affected photo's `peopleIds` in the same batched
write. This invariant is what the server unit tests assert.

## Offline Pipeline

Lives in `tools/photos/`, Python, with its own `requirements.txt` and README.
Deliberately outside the Node build — it is never deployed. Authenticates with a
single service-account JSON granting Drive (read), Firestore, and GCS access.

Every stage is idempotent per photo, so an interrupted run resumes.

### Stage 1 — `01_sync_drive.py`

List the Drive folder, download each original to a local work directory. Skip
files already present locally.

### Stage 2 — `02_process.py`

Per image:
- Read EXIF `DateTimeOriginal` into `takenAt`; null if absent.
- Auto-orient from the EXIF orientation tag.
- Emit `thumb` (500px long edge, quality 80) and `large` (1600px long edge, quality 85).
- Upload original, large, and thumb to GCS under the `photos/` prefix.
- Write the `photos` document.

Skip photos whose Firestore document already exists.

### Stage 3 — `03_detect_faces.py`

Run InsightFace `buffalo_l` against the `large` rendition — fast enough and
sufficient resolution. Per detected face:
- Save a padded (~30%) 200px crop to GCS.
- Write a `faces` document with the embedding, bbox, and detection score.

Skip photos already processed.

### Stage 4 — `04_cluster.py`

1. L2-normalize all embeddings.
2. For each face with `personId == null`, compare against existing `people`
   centroids. Cosine similarity >= `MATCH_THRESHOLD` assigns to that person.
   Starting value: `0.55`.
3. Cluster the remaining unmatched faces with agglomerative clustering, cosine
   metric, average linkage, `distance_threshold = CLUSTER_THRESHOLD`. Starting
   value: `0.55`. Clusters of size >= 2 become new `people` named "Pessoa N",
   numbered from the current maximum so re-runs never reuse a name.
4. Faces that cluster alone stay unassigned. They are surfaced in the admin UI
   rather than becoming single-photo junk people.
5. Recompute centroids and `photoCount`; backfill `photos.peopleIds`.

**Stage 4 never touches a face where `assignedBy == 'admin'` or `personId` is
already set.** A naive re-run would otherwise destroy every rename and merge. This
is the sharpest edge in the whole design and must be covered by a test.

This deliberately includes detached faces: a face an admin cleared has
`personId == null` and `assignedBy == 'admin'`, so the clusterer leaves it alone
rather than re-attaching it to the person it was just removed from. It stays
visible as an unassigned face in the admin UI.

The cosine threshold will need tuning across two or three runs. Stages 1-3 are
cached, so re-running stage 4 is cheap.

### Operational notes

- ~20GB in GCS: about $0.40/month.
- Face detection over ~8000 faces on an M-series Mac: roughly 30-45 minutes, once.
- Manual setup, one time: share the Drive folder read-only with the service
  account's email address, and grant public read on the bucket's `photos/` prefix.

## API

New Nest module at `server/src/photos/`, following the existing modular
controller pattern — not the legacy inline routes in `server/src/index.ts`.

All photo endpoints sit behind the existing `AuthGuard` for now. There is no
public surface in this phase.

### Catalog

**`GET /photos`** — the full index, held in a module-level cache.

```
{
  version: number,
  photos: [{ id, thumbUrl, largeUrl, width, height, takenAt, peopleIds }],
  people: [{ id, name, coverUrl, photoCount }]
}
```

Never includes `centroid` or `embedding`.

`photos` is sorted by `takenAt` ascending, with photos lacking EXIF dates sorted
last by `fileName`. The client preserves this order.

URLs are V4 signed URLs minted at read time from the stored GCS object path,
never persisted. The bucket grants no public access.

**Signing must use a local private key, not the IAM `signBlob` API.** This is the
sharpest operational constraint in the phase. With Application Default
Credentials on Cloud Run, `getSignedUrl` falls back to an IAM round trip *per
URL* — for a 2000-photo index that is 2000 network calls and the request will
time out. Cloud Run must therefore receive the service-account JSON key as a
secret so signing is pure local crypto (~0.3ms each, well under a second for the
whole index).

Signed URLs get a 2-hour TTL and the index response is cached for 1 hour, so the
signing cost is paid roughly once an hour rather than per request, and no URL is
ever served with less than an hour of life left.

`version` is a monotonic counter bumped on every admin write, served as the
response `ETag`. Cache invalidation is the later of a version bump or the 1-hour
signing window.

**`GET /photos/:id/faces`** — for the lightbox sidebar.

```
{ faces: [{ id, personId, personName, cropUrl, bbox, source }] }
```

Includes faces with `personId == null` so an admin can identify them in place.

### Admin — behind the existing `AuthGuard` (`X-Auth-Hash`)

| Endpoint | Purpose |
|---|---|
| `POST /photos/people` | Create a person |
| `PATCH /photos/people/:id` | Rename |
| `POST /photos/people/merge` | `{sourceId, targetId}` — move every face to target, delete source |
| `PATCH /photos/faces/:id` | Set or clear `personId` (assign / detach) |
| `POST /photos/:id/people` | Attach a person with no face box (creates a `source: 'manual'` face row) |

Every admin write updates the affected photos' `peopleIds` in the same batch,
sets `assignedBy: 'admin'` on touched faces, recomputes the affected people's
`photoCount` and `coverFacePath`, and bumps the index cache version.

It does **not** recompute `centroid`. Doing so would mean loading 512-float
embeddings into Cloud Run and running ML math in the API, both of which this
design rules out — embeddings stay server-side and clustering stays in the
offline script. See the operational rule this creates, below.

Image bytes are always plain public GCS URLs. The server never proxies or
resizes an image at runtime.

## Frontend

New page at `client/src/pages/Photos.tsx` with a matching `.css`, route
`/photos`, redirecting to `/admin/login` when `AuthContext` reports no session.
The "Fotos" entry in `Navigation.tsx` appears only when authenticated.

No `ConfigContext` flag is added. A feature flag and an auth guard would be two
mechanisms for one job; when the page opens to guests, the guard is what
loosens.

All API access goes through the existing `getApiUrl` and auth-header helpers in
`client/src/utils/api.ts`.

### Grid

Square-cropped thumbnails in a CSS grid, `loading="lazy"`, rendered 200 at a time
with an IntersectionObserver sentinel appending the next batch. No virtualization
library.

### Filter — "Pessoas na foto"

Chips, each showing a person's face crop and name. Selecting multiple people
ANDs them: photos containing all selected people. OR was considered and rejected
— it degenerates toward the unfiltered grid.

Filtering happens in memory against the already-loaded index, so it is instant.

### Lightbox

Large rendition, previous/next navigation, a download-original link, and a
sidebar listing everyone in the photo as a face crop plus name.

### Editing controls

Every viewer is an admin for now, so there is no second, reduced rendering to
build or keep in sync:

- Each sidebar row has rename and detach.
- Below the list, a picker to add an existing person or create a new one.
- Unassigned faces in the photo appear as a "quem é?" row.
- Merge lives in the filter bar: select two people, merge them.

There is no separate admin photos page. Corrections happen where the mistake is
visible.

When the page later opens to guests, these controls become conditional on
`isAuthenticated`. Keeping them in one component now means that change is a
wrapper, not a rewrite.

## Firestore Rules

The current rules grant `allow read: if true` on every document. The client
bundles the Firebase JS SDK, so under those rules anyone could read the `faces`
and `people` collections directly — including the raw 512-float embeddings and
person centroids, which the API deliberately withholds.

Note that adding a narrower `match /faces/{id} { allow read: if false; }` would
**not** fix this. Firestore evaluates rules as a union of allows: if any matching
rule grants access, access is granted. A narrow deny cannot override the broad
`allow read: if true`.

The wildcard itself has to go. This is safe because the client never reads
Firestore directly — `client/src` contains no Firestore imports and no
`initializeApp` call, so the `firebase` package in `client/package.json` is
currently unused. Every read already goes through the API, which uses the Admin
SDK and bypasses rules entirely.

So the rules become deny-all, and nothing breaks:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

This is a prerequisite, not a follow-up, and it must ship with a test that
proves a browser client is refused.

## Testing

**Server (Jest).** Unit tests for the operations that can corrupt data — merge,
assign, detach, manual-add. Each asserts that `photos.peopleIds` remains
consistent with the `faces` collection afterward.

**Pipeline (pytest).** Two behaviors that matter:
- Centroid matching assigns a new face to an existing person above threshold.
- A re-run of stage 4 leaves `assignedBy: 'admin'` faces untouched.

**UI.** Verified by hand.

## Implementation Phasing

One plan, three sequential phases. Each is independently verifiable, and an
earlier phase's output is the next phase's fixture.

1. **Pipeline** — stages 1-4 plus the Firestore rules change. Verifiable by
   inspecting the resulting collections and spot-checking clusters.
2. **API** — the photos module and its unit tests. Verifiable against the real
   data phase 1 produced.
3. **Frontend** — page, filter, lightbox, admin controls.

## Accepted Risks

- **Clustering is imperfect on first run.** Expect an evening of merging and
  renaming. The admin tools are in v1 precisely because of this, not as a
  nice-to-have.
- **The service-account private key reaches Cloud Run** as a secret, because
  signed URLs at this volume cannot use the IAM signing API. That key can read
  and write all of Firestore and the bucket, so it belongs in Secret Manager,
  not an environment variable in a deploy script.
- **Signed URLs expire mid-session.** A tab left open for two hours will show
  broken images until reloaded. Acceptable for an admin-only tool; worth
  revisiting if the page opens to guests.
- **Egress** is the only cost that scales with visitors. At thumbnail sizes it is
  cents.

## Carried Forward From Phase 1

Findings the Phase 1 reviews raised that later phases must handle. Recorded here
because they outlive the implementation workspace.

**Stage 3 can undo an admin assignment — must be guarded before Phase 3 ships.**
`03_detect_faces.py` writes face documents with an unconditional `set()`, which
resets `personId`, `assignedBy`, and `source`. It is only reachable for a photo
whose `facesDetectedAt` was never stamped (a mid-photo failure), so it is
harmless today. But it is the one write path in the whole pipeline that can
erase an assignment, and once an admin UI exists it can erase a human decision.
It needs a "skip if `assignedBy == admin`" guard before Phase 3 ships. The guard
costs one read per face (~8000 reads per full run), which is why it was deferred
rather than added speculatively.

**Admin corrections leave centroids stale — re-run stage 4 before the next
import.** The API moves faces between people but never recomputes a person's
`centroid`, deliberately: recomputing it server-side would pull 512-float
embeddings into Cloud Run and put ML math in the API. The consequence is an
operational rule. After an admin correction session, `04_cluster.py` must be
re-run before the next photo import, or new faces are matched against
pre-merge, pre-reassignment centroids and land on the wrong people. A merged-
away person's centroid is gone with their document, but every person whose
membership changed still carries the signature of the faces they used to have.

**Face crops are capped at 200px, not exactly 200px.** `crop.thumbnail()` only
ever shrinks, so a distant face in a group photo is stored at its natural smaller
size. The Phase 3 face-chip UI must size them with CSS rather than assuming
uniform 200x200 images.

**`takenAt` is stored as a naive datetime and encoded as UTC.** Sort order is
unaffected, but any date the Phase 3 lightbox displays will be off by the
camera's UTC offset unless corrected at render time.

**Stage 2 silently skips unrecognised file extensions.** It imports only `.jpg`,
`.jpeg`, `.png`, `.heic`, and `.webp`. Stage 1 downloads anything Drive reports
with an `image/` MIME type, so a `.tiff` or `.gif` would be fetched and then
skipped without being counted or logged. Recoverable — the original stays in the
work directory and stage 2 is idempotent, so widening the list and re-running
picks it up — but nothing tells the operator it happened.

## Carried Forward From Phase 2

Consequences of the API that the frontend must handle.

**`PersonSummary.coverUrl` can be null.** A person created through
`POST /photos/people` has no cover until faces are assigned to them, and a
person whose faces were all detached keeps whichever cover they last had. The
filter chips must render a name-only fallback rather than assuming an image.

**Signed URLs expire after two hours.** A lightbox left open longer than that
shows broken images until the page is reloaded. Acceptable for an admin-only
tool; if the page later opens to guests, it needs a refresh path.

**The index is roughly 520KB and carries an ETag.** Clients should send
`If-None-Match` to get a 304 rather than re-downloading it on every load.

**Unassigned faces come back with `personId: null` and `personName: null`.**
There are currently 548 of them. They are included in `GET /photos/:id`
deliberately, so the admin UI can offer a "quem é?" row.

**A merge is not reversible through the API.** `mergePeople` deletes the source
person. Splitting a wrongly-merged person means detaching its faces one at a
time and creating a new person, so the UI should make merge feel weightier than
rename.

## Out of Scope

- Albums, dates, or any grouping other than by person.
- Guest-facing anything. The whole page is admin-only in this iteration;
  opening it to guests is a later, scoped change.
- Automatic re-import on a schedule. Adding photos later means running the
  pipeline by hand.
- Face search by uploaded photo ("find pictures of me").
