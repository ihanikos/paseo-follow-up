import type { Daemon } from "./daemon";
import { cacheAge } from "../shared/cache-age";
import { BACKSTOP_REFRESH_MS } from "./directory";
import { isAgentNote } from "../shared/message-sender";
import { questionAt } from "../shared/your-questions";

/**
 * A turn's timeline is read once (a-turn-s-timeline-is-read-once). Run T, 2026-11-13 (a copy of a live install, 20
 * turns a minute of 31 entries of 8 KB): every turn made 3.2 timeline reads and parsed ~125 entries for its 31: the
 * turn start read the newest 20, the turn end paged back 25 at a time to the prompt (2 reads, 50 entries), and
 * discovery re-read the turn from its own cursor. That churn (64 reads a minute) is what grew V8's heap under load.
 *
 * Now one cursor per agent, shared by every reader of a turn: the turn start reads what's new since the last read
 * (the prompt), the turn end reads what's new since the turn start (the turn itself), and discovery takes the turn
 * end's read instead of fetching the same entries again. Without a cursor (first turn after a reload) or when it no
 * longer applies (new epoch, reset, gap), a reader falls back to reading back from the tail to the turn's prompt.
 */
type Cursor = { epoch: string; seq: number };
type Entry = { item: unknown; seqStart: number; turnId?: string; timestamp?: string };
/** A message that joined a turn already running, with when it arrived (null: Paseo gave no time). */
export type JoinedMessage = { item: unknown; at: number | null; /** The turn's own prompt, read after its start. */ started?: boolean };
export type TimelineRead = { entries: Entry[]; complete: boolean; end: Cursor | null; incremental: boolean };

/** Backward page size when there's no cursor: a page at a time back to the item that started the turn. */
export const TURN_PAGE = 25;
/** How far back a read without a cursor goes, and how many of a turn's entries its readers get. */
export const TURN_READ_CAP = 100;
/** Forward page size from a cursor: one request for any turn up to this many entries. */
export const AFTER_PAGE = 100;
/** Forward pages one read may take (a very long turn): every entry is still read once. */
const AFTER_PAGES = 20;
/** Joined messages kept per agent until someone takes them (nobody does while the Needs-you inbox is off). */
export const JOINED_MAX = 200;
/** How long a turn end's read stays for discovery to take, unless a new turn starts first. */
export const TURN_READ_KEEP_MS = 120_000;

export const startsTurn = (item: unknown): boolean => {
  const i = item as { type?: string; name?: string; callId?: string; agentMessage?: unknown } | null;
  return !!i && (i.type === "user_message" || (isAgentNote(i) || i.type === "tool_call" && i.name === "heartbeat" && !!i.callId?.startsWith("paseo-system:")));
};
/**
 * One copy per entry, the newest read's (a-turn-end-check-reads-only-its-turn). Paseo hands back an entry whole, under
 * its first row's seq, whenever any row it collapses is newer than the cursor: a tool call read `in_progress` at the
 * turn start comes back `completed` at the turn end. Appending both kept a stale copy in the turn, and the turn-end
 * check counted that unfinished copy of another plugin's ask as a change (2026-11-28 walk, items 7-8).
 */
export const mergeReads = (earlier: Entry[], later: Entry[]): Entry[] => {
  const bySeq = new Map<number, Entry>();
  for (const e of earlier) bySeq.set(e.seqStart, e);
  for (const e of later) bySeq.set(e.seqStart, e);
  return [...bySeq.values()].sort((a, b) => a.seqStart - b.seqStart);
};
/**
 * Only this turn's entries: Paseo tags each entry with its turn, so one tagged with another turn is not this turn's,
 * whatever the read swept in. The prompt that started the turn is kept whatever it carries (the loop guard and the
 * nudge read it), and an entry without a tag, or a turn end without an id, keeps the read as it is.
 */
export const ownTurn = (entries: Entry[], turnId: string | null | undefined): Entry[] =>
  !turnId ? entries : entries.filter(e => !e.turnId || e.turnId === turnId || startsTurn(e.item));
/** The entries from the last item that started a turn, at most TURN_READ_CAP. */
const fromTurnStart = (entries: Entry[]): Entry[] => {
  let i = entries.length - 1;
  while (i > 0 && !startsTurn(entries[i]!.item)) i--;
  return entries.slice(Math.max(i, entries.length - TURN_READ_CAP));
};

