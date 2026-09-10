# Photos API (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve the photo catalog the Phase 1 pipeline produced — a cached index, per-photo detail with faces, and the admin operations that correct the clustering — all behind the existing admin guard.

**Architecture:** A new Nest module at `server/src/photos/`, following the repo's existing modular-controller pattern. Every decision that can corrupt data lives in pure, dependency-free functions (`photos.people.ts`) tested without any cloud, exactly as Phase 1 put its clustering logic in a pure module. The Firestore layer is a thin shell over those planners and is tested against the Firestore emulator. Images are served as short-lived V4 signed URLs, never proxied through Cloud Run.

**Tech Stack:** Nest 10, `firebase-admin` (Firestore + Cloud Storage), Jest, supertest, the Firebase Firestore emulator on port 8081.

**Spec:** `docs/superpowers/specs/2026-09-09-photos-page-design.md`

## Global Constraints

- **Every photos endpoint sits behind the existing `AuthGuard`** (`server/src/auth/auth.guard.ts`), which validates the `X-Auth-Hash` header against `sha256(ADMIN_USER + ADMIN_PASSWORD)`. There is no public surface in this phase.
- **Face embeddings and person centroids are biometric data and must never appear in an API response.** Firestore rules are deny-all; the API is the only reader.
- **The GCS bucket grants no public access.** Images are V4 signed URLs with a 2-hour TTL; the index is cached for 1 hour, so no URL is served with under an hour of life left.
- **Signing must use a local private key, never the IAM `signBlob` API.** Under Application Default Credentials `getSignedUrl` makes one network round trip *per URL*; at 1,734 URLs that request would time out.
- **`photos.peopleIds` is denormalised and must stay consistent with the `faces` collection.** Every write that changes a face's `personId` updates the affected photo's `peopleIds` in the same batch. This is the invariant the tests exist to protect.
- **Stage 4 of the pipeline may only touch faces where `personId is null` and `assignedBy !== 'admin'`.** Every admin write in this phase therefore sets `assignedBy: 'admin'`, including a detach, which leaves `personId: null` with `assignedBy: 'admin'` so the clusterer never re-attaches it.
- **Firestore batches are capped at 100 writes here, not 450.** Phase 1 hit "Transaction too big" at 450 on documents carrying 512-element arrays; `people` documents carry exactly that.
- **New features follow the modular controller pattern.** Do not add routes to the legacy `server/src/index.ts`.
- **Real data shape** (use for fixtures): 1,734 photos, 6,016 faces, 444 people, 5,468 faces assigned, 548 unassigned, 1,333 photos carrying at least one person, largest person 484 faces.

## Deviation From The Spec, With Reason

The spec's `GET /photos` returns `thumbUrl` **and** `largeUrl` per photo, plus a separate `GET /photos/:id/faces`. This plan instead returns `thumbUrl` only in the index, and folds the large URL, the original download URL, and the faces into a single `GET /photos/:id`.

Signing 1,734 extra URLs per rebuild and carrying ~870KB of payload buys nothing: opening a photo needs a request for its faces regardless, so the large URL rides along on a call the client was already making. Prev/next in the lightbox is unaffected for the same reason.

The spec also says every admin write recomputes the person `centroid`. This API does not, and no task here adds it. A centroid is the mean of its members' 512-float embeddings, so recomputing one means loading every member embedding into Cloud Run — the memory the phase constraint forbids — and running the ML math the spec put in the offline script. What the writes do recompute is `photoCount` and `coverFacePath`.

The cost is an operational rule, now recorded in the spec: after an admin correction session, stage 4 (`04_cluster.py`) must be re-run before the next photo import, or new faces are matched against pre-merge centroids.

---

### Task 1: Types and the cached index primitive

The index is rebuilt from ~1,700 Firestore documents and ~1,700 signed URLs. Doing that per request would be absurd, so it is cached. The cache is a tiny piece of logic with sharp edges — stale-after-write, expiry, concurrent rebuilds — so it lives on its own and is tested without touching Firestore.

**Files:**
- Create: `server/src/photos/photos.types.ts`
- Create: `server/src/photos/photos.cache.ts`
- Test: `server/src/photos/photos.cache.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `PhotoIndexEntry { id: string; thumbUrl: string; width: number; height: number; takenAt: string | null; peopleIds: string[] }`
  - `PersonSummary { id: string; name: string; coverUrl: string | null; photoCount: number }`
  - `PhotoIndex { version: number; photos: PhotoIndexEntry[]; people: PersonSummary[] }`
  - `FaceDetail { id: string; personId: string | null; personName: string | null; cropUrl: string | null; bbox: { x: number; y: number; w: number; h: number } | null; source: 'detected' | 'manual' }`
  - `PhotoDetail { id: string; fileName: string; largeUrl: string; originalUrl: string; width: number; height: number; takenAt: string | null; faces: FaceDetail[] }`
  - `class TtlCache<T>` with `constructor(ttlMs: number, build: () => Promise<T>)`, `get(): Promise<T>`, `invalidate(): void`, `readonly version: number`

- [ ] **Step 1: Write the failing test**

`server/src/photos/photos.cache.spec.ts`:

```typescript
import { TtlCache } from './photos.cache';

