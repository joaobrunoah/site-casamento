import { toGuestIndex } from './photos.guest';
import { PhotoIndex } from './photos.types';

function person(id: string, over: Partial<PhotoIndex['people'][number]> = {}) {
  return { id, name: id, coverUrl: `https://c/${id}`, photoCount: 1, hidden: false, named: true, ...over };
}

function photo(id: string, peopleIds: string[]) {
  return { id, thumbUrl: `t/${id}`, largeUrl: `l/${id}`, width: 1, height: 1, takenAt: null, peopleIds, originalBytes: 9, largeBytes: 1 };
}

const index: PhotoIndex = {
  version: 7,
  photos: [photo('ph1', ['alice', 'secret', 'p12', 'few']), photo('ph2', ['faceless'])],
  people: [
    person('alice'),
    person('secret', { hidden: true }),
    person('p12', { name: 'Pessoa 12', named: false, photoCount: 5 }),
    person('few', { name: 'Pessoa 13', named: false, photoCount: 4 }),
    person('faceless', { name: 'Pessoa 3', named: false, coverUrl: null }),
    person('empty', { photoCount: 0 }),
  ],
};

describe('toGuestIndex', () => {
  const guest = toGuestIndex(index);

  it('keeps the version', () => {
    expect(guest.version).toBe(7);
  });

  it('drops hidden people, faceless unnamed people, unnamed people with under 5 photos, and people with no photos', () => {
    expect(guest.people.map((p) => p.id)).toEqual(['alice', 'p12']);
  });

  it('hides provisional names', () => {
    expect(guest.people.find((p) => p.id === 'p12')!.name).toBeNull();
    expect(guest.people.find((p) => p.id === 'alice')!.name).toBe('alice');
  });

  it('removes excluded people from every photo', () => {
    expect(guest.photos[0].peopleIds).toEqual(['alice', 'p12']);
    expect(guest.photos[1].peopleIds).toEqual([]);
  });

  it('carries only the public fields', () => {
    expect(Object.keys(guest.people[0]).sort()).toEqual(['coverUrl', 'id', 'name', 'photoCount']);
    expect(Object.keys(guest.photos[0]).sort()).toEqual(
      ['height', 'id', 'largeBytes', 'largeUrl', 'originalBytes', 'peopleIds', 'takenAt', 'thumbUrl', 'width'],
    );
  });
});
