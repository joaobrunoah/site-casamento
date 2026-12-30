import { getApiUrl, getAuthHeaders } from './api';

export interface FaceBox { x: number; y: number; w: number; h: number }

export interface PhotoEntry {
  id: string;
  thumbUrl: string;
  largeUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
  /** File sizes for the download estimate; null when the server could not read them. */
  originalBytes: number | null;
  largeBytes: number | null;
}

export interface AdminPerson {
  id: string;
  name: string;
  coverUrl: string | null;
  photoCount: number;
  hidden: boolean;
  named: boolean;
}

export interface AdminIndex { version: number; photos: PhotoEntry[]; people: AdminPerson[] }

/** The people list without the photos, for screens that show only people. */
export interface AdminPeople { version: number; people: AdminPerson[] }

export interface GuestPerson { id: string; name: string | null; coverUrl: string | null; photoCount: number }

export interface GuestIndex { version: number; photos: PhotoEntry[]; people: GuestPerson[] }

export interface AdminFace {
  id: string;
  photoId: string;
  cropUrl: string | null;
  thumbUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}

export async function fetchGuestIndex(): Promise<GuestIndex> {
  const res = await fetch(getApiUrl('photos/public'));
  if (!res.ok) throw new Error(`Erro ${res.status} ao carregar as fotos`);
  return res.json();
}

export type ZipQuality = 'original' | 'leve';

/** Most photos in one print-quality zip; the server refuses more. Social has no real limit. */
export const MAX_PRINT_PHOTOS = 50;

/**
 * Asks the server for a zip of the photos: the originals, or the light
 * 1600px versions. A plain form post, so the browser's own download manager
 * saves it as it streams in: nothing is held in the page's memory, and the
 * page itself does not navigate away.
 */
export function downloadPhotosZip(ids: string[], quality: ZipQuality): void {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = getApiUrl('photos/public/zip');
  form.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'ids';
  input.value = ids.join(',');
  form.appendChild(input);
  const q = document.createElement('input');
  q.type = 'hidden';
  q.name = 'quality';
  q.value = quality;
  form.appendChild(q);
  document.body.appendChild(form);
  form.submit();
  form.remove();
}

async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(getApiUrl(path), { ...init, headers: getAuthHeaders() });
  if (!res.ok) {
    let message = `Erro ${res.status}`;
    try {
      const body = await res.json();
      if (body?.message) message = String(body.message);
    } catch {
      // keep the status-only message
    }
    throw new Error(message);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const fetchAdminIndex = () => adminRequest<AdminIndex>('photos');

export const fetchAdminPeople = () => adminRequest<AdminPeople>('photos/people');

/** The detail endpoint signs without a download disposition, so it opens inline. */
export const fetchPhotoLargeUrl = (id: string) =>
  adminRequest<{ largeUrl: string }>(`photos/${encodeURIComponent(id)}`).then((r) => r.largeUrl);

export const fetchPersonFaces = (id: string) =>
  adminRequest<{ faces: AdminFace[] }>(`photos/people/${encodeURIComponent(id)}/faces`).then((r) => r.faces);

export const fetchUnassignedFaces = () =>
  adminRequest<{ faces: AdminFace[] }>('photos/faces/unassigned').then((r) => r.faces);

export const createPerson = (name: string) => adminRequest<AdminPerson>('photos/people', json('POST', { name }));

export const updatePerson = (id: string, patch: { name?: string; hidden?: boolean; coverFaceId?: string }) =>
  adminRequest<void>(`photos/people/${encodeURIComponent(id)}`, json('PATCH', patch));

export const mergePeople = (sourceId: string, targetId: string) =>
  adminRequest<void>('photos/people/merge', json('POST', { sourceId, targetId }));

export const assignFaces = (faceIds: string[], personId: string | null) =>
  adminRequest<void>('photos/faces/assign', json('POST', { faceIds, personId }));

export const dismissFaces = (faceIds: string[], dismissed: boolean) =>
  adminRequest<void>('photos/faces/dismiss', json('POST', { faceIds, dismissed }));
