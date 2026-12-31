import { jsonIfThere } from "./kept-file";
import { join } from "node:path";
import type { ChannelId } from "../shared/channel-id";
import type { ImageRef } from "../shared/images";
import { zoned } from "../shared/linear-queue";
import { quotaStop } from "../shared/quota-stop";
import { conversationFull } from "../shared/full-words";
import { PASEO_UNREACHABLE } from "../shared/queue";
import { AGAIN_LINE } from "../shared/channel";
import { goesStraight, straightAnswer, straightNotice } from "../shared/straight";
import { writeFileAtomic } from "./atomic-write";

/**
 * a-line-message-is-kept-until-answered (docs/channels.md#assistant-out): what the developer writes on Slack or Telegram
 * is remembered here from before it is handed to the Assistant until the Assistant answered it.
 *
 * - **Answered**: the Assistant finished the turn that had it, or was stopped after it sent something in that
 *   conversation. A turn that failed after a first "on it" didn't finish the work. One that already ran when the message
 *   joined it had it only if the Assistant wrote there or did something after it (a-turn-answers-only-what-it-had).
 * - **Stopped twice** by someone: that's on purpose. It isn't sent again, and one line says so.
 * - **Kept and sent again**: a turn that failed, or was stopped before that, leaves it owed. It goes again, with a line
 *   saying so, when the usage limit resets, else after 5, 15, 30, then every 60 minutes, and at once when the Assistant
 *   finishes another turn. While Session Guard holds the turn, the turn it resumes is the one that counts.
 * - **One plain line per outage and line**, written by Follow-up without AI: why, until when, and that the message is
 *   kept. An outage ends when the Assistant finishes a turn. Behind a turn on something else for two minutes: one line
 *   per turn that this message is next.
 * - **Still out after ten minutes** (still-out-after-ten-minutes-it-goes-straight, docs/channels.md#straight): an agent's
 *   answer or decisions that wait go to the line themselves, once, and the Assistant is told what went instead.
 *
 * `owed.json` is written before the hand-over, so a restart at any point knows what is owed. With nothing owed there is
 * no timer, and without a line nothing here is loaded or read.
 */
export type OwedMessage = {
  /** The message's key in the queue: the line's batch key, an answer's (server/answers-back.ts) or decisions' (server/decision-bundle.ts). */
  key: string; line: ChannelId;
  /**
   * The conversation on the line (a Slack DM, a Telegram chat) and Slack's thread, for the plain line. A notice's `chat` is
   * null when several people are on the line and nobody knows which of them asked: only the Assistant hears of it.
   */
  chat: string | null; thread: string | null;
  text: string; images: ImageRef[];
  /** One of Follow-up's notices about something they asked there (an agent's answer, a decision), not their own words. */
  notice?: true;
};
type Stopped = { at: number; kind: "failed" | "canceled" | "unseen"; why: string | null; provider: string | null; until: number | null; planned: boolean; /** Follow-up's own next message stopped it, nobody did. */ ours?: true };
type Owed = OwedMessage & {
  /** Since when it waits for a start: when it came, when it was sent again, or the end of a turn that never had it. */
  since: number;
  /** When it reached the Assistant's chat; null while it hasn't. `behind`: Paseo queued it after the turn that ran then. */
  left: number | null; behind?: true; agent: string | null;
  /** The Assistant sent something in this conversation after it had it. */
  spoke?: true;
  stopped: Stopped | null;
  /** The turn that had it finished, and it isn't known yet what it did: it answered this, only compacted, or never read it. `next`: when it's read again. */
  unread?: { turnId: string | null; at: number; next: number; /** It ran before the message joined it, so it may have ended without reading it. */ joined?: true; /** It began after an earlier turn left the message unread, so it may have been about something else. */ later?: true };
  /** That turn never read it. If no other turn takes it, it goes again and nothing is said: the Assistant is there. */
  missed?: true;
  /** When it goes again; `guarded`: someone else continues the turn; `free`: they no longer hold it. */
  due: number | null; guarded?: true; free?: true; again: number;
  /** How many of its turns someone stopped. */
  stops?: number;
  /** The Assistant wrote there after it had this, in a turn that didn't finish: they may have it, so it doesn't go straight. */
  told?: true;
  /** The line's filter dropped it: only the Assistant can say it in other words. */
  refused?: true;
  /** It goes (`going`) or went to the line itself; then `text` is what the Assistant is told instead. */
  straight?: "going" | "sent";
};
type Line = { key: string; line: ChannelId; chat: string | null; thread: string | null; text: string };
type State = { version: 1; owed: Owed[]; outage: { at: number; told: ChannelId[] } | null; busy: string[]; done: string[]; /** Lines to say that aren't out yet. */ lines: Line[] };

