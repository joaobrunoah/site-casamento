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

export class WrongPasswordError extends Error {
  constructor() {
    super('Senha incorreta');
    this.name = 'WrongPasswordError';
  }
}

const GUEST_PASS_KEY = 'guestPhotosPass';

export const getGuestPassword = (): string | null => localStorage.getItem(GUEST_PASS_KEY);
export const saveGuestPassword = (password: string): void => localStorage.setItem(GUEST_PASS_KEY, password);
export const clearGuestPassword = (): void => localStorage.removeItem(GUEST_PASS_KEY);

export async function fetchGuestIndex(password: string): Promise<GuestIndex> {
  // URI-encoded: header values cannot carry accented characters.
  const res = await fetch(getApiUrl('photos/public'), {
    headers: { 'X-Guest-Pass': encodeURIComponent(password) },
  });
  if (res.status === 401) throw new WrongPasswordError();
  if (!res.ok) throw new Error(`Erro ${res.status} ao carregar as fotos`);
  return res.json();
}

export interface OriginalDownload { id: string; fileName: string; url: string }

/** Signed links to the full-quality originals of the chosen photos. */
export async function fetchOriginalDownloads(password: string, ids: string[]): Promise<OriginalDownload[]> {
  const res = await fetch(getApiUrl('photos/public/originals'), {
    method: 'POST',
    headers: { 'X-Guest-Pass': encodeURIComponent(password), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (res.status === 401) throw new WrongPasswordError();
  if (!res.ok) throw new Error(`Erro ${res.status} ao preparar o download`);
  return (await res.json()).files;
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
