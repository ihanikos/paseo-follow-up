import type { ListCache } from "./list-cache";
import type { State } from "../shared/model";
import { READS_PUSH_MS, type EntryPatch, type ListEntry, type ReadStamps } from "../shared/list";
import { homePart, homeSent, type HomePart, type HomeSent } from "../shared/home-parts";

/**
 * Pushes instead of client polling (Paseo 0.16 subscriptions, plan item 6). A feed is one shared serve per topic: a
 * change in state the worker already holds (a store save, a tick, a settings write) calls `changed()`, the feed reads
 * its value once, and pushes it only to subscribers whose last value differs. An unchanged change pushes nothing, and
 * nothing here runs on a timer of its own: no polling on the server, no per-subscriber timers.
 */
type Push<E> = (event: E) => Promise<void>;

export class ValueFeed<E> {
  private subs = new Set<{ push: Push<E>; key: string | null }>();
  private reading: Promise<void> | null = null;
  private again = false;
  constructor(private o: {
    read: () => Promise<E>;
    /** What a subscriber would see: two values with the same key push nothing. */
    key?: (value: E) => string;
    /** The first subscriber arrived, or the last one left (start or stop a watcher that only matters while watched). */
    onFirst?: () => void; onLast?: () => void;
  }) {}
  get size() { return this.subs.size; }
  private key(value: E) { return this.o.key ? this.o.key(value) : JSON.stringify(value); }

  /**
   * Serves one subscriber: the current value at once, then each change, until the returned cleanup runs (a subscription's
   * cleanup, server/subscription.ts). Never throws; a second cleanup does nothing. The first
   * value goes out through the same pass as every change (a-delta-feed-heals-itself, invariant 290): a first read of
   * its own could resolve after a change's newer read and land last, leaving the subscriber on the older value.
   */
  serve(push: Push<E>): () => void {
    const sub = { push, key: null as string | null };
    this.subs.add(sub);
    if (this.subs.size === 1) this.o.onFirst?.();
    void this.changed();
    return () => { if (this.subs.delete(sub) && !this.subs.size) this.o.onLast?.(); };
  }

  /** Something the value is made of may have changed. Calls during a read coalesce into one more read. */
  changed(): Promise<void> {
    if (!this.subs.size) return Promise.resolve();
    if (this.reading) { this.again = true; return this.reading; }
    this.reading = (async () => {
      do {
        this.again = false;
        const value = await this.o.read();
        const key = this.key(value);
        await Promise.all([...this.subs].map(sub => {
          if (sub.key === key) return undefined;
          sub.key = key;
          // A push that didn't go out isn't held: the next change pushes again, even an unchanged value.
          return sub.push(value).catch(() => { sub.key = null; });
        }));
      } while (this.again && this.subs.size);
    })().catch(() => undefined).finally(() => { this.reading = null; });
    return this.reading;
  }
}

/**
 * Home's feed (home-feed-sends-what-moved): one read per change like `ValueFeed`, but a subscriber that asked for parts
 * (`patch`) gets its first value whole and then only what moved since the last one it was sent (shared/home-parts.ts).
 * Home's value holds every More context ask, so on a big install a whole value was some 370 KB for one moved field.
 * A push that didn't go out makes that subscriber's next one whole (a-delta-feed-heals-itself, invariant 290).
 */
export class HomeFeed {
  private subs = new Set<{ push: Push<Record<string, unknown> | HomePart>; patch: boolean; sent: HomeSent | null; seq: number }>();
  private reading: Promise<void> | null = null;
  private again = false;
  constructor(private o: { read: () => Promise<Record<string, unknown>>; onFirst?: () => void; onLast?: () => void }) {}
  get size() { return this.subs.size; }

  serve(push: Push<Record<string, unknown> | HomePart>, opts: { patch?: boolean } = {}): () => void {
    const sub = { push, patch: !!opts.patch, sent: null as HomeSent | null, seq: 0 };
    this.subs.add(sub);
    if (this.subs.size === 1) this.o.onFirst?.();
    void this.changed();
    return () => { if (this.subs.delete(sub) && !this.subs.size) this.o.onLast?.(); };
  }

