# Photos Admin and Guest Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a password-protected guest photo page filterable by person, and a login-protected admin page for correcting the face catalog.

**Architecture:** The server derives a guest view from the existing cached photo index (`toGuestIndex`) and serves it from a separate `PublicPhotosController` behind a new `GuestGuard`. Admin endpoints for batch face assignment, dismissal, hiding and per-person face lists extend the existing `PhotosService`, reusing its `commitPlan` so the `peopleIds` invariant holds. The React client gets one API module, pure filter helpers, shared photo components, a guest page `/fotos` and admin pages under `/admin/fotos`.

**Tech Stack:** Nest.js 10 + Jest + supertest (server), Firestore emulator for `*.emulator.spec.ts`, React 18 + react-router v6 + CRA Jest (client), Python 3 + pytest (pipeline).

Spec: `docs/superpowers/specs/2026-12-04-photos-admin-and-guest-pages-design.md`

## Global Constraints

- Embeddings and centroids never appear in any API response.
- Every write that changes a face's `personId` goes through `PhotosService.commitPlan` (keeps `photos.peopleIds` consistent, sets `assignedBy: 'admin'`).
- Provisional person names match `^Pessoa \d+$`; anything else counts as named.
- Guest password env var: `GUEST_PHOTOS_PASSWORD`. Header: `X-Guest-Pass`, value URI-encoded by the client.
- Guest index excludes: hidden people, people with `photoCount == 0`, unnamed people with no cover. Unnamed people's `name` is `null`.
- `largeUrl` is signed with `responseDisposition: attachment; filename="<photoId>.jpg"`.
- All user-facing copy is Brazilian Portuguese.
- Server unit tests: `cd server && npx jest <path>`. Emulator tests: `npm run test:api` from the repo root (needs firebase-tools + Java). Client tests: `cd client && CI=true npx react-scripts test --watchAll=false <path>`. Pipeline tests: `cd tools/photos && python3 -m pytest`.

## File Map

Server (`server/src/photos/`):
- Modify `photos.types.ts` — `largeUrl`, `hidden`, `named`, `dismissed`, `AdminFace`, guest types.
- Modify `photos.urls.ts` — `signedUrl` accepts extra signing options.
- Modify `photos.people.ts` — `isNamed`, `planFaceChanges`, `FaceChange.dismissed`.
- Create `photos.guest.ts` — `toGuestIndex` (pure).
- Create `photos.guest.guard.ts` — `GuestGuard`.
- Create `photos.public.controller.ts` — `GET /photos/public`.
- Modify `photos.service.ts` — index fields, `setHidden`, `assignFaces`, `dismissFaces`, `listPersonFaces`, `listUnassignedFaces`.
- Modify `photos.controller.ts` — new admin routes.
- Modify `photos.module.ts` — register public controller first, `GuestGuard`.
- Modify `server/src/main.ts` — CORS allows `X-Guest-Pass`.
- Modify `server/.env.example`, `server/deploy-cloudrun.sh`.

Pipeline (`tools/photos/`): `faces.py`, `03_detect_faces.py`, `clustering.py`, tests.

Client (`client/src/`):
- Create `utils/photosApi.ts`, `utils/photoFilter.ts`, `utils/photoFilter.test.ts`.
- Create `components/photos/FaceAvatar.tsx`, `PasswordGate.tsx`, `PeopleFilter.tsx`, `PhotoGrid.tsx`, `Lightbox.tsx`, `PersonPicker.tsx`, `FaceGrid.tsx`, `photos.css`.
- Create `pages/Photos.tsx`, `pages/Photos.css`, `pages/AdminPhotos.tsx`, `pages/AdminPhotoPerson.tsx`, `pages/AdminPhotos.css`, `components/photos/UnassignedQueue.tsx`.
- Modify `App.tsx`, `components/Navigation.tsx`.

---

### Task 1: Pipeline guards (stage 3 never overwrites admin faces, stage 4 skips dismissed)

**Files:**
- Modify: `tools/photos/faces.py`
- Modify: `tools/photos/03_detect_faces.py` (`store_face`)
- Modify: `tools/photos/clustering.py` (`is_pipeline_editable`)
- Test: `tools/photos/tests/test_faces.py`, `tools/photos/tests/test_clustering.py`

**Interfaces:**
- Produces: `faces.may_overwrite_face(existing: dict | None) -> bool`

- [ ] **Step 1: Write the failing tests**

Append to `tools/photos/tests/test_faces.py` (and add `may_overwrite_face` to its import from `faces`):

```python
def test_stage3_may_write_a_new_face():
    assert may_overwrite_face(None) is True


def test_stage3_may_rewrite_a_face_the_pipeline_owns():
    assert may_overwrite_face({"personId": "p1", "assignedBy": "cluster"}) is True


def test_stage3_never_rewrites_a_face_an_admin_touched():
    assert may_overwrite_face({"personId": None, "assignedBy": "admin"}) is False
```

Append to `tools/photos/tests/test_clustering.py`:

```python
def test_a_dismissed_face_is_never_editable_even_if_cluster_owned():
    face = {"personId": None, "assignedBy": "cluster", "dismissed": True}
    assert is_pipeline_editable(face) is False


def test_a_face_an_admin_dismissed_is_left_alone():
    face = {"personId": None, "assignedBy": "admin", "dismissed": True}
    assert is_pipeline_editable(face) is False
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd tools/photos && python3 -m pytest tests/test_faces.py tests/test_clustering.py -q`
Expected: ImportError for `may_overwrite_face`; the cluster-owned dismissed test fails.

- [ ] **Step 3: Implement**

`tools/photos/faces.py`, add at the end:

```python
def may_overwrite_face(existing: dict | None) -> bool:
    """Whether stage 3 may (re)write a face document.

    A face an admin has touched carries a human decision (an assignment, a
    detach, or a dismissal) that an unconditional set() would erase.
    """
    return existing is None or existing.get("assignedBy") != "admin"
```

`tools/photos/clustering.py`, replace the body of `is_pipeline_editable`:

```python
    return (
        face.get("personId") is None
        and face.get("assignedBy") != ADMIN
        and not face.get("dismissed")
    )
```

`tools/photos/03_detect_faces.py`: import `may_overwrite_face` alongside `normalize_bbox, padded_crop_box`, and make `store_face` check before uploading:

```python
def store_face(face, index, rendition, drive_file_id, config, bucket, db) -> str:
    width, height = rendition.size
    face_id = f"{drive_file_id}-{index}"
    ref = db.collection("faces").document(face_id)

    existing = ref.get()
    if existing.exists and not may_overwrite_face(existing.to_dict()):
        return face_id

    box = padded_crop_box(face.bbox, width, height, config.face_crop_padding)
    crop = rendition.crop(box)
    crop.thumbnail((config.face_crop_size, config.face_crop_size), Image.LANCZOS)

    crop_path = upload_bytes(
        bucket,
        config.blob_path(drive_file_id, "faces", f"{face_id}.jpg"),
        encode_jpeg(crop, CROP_QUALITY),
        "image/jpeg",
    )

    ref.set(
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd tools/photos && python3 -m pytest -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add tools/photos
git commit -m "Keep the pipeline off faces an admin decided or dismissed"
```

---

### Task 2: Index carries largeUrl, hidden and named

**Files:**
- Modify: `server/src/photos/photos.urls.ts`, `photos.types.ts`, `photos.people.ts`, `photos.service.ts` (`buildIndex`, `createPerson`)
- Test: `photos.urls.spec.ts`, `photos.people.spec.ts`, `photos.service.emulator.spec.ts`

**Interfaces:**
- Produces:
  - `signedUrl(bucket, path, ttlMs = SIGNED_URL_TTL_MS, extra: Record<string, unknown> = {}): Promise<string>`
  - `isNamed(name: string): boolean` in `photos.people.ts`
  - `PhotoIndexEntry.largeUrl: string`
  - `PersonSummary.hidden: boolean`, `PersonSummary.named: boolean`

- [ ] **Step 1: Write the failing tests**

`photos.urls.spec.ts`, inside `describe('signedUrl')`:

```ts
  it('passes extra signing options through', async () => {
    const bucket = fakeBucket();

    await signedUrl(bucket, 'photos/abc/large.jpg', SIGNED_URL_TTL_MS, {
      responseDisposition: 'attachment; filename="abc.jpg"',
    });

    expect(bucket.calls[0].opts.responseDisposition).toBe('attachment; filename="abc.jpg"');
    expect(bucket.calls[0].opts.version).toBe('v4');
  });
```

`photos.people.spec.ts` (add `isNamed` to the import):

```ts
describe('isNamed', () => {
  it('treats the clusterer\'s provisional names as unnamed', () => {
    expect(isNamed('Pessoa 12')).toBe(false);
  });

  it('treats any other name as named', () => {
    expect(isNamed('Tia Alice')).toBe(true);
    expect(isNamed('Pessoa')).toBe(true);
    expect(isNamed('Pessoa 12 (noiva)')).toBe(true);
  });
});
```

`photos.service.emulator.spec.ts`:

```ts
  it('signs the large rendition as a download', async () => {
    const index = await service.getIndex();

    expect(index.photos[0].largeUrl).toContain('photos/p1/large.jpg');
  });

  it('reports whether each person is hidden and named', async () => {
    await db.collection('people').doc('p12').set({
      name: 'Pessoa 12', coverFacePath: null, photoCount: 0, hidden: true,
    });
    service.invalidate();

    const index = await service.getIndex();
    const alice = index.people.find((p) => p.id === 'alice')!;
    const p12 = index.people.find((p) => p.id === 'p12')!;

    expect(alice).toMatchObject({ hidden: false, named: true });
    expect(p12).toMatchObject({ hidden: true, named: false });
  });
```

The emulator spec's `fakeBucket()` must record options so the disposition is observable. Check its definition at the top of the file; if it ignores options, change it to:

```ts
function fakeBucket() {
  return {
    file(path: string) {
      return {
        async getSignedUrl(opts: any): Promise<[string]> {
          const disposition = opts?.responseDisposition ? `?rd=${encodeURIComponent(opts.responseDisposition)}` : '';
          return [`https://signed.example/${path}${disposition}`];
        },
      };
    },
  };
}
```

and extend the large-rendition test with `expect(index.photos[0].largeUrl).toContain('attachment');`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd server && npx jest src/photos/photos.urls.spec.ts src/photos/photos.people.spec.ts`
Expected: FAIL (`responseDisposition` undefined; `isNamed` not exported).

- [ ] **Step 3: Implement**

`photos.urls.ts`:

```ts
export async function signedUrl(
  bucket: SigningBucket,
  path: string,
  ttlMs: number = SIGNED_URL_TTL_MS,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const [url] = await bucket.file(path).getSignedUrl({
    ...extra,
    version: 'v4',
    action: 'read',
    expires: Date.now() + ttlMs,
  });
  return url;
}
```