export type OwedTurnEnd = { agent: string; startedAt: number | null; endedAt: number; kind: "completed" | "failed" | "canceled"; why: string | null; provider: string | null; turnId: string | null; /** It only compacted (a-compaction-is-not-a-finish); null: it couldn't be read. */ compacted: boolean | null; /** Paseo stopped it to make room for a message Follow-up had just sent (invariant 247). */ forSend?: boolean };
/** The queue's item for a key: whether it reached the chat, and when. Null: not in the queue (yet, or any more). */
export type OwedItem = { state: "waiting" | "sent" | "cancelled" | "gone"; reason: string | null; leftAt: number | null; behind: boolean; to: string | null };

export type LineOwedOptions = {
  /** Follow-up's data folder. */
  directory: string;
  /** The Assistant's agent now. */
  agent(): Promise<string | null>;
  /** The turn it runs now; `at`: when it started, null when unknown (this worker started during it). */
  turn(agent: string): { at: number | null } | null;
  /** Reads a finished turn once more: whether the Assistant did anything in it; with `words`, the message that joined it, anything after that ("missed": nothing), or `later`, whether a turn that began after it was left had it. Null: still unreadable. */
  again(agent: string, turnId: string, words: string | null, later?: boolean): Promise<"worked" | "compacted" | "missed" | null>;
  /** Why it can't take one until the developer changes something (off, another host), in words for them on that line. */
  away(line: ChannelId): Promise<string | null>;
  /** Hands one message to the Assistant through the queue, once per key; throws while it can't be handed over. */
  send(message: { key: string; text: string; images: ImageRef[]; notice: boolean }): Promise<unknown>;
  item(key: string): Promise<OwedItem | null>;
  /** Session Guard holds this agent: until when, as far as it knows. */
  guard(agent: string): Promise<{ until: number | null } | null>;
  /** When this provider's usage limit resets. */
  resets(provider: "claude" | "codex"): Promise<number | null>;
  /** Whether this conversation is still the line's: null while the line isn't connected. */
  theirs(line: ChannelId, chat: string | null): Promise<boolean | null>;
  /** One plain line there, once per key, as text (no markup), through the line's redaction. */
  post(line: ChannelId, chat: string | null, thread: string | null, text: string, key: string): Promise<void>;
  /** Sends what a notice carries to the line itself, once however often it's called. "nothing": it's all settled or there. "refused": it isn't on the line (its filter dropped it, or the line moved to another bot). Throws when it can't go now. */
  straight(o: { key: string; line: ChannelId; chat: string | null; thread: string | null; text: string }): Promise<"sent" | "nothing" | "refused">;
  /** Takes a message for the Assistant out of the queue; false when it left, or is leaving this moment. */
  withdraw(key: string): Promise<boolean>;
  /** Its images are done with. */
  drop?(images: ImageRef[]): Promise<void>;
  timeZone?: () => string | null;
  now?: () => number;
  /** Multiplies every wait (a harness runs faster). */
  scale?: number;
  log?: (line: string) => void;
};

