import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere } from "./kept-file";

/**
 * a-request-ends-where-it-started: where on a line a question was asked, for the decisions an agent opens while it
 * handles that question (server/telegram-decisions.ts sends them). The question's answer goes to the Assistant
 * (server/answers-back.ts), which tells the developer.
 *
 * The request says only which channel it came from. Who it goes to stays here, in the line's own folder: when an
 * asking request from that line first shows up (the same save that created it), it is bound to the bot connected then
 * and to whoever can be told without knowing who asked; the Assistant's side then says whose message it was (`bind`).
 * With several people and nobody known to have asked, the chat is null: it is never guessed
 * (a-line-answers-the-person-who-asked). A decision never goes to another bot.
 */

/** What this needs of a context request (shared/catch-up.ts). */
export type RelayRequest = {
  id: string;
  workspaceId: string | null;
  askedOf: string | null;
  state: string;
  answer: string | null;
  error: string | null;
  deliveredAt: string | null;
  origin?: { channel: string } | null;
};

/**
 * Where a decision goes: a chat, through the bot it came in on, quoting the developer's message (`replyTo`). Telegram's
 * ids are numbers; Slack's DM and message ts are strings (it goes in that message's thread). Kept here only;
 * never printed.
 */
export type RelayRoute<C extends number | string = number> = { /** Null: several people are there, and which of them asked isn't known. */ chatId: C | null; bot: string; replyTo?: C | null };

/** `answered`: when it settled. Kept with `status` in the shape 2.11.0-beta.4 reads, so after a rollback it never sends an answer the Assistant had. */
type Bound<C> = { id: string; chatId: C | null; /** Null: the line wasn't connected yet when it was asked. */ bot: string | null; replyTo?: C | null; at: number; answered: number | null; status: number | null };
type State<C> = { version: 1; bound: Bound<C>[] };

export const RELAY_FILE = "relays.json";
/** Bindings kept: the newest this many, none older than a week once answered. */
const RELAY_KEPT = 300;
const RELAY_KEEP_MS = 7 * 24 * 3_600_000;

export type RelayReturnOptions<C extends number | string = number> = {
  /** The line's folder (relays.json lives there). */
  directory: string;
  /** The channel whose requests this binds (Telegram by default). */
  channel?: "telegram" | "slack";
  /** The connected bot, and `chat` or (not given) the chat there is no doubt about; null when the line isn't connected or nobody wrote yet. */
  route: (chat?: C) => Promise<RelayRoute<C> | null>;
  now?: () => number;
};

export class RelayReturn<C extends number | string = number> {
  private state: Promise<State<C>> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly now: () => number;

  private readonly mine: (r: RelayRequest) => boolean;
  constructor(private readonly o: RelayReturnOptions<NoInfer<C>>) {
    this.now = o.now ?? Date.now;
    const channel = o.channel ?? "telegram";
    this.mine = r => r.origin?.channel === channel;
  }

  stop(): void { this.stopped = true; }

