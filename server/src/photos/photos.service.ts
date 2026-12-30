import archiver from 'archiver';
import { randomBytes } from 'crypto';
import { Readable, Writable } from 'stream';
import type { DocumentReference, Firestore, WriteBatch } from '@google-cloud/firestore';

import { TtlCache } from './photos.cache';
import {
  INDEX_CACHE_TTL_MS,
  SIGNED_URL_TTL_MS,
  SigningBucket,
  signedUrl,
  signedUrls,
} from './photos.urls';
import {
  AdminFace,
  FaceDetail,
  OriginalFile,
  ZipQuality,
  PersonSummary,
  PhotoDetail,
  PhotoIndex,
  PhotoIndexEntry,
  StoredFace,
} from './photos.types';
import { FaceChange, WritePlan, isNamed, planAssign, planFaceChanges, planMerge } from './photos.people';

/**
 * A Firestore Timestamp is recognised by shape, not by `instanceof`. A second
 * copy of @google-cloud/firestore anywhere in the tree would make the class
 * check silently false, and every photo would lose its takenAt — no error, no
 * failing test, just a broken chronological sort.
 */
function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const stamped = value as { toDate?: () => Date };
  if (typeof stamped.toDate === 'function') return stamped.toDate().toISOString();
  return null;
}

/** Undated photos sort last, then by filename, matching the spec. */
function byTakenAt(a: PhotoIndexEntry & { fileName: string }, b: PhotoIndexEntry & { fileName: string }): number {
  if (a.takenAt && b.takenAt) return a.takenAt.localeCompare(b.takenAt);
  if (a.takenAt) return -1;
  if (b.takenAt) return 1;
  return a.fileName.localeCompare(b.fileName);
}

/** "a.jpg", "a.jpg" -> "a.jpg", "a (2).jpg". Comparison ignores case, as zips on Windows and macOS do. */
function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

export class PhotosService {
  /** Cache versions restart at 0 in every process; the id keeps a new
   *  instance's ETags from matching a browser's copy from an older one. */
  readonly instanceId = randomBytes(6).toString('hex');
  private readonly index: TtlCache<PhotoIndex>;

  constructor(
    private readonly dbRef: () => Firestore,
    private readonly bucketRef: () => SigningBucket,
  ) {
    this.index = new TtlCache(INDEX_CACHE_TTL_MS, () => this.buildIndex());
  }

  /** Resolved on first use: FirebaseService is not initialised until onModuleInit,
   *  which Nest runs after every provider has been constructed. */
  private get db(): Firestore {
    return this.dbRef();
  }