describe('TtlCache', () => {
  it('builds once and serves the cached value', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }));

    expect(await cache.get()).toEqual({ n: 1 });
    expect(await cache.get()).toEqual({ n: 1 });
    expect(builds).toBe(1);
  });

  it('rebuilds once the ttl has passed', async () => {
    let builds = 0;
    let now = 1_000;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }), () => now);

    await cache.get();
    now += 59_000;
    await cache.get();
    expect(builds).toBe(1);

    now += 2_000;
    await cache.get();
    expect(builds).toBe(2);
  });

  it('rebuilds after invalidate, so a write is visible immediately', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }));

    await cache.get();
    cache.invalidate();
    await cache.get();

    expect(builds).toBe(2);
  });

  it('increments version on every rebuild, for use as an ETag', async () => {
    const cache = new TtlCache(60_000, async () => ({}));

    await cache.get();
    const first = cache.version;
    cache.invalidate();
    await cache.get();

    expect(cache.version).toBe(first + 1);
  });

  it('collapses concurrent callers into a single build', async () => {
    // Without this, the first request after expiry triggers ~1700 signed-URL
    // generations once per concurrent caller.
    let builds = 0;
    const cache = new TtlCache(60_000, async () => {
      builds += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { n: builds };
    });

    const [a, b, c] = await Promise.all([cache.get(), cache.get(), cache.get()]);

    expect(builds).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it('does not cache a failed build', async () => {
    let attempt = 0;
    const cache = new TtlCache(60_000, async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('firestore unavailable');
      return { ok: true };
    });

    await expect(cache.get()).rejects.toThrow('firestore unavailable');
    await expect(cache.get()).resolves.toEqual({ ok: true });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd server && npx jest src/photos/photos.cache.spec.ts`
Expected: FAIL — `Cannot find module './photos.cache'`

- [ ] **Step 3: Write the types**

`server/src/photos/photos.types.ts`:

```typescript
export interface PhotoIndexEntry {
  id: string;
  thumbUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
}

export interface PersonSummary {
  id: string;
  name: string;
  coverUrl: string | null;
  photoCount: number;
}

export interface PhotoIndex {
  version: number;
  photos: PhotoIndexEntry[];
  people: PersonSummary[];
}

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FaceDetail {
  id: string;
  personId: string | null;
  personName: string | null;
  cropUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}

export interface PhotoDetail {
  id: string;
  fileName: string;
  largeUrl: string;
  originalUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  faces: FaceDetail[];
}

/** A face as stored in Firestore, minus the embedding, which never leaves the server. */
export interface StoredFace {
  id: string;
  photoId: string;
  personId: string | null;
  assignedBy: 'cluster' | 'admin';
  source: 'detected' | 'manual';
  cropPath: string | null;
  bbox: FaceBox | null;
}
```

- [ ] **Step 4: Write the cache**

`server/src/photos/photos.cache.ts`:

```typescript
/**
 * A single-value cache with a TTL, an explicit invalidate, and a version
 * counter usable as an ETag.
 *
 * Rebuilding the photo index means reading ~1700 Firestore documents and
 * generating ~1700 signed URLs, so concurrent callers share one in-flight
 * build rather than each starting their own.
 */
export class TtlCache<T> {
  private value: T | null = null;
  private builtAt = 0;
  private inFlight: Promise<T> | null = null;
  private versionCounter = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly build: () => Promise<T>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get version(): number {
    return this.versionCounter;
  }

  async get(): Promise<T> {
    if (this.value !== null && this.now() - this.builtAt < this.ttlMs) {
      return this.value;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.build()
      .then((built) => {
        this.value = built;
        this.builtAt = this.now();
        this.versionCounter += 1;
        return built;
      })
      .finally(() => {
        // Cleared on failure too, so a transient error is not cached.
        this.inFlight = null;
      });

    return this.inFlight;
  }

  invalidate(): void {
    this.value = null;
    this.builtAt = 0;
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd server && npx jest src/photos/photos.cache.spec.ts`
Expected: PASS, 6 tests

- [ ] **Step 6: Commit**

```bash
git add server/src/photos
git commit -m "Add photo index types and a TTL cache primitive"
```

---

### Task 2: Signed URL generation

**Files:**
- Create: `server/src/photos/photos.urls.ts`
- Test: `server/src/photos/photos.urls.spec.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `SIGNED_URL_TTL_MS` (2 hours) and `INDEX_CACHE_TTL_MS` (1 hour)
  - `signedUrl(bucket: SigningBucket, path: string, ttlMs?: number): Promise<string>`
  - `signedUrls(bucket: SigningBucket, paths: string[], ttlMs?: number): Promise<string[]>`
  - `interface SigningBucket { file(path: string): { getSignedUrl(opts: object): Promise<[string]> } }`

The `SigningBucket` interface exists so tests can pass a recording fake instead of a real GCS bucket; the real `Bucket` from `firebase-admin` satisfies it structurally.

- [ ] **Step 1: Write the failing test**

`server/src/photos/photos.urls.spec.ts`:

```typescript
import { SIGNED_URL_TTL_MS, signedUrl, signedUrls } from './photos.urls';

function fakeBucket() {
  const calls: Array<{ path: string; opts: any }> = [];
  return {
    calls,
    file(path: string) {
      return {
        async getSignedUrl(opts: any): Promise<[string]> {
          calls.push({ path, opts });
          return [`https://signed.example/${path}?exp=${opts.expires}`];
        },
      };
    },
  };
}

describe('signedUrl', () => {
  it('signs the given object path', async () => {
    const bucket = fakeBucket();

    const url = await signedUrl(bucket, 'photos/abc/thumb.jpg');

    expect(url).toContain('photos/abc/thumb.jpg');
    expect(bucket.calls[0].path).toBe('photos/abc/thumb.jpg');
  });

  it('requests a v4 read-only signature', async () => {
    const bucket = fakeBucket();

    await signedUrl(bucket, 'photos/abc/thumb.jpg');

    expect(bucket.calls[0].opts.version).toBe('v4');
    expect(bucket.calls[0].opts.action).toBe('read');
  });

  it('expires two hours out by default', async () => {
    const bucket = fakeBucket();
    const before = Date.now();

    await signedUrl(bucket, 'photos/abc/thumb.jpg');

    const expires = bucket.calls[0].opts.expires as number;
    expect(expires - before).toBeGreaterThanOrEqual(SIGNED_URL_TTL_MS - 1000);
    expect(expires - before).toBeLessThanOrEqual(SIGNED_URL_TTL_MS + 1000);
  });

  it('signs many paths in one call', async () => {
    const bucket = fakeBucket();

    const urls = await signedUrls(bucket, ['a/1.jpg', 'b/2.jpg', 'c/3.jpg']);

    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain('b/2.jpg');
    expect(bucket.calls.map((c) => c.path)).toEqual(['a/1.jpg', 'b/2.jpg', 'c/3.jpg']);
  });

  it('signs an empty list without calling the bucket', async () => {
    const bucket = fakeBucket();

    expect(await signedUrls(bucket, [])).toEqual([]);
    expect(bucket.calls).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd server && npx jest src/photos/photos.urls.spec.ts`
Expected: FAIL — `Cannot find module './photos.urls'`

- [ ] **Step 3: Write the implementation**

`server/src/photos/photos.urls.ts`:

```typescript
/** Signed image URLs live longer than the index that carries them. */
export const SIGNED_URL_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * The index is cached for half a URL's lifetime, so a URL handed to a client
 * always has at least an hour left on it.
 */
export const INDEX_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * The slice of a GCS Bucket this module needs. Declared structurally so tests
 * can pass a fake; firebase-admin's Bucket satisfies it as-is.
 */
export interface SigningBucket {
  file(path: string): {
    getSignedUrl(opts: Record<string, unknown>): Promise<[string]>;
  };
}

/**
 * A V4 read signature for one object.
 *
 * IMPORTANT: this signs locally using the service account's private key. Under
 * Application Default Credentials the SDK falls back to the IAM signBlob API,
 * which costs one network round trip per URL — at index scale (~1700 URLs) the
 * request would time out. Cloud Run therefore receives the key as a secret.
 */
export async function signedUrl(
  bucket: SigningBucket,
  path: string,
  ttlMs: number = SIGNED_URL_TTL_MS,
): Promise<string> {
  const [url] = await bucket.file(path).getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + ttlMs,
  });
  return url;
}

export async function signedUrls(
  bucket: SigningBucket,
  paths: string[],
  ttlMs: number = SIGNED_URL_TTL_MS,
): Promise<string[]> {
  return Promise.all(paths.map((path) => signedUrl(bucket, path, ttlMs)));
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd server && npx jest src/photos/photos.urls.spec.ts`
Expected: PASS, 5 tests

- [ ] **Step 5: Commit**

```bash
git add server/src/photos
git commit -m "Add V4 signed URL helpers for photo assets"
```

---

### Task 3: The people planners — where the invariant lives

Every admin operation reduces to: change some faces' `personId`, then recompute which people each affected photo contains. Doing that inline in a Firestore service is how `photos.peopleIds` drifts out of sync with `faces`. So the decisions are pure functions here, tested exhaustively without a database — the same split that made Phase 1's clustering testable.

**Files:**
- Create: `server/src/photos/photos.people.ts`
- Test: `server/src/photos/photos.people.spec.ts`

**Interfaces:**
- Consumes: `StoredFace`, `FaceBox` from `photos.types.ts` (Task 1).
- Produces:
  - `photoPeopleFromFaces(faces: StoredFace[]): Map<string, string[]>`
  - `interface FaceChange { faceId: string; personId: string | null }`
  - `interface WritePlan { faceChanges: FaceChange[]; photoPeople: Map<string, string[]>; deletePersonId: string | null }`
  - `planAssign(faces: StoredFace[], faceId: string, personId: string | null): WritePlan`
  - `planMerge(faces: StoredFace[], sourceId: string, targetId: string): WritePlan`
  - `applyChanges(faces: StoredFace[], changes: FaceChange[]): StoredFace[]`

- [ ] **Step 1: Write the failing test**

`server/src/photos/photos.people.spec.ts`:

```typescript
import { StoredFace } from './photos.types';
import {
  applyChanges,
  photoPeopleFromFaces,
  planAssign,
  planMerge,
} from './photos.people';

function face(
  id: string,
  photoId: string,
  personId: string | null = null,
  extra: Partial<StoredFace> = {},
): StoredFace {
  return {
    id,
    photoId,
    personId,
    assignedBy: 'cluster',
    source: 'detected',
    cropPath: `photos/${photoId}/faces/${id}.jpg`,
    bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
    ...extra,
  };
}

describe('photoPeopleFromFaces', () => {
  it('collects the distinct people in each photo', () => {
    const result = photoPeopleFromFaces([
      face('f1', 'p1', 'alice'),
      face('f2', 'p1', 'bob'),
      face('f3', 'p2', 'alice'),
    ]);

    expect(result.get('p1')).toEqual(['alice', 'bob']);
    expect(result.get('p2')).toEqual(['alice']);
  });

  it('collapses a person appearing twice in one photo', () => {
    const result = photoPeopleFromFaces([
      face('f1', 'p1', 'alice'),
      face('f2', 'p1', 'alice'),
    ]);

    expect(result.get('p1')).toEqual(['alice']);
  });

  it('still lists a photo whose faces are all unassigned, with an empty array', () => {
    // The Phase 1 equivalent of this bug meant peopleIds could never be
    // cleared, leaving ids pointing at deleted people.
    const result = photoPeopleFromFaces([face('f1', 'p1'), face('f2', 'p1')]);

    expect(result.has('p1')).toBe(true);
    expect(result.get('p1')).toEqual([]);
  });

  it('returns nothing for no faces', () => {
    expect(photoPeopleFromFaces([]).size).toBe(0);
  });
});

describe('planAssign', () => {
  const faces = [
    face('f1', 'photo1', 'alice'),
    face('f2', 'photo1', null),
    face('f3', 'photo2', 'bob'),
  ];

  it('assigns an unassigned face and updates its photo', () => {
    const plan = planAssign(faces, 'f2', 'bob');

    expect(plan.faceChanges).toEqual([{ faceId: 'f2', personId: 'bob' }]);
    expect(plan.photoPeople.get('photo1')).toEqual(['alice', 'bob']);
  });

  it('detaching clears the person and removes them from the photo', () => {
    const plan = planAssign(faces, 'f1', null);

    expect(plan.faceChanges).toEqual([{ faceId: 'f1', personId: null }]);
    expect(plan.photoPeople.get('photo1')).toEqual([]);
  });

  it('only rewrites the photo the face belongs to', () => {
    const plan = planAssign(faces, 'f2', 'bob');

    expect([...plan.photoPeople.keys()]).toEqual(['photo1']);
  });

  it('rejects an unknown face', () => {
    expect(() => planAssign(faces, 'nope', 'bob')).toThrow(/unknown face/i);
  });

  it('never deletes a person', () => {
    expect(planAssign(faces, 'f1', null).deletePersonId).toBeNull();
  });
});

describe('planMerge', () => {
  const faces = [
    face('f1', 'photo1', 'alice'),
    face('f2', 'photo2', 'bob'),
    face('f3', 'photo3', 'bob'),
    face('f4', 'photo3', 'alice'),
    face('f5', 'photo4', 'carol'),
  ];

  it('moves every face of the source onto the target', () => {
    const plan = planMerge(faces, 'bob', 'alice');

    expect(plan.faceChanges).toEqual([
      { faceId: 'f2', personId: 'alice' },
      { faceId: 'f3', personId: 'alice' },
    ]);
  });

  it('deletes the source person', () => {
    expect(planMerge(faces, 'bob', 'alice').deletePersonId).toBe('bob');
  });

  it('rewrites only the photos the source appeared in', () => {
    const plan = planMerge(faces, 'bob', 'alice');

    expect([...plan.photoPeople.keys()].sort()).toEqual(['photo2', 'photo3']);
    expect(plan.photoPeople.get('photo2')).toEqual(['alice']);
  });

  it('collapses a photo that held both people into one entry', () => {
    const plan = planMerge(faces, 'bob', 'alice');

    expect(plan.photoPeople.get('photo3')).toEqual(['alice']);
  });

  it('leaves unrelated people alone', () => {
    const plan = planMerge(faces, 'bob', 'alice');

    expect(plan.photoPeople.has('photo4')).toBe(false);
  });

  it('refuses to merge a person into themselves', () => {
    expect(() => planMerge(faces, 'alice', 'alice')).toThrow(/into themselves/i);
  });

  it('refuses a source with no faces, which would silently do nothing', () => {
    expect(() => planMerge(faces, 'ghost', 'alice')).toThrow(/no faces/i);
  });
});

describe('applyChanges', () => {
  it('returns faces with the changes applied and the rest untouched', () => {
    const faces = [face('f1', 'photo1', 'alice'), face('f2', 'photo1', null)];

    const next = applyChanges(faces, [{ faceId: 'f2', personId: 'bob' }]);

    expect(next.find((f) => f.id === 'f2')!.personId).toBe('bob');
    expect(next.find((f) => f.id === 'f1')!.personId).toBe('alice');
  });

  it('does not mutate the input', () => {
    const faces = [face('f1', 'photo1', 'alice')];

    applyChanges(faces, [{ faceId: 'f1', personId: 'bob' }]);

    expect(faces[0].personId).toBe('alice');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd server && npx jest src/photos/photos.people.spec.ts`
Expected: FAIL — `Cannot find module './photos.people'`

- [ ] **Step 3: Write the implementation**

`server/src/photos/photos.people.ts`:

```typescript
import { StoredFace } from './photos.types';

export interface FaceChange {
  faceId: string;
  personId: string | null;
}

export interface WritePlan {
  /** Faces whose personId changes. */
  faceChanges: FaceChange[];
  /** Photos whose peopleIds must be rewritten, keyed by photo id. */
  photoPeople: Map<string, string[]>;
  /** Set when the operation retires a person document. */
  deletePersonId: string | null;
}

/**
 * Which people appear in each photo, derived from the faces.
 *
 * A photo with faces but no assigned people yields an empty array rather than
 * being absent — that is what allows peopleIds to be *cleared*, not only added
 * to. The same function written the obvious way in Phase 1 could never empty a
 * photo, leaving ids pointing at people that no longer existed.
 */
export function photoPeopleFromFaces(faces: StoredFace[]): Map<string, string[]> {
  const byPhoto = new Map<string, string[]>();

  for (const face of faces) {
    const people = byPhoto.get(face.photoId) ?? [];
    if (!byPhoto.has(face.photoId)) {
      byPhoto.set(face.photoId, people);
    }
    if (face.personId && !people.includes(face.personId)) {
      people.push(face.personId);
    }
  }

  return byPhoto;
}

export function applyChanges(faces: StoredFace[], changes: FaceChange[]): StoredFace[] {
  const byId = new Map(changes.map((c) => [c.faceId, c.personId]));
  return faces.map((face) =>
    byId.has(face.id) ? { ...face, personId: byId.get(face.id)! } : face,
  );
}

/** Recompute peopleIds for just the given photos, from the post-change faces. */
function photoPeopleFor(faces: StoredFace[], photoIds: Set<string>): Map<string, string[]> {
  const all = photoPeopleFromFaces(faces);
  const scoped = new Map<string, string[]>();
  for (const id of photoIds) {
    scoped.set(id, all.get(id) ?? []);
  }
  return scoped;
}

/** Attach a face to a person, or detach it when personId is null. */
export function planAssign(
  faces: StoredFace[],
  faceId: string,
  personId: string | null,
): WritePlan {
  const target = faces.find((f) => f.id === faceId);
  if (!target) {
    throw new Error(`unknown face: ${faceId}`);
  }

  const changes: FaceChange[] = [{ faceId, personId }];
  const next = applyChanges(faces, changes);

  return {
    faceChanges: changes,
    photoPeople: photoPeopleFor(next, new Set([target.photoId])),
    deletePersonId: null,
  };
}

/** Move every one of the source's faces onto the target, retiring the source. */
export function planMerge(
  faces: StoredFace[],
  sourceId: string,
  targetId: string,
): WritePlan {
  if (sourceId === targetId) {
    throw new Error('cannot merge a person into themselves');
  }

  const moving = faces.filter((f) => f.personId === sourceId);
  if (moving.length === 0) {
    throw new Error(`person ${sourceId} has no faces to merge`);
  }

  const changes: FaceChange[] = moving.map((f) => ({ faceId: f.id, personId: targetId }));
  const next = applyChanges(faces, changes);
  const touched = new Set(moving.map((f) => f.photoId));

  return {
    faceChanges: changes,
    photoPeople: photoPeopleFor(next, touched),
    deletePersonId: sourceId,
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd server && npx jest src/photos/photos.people.spec.ts`
Expected: PASS, 18 tests

- [ ] **Step 5: Commit**

```bash
git add server/src/photos
git commit -m "Add pure planners for photo people mutations"
```

---

### Task 4: PhotosService reads, against the Firestore emulator

Pure logic is covered. What remains is whether the Firestore layer reads the right shapes and never leaks an embedding. That is tested against the real emulator rather than a hand-written fake, because a fake would encode this plan's assumptions about Firestore rather than Firestore's actual behaviour.

**Files:**
- Create: `server/src/photos/photos.service.ts`
- Create: `server/src/photos/photos.service.emulator.spec.ts`
- Modify: `server/package.json` (jest config + one script)
- Modify: `package.json` (root, one script)

**Interfaces:**
- Consumes: `TtlCache`, all types (Task 1); `signedUrl`, `signedUrls`, `SIGNED_URL_TTL_MS`, `INDEX_CACHE_TTL_MS`, `SigningBucket` (Task 2); `photoPeopleFromFaces` (Task 3).
- Produces:
  - `class PhotosService` constructed as `new PhotosService(db: Firestore, bucket: SigningBucket)`
  - `getIndex(): Promise<PhotoIndex>`
  - `getPhoto(id: string): Promise<PhotoDetail | null>`
  - `loadFaces(): Promise<StoredFace[]>`
  - `invalidate(): void`

- [ ] **Step 1: Add the emulator test wiring**

In `server/package.json`, add to the `jest` block so ordinary `npm test` skips emulator specs:

```json
"jest": {
  "testPathIgnorePatterns": ["/node_modules/", "\\.emulator\\.spec\\.ts$"]
}
```

If a `jest` block already exists, add only the `testPathIgnorePatterns` key, preserving what is there.

In the root `package.json` scripts:

```json
"test:api": "firebase emulators:exec --only firestore --project demo-test 'cd server && npx jest --testPathIgnorePatterns=/node_modules/ --testMatch=\"**/*.emulator.spec.ts\"'"
```

- [ ] **Step 2: Write the failing test**

`server/src/photos/photos.service.emulator.spec.ts`:

```typescript
import { Firestore } from '@google-cloud/firestore';
import { PhotosService } from './photos.service';

const PROJECT = 'demo-test';

function fakeBucket() {
  return {
    file(path: string) {
      return {
        async getSignedUrl(): Promise<[string]> {
          return [`https://signed.example/${path}`];
        },
      };
    },
  };
}

describe('PhotosService reads (emulator)', () => {
  let db: Firestore;
  let service: PhotosService;

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error('run via `npm run test:api` so the emulator is available');
    }
    db = new Firestore({ projectId: PROJECT });
  });

  beforeEach(async () => {
    for (const name of ['photos', 'faces', 'people']) {
      const docs = await db.collection(name).listDocuments();
      await Promise.all(docs.map((d) => d.delete()));
    }

    await db.collection('people').doc('alice').set({
      name: 'Alice',
      coverFacePath: 'photos/p1/faces/f1.jpg',
      photoCount: 1,
      centroid: new Array(512).fill(0.1),
    });
    await db.collection('photos').doc('p1').set({
      fileName: 'IMG_0001.jpg',
      paths: {
        original: 'photos/p1/original.jpg',
        large: 'photos/p1/large.jpg',
        thumb: 'photos/p1/thumb.jpg',
      },
      width: 4000,
      height: 3000,
      takenAt: new Date('2026-06-13T12:24:57Z'),
      peopleIds: ['alice'],
      faceCount: 1,
    });
    await db.collection('faces').doc('f1').set({
      photoId: 'p1',
      personId: 'alice',
      assignedBy: 'cluster',
      source: 'detected',
      cropPath: 'photos/p1/faces/f1.jpg',
      bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      detScore: 0.9,
      embedding: new Array(512).fill(0.2),
    });

    service = new PhotosService(db, fakeBucket());
  });

  afterAll(async () => db.terminate());

  it('returns every photo with a signed thumbnail', async () => {
    const index = await service.getIndex();

    expect(index.photos).toHaveLength(1);
    expect(index.photos[0].id).toBe('p1');
    expect(index.photos[0].thumbUrl).toContain('photos/p1/thumb.jpg');
    expect(index.photos[0].peopleIds).toEqual(['alice']);
  });

  it('never exposes an embedding or a centroid', async () => {
    const index = await service.getIndex();
    const detail = await service.getPhoto('p1');

    const dumped = JSON.stringify({ index, detail });
    expect(dumped).not.toContain('embedding');
    expect(dumped).not.toContain('centroid');
  });

  it('serialises takenAt as an ISO string', async () => {
    const index = await service.getIndex();

    expect(index.photos[0].takenAt).toBe('2026-06-13T12:24:57.000Z');
  });

  it('sorts photos by takenAt, undated ones last', async () => {
    await db.collection('photos').doc('p0').set({
      fileName: 'AAA.jpg',
      paths: { original: 'o', large: 'l', thumb: 't' },
      width: 1, height: 1,
      takenAt: new Date('2026-06-13T10:00:00Z'),
      peopleIds: [], faceCount: 0,
    });
    await db.collection('photos').doc('pz').set({
      fileName: 'ZZZ.jpg',
      paths: { original: 'o', large: 'l', thumb: 't' },
      width: 1, height: 1,
      takenAt: null,
      peopleIds: [], faceCount: 0,
    });

    const index = await service.getIndex();

    expect(index.photos.map((p) => p.id)).toEqual(['p0', 'p1', 'pz']);
  });

  it('lists people with a signed cover image', async () => {
    const index = await service.getIndex();

    expect(index.people).toHaveLength(1);
    expect(index.people[0]).toMatchObject({ id: 'alice', name: 'Alice', photoCount: 1 });
    expect(index.people[0].coverUrl).toContain('photos/p1/faces/f1.jpg');
  });

  it('returns a photo with its faces resolved to person names', async () => {
    const detail = await service.getPhoto('p1');

    expect(detail!.largeUrl).toContain('photos/p1/large.jpg');
    expect(detail!.originalUrl).toContain('photos/p1/original.jpg');
    expect(detail!.faces).toHaveLength(1);
    expect(detail!.faces[0]).toMatchObject({
      id: 'f1',
      personId: 'alice',
      personName: 'Alice',
      source: 'detected',
    });
  });

  it('includes unassigned faces so an admin can identify them', async () => {
    await db.collection('faces').doc('f2').set({
      photoId: 'p1',
      personId: null,
      assignedBy: 'cluster',
      source: 'detected',
      cropPath: 'photos/p1/faces/f2.jpg',
      bbox: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      detScore: 0.7,
      embedding: new Array(512).fill(0.3),
    });

    const detail = await service.getPhoto('p1');

    const unassigned = detail!.faces.find((f) => f.id === 'f2');
    expect(unassigned).toBeDefined();
    expect(unassigned!.personId).toBeNull();
    expect(unassigned!.personName).toBeNull();
  });

  it('returns null for a photo that does not exist', async () => {
    expect(await service.getPhoto('missing')).toBeNull();
  });

  it('serves the index from cache until invalidated', async () => {
    const first = await service.getIndex();
    await db.collection('photos').doc('p9').set({
      fileName: 'new.jpg',
      paths: { original: 'o', large: 'l', thumb: 't' },
      width: 1, height: 1, takenAt: null, peopleIds: [], faceCount: 0,
    });

    expect((await service.getIndex()).photos).toHaveLength(first.photos.length);

    service.invalidate();
    expect((await service.getIndex()).photos).toHaveLength(first.photos.length + 1);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:api` (from the repo root)
Expected: FAIL — `Cannot find module './photos.service'`

- [ ] **Step 4: Write the service**

`server/src/photos/photos.service.ts`:

```typescript
import { Firestore, Timestamp, WriteBatch } from '@google-cloud/firestore';

import { TtlCache } from './photos.cache';
import {
  INDEX_CACHE_TTL_MS,
  SigningBucket,
  signedUrl,
  signedUrls,
} from './photos.urls';
import {
  FaceDetail,
  PersonSummary,
  PhotoDetail,
  PhotoIndex,
  PhotoIndexEntry,
  StoredFace,
} from './photos.types';

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

/** Undated photos sort last, then by filename, matching the spec. */
function byTakenAt(a: PhotoIndexEntry & { fileName: string }, b: PhotoIndexEntry & { fileName: string }): number {
  if (a.takenAt && b.takenAt) return a.takenAt.localeCompare(b.takenAt);
  if (a.takenAt) return -1;
  if (b.takenAt) return 1;
  return a.fileName.localeCompare(b.fileName);
}

export class PhotosService {
  private readonly index: TtlCache<PhotoIndex>;

  constructor(
    private readonly db: Firestore,
    private readonly bucket: SigningBucket,
  ) {
    this.index = new TtlCache(INDEX_CACHE_TTL_MS, () => this.buildIndex());
  }

  async getIndex(): Promise<PhotoIndex> {
    const built = await this.index.get();
    // The cache increments its version only after the build resolves, so the
    // version is stamped here rather than inside buildIndex, which would
    // always report the previous one.
    return { ...built, version: this.index.version };
  }

  invalidate(): void {
    this.index.invalidate();
  }

  /** Faces without their embeddings — those never leave the server. */
  async loadFaces(): Promise<StoredFace[]> {
    const snapshot = await this.db
      .collection('faces')
      .select('photoId', 'personId', 'assignedBy', 'source', 'cropPath', 'bbox')
      .get();

    return snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        photoId: data.photoId,
        personId: data.personId ?? null,
        assignedBy: data.assignedBy ?? 'cluster',
        source: data.source ?? 'detected',
        cropPath: data.cropPath ?? null,
        bbox: data.bbox ?? null,
      };
    });
  }

  private async buildIndex(): Promise<PhotoIndex> {
    const [photoSnap, peopleSnap] = await Promise.all([
      this.db
        .collection('photos')
        .select('fileName', 'paths', 'width', 'height', 'takenAt', 'peopleIds')
        .get(),
      this.db.collection('people').select('name', 'coverFacePath', 'photoCount').get(),
    ]);

    const rows = photoSnap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        fileName: data.fileName ?? '',
        thumbPath: data.paths?.thumb ?? '',
        width: data.width ?? 0,
        height: data.height ?? 0,
        takenAt: toIso(data.takenAt),
        peopleIds: (data.peopleIds ?? []) as string[],
      };
    });

    const thumbUrls = await signedUrls(this.bucket, rows.map((r) => r.thumbPath));

    const photos: PhotoIndexEntry[] = rows
      .map((row, i) => ({
        id: row.id,
        fileName: row.fileName,
        thumbUrl: thumbUrls[i],
        width: row.width,
        height: row.height,
        takenAt: row.takenAt,
        peopleIds: row.peopleIds,
      }))
      .sort(byTakenAt)
      .map(({ fileName, ...entry }) => entry);

    const peopleRows = peopleSnap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        name: data.name ?? '',
        coverFacePath: (data.coverFacePath ?? null) as string | null,
        photoCount: data.photoCount ?? 0,
      };
    });

    const covers = await Promise.all(
      peopleRows.map((p) => (p.coverFacePath ? signedUrl(this.bucket, p.coverFacePath) : null)),
    );

    const people: PersonSummary[] = peopleRows
      .map((p, i) => ({
        id: p.id,
        name: p.name,
        coverUrl: covers[i],
        photoCount: p.photoCount,
      }))
      .sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));

    return { version: 0, photos, people };  // stamped by getIndex
  }

  async getPhoto(id: string): Promise<PhotoDetail | null> {
    const doc = await this.db.collection('photos').doc(id).get();
    if (!doc.exists) return null;
    const data = doc.data()!;

    const faceSnap = await this.db.collection('faces').where('photoId', '==', id).get();
    const faceRows = faceSnap.docs.map((d) => {
      const f = d.data();
      return {
        id: d.id,
        personId: (f.personId ?? null) as string | null,
        cropPath: (f.cropPath ?? null) as string | null,
        bbox: f.bbox ?? null,
        source: (f.source ?? 'detected') as 'detected' | 'manual',
      };
    });

    const personIds = [...new Set(faceRows.map((f) => f.personId).filter(Boolean))] as string[];
    const personDocs = personIds.length
      ? await this.db.getAll(...personIds.map((p) => this.db.collection('people').doc(p)))
      : [];
    const names = new Map(personDocs.map((d) => [d.id, (d.data()?.name ?? null) as string | null]));

    const [largeUrl, originalUrl, ...cropUrls] = await Promise.all([
      signedUrl(this.bucket, data.paths?.large ?? ''),
      signedUrl(this.bucket, data.paths?.original ?? ''),
      ...faceRows.map((f) => (f.cropPath ? signedUrl(this.bucket, f.cropPath) : Promise.resolve(null))),
    ]);

    const faces: FaceDetail[] = faceRows.map((f, i) => ({
      id: f.id,
      personId: f.personId,
      personName: f.personId ? names.get(f.personId) ?? null : null,
      cropUrl: cropUrls[i] as string | null,
      bbox: f.bbox,
      source: f.source,
    }));

    return {
      id: doc.id,
      fileName: data.fileName ?? '',
      largeUrl,
      originalUrl,
      width: data.width ?? 0,
      height: data.height ?? 0,
      takenAt: toIso(data.takenAt),
      faces,
    };
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:api`
Expected: PASS, 9 tests

- [ ] **Step 6: Confirm the ordinary suite still ignores emulator specs**

Run: `cd server && npm test`
Expected: the three non-emulator spec files run and pass; no emulator spec is attempted.

- [ ] **Step 7: Commit**

```bash
git add server package.json
git commit -m "Add PhotosService reads with emulator-backed tests"
```

---

### Task 5: PhotosService mutations

**Files:**
- Modify: `server/src/photos/photos.service.ts` (add mutation methods)
- Create: `server/src/photos/photos.mutations.emulator.spec.ts`

**Interfaces:**
- Consumes: `planAssign`, `planMerge`, `WritePlan` (Task 3); `PhotosService`, `loadFaces` (Task 4).
- Produces, all on `PhotosService`:
  - `createPerson(name: string): Promise<PersonSummary>`
  - `renamePerson(id: string, name: string): Promise<void>`
  - `assignFace(faceId: string, personId: string | null): Promise<void>`
  - `mergePeople(sourceId: string, targetId: string): Promise<void>`
  - `addPersonToPhoto(photoId: string, personId: string): Promise<string>` — returns the new face id

- [ ] **Step 1: Write the failing test**

`server/src/photos/photos.mutations.emulator.spec.ts`:

```typescript
import { Firestore } from '@google-cloud/firestore';
import { PhotosService } from './photos.service';

const PROJECT = 'demo-test';

function fakeBucket() {
  return {
    file(path: string) {
      return { async getSignedUrl(): Promise<[string]> { return [`https://signed.example/${path}`]; } };
    },
  };
}

async function photoPeople(db: Firestore, id: string): Promise<string[]> {
  const doc = await db.collection('photos').doc(id).get();
  return (doc.data()?.peopleIds ?? []) as string[];
}

describe('PhotosService mutations (emulator)', () => {
  let db: Firestore;
  let service: PhotosService;

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error('run via `npm run test:api`');
    }
    db = new Firestore({ projectId: PROJECT });
  });

  beforeEach(async () => {
    for (const name of ['photos', 'faces', 'people']) {
      const docs = await db.collection(name).listDocuments();
      await Promise.all(docs.map((d) => d.delete()));
    }

    await db.collection('people').doc('alice').set({ name: 'Alice', photoCount: 1, centroid: [0.1] });
    await db.collection('people').doc('bob').set({ name: 'Bob', photoCount: 1, centroid: [0.2] });

    for (const [id, people] of [['ph1', ['alice']], ['ph2', ['bob']]] as const) {
      await db.collection('photos').doc(id).set({
        fileName: `${id}.jpg`,
        paths: { original: 'o', large: 'l', thumb: 't' },
        width: 1, height: 1, takenAt: null, peopleIds: people, faceCount: 1,
      });
    }
    await db.collection('faces').doc('f1').set({
      photoId: 'ph1', personId: 'alice', assignedBy: 'cluster', source: 'detected',
      cropPath: 'c1', bbox: null, embedding: [0.1],
    });
    await db.collection('faces').doc('f2').set({
      photoId: 'ph2', personId: 'bob', assignedBy: 'cluster', source: 'detected',
      cropPath: 'c2', bbox: null, embedding: [0.2],
    });

    service = new PhotosService(db, fakeBucket());
  });

  afterAll(async () => db.terminate());

  it('renames a person', async () => {
    await service.renamePerson('alice', 'Tia Alice');

    const doc = await db.collection('people').doc('alice').get();
    expect(doc.data()!.name).toBe('Tia Alice');
  });

  it('rejects a blank name', async () => {
    await expect(service.renamePerson('alice', '   ')).rejects.toThrow(/name/i);
  });

  it('assigns an unassigned face and updates the photo', async () => {
    await db.collection('faces').doc('f3').set({
      photoId: 'ph1', personId: null, assignedBy: 'cluster', source: 'detected',
      cropPath: 'c3', bbox: null, embedding: [0.3],
    });

    await service.assignFace('f3', 'bob');

    expect((await db.collection('faces').doc('f3').get()).data()!.personId).toBe('bob');
    expect((await photoPeople(db, 'ph1')).sort()).toEqual(['alice', 'bob']);
  });

  it('marks an assigned face as admin-owned so the pipeline leaves it alone', async () => {
    await service.assignFace('f1', 'bob');

    expect((await db.collection('faces').doc('f1').get()).data()!.assignedBy).toBe('admin');
  });

  it('detaching clears the person and removes them from the photo', async () => {
    await service.assignFace('f1', null);

    const face = (await db.collection('faces').doc('f1').get()).data()!;
    expect(face.personId).toBeNull();
    expect(face.assignedBy).toBe('admin');
    expect(await photoPeople(db, 'ph1')).toEqual([]);
  });

  it('merges one person into another and deletes the source', async () => {
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('faces').doc('f2').get()).data()!.personId).toBe('alice');
    expect((await db.collection('people').doc('bob').get()).exists).toBe(false);
    expect(await photoPeople(db, 'ph2')).toEqual(['alice']);
  });

  it('marks merged faces admin-owned', async () => {
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('faces').doc('f2').get()).data()!.assignedBy).toBe('admin');
  });

  it('refuses to merge a person into themselves', async () => {
    await expect(service.mergePeople('alice', 'alice')).rejects.toThrow(/themselves/i);
  });

  it('creates a person with a generated id', async () => {
    const person = await service.createPerson('Vovó Lúcia');

    const doc = await db.collection('people').doc(person.id).get();
    expect(doc.data()!.name).toBe('Vovó Lúcia');
    expect(doc.data()!.photoCount).toBe(0);
  });

  it('adds a person to a photo with no detectable face', async () => {
    const faceId = await service.addPersonToPhoto('ph1', 'bob');

    const face = (await db.collection('faces').doc(faceId).get()).data()!;
    expect(face).toMatchObject({
      photoId: 'ph1', personId: 'bob', source: 'manual', assignedBy: 'admin',
    });
    expect(face.bbox).toBeNull();
    expect(face.cropPath).toBeNull();
    expect((await photoPeople(db, 'ph1')).sort()).toEqual(['alice', 'bob']);
  });

  it('refuses to add a person to a photo that does not exist', async () => {
    await expect(service.addPersonToPhoto('nope', 'bob')).rejects.toThrow(/photo/i);
  });

  it('keeps photoCount in step with the faces after a merge', async () => {
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(2);
  });

  it('invalidates the cached index on every write', async () => {
    const before = await service.getIndex();
    await service.renamePerson('alice', 'Changed');
    const after = await service.getIndex();

    expect(before.people.find((p) => p.id === 'alice')!.name).toBe('Alice');
    expect(after.people.find((p) => p.id === 'alice')!.name).toBe('Changed');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:api`
Expected: FAIL — `service.renamePerson is not a function`

- [ ] **Step 3: Add the mutations**

Append to `server/src/photos/photos.service.ts` (inside the class), and add the import of the planners at the top:

```typescript
import { WritePlan, planAssign, planMerge } from './photos.people';
```

```typescript
  /**
   * Phase 1 hit "Transaction too big" at 450 writes against documents holding
   * a 512-element array; people documents carry exactly that.
   */
  private static readonly BATCH_LIMIT = 100;

  private async commitPlan(plan: WritePlan): Promise<void> {
    const writes: Array<(batch: WriteBatch) => void> = [];

    for (const change of plan.faceChanges) {
      writes.push((batch) =>
        batch.update(this.db.collection('faces').doc(change.faceId), {
          personId: change.personId,
          // Always admin, including a detach: personId null with assignedBy
          // 'admin' is what stops stage 4 re-attaching the face later.
          assignedBy: 'admin',
        }),
      );
    }

    for (const [photoId, people] of plan.photoPeople) {
      writes.push((batch) =>
        batch.update(this.db.collection('photos').doc(photoId), { peopleIds: people }),
      );
    }

    if (plan.deletePersonId) {
      writes.push((batch) =>
        batch.delete(this.db.collection('people').doc(plan.deletePersonId!)),
      );
    }

    for (let i = 0; i < writes.length; i += PhotosService.BATCH_LIMIT) {
      const batch = this.db.batch();
      for (const write of writes.slice(i, i + PhotosService.BATCH_LIMIT)) {
        write(batch);
      }
      await batch.commit();
    }

    await this.refreshPhotoCounts(plan);
    this.invalidate();
  }

  /** Recompute photoCount for every person the plan touched. */
  private async refreshPhotoCounts(plan: WritePlan): Promise<void> {
    const affected = new Set<string>();
    for (const change of plan.faceChanges) {
      if (change.personId) affected.add(change.personId);
    }
    for (const people of plan.photoPeople.values()) {
      people.forEach((p) => affected.add(p));
    }
    if (plan.deletePersonId) affected.delete(plan.deletePersonId);
    if (affected.size === 0) return;

    const faces = await this.loadFaces();
    const photosPerPerson = new Map<string, Set<string>>();
    for (const face of faces) {
      if (!face.personId) continue;
      const set = photosPerPerson.get(face.personId) ?? new Set<string>();
      set.add(face.photoId);
      photosPerPerson.set(face.personId, set);
    }

    const ids = [...affected];
    for (let i = 0; i < ids.length; i += PhotosService.BATCH_LIMIT) {
      const batch = this.db.batch();
      for (const id of ids.slice(i, i + PhotosService.BATCH_LIMIT)) {
        batch.update(this.db.collection('people').doc(id), {
          photoCount: photosPerPerson.get(id)?.size ?? 0,
          updatedAt: new Date(),
        });
      }
      await batch.commit();
    }
  }

  async createPerson(name: string): Promise<PersonSummary> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('a person needs a name');

    const ref = this.db.collection('people').doc();
    await ref.set({
      name: trimmed,
      coverFacePath: null,
      photoCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    this.invalidate();

    return { id: ref.id, name: trimmed, coverUrl: null, photoCount: 0 };
  }

  async renamePerson(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('a person needs a name');

    await this.db.collection('people').doc(id).update({ name: trimmed, updatedAt: new Date() });
    this.invalidate();
  }

  async assignFace(faceId: string, personId: string | null): Promise<void> {
    await this.commitPlan(planAssign(await this.loadFaces(), faceId, personId));
  }

  async mergePeople(sourceId: string, targetId: string): Promise<void> {
    await this.commitPlan(planMerge(await this.loadFaces(), sourceId, targetId));
  }

  async addPersonToPhoto(photoId: string, personId: string): Promise<string> {
    const photo = await this.db.collection('photos').doc(photoId).get();
    if (!photo.exists) throw new Error(`unknown photo: ${photoId}`);

    const ref = this.db.collection('faces').doc();
    await ref.set({
      photoId,
      personId,
      assignedBy: 'admin',
      source: 'manual',
      bbox: null,
      cropPath: null,
      embedding: [],
      detScore: 0,
      createdAt: new Date(),
    });

    const faces = await this.loadFaces();
    await this.commitPlan({
      faceChanges: [{ faceId: ref.id, personId }],
      photoPeople: new Map([[photoId, [...new Set(
        faces.filter((f) => f.photoId === photoId && f.personId).map((f) => f.personId!),
      )]]]),
      deletePersonId: null,
    });

    return ref.id;
  }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm run test:api`
Expected: PASS, 22 tests across both emulator specs

- [ ] **Step 5: Commit**

```bash
git add server/src/photos
git commit -m "Add photo people mutations with the peopleIds invariant enforced"
```

---

### Task 6: Controller, module, and registration

**Files:**
- Create: `server/src/photos/photos.controller.ts`
- Create: `server/src/photos/photos.module.ts`
- Create: `server/src/photos/photos.controller.spec.ts`
- Modify: `server/src/app.module.ts`
- Modify: `server/src/firebase/firebase.service.ts` (add a bucket accessor if absent)

**Interfaces:**
- Consumes: every `PhotosService` method (Tasks 4, 5).
- Produces these routes, all `@UseGuards(AuthGuard)`:
  | Method | Path | Body | Returns |
  |---|---|---|---|
  | GET | `/photos` | — | `PhotoIndex` |
  | GET | `/photos/:id` | — | `PhotoDetail` |
  | POST | `/photos/people` | `{ name }` | `PersonSummary` |
  | PATCH | `/photos/people/:id` | `{ name }` | `{ success: true }` |
  | POST | `/photos/people/merge` | `{ sourceId, targetId }` | `{ success: true }` |
  | PATCH | `/photos/faces/:id` | `{ personId }` | `{ success: true }` |
  | POST | `/photos/:id/people` | `{ personId }` | `{ faceId }` |

- [ ] **Step 1: Write the failing test**

`server/src/photos/photos.controller.spec.ts`:

```typescript
import { NotFoundException } from '@nestjs/common';
import { PhotosController } from './photos.controller';

function stubService(overrides: Partial<Record<string, any>> = {}) {
  return {
    getIndex: jest.fn().mockResolvedValue({ version: 1, photos: [], people: [] }),
    getPhoto: jest.fn().mockResolvedValue({ id: 'p1', faces: [] }),
    createPerson: jest.fn().mockResolvedValue({ id: 'new', name: 'X', coverUrl: null, photoCount: 0 }),
    renamePerson: jest.fn().mockResolvedValue(undefined),
    assignFace: jest.fn().mockResolvedValue(undefined),
    mergePeople: jest.fn().mockResolvedValue(undefined),
    addPersonToPhoto: jest.fn().mockResolvedValue('face123'),
    ...overrides,
  } as any;
}

describe('PhotosController', () => {
  function fakeRes() {
    const headers: Record<string, string> = {};
    return {
      headers,
      statusCode: 200,
      setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
      status(code: number) { this.statusCode = code; return this; },
    } as any;
  }

  it('returns the index and stamps an ETag from its version', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index(undefined, res);

    expect(body).toEqual({ version: 1, photos: [], people: [] });
    expect(res.headers.etag).toBe('W/"photos-1"');
  });

  it('answers 304 when the client already has that version', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-1"', res);

    expect(body).toBeUndefined();
    expect(res.statusCode).toBe(304);
    expect(service.getIndex).toHaveBeenCalled();
  });

  it('re-sends the body when the version has moved on', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-0"', res);

    expect(body).not.toBeUndefined();
    expect(res.statusCode).toBe(200);
  });

  it('404s for a photo that does not exist', async () => {
    const service = stubService({ getPhoto: jest.fn().mockResolvedValue(null) });
    await expect(new PhotosController(service).photo('gone')).rejects.toThrow(NotFoundException);
  });

  it('passes a rename through', async () => {
    const service = stubService();
    await new PhotosController(service).rename('alice', { name: 'Tia Alice' });
    expect(service.renamePerson).toHaveBeenCalledWith('alice', 'Tia Alice');
  });

  it('passes a detach through as a null personId', async () => {
    const service = stubService();
    await new PhotosController(service).assign('f1', { personId: null });
    expect(service.assignFace).toHaveBeenCalledWith('f1', null);
  });

  it('passes a merge through', async () => {
    const service = stubService();
    await new PhotosController(service).merge({ sourceId: 'bob', targetId: 'alice' });
    expect(service.mergePeople).toHaveBeenCalledWith('bob', 'alice');
  });

  it('returns the new face id when adding a person to a photo', async () => {
    const service = stubService();
    expect(await new PhotosController(service).addPerson('p1', { personId: 'bob' })).toEqual({
      faceId: 'face123',
    });
  });

  it('turns a service error into a 400 rather than a 500', async () => {
    const service = stubService({
      mergePeople: jest.fn().mockRejectedValue(new Error('cannot merge a person into themselves')),
    });
    await expect(
      new PhotosController(service).merge({ sourceId: 'a', targetId: 'a' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd server && npx jest src/photos/photos.controller.spec.ts`
Expected: FAIL — `Cannot find module './photos.controller'`

- [ ] **Step 3: Write the controller**

`server/src/photos/photos.controller.ts`:

```typescript
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';

import { AuthGuard } from '../auth/auth.guard';
import { PhotosService } from './photos.service';
import { PersonSummary, PhotoDetail, PhotoIndex } from './photos.types';

/** Invalid input reaches us as a thrown Error; surface it as 400, not 500. */
async function asBadRequest<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : 'invalid request',
    );
  }
}

@Controller('photos')
@UseGuards(AuthGuard)
export class PhotosController {
  constructor(private readonly photos: PhotosService) {}

  @Get()
  async index(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PhotoIndex | undefined> {
    const index = await this.photos.getIndex();
    const etag = `W/"photos-${index.version}"`;

    // The index is ~520KB. A signed URL lives twice as long as the cache that
    // produced it, so anything a client still has cached is still valid.
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return index;
  }

  @Post('people')
  createPerson(@Body() body: { name?: string }): Promise<PersonSummary> {
    return asBadRequest(() => this.photos.createPerson(body?.name ?? ''));
  }

  @Post('people/merge')
  async merge(@Body() body: { sourceId?: string; targetId?: string }) {
    await asBadRequest(() =>
      this.photos.mergePeople(body?.sourceId ?? '', body?.targetId ?? ''),
    );
    return { success: true };
  }

  @Patch('people/:id')
  async rename(@Param('id') id: string, @Body() body: { name?: string }) {
    await asBadRequest(() => this.photos.renamePerson(id, body?.name ?? ''));
    return { success: true };
  }

  @Patch('faces/:id')
  async assign(@Param('id') id: string, @Body() body: { personId?: string | null }) {
    await asBadRequest(() => this.photos.assignFace(id, body?.personId ?? null));
    return { success: true };
  }

  @Post(':id/people')
  async addPerson(@Param('id') id: string, @Body() body: { personId?: string }) {
    const faceId = await asBadRequest(() =>
      this.photos.addPersonToPhoto(id, body?.personId ?? ''),
    );
    return { faceId };
  }

  // Declared last: a bare ':id' would otherwise swallow 'people' and 'faces'.
  @Get(':id')
  async photo(@Param('id') id: string): Promise<PhotoDetail> {
    const detail = await this.photos.getPhoto(id);
    if (!detail) throw new NotFoundException(`no photo ${id}`);
    return detail;
  }
}
```

Route order matters here: Nest matches in declaration order, so `GET :id` must come after the literal `people` and `faces` routes or it will capture them.

- [ ] **Step 4: Write the module and register it**

`server/src/photos/photos.module.ts`:

```typescript
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { FirebaseModule } from '../firebase/firebase.module';
import { FirebaseService } from '../firebase/firebase.service';
import { PhotosController } from './photos.controller';
import { PhotosService } from './photos.service';

@Module({
  imports: [FirebaseModule, AuthModule],
  controllers: [PhotosController],
  providers: [
    {
      provide: PhotosService,
      useFactory: (firebase: FirebaseService) =>
        new PhotosService(firebase.getFirestore() as any, firebase.getStorage().bucket() as any),
      inject: [FirebaseService],
    },
  ],
})
export class PhotosModule {}
```

In `server/src/app.module.ts`, add `PhotosModule` to `imports` (not to `controllers` — the module brings its own controller):

```typescript
import { PhotosModule } from './photos/photos.module';
// ...
  imports: [FirebaseModule, ConfigModule, AuthModule, EmailModule, PaymentModule, PhotosModule],
```

- [ ] **Step 5: Run the tests**

Run: `cd server && npm test`
Expected: PASS — cache, urls, people, and controller specs

Run: `cd server && npm run build`
Expected: compiles with no TypeScript errors

- [ ] **Step 6: Verify the routes are mapped**

Run the server locally against the emulator:

```bash
cd server && NODE_ENV=development npm run start:dev
```

Expected in the log: `Mapped {/photos, GET}`, `Mapped {/photos/people, POST}`, `Mapped {/photos/people/merge, POST}`, `Mapped {/photos/people/:id, PATCH}`, `Mapped {/photos/faces/:id, PATCH}`, `Mapped {/photos/:id/people, POST}`, `Mapped {/photos/:id, GET}`.

Then confirm the guard is active:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8080/photos
```

Expected: `401`. Stop the server afterwards.

- [ ] **Step 7: Commit**

```bash
git add server/src
git commit -m "Add photos controller and module behind the admin guard"
```

---

### Task 7: Signing key for Cloud Run

Signed URLs need a private key. Under Application Default Credentials the SDK falls back to the IAM `signBlob` API — one network round trip per URL — and the index signs about 1,700 of them, so the request would time out. This task gives Cloud Run a key and proves signing works before the frontend depends on it.

**Files:**
- Modify: `server/src/firebase/firebase.service.ts` (load the key when present)
- Modify: `deploy.sh` (mount the secret)
- Modify: `server/.env.example` (document the variable)

- [ ] **Step 1: Create the secret (manual, one time)**

```bash
gcloud secrets create photos-signer-key \
  --project casamento-mari-joao --replication-policy=automatic

gcloud secrets versions add photos-signer-key \
  --project casamento-mari-joao --data-file=$HOME/.secrets/photos-sa.json

SA=$(gcloud run services describe wedding-api --project casamento-mari-joao \
  --region us-central1 --format='value(spec.template.spec.serviceAccountName)')
echo "Cloud Run runs as: ${SA:-the default compute service account}"

gcloud secrets add-iam-policy-binding photos-signer-key \
  --project casamento-mari-joao \
  --member="serviceAccount:${SA:-546661391082-compute@developer.gserviceaccount.com}" \
  --role=roles/secretmanager.secretAccessor
```

Also grant that runtime account read access to the photos bucket, since it will serve the images:

```bash
gsutil iam ch \
  "serviceAccount:${SA:-546661391082-compute@developer.gserviceaccount.com}:objectViewer" \
  gs://photos-mari-joao
```

- [ ] **Step 2: Load the key in FirebaseService**

In `server/src/firebase/firebase.service.ts`, in the production branch of `onModuleInit`, replace the `admin.initializeApp({ projectId, storageBucket })` call with a version that uses the mounted key when it is present:

```typescript
          const signerKeyPath = process.env.PHOTOS_SIGNER_KEY_PATH;
          const initOptions: admin.AppOptions = {
            projectId: projectId,
            storageBucket:
              process.env.FIREBASE_STORAGE_BUCKET || `${projectId}.appspot.com`,
          };

          if (signerKeyPath && require('fs').existsSync(signerKeyPath)) {
            // A key is required for signed URLs: without one, getSignedUrl
            // falls back to the IAM signBlob API and makes a network call per
            // URL, which cannot serve an index of ~1700 images.
            initOptions.credential = admin.credential.cert(signerKeyPath);
            console.log(`🔑 Using signer key from ${signerKeyPath}`);
          } else {
            console.warn(
              '⚠️  PHOTOS_SIGNER_KEY_PATH not set or missing — signed photo URLs will be unavailable',
            );
          }

          admin.initializeApp(initOptions);
```

Add to `server/.env.example`:

```
# Path to the service-account JSON used to sign photo URLs. On Cloud Run this
# is a mounted Secret Manager secret. Without it, signed URLs fall back to the
# IAM signBlob API, which makes one network call per URL and cannot serve the
# photo index.
# PHOTOS_SIGNER_KEY_PATH=/secrets/photos-signer/key.json
```

- [ ] **Step 3: Mount the secret in the deploy script**

In `deploy.sh`, find the `gcloud run deploy` invocation and add these two flags:

```bash
  --set-secrets=/secrets/photos-signer/key.json=photos-signer-key:latest \
  --set-env-vars=PHOTOS_SIGNER_KEY_PATH=/secrets/photos-signer/key.json \
```

If the existing command already passes `--set-env-vars`, merge the new variable into that single flag rather than passing it twice — Cloud Run rejects duplicates.

- [ ] **Step 4: Verify signing works locally before deploying**

```bash
cd server
GOOGLE_APPLICATION_CREDENTIALS=$HOME/.secrets/photos-sa.json node -e "
const admin = require('firebase-admin');
admin.initializeApp({
  projectId: 'casamento-mari-joao',
  storageBucket: 'photos-mari-joao',
  credential: admin.credential.cert(process.env.GOOGLE_APPLICATION_CREDENTIALS),
});
const t0 = Date.now();
Promise.all(Array.from({length: 200}, (_, i) =>
  admin.storage().bucket().file('photos/x/thumb.jpg').getSignedUrl({
    version: 'v4', action: 'read', expires: Date.now() + 3600e3,
  })
)).then(() => console.log('200 signatures in', Date.now() - t0, 'ms'));
"
```

Expected: well under 1000ms total. If it takes tens of seconds, the key is not being used and the SDK is calling IAM per URL — stop and fix that before deploying, because the index will time out in production.

- [ ] **Step 5: Deploy and verify against production**

```bash
npm run deploy:server
```

Then, with `HASH` set to `sha256(ADMIN_USER + ADMIN_PASSWORD)`:

```bash
URL=$(gcloud run services list --project casamento-mari-joao --format='value(status.url)' | head -1)
curl -s -o /dev/null -w "no auth: %{http_code}\n" "$URL/photos"
curl -s -H "X-Auth-Hash: $HASH" -o /tmp/index.json -w "with auth: %{http_code} in %{time_total}s\n" "$URL/photos"
python3 -c "
import json; d=json.load(open('/tmp/index.json'))
print(len(d['photos']), 'photos,', len(d['people']), 'people')
assert 'embedding' not in json.dumps(d) and 'centroid' not in json.dumps(d)
print('no biometric data in the response')
print('sample thumb:', d['photos'][0]['thumbUrl'][:80])
"
```

Expected: `401` without auth; `200` with auth in under ~5s; 1734 photos and 444 people; no embeddings. Open the sample thumbnail URL in a browser to confirm it renders.

- [ ] **Step 6: Commit**

```bash
git add server deploy.sh
git commit -m "Give Cloud Run a signing key for photo URLs"
```

---

## Phase Complete

The API serves the catalog and accepts corrections. Phase 3 builds the page against it: a grid of `thumbUrl`, a filter over `people`, a lightbox on `GET /photos/:id`, and the mutation endpoints wired to the editing controls.
