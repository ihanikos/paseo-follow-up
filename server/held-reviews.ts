/**
 * Reviews held for UNDO_MS before they are sent (docs/prs.md, "A review held for Undo"; invariant 1442). GitHub can't take a
 * review back, so the worker keeps a finished one for 8 seconds, and Undo in that time means it never went.
 *
 * The worker owns the wait, not the page: closing the app, leaving the page or a reload of the plugin changes nothing.
 * `pr-review-held.json` holds what waits, and each record moves one way only:
 *
 *   held -> sending -> sent, or returned (with why; the words are still the PR's unsent review).
 *
 * Sent once, never twice: `sending` is on disk before GitHub is asked, together with what tells this review from the
 * developer's others there (a reply on a thread is a review too). When it isn't known whether GitHub took one (the worker
 * stopped or the connection broke in the middle), it stays `sending` until GitHub can't be working on it any more, then
 * GitHub is asked whether this very review is there, and asked again until it answers.
 *
 * A comment sent by itself (`one-comment-goes-by-itself`) is held the same way, as a review of that one comment: its record is its own,
 * under `heldKey`, so the rest of the review can still be written. It leaves no record once it is there.
 */
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { realTimers, type Timers } from "./delivery";
import { WriteBehind } from "./write-behind";
import { cacheAge } from "../shared/cache-age";
import { checkRecords, readRecords } from "./kept-records";
import { UNDO_MS } from "../shared/pr-undo";
import { heldKey, heldReviewSchema, heldView, type HeldFile, type HeldReview, type HeldView, type ReviewEvent } from "../shared/pr-review";

/** What GitHub says about a review whose sending was cut off. `why`: nobody can tell, so it goes back with that. */
export type Arrived = { sent: true; url: string | null } | { sent: false; why?: string };
/** What finds this review among the developer's others there. The first is saved right before the first write, `review` alone once it is known. */
export type Mark = Partial<Pick<HeldReview, "before" | "since" | "words" | "review" | "head">>;
/** GitHub couldn't be asked whether an earlier try arrived, so nothing was written. */
export class NotAsked extends Error {}
/** GitHub answered no: there is nothing to look for. */
export class Refused extends Error {}
export type HeldReviewsDeps = {
  dir: string;
  now: () => number;
  timers?: Timers;
  /**
   * Sends one review. It calls `writing`, and waits for it, right before its first write. One that was being sent before
   * (`before` is there) is looked for first, in the same read: found, it is the answer and nothing is written.
   */
  send: (h: HeldReview, writing: (mark: Mark) => Promise<void>) => Promise<{ url: string | null; comments?: number }>;
  /** Whether a review that was being sent is on GitHub. Throws while GitHub can't be asked. */
  arrived: (h: HeldReview) => Promise<Arrived>;
};
/** How long an answer about a sent review is kept, for a page that comes back to it, and how many. */
export const SETTLED_KEEP_MS = 24 * 60 * 60_000;
export const SETTLED_KEEP = 200;
/** GitHub ends a request after 10 seconds, so one nobody saw the end of (a start, a broken connection) may land until then: ask this much later. */
export const LANDING_MS = 12_000;
/** Waits between questions to a GitHub that doesn't answer whether it has the review. The last one repeats. */
export const ASK_AGAIN_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000];
/** Ids remembered of holds that were taken back or went, so a late hold or Undo still finds out. */
const IDS_KEEP = 500;
/** Where the file keeps them, beside the reviews: no PR's key, and an older worker passes it over. */
const IDS = "ids";
export const ON_ITS_WAY = "This review is already on its way to GitHub.";
export const ABOUT_TO_GO = "This review is about to be sent. Undo it first to change it.";
export const COMMENT_ON_ITS_WAY = "This comment is already on its way to GitHub.";
export const COMMENT_ABOUT_TO_GO = "This comment is about to be sent. Undo it first to change it.";