export const OWED_FILE = "owed.json";
/** Not started, or behind another turn, for this long: they hear it. */
export const OWED_START_MS = 2 * 60_000;
/** An outage this long: an agent's answer or decision goes to the line itself. */
export const OWED_STRAIGHT_MS = 10 * 60_000;
/** A stopped turn is looked at this much later: a turn that took its place, or Session Guard's record, is there by then. */
export const OWED_SETTLE_MS = 15_000;
/** A finished turn that couldn't be read is read once more this often, until OWED_START_MS after its end. */
export const OWED_READ_MS = 30_000;
export const OWED_AGAIN_MS = [5, 15, 30, 60].map(m => m * 60_000);
const MINUTE = 60_000, GUARD_CHECK_MS = 5 * MINUTE, KEPT = 200;
export { AGAIN_LINE };
export const againText = (text: string): string => { const at = text.indexOf("\n"); return at < 0 ? `${text}\n${AGAIN_LINE}` : `${text.slice(0, at)}\n\n${AGAIN_LINE}\n${text.slice(at + 1)}`; };
const GIVEN_UP = "owed:stopped:";
/** Open decisions on their way to the Assistant (server/decision-bundle.ts), by their key. */
const decides = (o: Owed) => o.key.startsWith("decisions:");
/** The Assistant wrote there with this answer at hand: they may have it. (Decisions with their buttons are known by themselves.) */
const said = (o: Owed) => !!(o.spoke || o.told) && !!straightAnswer(o.text);
/** An answer or decisions that can go without the Assistant. */
const canGo = (o: Owed) => o.chat !== null && !!o.notice && !o.straight && !o.refused && goesStraight(o.text) && !said(o);
const againKey = (o: Owed) => o.again ? `${o.key}:again:${o.again}` : o.key;
/** How long until it goes again, longer each time. */
const againMs = (o: Owed) => OWED_AGAIN_MS[Math.min(o.again, OWED_AGAIN_MS.length - 1)]!;
/** Its words as they stand in the Assistant's chat. */
const sentText = (o: Owed) => o.again && !o.straight ? againText(o.text) : o.text;

export class LineOwed {
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private last: OwedTurnEnd | null = null;
  /** Since when no turn of the Assistant's was seen running, 0 when this worker saw none yet; null while one runs. */
  private idle: number | null = 0;
  private readonly now: () => number;
  private readonly scale: number;
  constructor(private readonly o: LineOwedOptions) { this.now = o.now ?? Date.now; this.scale = o.scale ?? 1; }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  /** After a start: whatever was owed goes on. */
  start(): Promise<void> { return this.change(() => undefined); }

  /** A message is about to be handed over. Saved when this returns; the same key again changes nothing. */
  took(m: OwedMessage): Promise<void> {
    return this.change(s => {
      if (s.done.includes(m.key) || s.owed.some(o => o.key === m.key)) return;
      s.owed.push({ ...m, since: this.now(), left: null, agent: null, stopped: null, due: null, again: 0 });
    }, true);
  }
  /** Whether this one is no longer its sender's to hand over: it went straight, goes again from here, or is done with. */
  owns(key: string): boolean { return !!this.state && (this.state.done.includes(key) || this.state.owed.some(o => o.key === key && (!!o.straight || o.again > 0))); }
  /** The queue settled something. */
  settled(): Promise<void> { return this.change(() => undefined); }
  /** The Assistant sent the developer something there itself; `thread` null: in the newest one. */
  spoke(line: ChannelId, chat: string | null, thread: string | null): Promise<void> {
    return this.change(s => {
      const had = s.owed.filter(o => o.line === line && (o.chat === chat || o.chat === null) && o.left !== null);
      const to = thread ?? had.at(-1)?.thread ?? null;
      for (const o of had) if (o.thread === to) o.spoke = true;
    });
  }
  turnEnded(end: OwedTurnEnd): Promise<void> {
    this.last = end;
    return this.change(s => {
      if (end.kind === "completed") { s.outage = null; s.lines = s.lines.filter(l => l.key.startsWith(GIVEN_UP)); } // the outage is over; that one stands
      for (const o of [...s.owed]) this.ended(s, o, end);
    });
  }

