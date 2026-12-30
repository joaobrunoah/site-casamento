import { PhotoEntry, ZipQuality } from './photosApi';

const STORAGE_KEY = 'fotos:selecao';

export interface SavedSelection {
  picking: boolean;
  ids: string[];
}

/** The selection kept from an earlier visit, so a reload does not lose it. */
export function loadSelection(): SavedSelection {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (raw && typeof raw.picking === 'boolean' && Array.isArray(raw.ids)) {
      return { picking: raw.picking, ids: raw.ids.filter((id: unknown) => typeof id === 'string') };
    }
  } catch {
    // A corrupt entry is treated as no selection.
  }
  return { picking: false, ids: [] };
}

export function saveSelection(selection: SavedSelection): void {
  try {
    if (!selection.picking && selection.ids.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // Storage full or disabled: the selection just won't survive a reload.
  }
}

/** Bucket averages, for photos whose size the server could not report. */
const AVERAGE_BYTES: Record<ZipQuality, number> = { original: 15_200_000, leve: 248_000 };

/** The download size of the photos in one quality, from their real sizes where known. */
export function downloadBytes(photos: PhotoEntry[], quality: ZipQuality): number {
  return photos.reduce((sum, p) => {
    const size = quality === 'original' ? p.originalBytes : p.largeBytes;
    return sum + (size ?? AVERAGE_BYTES[quality]);
  }, 0);
}

/** "760 MB", "1,2 GB", "350 KB", in decimal units as file managers show them. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
