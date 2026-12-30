import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ChannelId } from "../shared/channel-id";
import { deferredNow, type Question } from "../shared/questions";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere } from "./kept-file";

/**
 * decisions-go-through-the-assistant (docs/channels.md#decisions): a decision an agent opens about something the
 * developer asked for on Slack or Telegram isn't posted there by itself. It waits here for two minutes with the others
 * of that line; what was settled in Paseo meanwhile drops out, and the Assistant gets the rest in one notice
 * (shared/decision-report.ts), so a bundle costs one turn.
 *
 * With no Assistant here (off, on another host, never started) a decision goes to the line as before
 * (server/telegram-decisions.ts). `decision-bundle.json` is there only while something waits; without a decision for a
 * line this is never loaded.
 */

/** What this needs of a question (shared/questions.ts). */
export type DecisionRow = Pick<Question, "id" | "title" | "question" | "options" | "recommend" | "links" | "text"> & { answer: unknown; closed: unknown; later?: { until: string } | null };
/** Where it belongs on the line: the chat and bot the request came in on, and the developer's message there. Chat null: several people are there, and which of them asked isn't known. */
export type BundleRoute = { chatId: number | string | null; bot: string; replyTo?: number | string | null };
export type BundledDecision = { line: ChannelId; route: BundleRoute; agentId: string; workspaceId: string; questionId: string };
/** `key`: the notice it went into, on disk before that is handed over, so a restart hands over the same one. */
type Waiting = BundledDecision & { at: number; key?: string };
type State = { version: 1; waiting: Waiting[] };

export const BUNDLE_FILE = "decision-bundle.json";
/** How long a line's decisions are collected, from the first. */
export const BUNDLE_MS = 2 * 60_000;
/** A notice that couldn't be queued is tried again this much later, then twice that, at most an hour. */
export const BUNDLE_RETRY_MS = 60_000;
const RETRY_MAX_MS = 3_600_000;

export type DecisionBundleOptions = {
  /** Follow-up's data folder. */
  directory: string;
  /** The question as it is now; null once it's gone. */
  row(workspaceId: string, questionId: string): Promise<DecisionRow | null>;
  /** The Assistant's agent; null when there is none to tell. Throws when that can't be known now. */
  assistant(): Promise<string | null>;
  /** One notice to the Assistant, once per key (the message queue's `enqueueOnce`). */
  tell(line: ChannelId, items: readonly (BundledDecision & { row: DecisionRow })[], key: string): Promise<void>;
  /** Straight to the line, with its buttons. Throws when it can't go now: it waits here and is tried again. */
  direct(decision: BundledDecision, row: DecisionRow): Promise<void>;
  now?: () => number;
  /** Multiplies every wait (a harness runs faster). */
  scale?: number;
  log?: (line: string) => void;
};

const keyOf = (w: BundledDecision) => `decisions:${w.line}:${w.workspaceId}:${w.questionId}`;
const same = (a: BundledDecision, b: BundledDecision) => a.workspaceId === b.workspaceId && a.questionId === b.questionId;

export class DecisionBundle {
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private failures = 0;
  private retryAt = 0;
  private readonly now: () => number;
  private readonly scale: number;
  constructor(private readonly o: DecisionBundleOptions) { this.now = o.now ?? Date.now; this.scale = o.scale ?? 1; }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  /** After a start: what waited goes on. */
  start(): Promise<void> { return this.look().catch(error => { this.o.log?.(`decisions for the Assistant wait: ${why(error)}`); throw error; }); }

  /** Agents opened these. On disk when this returns; one that waits already changes nothing. */
  add(decisions: readonly BundledDecision[]): Promise<void> {
    return this.locked(async s => {
      const before = s.waiting.length;
      for (const d of decisions) if (!s.waiting.some(w => same(w, d))) s.waiting.push({ line: d.line, route: d.route, agentId: d.agentId, workspaceId: d.workspaceId, questionId: d.questionId, at: this.now() });
      if (s.waiting.length === before) return;
      await this.save(s);
      this.arm(s);
    });
  }