  /**
   * The requests changed (ContextRequests.onChange). Nothing from this line means nothing to do: no read, no
   * write (a line that is off is zero work). Runs one at a time; a change during a run runs once more after it.
   */
  changed(requests: readonly RelayRequest[]): Promise<void> {
    if (this.stopped || !requests.some(this.mine)) return this.running ?? Promise.resolve();
    this.latest = requests;
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { do { this.again = false; await this.sweep(this.latest); } while (this.again && !this.stopped); }
      finally { this.running = null; }
    })();
    return this.running;
  }
  private latest: readonly RelayRequest[] = [];

  /** The chat of the person who asked this (null: one of several, not known which), before its agent has it: from here on that is where it belongs. */
  async bind(id: string, chat: C | null): Promise<void> {
    await this.running?.catch(() => undefined);
    if (this.stopped) return;
    // Not connected now: whose it is stays known, and the bot follows (`sweep`).
    const route = await this.o.route(chat ?? undefined).catch(() => null);
    const put = (s: State<C>) => {
      const b = s.bound.find(x => x.id === id);
      if (b) Object.assign(b, { chatId: chat, bot: route?.bot ?? b.bot, replyTo: chat === null ? null : route?.replyTo ?? null });
      else s.bound.push({ id, chatId: chat, bot: route?.bot ?? null, replyTo: chat === null ? null : route?.replyTo ?? null, at: this.now(), answered: null, status: null });
    };
    let s: State<C>;
    try { s = await this.read(); } catch (error) { this.unsaved.push(put); throw error; }
    put(s);
    await this.save(s);
  }
  /** What `bind` was told while the file couldn't be read: the next read that works takes it in before anyone sees it. */
  private unsaved: ((s: State<C>) => void)[] = [];
  /** The chat a request was asked in; null when several could have asked it, undefined when nothing was kept. */
  async chatOf(id: string): Promise<C | null | undefined> {
    await this.running?.catch(() => undefined);
    return (await this.read()).bound.find(x => x.id === id)?.chatId;
  }

  private async sweep(requests: readonly RelayRequest[]): Promise<void> {
    const s = await this.read();
    let dirty = false;
    const now = this.now();
    for (const r of requests.filter(this.mine)) {
      let b = s.bound.find(x => x.id === r.id);
      if (!b) {
        // Bound only while it is still asking: one settled before it was seen (a restart in between) is never guessed.
        if (r.state !== "asking") continue;
        const route = await this.o.route().catch(() => null);
        if (!route) continue;
        // Its own message's chat came meanwhile (`bind`): that one counts.
        if (s.bound.some(x => x.id === r.id)) continue;
        b = { id: r.id, chatId: route.chatId, bot: route.bot, replyTo: route.replyTo ?? null, at: now, answered: null, status: null };
        s.bound.push(b); dirty = true;
      }
      // The first bot it is connected with where that person is paired; with nobody known, only the bot, never who is there.
      if (b.bot === null && r.state === "asking") {
        const route = await this.o.route(b.chatId ?? undefined).catch(() => null);
        if (route && b.chatId === null) { b.bot = route.bot; dirty = true; }
        else if (route && route.chatId !== null) { b.bot = route.bot; b.replyTo = route.replyTo ?? null; dirty = true; }
      }
      if (r.state !== "asking" && b.answered === null) { b.answered = now; dirty = true; }
    }
    if (dirty) {
      s.bound = s.bound.filter(x => x.answered === null || now - x.answered < RELAY_KEEP_MS).slice(-RELAY_KEPT);
      await this.save(s);
    }
  }

  /**
   * Where a decision the agent opens while it handles a question from the line goes (ask_question or a needs_you
   * decision): the chat that asked, on the bot it came in on (server/telegram-decisions.ts sends it). Null: none.
   */
  async routeFor(agentId: string, requests: readonly RelayRequest[]): Promise<RelayRoute<C> | null> {
    const r = requests.findLast(x => this.mine(x) && x.askedOf === agentId && x.state === "asking" && !!x.deliveredAt);
    if (!r || this.stopped) return null;
    const b = (await this.read()).bound.find(x => x.id === r.id);
    const now = b ? await this.o.route().catch(() => null) : null;
    return b?.bot && now?.bot === b.bot ? { chatId: b.chatId, bot: b.bot, replyTo: b.replyTo ?? null } : null;
  }

  private read(): Promise<State<C>> {
    return this.state ??= jsonIfThere<State<C>>(join(this.o.directory, RELAY_FILE)).then(kept => {
      const s: State<C> = kept?.version === 1 && Array.isArray(kept.bound) ? kept : { version: 1, bound: [] };
      const late = this.unsaved.splice(0);
      for (const put of late) put(s);
      if (late.length && !this.stopped) void this.save(s).catch(() => undefined); // the next change saves it again
      return s;
    }, error => { this.state = null; throw error; });
  }
  private saving: Promise<void> = Promise.resolve();
  /** One write at a time, each with everything known by then. */
  private save(s: State<C>): Promise<void> {
    const run = this.saving.then(() => writeFileAtomic(join(this.o.directory, RELAY_FILE), JSON.stringify(s), { mkdir: true }));
    this.saving = run.catch(() => undefined);
    return run;
  }
}