  /** What a finished turn means for one message. */
  private ended(s: State, o: Owed, end: OwedTurnEnd): void {
    if (o.left === null || o.agent !== end.agent || o.left > end.endedAt) return;
    if (end.compacted) return; // it answered nothing: the agent's next turn has the message
    // Told late: what was taken for no turn at all was this one.
    if (o.stopped?.kind === "unseen" && end.endedAt <= o.stopped.at) Object.assign(o, { stopped: null, due: null });
    // The turn that ran when it came, and never had it: its own comes next.
    if ((o.behind || end.forSend) && end.startedAt !== null && end.startedAt < o.left) { o.since = Math.max(o.since, end.endedAt); return; }
    // The same slack as in queued(): a turn this close before the message is the one it started.
    const joined = end.startedAt !== null && end.startedAt < o.left - 1000;
    if (end.kind === "completed") {
      if (!o.stopped || o.guarded) {
        // Unread, it may have been a compaction. What it wrote there says it wasn't, so an answered message never goes twice.
        // Nor does a turn that began after another one left it unread answer it for being next: it may have had something else.
        const later = !joined && !!o.missed;
        if ((end.compacted === null || joined || later) && !o.spoke) o.unread = { turnId: end.turnId, at: end.endedAt, next: end.endedAt + (end.compacted === null ? OWED_READ_MS * this.scale : 0), ...(joined ? { joined: true as const } : {}), ...(later ? { later: true as const } : {}) };
        else this.done(s, o);
      }
      else if (o.stopped.planned || !this.givenUp(s, o)) { o.due = this.now(); o.stopped.planned = true; } // it works again: what an earlier turn left goes now
    } else if (o.spoke && end.kind === "canceled") this.done(s, o);
    else o.stopped = { at: this.now(), kind: end.kind, why: end.why, provider: end.provider, until: null, planned: false, ...(end.forSend ? { ours: true } : {}) };
  }
  /** Someone stopped its turn. The second time is on purpose: it isn't sent again, and one line there says so. */
  private givenUp(s: State, o: Owed): boolean {
    if (o.stopped?.kind !== "canceled" || o.stopped.ours) return false;
    o.stops = (o.stops ?? 0) + 1;
    if (o.stops < 2) return false;
    if (o.straight) { this.done(s, o); return true; } // they have it already
    const text = decides(o) ? "The Assistant was stopped again before it told you about a decision you're needed for, so it isn't sent to it again. The decision is in Needs you in Paseo."
      : o.notice ? "The Assistant was stopped again before it told you an answer you asked for, so the answer isn't sent to it again. Ask it again to get it."
      : "The Assistant was stopped again before it answered, so your message isn't sent to it again. Write again to have it answered.";
    if (o.chat !== null && !s.lines.some(l => l.line === o.line && l.chat === o.chat && l.thread === o.thread && l.text === text)) this.say(s, o, `${GIVEN_UP}${againKey(o)}`, text);
    s.outage = null; // nothing of it goes again by itself: the next message that can't be answered says so anew
    this.done(s, o);
    return true;
  }
  private done(s: State, o: Owed): void {
    s.owed = s.owed.filter(x => x !== o); s.done = [...s.done, o.key].slice(-KEPT);
    if (o.images.length) void this.o.drop?.(o.images).catch(() => undefined);
  }
  /**
   * Whose message a prompt of the Assistant's is (a-line-answers-the-person-who-asked): the conversation of what is owed
   * here and stands in it. Null when nothing owed does, or two people's.
   */
  async askedBy(line: ChannelId, prompt: string): Promise<string | null> {
    const chats = new Set((await this.read()).owed.filter(o => o.line === line && o.text.trim() && [o.text, againText(o.text)].some(t => prompt.includes(t.trim()))).map(o => o.chat));
    return chats.size === 1 ? [...chats][0]! : null;
  }
  /** Whether an image is still needed: the queue lets go of its images once they're sent. */
  holds(imageId: string): boolean { return this.unread || !!this.state?.owed.some(o => o.images.some(i => i.id === imageId)); }

  /** One change at a time: what the queue knows first, then the change, what follows from it, one save and one timer. */
  private change(fn: (s: State) => void, strict = false): Promise<void> {
    const run = this.lock.then(async () => {
      if (this.stopped) { if (strict) throw new Error("Follow-up is stopping."); return; }
      const s = await this.read();
      await this.queued(s);
      fn(s);
      await this.save(s);
      await this.look(s).catch(error => this.later(error));
    });
    this.lock = run.catch(error => this.later(error));
    return strict ? run : this.lock as Promise<void>;
  }

