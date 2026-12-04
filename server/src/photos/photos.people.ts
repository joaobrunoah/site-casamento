import { StoredFace } from './photos.types';

export interface FaceChange {
  faceId: string;
  personId: string | null;
  dismissed?: boolean;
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

/** The clusterer names new people "Pessoa N"; anything else was named by a human. */
const PROVISIONAL_NAME = /^Pessoa \d+$/;

export function isNamed(name: string): boolean {
  return !PROVISIONAL_NAME.test(name.trim());
}
