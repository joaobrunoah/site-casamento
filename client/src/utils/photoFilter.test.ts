import { filterByPeople, normalizeText, parseSelection, searchPeople, toggleId } from './photoFilter';

const photos = [
  { id: 'a', peopleIds: ['ana', 'bia'] },
  { id: 'b', peopleIds: ['ana'] },
  { id: 'c', peopleIds: [] },
];

describe('filterByPeople', () => {
  it('returns everything with no selection', () => {
    expect(filterByPeople(photos, [])).toHaveLength(3);
  });

  it('keeps photos containing every selected person', () => {
    expect(filterByPeople(photos, ['ana']).map((p) => p.id)).toEqual(['a', 'b']);
    expect(filterByPeople(photos, ['ana', 'bia']).map((p) => p.id)).toEqual(['a']);
  });
});

describe('searchPeople', () => {
  const people = [
    { id: '1', name: 'José Antônio' },
    { id: '2', name: null },
    { id: '3', name: 'Mariana' },
  ];

  it('returns everyone for an empty query', () => {
    expect(searchPeople(people, '  ')).toHaveLength(3);
  });

  it('matches ignoring accents and case, and skips unnamed people', () => {
    expect(searchPeople(people, 'antonio').map((p) => p.id)).toEqual(['1']);
    expect(searchPeople(people, 'MARI').map((p) => p.id)).toEqual(['3']);
  });
});

describe('normalizeText', () => {
  it('strips accents and lowercases', () => {
    expect(normalizeText(' Ção ')).toBe('cao');
  });
});

describe('parseSelection', () => {
  const known = new Set(['ana', 'bia']);

  it('reads known ids in order, dropping unknown and repeated ones', () => {
    expect(parseSelection('bia,ghost,ana,bia', known)).toEqual(['bia', 'ana']);
  });

  it('handles a missing parameter', () => {
    expect(parseSelection(null, known)).toEqual([]);
  });
});

describe('toggleId', () => {
  it('adds and removes', () => {
    expect(toggleId(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b']);
  });
});