type AgentState = { end: Cursor | null; prompt: Entry[]; /** The turn start's read ran before Paseo had added the prompt: the next message read is it. */ late: boolean; seen: number; joined: JoinedMessage[]; chain: Promise<unknown>; busy: number; usedAt: number };
type Kept = { from: Cursor; end: Cursor; entries: Entry[]; at: number; turnId: string | null };

export class TurnTimeline {
  private agents = new Map<string, AgentState>();
  private kept = new Map<string, Kept>();
  /** Timeline requests and entries fetched, for tests and the scale check. */
  requests = 0;
  entries = 0;
  /**
   * Every entry of a turn at its end, from its prompt on, for what a cut read would miss. `ended` hands its readers the
   * turn from the last message that joined it, and at most TURN_READ_CAP entries: a PR opened before another agent's
   * message joined was in none of them (2026-12-28).
   */
  whole: ((id: string, items: unknown[]) => void) | null = null;
  constructor(private now = Date.now) {}

  /** How many agents and turn reads are in memory, for tests. */
  held(): { agents: number; reads: number } { return { agents: this.agents.size, reads: this.kept.size }; }

  /**
   * Discovery's last step, with every agent Paseo lists (a-map-by-id-forgets-what-is-gone): drops the agents that are
   * gone, and the turn reads too old to use. The list can be BACKSTOP_REFRESH_MS old, so an agent it lacks goes only
   * once it has been unused that long, and never while a read of its timeline is running or waiting.
   */
  forget(listed: ReadonlySet<string>): void {
    const now = this.now();
    for (const [id, s] of this.agents) if (!listed.has(id) && !s.busy && cacheAge(now, s.usedAt) > BACKSTOP_REFRESH_MS) { this.agents.delete(id); this.kept.delete(id); }
    this.dropOldReads();
  }
  private dropOldReads(): void {
    const now = this.now();
    for (const [id, kept] of this.kept) if (cacheAge(now, kept.at) > TURN_READ_KEEP_MS) this.kept.delete(id);
  }

  /** Turn start: what's new since this agent's last read, normally just the prompt. */
  started(client: Daemon, id: string): Promise<unknown[]> {
    return this.serial(id, async state => {
      this.kept.delete(id);
      const cursor = state.end;
      const read = await this.next(client, id, state);
      state.prompt = fromTurnStart(mergeReads(state.prompt, read));
      this.noteJoined(state, read, cursor, state.prompt[0]);
      state.late = !read.some(e => startsTurn(e.item));
      return state.prompt.map(e => e.item);
    });
  }

  /**
   * Turn end: the ended turn, its prompt first, one copy per entry and only this turn's entries
   * (a-turn-end-check-reads-only-its-turn). Kept for discovery until the next turn starts.
   */
  ended(client: Daemon, id: string, turnId: string | null = null): Promise<unknown[]> {
    return this.serial(id, async state => {
      const cursor = state.end;
      const read = await this.next(client, id, state);
      this.noteJoined(state, read, cursor, null);
      // Nothing since the last turn end (a late second reader of the same turn): that turn, as read then, and never
      // another turn's read.
      const kept = !read.length && !state.prompt.length ? this.fresh(id) : null;
      const again = kept && (!turnId || !kept.turnId || kept.turnId === turnId) ? kept : null;
      if (again) return ownTurn(again.entries, turnId).map(e => e.item);
      const all = mergeReads(state.prompt, read), turn = fromTurnStart(all);
      if (this.whole) try { this.whole(id, ownTurn(all, turnId).map(e => e.item)); } catch { /* the turn's readers go on */ }
      state.prompt = [];
      const first = turn[0]; const end = state.end;
      this.dropOldReads();
      if (first && end) this.kept.set(id, { from: { epoch: end.epoch, seq: first.seqStart - 1 }, end, entries: turn, at: this.now(), turnId });
      return ownTurn(turn, turnId).map(e => e.item);
    });
  }

  /**
   * The messages that joined this agent's turns while they ran, oldest first, each handed out once
   * (the-main-agents-load-is-counted). Paseo adds another agent's message to a running turn, so it starts no turn of its
   * own; the reads above already passed it, so this asks Paseo for nothing.
   */
  takeJoined(id: string): JoinedMessage[] {
    const state = this.agents.get(id);
    return state ? state.joined.splice(0) : [];
  }

