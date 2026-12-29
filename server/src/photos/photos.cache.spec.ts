import { TtlCache } from './photos.cache';

describe('TtlCache', () => {
  it('builds once and serves the cached value', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }));

    expect(await cache.get()).toEqual({ n: 1 });
    expect(await cache.get()).toEqual({ n: 1 });
    expect(builds).toBe(1);
  });

  it('rebuilds once the ttl has passed', async () => {
    let builds = 0;
    let now = 1_000;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }), () => now);

    await cache.get();
    now += 59_000;
    await cache.get();
    expect(builds).toBe(1);

    now += 2_000;
    await cache.get();
    expect(builds).toBe(2);
  });

  it('rebuilds after invalidate, so a write is visible immediately', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds }));

    await cache.get();
    cache.invalidate();
    await cache.get();

    expect(builds).toBe(2);
  });

  it('increments version on every rebuild, for use as an ETag', async () => {
    const cache = new TtlCache(60_000, async () => ({}));

    await cache.get();
    const first = cache.version;
    cache.invalidate();
    await cache.get();

    expect(cache.version).toBe(first + 1);
  });

  it('collapses concurrent callers into a single build', async () => {
    // Without this, the first request after expiry triggers ~1700 signed-URL
    // generations once per concurrent caller.
    let builds = 0;
    const cache = new TtlCache(60_000, async () => {
      builds += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { n: builds };
    });

    const [a, b, c] = await Promise.all([cache.get(), cache.get(), cache.get()]);

    expect(builds).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it('discards a build that was invalidated while it was in flight', async () => {
    // A rebuild takes seconds. A rename landing mid-build must not be
    // overwritten by the pre-rename result, which would then be served, and
    // counted as a new version, for the whole TTL.
    let builds = 0;
    const cache = new TtlCache(60_000, async () => {
      const n = ++builds;
      await new Promise((r) => setTimeout(r, 20));
      return { n };
    });

    const inFlight = cache.get();
    await new Promise((r) => setTimeout(r, 5));
    cache.invalidate();
    await inFlight;

    expect(await cache.get()).toEqual({ n: 2 });
    expect(builds).toBe(2);
    // Only the second build was installed, so only it bumped the ETag.
    expect(cache.version).toBe(1);
  });

  it('does not cache a failed build', async () => {
    let attempt = 0;
    const cache = new TtlCache(60_000, async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('firestore unavailable');
      return { ok: true };
    });

    await expect(cache.get()).rejects.toThrow('firestore unavailable');
    await expect(cache.get()).resolves.toEqual({ ok: true });
  });

  it('patches the cached value in place without rebuilding', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => ({ n: ++builds, name: 'a' }));

    await cache.get();
    cache.patch((v) => ({ ...v, name: 'b' }));

    expect(await cache.get()).toEqual({ n: 1, name: 'b' });
    expect(builds).toBe(1);
    expect(cache.version).toBe(2);
  });

  it('discards a build that was running when the value was patched', async () => {
    let builds = 0;
    const cache = new TtlCache(60_000, async () => {
      const n = ++builds;
      await new Promise((r) => setTimeout(r, 20));
      return { n };
    });

    const inFlight = cache.get();
    await new Promise((r) => setTimeout(r, 5));
    cache.patch((v) => v);
    await inFlight;

    expect(await cache.get()).toEqual({ n: 2 });
  });
});
