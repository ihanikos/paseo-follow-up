import { parseWorkspaceState, sameState, WORKSPACE_STATE_KEY, type WorkspaceState } from "../shared/workspace-state";

/**
 * Publishes each workspace's `follow-up.state` (shared/workspace-state.ts) as Paseo workspace metadata
 * (docs/workspace-state.md). Every write is a `workspace_update` to every client, so it writes only a real change:
 *
 * - `changed()` is called from the worker's existing change paths (store saves, inbox and home changes). It coalesces
 *   into one build of the wanted states `COALESCE_MS` later; nothing runs on a timer of its own.
 * - A workspace's new value is written only once it has been the wanted value for `SETTLE_MS` (a flap A → B → A in
 *   that time writes nothing), and never when it equals what the daemon already holds (`held`).
 * - `reconcile()` runs on every full read of Paseo's workspace list (start, and any re-read: a workspace a Transfer
 *   brought from another host shows there carrying its old key). It takes what each workspace actually carries as
 *   `held`, so a matching key is never rewritten and a stale or foreign one is fixed or removed.
 * - Nothing is written before the first reconcile, so a start never rewrites a key that already matches.
 * - Only on a host with `entityMetadata` (Paseo 0.19); elsewhere it reads nothing and writes nothing.
 */
export const COALESCE_MS = 500;
export const SETTLE_MS = 4_000;

/** A workspace row as Paseo's list gives it: its id, its metadata (0.19), whether it is being archived. */
export type MetadataRow = { id: string; metadata?: unknown; archivingAt?: string | null };
/** What the publisher needs from the worker. `write(id, null)` removes the key. */
export type StatePublisherDeps = {
  enabled: () => Promise<boolean>;
  wanted: () => Promise<Map<string, WorkspaceState>>;
  write: (workspaceId: string, value: WorkspaceState | null) => Promise<void>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export class WorkspaceStatePublisher {
  /** What each workspace carries on the daemon, as far as this worker knows (absent: no key). */
  private held = new Map<string, WorkspaceState>();
  /** Ids whose key exists but isn't a valid state (an older or newer shape): always rewritten or removed. */
  private foreign = new Set<string>();
  /** When this worker last wrote each id: a list read that started before it is older than the write. */
  private writtenAt = new Map<string, number>();
  /** A wanted value that differs from `held`, and since when it has been wanted. */
  private pending = new Map<string, { value: WorkspaceState | null; since: number }>();
  /** A value whose write failed: not retried until the next reconcile, so a gone workspace isn't asked again. */
  private failed = new Map<string, WorkspaceState | null>();
  /** Ids a read couldn't speak for: what they carry is kept until one shows them, or until their key is off (one try). */
  private unlisted = new Set<string>();
  private timer: unknown = null;
  private timerAt = Infinity;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  /** Nothing is written before the first reconcile: until then this worker doesn't know what the daemon holds. */
  private reconciled = false;
  /** Counts for tests and the harness measure: builds, writes, and the bytes of each patch sent. */
  readonly stats = { builds: 0, writes: 0, removes: 0, patchBytes: 0, failures: 0 };
  private now: () => number;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (handle: unknown) => void;

  constructor(private deps: StatePublisherDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t; });
    this.clearTimer = deps.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Something a workspace's state is built from may have changed. */
  changed(): void { this.schedule(COALESCE_MS); }

  /**
   * A full read of Paseo's workspace list, started at `readStartedAt`: what every workspace carries now. A row this
   * worker wrote after the read started keeps the written value, and so does one the read can't speak for (`unknown`).
   */
  async reconcile(rows: readonly MetadataRow[], readStartedAt: number, unknown: readonly string[] = []): Promise<void> {
    if (this.stopped || !await this.deps.enabled().catch(() => false)) return;
    const seen = new Set<string>();
    for (const id of unknown) this.unlisted.add(id);
    for (const row of rows) {
      seen.add(row.id); this.unlisted.delete(row.id);
      if ((this.writtenAt.get(row.id) ?? -Infinity) >= readStartedAt) continue;
      const raw = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>)[WORKSPACE_STATE_KEY] : undefined;
      const parsed = parseWorkspaceState(raw);
      if (parsed) { this.held.set(row.id, parsed); this.foreign.delete(row.id); }
      else if (raw !== undefined && raw !== null) { this.held.delete(row.id); this.foreign.add(row.id); }
      else { this.held.delete(row.id); this.foreign.delete(row.id); }
    }
    // A workspace gone from the list carries nothing any more.
    for (const id of [...this.held.keys(), ...this.foreign]) if (!seen.has(id) && !this.unlisted.has(id)) { this.held.delete(id); this.foreign.delete(id); }
    this.failed.clear();
    this.reconciled = true;
    await this.run();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null; this.timerAt = Infinity;
  }

  /** Builds the wanted states and writes what has settled (exported for tests through `settle`). */
  async settle(): Promise<void> { await this.run(); }

  private schedule(ms: number): void {
    if (this.stopped) return;
    const at = this.now() + ms;
    if (this.timer !== null && this.timerAt <= at) return;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timerAt = at;
    this.timer = this.setTimer(() => { this.timer = null; this.timerAt = Infinity; void this.run(); }, Math.max(0, ms));
  }

  private run(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      do { this.again = false; await this.pass(); } while (this.again && !this.stopped);
    })().catch(() => undefined).finally(() => { this.running = null; });
    return this.running;
  }

  private async pass(): Promise<void> {
    if (this.stopped || !this.reconciled || !await this.deps.enabled().catch(() => false)) return;
    const wanted = await this.deps.wanted();
    this.stats.builds++;
    const now = this.now();
    let next = Infinity;
    const ids = new Set([...wanted.keys(), ...this.held.keys(), ...this.foreign, ...this.pending.keys()]);
    for (const id of ids) {
      const want = wanted.get(id) ?? null;
      if (!this.foreign.has(id) && sameState(want, this.held.get(id))) { this.pending.delete(id); this.failed.delete(id); continue; }
      if (this.failed.has(id) && sameState(this.failed.get(id), want)) continue;
      const p = this.pending.get(id);
      if (!p || !sameState(p.value, want)) { this.pending.set(id, { value: want, since: now }); next = Math.min(next, SETTLE_MS); continue; }
      const left = p.since + SETTLE_MS - now;
      if (left > 0) { next = Math.min(next, left); continue; }
      this.pending.delete(id);
      await this.write(id, want);
      if (this.stopped) return;
    }
    if (next !== Infinity) this.schedule(next);
  }

  private async write(id: string, value: WorkspaceState | null): Promise<void> {
    this.writtenAt.set(id, this.now());
    try {
      await this.deps.write(id, value);
      this.stats.patchBytes += JSON.stringify({ [WORKSPACE_STATE_KEY]: value }).length;
      if (value) { this.stats.writes++; this.held.set(id, value); } else { this.stats.removes++; this.held.delete(id); }
      this.foreign.delete(id); this.failed.delete(id);
    } catch {
      this.stats.failures++;
      this.failed.set(id, value);
    }
    if (!value) this.unlisted.delete(id);
  }
}