export class HeldReviews {
  private value: HeldFile | null = null;
  private loading: Promise<void> | null = null;
  private store: WriteBehind<HeldFile>;
  private timers: Timers;
  private timer: unknown = null;
  /** One send at a time, so a fast session never writes to GitHub in parallel. */
  private tail: Promise<void> = Promise.resolve();
  private busy = new Set<string>();
  /** When to look next for one that was cut off. `failed`: what sending said; absent when a worker before this one was sending it. */
  private asks = new Map<string, { at: number; tries: number; failed?: string }>();
  private stopped = false;
  /** Holds an Undo took back, also one that hadn't arrived yet: that one is stopped when it does. */
  private taken = new Set<string>();
  /** Holds that went to GitHub: an Undo naming one is too late, whatever waits on its PR now. */
  private wentOut = new Set<string>();
  /** Comments of a review that were deleted or went with it, each with a hash of its last words: one added again because its answer was lost stays gone. */
  private gone = new Set<string>();
  constructor(private d: HeldReviewsDeps) {
    this.timers = d.timers ?? realTimers;
    this.store = new WriteBehind<HeldFile>({ path: this.path, encode: v => JSON.stringify({ ...v, [IDS]: { taken: [...this.taken], went: [...this.wentOut], gone: [...this.gone] } }), forget: () => { this.value = null; this.loading = null; } });
  }

  private get path() { return join(this.d.dir, "pr-review-held.json"); }
  private async load(): Promise<HeldFile> {
    await (this.loading ??= (async () => {
      const { records: file, rest, found } = await this.store.reading(readRecords<HeldReview>(this.path, heldReviewSchema as never, { also: IDS }));
      const ids = rest as { taken?: unknown; went?: unknown; gone?: unknown } | undefined;
      for (const [to, from] of [[this.taken, ids?.taken], [this.wentOut, ids?.went], [this.gone, ids?.gone]] as const) if (Array.isArray(from)) for (const id of from) if (typeof id === "string") remember(to, id);
      // Without `before` nothing was asked of GitHub yet: it still waits.
      for (const [key, h] of Object.entries(file)) if (h.state === "sending" && h.before === undefined) file[key] = { ...h, state: "held" };
      this.value = file;
      for (const h of Object.values(file)) if (h.state === "sent") this.wentOut.add(h.id);
      if (found) this.store.set({ ...file });
      for (const h of Object.values(file)) if (h.state === "sending") this.asks.set(h.key, { at: this.d.now() + LANDING_MS, tries: 0 });
    })().catch(e => { this.loading = null; throw e; }));
    return this.value!;
  }
  /** Throws while the file can't be read. Once it was, no later call here can fail on it. */
  async ready(): Promise<void> { await this.load(); }
  /** Picks up what an earlier worker held (the worker's start). A file that can't be read now is read again a little later each time. */
  async start(tries = 0): Promise<void> {
    try { await this.load(); } catch (e) {
      console.warn(`[follow-up] ${message(e)}`);
      if (!this.stopped) this.timer = this.timers.set(() => { this.timer = null; void this.start(tries + 1); }, ASK_AGAIN_MS[Math.min(tries, ASK_AGAIN_MS.length - 1)]!);
      return;
    }
    this.arm();
  }

  private put(key: string, h: HeldReview | null) {
    const next = { ...this.value };
    if (h && !(h.comment && h.state === "sent")) next[key] = h; else delete next[key];
    checkRecords(this.value ?? {}, next, heldReviewSchema as never);
    if (h?.state === "sent") remember(this.wentOut, h.id);
    const settled = Object.values(next).filter(x => x.state === "sent").sort((a, b) => b.at - a.at);
    settled.forEach((x, i) => { if (i >= SETTLED_KEEP || cacheAge(this.d.now(), x.at) > SETTLED_KEEP_MS) delete next[x.key]; });
    this.value = next; this.store.set(next);
  }

  async get(key: string): Promise<HeldReview | null> { return (await this.load())[key] ?? null; }
  async view(key: string): Promise<HeldView | null> { const h = await this.get(key); return h && heldView(h, this.d.now()); }
  /** Every record, newest first: what still waits, what went and what came back. */
  async list(): Promise<(HeldView & { key: string })[]> {
    return Object.values(await this.load()).sort((a, b) => b.at - a.at).map(h => ({ key: h.key, ...heldView(h, this.d.now()) }));
  }
  /** The PRs whose review waits or is going right now: nothing else may review them meanwhile. */
  async pending(): Promise<string[]> { return Object.values(await this.load()).filter(h => !h.comment && waits(h)).map(h => h.key); }
  /** The comments of a PR that are sent by themselves, and those that came back. */
  async ones(key: string): Promise<Map<string, HeldReview>> { return new Map(Object.values(await this.load()).flatMap(h => h.comment && h.key === heldKey(key, h.comment) ? [[h.comment, h] as const] : [])); }
  /** Those of them that wait or are going. */
  async alone(key: string): Promise<string[]> { return [...await this.ones(key)].flatMap(([id, h]) => waits(h) ? [id] : []); }
  /** Runs when nothing is being sent, and nothing is sent until it ends. */
  inLine<T>(run: () => Promise<T>): Promise<T> { const out = this.tail.then(run); this.tail = out.then(() => undefined, () => undefined); return out; }

