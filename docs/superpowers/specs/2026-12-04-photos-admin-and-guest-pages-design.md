# Photos — Admin and Guest Pages — Design

Date: 2026-12-04
Status: Approved, ready for implementation planning
Builds on: `2026-09-09-photos-page-design.md` (pipeline and API, Phases 1-2, shipped)

## What Changes

The original spec planned Phase 3 as one admin-only `/photos` page with editing
controls inside the lightbox. This spec **replaces that Frontend section** with
two pages:

1. **Admin page** at `/admin/fotos`, login-protected, for correcting the face
   catalog: rename, hide, merge, move faces between people, and clear the queue
   of unassigned faces.
2. **Guest page** at `/fotos`, protected by one shared guest password, where
   visitors browse the wedding photos and filter them by person (name or face).
   Guests cannot edit anything.

Everything else in the original spec (data model, pipeline, signed URLs, the
`peopleIds` invariant, Firestore rules) still holds unless stated below.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Guest access | One shared password, checked on the server | Keeps photos and names out of search engines and away from strangers without asking guests to look themselves up. |
| Where the password is checked | New `GuestGuard` on a separate `GET /photos/public` endpoint | A shared endpoint would leak provisional names and hidden people; a browser-only check protects nothing. |
| Who appears in the guest filter | Everyone not hidden; unnamed people show their face only | Matches "choose your name or your face" without requiring every cluster to be named first. |
| Admin workflow | Person-centric, plus a queue of unassigned faces | Seeing all of one person's faces side by side is the fastest way to spot wrong faces and duplicates across ~8000 faces. |
| Guest download | The `large` rendition (1600px), not the original | Good enough for sharing; originals stay admin-only. |

## Data Model Changes

### `people/{personId}` — new field

```
hidden: boolean    // default false; absent is read as false
```

A hidden person is excluded from the guest index entirely: not offered as a
filter, and removed from every photo's `peopleIds` in the guest response. The
photos themselves stay visible.

### `faces/{faceId}` — new field

```
dismissed: boolean // default false; absent is read as false
```

Marks a face the admin does not want to identify (staff, strangers, background).
Dismissed faces leave the unassigned queue. Dismissing sets
`assignedBy: 'admin'` and `personId: null`, so the existing stage-4 rule
("never touch a face where `assignedBy == 'admin'`") already keeps the clusterer
away from them. No pipeline change is needed for stage 4; only a test.

### "Named" is derived, not stored

A person counts as named when their name does not match `^Pessoa \d+$` (the
pattern stage 4 uses for provisional names). Computed at read time, so no
migration is needed.

## API

All new code lives in `server/src/photos/`, following the existing module.

### Guest endpoint — `GuestGuard`

`GuestGuard` reads the `X-Guest-Pass` header and compares it with the
`GUEST_PHOTOS_PASSWORD` environment variable using a constant-time comparison.
A missing or wrong password returns 401. If the variable is unset, every guest
request returns 401 (fail closed).

**`GET /photos/public`**

```
{
  version: number,
  photos: [{ id, thumbUrl, largeUrl, width, height, takenAt, peopleIds }],
  people: [{ id, name: string | null, coverUrl, photoCount }]
}
```

Derived from the cached admin index, with these rules:

- `people` excludes hidden people.
- `people` excludes unnamed people whose `coverUrl` is null (nothing to show),
  and anyone with `photoCount == 0` (a filter that matches nothing).
- `name` is `null` for unnamed people.
- Each photo's `peopleIds` drops any person excluded above.
- `largeUrl` is included so the lightbox and download need no second request.
  It is signed with `responseDisposition: attachment`, so following the link
  downloads the file while `<img>` tags still render it. The admin index gains
  the same field (both are derived from one cached build). This doubles URL
  signing per index build (~4000 signatures), still well under a second with
  local-key signing.
- Never includes embeddings, centroids, face boxes, or original URLs.

The client uses a 401 from this endpoint as its "wrong password" signal. There is
no separate login endpoint. Responds with an `ETag` like the admin index.

The guest page also needs the faces in a photo for the lightbox. Those come from
`peopleIds` plus `people[].coverUrl`; guests see each person's cover face, not
the per-photo crop. No per-photo guest endpoint is added.

### New admin endpoints — existing `AuthGuard`

| Endpoint | Purpose |
|---|---|
| `GET /photos/people/:id/faces` | Every face of one person: `[{ id, photoId, cropUrl, thumbUrl, bbox, source }]` |
| `GET /photos/faces/unassigned` | Faces with `personId == null` and `dismissed != true`, same shape plus `photoId` |
| `POST /photos/faces/assign` | `{ faceIds: string[], personId: string \| null }` — batch move, attach, or detach |
| `POST /photos/faces/dismiss` | `{ faceIds: string[], dismissed: boolean }` |

`PATCH /photos/people/:id` additionally accepts `hidden: boolean`. The admin
index's `PersonSummary` gains `hidden: boolean` and `named: boolean`.

`POST /photos/faces/assign` replaces calling `PATCH /photos/faces/:id` in a loop.
It reuses the existing mutation planner, so every affected photo's `peopleIds`
and every affected person's `photoCount` and cover update together, and the
index cache is invalidated once. The existing `commitPlan` already splits writes
into batches of 100, ordered photo by photo. Assigning a dismissed face
clears `dismissed`.

`POST /photos/faces/dismiss` with `dismissed: true` also clears `personId`
(through the same planner, so `peopleIds` stays consistent).

### Pipeline prerequisite