  private later(error: unknown): void {
    this.o.log?.(`a message on a line still waits: ${why(error)}`);
    if (!this.state || this.state.owed.length || this.state.lines.length) this.arm(this.now() + MINUTE * this.scale);
  }

  /** Where each message that hasn't reached the chat is in the queue. */
  private async queued(s: State): Promise<void> {
    for (const o of [...s.owed]) {
      if (o.left !== null || o.straight === "going") continue;
      const item = await this.o.item(againKey(o));
      if (!item) continue;
      if (item.state === "sent") {
        Object.assign(o, { left: item.leftAt ?? this.now(), agent: item.to ?? await this.o.agent(), ...(item.behind ? { behind: true } : {}) });
        // A quick turn can end before its message settles here.
        if (this.last && this.last.endedAt >= o.left! && (this.last.startedAt ?? Infinity) >= o.left! - 1000) this.ended(s, o, this.last);
      } else if (item.state === "gone") {
        // Its chat is gone (the Assistant was archived and starts again): the next one gets it.
        Object.assign(o, { left: this.now(), agent: null, due: this.now(), stopped: { at: this.now(), kind: "unseen", why: null, provider: null, until: null, planned: true } });
      } else if (item.state === "cancelled") this.done(s, o); // the developer cancelled it in Paseo
    }
  }

  /** What is due now, then one timer for what comes next. */
  private async look(s: State): Promise<void> {
    if (!s.owed.length && !s.lines.length) { this.arm(Infinity); return; }
    const now = this.now(), t = (ms: number) => ms * this.scale;
    let next = Infinity;
    const at = (when: number) => { next = Math.min(next, when); return when <= now; };
    const agent = await this.o.agent();
    const running = () => { const turn = agent ? this.o.turn(agent) : null; this.idle = turn ? null : this.idle ?? now; return turn; };
    let turn = running();
    for (const o of [...s.owed]) {
      const theirs = await this.o.theirs(o.line, o.chat);
      if (theirs === false) { this.done(s, o); continue; } // the line is someone else's now
      if (theirs === null) continue; // not connected: nothing to do, and no timer
      at(now + t(GUARD_CHECK_MS));
      if (o.straight === "going") {
        // It couldn't go the first time. A turn that runs now may say it, so it waits for its end; one that said it leaves nothing to send.
        if (turn) { at(now + t(MINUTE)); continue; }
        if (!said(o)) { await this.goStraight(s, o, agent, at, t); continue; }
        o.straight = undefined;
      }
      // What that turn did comes before anything said or sent about this message.
      if (o.unread && !turn && at(o.unread.next)) { await this.readAgain(s, o, t, () => !!running()); turn = running(); } // one that began meanwhile decides
      if (o.unread) { if (!turn) at(o.unread.next); continue; }
      if (!s.owed.includes(o)) continue;
      if (o.left === null) await this.waiting(s, o, agent, turn, at, t);
      else if (!o.stopped && !turn && at(Math.max(o.left, o.since, this.idle!) + t(OWED_START_MS + (o.missed && o.again ? againMs(o) : 0)))) {
        // No turn, and none seen ending: it never started, or it ended while this worker didn't run. A turn's end
        // is told only once its rows are read, so for that long after one ran it isn't known yet; an end that never comes counts as none.
        if (o.spoke) this.done(s, o);
        else if (o.missed) Object.assign(o, { due: now, stopped: { at: now, kind: "unseen", why: null, provider: null, until: null, planned: true } });
        else o.stopped = { at: now - t(OWED_SETTLE_MS), kind: "unseen", why: null, provider: null, until: null, planned: false };
      } else if (!o.stopped && turn && turn.at !== null && turn.at < o.left && at(o.since + t(OWED_START_MS))) this.behind(s, o, turn.at);
      // A turn that runs now decides what a stopped one left.
      if (o.stopped && !turn) {
        if (!o.stopped.planned && at(o.stopped.at + t(OWED_SETTLE_MS))) await this.plan(s, o, agent, t);
        if (o.due !== null && !(turn = running()) && at(o.due)) await this.resend(s, o, agent, t);
        if (o.due !== null && !turn) at(o.due);
      }
      // Still out: not merely busy, and this one had its chance to start.
      if (!turn && s.outage && s.owed.includes(o) && (o.left === null ? now >= o.since + t(OWED_START_MS) : !!o.stopped?.planned) && canGo(o) && at(s.outage.at + t(OWED_STRAIGHT_MS))) {
        o.straight = "going";
        await this.goStraight(s, o, agent, at, t);
      }
    }
    await this.save(s);
    for (const l of [...s.lines]) {
      const theirs = await this.o.theirs(l.line, l.chat);
      if (theirs === false) s.lines = s.lines.filter(x => x !== l);
      if (!theirs) continue; // someone else's, or not connected: no timer
      try { await this.o.post(l.line, l.chat, l.thread, l.text, l.key); s.lines = s.lines.filter(x => x !== l); }
      catch (error) { this.o.log?.(`a line about the Assistant waits: ${why(error)}`); at(now + t(MINUTE)); }
    }
    await this.save(s);
    this.arm(next === Infinity ? next : Math.max(next, now + t(1000)));
  }

