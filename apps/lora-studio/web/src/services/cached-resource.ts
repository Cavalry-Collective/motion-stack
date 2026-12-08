/**
 * A read-through cache for the endpoints whose answer is the same for every screen that
 * asks: Studio Settings and the checkpoint catalogue. Several wizard steps fetch each of
 * them independently on mount, and against the deployed backend a fetch costs a fixed
 * ~300 ms round trip whatever it returns — so the repeat is the cost, not the payload.
 *
 * It caches the in-flight promise rather than only the resolved value. That is what
 * collapses the simultaneous mounts on wizard entry into one request; caching the value
 * alone would still let three components each start their own.
 */
export type CachedResource<T> = {
  /** The cached answer, fetching it the first time and after a failure. */
  get: () => Promise<T>;
  /** Seed a value a mutation already returned, so the next reader skips the round trip. */
  set: (value: T) => void;
  /** Drop the cached answer after a change the mutation did not return, so the next reader fetches. */
  forget: () => void;
};

export function cachedResource<T>(fetch: () => Promise<T>): CachedResource<T> {
  let cached: Promise<T> | null = null;

  return {
    get() {
      if (cached) return cached;

      const pending = fetch();
      cached = pending;
      // A rejection must not stick, or one dropped connection leaves every screen that
      // reads this resource broken until a full page reload.
      void pending.catch(() => {
        if (cached === pending) cached = null;
      });
      return pending;
    },

    set(value) {
      cached = Promise.resolve(value);
    },

    forget() {
      cached = null;
    },
  };
}
