import { createHash } from "node:crypto";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere, NotRead } from "./kept-file";
import { backoffMs, TRANSPORT_OFF, type SlackStatus } from "../shared/channel";
import { redactAll, SlackError, slackApi, type SlackApi } from "./slack-api";

/**
 * The one Slack Socket Mode connection in the worker (docs/channels.md#slack). The app-level token opens a WebSocket
 * (`apps.connections.open`, then the URL it returns); Slack sends each event over it in an envelope that must be
 * acked. With no token nothing runs at all (no timer, no request) until `wake()`.
 *
 * - **Nothing lost, nothing twice.** Each envelope is written to a journal (`inbox.json`, atomic) before it is acked,
 *   as Telegram's updates are before the offset moves. An envelope Slack sends again (its retry after a missed ack,
 *   or a redelivery after a reconnect) is recognised by its event's id and handled once. The journal drains in
 *   order; a throw leaves the envelope pending for another try with backoff, and after `MAX_TRIES` it's set aside
 *   (kept, counted, logged), so one bad message never blocks the rest.
 * - **Per app.** The journal is keyed by a one-way hash of the app token.
 * - **States.** `connected` once Slack says hello; `backoff` while (re)connecting after a failure, 1 s doubling to
 *   60 s with jitter (Slack's Retry-After wins when longer); `unauthorized` when Slack refuses the token: nothing runs
 *   until it changes. A Socket Mode `disconnect` (Slack refreshing the connection) reconnects at once.
 * - **One owner.** The Slack plugin can have this app instead (server/line-owner): `may` is asked before every connect,
 *   and, once there is a record of who has it, before every ack and when a move's time is up. Not allowed is `held`: no
 *   connection, while the journal still drains. A record that can't be read means no connection either.
 * - **Secrets.** The token is read through `token()` for each connection and never kept here. The socket URL carries
 *   a ticket, so it is cut out of every error and log line too.
 */

/** What the worker needs of a WebSocket (Node's global one; tests may pass their own). */
export type SocketLike = {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: { data?: unknown; code?: number }) => void): void;
};

export type Envelope = { envelope_id?: string; type: string; payload?: Record<string, any>; retry_attempt?: number };

/** `again`: when to ask again (ms), if time alone can change the answer. `recorded`: a record says who has the app. */
export type MayConnect = { may: boolean; again: number | null; recorded: boolean };

export type SocketOptions = {
  token: () => Promise<string | null>;
  /** Whether this app is Follow-up's to connect to (left out: yes). A throw means nobody knows, so nothing connects. */
  may?: () => Promise<MayConnect>;
  /** One envelope; done once it returns. A throw leaves it pending for another try. */
  onEnvelope: (envelope: Envelope) => Promise<void>;
  /** Slack's hello: the app id it carries (the "open this DM" link needs it). */
  onHello?: (appId: string | null, recorded: boolean) => unknown;
  /** Held, and everything taken before is handled: called again on every look. */
  onHeld?: () => Promise<void>;
  journalFile: string;
  api?: (token: string) => SlackApi;
  open?: (url: string) => SocketLike;
  backoff?: { min: number; max: number };
  /** How long a new socket may take to say hello before it counts as failed. */
  helloMs?: number;
  log?: (line: string) => void;
  now?: () => number;
  random?: () => number;
};

export const MAX_TRIES = 5;
export const STOP_WAIT_MS = 2_000;
export const DONE_KEPT = 1000;
export const HELLO_MS = 15_000;
/** While another plugin has the app and something taken before is still being handled here. */
const HELD_LOOK_MS = 1_000;

type Entry = { key: string; envelope: Envelope; tries: number; state: "pending" | "failed"; at: number; error?: string; /** Failed reads in a row (NotRead): they only make the wait longer, and are no try of its own. */ unread?: number };
type Journal = { version: 1; app: string; entries: Entry[]; done: string[] };

/** A short, one-way id for a token: tells apps apart without keeping the token. */
export const appKey = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 16);

/**
 * What makes two envelopes the same delivery: an event's `event_id` (Slack's retries keep it, the envelope id
 * changes), an interaction's `trigger_id`, else the envelope id.
 */
export function envelopeKey(e: Envelope): string | null {
  const p = e.payload ?? {};
  if (e.type === "events_api" && typeof p.event_id === "string") return `ev:${p.event_id}`;
  if (e.type === "interactive" && typeof p.trigger_id === "string") return `in:${p.trigger_id}`;
  return e.envelope_id ? `en:${e.envelope_id}` : null;
}

type SlackTransport = SlackStatus["transport"] & { /** Another plugin has the app: nothing connects here. */ held?: true };
const YES: MayConnect = { may: true, again: null, recorded: false };

