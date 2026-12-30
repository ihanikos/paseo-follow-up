import { createHash } from "node:crypto";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere, NotRead } from "./kept-file";
import { backoffMs, TRANSPORT_OFF, type TransportStatus } from "../shared/channel";
import { redact, TelegramError, telegramApi, type TelegramApi, type TgUpdate } from "./telegram-api";

/**
 * The one Telegram long poller in the worker (docs/channels.md#transport). One `getUpdates` request is open at a time,
 * whatever the number of agents or windows; with no token nothing runs at all (no timer, no request) until `wake()`.
 *
 * - **Nothing lost, nothing twice.** Each poll's updates are first written to a journal (`inbox.json`, atomic, deduped
 *   by `update_id`), and only then does the offset move past them. The journal is drained in order: an update is
 *   handed to `onUpdate` and marked done after it returns. A throw or a crash leaves it pending, and it's tried again
 *   (with backoff, and on the next start), never dropped; an update Telegram sends twice or late is recognised by its
 *   id and handled once. After `MAX_TRIES` failures an update is set aside as `failed` (kept, counted, logged) so one
 *   bad message never blocks the ones behind it.
 * - **Per bot.** The journal and the offset are keyed by a one-way hash of the token: update ids are per bot. A renewed
 *   token of the same bot takes both over (`renew`).
 * - **Backoff.** A failed request waits `backoffMs(failures)` (1 s doubling to 60 s, jittered); Telegram's 429
 *   `retry_after` wins when it is longer. 409 (another poller or a webhook holds the bot) waits the maximum.
 *   401/404 (the token was revoked or is wrong) stops polling until `wake()`; a wrong token never hammers Telegram.
 * - **Secrets.** The token is read through `token()` for each request and never stored here; every error and log
 *   line goes through `redact`.
 */
export type PollerOptions = {
  token: () => Promise<string | null>;
  /** One update; done once it returns. A throw leaves it pending for another try. */
  onUpdate: (update: TgUpdate) => Promise<void>;
  /** Where the offset and the journal are kept (Follow-up's data dir). */
  offsetFile: string;
  journalFile: string;
  api?: (token: string) => TelegramApi;
  /** The long-poll wait Telegram holds a request open for, in seconds. */
  timeoutS?: number;
  backoff?: { min: number; max: number };
  log?: (line: string) => void;
  now?: () => number;
  random?: () => number;
};

export const MAX_TRIES = 5;
/** How long stopping waits for the update being handled to finish and be marked done. */
export const STOP_WAIT_MS = 2_000;
/** Done update ids kept for dedupe: far more than Telegram ever redelivers (it keeps updates 24 h, 100 a poll). */
export const DONE_KEPT = 1000;

/** Whose file it is: the token's `botKey`, and the one it had before the last renewal, in case the token's own file wasn't written after it. */
type Owner = { bot: string; was?: string };
type Saved = { version: 1; offset: number } & Owner;
type Entry = { update: TgUpdate; tries: number; state: "pending" | "failed"; at: number; error?: string; /** Failed reads in a row (NotRead): they only make the wait longer, and are no try of its own. */ unread?: number };
type Journal = { version: 1; entries: Entry[]; done: number[] } & Owner;

/** A short, one-way id for a token: tells bots apart without keeping the token. */
export const botKey = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 16);

const owns = (file: Owner, key: string) => file.bot === key || file.was === key;

export class TelegramPoller {
  private status_: TransportStatus = { ...TRANSPORT_OFF };
  private running = false;
  private loop: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private wakeUp: (() => void) | null = null;
  private journal: Journal | null = null;
  private draining: Promise<void> | null = null;
  private drainAgain = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly timeoutS: number;
  private readonly backoff: { min: number; max: number };
  constructor(private readonly o: PollerOptions) {
    this.timeoutS = o.timeoutS ?? 50;
    this.backoff = o.backoff ?? { min: 1_000, max: 60_000 };
  }

  status(): TransportStatus { return { ...this.status_ }; }

  /** Updates waiting in the journal, and the ones set aside after `MAX_TRIES`. */
  async backlog(): Promise<{ pending: number; failed: number }> {
    const entries = this.journal?.entries ?? [];
    return { pending: entries.filter(e => e.state === "pending").length, failed: entries.filter(e => e.state === "failed").length };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run().catch(error => { this.o.log?.(`telegram poller stopped: ${String((error as Error)?.message ?? error)}`); });
  }