`photos.people.ts`, add:

```ts
/** The clusterer names new people "Pessoa N"; anything else was named by a human. */
const PROVISIONAL_NAME = /^Pessoa \d+$/;

export function isNamed(name: string): boolean {
  return !PROVISIONAL_NAME.test(name.trim());
}
```

`photos.types.ts`: add `largeUrl: string;` to `PhotoIndexEntry` after `thumbUrl`; add `hidden: boolean;` and `named: boolean;` to `PersonSummary`.

`photos.service.ts`:
- import `isNamed` from `./photos.people`.
- in `buildIndex`, select `'hidden'` on people: `.select('name', 'coverFacePath', 'photoCount', 'hidden')`.
- add `largePath: data.paths?.large ?? '',` to each photo row.
- after `thumbUrls`, sign the large renditions:

```ts
    const largeUrls = await Promise.all(
      rows.map((r) =>
        signedUrl(this.bucket, r.largePath, SIGNED_URL_TTL_MS, {
          responseDisposition: `attachment; filename="${r.id}.jpg"`,
        }),
      ),
    );
```

  and set `largeUrl: largeUrls[i],` in the photo mapping. Import `SIGNED_URL_TTL_MS` from `./photos.urls`.
- people rows gain `hidden: data.hidden === true`; the summary mapping becomes:

```ts
      .map((p, i) => ({
        id: p.id,
        name: p.name,
        coverUrl: covers[i],
        photoCount: p.photoCount,
        hidden: p.hidden,
        named: isNamed(p.name),
      }))
```

- `createPerson` returns `{ id: ref.id, name: trimmed, coverUrl: null, photoCount: 0, hidden: false, named: isNamed(trimmed) }` and writes `hidden: false` in the new document.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd server && npx jest src/photos && npm run build`
Then from the repo root: `npm run test:api`
Expected: all pass, build succeeds.

- [ ] **Step 5: Commit**

```bash
git add server/src/photos
git commit -m "Add largeUrl, hidden and named to the photo index"
```

---

### Task 3: Guest index derivation, guard, and public endpoint

**Files:**
- Modify: `server/src/photos/photos.types.ts`
- Create: `server/src/photos/photos.guest.ts`, `photos.guest.spec.ts`
- Create: `server/src/photos/photos.guest.guard.ts`, `photos.guest.guard.spec.ts`
- Create: `server/src/photos/photos.public.controller.ts`, `photos.public.controller.spec.ts`
- Modify: `server/src/photos/photos.module.ts`, `server/src/main.ts`, `server/.env.example`, `server/deploy-cloudrun.sh`

**Interfaces:**
- Consumes: `PhotoIndex`, `PersonSummary.hidden/named`, `PhotoIndexEntry.largeUrl` (Task 2).
- Produces: `GuestIndex`, `GuestPerson`, `GuestPhoto` types; `toGuestIndex(index: PhotoIndex): GuestIndex`; `GuestGuard`; `GET /photos/public`.

- [ ] **Step 1: Add the types**

Append to `photos.types.ts`:

```ts
export interface GuestPhoto {
  id: string;
  thumbUrl: string;
  largeUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
}

export interface GuestPerson {
  id: string;
  /** null while the person still has a provisional "Pessoa N" name. */
  name: string | null;
  coverUrl: string | null;
  photoCount: number;
}

export interface GuestIndex {
  version: number;
  photos: GuestPhoto[];
  people: GuestPerson[];
}
```

- [ ] **Step 2: Write the failing test for `toGuestIndex`**

`photos.guest.spec.ts`:

```ts
import { toGuestIndex } from './photos.guest';
import { PhotoIndex } from './photos.types';

function person(id: string, over: Partial<PhotoIndex['people'][number]> = {}) {
  return { id, name: id, coverUrl: `https://c/${id}`, photoCount: 1, hidden: false, named: true, ...over };
}

function photo(id: string, peopleIds: string[]) {
  return { id, thumbUrl: `t/${id}`, largeUrl: `l/${id}`, width: 1, height: 1, takenAt: null, peopleIds };
}

const index: PhotoIndex = {
  version: 7,
  photos: [photo('ph1', ['alice', 'secret', 'p12']), photo('ph2', ['faceless'])],
  people: [
    person('alice'),
    person('secret', { hidden: true }),
    person('p12', { name: 'Pessoa 12', named: false }),
    person('faceless', { name: 'Pessoa 3', named: false, coverUrl: null }),
    person('empty', { photoCount: 0 }),
  ],
};