  changed(): Promise<void> {
    if (!this.subs.size) return Promise.resolve();
    if (this.reading) { this.again = true; return this.reading; }
    this.reading = (async () => {
      do {
        this.again = false;
        const value = await this.o.read();
        const now = homeSent(value);
        // Subscribers that were last sent the same value share one part: worked out once.
        const parts = new Map<HomeSent, HomePart | null>();
        await Promise.all([...this.subs].map(sub => {
          const was = sub.sent;
          if (was && !parts.has(was)) parts.set(was, homePart(was, now, value, 0));
          const part = was ? parts.get(was)! : null;
          if (was && !part) return undefined;
          sub.sent = now;
          const event = part && sub.patch ? { ...part, seq: ++sub.seq } : sub.patch ? { ...value, seq: sub.seq = 0 } : value;
          return sub.push(event).catch(() => { sub.sent = null; });
        }));
      } while (this.again && this.subs.size);
    })().catch(() => undefined).finally(() => { this.reading = null; });
    return this.reading;
  }
}

export type WorkspacesEvent = { revision: number; since?: number; full: boolean; workspaces: ListEntry[]; patches?: EntryPatch[]; removed: string[]; reads: Record<string, ReadStamps>; error: string | null };

/**
 * follow.list as a feed: each subscriber holds a revision, and a change sends it only the workspaces changed since,
 * computed once per distinct revision (normally one, since every subscriber is caught up). The worker's error rides
 * along, so a banner appears or clears without a poll.
 *
 * Read stamps never count (invariant 140): a change that moved only read stamps (ListCache's `stampsOnly`) goes to a
 * subscriber at most once per READS_PUSH_MS. A held one isn't lost: the subscriber keeps its revision, so its next push
 * (the next change after the window, with or without new entries) carries every stamp that moved since. No timer: the
 * worker's own ticks call `changed()`. A read the developer asked for (follow.refresh, also what opening a workspace
 * sends) passes `readsNow`, so its stamps arrive when it lands: the open view's "Checked" line moves without a re-read
 * of the workspace (invariant 150).
 */
export class WorkspacesFeed {
  private subs = new Set<{ push: Push<WorkspacesEvent>; revision: number | undefined; error: string | null; readsAt: number; patch: boolean; first: boolean }>();
  private reading: Promise<void> | null = null;
  private again = false;
  /** The next pass sends held read stamps at once: a read the developer asked for (follow.refresh) shows when it lands. */
  private readsNow = false;
  constructor(private cache: ListCache, private state: () => Promise<State>, private error: () => string | null, private now: () => number = Date.now) {}
  get size() { return this.subs.size; }

  /**
   * `patch`: the client applies changes inside an entry (invariant 253); an older client gets whole entries. The first
   * answer goes out through the one pass, like every change (a-delta-feed-heals-itself, invariant 290), so it never
   * lands after a newer one. Served until the returned cleanup runs.
   */
  serve(since: number | undefined, push: Push<WorkspacesEvent>, opts: { patch?: boolean } = {}): () => void {
    const sub = { push, revision: since, error: null as string | null, readsAt: this.now(), patch: !!opts.patch, first: true };
    this.subs.add(sub);
    void this.changed();
    return () => { this.subs.delete(sub); };
  }

  changed(opts: { readsNow?: boolean } = {}): Promise<void> {
    if (opts.readsNow) this.readsNow = true;
    if (!this.subs.size) { this.readsNow = false; return Promise.resolve(); }
    if (this.reading) { this.again = true; return this.reading; }
    this.reading = (async () => {
      do {
        this.again = false;
        const readsNow = this.readsNow; this.readsNow = false;
        const state = await this.state();
        const error = this.error();
        const answers = new Map<string, ReturnType<ListCache["answer"]>>();
        await Promise.all([...this.subs].map(sub => {
          const key = `${sub.revision}:${sub.patch}`;
          let answer = answers.get(key);
          if (!answer) { answer = this.cache.answer(state, sub.revision, { patch: sub.patch }); answers.set(key, answer); }
          const first = sub.first; sub.first = false;
          const empty = !answer.full && !answer.workspaces.length && !answer.patches?.length && !answer.removed.length && !Object.keys(answer.reads).length;
          if (!first && empty && sub.error === error) { sub.revision = answer.revision; return undefined; }
          // Only read stamps moved: hold them (keeping the revision) until the window is up.
          if (!first && answer.stampsOnly && !readsNow && sub.error === error && this.now() - sub.readsAt < READS_PUSH_MS) return undefined;
          sub.revision = answer.revision; sub.error = error;
          if (Object.keys(answer.reads).length) sub.readsAt = this.now();
          const { stampsOnly: _s, ...event } = answer;
          // A push that didn't go out: the subscriber holds an older copy than its revision says, so the next push is
          // whole (a-delta-feed-heals-itself). The client checks `since` too, for an event lost after it left.
          return sub.push({ ...event, error }).catch(() => { sub.revision = undefined; });
        }));
      } while (this.again && this.subs.size);
    })().catch(() => undefined).finally(() => { this.reading = null; });
    return this.reading;
  }
}
