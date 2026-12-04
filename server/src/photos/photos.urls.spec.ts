import { SIGNED_URL_TTL_MS, signedUrl, signedUrls } from './photos.urls';

function fakeBucket() {
  const calls: Array<{ path: string; opts: any }> = [];
  return {
    calls,
    file(path: string) {
      return {
        async getSignedUrl(opts: any): Promise<[string]> {
          calls.push({ path, opts });
          return [`https://signed.example/${path}?exp=${opts.expires}`];
        },
      };
    },
  };
}

describe('signedUrl', () => {
  it('passes extra signing options through', async () => {
    const bucket = fakeBucket();

    await signedUrl(bucket, 'photos/abc/large.jpg', SIGNED_URL_TTL_MS, {
      responseDisposition: 'attachment; filename="abc.jpg"',
    });

    expect(bucket.calls[0].opts.responseDisposition).toBe('attachment; filename="abc.jpg"');
    expect(bucket.calls[0].opts.version).toBe('v4');
  });

  it('signs the given object path', async () => {
    const bucket = fakeBucket();

    const url = await signedUrl(bucket, 'photos/abc/thumb.jpg');

    expect(url).toContain('photos/abc/thumb.jpg');
    expect(bucket.calls[0].path).toBe('photos/abc/thumb.jpg');
  });

  it('requests a v4 read-only signature', async () => {
    const bucket = fakeBucket();

    await signedUrl(bucket, 'photos/abc/thumb.jpg');

    expect(bucket.calls[0].opts.version).toBe('v4');
    expect(bucket.calls[0].opts.action).toBe('read');
  });

  it('expires two hours out by default', async () => {
    const bucket = fakeBucket();
    const before = Date.now();

    await signedUrl(bucket, 'photos/abc/thumb.jpg');

    const expires = bucket.calls[0].opts.expires as number;
    expect(expires - before).toBeGreaterThanOrEqual(SIGNED_URL_TTL_MS - 1000);
    expect(expires - before).toBeLessThanOrEqual(SIGNED_URL_TTL_MS + 1000);
  });

  it('signs many paths in one call', async () => {
    const bucket = fakeBucket();

    const urls = await signedUrls(bucket, ['a/1.jpg', 'b/2.jpg', 'c/3.jpg']);

    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain('b/2.jpg');
    expect(bucket.calls.map((c) => c.path)).toEqual(['a/1.jpg', 'b/2.jpg', 'c/3.jpg']);
  });

  it('signs an empty list without calling the bucket', async () => {
    const bucket = fakeBucket();

    expect(await signedUrls(bucket, [])).toEqual([]);
    expect(bucket.calls).toHaveLength(0);
  });
});