export class SlackSocket {
  private status_: SlackTransport = { ...TRANSPORT_OFF, state: "off" };
  private running = false;
  private loop: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private current: SocketLike | null = null;
  private wakeUp: (() => void) | null = null;
  /** wake() came since the token was last read. Nothing may be waiting just then, so it is remembered, never lost. */
  private woken = false;
  private journal: Journal | null = null;
  /** Once there is a record, events are asked about and saved one after the other, in the order they came. */
  private taking: Promise<void> = Promise.resolve();
  private draining: Promise<void> | null = null;
  private drainAgain = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly backoff: { min: number; max: number };
  constructor(private readonly o: SocketOptions) {
    this.backoff = o.backoff ?? { min: 1_000, max: 60_000 };
  }

  status(): SlackTransport { return { ...this.status_ }; }

  async backlog(): Promise<{ pending: number; failed: number }> {
    const entries = this.journal?.entries ?? [];
    return { pending: entries.filter(e => e.state === "pending").length, failed: entries.filter(e => e.state === "failed").length };
  }

  /** What is saved and not handled yet. */
  waiting(): Envelope[] { return (this.journal?.entries ?? []).filter(e => e.state === "pending").map(e => e.envelope); }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run().catch(error => { this.o.log?.(`slack socket stopped: ${String((error as Error)?.message ?? error)}`); });
  }

  /** Read the token again now: after connect, disconnect or a token change, and to retry after `unauthorized`. */
  wake(): void {
    this.woken = true;
    this.abort?.abort();
    try { this.current?.close(1000); } catch { /* already closed */ }
    this.wakeUp?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.wake();
    await this.loop;
    this.loop = null;
    // What was being handled, asked about or saved: whoever reads the journal next finds it as it stays.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([this.draining, this.taking.then(() => this.lock)]), new Promise<void>(resolve => { timer = setTimeout(resolve, STOP_WAIT_MS); })]);
    clearTimeout(timer);
  }

  private async run(): Promise<void> {
    let lastToken: string | null = null;
    let unread = 0, before: SlackTransport | null = null;
    while (this.running) {
      this.woken = false;
      let token: string | null, journal: Journal | null = null;
      try {
        token = await this.o.token();
        if (token && token !== lastToken) journal = await this.readJournal(token);
      } catch (error) {
        // Not "no app": it can't be known now, so it is asked again (a-failed-read-is-not-nothing).
        if (!this.running) break;
        before ??= this.status_;
        const wait = backoffMs(++unread, { ...this.backoff, random: this.o.random }), lastError = redactAll(String((error as Error)?.message ?? error), [lastToken]);
        this.status_ = { ...this.status_, state: "backoff", failures: unread, lastError, retryInMs: wait, reason: null };
        this.o.log?.(`slack: ${lastError}; retrying in ${Math.round(wait / 1000)} s`);
        if (!this.woken) await this.idle(wait);
        continue;
      }
      if (before) { this.status_ = before.state === "connected" ? { ...before, state: "backoff" } : before; before = null; unread = 0; } // connected again once Slack says hello
      if (this.woken) { lastToken = null; continue; }
      if (!token) { this.status_ = { ...TRANSPORT_OFF, state: "off" }; lastToken = null; this.journal = null; await this.idle(); continue; }
      if (token !== lastToken) {
        lastToken = token;
        this.journal = journal;
        this.status_ = { ...TRANSPORT_OFF, state: "backoff" };
        this.drain(token);
      }
      if (this.status_.state === "unauthorized") { await this.idle(); lastToken = null; continue; }
      let may: MayConnect;
      try { may = await this.may(); } catch (error) {
        const failures = this.status_.failures + 1, wait = backoffMs(failures, { ...this.backoff, random: this.o.random });
        const lastError = `Follow-up can't read who has this Slack app: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
        this.status_ = { ...TRANSPORT_OFF, state: "backoff", failures, lastError, retryInMs: wait };
        this.o.log?.(`slack: ${lastError}`);
        if (!this.woken) await this.idle(wait);
        continue;
      }
      if (this.woken) { lastToken = null; continue; }
      if (!may.may) {
        this.status_ = { ...TRANSPORT_OFF, state: "off", held: true };
        const left = this.journal?.entries.some(e => e.state === "pending");
        if (!left) await this.o.onHeld?.().catch(error => { this.o.log?.(`slack: ${String((error as Error)?.message ?? error).slice(0, 200)}`); });
        if (this.woken) { lastToken = null; continue; }
        const again = may.again === null ? null : this.until(may.again);
        await this.idle(left ? Math.min(again ?? HELD_LOOK_MS, HELD_LOOK_MS) : again ?? undefined);
        continue;
      }
      if (this.status_.held) this.status_ = { ...TRANSPORT_OFF, state: "backoff" };
      const api = (this.o.api ?? (t => slackApi({ token: t })))(token);
      this.abort = new AbortController();
      let url: string | null = null;
      let failure: SlackError | null = null;
      let reason: string | null = null;
      try {
        url = await api.connectionsOpen(this.abort.signal);
      } catch (error) {
        if (!this.running) break;
        if (this.abort.signal.aborted) { this.abort = null; continue; }
        failure = error instanceof SlackError ? error : new SlackError(0, String((error as Error)?.message ?? error));
        reason = failure.status === 0 ? "network" : failure.status >= 500 ? "server_error" : failure.code;
      }
      this.abort = null;
      if (this.woken) { lastToken = null; continue; }
      let refresh = false;
      if (url) {
        const ended = await this.session(url, token, may);
        if (!this.running) break;
        if (ended.woken) continue;
        refresh = ended.refresh && ended.hello;
        if (!refresh) { failure = new SlackError(0, ended.hello ? "The Slack connection closed." : "Slack didn't open the connection."); reason = ended.hello ? "closed" : "no_hello"; }
      }
      if (refresh) continue; // Slack asked for a fresh connection: reconnect at once
      if (!failure) continue;
      const lastError = redactAll(failure.message, [token, url]);
      const failures = this.status_.failures + 1;
      if (failure.unauthorized) {
        this.status_ = { ...this.status_, state: "unauthorized", failures, lastError, retryInMs: null, reason };
        this.o.log?.(`slack: ${lastError}; the connection stops until the token changes`);
        continue;
      }
      const wait = Math.max(backoffMs(failures, { ...this.backoff, random: this.o.random }), (failure.retryAfterS ?? 0) * 1000);
      this.status_ = { ...this.status_, state: "backoff", failures, lastError, retryInMs: wait, reason };
      this.o.log?.(`slack: ${lastError}; reconnecting in ${Math.round(wait / 1000)} s`);
      await this.idle(wait);
    }
    this.status_ = { ...TRANSPORT_OFF, state: "off" };
  }

  private may(): Promise<MayConnect> { return this.o.may?.() ?? Promise.resolve(YES); }
  /** How long until `at`, and a moment more, so that it has passed for whoever reads the clock then. */
  private until(at: number): number { return Math.min(Math.max(20, at - (this.o.now ?? Date.now)() + 20), 2 ** 31 - 1); }

  /** One socket from open to close. `hello`: Slack said hello; `refresh`: it asked to reconnect; `woken`: wake() closed it. */
  private session(url: string, token: string, may: MayConnect): Promise<{ hello: boolean; refresh: boolean; woken: boolean }> {
    return new Promise(resolve => {
      let hello = false, refresh = false, settled = false;
      const wakeBefore = this.wakeUp;
      let socket: SocketLike;
      try { socket = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(url); }
      catch { resolve({ hello: false, refresh: false, woken: false }); return; }
      this.current = socket;
      const woke = { now: false };
      let ends: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        if (settled) return;
        settled = true; clearTimeout(helloTimer); clearTimeout(ends);
        if (this.current === socket) this.current = null;
        if (this.wakeUp === wake) this.wakeUp = wakeBefore;
        resolve({ hello, refresh, woken: woke.now });
      };
      const wake = () => { woke.now = true; try { socket.close(1000); } catch { /* closed */ } done(); };
      this.wakeUp = wake;
      const helloTimer = setTimeout(() => { if (!hello) { try { socket.close(1000); } catch { /* closed */ } done(); } }, this.o.helloMs ?? HELLO_MS);
      const close = () => { try { socket.close(1000); } catch { /* closed */ } done(); };
      // Allowed only until then (a move being tried), unless the record says otherwise by that time.
      if (may.again !== null) ends = setTimeout(() => { void this.may().then(m => { if (!m.may) close(); }, close); }, this.until(may.again));
      const failures = this.status_.failures;
      socket.addEventListener("message", event => {
        if (settled) return; // over for this line: neither saved nor acked, so Slack sends it again
        let m: Envelope & { connection_info?: { app_id?: string } };
        try { m = JSON.parse(String(event.data)); } catch { return; }
        if (m.type === "hello") {
          hello = true; clearTimeout(helloTimer);
          this.status_ = { state: "connected", failures: 0, lastError: null, lastOkAt: (this.o.now ?? Date.now)(), retryInMs: null };
          const said = this.o.onHello?.(typeof m.connection_info?.app_id === "string" ? m.connection_info.app_id : null, may.recorded);
          // What it writes down about a gap has to be there before the first event after it is handled.
          // When it can't be, the connection closes: the next one tries again, and no event moves the gap's start meanwhile.
          if (may.recorded && said) {
            const noted = Promise.resolve(said).then(() => true, error => { this.o.log?.(`slack: a gap couldn't be written down: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return false; });
            this.taking = this.taking.then(async () => { if (await noted || settled) return; this.status_ = { ...this.status_, failures }; close(); });
          }
          return;
        }
        if (m.type === "disconnect") { refresh = true; try { socket.close(1000); } catch { /* closed */ } return; }
        if (!m.envelope_id) return;
        if (!may.recorded) { void this.receive(m, socket, token, () => settled); return; }
        this.taking = this.taking.then(async () => {
          // Not this app's any more: not saved and not acked, so Slack gives it to whoever has the app.
          if (settled) return;
          const { may: still } = await this.may();
          if (!still) return close();
          if (!settled) await this.receive(m, socket, token, () => settled);
        }).catch(error => { close(); this.o.log?.(`slack: an event wasn't taken: ${String((error as Error)?.message ?? error).slice(0, 200)}`); });
      });
      socket.addEventListener("close", () => done());
      socket.addEventListener("error", () => { try { socket.close(1000); } catch { /* closed */ } done(); });
    });
  }

  /** The journal first, then the ack: a crash between them only means Slack sends it again (recognised by its key). */
  private async receive(envelope: Envelope, socket: SocketLike, token: string, over: () => boolean): Promise<void> {
    const key = envelopeKey(envelope);
    try {
      if (key && !await this.record(token, key, { envelope_id: envelope.envelope_id, type: envelope.type, payload: envelope.payload }, over)) return;
      socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
    } catch (error) {
      // Not acked: Slack retries it.
      this.o.log?.(`slack: an event couldn't be saved: ${redactAll(String((error as Error)?.message ?? error), [token])}`);
      return;
    }
    this.drain(token);
  }

  /** False: the connection it came over ended before its turn, so it isn't kept. */
  private async record(token: string, key: string, envelope: Envelope, over: () => boolean): Promise<boolean> {
    return this.locked(async () => {
      if (over()) return false;
      const j = this.journal ??= this.emptyJournal(token);
      if (j.done.includes(key) || j.entries.some(e => e.key === key)) return true;
      j.entries.push({ key, envelope, tries: 0, state: "pending", at: (this.o.now ?? Date.now)() });
      await this.saveJournal(j);
      return true;
    });
  }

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
            await this.o.onEnvelope(entry.envelope);
            await this.locked(async () => {
              j.entries = j.entries.filter(e => e !== entry);
              j.done = [...j.done, entry.key].slice(-DONE_KEPT);
              await this.saveJournal(j);
            });
          } catch (error) {
            const message = redactAll(String((error as Error)?.message ?? error), [token]).slice(0, 200);
            // What couldn't be read is no fault of the event's: it is never set aside for that.
            if (error instanceof NotRead) entry.unread = (entry.unread ?? 0) + 1; else { entry.tries++; delete entry.unread; }
            entry.error = message;
            if (entry.tries >= MAX_TRIES) entry.state = "failed";
            await this.locked(() => this.saveJournal(j));
            this.o.log?.(`slack: handling an event failed (try ${entry.unread ?? entry.tries}): ${message}${entry.state === "failed" ? "; set aside" : ""}`);
            if (entry.state === "pending") { this.retryLater(token, entry.unread ?? entry.tries); return; }
          }
        }
      } while (this.drainAgain && this.running);
    })().catch(error => { this.o.log?.(`slack: draining stopped: ${redactAll(String((error as Error)?.message ?? error), [token])}`); this.retryLater(token, 1); })
      .finally(() => { this.draining = null; });
  }

  private retryLater(token: string, tries: number): void {
    if (this.retryTimer || !this.running) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; if (this.running) this.drain(token); }, backoffMs(tries, { ...this.backoff, random: this.o.random }));
  }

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

  private emptyJournal(token: string): Journal { return { version: 1, app: appKey(token), entries: [], done: [] }; }

  private async readJournal(token: string): Promise<Journal> {
    const j = await jsonIfThere<Journal>(this.o.journalFile);
    return j?.version === 1 && j.app === appKey(token) && Array.isArray(j.entries) && Array.isArray(j.done) ? j : this.emptyJournal(token);
  }

  private async saveJournal(j: Journal): Promise<void> {
    await writeFileAtomic(this.o.journalFile, JSON.stringify(j), { mkdir: true });
  }
}
