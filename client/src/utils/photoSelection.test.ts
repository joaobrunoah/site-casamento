import { downloadBytes, formatBytes, loadSelection, saveSelection } from './photoSelection';
import { PhotoEntry } from './photosApi';

const photo = (originalBytes: number | null, largeBytes: number | null): PhotoEntry => ({
  id: 'x', thumbUrl: '', largeUrl: '', width: 1, height: 1, takenAt: null, peopleIds: [], originalBytes, largeBytes,
});

describe('selection storage', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a selection', () => {
    saveSelection({ picking: true, ids: ['a', 'b'] });
    expect(loadSelection()).toEqual({ picking: true, ids: ['a', 'b'] });
  });

  it('forgets an empty, closed selection', () => {
    saveSelection({ picking: true, ids: ['a'] });
    saveSelection({ picking: false, ids: [] });
    expect(localStorage.length).toBe(0);
  });

  it('treats a corrupt entry as no selection', () => {
    localStorage.setItem('fotos:selecao', '{oops');
    expect(loadSelection()).toEqual({ picking: false, ids: [] });
  });
});

describe('download size', () => {
  it('sums known sizes and estimates unknown ones', () => {
    expect(downloadBytes([photo(10, 1), photo(20, 2)], 'original')).toBe(30);
    expect(downloadBytes([photo(null, null)], 'leve')).toBe(248_000);
  });

  it('formats like a file manager', () => {
    expect(formatBytes(760_000_000)).toBe('760 MB');
    expect(formatBytes(1_234_000_000)).toBe('1,2 GB');
    expect(formatBytes(350_000)).toBe('350 KB');
  });
});
