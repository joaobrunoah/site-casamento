/** Signed image URLs live longer than the index that carries them. */
export const SIGNED_URL_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * The index is cached for half a URL's lifetime, so a URL handed to a client
 * always has at least an hour left on it.
 */
export const INDEX_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * The slice of a GCS Bucket this module needs. Declared structurally so tests
 * can pass a fake; firebase-admin's Bucket satisfies it as-is.
 */
/**
 * One listed object. With a `fields` mask, @google-cloud/storage returns the
 * raw JSON items (size at the top level) instead of File objects (size under
 * metadata), so both shapes are accepted.
 */
export interface ListedObject {
  name: string;
  size?: string | number;
  metadata?: { size?: string | number };
}

export interface SigningBucket {
  file(path: string): {
    getSignedUrl(opts: Record<string, unknown>): Promise<[string]>;
    /** Only the zip download reads object bytes; fakes for signing can omit it. */
    createReadStream?(): NodeJS.ReadableStream;
  };
  /** Lists objects with their sizes; fakes for signing can omit it. */
  getFiles?(opts: Record<string, unknown>): Promise<[ListedObject[]]>;
}

/**
 * A V4 read signature for one object.
 *
 * IMPORTANT: this signs locally using the service account's private key. Under
 * Application Default Credentials the SDK falls back to the IAM signBlob API,
 * which costs one network round trip per URL — at index scale (~1700 URLs) the
 * request would time out. Cloud Run therefore receives the key as a secret.
 */
export async function signedUrl(
  bucket: SigningBucket,
  path: string,
  ttlMs: number = SIGNED_URL_TTL_MS,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const [url] = await bucket.file(path).getSignedUrl({
    ...extra,
    version: 'v4',
    action: 'read',
    expires: Date.now() + ttlMs,
  });
  return url;
}

export async function signedUrls(
  bucket: SigningBucket,
  paths: string[],
  ttlMs: number = SIGNED_URL_TTL_MS,
): Promise<string[]> {
  return Promise.all(paths.map((path) => signedUrl(bucket, path, ttlMs)));
}
