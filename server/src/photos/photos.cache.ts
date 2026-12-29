/**
 * A single-value cache with a TTL, an explicit invalidate, and a version
 * counter usable as an ETag.
 *
 * Rebuilding the photo index means reading ~1700 Firestore documents and
 * generating ~1700 signed URLs, so concurrent callers share one in-flight
 * build rather than each starting their own.
 */
export class TtlCache<T> {
  private value: T | null = null;
  private builtAt = 0;
  private inFlight: Promise<T> | null = null;
  private versionCounter = 0;
  /** Bumped by invalidate; a build started under an older one is discarded. */
  private generation = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly build: () => Promise<T>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get version(): number {
    return this.versionCounter;
  }

  async get(): Promise<T> {
    if (this.value !== null && this.now() - this.builtAt < this.ttlMs) {
      return this.value;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    const generation = this.generation;
    this.inFlight = this.build()
      .then((built) => {
        // A build takes seconds. If a write invalidated the cache while this
        // one was running, its result is already stale — installing it would
        // pin stale data for a full TTL and still bump the version, making
        // every client re-download it.
        if (generation === this.generation) {
          this.value = built;
          this.builtAt = this.now();
          this.versionCounter += 1;
        }
        return built;
      })
      .finally(() => {
        // Cleared on failure too, so a transient error is not cached.
        this.inFlight = null;
      });

    return this.inFlight;
  }

  /**
   * Applies a small edit to the cached value in place, so a write that only
   * touches a field or two (a rename) does not force a full rebuild. Bumps the
   * version so ETags change, and discards any build already running, which
   * may have read the data before the write.
   */
  patch(edit: (value: T) => T): void {
    this.generation += 1;
    if (this.value !== null) {
      this.value = edit(this.value);
      this.versionCounter += 1;
    }
  }

  invalidate(): void {
    this.value = null;
    this.builtAt = 0;
    this.generation += 1;
  }
}
