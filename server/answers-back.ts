import { join } from "node:path";
import { answerReport, type AnswerEvent } from "../shared/answer-report";
import type { RelayOrigin } from "../shared/relay";
import { backoffMs } from "../shared/channel";
import { cacheAge } from "../shared/cache-age";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere as json } from "./kept-file";
import { RELAY_FILE, type RelayRequest } from "./relay-return";

/**
 * answers-come-back-to-the-assistant (docs/channels.md#answers-come-back): what the Assistant asked an agent for the
 * developer comes back to the Assistant as a message, wherever they asked (Slack, Telegram, its chat in Paseo), and the
 * Assistant tells them. One when the request settles (the answer, or why there is none), and one when an agent has had
 * it for ten minutes, which says so when its turn was stopped or failed; one stopped after that is told once more, ten
 * minutes after it stopped. A withdrawn request says nothing, whatever its agent still replies. An answer that comes after that (`late`) is told as a
 * correction, once for each, however long after: what the Assistant said before may be wrong.
 *
 * Only a request seen while it was asking is told: `answers.json` keeps the ids, so an old answer is never told again.
 * Without a request through the Assistant nothing is read, written or timed.
 */

export type AnswerRequest = Omit<RelayRequest, "origin"> & { ask: string; via?: string; origin?: RelayOrigin | null; late?: number; withdrawn?: boolean };

/** `ended`: its agent's last turn was cut short, and whether that was told (an-agent-that-stopped-says-so). */
type Asked = { id: string; at: number; told: number | null; slow: number | null; ended?: { how: "stopped" | "failed"; at: number; told: boolean } | null; /** The last correction it was told (AnswerRequest.late). */ late?: number };
type State = { version: 1; asked: Asked[] };

export const ANSWERS_FILE = "answers.json";
/** How long an agent may have a question before the Assistant hears that it's still out. */
export const ANSWER_SLOW_MS = 10 * 60_000;
/** A message that couldn't be queued (no Assistant right now) is tried again this much later, then twice that, at most an hour. */
export const ANSWER_RETRY_MS = 60_000;
const RETRY_MAX_MS = 3_600_000;
/** A file that couldn't be read is read again this much later, then longer each time, at most a minute (a-failed-read-is-not-nothing). */
const READ_RETRY_MS = 2_000;
const KEPT = 300;
const KEEP_MS = 7 * 24 * 3_600_000;

export type AnswersBackOptions = {
  /** Follow-up's data folder: answers.json, and the lines' relays.json from before it existed. */
  directory: string;
  /** Sends the Assistant one message, once per key (the message queue's `enqueueOnce`), about this request. */
  tell(text: string, key: string, requestId: string): Promise<void>;
  /** The workspace's name as Home shows it. */
  name(workspaceId: string | null): Promise<string>;
  /** Whether the agent is in a turn now. */
  working?(agentId: string): boolean;
  now?: () => number;
  log?: (line: string) => void;
};

const mine = (r: AnswerRequest) => r.via === "assistant";