  /** Hand over what is due, then wait for the next. */
  look(): Promise<void> {
    return this.locked(async s => {
      if (this.now() >= this.retryAt) {
        let failed = false;
        for (const bundle of this.bundles(s)) if (bundle.due <= this.now()) {
          try { await this.hand(s, bundle.of); }
          catch (error) { failed = true; this.o.log?.(`decisions for the Assistant wait: ${why(error)}`); }
        }
        this.failures = failed ? this.failures + 1 : 0;
        this.retryAt = failed ? this.now() + Math.min(RETRY_MAX_MS, BUNDLE_RETRY_MS * 2 ** (this.failures - 1)) * this.scale : 0;
      }
      this.arm(s);
    });
  }

  /** What waits, as it goes out: what already has a notice's key, and each person's new ones on a line, from the first on. */
  private bundles(s: State): { of: Waiting[]; due: number }[] {
    const by = new Map<string, Waiting[]>();
    for (const w of s.waiting) { const k = w.key ?? `${w.line}:${w.route.chatId}`; by.set(k, [...by.get(k) ?? [], w]); }
    return [...by.values()].map(of => ({ of, due: of[0]!.key ? 0 : of[0]!.at + BUNDLE_MS * this.scale }));
  }

  private async hand(s: State, of: readonly Waiting[]): Promise<void> {
    const drop = async (gone: (w: Waiting) => boolean) => { s.waiting = s.waiting.filter(w => !(of.includes(w) && gone(w))); await this.save(s); };
    const open: (Waiting & { row: DecisionRow })[] = [];
    for (const w of of) {
      const row = await this.o.row(w.workspaceId, w.questionId);
      if (row && !row.answer && !row.closed && !deferredNow(row, this.now())) open.push({ ...w, row });
    }
    if (open.length !== of.length) await drop(w => !open.some(x => same(x, w)));
    if (!open.length) return;
    if (await this.o.assistant() === null) {
      for (const d of open) { await this.o.direct(d, d.row); await drop(w => same(w, d)); }
      return;
    }
    const key = open[0]!.key ?? keyOf(open[0]!);
    for (const w of s.waiting) if (open.some(x => same(x, w))) w.key = key;
    await this.save(s);
    await this.o.tell(open[0]!.line, open, key);
    await drop(() => true);
  }

  private locked(fn: (s: State) => Promise<void>): Promise<void> {
    const run = this.lock.then(async () => { if (!this.stopped) await fn(await this.read()); });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private arm(s: State): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !s.waiting.length) return;
    const due = Math.max(this.retryAt, Math.min(...this.bundles(s).map(b => b.due)));
    this.lookIn(due - this.now());
  }
  private lookIn(ms: number): void {
    this.timer = setTimeout(() => { this.timer = null; void this.look().catch(error => this.o.log?.(`decisions for the Assistant wait: ${why(error)}`)); }, Math.max(0, ms));
    (this.timer as { unref?: () => void }).unref?.();
  }
  private async read(): Promise<State> {
    if (this.state) return this.state;
    // Unreadable isn't "nothing waits": it is read again on the timer (a-failed-read-is-not-nothing).
    const saved = await jsonIfThere<State>(join(this.o.directory, BUNDLE_FILE)).catch(error => { if (!this.timer && !this.stopped) this.lookIn(BUNDLE_RETRY_MS * this.scale); throw error; });
    this.state = saved?.version === 1 && Array.isArray(saved.waiting) ? saved : { version: 1, waiting: [] };
    // Saved before each person had their own: under one key only the first one's chat stays, the others get their own key,
    // the same at every read (a-line-answers-the-person-who-asked).
    const first = new Map<string, Waiting>(), own = new Map<string, string>();
    for (const w of this.state.waiting) if (w.key) {
      const old = w.key, of = first.get(old) ?? w, mine = `${old}|${w.route.chatId}`;
      first.set(old, of);
      if (of.route.chatId !== w.route.chatId) own.set(mine, w.key = own.get(mine) ?? keyOf(w));
    }
    return this.state;
  }
  private async save(s: State): Promise<void> {
    const file = join(this.o.directory, BUNDLE_FILE);
    if (s.waiting.length) await writeFileAtomic(file, JSON.stringify(s), { mkdir: true });
    else await rm(file, { force: true });
  }
}

const why = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200);
