/**
 * The cache.
 *
 * Not an optimisation — a rationing device. Alpha Vantage gives 25 calls a
 * day. Without a cache the app burns that budget before the market opens.
 *
 * Two layers, because they fail differently:
 *   - memory: survives one Worker invocation, free, holds a scan together.
 *   - KV: survives across invocations, eventually consistent, ~10ms.
 *
 * A cache MISS is never an error. `cached()` calls through and stores the
 * result. A failed fetch is NOT stored — otherwise a rate-limit blip poisons
 * the entry for six hours.
 */

export interface KvLike {
  get(key: string, type: 'text'): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

export class Cache {
  private mem = new Map<string, { value: unknown; expires: number }>();
  private kv?: KvLike;
  private now: () => number;

  constructor(kv?: KvLike, now: () => number = Date.now) {
    this.kv = kv;
    this.now = now;
  }

  async get<T>(key: string): Promise<T | null> {
    const hit = this.mem.get(key);
    if (hit && hit.expires > this.now()) return hit.value as T;
    if (hit) this.mem.delete(key);

    if (!this.kv) return null;
    try {
      const raw = await this.kv.get(key, 'text');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { v: T; e: number };
      if (parsed.e <= this.now()) return null;
      this.mem.set(key, { value: parsed.v, expires: parsed.e });
      return parsed.v;
    } catch {
      // A broken cache must never take a scan down.
      return null;
    }
  }

  async put<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    const expires = this.now() + ttlSeconds * 1000;
    this.mem.set(key, { value, expires });
    if (!this.kv) return;
    try {
      await this.kv.put(key, JSON.stringify({ v: value, e: expires }), {
        // KV's own floor is 60s; anything shorter is memory-only by design.
        expirationTtl: Math.max(60, ttlSeconds),
      });
    } catch {
      /* memory layer still holds it */
    }
  }

  /**
   * Fetch-through. `shouldStore` decides what is worth keeping — the default
   * refuses to cache a failure, so a rate-limit blip does not become six hours
   * of silence.
   */
  async cached<T>(
    key: string,
    ttlSeconds: number,
    fetcher: () => Promise<T>,
    shouldStore: (v: T) => boolean = defaultShouldStore,
  ): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== null) return hit;
    const fresh = await fetcher();
    if (shouldStore(fresh)) await this.put(key, fresh, ttlSeconds);
    return fresh;
  }
}

function defaultShouldStore(v: unknown): boolean {
  return !(v && typeof v === 'object' && 'ok' in v && (v as { ok: unknown }).ok === false);
}

/** Namespaced so a schema change is a prefix bump, not a manual purge. */
export const k = {
  quote: (s: string) => `v1:quote:${s}`,
  fundamentals: (s: string) => `v1:fund:${s}`,
  splits: (s: string) => `v1:splits:${s}`,
  catalyst: (s: string) => `v1:cat:${s}`,
  financials: (s: string) => `v1:fin:${s}`,
  filings: (s: string) => `v1:filings:${s}`,
  peers: (s: string) => `v1:peers:${s}`,
  movers: () => 'v1:movers',
  avBudget: (etDate: string) => `v1:avbudget:${etDate}`,
  lastScan: () => 'v1:lastscan',
};
