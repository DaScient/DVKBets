/**
 * The preparation cache, which is what makes a quoted price mean something.
 *
 * `held` used to be a number the caller asserted, so an over-claiming agent
 * confirmed a price of zero and fetched anyway. With a cache, held is derived
 * from what is actually on disk, and a retry only pays for what genuinely
 * failed. Entries expire because odds move: an expired item is priced as a
 * fetch again rather than served as if it were fresh.
 *
 * Process-local and in-memory on purpose — this is a guardrail on a bill, not a
 * record of truth. The clock is injectable so the expiry rules are testable.
 */

export const CACHE_TTL_MS = 12 * 60_000;

export interface CacheEntry {
  /** The worker payload, opaque here. */
  payload: unknown;
  /** Epoch ms the payload was written. */
  fetchedAt: number;
}

const store = new Map<string, CacheEntry>();

/** Domain matters: the same event can carry different payloads per domain. */
export function cacheKey(domain: string | undefined, id: string): string {
  return `${domain ?? ''}:${id}`;
}

/** The entry regardless of age, so callers can report expiry. */
export function peekAny(key: string): CacheEntry | null {
  return store.get(key) ?? null;
}

/** The entry only while it is still inside the TTL. */
export function peekFresh(key: string, now = Date.now(), ttlMs = CACHE_TTL_MS): CacheEntry | null {
  const entry = store.get(key);
  if (!entry) return null;
  return now - entry.fetchedAt <= ttlMs ? entry : null;
}

export function put(key: string, payload: unknown, now = Date.now()): void {
  store.set(key, { payload, fetchedAt: now });
}

export function size(): number {
  return store.size;
}

export function clear(): void {
  store.clear();
}
