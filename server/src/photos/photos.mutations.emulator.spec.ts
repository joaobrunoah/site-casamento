import { Firestore } from '@google-cloud/firestore';
import { unzipSync } from 'fflate';
import { PassThrough, Readable } from 'stream';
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

    service = new PhotosService(() => db, () => fakeBucket());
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

  it('refuses to assign a face to a person who does not exist, writing nothing', async () => {
    // The person update at the end of a commit would throw on a missing
    // document — after the face and photo writes had already landed. The
    // admin would see a 400 over a write that actually happened.
    await expect(service.assignFace('f1', 'ghost')).rejects.toThrow(/person/i);

    const face = (await db.collection('faces').doc('f1').get()).data()!;
    expect(face.personId).toBe('alice');
    expect(face.assignedBy).toBe('cluster');
    expect(await photoPeople(db, 'ph1')).toEqual(['alice']);
  });

  it('refuses to add a person who does not exist to a photo', async () => {
    await expect(service.addPersonToPhoto('ph1', 'ghost')).rejects.toThrow(/person/i);

    expect(await photoPeople(db, 'ph1')).toEqual(['alice']);
  });

  it('refuses to merge into a person who does not exist', async () => {
    await expect(service.mergePeople('bob', 'ghost')).rejects.toThrow(/person/i);

    expect((await db.collection('faces').doc('f2').get()).data()!.personId).toBe('bob');
    expect((await db.collection('people').doc('bob').get()).exists).toBe(true);
  });

  it('gives a person created through the API a cover once a face is assigned', async () => {
    // createPerson writes coverFacePath: null and the offline clusterer only
    // ever sets a cover at creation, so without this the chip stays faceless
    // however many faces are assigned.
    const person = await service.createPerson('Vovó Lúcia');
    expect((await db.collection('people').doc(person.id).get()).data()!.coverFacePath)
      .toBeNull();

    await service.assignFace('f1', person.id);

    expect((await db.collection('people').doc(person.id).get()).data()!.coverFacePath)
      .toBe('c1');
    expect((await service.getIndex()).people.find((p) => p.id === person.id)!.coverUrl)
      .toContain('c1');
  });

  it('repoints a cover at a face the person still owns', async () => {
    await db.collection('people').doc('alice').update({ coverFacePath: 'c1' });
    await db.collection('faces').doc('f3').set({
      photoId: 'ph1', personId: 'alice', assignedBy: 'cluster', source: 'detected',
      cropPath: 'c3', bbox: null, embedding: [0.3],
    });

    await service.assignFace('f1', null);

    expect((await db.collection('people').doc('alice').get()).data()!.coverFacePath)
      .toBe('c3');
  });

  it('leaves a cover alone while it still belongs to the person', async () => {
    await db.collection('people').doc('alice').update({ coverFacePath: 'c1' });
    await db.collection('faces').doc('f3').set({
      photoId: 'ph2', personId: null, assignedBy: 'cluster', source: 'detected',
      cropPath: 'c3', bbox: null, embedding: [0.3],
    });

    await service.assignFace('f3', 'alice');

    expect((await db.collection('people').doc('alice').get()).data()!.coverFacePath)
      .toBe('c1');
  });

  it('keeps photoCount in step with the faces after a merge', async () => {
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(2);
  });

  it('recounts photoCount for the person who lost a face', async () => {
    await service.assignFace('f1', null);

    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(0);
  });

  it('leaves a merge that fails part way through consistent and re-runnable', async () => {
    // 61 bob photos, one face each, is 122 writes plus the delete: three more
    // than one batch. Failing the second batch used to leave every face moved
    // and 20-odd photos still naming bob — an invariant break the API could
    // not repair, since the retry found no faces left to merge.
    await Promise.all(
      Array.from({ length: 60 }, async (_, i) => {
        await db.collection('photos').doc(`m${i}`).set({
          fileName: `m${i}.jpg`,
          paths: { original: 'o', large: 'l', thumb: 't' },
          width: 1, height: 1, takenAt: null, peopleIds: ['bob'], faceCount: 1,
        });
        await db.collection('faces').doc(`mf${i}`).set({
          photoId: `m${i}`, personId: 'bob', assignedBy: 'cluster', source: 'detected',
          cropPath: `mc${i}`, bbox: null, embedding: [0.1],
        });
      }),
    );

    let batches = 0;
    const realBatch = db.batch.bind(db);
    const spy = jest.spyOn(db, 'batch').mockImplementation(() => {
      const batch = realBatch();
      batches += 1;
      if (batches === 2) {
        (batch as any).commit = async () => {
          throw new Error('deadline exceeded on batch 2');
        };
      }
      return batch;
    });

    try {
      await expect(service.mergePeople('bob', 'alice')).rejects.toThrow(/batch 2/);
    } finally {
      spy.mockRestore();
    }

    // Whatever committed must still satisfy the invariant: a photo's peopleIds
    // is exactly the set of people its faces point at.
    const faceSnap = await db.collection('faces').get();
    const expected = new Map<string, Set<string>>();
    for (const doc of faceSnap.docs) {
      const face = doc.data();
      const set = expected.get(face.photoId) ?? new Set<string>();
      if (face.personId) set.add(face.personId);
      expected.set(face.photoId, set);
    }
    const photoSnap = await db.collection('photos').get();
    for (const doc of photoSnap.docs) {
      expect(new Set(doc.data().peopleIds ?? [])).toEqual(expected.get(doc.id) ?? new Set());
    }

    // And the operation can simply be repeated to finish the job.
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('people').doc('bob').get()).exists).toBe(false);
    const after = await db.collection('faces').where('personId', '==', 'bob').get();
    expect(after.empty).toBe(true);
  });

  it('invalidates the cached index on every write', async () => {
    const before = await service.getIndex();
    await service.renamePerson('alice', 'Changed');
    const after = await service.getIndex();

    expect(before.people.find((p) => p.id === 'alice')!.name).toBe('Alice');
    expect(after.people.find((p) => p.id === 'alice')!.name).toBe('Changed');
  });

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

  it('sets a person\'s cover to one of their faces', async () => {
    await db.collection('faces').doc('f5').set({
      photoId: 'ph1', personId: 'alice', assignedBy: 'admin', source: 'detected',
      cropPath: 'c5', bbox: null, embedding: [0.1],
    });
    await service.getIndex();

    await service.setCover('alice', 'f5');

    expect((await db.collection('people').doc('alice').get()).data()!.coverFacePath).toBe('c5');
    expect((await service.getIndex()).people.find((p) => p.id === 'alice')!.coverUrl).toBe('https://signed.example/c5');
  });

  it('refuses a cover face that belongs to someone else', async () => {
    await expect(service.setCover('alice', 'f2')).rejects.toThrow(/not one of this person's faces/);
    await expect(service.setCover('alice', 'ghost')).rejects.toThrow(/not one of this person's faces/);
  });

  it('lists the originals asked for, skipping unknown ids and de-duplicating names', async () => {
    await db.collection('photos').doc('ph3').set({
      fileName: 'ph1.JPG', paths: { original: 'o3', large: 'l', thumb: 't' },
      width: 1, height: 1, takenAt: null, peopleIds: [], faceCount: 0,
    });
    await db.collection('photos').doc('ph1').update({ 'paths.original': 'o1' });

    const files = await service.zipFiles(['ph1', 'ghost', 'ph3', 'ph1'], 'original');

    expect(files).toEqual([
      { id: 'ph1', fileName: 'ph1.jpg', path: 'o1' },
      { id: 'ph3', fileName: 'ph1 (2).JPG', path: 'o3' },
    ]);
  });

  it('lists the light versions, always named .jpg', async () => {
    await db.collection('photos').doc('ph3').set({
      fileName: 'IMG_7.HEIC', paths: { original: 'o3', large: 'l3', thumb: 't' },
      width: 1, height: 1, takenAt: null, peopleIds: [], faceCount: 0,
    });

    expect(await service.zipFiles(['ph3'], 'leve')).toEqual([{ id: 'ph3', fileName: 'IMG_7.jpg', path: 'l3' }]);
  });

  it('refuses too many photos in one zip', async () => {
    const ids = Array.from({ length: PhotosService.MAX_ZIP.original + 1 }, (_, i) => `x${i}`);
    await expect(service.zipFiles(ids, 'original')).rejects.toThrow(/at most 200/);
  });

  it('streams the originals into a zip', async () => {
    const contents: Record<string, Buffer> = { o1: Buffer.alloc(3000, 1), o3: Buffer.alloc(10, 3) };
    const reading = new PhotosService(() => db, () => ({
      file: (path: string) => ({
        getSignedUrl: async (): Promise<[string]> => [`https://signed.example/${path}`],
        createReadStream: () => Readable.from([contents[path]]),
      }),
    }));
    const chunks: Buffer[] = [];
    const out = new PassThrough();
    out.on('data', (c: Buffer) => chunks.push(c));

    await reading.writeZip(
      [{ id: 'ph1', fileName: 'a.jpg', path: 'o1' }, { id: 'ph3', fileName: 'b.jpg', path: 'o3' }],
      out,
    );

    const entries = unzipSync(new Uint8Array(Buffer.concat(chunks)));
    expect(Object.keys(entries)).toEqual(['a.jpg', 'b.jpg']);
    expect(Buffer.from(entries['a.jpg']).equals(contents.o1)).toBe(true);
  });

  it('hides and unhides a person', async () => {
    await service.setHidden('alice', true);
    expect((await db.collection('people').doc('alice').get()).data()!.hidden).toBe(true);
    expect((await service.getIndex()).people.find((p) => p.id === 'alice')!.hidden).toBe(true);

    await service.setHidden('alice', false);
    expect((await db.collection('people').doc('alice').get()).data()!.hidden).toBe(false);
  });
});
