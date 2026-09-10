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

    this.inFlight = this.build()
      .then((built) => {
        this.value = built;
        this.builtAt = this.now();
        this.versionCounter += 1;
        return built;
      })
      .finally(() => {
        // Cleared on failure too, so a transient error is not cached.
        this.inFlight = null;
      });

    return this.inFlight;
  }

  invalidate(): void {
    this.value = null;
    this.builtAt = 0;
  }
}