describe('toGuestIndex', () => {
  const guest = toGuestIndex(index);

  it('keeps the version', () => {
    expect(guest.version).toBe(7);
  });

  it('drops hidden people, faceless unnamed people, and people with no photos', () => {
    expect(guest.people.map((p) => p.id)).toEqual(['alice', 'p12']);
  });

  it('hides provisional names', () => {
    expect(guest.people.find((p) => p.id === 'p12')!.name).toBeNull();
    expect(guest.people.find((p) => p.id === 'alice')!.name).toBe('alice');
  });

  it('removes excluded people from every photo', () => {
    expect(guest.photos[0].peopleIds).toEqual(['alice', 'p12']);
    expect(guest.photos[1].peopleIds).toEqual([]);
  });

  it('carries only the public fields', () => {
    expect(Object.keys(guest.people[0]).sort()).toEqual(['coverUrl', 'id', 'name', 'photoCount']);
    expect(Object.keys(guest.photos[0]).sort()).toEqual(
      ['height', 'id', 'largeUrl', 'peopleIds', 'takenAt', 'thumbUrl', 'width'],
    );
  });
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `cd server && npx jest src/photos/photos.guest.spec.ts`
Expected: FAIL, cannot find module `./photos.guest`.

- [ ] **Step 4: Implement `photos.guest.ts`**

```ts
import { GuestIndex, GuestPerson, PhotoIndex } from './photos.types';

/**
 * The guest view of the index. Fields are copied one by one rather than spread,
 * so a field added to the admin index never leaks to guests by accident.
 */
export function toGuestIndex(index: PhotoIndex): GuestIndex {
  const people: GuestPerson[] = index.people
    .filter((p) => !p.hidden && p.photoCount > 0 && (p.named || p.coverUrl !== null))
    .map((p) => ({
      id: p.id,
      name: p.named ? p.name : null,
      coverUrl: p.coverUrl,
      photoCount: p.photoCount,
    }));

  const visible = new Set(people.map((p) => p.id));

  const photos = index.photos.map((p) => ({
    id: p.id,
    thumbUrl: p.thumbUrl,
    largeUrl: p.largeUrl,
    width: p.width,
    height: p.height,
    takenAt: p.takenAt,
    peopleIds: p.peopleIds.filter((id) => visible.has(id)),
  }));

  return { version: index.version, photos, people };
}
```

- [ ] **Step 5: Run it to verify it passes**

Run: `cd server && npx jest src/photos/photos.guest.spec.ts`
Expected: PASS.

- [ ] **Step 6: Write the failing guard test**

`photos.guest.guard.spec.ts`:

```ts
import { UnauthorizedException } from '@nestjs/common';
import { GuestGuard } from './photos.guest.guard';

function contextWith(headers: Record<string, string>) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as any;
}

describe('GuestGuard', () => {
  const original = process.env.GUEST_PHOTOS_PASSWORD;
  afterEach(() => {
    if (original === undefined) delete process.env.GUEST_PHOTOS_PASSWORD;
    else process.env.GUEST_PHOTOS_PASSWORD = original;
  });

  it('lets the right password through', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(new GuestGuard().canActivate(contextWith({ 'x-guest-pass': 'festa' }))).toBe(true);
  });

  it('decodes a URI-encoded password with accents', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'família';
    const encoded = encodeURIComponent('família');
    expect(new GuestGuard().canActivate(contextWith({ 'x-guest-pass': encoded }))).toBe(true);
  });

  it('refuses a wrong password', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': 'nope' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a missing password', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({}))).toThrow(UnauthorizedException);
  });

  it('refuses everyone when no password is configured', () => {
    delete process.env.GUEST_PHOTOS_PASSWORD;
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': '' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a malformed encoding instead of crashing', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': '%E0%A4%A' }))).toThrow(
      UnauthorizedException,
    );
  });
});
```

- [ ] **Step 7: Run it to verify it fails**

Run: `cd server && npx jest src/photos/photos.guest.guard.spec.ts`
Expected: FAIL, cannot find module.

- [ ] **Step 8: Implement `photos.guest.guard.ts`**

```ts
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * One shared password for every guest. The env var is read per request so a
 * redeploy with a new password takes effect without code changes, and an unset
 * variable refuses everyone rather than letting everyone in.
 */
@Injectable()
export class GuestGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.GUEST_PHOTOS_PASSWORD;
    const raw = context.switchToHttp().getRequest().headers['x-guest-pass'];

    if (!expected || typeof raw !== 'string' || raw === '') {
      throw new UnauthorizedException('Senha incorreta');
    }

    let given: string;
    try {
      // Header values cannot carry accents, so the client URI-encodes them.
      given = decodeURIComponent(raw);
    } catch {
      throw new UnauthorizedException('Senha incorreta');
    }

    // Hashing both sides gives equal-length buffers for timingSafeEqual.
    if (!timingSafeEqual(digest(given), digest(expected))) {
      throw new UnauthorizedException('Senha incorreta');
    }
    return true;
  }
}
```

- [ ] **Step 9: Run it to verify it passes**

Run: `cd server && npx jest src/photos/photos.guest.guard.spec.ts`
Expected: PASS.

- [ ] **Step 10: Write the failing routing test**

This goes through the real `PhotosModule` over HTTP, because `PhotosController`'s `GET /photos/:id` would otherwise swallow `/photos/public` and answer with the admin guard.

`photos.public.controller.spec.ts`:

```ts
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { FirebaseService } from '../firebase/firebase.service';
import { PhotosModule } from './photos.module';
import { PhotosService } from './photos.service';

const adminIndex = {
  version: 3,
  photos: [{ id: 'ph1', thumbUrl: 't', largeUrl: 'l', width: 1, height: 1, takenAt: null, peopleIds: ['secret'] }],
  people: [{ id: 'secret', name: 'Segredo', coverUrl: 'c', photoCount: 1, hidden: true, named: true }],
};

describe('GET /photos/public', () => {
  let app: INestApplication;
  const original = process.env.GUEST_PHOTOS_PASSWORD;

  beforeAll(async () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    const moduleRef = await Test.createTestingModule({ imports: [PhotosModule] })
      .overrideProvider(FirebaseService)
      .useValue({})
      .overrideProvider(PhotosService)
      .useValue({ getIndex: jest.fn().mockResolvedValue(adminIndex) })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (original === undefined) delete process.env.GUEST_PHOTOS_PASSWORD;
    else process.env.GUEST_PHOTOS_PASSWORD = original;
  });

  it('serves the guest index with the right password', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public').set('X-Guest-Pass', 'festa');

    expect(res.status).toBe(200);
    expect(res.body.people).toEqual([]);
    expect(res.body.photos[0].peopleIds).toEqual([]);
    expect(res.headers.etag).toBe('W/"photos-guest-3"');
  });

  it('answers 304 for a client that already has this version', async () => {
    const res = await request(app.getHttpServer())
      .get('/photos/public')
      .set('X-Guest-Pass', 'festa')
      .set('If-None-Match', 'W/"photos-guest-3"');

    expect(res.status).toBe(304);
  });

  it('answers 401 with a wrong password', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public').set('X-Guest-Pass', 'x');
    expect(res.status).toBe(401);
  });

  it('keeps the admin routes behind the admin guard', async () => {
    const res = await request(app.getHttpServer()).get('/photos').set('X-Guest-Pass', 'festa');
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 11: Run it to verify it fails**

Run: `cd server && npx jest src/photos/photos.public.controller.spec.ts`
Expected: FAIL (module not found, or 401 from the admin `:id` route).

- [ ] **Step 12: Implement the controller and register it first**

`photos.public.controller.ts`:

```ts
import { Controller, Get, Headers, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';

import { toGuestIndex } from './photos.guest';
import { GuestGuard } from './photos.guest.guard';
import { PhotosService } from './photos.service';
import { GuestIndex } from './photos.types';

/**
 * Must be listed before PhotosController in the module: that controller's
 * `GET /photos/:id` would otherwise match `/photos/public` first.
 */
@Controller('photos/public')
@UseGuards(GuestGuard)
export class PublicPhotosController {
  constructor(private readonly photos: PhotosService) {}

  @Get()
  async index(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GuestIndex | undefined> {
    const guest = toGuestIndex(await this.photos.getIndex());
    const etag = `W/"photos-guest-${guest.version}"`;

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return guest;
  }
}
```

`photos.module.ts`: import `PublicPhotosController` and `GuestGuard`; set

```ts
  // Order matters: see PublicPhotosController.
  controllers: [PublicPhotosController, PhotosController],
```

and add `GuestGuard` to `providers`.

`server/src/main.ts`: change `allowedHeaders` to `'Content-Type, Authorization, X-Auth-Hash, X-Guest-Pass'`.

`server/.env.example`, append:

```
# Shared password guests type to open the /fotos page. Unset = page closed.
GUEST_PHOTOS_PASSWORD=senha-dos-convidados
```

`server/deploy-cloudrun.sh`, after the `MERCADO_PAGO_SECRET_SIGNATURE` line:

```bash
[ -n "$GUEST_PHOTOS_PASSWORD" ] && ENV_VARS="$ENV_VARS,GUEST_PHOTOS_PASSWORD=$GUEST_PHOTOS_PASSWORD"
```

- [ ] **Step 13: Run tests and build**

Run: `cd server && npx jest src/photos && npm run build`
Expected: all pass.

- [ ] **Step 14: Commit**

```bash
git add server
git commit -m "Serve a filtered photo index to guests behind a shared password"
```

---

### Task 4: Admin service and routes — hide, batch assign, dismiss, face lists

**Files:**
- Modify: `server/src/photos/photos.types.ts`, `photos.people.ts`, `photos.service.ts`, `photos.controller.ts`
- Test: `photos.people.spec.ts`, `photos.controller.spec.ts`, `photos.mutations.emulator.spec.ts`

**Interfaces:**
- Consumes: `PhotoIndex` with `thumbUrl` (existing), `commitPlan`, `loadFaces`.
- Produces:
  - `StoredFace.dismissed?: boolean`
  - `FaceChange.dismissed?: boolean`
  - `planFaceChanges(faces: StoredFace[], changes: FaceChange[]): WritePlan`
  - `AdminFace { id; photoId; cropUrl: string | null; thumbUrl: string | null; bbox: FaceBox | null; source: 'detected' | 'manual' }`
  - `PhotosService.setHidden(id: string, hidden: boolean): Promise<void>`
  - `PhotosService.assignFaces(faceIds: string[], personId: string | null): Promise<void>`
  - `PhotosService.dismissFaces(faceIds: string[], dismissed: boolean): Promise<void>`
  - `PhotosService.listPersonFaces(personId: string): Promise<AdminFace[]>`
  - `PhotosService.listUnassignedFaces(): Promise<AdminFace[]>`
  - Routes: `GET /photos/people/:id/faces` → `{ faces: AdminFace[] }`; `GET /photos/faces/unassigned` → `{ faces: AdminFace[] }`; `POST /photos/faces/assign` `{ faceIds, personId }`; `POST /photos/faces/dismiss` `{ faceIds, dismissed }`; `PATCH /photos/people/:id` accepts `{ name?, hidden? }`.

- [ ] **Step 1: Write the failing planner test**

`photos.people.spec.ts` (add `planFaceChanges` to the import; reuse the file's existing face factory if it has one, otherwise this one):

```ts
describe('planFaceChanges', () => {
  const face = (id: string, photoId: string, personId: string | null) => ({
    id, photoId, personId, assignedBy: 'cluster' as const, source: 'detected' as const,
    cropPath: null, bbox: null,
  });
  const faces = [face('f1', 'ph1', null), face('f2', 'ph1', 'bob'), face('f3', 'ph2', null)];

  it('moves several faces at once and recomputes each touched photo', () => {
    const plan = planFaceChanges(faces, [
      { faceId: 'f1', personId: 'alice' },
      { faceId: 'f3', personId: 'alice' },
    ]);

    expect(plan.faceChanges).toHaveLength(2);
    expect(plan.photoPeople.get('ph1')!.sort()).toEqual(['alice', 'bob']);
    expect(plan.photoPeople.get('ph2')).toEqual(['alice']);
    expect(plan.deletePersonId).toBeNull();
  });

  it('carries the dismissed flag through', () => {
    const plan = planFaceChanges(faces, [{ faceId: 'f1', personId: null, dismissed: true }]);
    expect(plan.faceChanges[0]).toEqual({ faceId: 'f1', personId: null, dismissed: true });
  });

  it('ignores a repeated face id', () => {
    const plan = planFaceChanges(faces, [
      { faceId: 'f1', personId: 'alice' },
      { faceId: 'f1', personId: 'alice' },
    ]);
    expect(plan.faceChanges).toHaveLength(1);
  });

  it('refuses an unknown face before planning anything', () => {
    expect(() => planFaceChanges(faces, [{ faceId: 'nope', personId: 'alice' }])).toThrow(/unknown face/);
  });

  it('refuses an empty request', () => {
    expect(() => planFaceChanges(faces, [])).toThrow(/no faces/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd server && npx jest src/photos/photos.people.spec.ts`
Expected: FAIL, `planFaceChanges` is not a function.

- [ ] **Step 3: Implement the planner and types**

`photos.types.ts`: add `dismissed?: boolean;` to `StoredFace`, and append:

```ts
/** A face as the admin page lists it: crop plus the photo it came from. */
export interface AdminFace {
  id: string;
  photoId: string;
  cropUrl: string | null;
  thumbUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}
```

`photos.people.ts`: add `dismissed?: boolean;` to `FaceChange`, and add:

```ts
/** Apply an arbitrary set of face changes, recomputing peopleIds for every photo they touch. */
export function planFaceChanges(faces: StoredFace[], changes: FaceChange[]): WritePlan {
  if (changes.length === 0) throw new Error('no faces given');

  const byId = new Map(faces.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const unique: FaceChange[] = [];
  for (const change of changes) {
    if (!byId.has(change.faceId)) throw new Error(`unknown face: ${change.faceId}`);
    if (seen.has(change.faceId)) continue;
    seen.add(change.faceId);
    unique.push(change);
  }

  const next = applyChanges(faces, unique);
  const touched = new Set(unique.map((c) => byId.get(c.faceId)!.photoId));

  return {
    faceChanges: unique,
    photoPeople: photoPeopleFor(next, touched),
    deletePersonId: null,
  };
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `cd server && npx jest src/photos/photos.people.spec.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing emulator tests**

Append inside the `describe` of `photos.mutations.emulator.spec.ts`:

```ts
  it('assigns several faces at once and keeps every photo consistent', async () => {
    await db.collection('faces').doc('f3').set({
      photoId: 'ph1', personId: null, assignedBy: 'cluster', source: 'detected',
      cropPath: 'c3', bbox: null, embedding: [0.3],
    });
    await db.collection('faces').doc('f4').set({
      photoId: 'ph2', personId: null, assignedBy: 'cluster', source: 'detected',
      cropPath: 'c4', bbox: null, embedding: [0.4], dismissed: true,
    });

    await service.assignFaces(['f3', 'f4'], 'alice');

    expect((await photoPeople(db, 'ph1')).sort()).toEqual(['alice']);
    expect((await photoPeople(db, 'ph2')).sort()).toEqual(['alice', 'bob']);
    const f4 = (await db.collection('faces').doc('f4').get()).data()!;
    expect(f4).toMatchObject({ personId: 'alice', assignedBy: 'admin', dismissed: false });
    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(2);
  });

  it('detaches several faces at once', async () => {
    await service.assignFaces(['f1', 'f2'], null);

    expect(await photoPeople(db, 'ph1')).toEqual([]);
    expect(await photoPeople(db, 'ph2')).toEqual([]);
  });

  it('writes nothing when one of the faces is unknown', async () => {
    await expect(service.assignFaces(['f1', 'ghost'], 'bob')).rejects.toThrow(/unknown face/);
    expect((await db.collection('faces').doc('f1').get()).data()!.personId).toBe('alice');
  });

  it('dismissing a face clears its person and its photo', async () => {
    await service.dismissFaces(['f1'], true);

    const f1 = (await db.collection('faces').doc('f1').get()).data()!;
    expect(f1).toMatchObject({ personId: null, assignedBy: 'admin', dismissed: true });
    expect(await photoPeople(db, 'ph1')).toEqual([]);
  });

  it('un-dismissing a face returns it to the queue', async () => {
    await service.dismissFaces(['f1'], true);
    await service.dismissFaces(['f1'], false);

    const queue = await service.listUnassignedFaces();
    expect(queue.map((f) => f.id)).toEqual(['f1']);
  });

  it('lists the unassigned queue without dismissed faces', async () => {
    await db.collection('faces').doc('f3').set({
      photoId: 'ph1', personId: null, assignedBy: 'cluster', source: 'detected',
      cropPath: 'c3', bbox: null, embedding: [0.3],
    });
    await db.collection('faces').doc('f4').set({
      photoId: 'ph2', personId: null, assignedBy: 'admin', source: 'detected',
      cropPath: 'c4', bbox: null, embedding: [0.4], dismissed: true,
    });

    const queue = await service.listUnassignedFaces();

    expect(queue.map((f) => f.id)).toEqual(['f3']);
    expect(queue[0]).toMatchObject({ photoId: 'ph1', cropUrl: 'https://signed.example/c3' });
    expect(queue[0].thumbUrl).toContain('t');
    expect(JSON.stringify(queue)).not.toContain('embedding');
  });

  it("lists one person's faces", async () => {
    const faces = await service.listPersonFaces('alice');
    expect(faces.map((f) => f.id)).toEqual(['f1']);
  });

  it('refuses to list faces of a person who does not exist', async () => {
    await expect(service.listPersonFaces('ghost')).rejects.toThrow(/unknown person/);
  });

  it('hides and unhides a person', async () => {
    await service.setHidden('alice', true);
    expect((await db.collection('people').doc('alice').get()).data()!.hidden).toBe(true);
    expect((await service.getIndex()).people.find((p) => p.id === 'alice')!.hidden).toBe(true);

    await service.setHidden('alice', false);
    expect((await db.collection('people').doc('alice').get()).data()!.hidden).toBe(false);
  });
```

- [ ] **Step 6: Run them to verify they fail**

Run (repo root): `npm run test:api`
Expected: FAIL, `service.assignFaces is not a function` etc.

- [ ] **Step 7: Implement in `photos.service.ts`**

- Import `planFaceChanges` from `./photos.people` and `AdminFace` from `./photos.types`.
- `loadFaces`: add `'dismissed'` to the `select(...)` list and `dismissed: data.dismissed === true,` to the mapped object.
- In `commitPlan`, the face write becomes:

```ts
    const faceWrite = (change: FaceChange) => (batch: WriteBatch) =>
      batch.update(this.db.collection('faces').doc(change.faceId), {
        personId: change.personId,
        // Always admin, including a detach: personId null with assignedBy
        // 'admin' is what stops stage 4 re-attaching the face later.
        assignedBy: 'admin',
        ...(change.dismissed === undefined ? {} : { dismissed: change.dismissed }),
      });
```

- Add the methods:

```ts
  async setHidden(id: string, hidden: boolean): Promise<void> {
    await this.db.collection('people').doc(id).update({ hidden, updatedAt: new Date() });
    this.invalidate();
  }

  /** Attach (or, with null, detach) many faces in one plan. Clears any dismissal. */
  async assignFaces(faceIds: string[], personId: string | null): Promise<void> {
    if (personId) await this.assertPersonExists(personId);

    const before = await this.loadFaces();
    const plan = planFaceChanges(
      before,
      faceIds.map((faceId) => ({ faceId, personId, dismissed: false })),
    );
    await this.commitPlan(plan, before);
  }

  /**
   * Dismissing takes a face out of the unassigned queue for good (staff,
   * strangers). It also clears the face's person, so a dismissed face never
   * counts towards anyone's photos.
   */
  async dismissFaces(faceIds: string[], dismissed: boolean): Promise<void> {
    const before = await this.loadFaces();
    const owner = new Map(before.map((f) => [f.id, f.personId]));
    const plan = planFaceChanges(
      before,
      faceIds.map((faceId) => ({
        faceId,
        personId: dismissed ? null : owner.get(faceId) ?? null,
        dismissed,
      })),
    );
    await this.commitPlan(plan, before);
  }

  async listPersonFaces(personId: string): Promise<AdminFace[]> {
    await this.assertPersonExists(personId);
    const faces = (await this.loadFaces()).filter((f) => f.personId === personId);
    return this.toAdminFaces(faces);
  }

  async listUnassignedFaces(): Promise<AdminFace[]> {
    const faces = (await this.loadFaces()).filter((f) => !f.personId && !f.dismissed);
    return this.toAdminFaces(faces);
  }

  /** Thumbnails come from the cached index, so only the crops are signed here. */
  private async toAdminFaces(faces: StoredFace[]): Promise<AdminFace[]> {
    const index = await this.getIndex();
    const thumbs = new Map(index.photos.map((p) => [p.id, p.thumbUrl]));
    const order = new Map(index.photos.map((p, i) => [p.id, i]));

    const sorted = [...faces].sort(
      (a, b) => (order.get(a.photoId) ?? Infinity) - (order.get(b.photoId) ?? Infinity) || a.id.localeCompare(b.id),
    );
    const crops = await Promise.all(
      sorted.map((f) => (f.cropPath ? signedUrl(this.bucket, f.cropPath) : Promise.resolve(null))),
    );

    return sorted.map((f, i) => ({
      id: f.id,
      photoId: f.photoId,
      cropUrl: crops[i],
      thumbUrl: thumbs.get(f.photoId) ?? null,
      bbox: f.bbox,
      source: f.source,
    }));
  }
```

- [ ] **Step 8: Run the emulator tests to verify they pass**

Run (repo root): `npm run test:api`
Expected: PASS.

- [ ] **Step 9: Write the failing controller tests**

In `photos.controller.spec.ts`, add to `stubService`'s defaults:

```ts
    setHidden: jest.fn().mockResolvedValue(undefined),
    assignFaces: jest.fn().mockResolvedValue(undefined),
    dismissFaces: jest.fn().mockResolvedValue(undefined),
    listPersonFaces: jest.fn().mockResolvedValue([{ id: 'f1' }]),
    listUnassignedFaces: jest.fn().mockResolvedValue([{ id: 'f2' }]),
```

and add tests:

```ts
  it('hides a person through PATCH', async () => {
    const service = stubService();
    await new PhotosController(service).rename('alice', { hidden: true });
    expect(service.setHidden).toHaveBeenCalledWith('alice', true);
    expect(service.renamePerson).not.toHaveBeenCalled();
  });

  it('refuses a PATCH with nothing to change', async () => {
    const service = stubService();
    await expect(new PhotosController(service).rename('alice', {})).rejects.toMatchObject({ status: 400 });
  });

  it('assigns many faces', async () => {
    const service = stubService();
    await new PhotosController(service).assignMany({ faceIds: ['f1', 'f2'], personId: 'bob' });
    expect(service.assignFaces).toHaveBeenCalledWith(['f1', 'f2'], 'bob');
  });

  it('refuses a faceIds that is not a list of strings', async () => {
    const service = stubService();
    await expect(
      new PhotosController(service).assignMany({ faceIds: 'f1' as any, personId: 'bob' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('dismisses faces', async () => {
    const service = stubService();
    await new PhotosController(service).dismiss({ faceIds: ['f1'], dismissed: true });
    expect(service.dismissFaces).toHaveBeenCalledWith(['f1'], true);
  });

  it('refuses a dismiss without a boolean', async () => {
    const service = stubService();
    await expect(
      new PhotosController(service).dismiss({ faceIds: ['f1'] } as any),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("lists a person's faces", async () => {
    const service = stubService();
    expect(await new PhotosController(service).personFaces('alice')).toEqual({ faces: [{ id: 'f1' }] });
  });

  it('lists the unassigned queue', async () => {
    const service = stubService();
    expect(await new PhotosController(service).unassigned()).toEqual({ faces: [{ id: 'f2' }] });
  });
```

- [ ] **Step 10: Run them to verify they fail**

Run: `cd server && npx jest src/photos/photos.controller.spec.ts`
Expected: FAIL (methods missing).

- [ ] **Step 11: Implement in `photos.controller.ts`**

Add the helper below `asBadRequest`:

```ts
function asIdList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string')) {
    throw new Error('faceIds must be a non-empty list of ids');
  }
  return value as string[];
}
```

Replace the `rename` handler and add the new ones (all above the final `@Get(':id')`):

```ts
  @Patch('people/:id')
  async rename(@Param('id') id: string, @Body() body: { name?: string; hidden?: boolean }) {
    await asBadRequest(async () => {
      const hasName = typeof body?.name === 'string';
      const hasHidden = typeof body?.hidden === 'boolean';
      if (!hasName && !hasHidden) throw new Error('nothing to update');
      if (hasName) await this.photos.renamePerson(id, body.name!);
      if (hasHidden) await this.photos.setHidden(id, body.hidden!);
    });
    return { success: true };
  }

  @Get('people/:id/faces')
  async personFaces(@Param('id') id: string) {
    return { faces: await asBadRequest(() => this.photos.listPersonFaces(id)) };
  }

  @Get('faces/unassigned')
  async unassigned() {
    return { faces: await this.photos.listUnassignedFaces() };
  }

  @Post('faces/assign')
  async assignMany(@Body() body: { faceIds?: string[]; personId?: string | null }) {
    await asBadRequest(() =>
      this.photos.assignFaces(asIdList(body?.faceIds), body?.personId ?? null),
    );
    return { success: true };
  }

  @Post('faces/dismiss')
  async dismiss(@Body() body: { faceIds?: string[]; dismissed?: boolean }) {
    await asBadRequest(async () => {
      if (typeof body?.dismissed !== 'boolean') throw new Error('dismissed must be true or false');
      await this.photos.dismissFaces(asIdList(body.faceIds), body.dismissed);
    });
    return { success: true };
  }
```

`asIdList` is called inside the `asBadRequest` arrow so its error becomes a 400.

- [ ] **Step 12: Run everything and build**

Run: `cd server && npx jest src/photos && npm run build && npm run lint`, then `npm run test:api` from the repo root.
Expected: all pass.

- [ ] **Step 13: Commit**

```bash
git add server/src/photos
git commit -m "Add batch face assignment, dismissal, hiding and face lists for the admin page"
```

---

### Task 5: Client API module and filter helpers

**Files:**
- Create: `client/src/utils/photosApi.ts`, `client/src/utils/photoFilter.ts`, `client/src/utils/photoFilter.test.ts`

**Interfaces:**
- Produces (exact exports):
  - `photosApi.ts`: types `FaceBox`, `PhotoEntry`, `AdminPerson`, `AdminIndex`, `GuestPerson`, `GuestIndex`, `AdminFace`; class `WrongPasswordError`; `getGuestPassword(): string | null`, `saveGuestPassword(p: string): void`, `clearGuestPassword(): void`, `fetchGuestIndex(password: string): Promise<GuestIndex>`, `fetchAdminIndex(): Promise<AdminIndex>`, `fetchPersonFaces(id: string): Promise<AdminFace[]>`, `fetchUnassignedFaces(): Promise<AdminFace[]>`, `createPerson(name: string): Promise<AdminPerson>`, `updatePerson(id: string, patch: { name?: string; hidden?: boolean }): Promise<void>`, `mergePeople(sourceId: string, targetId: string): Promise<void>`, `assignFaces(faceIds: string[], personId: string | null): Promise<void>`, `dismissFaces(faceIds: string[], dismissed: boolean): Promise<void>`.
  - `photoFilter.ts`: `filterByPeople<T extends { peopleIds: string[] }>(photos: T[], selected: string[]): T[]`, `normalizeText(s: string): string`, `searchPeople<T extends { name: string | null }>(people: T[], query: string): T[]`, `parseSelection(raw: string | null, known: Set<string>): string[]`, `toggleId(ids: string[], id: string): string[]`.

- [ ] **Step 1: Write the failing tests**

`client/src/utils/photoFilter.test.ts`:

```ts
import { filterByPeople, normalizeText, parseSelection, searchPeople, toggleId } from './photoFilter';

const photos = [
  { id: 'a', peopleIds: ['ana', 'bia'] },
  { id: 'b', peopleIds: ['ana'] },
  { id: 'c', peopleIds: [] },
];

describe('filterByPeople', () => {
  it('returns everything with no selection', () => {
    expect(filterByPeople(photos, [])).toHaveLength(3);
  });

  it('keeps photos containing every selected person', () => {
    expect(filterByPeople(photos, ['ana']).map((p) => p.id)).toEqual(['a', 'b']);
    expect(filterByPeople(photos, ['ana', 'bia']).map((p) => p.id)).toEqual(['a']);
  });
});

describe('searchPeople', () => {
  const people = [
    { id: '1', name: 'José Antônio' },
    { id: '2', name: null },
    { id: '3', name: 'Mariana' },
  ];

  it('returns everyone for an empty query', () => {
    expect(searchPeople(people, '  ')).toHaveLength(3);
  });

  it('matches ignoring accents and case, and skips unnamed people', () => {
    expect(searchPeople(people, 'antonio').map((p) => p.id)).toEqual(['1']);
    expect(searchPeople(people, 'MARI').map((p) => p.id)).toEqual(['3']);
  });
});

describe('normalizeText', () => {
  it('strips accents and lowercases', () => {
    expect(normalizeText(' Ção ')).toBe('cao');
  });
});

describe('parseSelection', () => {
  const known = new Set(['ana', 'bia']);

  it('reads known ids in order, dropping unknown and repeated ones', () => {
    expect(parseSelection('bia,ghost,ana,bia', known)).toEqual(['bia', 'ana']);
  });

  it('handles a missing parameter', () => {
    expect(parseSelection(null, known)).toEqual([]);
  });
});

describe('toggleId', () => {
  it('adds and removes', () => {
    expect(toggleId(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b']);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd client && CI=true npx react-scripts test --watchAll=false src/utils/photoFilter.test.ts`
Expected: FAIL, cannot find module `./photoFilter`.

- [ ] **Step 3: Implement `photoFilter.ts`**

```ts
/** Photos that contain every selected person (AND). No selection keeps everything. */
export function filterByPeople<T extends { peopleIds: string[] }>(photos: T[], selected: string[]): T[] {
  if (selected.length === 0) return photos;
  return photos.filter((photo) => selected.every((id) => photo.peopleIds.includes(id)));
}

export function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Name search that ignores accents and case. Unnamed people never match a query. */
export function searchPeople<T extends { name: string | null }>(people: T[], query: string): T[] {
  const q = normalizeText(query);
  if (!q) return people;
  return people.filter((p) => p.name !== null && normalizeText(p.name).includes(q));
}

/** Read `?p=id1,id2`, keeping only ids that still exist. */
export function parseSelection(raw: string | null, known: Set<string>): string[] {
  if (!raw) return [];
  const ids: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && known.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
```

- [ ] **Step 4: Run to verify pass**

Run: `cd client && CI=true npx react-scripts test --watchAll=false src/utils/photoFilter.test.ts`
Expected: PASS.

- [ ] **Step 5: Implement `photosApi.ts`**

```ts
import { getApiUrl, getAuthHeaders } from './api';

export interface FaceBox { x: number; y: number; w: number; h: number }

export interface PhotoEntry {
  id: string;
  thumbUrl: string;
  largeUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
}

export interface AdminPerson {
  id: string;
  name: string;
  coverUrl: string | null;
  photoCount: number;
  hidden: boolean;
  named: boolean;
}

export interface AdminIndex { version: number; photos: PhotoEntry[]; people: AdminPerson[] }

export interface GuestPerson { id: string; name: string | null; coverUrl: string | null; photoCount: number }

export interface GuestIndex { version: number; photos: PhotoEntry[]; people: GuestPerson[] }

export interface AdminFace {
  id: string;
  photoId: string;
  cropUrl: string | null;
  thumbUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}

export class WrongPasswordError extends Error {
  constructor() {
    super('Senha incorreta');
    this.name = 'WrongPasswordError';
  }
}

const GUEST_PASS_KEY = 'guestPhotosPass';

export const getGuestPassword = (): string | null => localStorage.getItem(GUEST_PASS_KEY);
export const saveGuestPassword = (password: string): void => localStorage.setItem(GUEST_PASS_KEY, password);
export const clearGuestPassword = (): void => localStorage.removeItem(GUEST_PASS_KEY);

export async function fetchGuestIndex(password: string): Promise<GuestIndex> {
  // URI-encoded: header values cannot carry accented characters.
  const res = await fetch(getApiUrl('photos/public'), {
    headers: { 'X-Guest-Pass': encodeURIComponent(password) },
  });
  if (res.status === 401) throw new WrongPasswordError();
  if (!res.ok) throw new Error(`Erro ${res.status} ao carregar as fotos`);
  return res.json();
}

async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(getApiUrl(path), { ...init, headers: getAuthHeaders() });
  if (!res.ok) {
    let message = `Erro ${res.status}`;
    try {
      const body = await res.json();
      if (body?.message) message = String(body.message);
    } catch {
      // keep the status-only message
    }
    throw new Error(message);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const fetchAdminIndex = () => adminRequest<AdminIndex>('photos');

export const fetchPersonFaces = (id: string) =>
  adminRequest<{ faces: AdminFace[] }>(`photos/people/${encodeURIComponent(id)}/faces`).then((r) => r.faces);

export const fetchUnassignedFaces = () =>
  adminRequest<{ faces: AdminFace[] }>('photos/faces/unassigned').then((r) => r.faces);

export const createPerson = (name: string) => adminRequest<AdminPerson>('photos/people', json('POST', { name }));

export const updatePerson = (id: string, patch: { name?: string; hidden?: boolean }) =>
  adminRequest<void>(`photos/people/${encodeURIComponent(id)}`, json('PATCH', patch));

export const mergePeople = (sourceId: string, targetId: string) =>
  adminRequest<void>('photos/people/merge', json('POST', { sourceId, targetId }));

export const assignFaces = (faceIds: string[], personId: string | null) =>
  adminRequest<void>('photos/faces/assign', json('POST', { faceIds, personId }));

export const dismissFaces = (faceIds: string[], dismissed: boolean) =>
  adminRequest<void>('photos/faces/dismiss', json('POST', { faceIds, dismissed }));
```

- [ ] **Step 6: Type-check**

Run: `cd client && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add client/src/utils
git commit -m "Add the photos API client and person filter helpers"
```

---

### Task 6: Guest page `/fotos`

**Files:**
- Create: `client/src/components/photos/photos.css`, `FaceAvatar.tsx`, `PasswordGate.tsx`, `PeopleFilter.tsx`, `PhotoGrid.tsx`, `Lightbox.tsx`
- Create: `client/src/pages/Photos.tsx`, `client/src/pages/Photos.css`
- Modify: `client/src/App.tsx`, `client/src/components/Navigation.tsx`

**Interfaces:**
- Consumes: Task 5 exports.
- Produces (used by Task 7): `FaceAvatar` (`{ url: string | null; name?: string | null; size?: number; className?: string }`), the `photos.css` classes `.face-avatar`, `.face-avatar-empty`.

- [ ] **Step 1: Shared styles — `components/photos/photos.css`**

```css
.face-avatar {
  border-radius: 50%;
  object-fit: cover;
  background: #eee;
  flex-shrink: 0;
  display: block;
}

.photos-error { color: #b3261e; }

.face-avatar-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #888;
  font-weight: 600;
  background: #f0e6e1;
}
```

- [ ] **Step 2: `FaceAvatar.tsx`**

```tsx
import React from 'react';
import './photos.css';

interface Props {
  url: string | null;
  name?: string | null;
  size?: number;
  className?: string;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

/** Face crops vary in size (up to 200px), so every avatar is sized here, never by the image. */
const FaceAvatar: React.FC<Props> = ({ url, name, size = 64, className = '' }) => {
  const style = { width: size, height: size };
  if (url) {
    return <img className={`face-avatar ${className}`} src={url} alt={name ?? 'Rosto'} style={style} loading="lazy" />;
  }
  return (
    <div className={`face-avatar face-avatar-empty ${className}`} style={style} aria-label={name ?? 'Rosto'}>
      {name ? initials(name) : '?'}
    </div>
  );
};

export default FaceAvatar;
```

- [ ] **Step 3: `PasswordGate.tsx`**

```tsx
import React, { useState } from 'react';

interface Props {
  error: string | null;
  onSubmit: (password: string) => Promise<void>;
}

const PasswordGate: React.FC<Props> = ({ error, onSubmit }) => {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="photos-gate" onSubmit={submit}>
      <h1 className="photos-title">Fotos do casamento</h1>
      <p>Digite a senha que você recebeu para ver as fotos.</p>
      <input
        type="password"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Senha"
        autoFocus
        aria-label="Senha"
      />
      {error && <p className="photos-error">{error}</p>}
      <button type="submit" disabled={busy || !value.trim()}>
        {busy ? 'Entrando...' : 'Entrar'}
      </button>
    </form>
  );
};

export default PasswordGate;
```

- [ ] **Step 4: `PeopleFilter.tsx`**

```tsx
import React, { useMemo, useState } from 'react';
import { GuestPerson } from '../../utils/photosApi';
import { searchPeople, toggleId } from '../../utils/photoFilter';
import FaceAvatar from './FaceAvatar';

interface Props {
  people: GuestPerson[];
  selected: string[];
  onChange: (ids: string[]) => void;
}

const PeopleFilter: React.FC<Props> = ({ people, selected, onChange }) => {
  const [query, setQuery] = useState('');
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const matches = useMemo(() => searchPeople(people, query), [people, query]);

  return (
    <div className="people-filter">
      <h2 className="people-filter-title">Quem você quer ver?</h2>
      <input
        className="people-filter-search"
        type="search"
        placeholder="Buscar pelo nome"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      {selected.length > 0 && (
        <div className="people-filter-selected">
          {selected.map((id) => {
            const person = byId.get(id);
            return (
              <span key={id} className="people-chip">
                <FaceAvatar url={person?.coverUrl ?? null} name={person?.name} size={28} />
                {person?.name && <span>{person.name}</span>}
                <button aria-label="Remover do filtro" onClick={() => onChange(selected.filter((x) => x !== id))}>
                  ×
                </button>
              </span>
            );
          })}
          <button className="people-filter-clear" onClick={() => onChange([])}>
            Limpar
          </button>
        </div>
      )}

      <div className="people-strip">
        {matches.map((person) => (
          <button
            key={person.id}
            className={`people-strip-item ${selected.includes(person.id) ? 'selected' : ''}`}
            onClick={() => onChange(toggleId(selected, person.id))}
            title={person.name ?? undefined}
          >
            <FaceAvatar url={person.coverUrl} name={person.name} size={56} />
            {person.name && <span className="people-strip-name">{person.name}</span>}
          </button>
        ))}
        {matches.length === 0 && <p className="people-strip-empty">Ninguém encontrado com esse nome.</p>}
      </div>
    </div>
  );
};

export default PeopleFilter;
```

- [ ] **Step 5: `PhotoGrid.tsx`**

```tsx
import React, { useEffect, useRef, useState } from 'react';
import { PhotoEntry } from '../../utils/photosApi';

const BATCH = 200;

interface Props {
  photos: PhotoEntry[];
  onOpen: (index: number) => void;
  onImageError: () => void;
}

/** Renders 200 thumbnails at a time and appends more as the sentinel scrolls into view. */
const PhotoGrid: React.FC<Props> = ({ photos, onOpen, onImageError }) => {
  const [visible, setVisible] = useState(BATCH);
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => setVisible(BATCH), [photos]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible((v) => Math.min(v + BATCH, photos.length));
      },
      { rootMargin: '600px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [photos.length]);

  return (
    <>
      <div className="photo-grid">
        {photos.slice(0, visible).map((photo, i) => (
          <button key={photo.id} className="photo-grid-item" onClick={() => onOpen(i)}>
            <img src={photo.thumbUrl} alt="" loading="lazy" onError={onImageError} />
          </button>
        ))}
      </div>
      {visible < photos.length && <div ref={sentinel} className="photo-grid-sentinel" />}
    </>
  );
};

export default PhotoGrid;
```

- [ ] **Step 6: `Lightbox.tsx`**

```tsx
import React, { useEffect, useRef } from 'react';
import { GuestPerson, PhotoEntry } from '../../utils/photosApi';
import FaceAvatar from './FaceAvatar';

interface Props {
  photos: PhotoEntry[];
  index: number;
  people: Map<string, GuestPerson>;
  onClose: () => void;
  onNavigate: (index: number) => void;
  onPickPerson: (personId: string) => void;
  onImageError: () => void;
}

const SWIPE_PX = 50;

const Lightbox: React.FC<Props> = ({ photos, index, people, onClose, onNavigate, onPickPerson, onImageError }) => {
  const photo = photos[index];
  const touchX = useRef<number | null>(null);
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && hasPrev) onNavigate(index - 1);
      if (e.key === 'ArrowRight' && hasNext) onNavigate(index + 1);
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [index, hasPrev, hasNext, onClose, onNavigate]);

  if (!photo) return null;
  const inPhoto = photo.peopleIds.map((id) => people.get(id)).filter((p): p is GuestPerson => !!p);

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="lightbox-content"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX.current === null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (dx > SWIPE_PX && hasPrev) onNavigate(index - 1);
          if (dx < -SWIPE_PX && hasNext) onNavigate(index + 1);
        }}
      >
        <button className="lightbox-close" onClick={onClose} aria-label="Fechar">×</button>
        <div className="lightbox-stage">
          {hasPrev && <button className="lightbox-nav prev" onClick={() => onNavigate(index - 1)} aria-label="Anterior">‹</button>}
          <img src={photo.largeUrl} alt="" onError={onImageError} />
          {hasNext && <button className="lightbox-nav next" onClick={() => onNavigate(index + 1)} aria-label="Próxima">›</button>}
        </div>
        <div className="lightbox-footer">
          <div className="lightbox-people">
            {inPhoto.map((person) => (
              <button key={person.id} className="lightbox-person" onClick={() => onPickPerson(person.id)}>
                <FaceAvatar url={person.coverUrl} name={person.name} size={40} />
                {person.name && <span>{person.name}</span>}
              </button>
            ))}
          </div>
          <a className="lightbox-download" href={photo.largeUrl} download>
            Baixar
          </a>
        </div>
      </div>
    </div>
  );
};

export default Lightbox;
```

- [ ] **Step 7: `pages/Photos.tsx`**

```tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Lightbox from '../components/photos/Lightbox';
import PasswordGate from '../components/photos/PasswordGate';
import PeopleFilter from '../components/photos/PeopleFilter';
import PhotoGrid from '../components/photos/PhotoGrid';
import { filterByPeople, parseSelection } from '../utils/photoFilter';
import {
  GuestIndex,
  WrongPasswordError,
  clearGuestPassword,
  fetchGuestIndex,
  getGuestPassword,
  saveGuestPassword,
} from '../utils/photosApi';
import './Photos.css';

const REFRESH_COOLDOWN_MS = 60_000;

const Photos: React.FC = () => {
  const [index, setIndex] = useState<GuestIndex | null>(null);
  const [needsPassword, setNeedsPassword] = useState(() => !getGuestPassword());
  const [gateError, setGateError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();
  const lastRefresh = useRef(0);

  const load = useCallback(async (password: string) => {
    try {
      const data = await fetchGuestIndex(password);
      saveGuestPassword(password);
      setIndex(data);
      setNeedsPassword(false);
      setGateError(null);
      setLoadError(null);
    } catch (error) {
      if (error instanceof WrongPasswordError) {
        // A saved password that stopped working means it was changed.
        const wasSaved = getGuestPassword() === password;
        clearGuestPassword();
        setIndex(null);
        setNeedsPassword(true);
        setGateError(wasSaved ? 'A senha mudou. Digite a nova senha.' : 'Senha incorreta');
      } else {
        setLoadError('Não foi possível carregar as fotos. Tente recarregar a página.');
      }
    }
  }, []);

  useEffect(() => {
    const saved = getGuestPassword();
    if (saved) load(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signed URLs expire after two hours; a failing image means it is time to refetch.
  const refreshOnError = useCallback(() => {
    const saved = getGuestPassword();
    if (!saved || Date.now() - lastRefresh.current < REFRESH_COOLDOWN_MS) return;
    lastRefresh.current = Date.now();
    load(saved);
  }, [load]);

  const peopleById = useMemo(() => new Map((index?.people ?? []).map((p) => [p.id, p])), [index]);
  const selected = useMemo(
    () => parseSelection(params.get('p'), new Set(peopleById.keys())),
    [params, peopleById],
  );
  const shown = useMemo(() => filterByPeople(index?.photos ?? [], selected), [index, selected]);

  const setSelected = (ids: string[]) => {
    setOpen(null);
    setParams(ids.length ? { p: ids.join(',') } : {}, { replace: true });
  };

  if (needsPassword) {
    return (
      <div className="photos-page">
        <PasswordGate error={gateError} onSubmit={load} />
      </div>
    );
  }

  if (loadError) return <div className="photos-page"><p className="photos-error">{loadError}</p></div>;
  if (!index) return <div className="photos-page"><p className="photos-loading">Carregando fotos...</p></div>;

  return (
    <div className="photos-page">
      <div className="photos-sticky">
        <PeopleFilter people={index.people} selected={selected} onChange={setSelected} />
        <p className="photos-count">
          {shown.length} {shown.length === 1 ? 'foto' : 'fotos'}
        </p>
      </div>
      {shown.length === 0 ? (
        <p className="photos-empty">Nenhuma foto com todas essas pessoas juntas.</p>
      ) : (
        <PhotoGrid photos={shown} onOpen={setOpen} onImageError={refreshOnError} />
      )}
      {open !== null && (
        <Lightbox
          photos={shown}
          index={open}
          people={peopleById}
          onClose={() => setOpen(null)}
          onNavigate={setOpen}
          onPickPerson={(id) => setSelected([id])}
          onImageError={refreshOnError}
        />
      )}
    </div>
  );
};

export default Photos;
```

- [ ] **Step 8: `pages/Photos.css`**

```css
.photos-page {
  max-width: 1200px;
  margin: 0 auto;
  padding: 16px 8px 48px;
}

.photos-title {
  font-family: 'BDScript', 'Cormorant Garamond', serif;
  font-size: 2.4rem;
  font-weight: normal;
  margin: 0 0 8px;
}

.photos-gate {
  max-width: 360px;
  margin: 48px auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  text-align: center;
}

.photos-gate input,
.people-filter-search {
  padding: 12px;
  font-size: 1rem;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-family: inherit;
}

.photos-gate button {
  padding: 12px;
  border: none;
  border-radius: 8px;
  background: #DCAE9D;
  color: #fff;
  font-size: 1rem;
  cursor: pointer;
}

.photos-gate button:disabled { opacity: 0.6; cursor: default; }

.photos-loading, .photos-empty { text-align: center; color: #666; margin: 32px 0; }

.photos-sticky {
  position: sticky;
  top: 0;
  z-index: 5;
  background: #faf9f7;
  padding-bottom: 8px;
}

.people-filter { display: flex; flex-direction: column; gap: 8px; }
.people-filter-title { font-size: 1.1rem; margin: 0; font-weight: 600; }

.people-strip {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  padding: 4px 2px 8px;
  -webkit-overflow-scrolling: touch;
}

.people-strip-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  width: 72px;
  flex-shrink: 0;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  font-family: inherit;
}

.people-strip-item .face-avatar { border: 3px solid transparent; }
.people-strip-item.selected .face-avatar { border-color: #DCAE9D; }

.people-strip-name {
  font-size: 0.75rem;
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.people-strip-empty { color: #888; font-size: 0.9rem; }

.people-filter-selected { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }

.people-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px 2px 2px;
  background: #f0e6e1;
  border-radius: 999px;
  font-size: 0.85rem;
}

.people-chip button,
.people-filter-clear {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1rem;
  color: #555;
  font-family: inherit;
}

.photos-count { margin: 4px 0 0; color: #666; font-size: 0.9rem; }

.photo-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
}

@media (min-width: 700px) { .photo-grid { grid-template-columns: repeat(5, 1fr); gap: 6px; } }
@media (min-width: 1000px) { .photo-grid { grid-template-columns: repeat(6, 1fr); } }

.photo-grid-item {
  aspect-ratio: 1;
  padding: 0;
  border: none;
  background: #eee;
  cursor: pointer;
  overflow: hidden;
}

.photo-grid-item img { width: 100%; height: 100%; object-fit: cover; display: block; }
.photo-grid-sentinel { height: 1px; }

.lightbox {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.92);
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.lightbox-content {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.lightbox-stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 0;
  position: relative;
}

.lightbox-stage img { max-width: 100%; max-height: 100%; object-fit: contain; }

.lightbox-close,
.lightbox-nav {
  position: absolute;
  background: rgba(0, 0, 0, 0.4);
  color: #fff;
  border: none;
  font-size: 2rem;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
  z-index: 2;
}

.lightbox-close { top: 8px; right: 8px; }
.lightbox-nav.prev { left: 8px; }
.lightbox-nav.next { right: 8px; }

.lightbox-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  color: #fff;
}

.lightbox-people { display: flex; gap: 10px; overflow-x: auto; }

.lightbox-person {
  display: flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  color: #fff;
  cursor: pointer;
  font-family: inherit;
  white-space: nowrap;
}

.lightbox-download {
  color: #fff;
  border: 1px solid #fff;
  border-radius: 8px;
  padding: 8px 14px;
  text-decoration: none;
  flex-shrink: 0;
}
```

- [ ] **Step 9: Route and navigation**

`App.tsx`: `import Photos from './pages/Photos';` and add `<Route path="/fotos" element={<Photos />} />` after the `/gifts` route.

`Navigation.tsx`: in **both** the desktop and mobile menus, after the `showGiftsList` block, add:

```tsx
          <li>
            <Link to="/fotos" onClick={closeMenu}>
              Fotos
            </Link>
          </li>
```

- [ ] **Step 10: Build and check by hand**

Run: `cd client && npx tsc --noEmit -p . && npm run build`
Expected: build succeeds with no new warnings from these files.

Manual check (with `npm run dev` and `GUEST_PHOTOS_PASSWORD` set in `server/.env`): wrong password shows "Senha incorreta"; right password shows the grid; reload skips the gate; selecting two people narrows the grid and updates `?p=`; lightbox arrows, Esc, swipe and "Baixar" work at a 390px-wide viewport.

- [ ] **Step 11: Commit**

```bash
git add client/src
git commit -m "Add the guest photo page with person filter and lightbox"
```

---

### Task 7: Admin "Pessoas" tab and person detail page

**Files:**
- Create: `client/src/components/photos/PersonPicker.tsx`, `client/src/components/photos/FaceGrid.tsx`
- Create: `client/src/pages/AdminPhotos.tsx`, `client/src/pages/AdminPhotoPerson.tsx`, `client/src/pages/AdminPhotos.css`
- Modify: `client/src/App.tsx`, `client/src/components/Navigation.tsx`

**Interfaces:**
- Consumes: Task 5 API; `FaceAvatar` (Task 6).
- Produces (used by Task 8):
  - `PersonPicker` props: `{ people: AdminPerson[]; title: string; excludeId?: string; allowCreate?: boolean; onPick: (personId: string) => void; onCreate?: (name: string) => void; onClose: () => void }`
  - `FaceGrid` props: `{ faces: AdminFace[]; selected: Set<string>; onToggle: (faceId: string) => void }`
  - `AdminPhotos.tsx` renders a `semDono` tab placeholder that Task 8 fills with `<UnassignedQueue />`.

- [ ] **Step 1: `PersonPicker.tsx`**

```tsx
import React, { useMemo, useState } from 'react';
import { AdminPerson } from '../../utils/photosApi';
import { searchPeople } from '../../utils/photoFilter';
import FaceAvatar from './FaceAvatar';

interface Props {
  people: AdminPerson[];
  title: string;
  excludeId?: string;
  allowCreate?: boolean;
  onPick: (personId: string) => void;
  onCreate?: (name: string) => void;
  onClose: () => void;
}

const PersonPicker: React.FC<Props> = ({ people, title, excludeId, allowCreate, onPick, onCreate, onClose }) => {
  const [query, setQuery] = useState('');
  const options = useMemo(
    () => searchPeople(people.filter((p) => p.id !== excludeId), query),
    [people, excludeId, query],
  );
  const trimmed = query.trim();

  return (
    <div className="picker-backdrop" onClick={onClose}>
      <div className="picker" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="picker-header">
          <h3>{title}</h3>
          <button onClick={onClose} aria-label="Fechar">×</button>
        </div>
        <input
          autoFocus
          type="search"
          placeholder="Buscar pelo nome"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {allowCreate && onCreate && trimmed && (
          <button className="picker-create" onClick={() => onCreate(trimmed)}>
            + Criar “{trimmed}”
          </button>
        )}
        <div className="picker-list">
          {options.map((person) => (
            <button key={person.id} className="picker-option" onClick={() => onPick(person.id)}>
              <FaceAvatar url={person.coverUrl} name={person.name} size={36} />
              <span>{person.name}</span>
              <span className="picker-count">{person.photoCount} fotos</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default PersonPicker;
```

- [ ] **Step 2: `FaceGrid.tsx`**

```tsx
import React, { useState } from 'react';
import { AdminFace } from '../../utils/photosApi';

interface Props {
  faces: AdminFace[];
  selected: Set<string>;
  onToggle: (faceId: string) => void;
}

/**
 * Selectable face crops. The preview panel shows the whole photo with the face
 * outlined, for the last face hovered or tapped, so "who is this?" can be
 * answered without leaving the grid.
 */
const FaceGrid: React.FC<Props> = ({ faces, selected, onToggle }) => {
  const [preview, setPreview] = useState<AdminFace | null>(null);

  return (
    <div className="face-grid-layout">
      <div className="face-grid">
        {faces.map((face) => (
          <button
            key={face.id}
            className={`face-tile ${selected.has(face.id) ? 'selected' : ''}`}
            onMouseEnter={() => setPreview(face)}
            onClick={() => {
              setPreview(face);
              onToggle(face.id);
            }}
          >
            {face.cropUrl ? <img src={face.cropUrl} alt="" loading="lazy" /> : <span>sem recorte</span>}
          </button>
        ))}
      </div>
      <aside className="face-preview">
        {preview?.thumbUrl ? (
          <div className="face-preview-frame">
            <img src={preview.thumbUrl} alt="" />
            {preview.bbox && (
              <div
                className="face-preview-box"
                style={{
                  left: `${preview.bbox.x * 100}%`,
                  top: `${preview.bbox.y * 100}%`,
                  width: `${preview.bbox.w * 100}%`,
                  height: `${preview.bbox.h * 100}%`,
                }}
              />
            )}
          </div>
        ) : (
          <p>Passe o mouse num rosto para ver a foto.</p>
        )}
      </aside>
    </div>
  );
};

export default FaceGrid;
```

- [ ] **Step 3: `pages/AdminPhotos.tsx`**

```tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import FaceAvatar from '../components/photos/FaceAvatar';
import { AdminIndex, fetchAdminIndex } from '../utils/photosApi';
import { searchPeople } from '../utils/photoFilter';
import './AdminGifts.css';
import './AdminPhotos.css';

type Tab = 'pessoas' | 'sem-dono';

const PeopleTab: React.FC = () => {
  const [index, setIndex] = useState<AdminIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    fetchAdminIndex().then(setIndex).catch((e: Error) => setError(e.message));
  }, []);

  const people = useMemo(() => searchPeople(index?.people ?? [], query), [index, query]);

  if (error) return <p className="photos-error">{error}</p>;
  if (!index) return <p>Carregando pessoas...</p>;

  return (
    <>
      <input
        className="admin-photos-search"
        type="search"
        placeholder="Buscar pelo nome"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="admin-photos-count">{people.length} pessoas</p>
      <div className="person-cards">
        {people.map((person) => (
          <Link key={person.id} to={`/admin/fotos/pessoas/${person.id}`} className="person-card">
            <FaceAvatar url={person.coverUrl} name={person.name} size={96} />
            <span className="person-card-name">{person.name}</span>
            <span className="person-card-meta">{person.photoCount} fotos</span>
            <span className="person-card-badges">
              {!person.named && <span className="badge">sem nome</span>}
              {person.hidden && <span className="badge badge-hidden">oculto</span>}
            </span>
          </Link>
        ))}
      </div>
    </>
  );
};

const AdminPhotos: React.FC = () => {
  const { isAuthenticated } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('aba') === 'sem-dono' ? 'sem-dono' : 'pessoas';

  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;

  return (
    <div className="admin-gifts admin-photos">
      <div className="tabs-container">
        <button className={`tab-button ${tab === 'pessoas' ? 'active' : ''}`} onClick={() => setParams({})}>
          Pessoas
        </button>
        <button
          className={`tab-button ${tab === 'sem-dono' ? 'active' : ''}`}
          onClick={() => setParams({ aba: 'sem-dono' })}
        >
          Sem dono
        </button>
      </div>
      <div className="tab-content">
        {tab === 'pessoas' ? <PeopleTab /> : <p>Em breve.</p>}
      </div>
    </div>
  );
};

export default AdminPhotos;
```

- [ ] **Step 4: `pages/AdminPhotoPerson.tsx`**

```tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import FaceAvatar from '../components/photos/FaceAvatar';
import FaceGrid from '../components/photos/FaceGrid';
import PersonPicker from '../components/photos/PersonPicker';
import {
  AdminFace,
  AdminIndex,
  assignFaces,
  createPerson,
  fetchAdminIndex,
  fetchPersonFaces,
  mergePeople,
  updatePerson,
} from '../utils/photosApi';
import './AdminGifts.css';
import './AdminPhotos.css';

type Picking = null | 'merge' | 'move';

const AdminPhotoPerson: React.FC = () => {
  const { isAuthenticated } = useAuth();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [index, setIndex] = useState<AdminIndex | null>(null);
  const [faces, setFaces] = useState<AdminFace[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  const [picking, setPicking] = useState<Picking>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [idx, list] = await Promise.all([fetchAdminIndex(), fetchPersonFaces(id)]);
    setIndex(idx);
    setFaces(list);
    setSelected(new Set());
    setName(idx.people.find((p) => p.id === id)?.name ?? '');
  }, [id]);

  useEffect(() => {
    if (isAuthenticated) reload().catch((e: Error) => setError(e.message));
  }, [isAuthenticated, reload]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;
  if (error && !index) return <div className="admin-gifts"><p className="photos-error">{error}</p></div>;
  if (!index || !faces) return <div className="admin-gifts"><p>Carregando...</p></div>;

  const person = index.people.find((p) => p.id === id);
  if (!person) return <div className="admin-gifts"><p>Pessoa não encontrada.</p><Link to="/admin/fotos">Voltar</Link></div>;

  const toggle = (faceId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(faceId)) next.delete(faceId);
      else next.add(faceId);
      return next;
    });

  const saveName = () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === person.name) return;
    run(async () => {
      await updatePerson(id, { name: trimmed });
      await reload();
    });
  };

  const moveTo = (personId: string) =>
    run(async () => {
      await assignFaces([...selected], personId);
      setPicking(null);
      await reload();
    });

  const target = mergeTarget ? index.people.find((p) => p.id === mergeTarget) : null;

  return (
    <div className="admin-gifts admin-photos">
      <Link to="/admin/fotos" className="admin-photos-back">← Pessoas</Link>

      <div className="person-header">
        <FaceAvatar url={person.coverUrl} name={person.name} size={96} />
        <div className="person-header-fields">
          <input
            className="person-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label="Nome"
          />
          <label className="person-hidden-toggle">
            <input
              type="checkbox"
              checked={person.hidden}
              disabled={busy}
              onChange={(e) =>
                run(async () => {
                  await updatePerson(id, { hidden: e.target.checked });
                  await reload();
                })
              }
            />
            Ocultar para visitantes
          </label>
          <span>{person.photoCount} fotos · {faces.length} rostos</span>
        </div>
        <button className="add-gift-button" disabled={busy} onClick={() => setPicking('merge')}>
          Juntar com...
        </button>
      </div>

      {target && (
        <div className="merge-confirm">
          <p>
            Juntar <strong>{person.name}</strong> em <strong>{target.name}</strong>? Todos os rostos passam para{' '}
            {target.name} e {person.name} deixa de existir. <strong>Não dá para desfazer.</strong>
          </p>
          <button
            className="bulk-delete-confirm-button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await mergePeople(id, target.id);
                setMergeTarget(null);
                navigate(`/admin/fotos/pessoas/${target.id}`);
              })
            }
          >
            Juntar
          </button>
          <button className="bulk-delete-cancel-button" onClick={() => setMergeTarget(null)}>
            Cancelar
          </button>
        </div>
      )}

      {error && <p className="photos-error">{error}</p>}

      {selected.size > 0 && (
        <div className="selection-bar">
          <span>{selected.size} selecionados</span>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await assignFaces([...selected], null);
                await reload();
              })
            }
          >
            Remover desta pessoa
          </button>
          <button disabled={busy} onClick={() => setPicking('move')}>Mover para...</button>
          <button onClick={() => setSelected(new Set())}>Limpar seleção</button>
        </div>
      )}

      <FaceGrid faces={faces} selected={selected} onToggle={toggle} />

      {picking === 'merge' && (
        <PersonPicker
          people={index.people}
          excludeId={id}
          title={`Juntar ${person.name} com...`}
          onPick={(targetId) => {
            setPicking(null);
            setMergeTarget(targetId);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {picking === 'move' && (
        <PersonPicker
          people={index.people}
          excludeId={id}
          title={`Mover ${selected.size} rostos para...`}
          allowCreate
          onPick={moveTo}
          onCreate={(newName) =>
            run(async () => {
              const created = await createPerson(newName);
              await assignFaces([...selected], created.id);
              setPicking(null);
              await reload();
            })
          }
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
};

export default AdminPhotoPerson;
```

- [ ] **Step 5: `pages/AdminPhotos.css`**

```css
.admin-photos-search {
  width: 100%;
  max-width: 360px;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-family: inherit;
  font-size: 1rem;
}

.admin-photos-count { color: #666; }
.admin-photos-back { display: inline-block; margin-bottom: 16px; color: #555; }

.person-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 16px;
}

.person-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px;
  background: #fff;
  border-radius: 12px;
  text-decoration: none;
  color: inherit;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.person-card:hover { box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15); }
.person-card-name { font-weight: 600; text-align: center; }
.person-card-meta { font-size: 0.85rem; color: #666; }
.person-card-badges { display: flex; gap: 4px; }

.badge { font-size: 0.7rem; padding: 2px 6px; border-radius: 999px; background: #eee; color: #555; }
.badge-hidden { background: #333; color: #fff; }

.person-header {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.person-header-fields { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 220px; }

.person-name-input {
  font-size: 1.4rem;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  font-family: inherit;
}

.person-name-input:hover, .person-name-input:focus { border-color: #ddd; }
.person-hidden-toggle { display: flex; align-items: center; gap: 6px; }

.merge-confirm {
  background: #fff4f0;
  border: 1px solid #DCAE9D;
  border-radius: 8px;
  padding: 12px 16px;
  margin-bottom: 16px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.merge-confirm p { flex-basis: 100%; margin: 0 0 4px; }

.selection-bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  background: #fff;
  padding: 10px;
  border-radius: 8px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
  margin-bottom: 12px;
}

.selection-bar button {
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 6px;
  background: #fff;
  cursor: pointer;
  font-family: inherit;
}

.face-grid-layout { display: flex; gap: 16px; align-items: flex-start; }

.face-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
}

.face-tile {
  aspect-ratio: 1;
  padding: 0;
  border: 3px solid transparent;
  border-radius: 8px;
  overflow: hidden;
  background: #eee;
  cursor: pointer;
}

.face-tile.selected { border-color: #DCAE9D; }
.face-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }

.face-preview { width: 280px; position: sticky; top: 70px; color: #666; font-size: 0.9rem; }
.face-preview-frame { position: relative; }
.face-preview-frame img { width: 100%; display: block; border-radius: 6px; }
.face-preview-box { position: absolute; border: 2px solid #ff3b30; border-radius: 4px; }

@media (max-width: 700px) {
  .face-grid-layout { flex-direction: column-reverse; }
  .face-preview { width: 100%; position: static; }
}

.picker-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.picker {
  background: #fff;
  border-radius: 12px;
  width: min(420px, 92vw);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
}

.picker-header { display: flex; justify-content: space-between; align-items: center; }
.picker-header h3 { margin: 0; font-size: 1.1rem; }
.picker-header button { background: none; border: none; font-size: 1.5rem; cursor: pointer; }
.picker input { padding: 10px; border: 1px solid #ddd; border-radius: 8px; font-family: inherit; }
.picker-list { overflow-y: auto; display: flex; flex-direction: column; }

.picker-option,
.picker-create {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  background: none;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  font-size: 0.95rem;
}

.picker-option:hover, .picker-create:hover { background: #f5f5f5; }
.picker-count { margin-left: auto; color: #888; font-size: 0.8rem; }
.picker-create { color: #b0715a; font-weight: 600; }
```

- [ ] **Step 6: Routes and navigation**

`App.tsx`: import `AdminPhotos` and `AdminPhotoPerson`; add

```tsx
                  <Route path="/admin/fotos" element={<AdminPhotos />} />
                  <Route path="/admin/fotos/pessoas/:id" element={<AdminPhotoPerson />} />
```

`Navigation.tsx`: in **both** admin blocks (desktop and mobile), after "Gerenciar Presentes":

```tsx
              <li>
                <Link to="/admin/fotos" onClick={closeMenu}>
                  Gerenciar Fotos
                </Link>
              </li>
```

- [ ] **Step 7: Build and check by hand**

Run: `cd client && npx tsc --noEmit -p . && npm run build`
Expected: success.

Manual: cards list people with badges; renaming saves on blur; hiding toggles the badge; selecting faces then "Remover desta pessoa" moves them out; "Mover para..." with a new name creates the person; merge asks for confirmation and lands on the target.

- [ ] **Step 8: Commit**

```bash
git add client/src
git commit -m "Add the admin people list and person correction page"
```

---

### Task 8: Admin "Sem dono" queue

**Files:**
- Create: `client/src/components/photos/UnassignedQueue.tsx`
- Modify: `client/src/pages/AdminPhotos.tsx` (replace the `Em breve.` placeholder)

**Interfaces:**
- Consumes: `FaceGrid`, `PersonPicker` (Task 7); `fetchUnassignedFaces`, `fetchAdminIndex`, `assignFaces`, `dismissFaces`, `createPerson` (Task 5).

- [ ] **Step 1: `UnassignedQueue.tsx`**

```tsx
import React, { useCallback, useEffect, useState } from 'react';
import {
  AdminFace,
  AdminIndex,
  assignFaces,
  createPerson,
  dismissFaces,
  fetchAdminIndex,
  fetchUnassignedFaces,
} from '../../utils/photosApi';
import FaceGrid from './FaceGrid';
import PersonPicker from './PersonPicker';

const UnassignedQueue: React.FC = () => {
  const [faces, setFaces] = useState<AdminFace[] | null>(null);
  const [index, setIndex] = useState<AdminIndex | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [list, idx] = await Promise.all([fetchUnassignedFaces(), fetchAdminIndex()]);
    setFaces(list);
    setIndex(idx);
    setSelected(new Set());
  }, []);

  useEffect(() => {
    reload().catch((e: Error) => setError(e.message));
  }, [reload]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !faces) return <p className="photos-error">{error}</p>;
  if (!faces || !index) return <p>Carregando rostos...</p>;

  const ids = [...selected];
  const toggle = (faceId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(faceId)) next.delete(faceId);
      else next.add(faceId);
      return next;
    });

  const openPhoto = () => {
    const face = faces.find((f) => f.id === ids[0]);
    const photo = face && index.photos.find((p) => p.id === face.photoId);
    if (photo) window.open(photo.largeUrl, '_blank', 'noopener');
  };

  return (
    <>
      <p className="admin-photos-count">
        {faces.length === 0 ? 'Nenhum rosto sem dono. Tudo certo!' : `${faces.length} rostos sem dono`}
      </p>
      {error && <p className="photos-error">{error}</p>}

      {selected.size > 0 && (
        <div className="selection-bar">
          <span>{selected.size} selecionados</span>
          <button disabled={busy} onClick={() => setPicking(true)}>É a pessoa...</button>
          <button disabled={busy} onClick={() => run(() => dismissFaces(ids, true))}>Dispensar</button>
          <button disabled={selected.size !== 1} onClick={openPhoto}>Ver foto</button>
          <button onClick={() => setSelected(new Set())}>Limpar seleção</button>
        </div>
      )}

      <FaceGrid faces={faces} selected={selected} onToggle={toggle} />

      {picking && (
        <PersonPicker
          people={index.people}
          title={`Quem é? (${selected.size} rostos)`}
          allowCreate
          onPick={(personId) => {
            setPicking(false);
            run(() => assignFaces(ids, personId));
          }}
          onCreate={(name) => {
            setPicking(false);
            run(async () => {
              const created = await createPerson(name);
              await assignFaces(ids, created.id);
            });
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
};

export default UnassignedQueue;
```

- [ ] **Step 2: Wire it into the tab**

`AdminPhotos.tsx`: `import UnassignedQueue from '../components/photos/UnassignedQueue';` and replace `<p>Em breve.</p>` with `<UnassignedQueue />`.

- [ ] **Step 3: Build and check by hand**

Run: `cd client && npx tsc --noEmit -p . && npm run build`
Expected: success.

Manual: the count matches the server's unassigned total; "É a pessoa..." assigns and the faces leave the queue; "Dispensar" removes them; "Ver foto" opens the large image.

- [ ] **Step 4: Commit**

```bash
git add client/src
git commit -m "Add the unassigned faces queue to the admin photos page"
```

---

### Task 9: Final verification

- [ ] **Step 1: Run every suite**

```bash
cd server && npx jest && npm run build && npm run lint
cd .. && npm run test:api
cd client && CI=true npx react-scripts test --watchAll=false && npm run build
cd ../tools/photos && python3 -m pytest -q
```

Expected: all green.

- [ ] **Step 2: Update docs**

In `CLAUDE.md`, add to the frontend routing list:

```
- `/fotos` → Guest photo gallery (shared password, filter by person)
- `/admin/fotos` → Admin face catalog (people, unassigned queue)
```

and add `GUEST_PHOTOS_PASSWORD` to the server environment variables line.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "Document the photo pages and guest password"
```