The stage-3 guard carried forward from Phase 1 must ship with this work:
`03_detect_faces.py` must skip writing any face whose existing document has
`assignedBy == 'admin'`. Once the admin page exists, that unconditional `set()`
is the one path that can erase a human decision.

## Admin Page

Route `/admin/fotos`, redirecting to `/admin/login` when `AuthContext` has no
session. Linked from the admin menu in `Navigation.tsx` next to the attending
list and gifts. Uses the existing admin page styles.

### Tab "Pessoas"

- Grid of person cards: cover face, name, photo count. Sorted by photo count,
  descending.
- Search box filters by name.
- Unnamed people show "Pessoa N" with a "sem nome" marker. Hidden people carry
  an "oculto" badge.
- Cards without a cover show a name-only placeholder (`coverUrl` can be null).
- Clicking a card opens the person detail.

### Person detail — `/admin/fotos/pessoas/:id`

- Header: name editable in place; toggle "Ocultar para visitantes".
- "Juntar com...": opens a person picker (face + name, searchable). Confirmation
  dialog states that a merge cannot be undone. The current person is the
  source; the picked person is the target. After merging, navigate to the target.
- Grid of every face crop of this person. Click toggles selection. With a
  selection, two actions appear:
  - "Remover desta pessoa" — detach (faces go to the unassigned queue).
  - "Mover para..." — person picker, including "Nova pessoa".
- Hovering (or long-pressing) a crop shows the full photo thumbnail with the face
  box outlined. Manual faces (no box) show the photo without an outline.

### Tab "Sem dono"

- Grid of unassigned, non-dismissed face crops, with a count of how many remain.
- Multi-select with three actions: "É a pessoa..." (picker, including "Nova
  pessoa"), "Dispensar", and "Ver foto" (single selection only).

Face crops vary in size (up to 200px), so grids size them with CSS
(`object-fit: cover` in a fixed square).

After any write, the page refetches what it shows. No optimistic updates.

## Guest Page

Route `/fotos`, with a "Fotos" item in the main navigation for everyone.

### Password gate

- First visit shows a single password field.
- The client calls `GET /photos/public` with the typed password. On success the
  password is saved in `localStorage` and the gallery renders. On 401 the field
  shows "Senha incorreta".
- On later visits the saved password is sent automatically. A 401 (password was
  changed) clears it and shows the gate again.

### Filter — "Quem você quer ver?"

- A search box filters the list of people by name.
- Below it, a horizontally scrolling strip of people: named people show face and
  name, unnamed people show face only. Sorted by photo count, descending.
- Selecting several people shows photos containing **all** of them (AND).
- Selected people appear as chips at the top, each with an "x", plus "Limpar".
- The selection is stored in the URL as `/fotos?p=id1,id2`, so a filtered view
  can be shared as a link. Unknown ids in the URL are ignored.
- Filtering is in memory against the loaded index.

### Grid

Square thumbnails, `loading="lazy"`, 200 at a time with an IntersectionObserver
sentinel appending more. A count shows how many photos match. Order follows the
API.

### Lightbox

- Large rendition, previous/next via arrows, keyboard, and swipe.
- "Baixar" downloads the `large` rendition.
- Below the photo, the cover faces (and names when named) of the people in it.
  Tapping one closes the lightbox and sets the filter to that person.
- No editing controls.

### Mobile first

Most guests arrive from a WhatsApp link. The grid is 3 columns on phones and
more on wider screens; the filter strip stays fixed at the top while scrolling.

### Expired signed URLs

Signed URLs live 2 hours. When an image fails to load, the page refetches the
index once (with `If-None-Match`) and re-renders. If the refetch also fails, the
image shows a neutral placeholder.

## Testing

**Server (Jest).**
- `GuestGuard`: correct password passes; wrong, missing, and unset-variable
  cases return 401.
- Guest index derivation: hidden people removed from `people` and from every
  photo's `peopleIds`; unnamed names returned as `null`; unnamed people without a
  cover excluded; no embedding, centroid, bbox, or original URL present.
- Batch assign and dismiss (emulator-backed, like the existing mutation tests):
  `photos.peopleIds` stays consistent with `faces`, `photoCount` updates, one
  invalidation, and unknown face ids rejected before anything is written.

**Pipeline (pytest).**
- Stage 3 skips faces with `assignedBy == 'admin'`.
- Stage 4 leaves dismissed faces untouched.

**UI.** Verified by hand, on a phone-sized viewport for the guest page.

## Operational Steps

- Set `GUEST_PHOTOS_PASSWORD` in `server/.env.prod`; `deploy-cloudrun.sh`
  passes it to Cloud Run the same way it passes `ADMIN_PASSWORD`. Add it to
  `server/.env.example`.
- The client sends the password URI-encoded (`encodeURIComponent`) because HTTP
  header values cannot carry accented characters; the guard decodes it.
- Share the password with guests (invitation, WhatsApp group).
- Changing the password logs every guest out on their next visit.

## Accepted Risks

- **No rate limiting on the guest password.** It is a party password, not a
  bank password. Brute force is possible but low value.
- **Anyone with the password can share it.** Acceptable; the goal is keeping
  photos out of search engines and away from casual strangers.
- **Unnamed people's faces are visible to guests.** By decision; the admin can
  hide anyone.
- **Both indexes grow** by one signed URL per photo (`largeUrl`). Roughly
  700-800KB uncompressed; served with an `ETag`.

## Out of Scope

- Per-guest accounts or tying the password to the RSVP list.
- Guests suggesting or correcting names.
- Downloading originals or bulk downloads (ZIP).
- Editing controls on the guest page, and a photo-by-photo admin view.
