import { Test } from '@nestjs/testing';

import { FirebaseService } from '../firebase/firebase.service';
import { PhotosModule } from './photos.module';
import { PhotosService } from './photos.service';

/** A Firestore whose collections are all empty — enough to run buildIndex. */
function emptyDb() {
  return {
    collection: () => ({ select: () => ({ get: async () => ({ docs: [] }) }) }),
  } as any;
}

function fakeFirebase(bucketNames: string[]) {
  return {
    getFirestore: () => emptyDb(),
    getStorage: () => ({
      bucket: (name?: string) => {
        bucketNames.push(name ?? '<default>');
        return {
          file: () => ({ getSignedUrl: async () => ['https://signed'] }),
        };
      },
    }),
  } as unknown as FirebaseService;
}

async function serviceWith(firebase: FirebaseService): Promise<PhotosService> {
  const moduleRef = await Test.createTestingModule({ imports: [PhotosModule] })
    .overrideProvider(FirebaseService)
    .useValue(firebase)
    .compile();

  return moduleRef.get(PhotosService);
}

describe('PhotosModule', () => {
  const original = process.env.PHOTOS_BUCKET;

  afterEach(() => {
    if (original === undefined) delete process.env.PHOTOS_BUCKET;
    else process.env.PHOTOS_BUCKET = original;
  });

  it('signs against PHOTOS_BUCKET, not the app default', async () => {
    // The default bucket is the gifts bucket. The photo objects are not in it,
    // and getSignedUrl signs a path without checking it exists, so signing
    // there would return 200 with an index full of dead links.
    process.env.PHOTOS_BUCKET = 'photos-mari-joao';
    const names: string[] = [];

    await (await serviceWith(fakeFirebase(names))).getIndex();

    // Every lookup, however many the index build makes, names that bucket.
    expect(names.length).toBeGreaterThan(0);
    expect(Array.from(new Set(names))).toEqual(['photos-mari-joao']);
  });

  it('refuses to serve at all when PHOTOS_BUCKET is unset', async () => {
    delete process.env.PHOTOS_BUCKET;

    const service = await serviceWith(fakeFirebase([]));

    await expect(service.getIndex()).rejects.toThrow(/PHOTOS_BUCKET/);
  });

  it('touches Firebase only on first use, never at provider construction', async () => {
    // Resolving Firebase eagerly in the factory once took the entire
    // application down — /health included — because FirebaseService is not
    // initialised until onModuleInit, after every provider is constructed.
    delete process.env.PHOTOS_BUCKET;
    const exploding = {
      getFirestore: () => {
        throw new Error('Firebase Admin not initialized.');
      },
      getStorage: () => {
        throw new Error('Firebase Admin not initialized.');
      },
    } as unknown as FirebaseService;

    await expect(serviceWith(exploding)).resolves.toBeInstanceOf(PhotosService);
  });
});
