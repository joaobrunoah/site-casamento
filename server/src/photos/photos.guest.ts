import { GuestIndex, GuestPerson, PhotoIndex } from './photos.types';

/** An unnamed person needs at least this many photos to show in the guest
 *  filter; below it they are mostly strangers and stray detections. */
export const MIN_PHOTOS_UNNAMED = 5;

/**
 * The guest view of the index. Fields are copied one by one rather than spread,
 * so a field added to the admin index never leaks to guests by accident.
 */
export function toGuestIndex(index: PhotoIndex): GuestIndex {
  const people: GuestPerson[] = index.people
    .filter(
      (p) =>
        !p.hidden &&
        p.photoCount > 0 &&
        (p.named || (p.coverUrl !== null && p.photoCount >= MIN_PHOTOS_UNNAMED)),
    )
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
    originalBytes: p.originalBytes,
    largeBytes: p.largeBytes,
  }));

  return { version: index.version, photos, people };
}
