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
});
