import { Firestore, Query } from '@google-cloud/firestore';
import { PhotosService } from './photos.service';

const PROJECT = 'demo-test';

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

    service = new PhotosService(() => db, () => fakeBucket());
  });

  afterAll(async () => db.terminate());

  it('signs the large rendition as a download', async () => {
    const index = await service.getIndex();

    expect(index.photos[0].largeUrl).toContain('photos/p1/large.jpg');
    expect(index.photos[0].largeUrl).toContain('attachment');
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

  it('carries each photo\'s file sizes from the bucket listing', async () => {
    const listing = new PhotosService(() => db, () => ({
      ...fakeBucket(),
      getFiles: async () => [[
        { name: 'photos/p1/original.jpg', metadata: { size: '15000000' } },
        // The raw item shape a `fields` listing returns.
        { name: 'photos/p1/large.jpg', size: '250000' },
      ]] as any,
    }));

    const [photo] = (await listing.getIndex()).photos;
    expect(photo).toMatchObject({ originalBytes: 15000000, largeBytes: 250000 });
  });

  it('leaves sizes out when the bucket cannot be listed', async () => {
    const failing = new PhotosService(() => db, () => ({
      ...fakeBucket(),
      getFiles: async () => { throw new Error('denied'); },
    }));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const [photo] = (await failing.getIndex()).photos;
    expect(photo).toMatchObject({ originalBytes: null, largeBytes: null });
  });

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

  it('requests field-masked reads for faces and people, never full documents', async () => {
    const selectSpy = jest.spyOn(Query.prototype, 'select');
    const getAllSpy = jest.spyOn(Firestore.prototype, 'getAll');

    await service.getPhoto('p1');

    const faceSelectCall = selectSpy.mock.calls.find((args) => args.includes('personId'));
    expect(faceSelectCall).toEqual(['personId', 'cropPath', 'bbox', 'source']);
    expect(faceSelectCall).not.toContain('embedding');

    // `doc.get()` also delegates to `firestore.getAll()` internally (with no
    // ReadOptions), so find the call this service made explicitly for the
    // person lookup rather than assuming call count or position.
    const personGetAllCall = getAllSpy.mock.calls.find(
      (args) => typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null && 'fieldMask' in (args[args.length - 1] as object),
    );
    expect(personGetAllCall).toBeDefined();
    expect(personGetAllCall![personGetAllCall!.length - 1]).toEqual({ fieldMask: ['name'] });

    selectSpy.mockRestore();
    getAllSpy.mockRestore();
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