  /**
   * To the line itself. `going` is on disk before anything happens: a restart goes on from here, and the message taken out of
   * the queue isn't read as one the developer cancelled. Then the Assistant's copy says that it went.
   */
  private async goStraight(s: State, o: Owed, agent: string | null, at: (when: number) => boolean, t: (ms: number) => number): Promise<void> {
    const retry = () => { at(this.now() + t(MINUTE)); };
    await this.save(s);
    if (o.left === null && !await this.o.withdraw(againKey(o))) { o.straight = undefined; retry(); return; } // it reaches the Assistant after all
    let went: "sent" | "nothing" | "refused";
    try { went = await this.o.straight({ key: o.key, line: o.line, chat: o.chat, thread: o.thread, text: o.text }); }
    catch (error) { this.o.log?.(`an answer or decision for a line waits: ${why(error)}`); retry(); return; }
    if (went === "nothing") { this.done(s, o); return; }
    Object.assign(o, went === "sent" ? { straight: "sent", text: straightNotice(o.text) } : { straight: undefined, refused: true });
    if (o.left !== null) return; // it goes when its next try is due
    Object.assign(o, { again: o.again + 1, since: this.now() });
    await this.save(s);
    if (agent) await this.send(o);
  }

  /** The finished turn that couldn't be read, once more. Two minutes after its end the message goes again, less often each time. */
  private async readAgain(s: State, o: Owed, t: (ms: number) => number, running: () => boolean): Promise<void> {
    const u = o.unread!, now = this.now();
    const did = o.agent && u.turnId ? await this.o.again(o.agent, u.turnId, u.joined || u.later ? sentText(o) : null, u.later).catch(() => null) : null;
    if (did === "worked") { o.unread = undefined; this.done(s, o); return; }
    if (!did && now < u.at + t(OWED_START_MS)) { u.next = now + t(OWED_READ_MS); return; }
    o.unread = undefined;
    if (did) o.since = Math.max(o.since, u.at);
    if (did === "missed") o.missed = true;
    // Unread for good, and a turn runs by now: what that one had decides, and the message goes again when it hadn't this.
    if (!did && !o.stopped && running()) { o.missed = true; o.since = Math.max(o.since, u.at); return; }
    if (did || o.stopped) return; // it only compacted or never read this, or a later turn stopped: as for any other message
    const due = o.again ? now + t(againMs(o)) : now;
    Object.assign(o, { due, stopped: { at: now, kind: "unseen", why: null, provider: null, until: null, planned: true } });
  }