  /** Keeps a read's messages, except the one that started the turn. A read without a cursor may reach into older turns: none of it counts. */
  private noteJoined(state: AgentState, read: Entry[], cursor: Cursor | null, started: Entry | null | undefined): void {
    // A new epoch numbers its entries from the start again.
    const sameRun = !!cursor && cursor.epoch === state.end?.epoch;
    if (!sameRun) state.seen = -1;
    for (const e of read) {
      if (!startsTurn(e.item) || e.seqStart <= state.seen) continue;
      if (!sameRun || e.seqStart === started?.seqStart) continue;
      state.joined.push({ item: e.item, at: e.timestamp ? Date.parse(e.timestamp) || null : null, ...(state.late ? { started: true } : {}) });
      state.late = false;
    }
    for (const e of read) if (e.seqStart > state.seen) state.seen = e.seqStart;
    if (state.joined.length > JOINED_MAX) state.joined.splice(0, state.joined.length - JOINED_MAX);
  }

  /**
   * Discovery's read since its cursor, from the last turn end's read when that covers it: nothing was added since
   * (no turn started), and the read reaches back to the cursor. Null: discovery reads the daemon itself.
   */
  since(id: string, since: Cursor, overlap: number): TimelineRead | null {
    const kept = this.fresh(id);
    if (!kept) return null;
    if (kept.from.epoch !== since.epoch || kept.end.epoch !== since.epoch || kept.from.seq > since.seq || since.seq > kept.end.seq) return null;
    return { entries: kept.entries.filter(e => e.seqStart > since.seq - overlap), complete: true, end: kept.end, incremental: true };
  }

  /** The last turn end's read, until the next turn starts or TURN_READ_KEEP_MS passes. */
  private fresh(id: string): Kept | null {
    const kept = this.kept.get(id);
    if (kept && cacheAge(this.now(), kept.at) > TURN_READ_KEEP_MS) { this.kept.delete(id); return null; }
    return kept ?? null;
  }

  private serial<T>(id: string, work: (state: AgentState) => Promise<T>): Promise<T> {
    const state = this.agents.get(id) ?? { end: null, prompt: [], late: false, seen: -1, joined: [], chain: Promise.resolve(), busy: 0, usedAt: 0 };
    this.agents.set(id, state);
    state.busy++;
    const run = state.chain.then(() => work(state), () => work(state));
    const done = () => { state.busy--; state.usedAt = this.now(); };
    state.chain = run.then(done, done);
    return run;
  }

  /** Entries after the agent's cursor, or (no usable cursor) back from the tail to the turn's prompt. */
  private async next(client: Daemon, id: string, state: AgentState): Promise<Entry[]> {
    if (state.end) {
      const forward = await this.after(client, id, state.end);
      if (forward) { state.end = forward.end; return forward.entries; }
      state.end = null; state.prompt = [];
    }
    return this.back(client, id, state);
  }

  private async after(client: Daemon, id: string, since: Cursor): Promise<{ entries: Entry[]; end: Cursor } | null> {
    const entries: Entry[] = []; let cursor = since;
    for (let pageIndex = 0; pageIndex < AFTER_PAGES; pageIndex++) {
      const page = await client.fetchAgentTimeline(id, { direction: "after", cursor, limit: AFTER_PAGE, projection: "canonical", timeout: 10_000 });
      this.requests++; this.entries += page.entries.length;
      if (page.error || page.gap || page.staleCursor || page.reset || (page.epoch && page.epoch !== since.epoch)) return null;
      entries.push(...page.entries);
      if (page.endCursor) { if (page.endCursor.epoch !== since.epoch) return null; cursor = page.endCursor; }
      if (!page.hasNewer) return { entries: entries.sort((a, b) => a.seqStart - b.seqStart), end: cursor };
      if (!page.endCursor) return null;
    }
    return null;
  }

  private async back(client: Daemon, id: string, state: AgentState): Promise<Entry[]> {
    const entries: Entry[] = []; let cursor: Cursor | null = null;
    while (entries.length < TURN_READ_CAP) {
      const page = await client.fetchAgentTimeline(id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: Math.min(TURN_PAGE, TURN_READ_CAP - entries.length), projection: "canonical", timeout: 10_000 });
      this.requests++; this.entries += page.entries.length;
      if (page.error) throw new Error(page.error);
      if (!cursor) state.end = page.endCursor ?? null;
      entries.push(...page.entries);
      if (page.entries.some(e => startsTurn(e.item)) || !page.hasOlder || !page.startCursor) break;
      cursor = page.startCursor;
    }
    return entries.sort((a, b) => a.seqStart - b.seqStart);
  }
}

