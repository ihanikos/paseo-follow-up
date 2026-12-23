/**
 * Per-key backoff for a failing read (invariant 438, `a-failing-read-backs-off`). A read that fails is not tried again
 * on the next tick: it rests FIRST_MS, then twice as long after each further failure, up to MAX_MS, and a GitHub
 * rate-limit failure rests at least until its reset. A success clears the key. 2026-12-13 live: the deploy check's
 * failing compare was retried every 15 s tick, 12,752 reads in under 2.5 hours, and spent the account's REST budget.
 */
export const FIRST_MS = 60_000;
export const MAX_MS = 30 * 60_000;

export class ReadBackoff {
  private keys = new Map<string, { count: number; since: number; at: number; until: number; failure: unknown }>();
  constructor(private now: () => number = Date.now, private o: { firstMs?: number; maxMs?: number; size?: number } = {}) {}
  /** The failure `key` still rests on, or null when it may be read. */
  resting(key: string): { failure: unknown; until: number } | null {
    const k = this.keys.get(key);
    return k && k.until > this.now() ? { failure: k.failure, until: k.until } : null;
  }
  /** `key`'s run of failures: since the first one, the last one's time, and when it may be read again; null when its last read worked. */
  failing(key: string): { since: number; at: number; until: number } | null { return this.keys.get(key) ?? null; }
  /** Records a failure; returns when `key` may be read again. */
  failed(key: string, error: unknown): number {
    const count = (this.keys.get(key)?.count ?? 0) + 1;
    const delay = Math.min((this.o.firstMs ?? FIRST_MS) * 2 ** (count - 1), this.o.maxMs ?? MAX_MS);
    const reset = (error as { rateLimited?: boolean; resetAt?: number } | null)?.rateLimited ? Number((error as { resetAt?: number }).resetAt) || 0 : 0;
    const until = Math.max(this.now() + delay, reset);
    if (!this.keys.has(key) && this.keys.size >= (this.o.size ?? 2000)) this.keys.delete(this.keys.keys().next().value!);
    this.keys.set(key, { count, since: this.keys.get(key)?.since ?? this.now(), at: this.now(), until, failure: error });
    return until;
  }
  succeeded(key: string): void { this.keys.delete(key); }
  /** `read` unless `key` rests, when it throws the kept failure without a request. */
  async guard<T>(key: string, read: () => Promise<T>): Promise<T> {
    const rest = this.resting(key); if (rest) throw rest.failure;
    try { const value = await read(); this.succeeded(key); return value; } catch (error) { this.failed(key, error); throw error; }
  }
}