  /** It hasn't reached the Assistant's chat. */
  private async waiting(s: State, o: Owed, agent: string | null, turn: { at: number | null } | null, at: (when: number) => boolean, t: (ms: number) => number): Promise<void> {
    const item = await this.o.item(againKey(o));
    // The line hands its own message over, and tries again by itself; one that goes again is ours to hand over.
    if (!item && o.again && (agent || !o.straight)) await this.send(o); // what already went out is no reason to start an Assistant
    if (o.straight) return;
    if (!at(o.since + t(OWED_START_MS))) return;
    at(this.now() + t(MINUTE));
    const away = item ? null : await this.o.away(o.line);
    if (away) { this.tell(s, o, away, null); return; }
    const guard = agent ? await this.o.guard(agent) : null;
    if (guard) { this.tell(s, o, "The Assistant is paused at its usage limit", guard.until); return; }
    if (item?.reason === PASEO_UNREACHABLE) { this.tell(s, o, "Follow-up can't reach Paseo right now.", null); return; }
    if (item?.reason && /permission/.test(item.reason)) { this.tell(s, o, "The Assistant waits for a permission in Paseo.", null); return; }
    if (turn) { if (turn.at !== null) this.behind(s, o, turn.at); return; }
    this.tell(s, o, "The Assistant hasn't started on this yet.", null);
  }

  /** Why its turn stopped, when it goes again, and the line that says so. */
  private async plan(s: State, o: Owed, agent: string | null, t: (ms: number) => number): Promise<void> {
    const x = o.stopped!, now = this.now(), later = now + t(againMs(o));
    const guard = agent ? await this.o.guard(agent) : null, family = quotaStop(x.why, x.provider);
    x.planned = true;
    if (guard) { o.guarded = true; x.until = guard.until; o.due = now + t(GUARD_CHECK_MS); this.tell(s, o, "The Assistant is paused at its usage limit", guard.until); return; }
    if (this.givenUp(s, o)) return;
    // Follow-up or Smart Session makes room and sends the same message again (server/full-conversations.ts).
    if (conversationFull(x.why)) o.guarded = true;
    x.until = family ? await this.o.resets(family) : null;
    o.due = x.until !== null ? Math.max(now, x.until) + t(MINUTE) : later;
    if (family) return this.tell(s, o, `The Assistant is out of ${family === "codex" ? "Codex" : "Claude"} usage`, x.until);
    const error = x.why?.replace(/\s+/g, " ").trim().slice(0, 160).replace(/[.\s]+$/, "");
    this.tell(s, o, x.kind === "failed" ? `The Assistant stopped with an error before it ${o.spoke ? "finished" : "answered"}${error ? ` (${error})` : ""}.`
      : x.kind === "canceled" ? "The Assistant was stopped before it answered." : "The Assistant hasn't started on this yet.", null, o.due);
  }

  /** It goes to the Assistant once more. */
  private async resend(s: State, o: Owed, agent: string | null, t: (ms: number) => number): Promise<void> {
    if (o.guarded) {
      if (agent && await this.o.guard(agent)) { o.free = undefined; o.due = this.now() + t(GUARD_CHECK_MS); return; }
      // Just let go: the turn it resumes gets a moment to start.
      if (!o.free) { o.free = true; o.due = this.now() + t(MINUTE); return; }
    }
    Object.assign(o, { again: o.again + 1, since: this.now(), left: null, behind: undefined, spoke: undefined, stopped: null, unread: undefined, missed: undefined, due: null, guarded: undefined, free: undefined, ...(o.spoke ? { told: true } : {}) });
    // On disk first: a restart in between sends the same key, which the queue takes once.
    await this.save(s);
    await this.send(o);
  }
  private async send(o: Owed): Promise<void> {
    try { await this.o.send({ key: againKey(o), text: o.straight ? o.text : againText(o.text), images: o.images, notice: !!o.notice }); }
    catch (error) { this.o.log?.(`a message on a line goes again later: ${why(error)}`); }
  }