/**
 * One finished turn, read once more by its id (a-line-message-is-kept-until-answered): for a turn end whose own read failed.
 * From the tail back to the turn's start, at most LOOK_PAGES pages; it moves no cursor, so the shared reads stay as they
 * are. Rows Paseo gave no turn count when they stand among this turn's. Empty: the chat doesn't show the turn.
 */
export async function readTurn(client: Daemon, id: string, turnId: string): Promise<unknown[]> {
  let entries: Entry[] = [], cursor: Cursor | null = null;
  for (let pageIndex = 0; pageIndex < LOOK_PAGES; pageIndex++) {
    const page = await client.fetchAgentTimeline(id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: AFTER_PAGE, projection: "canonical", timeout: 10_000 });
    if (page.error) throw new Error(page.error);
    entries = [...[...page.entries].sort((a, b) => a.seqStart - b.seqStart), ...entries];
    const first = entries.findIndex(e => e.turnId === turnId);
    if (first >= 0 && entries.slice(0, first).some(e => e.turnId) || !page.hasOlder || !page.startCursor) break;
    cursor = page.startCursor;
  }
  const first = entries.findIndex(e => e.turnId === turnId), last = entries.findLastIndex(e => e.turnId === turnId);
  return first < 0 ? [] : entries.slice(first, last + 1).filter(e => !e.turnId || e.turnId === turnId).map(e => e.item);
}

/** A look back at a chat for questions an agent owes: what they are, when the first left, and the turn that ended (null: none runs). */
export type LookBack = { ids: readonly string[]; since: number; turnId: string | null };
/**
 * The chat up to that turn's end, each row with its turn (`turns`, null where Paseo gave none), and which questions aren't
 * in it at all: only known when the look reached back to when they left. `whole`: it starts at the chat's first row.
 */
export type LookedBack = { items: unknown[]; missing: string[]; turns?: (string | null)[]; whole?: boolean };
const LOOK_PAGES = 10;
/** A message can't be in the chat before it left; this much earlier covers a clock that is a little off. */
const LOOK_SLACK_MS = 60_000;
/**
 * a-turn-answers-only-what-it-had: the chat from the tail back to these questions' messages, whichever turn they came in,
 * for a turn end whose own items don't show them (it couldn't be read, the message came in the compaction before it, or
 * the turn is longer than TURN_READ_CAP). At most LOOK_PAGES pages, and none older than `since`. Rows of a turn that
 * began meanwhile are left out: its work is no answer yet. A turn with no rows of its own did nothing, so nothing counts.
 */
export async function lookBack(client: Daemon, id: string, o: LookBack): Promise<LookedBack> {
  let entries: Entry[] = [], cursor: Cursor | null = null, missing = [...o.ids], reached = false, whole = false;
  // Also the row before the first question: it says whether the question began its turn or joined it.
  for (let pageIndex = 0; pageIndex < LOOK_PAGES && (missing.length || !whole && o.ids.some(q => questionAt([entries[0]?.item], q) === 0)); pageIndex++) {
    const page = await client.fetchAgentTimeline(id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: AFTER_PAGE, projection: "canonical", timeout: 10_000 });
    if (page.error) throw new Error(page.error);
    const read: Entry[] = [...page.entries].sort((a, b) => a.seqStart - b.seqStart), items = read.map(e => e.item);
    entries = [...read, ...entries];
    missing = missing.filter(q => questionAt(items, q) < 0);
    whole = !page.hasOlder;
    reached = whole || read.some(e => !!e.timestamp && Date.parse(e.timestamp) < o.since - LOOK_SLACK_MS);
    if (reached && missing.length || whole || !page.startCursor) break;
    cursor = page.startCursor;
  }
  if (o.turnId && entries.some(e => e.turnId)) entries = entries.slice(0, entries.findLastIndex(e => e.turnId === o.turnId) + 1);
  return { items: entries.map(e => e.item), missing: reached ? missing : [], turns: entries.map(e => e.turnId ?? null), whole };
}
