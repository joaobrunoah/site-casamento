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

    const faceSnap = await this.db
      .collection('faces')
      .where('photoId', '==', id)
      .select('personId', 'cropPath', 'bbox', 'source')
      .get();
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
      ? await this.db.getAll(
          ...personIds.map((p) => this.db.collection('people').doc(p)),
          { fieldMask: ['name'] },
        )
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
