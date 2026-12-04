import { StoredFace } from './photos.types';
import {
  applyChanges,
  isNamed,
  photoPeopleFromFaces,
  planAssign,
  planFaceChanges,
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

describe('planFaceChanges', () => {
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