  /** Once per outage and line. `until`: when it can work again; `due`: when the message goes to it again. */
  private tell(s: State, o: Owed, why: string, until: number | null, due: number | null = null): void {
    if (o.straight) return; // they have it
    s.outage ??= { at: this.now(), told: [] };
    if (o.chat === null || s.outage.told.includes(o.line)) return;
    s.outage.told.push(o.line);
    const when = until !== null ? this.when(until) : null, then = when ? "then" : "once the Assistant can", straight = canGo(o);
    const kept = decides(o) ? "A decision you're needed for is here, and you get it" : o.notice ? "An answer you asked for is here, and you get it" : `Your message is kept, and it gets ${o.spoke ? "finished" : "answered"}`;
    this.say(s, o, `owed:${s.outage.at}:${o.line}`, [
      /\.$/.test(why) ? why : `${why}${when ? ` until ${when}` : ""}${o.spoke ? `${when ? "," : ""} and stopped before it finished` : ""}.`,
      straight ? `${decides(o) ? "A decision you're needed for" : "An answer you asked for"} is here, and you get it in about ten minutes at the latest.` : `${kept} ${then}${due !== null ? ` (next try ${this.when(due, true)})` : ""}.`,
      straight ? `Anything you write meanwhile is kept, and gets answered ${then}.` : "The same goes for anything you write meanwhile.",
    ].join(" "));
  }
  /** Once per turn it waits behind, per line. */
  private behind(s: State, o: Owed, turn: number): void {
    const key = `owed:busy:${turn}:${o.line}`;
    if (o.notice || s.busy.includes(key)) return;
    s.busy = [...s.busy, key].slice(-20);
    this.say(s, o, key, "The Assistant is still busy with something else. Your message is next.");
  }
  private say(s: State, o: Owed, key: string, text: string): void { s.lines.push({ key, line: o.line, chat: o.chat, thread: o.thread, text }); }
  /** "15:00", "15:00 tomorrow" in the developer's time zone; without one, how long from now. */
  private when(at: number, preposition = false): string {
    const zone = this.o.timeZone?.() ?? null, now = this.now();
    if (!zone) { const m = Math.max(1, Math.round((at - now) / MINUTE)); const long = m < 90 ? `${m} ${m === 1 ? "minute" : "minutes"}` : `${Math.round(m / 60)} hours`; return preposition ? `in about ${long}` : `about ${long} from now`; }
    const a = zoned(at, zone), clock = `${String(a.hour).padStart(2, "0")}:${String(a.minute).padStart(2, "0")}`;
    const day = a.day === zoned(now, zone).day ? "" : a.day === zoned(now + 24 * 60 * MINUTE, zone).day ? " tomorrow" : ` on ${a.day}`;
    return `${preposition ? "at " : ""}${clock}${day}`;
  }

  private arm(when: number): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.stopped || when === Infinity) return;
    this.timer = setTimeout(() => { this.timer = null; void this.change(() => undefined); }, Math.min(2 ** 31 - 1, Math.max(0, when - this.now())));
    (this.timer as { unref?: () => void }).unref?.();
  }
  private reading: Promise<State> | null = null;
  /** owed.json couldn't be read: what is owed isn't known until it can (a-failed-read-is-not-nothing). */
  private unread = false;
  private read(): Promise<State> { return this.reading ??= this.load().then(s => { this.unread = false; return s; }, error => { this.reading = null; this.unread = true; throw error; }); }
  private async load(): Promise<State> {
    const saved = await jsonIfThere<State>(join(this.o.directory, OWED_FILE));
    this.state = saved?.version === 1 && Array.isArray(saved.owed) ? saved : { version: 1, owed: [], outage: null, busy: [], done: [], lines: [] };
    this.written = JSON.stringify(this.state); // nothing owed yet: nothing written
    return this.state;
  }
  private written = "";
  private async save(s: State): Promise<void> {
    const text = JSON.stringify(s);
    if (text === this.written) return;
    await writeFileAtomic(join(this.o.directory, OWED_FILE), text, { mkdir: true });
    this.written = text;
  }
}

const why = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200);

/** The conversation a line's batch key names: `slack:<app>:<dm>:<ts>-<ts>`, `telegram:<bot>:<chat>:<id>-<id>`. */
export const chatOfKey = (key: string): string | null => key.split(":").at(-2) ?? null;