  private get bucket(): SigningBucket {
    return this.bucketRef();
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
      .select('photoId', 'personId', 'assignedBy', 'source', 'cropPath', 'bbox', 'dismissed')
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
        dismissed: data.dismissed === true,
      };
    });
  }

  /**
   * Every object's size, from one paginated listing of the bucket (~11k
   * objects, a dozen pages). Only feeds the download-size estimate, so a
   * failure leaves the sizes out rather than failing the whole index.
   */
  private async objectSizes(): Promise<Map<string, number>> {
    if (!this.bucket.getFiles) return new Map();
    try {
      const [files] = await this.bucket.getFiles({ autoPaginate: true, fields: 'items(name,size),nextPageToken' });
      return new Map(files.map((f) => [f.name, Number(f.size ?? f.metadata?.size) || 0]));
    } catch (error) {
      console.warn('photos: could not list object sizes', error);
      return new Map();
    }
  }

  private async buildIndex(): Promise<PhotoIndex> {
    const [photoSnap, peopleSnap] = await Promise.all([
      this.db
        .collection('photos')
        .select('fileName', 'paths', 'width', 'height', 'takenAt', 'peopleIds')
        .get(),
      this.db.collection('people').select('name', 'coverFacePath', 'photoCount', 'hidden').get(),
    ]);

    const rows = photoSnap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        fileName: data.fileName ?? '',
        thumbPath: data.paths?.thumb ?? '',
        largePath: data.paths?.large ?? '',
        originalPath: data.paths?.original ?? '',
        width: data.width ?? 0,
        height: data.height ?? 0,
        takenAt: toIso(data.takenAt),
        peopleIds: (data.peopleIds ?? []) as string[],
      };
    });

    const [thumbUrls, sizes] = await Promise.all([
      signedUrls(this.bucket, rows.map((r) => r.thumbPath)),
      this.objectSizes(),
    ]);

    const largeUrls = await Promise.all(
      rows.map((r) =>
        signedUrl(this.bucket, r.largePath, SIGNED_URL_TTL_MS, {
          responseDisposition: `attachment; filename="${r.id}.jpg"`,
        }),
      ),
    );

    const photos: PhotoIndexEntry[] = rows
      .map((row, i) => ({
        id: row.id,
        fileName: row.fileName,
        thumbUrl: thumbUrls[i],
        largeUrl: largeUrls[i],
        width: row.width,
        height: row.height,
        takenAt: row.takenAt,
        peopleIds: row.peopleIds,
        originalBytes: sizes.get(row.originalPath) ?? null,
        largeBytes: sizes.get(row.largePath) ?? null,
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
        hidden: data.hidden === true,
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
        hidden: p.hidden,
        named: isNamed(p.name),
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

  /**
   * Phase 1 hit "Transaction too big" at 450 writes against documents holding
   * a 512-element array; people documents carry exactly that.
   */
  private static readonly BATCH_LIMIT = 100;

  private async commitPlan(
    plan: WritePlan,
    before: StoredFace[],
    create?: { ref: DocumentReference; data: Record<string, unknown> },
  ): Promise<void> {
    const writes: Array<(batch: WriteBatch) => void> = [];

    const faceWrite = (change: FaceChange) => (batch: WriteBatch) =>
      batch.update(this.db.collection('faces').doc(change.faceId), {
        personId: change.personId,
        // Always admin, including a detach: personId null with assignedBy
        // 'admin' is what stops stage 4 re-attaching the face later.
        assignedBy: 'admin',
        ...(change.dismissed === undefined ? {} : { dismissed: change.dismissed }),
      });

    if (create) {
      writes.push((batch) => batch.set(create.ref, create.data));
    }

    // Ordered photo by photo — each photo's face updates immediately followed
    // by that photo's peopleIds — so a failure part way through a merge (484
    // faces is ten batches) leaves a consistent prefix and an untouched
    // suffix. Flat "all faces, then all photos" order could move every face
    // and rewrite no photo, breaking the invariant with no way back: the
    // retry would find the faces already moved and refuse.
    const photoOfFace = new Map(before.map((f) => [f.id, f.photoId]));
    const changesByPhoto = new Map<string, FaceChange[]>();
    for (const change of plan.faceChanges) {
      const photoId = photoOfFace.get(change.faceId);
      if (photoId === undefined) continue;
      const list = changesByPhoto.get(photoId) ?? [];
      list.push(change);
      changesByPhoto.set(photoId, list);
    }

    for (const [photoId, people] of plan.photoPeople) {
      for (const change of changesByPhoto.get(photoId) ?? []) {
        writes.push(faceWrite(change));
      }
      changesByPhoto.delete(photoId);
      writes.push((batch) =>
        batch.update(this.db.collection('photos').doc(photoId), { peopleIds: people }),
      );
    }

    // A face change whose photo the plan did not list would otherwise be
    // dropped; the planners always list it, but losing a write here is worse
    // than an unreachable loop.
    for (const changes of changesByPhoto.values()) {
      changes.forEach((change) => writes.push(faceWrite(change)));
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

    try {
      await this.refreshPhotoCounts(plan, before);
    } finally {
      // The writes above are already live. Failing to invalidate here would
      // report a 400 to the admin while serving the pre-write index for the
      // rest of the hour.
      this.invalidate();
    }
  }

  /** Field-masked so a person's 512-float centroid is never pulled. */
  private async assertPersonExists(personId: string): Promise<void> {
    const [doc] = await this.db.getAll(this.db.collection('people').doc(personId), {
      fieldMask: ['name'],
    });
    if (!doc.exists) throw new Error(`unknown person: ${personId}`);
  }

  /**
   * Recompute photoCount, and repair coverFacePath, for every person the plan
   * touched.
   *
   * The offline clusterer only ever sets a cover when it creates a person, so
   * nothing else would: a person created through the API would stay faceless
   * however many faces were assigned to them, and detaching a person's cover
   * face would leave the chip showing a crop they no longer own.
   */
  private async refreshPhotoCounts(plan: WritePlan, before: StoredFace[]): Promise<void> {
    const affected = new Set<string>();
    const priorOwner = new Map(before.map((f) => [f.id, f.personId]));
    for (const change of plan.faceChanges) {
      if (change.personId) affected.add(change.personId);
      const prior = priorOwner.get(change.faceId);
      // The person who just lost this face also needs recounting — they may
      // now be at zero, and nothing else in the plan mentions them.
      if (prior) affected.add(prior);
    }
    for (const people of plan.photoPeople.values()) {
      people.forEach((p) => affected.add(p));
    }
    if (plan.deletePersonId) affected.delete(plan.deletePersonId);
    if (affected.size === 0) return;

    const faces = await this.loadFaces();
    const photosPerPerson = new Map<string, Set<string>>();
    const cropsPerPerson = new Map<string, string[]>();
    for (const face of faces) {
      if (!face.personId) continue;
      const set = photosPerPerson.get(face.personId) ?? new Set<string>();
      set.add(face.photoId);
      photosPerPerson.set(face.personId, set);
      if (face.cropPath) {
        const crops = cropsPerPerson.get(face.personId) ?? [];
        crops.push(face.cropPath);
        cropsPerPerson.set(face.personId, crops);
      }
    }

    const ids = [...affected];
    for (let i = 0; i < ids.length; i += PhotosService.BATCH_LIMIT) {
      const chunk = ids.slice(i, i + PhotosService.BATCH_LIMIT);
      // One field-masked read per chunk, not per person, and no centroids.
      const current = await this.db.getAll(
        ...chunk.map((id) => this.db.collection('people').doc(id)),
        { fieldMask: ['coverFacePath'] },
      );
      const covers = new Map(
        current.map((doc) => [doc.id, (doc.data()?.coverFacePath ?? null) as string | null]),
      );

      const batch = this.db.batch();
      for (const id of chunk) {
        const update: Record<string, unknown> = {
          photoCount: photosPerPerson.get(id)?.size ?? 0,
          updatedAt: new Date(),
        };

        const crops = cropsPerPerson.get(id) ?? [];
        const cover = covers.get(id) ?? null;
        // Only rewrite a cover that is missing or points at a crop this person
        // no longer owns; a person left with no crops keeps whatever they had.
        if (crops.length > 0 && (!cover || !crops.includes(cover))) {
          update.coverFacePath = crops[0];
        }

        batch.update(this.db.collection('people').doc(id), update);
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
      hidden: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    this.invalidate();

    return { id: ref.id, name: trimmed, coverUrl: null, photoCount: 0, hidden: false, named: isNamed(trimmed) };
  }

  async renamePerson(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('a person needs a name');

    await this.db.collection('people').doc(id).update({ name: trimmed, updatedAt: new Date() });
    this.patchPerson(id, { name: trimmed, named: isNamed(trimmed) });
  }

  async setHidden(id: string, hidden: boolean): Promise<void> {
    await this.db.collection('people').doc(id).update({ hidden, updatedAt: new Date() });
    this.patchPerson(id, { hidden });
  }

  /**
   * Most photos in one zip: 50 originals is ~750 MB. The light versions are
   * ~250 KB, so there is no real limit; the cap only stops absurd requests.
   */
  static readonly MAX_ZIP: Record<ZipQuality, number> = { original: 50, leve: 10000 };

  /**
   * The files of the photos asked for, in that order: the originals, or the
   * 1600px "large" renditions for a light download. Unknown ids are skipped.
   * File names are de-duplicated so they can sit side by side in a zip.
   */
  async zipFiles(ids: string[], quality: ZipQuality): Promise<OriginalFile[]> {
    const unique = Array.from(new Set(ids));
    const max = PhotosService.MAX_ZIP[quality];
    if (unique.length > max) throw new Error(`at most ${max} photos at a time`);

    const field = quality === 'original' ? 'original' : 'large';
    const docs = [];
    for (let i = 0; i < unique.length; i += PhotosService.BATCH_LIMIT) {
      const chunk = unique.slice(i, i + PhotosService.BATCH_LIMIT);
      docs.push(
        ...(await this.db.getAll(...chunk.map((id) => this.db.collection('photos').doc(id)), {
          fieldMask: ['fileName', `paths.${field}`],
        })),
      );
    }

    const used = new Set<string>();
    return docs
      .filter((doc) => doc.exists && doc.data()?.paths?.[field])
      .map((doc) => {
        const original = (doc.data()!.fileName as string | undefined) || `${doc.id}.jpg`;
        // The large rendition is always a JPEG, whatever the original was.
        const name = field === 'large' ? original.replace(/\.[^.]+$/, '') + '.jpg' : original;
        return { id: doc.id, fileName: uniqueName(name, used), path: doc.data()!.paths[field] as string };
      });
  }

  /**
   * Streams a zip of the files to `out` as each one is read from the bucket,
   * so nothing is held in memory. JPEGs are stored as they are: compressing
   * them again gains nothing. Stops reading if `out` closes early.
   */
  async writeZip(files: OriginalFile[], out: Writable): Promise<void> {
    const archive = archiver('zip', { store: true });
    const failed = new Promise<never>((_, reject) => archive.on('error', reject));
    out.on('close', () => archive.abort());
    archive.pipe(out);
    for (const file of files) {
      const object = this.bucket.file(file.path);
      if (!object.createReadStream) throw new Error('this bucket cannot read objects');
      archive.append(object.createReadStream() as Readable, { name: file.fileName });
    }
    await Promise.race([archive.finalize(), failed]);
  }

  /** Makes one of the person's own faces their cover crop. */
  async setCover(personId: string, faceId: string): Promise<void> {
    const [face] = await this.db.getAll(this.db.collection('faces').doc(faceId), {
      fieldMask: ['personId', 'cropPath'],
    });
    const data = face.exists ? face.data() : undefined;
    if (!data || data.personId !== personId) throw new Error(`face ${faceId} is not one of this person's faces`);
    if (!data.cropPath) throw new Error(`face ${faceId} has no crop to use as a cover`);

    await this.db.collection('people').doc(personId).update({ coverFacePath: data.cropPath, updatedAt: new Date() });
    this.patchPerson(personId, { coverUrl: await signedUrl(this.bucket, data.cropPath) });
  }

  /** Name, visibility and cover live only on the person's summary, so the cached
   *  index is edited in place: rebuilding it re-signs every photo URL. */
  private patchPerson(id: string, changes: Partial<PersonSummary>): void {
    this.index.patch((idx) => ({
      ...idx,
      people: idx.people.map((p) => (p.id === id ? { ...p, ...changes } : p)),
    }));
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

  async assignFace(faceId: string, personId: string | null): Promise<void> {
    // Checked before anything is written: refreshPhotoCounts updates the
    // person document, and update() on a missing document throws *after* the
    // face and photo writes have already committed.
    if (personId) await this.assertPersonExists(personId);

    const before = await this.loadFaces();
    await this.commitPlan(planAssign(before, faceId, personId), before);
  }

  async mergePeople(sourceId: string, targetId: string): Promise<void> {
    if (sourceId !== targetId) await this.assertPersonExists(targetId);

    const before = await this.loadFaces();
    await this.commitPlan(planMerge(before, sourceId, targetId), before);
  }

  async addPersonToPhoto(photoId: string, personId: string): Promise<string> {
    const photo = await this.db.collection('photos').doc(photoId).get();
    if (!photo.exists) throw new Error(`unknown photo: ${photoId}`);
    await this.assertPersonExists(personId);

    const ref = this.db.collection('faces').doc();
    const before = await this.loadFaces();

    // Plan against the face as it will exist, so the shared planner computes
    // peopleIds rather than a second copy of that logic living here.
    const pending: StoredFace = {
      id: ref.id, photoId, personId: null,
      assignedBy: 'admin', source: 'manual', cropPath: null, bbox: null,
    };
    const plan = planAssign([...before, pending], ref.id, personId);

    await this.commitPlan(plan, [...before, pending], {
      ref,
      data: {
        photoId, personId, assignedBy: 'admin', source: 'manual',
        bbox: null, cropPath: null, embedding: [], detScore: 0,
        createdAt: new Date(),
      },
    });

    return ref.id;
  }
}
