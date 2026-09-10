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

  it('keeps photoCount in step with the faces after a merge', async () => {
    await service.mergePeople('bob', 'alice');

    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(2);
  });

  it('recounts photoCount for the person who lost a face', async () => {
    await service.assignFace('f1', null);

    expect((await db.collection('people').doc('alice').get()).data()!.photoCount).toBe(0);
  });

  it('invalidates the cached index on every write', async () => {
    const before = await service.getIndex();
    await service.renamePerson('alice', 'Changed');
    const after = await service.getIndex();

    expect(before.people.find((p) => p.id === 'alice')!.name).toBe('Alice');
    expect(after.people.find((p) => p.id === 'alice')!.name).toBe('Changed');
  });
});