export class AnswersBack {
  private state: State | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private latest: readonly AnswerRequest[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private failures = 0;
  /** Failed reads in a row: their waits grow to a minute, apart from the ones after a failed send. */
  private unread = 0;
  /** How each agent's newest turn ended, until that is in the state: a file that can't be read now never loses it. */
  private readonly ends = new Map<string, { how: "finished" | "stopped" | "failed"; at: number }>();
  private readonly now: () => number;
  constructor(private readonly o: AnswersBackOptions) { this.now = o.now ?? Date.now; }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  /** The requests changed. One run at a time; a change during a run runs once more after it. */
  changed(requests: readonly AnswerRequest[]): Promise<void> {
    if (this.stopped || !requests.some(mine)) return this.running ?? Promise.resolve();
    this.latest = requests;
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { do { this.again = false; await this.sweep(this.latest.filter(mine)); } while (this.again && !this.stopped); }
      finally { this.running = null; }
    })();
    return this.running;
  }

  /** A turn of an agent ended: what it owes waits for nothing while that turn was cut short and no other runs. */
  async turnEnded(agentId: string, how: "finished" | "stopped" | "failed", at: number): Promise<void> {
    await this.running?.catch(() => undefined);
    if (this.stopped || !this.owes(agentId, at).length) return;
    this.ends.set(agentId, { how, at });
    const s = await this.read(); // a failed one: `sweep` is already due again, and takes it in then
    if (this.takeEnds(s)) { await this.save(s); await this.changed(this.latest); }
  }
  private owes(agentId: string, at: number): AnswerRequest[] { return this.latest.filter(r => mine(r) && r.state === "asking" && r.askedOf === agentId && !!r.deliveredAt && Date.parse(r.deliveredAt) <= at); }
  private takeEnds(s: State): boolean {
    let dirty = false;
    for (const [agentId, { how, at }] of this.ends) {
      const owed = this.owes(agentId, at);
      for (const a of s.asked) if (owed.some(r => r.id === a.id) && a.told === null && !a.ended?.told && (how !== "finished" || a.ended)) { a.ended = how === "finished" ? null : { how, at, told: false }; dirty = true; }
    }
    this.ends.clear();
    return dirty;
  }

  private async sweep(requests: readonly AnswerRequest[]): Promise<void> {
    const s = await this.read().catch(error => { this.lookIn(backoffMs(++this.unread, { min: READ_RETRY_MS, max: ANSWER_RETRY_MS })); throw error; }); // unreadable isn't "nothing asked": again later
    this.unread = 0;
    const now = this.now();
    let dirty = false, due = Infinity, failed = false;
    // Every open one is on disk before anything is told, so a restart in between still knows it was open.
    for (const r of requests) if (r.state === "asking" && !s.asked.some(a => a.id === r.id)) { s.asked.push({ id: r.id, at: now, told: null, slow: null }); dirty = true; }
    // A correction of one whose entry is gone (settled long ago, before entries were kept as long as their request).
    for (const r of requests) if (r.late && r.state !== "asking" && !s.asked.some(a => a.id === r.id)) { s.asked.push({ id: r.id, at: now, told: now, slow: null }); dirty = true; }
    if (this.takeEnds(s)) dirty = true;
    if (dirty) await this.save(s);
    for (const r of requests) {
      const a = s.asked.find(x => x.id === r.id);
      if (!a || a.told !== null && (r.late ?? 0) <= (a.late ?? 0)) continue;
      const event = settled(r);
      if (event === "asking") {
        if (!r.deliveredAt) continue;
        const cut = a.ended && !a.ended.told ? a.ended : null;
        if (a.slow !== null && !cut) continue;
        const at = (a.slow === null ? Date.parse(r.deliveredAt) : cut!.at) + ANSWER_SLOW_MS;
        if (at > now) { due = Math.min(due, at); continue; }
        const ended = cut && !(r.askedOf && this.o.working?.(r.askedOf)) ? cut : null;
        if (a.slow !== null && !ended) { a.ended = null; await this.save(s); continue; } // it works again: its next end says how that went
        if (!await this.tell(r, { kind: "slow", minutes: Math.round((now - Date.parse(r.deliveredAt)) / 60_000), ...(ended ? { ended: ended.how } : {}) }, `answer-${a.slow === null ? "slow" : "stopped"}:${r.id}`)) { failed = true; continue; }
        a.slow ??= now;
        if (ended) ended.told = true;
      } else {
        if (event && !await this.tell(r, r.late && event.kind === "answered" ? { ...event, late: true } : event, `answer:${r.id}${r.late ? `:${r.late}` : ""}`)) { failed = true; continue; }
        a.told = now;
        if (r.late) a.late = r.late;
      }
      await this.save(s);
    }
    this.failures = failed ? this.failures + 1 : 0;
    if (failed) due = Math.min(due, now + this.retryMs(this.failures));
    this.lookIn(due - now);
  }
  private retryMs(failures: number): number { return Math.min(RETRY_MAX_MS, ANSWER_RETRY_MS * 2 ** (failures - 1)); }
  private lookIn(ms: number): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.stopped || ms === Infinity) return;
    this.timer = setTimeout(() => { this.timer = null; void this.changed(this.latest).catch(error => this.o.log?.(`an answer for the Assistant waits: ${why(error)}`)); }, Math.max(0, ms));
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async tell(r: AnswerRequest, event: AnswerEvent, key: string): Promise<boolean> {
    try {
      await this.o.tell(answerReport({ ask: r.ask, name: await this.o.name(r.workspaceId), agentId: r.askedOf, origin: r.origin ?? null, event }), key, r.id);
      return true;
    } catch (error) { this.o.log?.(`an answer for the Assistant waits: ${why(error)}`); return false; }
  }

  private async read(): Promise<State> {
    if (this.state) return this.state;
    const saved = await json<State>(join(this.o.directory, ANSWERS_FILE));
    if (saved?.version === 1 && Array.isArray(saved.asked)) return this.state = saved;
    // From before 2.11.0: a line answered by itself and kept what it still owed in its own file.
    const lines = await Promise.all(["telegram", "slack"].map(c => json<{ bound?: { id: string; at: number; answered: number | null; status: number | null }[] }>(join(this.o.directory, c, RELAY_FILE))));
    return this.state = { version: 1, asked: lines.flatMap(l => Array.isArray(l?.bound) ? l.bound : []).map(b => ({ id: b.id, at: b.at, told: b.answered ?? null, slow: b.status ?? null })) };
  }
  private async save(s: State): Promise<void> {
    const now = this.now();
    // One whose request is still kept stays: a correction can come as long.
    const kept = new Set(this.latest.filter(mine).map(r => r.id));
    s.asked = s.asked.filter(a => kept.has(a.id) || (a.told === null ? cacheAge(now, a.at) < 31 * 24 * 3_600_000 : cacheAge(now, a.told) < KEEP_MS)).filter((a, i, all) => kept.has(a.id) || i >= all.length - KEPT);
    await writeFileAtomic(join(this.o.directory, ANSWERS_FILE), JSON.stringify(s), { mkdir: true });
  }
}

const why = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200);

/** What the Assistant hears about a request as it is now; null once the developer withdrew it. */
function settled(r: AnswerRequest): AnswerEvent | "asking" | null {
  if (r.state === "asking") return "asking";
  if (r.withdrawn) return null;
  if (r.state === "failed") return { kind: "failed", why: r.error };
  if (r.state !== "answered" && r.state !== "chat") return null;
  return r.answer?.trim() ? { kind: "answered", answer: r.answer } : { kind: "unread" };
}
