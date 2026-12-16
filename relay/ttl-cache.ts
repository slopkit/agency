/**
 * A small in-memory TTL cache for the relay's polled GitLab reads.
 *
 * The operator panel, the console's inbox/spec caches and the dashboard's
 * project list all poll the same endpoints on a few seconds' cadence; one cache
 * shape keeps expiry and eviction in one place. `now` is injectable so a test
 * can drive the clock, and `get`/`set` accept a moment of their own for a
 * caller that already read one.
 */
export type TtlCache<T> = {
  get(key: string, at?: number): T | undefined;
  set(key: string, value: T, at?: number): void;
};

export function createTtlCache<T>(
  ttlMs: number,
  now: () => number = Date.now,
): TtlCache<T> {
  const entries = new Map<string, { at: number; value: T }>();
  return {
    get(key, at = now()) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (at - hit.at > ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value, at = now()) {
      entries.set(key, { at, value });
    },
  };
}