  /** The hash of the words a comment of this PR had when it was deleted or sent; null: it wasn't. */
  async goneWords(key: string, id: string): Promise<string | null> { await this.load(); const of = `${key} ${id} `; return [...this.gone].find(x => x.startsWith(of))?.slice(of.length) ?? null; }
  async isGone(id: string): Promise<boolean> { await this.load(); return this.gone.has(id); }
  async forgo(comments: readonly string[]): Promise<void> { await this.load(); for (const id of comments) remember(this.gone, id); this.store.set({ ...this.value }); }
  /** Whether an Undo already took this hold back. */
  isTaken(id: string): boolean { return this.taken.has(id); }
  /** Holds a review; a second one for the same PR replaces it and starts the wait again. One taken back before it arrived never waits. */
  async hold(r: { key: string; event: ReviewEvent; head: string; summary: string; by: string; byName?: string; id?: string; comment?: string; left?: string[] }): Promise<void> {
    const was = (await this.load())[r.key], id = r.id ?? randomUUID().slice(0, 12);
    if (this.taken.has(id) || this.wentOut.has(id) || was?.id === id) return;
    if (was?.state === "sending") throw new Error(ON_ITS_WAY);
    const at = this.d.now();
    this.put(r.key, { ...r, id, state: "held", at, sendAt: at + UNDO_MS });
    this.arm();
  }
  /** One that is on GitHub before it was held: it has gone, under its own name. */
  async found(h: HeldReview): Promise<void> { await this.load(); this.put(h.key, { ...h, state: "sent", at: this.d.now() }); }
  /**
   * Undo: the review never went, and its words stay the PR's unsent review. With `id` it takes back that very hold and
   * never another one that waits there now (a second window's): false when that one went, is going or came back.
   */
  async undo(key: string, id?: string): Promise<boolean> {
    const h = (await this.load())[key];
    if (id !== undefined && h?.id !== id) { if (this.wentOut.has(id)) return false; remember(this.taken, id); this.store.set({ ...this.value }); return true; }
    if (h?.state !== "held") {
      if (id !== undefined) return false;
      throw new Error(h?.state === "sending" ? h.comment ? COMMENT_ON_ITS_WAY : ON_ITS_WAY : h?.state === "sent" ? "That review was already sent; GitHub can't take it back." : "No review is waiting to be sent on this PR.");
    }
    remember(this.taken, h.id); this.put(key, null); this.arm(); return true;
  }
  /** Forgets one that came back or went (a new review is written, or its PR is closed). One that waits or is going stays. */
  async clear(key: string): Promise<void> { const h = (await this.load())[key]; if (h?.state === "returned" || h?.state === "sent") this.put(key, null); }

  // ---------- the wait ----------

