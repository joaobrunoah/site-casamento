export interface PhotoIndexEntry {
  id: string;
  thumbUrl: string;
  largeUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
  /** File sizes for the download estimate; null when the bucket listing failed. */
  originalBytes: number | null;
  largeBytes: number | null;
}

export interface PersonSummary {
  id: string;
  name: string;
  coverUrl: string | null;
  photoCount: number;
  hidden: boolean;
  named: boolean;
}

export interface PhotoIndex {
  version: number;
  photos: PhotoIndexEntry[];
  people: PersonSummary[];
}

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FaceDetail {
  id: string;
  personId: string | null;
  personName: string | null;
  cropUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}

export interface PhotoDetail {
  id: string;
  fileName: string;
  largeUrl: string;
  originalUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  faces: FaceDetail[];
}

/** A face as stored in Firestore, minus the embedding, which never leaves the server. */
export interface StoredFace {
  id: string;
  photoId: string;
  personId: string | null;
  assignedBy: 'cluster' | 'admin';
  source: 'detected' | 'manual';
  cropPath: string | null;
  bbox: FaceBox | null;
  dismissed?: boolean;
}

export interface GuestPhoto {
  id: string;
  thumbUrl: string;
  largeUrl: string;
  width: number;
  height: number;
  takenAt: string | null;
  peopleIds: string[];
  /** File sizes for the download estimate; null when the bucket listing failed. */
  originalBytes: number | null;
  largeBytes: number | null;
}

export interface GuestPerson {
  id: string;
  /** null while the person still has a provisional "Pessoa N" name. */
  name: string | null;
  coverUrl: string | null;
  photoCount: number;
}

/** "original" zips the photographer's files; "leve" the 1600px renditions. */
export type ZipQuality = 'original' | 'leve';

/** One photo's file, named for its place in a zip. */
export interface OriginalFile {
  id: string;
  fileName: string;
  path: string;
}

export interface GuestIndex {
  version: number;
  photos: GuestPhoto[];
  people: GuestPerson[];
}

/** A face as the admin page lists it: crop plus the photo it came from. */
export interface AdminFace {
  id: string;
  photoId: string;
  cropUrl: string | null;
  thumbUrl: string | null;
  bbox: FaceBox | null;
  source: 'detected' | 'manual';
}