  /** Re-read the token now: after connect, disconnect or a token change, and to retry after `unauthorized`. */
  wake(): void {
    // A status read right after a new token never says the old one's refusal.
    if (this.running && this.status_.state === "unauthorized") this.status_ = { ...TRANSPORT_OFF, state: "polling" };
    this.abort?.abort();
    this.wakeUp?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.wake();
    await this.loop;
    this.loop = null;
    // A drain in progress stops after its current update (`running` is false). Stopping waits for it at most
    // STOP_WAIT_MS, never on a stuck handler (invariant 10): what it leaves pending is handled on the next start.
    const draining = this.draining;
    if (draining) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([draining, new Promise<void>(resolve => { timer = setTimeout(resolve, STOP_WAIT_MS); })]);
      clearTimeout(timer);
    }
  }

  private async run(): Promise<void> {
    let lastToken: string | null = null;
    let offset: number | undefined;
    let unread = 0, before: TransportStatus | null = null;
    while (this.running) {
      let token: string | null, now = true;
      try {
        token = await this.o.token();
        // Under the lock, and only if it's still the token: a renewal rewrites both files and the token as one step.
        if (token && token !== lastToken) now = await this.locked(async () => {
          if (await this.o.token() !== token) return false;
          const key = botKey(token!), journal = await this.journalOf(key);
          offset = await this.readOffset(key);
          this.journal = journal;
          return true;
        });
      } catch (error) {
        // Not "no bot": it can't be known now, so it is asked again (a-failed-read-is-not-nothing).
        if (!this.running) break;
        before ??= this.status_;
        const wait = backoffMs(++unread, { ...this.backoff, random: this.o.random }), text = String((error as Error)?.message ?? error), lastError = lastToken ? redact(text, lastToken) : text;
        this.status_ = { ...this.status_, state: "backoff", failures: unread, lastError, retryInMs: wait };
        this.o.log?.(`telegram: ${lastError}; retrying in ${Math.round(wait / 1000)} s`);
        await this.idle(wait);
        continue;
      }
      if (before) { this.status_ = before; before = null; unread = 0; }
      if (!token) { this.status_ = { ...TRANSPORT_OFF }; lastToken = null; this.journal = null; await this.idle(); continue; }
      if (token !== lastToken) {
        if (!now) continue;
        lastToken = token;
        this.status_ = { ...TRANSPORT_OFF, state: "polling" };
        this.drain(token); // what a crash or a throw left pending
      }
      if (this.status_.state === "unauthorized") { await this.idle(); lastToken = null; continue; }
      const api = (this.o.api ?? (t => telegramApi({ token: t })))(token);
      this.abort = new AbortController();
      try {
        this.status_ = { ...this.status_, state: "polling", retryInMs: null };
        const updates = await api.getUpdates({ ...(offset !== undefined ? { offset } : {}), timeout: this.timeoutS, allowed_updates: ["message", "callback_query"] }, this.abort.signal);
        this.status_ = { state: "polling", failures: 0, lastError: null, lastOkAt: (this.o.now ?? Date.now)(), retryInMs: null };
        if (updates.length) {
          // The journal first, then the offset: a crash between them only means Telegram sends them again (deduped).
          await this.record(token, updates);
          offset = Math.max(...updates.map(u => u.update_id)) + 1;
          await this.locked(() => this.saveOffset(token, offset!));
          this.drain(token);
        }
      } catch (error) {
        if (!this.running) break;
        if (this.abort.signal.aborted) continue; // woken: read the token again
        const e = error instanceof TelegramError ? error : new TelegramError(0, String((error as Error)?.message ?? error));
        const lastError = redact(e.message, token);
        const failures = this.status_.failures + 1;
        if (e.unauthorized) {
          this.status_ = { ...this.status_, state: "unauthorized", failures, lastError, retryInMs: null };
          this.o.log?.(`telegram: ${lastError}; polling stops until the token changes`);
          continue;
        }
        const wait = e.conflict ? this.backoff.max : Math.max(backoffMs(failures, { ...this.backoff, random: this.o.random }), (e.retryAfterS ?? 0) * 1000);
        this.status_ = { ...this.status_, state: e.conflict ? "conflict" : "backoff", failures, lastError, retryInMs: wait };
        this.o.log?.(`telegram: ${lastError}; retrying in ${Math.round(wait / 1000)} s`);
        await this.idle(wait);
      } finally { this.abort = null; }
    }
    this.status_ = { ...TRANSPORT_OFF };
  }

  /**
   * The same bot under a new token (BotFather's /revoke): what still waits in the journal, what was handled and the
   * offset stay, under the new token's key. `commit` writes the token, last: until it has, the old token finds both too.
   */
  async renew(from: string, token: string, commit: () => Promise<void>): Promise<void> {
    await this.locked(async () => {
      const owner: Owner = { bot: botKey(token), was: from };
      const j = await this.journalOf(from), offset = await this.readOffset(from);
      // The same object a drain in progress holds: what it marks done lands in the journal the new token reads.
      await this.saveJournal(Object.assign(j, owner));
      if (offset !== undefined) await writeFileAtomic(this.o.offsetFile, JSON.stringify({ version: 1, offset, ...owner } satisfies Saved), { mkdir: true });
      await commit();
    });
  }

  /** Add new updates to the journal (skipping ids already pending, failed or done) and save it. */
  private async record(token: string, updates: TgUpdate[]): Promise<void> {
    await this.locked(async () => {
      const j = this.journal ??= this.emptyJournal(botKey(token));
      const known = new Set([...j.done, ...j.entries.map(e => e.update.update_id)]);
      const fresh = updates.filter(u => !known.has(u.update_id) && (known.add(u.update_id), true));
      if (!fresh.length) return;
      j.entries.push(...fresh.map(update => ({ update, tries: 0, state: "pending" as const, at: (this.o.now ?? Date.now)() })));
      j.entries.sort((a, b) => a.update.update_id - b.update.update_id);
      await this.saveJournal(j);
    });
  }

  /** Hand pending updates to `onUpdate` in order, one at a time; one drain runs at once. */
  private drain(token: string): void {
    if (this.draining) { this.drainAgain = true; return; }
    this.draining = (async () => {
      do {
        this.drainAgain = false;
        while (this.running) {
          const j = this.journal;
          const entry = j?.entries.find(e => e.state === "pending");
          if (!j || !entry) break;
          try {
            await this.o.onUpdate(entry.update);
            await this.locked(async () => {
              j.entries = j.entries.filter(e => e !== entry);
              j.done = [...j.done, entry.update.update_id].slice(-DONE_KEPT);
              await this.saveJournal(j);
            });
          } catch (error) {
            const message = redact(String((error as Error)?.message ?? error), token).slice(0, 200);
            // What couldn't be read is no fault of the message's: it is never set aside for that.
            if (error instanceof NotRead) entry.unread = (entry.unread ?? 0) + 1; else { entry.tries++; delete entry.unread; }
            entry.error = message;
            if (entry.tries >= MAX_TRIES) entry.state = "failed";
            await this.locked(() => this.saveJournal(j));
            this.o.log?.(`telegram: handling update ${entry.update.update_id} failed (try ${entry.unread ?? entry.tries}): ${message}${entry.state === "failed" ? "; set aside" : ""}`);
            if (entry.state === "pending") { this.retryLater(token, entry.unread ?? entry.tries); return; }
          }
        }
      } while (this.drainAgain && this.running);
    })().catch(error => { this.o.log?.(`telegram: draining stopped: ${redact(String((error as Error)?.message ?? error), token)}`); this.retryLater(token, 1); })
      .finally(() => { this.draining = null; });
  }

  private retryLater(token: string, tries: number): void {
    if (this.retryTimer || !this.running) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; if (this.running) this.drain(token); }, backoffMs(tries, { ...this.backoff, random: this.o.random }));
  }

  /** Wait for `wake()` or `stop()`, or `ms` when given. No timer while unconfigured. */
  private idle(ms?: number): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise(resolve => {
      const timer = ms === undefined ? null : setTimeout(done, ms);
      const self = this;
      function done() { if (timer) clearTimeout(timer); if (self.wakeUp === done) self.wakeUp = null; resolve(); }
      this.wakeUp = done;
    });
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private emptyJournal(key: string): Journal { return { version: 1, bot: key, entries: [], done: [] }; }

  /** The journal of the token with this key: the one in memory when it's that token's (a drain may hold it), else the file's. */
  private async journalOf(key: string): Promise<Journal> {
    if (this.journal && owns(this.journal, key)) return this.journal;
    const j = await jsonIfThere<Journal>(this.o.journalFile);
    return j?.version === 1 && owns(j, key) && Array.isArray(j.entries) && Array.isArray(j.done) ? j : this.emptyJournal(key);
  }

  private async saveJournal(j: Journal): Promise<void> {
    await writeFileAtomic(this.o.journalFile, JSON.stringify(j), { mkdir: true });
  }

  private async readOffset(key: string): Promise<number | undefined> {
    const saved = await jsonIfThere<Saved>(this.o.offsetFile);
    return saved?.version === 1 && owns(saved, key) && Number.isSafeInteger(saved.offset) ? saved.offset : undefined;
  }

  private async saveOffset(token: string, offset: number): Promise<void> {
    // A poll that was out during a renewal saves under the key its journal has by now.
    const j = this.journal, saved: Saved = { version: 1, offset, bot: j?.bot ?? botKey(token), ...(j?.was ? { was: j.was } : {}) };
    await writeFileAtomic(this.o.offsetFile, JSON.stringify(saved), { mkdir: true }).catch(error => this.o.log?.(`telegram: saving the offset failed: ${redact(String((error as Error)?.message ?? error), token)}`));
  }
}