  private arm() {
    if (this.timer) { this.timers.clear(this.timer); this.timer = null; }
    if (this.stopped || !this.value) return;
    const now = this.d.now(); let wait = Infinity;
    for (const h of Object.values(this.value)) {
      if (this.busy.has(h.key)) continue;
      // Never longer than the wait itself: a clock set back would hold it for as long.
      if (h.state === "held") wait = Math.min(wait, Math.min(Math.max(h.sendAt - now, 0), UNDO_MS));
      if (h.state === "sending") wait = Math.min(wait, Math.max((this.asks.get(h.key)?.at ?? now) - now, 0));
    }
    if (wait !== Infinity) this.timer = this.timers.set(() => { this.timer = null; this.due(); }, wait);
  }
  private due() {
    const now = this.d.now();
    for (const h of Object.values(this.value ?? {})) {
      if (this.busy.has(h.key)) continue;
      if (h.state === "held" ? h.sendAt > now && h.sendAt - now <= UNDO_MS : h.state !== "sending" || (this.asks.get(h.key)?.at ?? 0) > now) continue;
      this.busy.add(h.key);
      this.tail = this.tail.then(() => this.run(h.key, h.id)).catch(() => undefined).finally(() => { this.busy.delete(h.key); this.arm(); });
    }
    this.arm();
  }
  private async run(key: string, id: string) {
    const h = this.value?.[key];
    // Undone or replaced while it stood in line; a stopped worker leaves it to the next one.
    if (this.stopped || !h || h.id !== id) return;
    const failed = this.asks.get(key)?.failed;
    if (h.state === "sending" && failed !== undefined) return this.ask(h, failed);
    // One the last worker was sending goes now, unless the read before it finds it there.
    if (h.state === "held" || h.state === "sending") return this.send(h);
  }
  private async send(h: HeldReview) {
    let writing = false;
    const now: HeldReview = { ...h, state: "sending" };
    // From here Undo says it's too late. On disk it is still `held` until GitHub is about to be asked.
    this.value = { ...this.value, [h.key]: now };
    try {
      const out = await this.d.send(h, async mark => {
        // A worker told to stop before the write leaves it on disk as it was: the next one sends it.
        if (this.stopped && !writing) throw new Stopped();
        this.put(h.key, { ...this.value![h.key]!, ...mark }); await this.store.flush(); writing = true;
      });
      this.asks.delete(h.key);
      this.put(h.key, { ...now, state: "sent", at: this.d.now(), url: out.url, ...(out.comments !== undefined ? { comments: out.comments } : {}) });
    } catch (e) {
      if (e instanceof Stopped) { this.value = { ...this.value, [h.key]: h }; return; }
      if (e instanceof NotAsked) { this.later(h.key); return; }
      // A second try may be refused because the first arrived after all, so that is looked up.
      if (!writing || (e instanceof Refused && h.before === undefined)) { this.back(now, message(e)); return; }
      this.asks.set(h.key, { at: this.d.now() + LANDING_MS, tries: 0, failed: message(e) });
    }
  }
  /** GitHub didn't say whether it has it: ask again, a little later each time. */
  private later(key: string) {
    const last = this.asks.get(key); const tries = last?.tries ?? 0;
    this.asks.set(key, { ...last, at: this.d.now() + ASK_AGAIN_MS[Math.min(tries, ASK_AGAIN_MS.length - 1)]!, tries: tries + 1 });
  }
  /**
   * The next one goes on in the review open on GitHub. Another that started it and never heard the end of it didn't go, then:
   * it comes back, or it would be taken for sent once that review is. False while its request may still be on the way.
   */
  async takeOver(review: string, key: string): Promise<boolean> {
    const h = Object.values(await this.load()).find(x => x.key !== key && x.state === "sending" && x.review === review), asked = h && this.asks.get(h.key);
    if (asked && asked.at > this.d.now()) return false;
    if (h) this.back(h, asked?.failed ?? "GitHub didn't answer.");
    return true;
  }
  private back(h: HeldReview, why: string) { this.asks.delete(h.key); this.put(h.key, { ...h, state: "returned", at: this.d.now(), why: why.slice(0, 500) }); }
  /** Whether GitHub has one whose sending failed with `failed`: sent if so, else back with why. */
  private async ask(h: HeldReview, failed: string) {
    let there: Arrived;
    try { there = await this.d.arrived(h); } catch { this.later(h.key); return; }
    this.asks.delete(h.key);
    if (there.sent) this.put(h.key, { ...h, state: "sent", at: this.d.now(), url: there.url });
    else this.back(h, there.why ?? failed);
  }

  /** No send starts from here on. */
  stop() { this.stopped = true; if (this.timer) this.timers.clear(this.timer); this.timer = null; }
  async flush() { await this.store.flush(); }
  /** Stops, lets the one being sent end (the caller bounds the wait) and saves. */
  async close() { this.stop(); await this.tail; await this.flush().catch(() => undefined); }
}
const waits = (h: HeldReview) => h.state === "held" || h.state === "sending";
function remember(ids: Set<string>, id: string) { ids.add(id); if (ids.size > IDS_KEEP) ids.delete(ids.values().next().value!); }
class Stopped extends Error {}
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
