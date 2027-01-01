import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { clipText } from "../shared/clip-text";
import { prKeyUrl } from "../shared/forge";
import { ASSISTANT_KEY, holderOf, type State, type Workspace } from "../shared/model";
import { closeAsk, isOpen, nextQuestionId, QUESTION_ASK_TITLE_MAX, questionTitle, type Question, type QuestionMode } from "../shared/questions";
import { writeFileAtomic } from "./atomic-write";
import { withHeld } from "./deployment-anchor";
import { actsOf, CARD_IS_THE_ASK, isActing, MESSAGE_MAX, type FrozenAct, type Said } from "./card-acts";

/**
 * answers-wait-on-one-card (docs/prs.md#answers-on-review-comments): what an agent would answer on the review comments of
 * the developer's own pull request, kept until they press. One card per pull request, with every answer whole; a press
 * sends exactly those that still fit, read fresh, and says which didn't. The texts are here and on the card only, never
 * in a log, and gone once they were sent or turned down.
 */
export const ANSWERS_FILE = "pr-answers.json";
/** A turn that goes on doesn't keep its answers back longer than this after the last one. */
export const ANSWERS_WAIT_MS = 10 * 60_000;
/** How long an answer nobody knows the fate of holds its thread: GitHub may only be slow to show it. */
export const UNKNOWN_MS = 2 * 60_000;
/** How long a dismissed card keeps its answers, so that Undo brings them back whole. */
export const UNDO_MS = 60_000;
const USED_KEPT_MS = 60 * 86_400_000;
/** A pull request nobody follows any more: what was kept about it goes. */
const LOST_MS = 30 * 86_400_000;
export const SEND_THEM = "Send them", SEND_IT = "Send it", NOT_NOW = "Not now";

/** One thread as it is now: its newest comments, oldest first, never a kept read. */
export type ThreadTail = { resolved: boolean; canReply: boolean; canResolve: boolean; comments: readonly { id: string; author: string; body: string; at: number; /** Its last edit. */ edited?: number; /** Written by the account that answers here. Missing: not known. */ own?: boolean }[] };
export type Tails = { /** The pull request is open. */ open: boolean; threads: ReadonlyMap<string, ThreadTail> };
/** A thread as the agent read it. `last`: the newest comment it could see; null when the thread has more than were read. */
export type ReadThread = { where: string; last: string | null };

type Answer = {
  /** New with every change, so a card from before a change sends nothing. */ id: string;
  thread: string; where: string; body: string | null; resolve: boolean;
  /** The comment it answers: the newest one then. */ last: string; /** Whose, and how it begins. */ to: string;
  at: string; by: string; state: "waiting" | "sending" | "unknown"; /** When it began to go out. */ sent?: string;
};
/** Turned down: that thread isn't asked about again until somebody writes in it. `words`: they added something, so the agent may prepare another. */
type No = { thread: string; last: string; at: string; words?: true };
type Group = { workspaceId: string; key: string; at: string; answers: Answer[]; no: No[]; /** What the last press didn't send, for the next card. */ told: string[]; /** What became of an answer of the pressed card: null when it went. */ ended: Record<string, string | null> };
type Used = { by: string; thread: string; act: "reply" | "resolve"; at: string; /** The comment it sent. */ comment?: string };
type File = { version: 1; groups: Group[]; used: Used[]; /** The comments Follow-up wrote, by the press or for an agent: none of them is somebody writing there. */ ours?: { id: string; at: string }[] };
/** A thread as an agent's dry run showed it; no `newest`: that couldn't be read. */
export type SeenThread = { newest?: string; resolved?: boolean };
/** Nothing was written, so a permission that was used for it is given back (`posted`, server/their-word-gate.ts). */
export class HeldBack extends Error { readonly posted = false; constructor(readonly reply: Record<string, unknown>, /** The setting that allowed it is off by now. */ readonly off = false) { super(String(reply.why)); } }

export type AnswersDeps = {
  directory: string;
  store: { snapshot(): Promise<State>; mutate<T>(work: (s: State) => T): Promise<T>; mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  /** The thread as the agent's own read has it. Throws when it isn't on the pull request. */ read(key: string, thread: string): Promise<ReadThread>;
  /** These threads as they are now, in one request. Throws when they can't all be read. */ tails(key: string, threads: readonly string[]): Promise<Tails>;
  /** As the developer. `posted: false` on an error says that nothing was written. */
  reply(key: string, thread: string, body: string): Promise<unknown>;
  resolve(key: string, thread: string): Promise<unknown>;
  /** Whether the developer lets agents answer there by themselves by now. */ allowed(key: string): Promise<boolean>;
  mode(): Promise<QuestionMode>;
  asked(caller: string | null, workspaceId: string, question: Question): void;
  now?(): number;
  log?(line: string): void;
};

const NOTHING_SENT = "Nothing was sent.";
export const NO_OTHER_WAY = "Another command (gh, glab, the API) isn't allowed to do it either.";
const line = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
const flat = (s: string) => s.replace(/\r\n?/g, "\n").trim();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const n = (count: number) => count === 1 ? "1 answer" : `${count} answers`;
const UNCLEAR = "GitHub gave no clear answer.";
const UNREAD = "The threads couldn't be read, so nothing was sent", UNREAD_REST = "The other threads couldn't be read, so nothing was sent there";
const BY_ITSELF = "Agents may answer review comments here by themselves now, so the answers that still fit go out without a press.";
const REPLACED = "has all of them.";
const ALREADY = (resolved: boolean) => ({ why: "This very answer is there already, as the newest comment of the thread.", next: `Nothing was sent again.${resolved ? " The thread is resolved too." : " Go on: pr_resolve it when it is handled."}` });
const RULE = "\n\n---\n\n";
/** An answer as the card shows it: where, then its whole text. */
const block = (a: Pick<Answer, "where" | "body" | "resolve" | "to">) => `${a.where}, ${a.to}\n${a.body === null ? "Resolve this thread, without an answer." : `${a.body}${a.resolve ? "\n(Then the thread is resolved.)" : ""}`}`;
/** The comment an answer became: its very text, after the comment it answers, from the account that answers here. The same words from somebody else are theirs. */
const became = (a: Pick<Answer, "body" | "last">, comments: ThreadTail["comments"]) => a.body === null ? undefined : comments.slice(comments.findIndex(c => c.id === a.last) + 1).find(c => c.own && flat(c.body) === a.body);
const nameOf = (a: Pick<Answer, "where" | "body">) => `${a.body === null ? "resolving the thread" : "the answer"} on ${a.where}`;
const exactOf = (a: Answer) => createHash("sha256").update(JSON.stringify([a.thread, a.body, a.resolve, a.last])).digest("hex");

/**
 * Whether a newer answer for its thread is among these: the one rule for the card, for a Not now and for what goes out by
 * itself. By when each was prepared, since one that was changed keeps its place in the list; at the same time, the later one.
 */
export const superseded = <T extends Pick<Answer, "thread" | "at">>(a: T, among: readonly T[]): boolean => among.some((b, i) => b !== a && b.thread === a.thread && (Date.parse(b.at) - Date.parse(a.at) || i - among.indexOf(a)) > 0);

/** Why an answer isn't sent any more, from the thread as it is now; null when it still fits. */
export function noLongerFits(a: Pick<Answer, "thread" | "last" | "body" | "resolve">, now: Tails): string | null {
  const t = now.threads.get(a.thread);
  if (!now.open) return "The pull request isn't open any more.";
  if (!t) return "The thread isn't there any more.";
  if (t.resolved) return "The thread is resolved already.";
  if (t.comments.at(-1)?.id !== a.last) return "Somebody wrote in the thread after it was prepared.";
  if (a.body !== null && !t.canReply) return "You can't reply on this thread.";
  if (a.resolve && !t.canResolve) return "Only someone with write access can resolve this thread.";
  return null;
}

export class PrAnswers {
  private file: File | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;
  private readonly path: string;
  /** Answers this worker is sending: one that says so and isn't here was cut off by a restart. */
  private mine = new Set<string>();
  constructor(private d: AnswersDeps) { this.path = join(d.directory, ANSWERS_FILE); }
  private now() { return this.d.now?.() ?? Date.now(); }
  private iso() { return new Date(this.now()).toISOString(); }
  private turn<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next; }

  private async load(): Promise<File> {
    if (this.file) return this.file;
    // Only a missing file is an empty one: anything else throws, and what can't be read is never taken for nothing.
    const text = await readFile(this.path, "utf8").catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; });
    const file = text === null ? { version: 1, groups: [], used: [] } : JSON.parse(text) as Partial<File>;
    if (file.version !== 1 || !Array.isArray(file.groups) || !Array.isArray(file.used)) throw new Error(`${ANSWERS_FILE} isn't in the expected form`);
    // Another read may have ended first, and a change been saved since.
    return this.file ??= file as File;
  }
  /** One change of the file: on disk before anything goes on, or not made at all. */
  private async change<T>(work: (f: File) => T): Promise<T> {
    const next = structuredClone(await this.load()), out = work(next);
    next.groups = next.groups.filter(g => g.answers.length || g.no.length || g.told.length || Object.keys(g.ended).length);
    next.used = next.used.filter(u => this.now() - Date.parse(u.at) < USED_KEPT_MS);
    if (next.ours) next.ours = next.ours.filter(c => this.now() - Date.parse(c.at) < USED_KEPT_MS);
    await writeFileAtomic(this.path, JSON.stringify(next), { mode: 0o600, mkdir: true });
    this.file = next;
    return out;
  }
  private async group(workspaceId: string, key: string) { return (await this.load()).groups.find(g => g.workspaceId === workspaceId && same(g.key, key)); }
  private static of(f: File, workspaceId: string, key: string, at: string): Group {
    let g = f.groups.find(g => g.workspaceId === workspaceId && same(g.key, key));
    if (!g) f.groups.push(g = { workspaceId, key, at, answers: [], no: [], told: [], ended: {} });
    return g;
  }

  // ---------- an agent prepares one ----------

  /** Keeps an answer (`body`), or that a thread is to be resolved (`resolve`), beside what is kept for that thread already. */
  prepare(by: string, workspaceId: string, a: { key: string; thread: string; body?: string; resolve?: boolean }): Promise<Record<string, unknown>> {
    return this.turn(async () => {
      const no = (why: string, next = "") => ({ ran: false, why, next: [NOTHING_SENT, next, NO_OTHER_WAY].filter(Boolean).join(" ") });
      let was: ReadThread, now: Tails;
      try { was = await this.d.read(a.key, a.thread); now = await this.d.tails(a.key, [a.thread]); } catch (error) { return no(`The thread couldn't be read just now: ${line(error)}`, "Try again in a minute."); }
      const t = now.threads.get(a.thread), last = t?.comments.at(-1);
      if (!last) return no("The thread isn't there any more.");
      // One nobody knew the fate of: this fresh read says it, and either way it no longer stands in the way of another.
      const lost = (await this.group(workspaceId, a.key))?.answers.find(x => x.thread === a.thread && x.state === "unknown");
      if (lost && this.now() - Date.parse(lost.sent ?? lost.at) < UNKNOWN_MS) return no("Nobody knows yet whether the last answer on this thread went out.", "Prepare it again in two minutes: the thread is looked at then.");
      const went = lost && became(lost, t!.comments), after = went ? "The last answer on this thread went out after all" : null;
      if (lost) { await this.change(f => { const g = PrAnswers.of(f, workspaceId, a.key, this.iso()); g.answers = g.answers.filter(x => x.id !== lost.id); }); await this.hold(); }
      if (went?.id === last.id && a.body !== undefined) return no(`${after}, and nobody wrote there since.`, "Read pr_detail again, and prepare another only when something is still open.");
      // Sent already, by a press or another way: kept once more, the next press would write it a second time.
      if (a.body !== undefined && flat(last.body) === flat(a.body)) return { ran: false, already: true, ...ALREADY(t!.resolved) };
      if (was.last !== null && was.last !== last.id) return no(`${after ? `${after}. ` : ""}Somebody wrote in this thread since you read it.`, "Read pr_detail again, then answer what it says now.");
      const wrong = noLongerFits({ thread: a.thread, last: last.id, body: a.body ?? null, resolve: !!a.resolve }, now);
      if (wrong) return no(wrong);
      // A Dismiss whose minute ended meanwhile is a not now, and its timer may still be behind this in the queue.
      await this.settle(workspaceId);
      const g = await this.group(workspaceId, a.key), mine = g?.answers.filter(x => x.thread === a.thread) ?? [], gone = this.onDismissed(holderOf(await this.d.store.snapshot(), workspaceId));
      // One on a card they dismissed a moment ago is kept beside the next one, so that Undo brings it back whole.
      const newest = (of: Answer[]) => of.find(x => !superseded(x, of)), kept = newest(mine.filter(x => !gone.has(x.id))), dismissed = newest(mine.filter(x => gone.has(x.id))), stands = (x: { last: string; at: string }) => x.last === last.id && (last.edited ?? last.at) <= Date.parse(x.at);
      // The same mark as withHeld's (server/deployment-anchor.ts): an edit after it is something new, as a comment is.
      const down = g?.no.find(x => x.thread === a.thread && stands(x));
      if (kept?.state === "sending") return no("An answer on this thread is being sent right now.");
      if (!kept && dismissed && stands(dismissed) || down && !down.words) return no("The developer already said not now to an answer on this thread.", "It isn't asked again until somebody writes there: it takes their own words to you.");
      const next: Answer = { id: randomUUID(), thread: a.thread, where: was.where, body: a.body !== undefined ? flat(a.body) : kept?.last === last.id ? kept.body : null, resolve: !!a.resolve || (kept?.last === last.id && kept.resolve),
        last: last.id, to: `on "${clipText(last.body.replace(/\s+/g, " ").trim(), 90)}" (${last.author})`, at: this.iso(), by, state: "waiting" };
      const over = block(next).length - MESSAGE_MAX;
      if (over > 0) return no(`The answer is too long for the developer's card, by ${over} characters.`, "Make it shorter and prepare it again.");
      await this.change(f => {
        const g = PrAnswers.of(f, workspaceId, a.key, next.at), i = g.answers.findIndex(x => x.id === kept?.id);
        // It keeps its place among the others.
        if (i < 0) g.answers.push(next); else g.answers[i] = next;
        g.answers = g.answers.filter(x => x.thread !== a.thread || x.id === next.id || gone.has(x.id));
        g.no = g.no.filter(x => x.thread !== a.thread); g.at = next.at;
      });
      await this.hold();
      this.later(workspaceId, a.key, ANSWERS_WAIT_MS);
      return { ran: false, prepared: true, ...(was.last === null ? { newest: `${last.author}: ${clipText(last.body, 600)}` } : {}),
        why: "The PR workflow doesn't let agents answer review comments by themselves, and the developer hasn't asked for it.",
        next: `${after ? `${after}. ` : ""}Prepared, and nothing was sent: when your turn ends the developer gets one card with all your answers on ${a.key}. ${CARD_IS_THE_ASK} Go on with the others; you hear in this chat when they press.${was.last === null ? " This thread is longer than you read, and `newest` is its last comment: if your answer doesn't fit it, prepare another." : ""} ${NO_OTHER_WAY}` };
    });
  }

  // ---------- an agent answers by itself ----------

  /**
   * One answer, or one resolve, that an agent may send itself (an-answer-goes-out-once). It waits its turn behind the
   * presses, as every answer goes through this one queue, and reads the thread right before: `write` runs only while the
   * thread is as the agent's dry run showed it. Its very text there already: nothing is written, and it hears that.
   */
  direct(key: string, thread: string, a: { act: "reply" | "resolve"; body?: string; by: string; saw: SeenThread; /** By the setting: whether it still allows it. */ may?: () => Promise<boolean> }, write: () => Promise<{ out: unknown; comment?: string }>): Promise<unknown> {
    return this.turn(async () => {
      const no = (why: string, next = ""): never => { throw new HeldBack({ ran: false, why, next: [NOTHING_SENT, next, NO_OTHER_WAY].filter(Boolean).join(" ") }); };
      let now: Tails;
      try { now = await this.d.tails(key, [thread]); } catch (error) { return no(`The thread couldn't be read just now: ${line(error)}`, "Try again in a minute."); }
      const t = now.threads.get(thread), last = t?.comments.at(-1), file = await this.load();
      if (!t || !last) return no("The thread isn't there any more.");
      if (a.act === "reply" && flat(last.body) === flat(a.body ?? "")) return { ran: false, already: true, ...ALREADY(t.resolved) };
      if (a.act === "resolve" && t.resolved) return { ran: false, already: true, why: "The thread is resolved already.", next: "Nothing was sent." };
      const lost = file.groups.filter(g => same(g.key, key)).flatMap(g => g.answers).find(x => x.thread === thread && x.state !== "waiting" && this.now() - Date.parse(x.sent ?? x.at) < UNKNOWN_MS);
      if (lost && !became(lost, t.comments)) return no("Nobody knows yet whether the last answer on this thread went out.", "Try again in two minutes: the thread is looked at then.");
      if (a.saw.newest === undefined) return no("The thread couldn't be read for your dry run.", "Run the dry run again.");
      // An agent resolves after its own answer, so what Follow-up wrote there since is no news to it.
      const since = t.comments.slice(t.comments.findIndex(c => c.id === a.saw.newest) + 1), ours = new Set([...file.ours ?? [], ...file.used.map(u => ({ id: u.comment }))].map(c => c.id));
      if (last.id !== a.saw.newest && !(a.act === "resolve" && since.every(c => ours.has(c.id)))) return no("Somebody wrote in this thread since you read it, or another answer went out there.", "Read pr_detail again, then answer only what is still open.");
      if (a.act === "reply" && t.resolved && !a.saw.resolved) return no("The thread was resolved since you read it.", "Read pr_detail again, then answer only what is still open.");
      if (a.may && !await a.may().catch(() => false)) throw new HeldBack({ ran: false, why: "The setting changed meanwhile: agents don't answer here by themselves any more.", next: `${NOTHING_SENT} Send it again.` }, true);
      const { out, comment } = await write();
      if (comment) await this.wrote(comment, a.by, thread).catch(error => this.failed(error));
      return out;
    });
  }
  /** `by`: what allowed an agent's reply; none for one that a press sent. */
  private wrote(comment: string, by?: string, thread?: string): Promise<void> {
    return this.change(f => {
      (f.ours ??= []).push({ id: comment, at: this.iso() });
      if (!by || !thread) return;
      const u = f.used.find(u => u.by === by && u.thread === thread && u.act === "reply");
      if (u) u.comment = comment; else f.used.push({ by, thread, act: "reply", at: this.iso(), comment });
    });
  }

  // ---------- a permission for single threads ----------

  /**
   * One reply and one resolve on a thread that the developer allowed beforehand (`by`: that permission's own id), while
   * `last` is still its newest comment, or the one sent for it. Written down before it is sent. False: it doesn't cover this.
   */
  async use(by: string, key: string, thread: string, act: Used["act"], last: string): Promise<boolean> {
    return this.turn(async () => {
      const now = await this.d.tails(key, [thread]), newest = now.threads.get(thread)?.comments.at(-1)?.id;
      const mine = (await this.load()).used.filter(u => u.by === by && u.thread === thread);
      if (!now.open || !newest || mine.some(u => u.act === act) || (newest !== last && !mine.some(u => u.comment === newest))) return false;
      await this.change(f => { f.used.push({ by, thread, act, at: this.iso() }); });
      return true;
    });
  }
  /** Nothing went out after all, so that permission still stands. */
  async unused(by: string, thread: string, act: Used["act"]): Promise<void> {
    await this.turn(() => this.change(f => { f.used = f.used.filter(u => !(u.by === by && u.thread === thread && u.act === act && !u.comment)); }));
  }
  /** It was answered or resolved another way: what was kept for that thread goes, and an open card is made again without it. What they pressed already is that press's: it reads the thread and does what is left. */
  async done(key: string, thread: string, act: Used["act"]): Promise<void> {
    const held = (await this.load()).groups.filter(g => same(g.key, key) && g.answers.some(a => a.thread === thread && a.state !== "sending"));
    for (const { workspaceId } of held) {
      const left = await this.turn(async () => {
        const cards = (w: Workspace | undefined) => (w?.questions ?? []).filter(q => isOpen(q) && cardOf(q) && same(cardOf(q)!.key, key));
        const pressed = new Set((holderOf(await this.d.store.snapshot(), workspaceId)?.questions ?? []).flatMap(q => isActing(q) ? cardOf(q)?.ids ?? [] : []));
        const stays = (a: Answer) => a.thread !== thread || a.state === "sending" || pressed.has(a.id), resolves = act === "reply" && !!(await this.group(workspaceId, key))?.answers.some(a => !stays(a) && a.resolve);
        await this.change(f => { const g = PrAnswers.of(f, workspaceId, key, this.iso()); g.answers = g.answers.filter(stays); });
        const asked = cards(holderOf(await this.d.store.snapshot(), workspaceId)).length > 0, g = await this.group(workspaceId, key);
        const more = !!g && (g.answers.some(a => a.state === "waiting") || !!g.told.length);
        if (asked && !more) await this.d.store.mutateWorkspace(workspaceId, w => { for (const q of cards(w)) closeAsk(q, { at: this.iso(), reason: resolves ? "Answered already, without resolving the thread." : "Answered already.", by: null }); });
        await this.settle(workspaceId); await this.hold();
        return asked && more;
      });
      if (left) await this.ask(workspaceId, key);
    }
  }
  /** When the newest comment of a thread was written that isn't an agent's own reply; null when the thread is gone. */
  async newest(key: string, thread: string): Promise<number | null> {
    const own = new Set((await this.load()).used.flatMap(u => u.thread === thread && u.comment ? [u.comment] : []));
    return (await this.d.tails(key, [thread])).threads.get(thread)?.comments.findLast(c => !own.has(c.id))?.at ?? null;
  }

  // ---------- the card ----------

  private later(workspaceId: string, key: string, ms: number) { this.wake(`${workspaceId} ${key.toLowerCase()}`, ms, () => this.ask(workspaceId, key)); }
  private wake(id: string, ms: number, work: () => Promise<void>) {
    clearTimeout(this.timers.get(id));
    if (this.stopped) return;
    const t = setTimeout(() => { this.timers.delete(id); void work().catch(error => this.failed(error)); }, Math.max(0, ms));
    t.unref?.();
    this.timers.set(id, t);
  }
  private failed(error: unknown) { this.d.log?.(`the card with prepared answers: ${line(error)}`); }
  stop() { this.stopped = true; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
  /** After a start: what waited goes on waiting, and a card that is missing is made. */
  async open(): Promise<void> {
    for (const g of [...(await this.load()).groups]) if (g.answers.some(a => a.state === "waiting") || g.told.length) this.later(g.workspaceId, g.key, Date.parse(g.at) + ANSWERS_WAIT_MS - this.now());
    await this.pass();
  }
  async turnEnded(agentId: string): Promise<void> {
    for (const g of [...(await this.load()).groups]) if (g.answers.some(a => a.by === agentId && a.state === "waiting")) await this.ask(g.workspaceId, g.key);
  }

  /** The one card of a pull request: made, or made again when an answer came or changed. */
  ask(workspaceId: string, key: string): Promise<void> {
    return this.turn(async () => {
      await this.settle(workspaceId);
      const removed = this.onDismissed(holderOf(await this.d.store.snapshot(), workspaceId));
      const g = await this.group(workspaceId, key), all = g?.answers.filter(a => a.state === "waiting" && !removed.has(a.id)) ?? [];
      // Undo brought one back that has a newer one beside it by now: the newer one stands, as whenever an answer changes.
      const waiting = all.filter(a => !superseded(a, all)), older = all.filter(a => !waiting.includes(a)).map(a => a.id);
      if (!g || (!waiting.length && !g.told.length)) return;
      const mode = await this.d.mode(), at = this.iso(), told = [...g.told];
      const on: Answer[] = [];
      for (const a of waiting) { if ([...on, a].map(block).join(RULE).length > MESSAGE_MAX) break; on.push(a); }
      const made = await this.d.store.mutateWorkspace(workspaceId, w => {
        const cards = w.questions.filter(q => cardOf(q) && same(cardOf(q)!.key, key));
        // Pressed and not over yet: the next card comes after it.
        if (cards.some(isActing)) { older.length = 0; return null; }
        const open = cards.filter(isOpen), was = open.find(q => { const c = cardOf(q)!; return c.of === waiting.length && c.ids.join() === on.map(a => a.id).join(); });
        if (was && !told.length) { for (const old of open) if (old !== was) closeAsk(old, { at, reason: `${was.id} ${REPLACED}`, by: null }); return null; }
        const q = on.length ? answersCard(w, key, on, waiting.length, told, mode, at) : newsCard(w, key, told, waiting[0]?.by ?? null, mode, at);
        for (const old of open) closeAsk(old, { at, reason: `${q.id} ${REPLACED}`, by: null });
        w.questions.push(q);
        return structuredClone(q);
      });
      if (older.length) await this.change(f => { const g = PrAnswers.of(f, workspaceId, key, at); g.answers = g.answers.filter(a => !older.includes(a.id)); });
      if (!made) return;
      if (told.length) await this.change(f => { PrAnswers.of(f, workspaceId, key, at).told.splice(0, told.length); });
      this.d.asked(made.askedBy, workspaceId, made);
    });
  }

  /** What a press does: the same answers, and how to send them (server/card-runner.ts compares it with the card first). */
  async plan(args: { workspaceId: string; key: string; ids: readonly string[] }): Promise<{ reply: Record<string, any>; run(began: () => void): Promise<unknown> }> {
    await this.turn(() => this.lookUp(args.workspaceId, args.key));
    const g = await this.group(args.workspaceId, args.key), on = (g?.answers ?? []).filter(a => args.ids.includes(a.id) && a.state === "waiting");
    return { reply: { ...(on.length ? { said: saidOf(args.key, on, on.length) } : { why: "None of these answers waits any more." }), ended: { ...g?.ended } }, run: began => this.turn(() => this.send(args.workspaceId, args.key, on, began)) };
  }

  /**
   * Answers that waited go out by themselves once the developer lets agents answer there: they just allowed exactly that,
   * so nobody presses a second time. Only those that still fit their thread; the others are the agent's again. The
   * Assistant's never do (it needs their word for its very text), and a card they pressed is that press's.
   */
  private async release(): Promise<void> {
    for (const { workspaceId, key } of [...(await this.load()).groups]) {
      if (workspaceId === ASSISTANT_KEY || !(await this.group(workspaceId, key))?.answers.some(a => a.state === "waiting") || !await this.byItself(workspaceId, key)) continue;
      const went = await this.turn(async () => {
        await this.settle(workspaceId);
        const waiting = (await this.group(workspaceId, key))?.answers.filter(a => a.state === "waiting") ?? [];
        // Unread, everything stays as it is, the card too: the next pass tries again.
        const now = waiting.length ? await this.d.tails(key, waiting.map(a => a.thread)).catch(() => null) : null;
        // Read again here: its turn and the threads took a while, and they may have taken it back meanwhile.
        if (!now || !await this.byItself(workspaceId, key)) return false;
        const dismissed = await this.d.store.mutateWorkspace(workspaceId, w => {
          const cards = w.questions.filter(q => cardOf(q) && same(cardOf(q)!.key, key));
          // Whatever they pressed meanwhile decides.
          if (cards.some(q => isActing(q) || !isOpen(q) && !this.undoable(q))) return null;
          for (const q of cards) if (isOpen(q)) closeAsk(q, { at: this.iso(), reason: BY_ITSELF, by: null });
          return this.onDismissed(w);
        });
        const left = dismissed ? waiting.filter(a => !dismissed.has(a.id)) : [], on = left.filter(a => !superseded(a, left));
        if (!on.length) return false;
        // An older one that Undo brought back goes, as on the card: left behind, it would be asked about after the newer went.
        if (on.length < left.length) await this.change(f => { const g = PrAnswers.of(f, workspaceId, key, this.iso()); g.answers = g.answers.filter(a => !left.some(x => x.id === a.id) || on.some(x => x.id === a.id)); });
        await this.send(workspaceId, key, on, () => undefined, now);
        await this.settle(workspaceId);
        // No press reads what became of these.
        await this.change(f => { const g = PrAnswers.of(f, workspaceId, key, this.iso()); for (const a of on) delete g.ended[a.id]; });
        return true;
      });
      if (went && !holderOf(await this.d.store.snapshot(), workspaceId)?.archived) await this.ask(workspaceId, key);
    }
  }
  /** Whether an answer may go out there right now though nobody pressed. A setting that can't be read is off. */
  private async byItself(workspaceId: string, key: string): Promise<boolean> {
    const holder = holderOf(await this.d.store.snapshot(), workspaceId);
    return !!holder && !holder.archived && await this.d.allowed(key).catch(() => false);
  }

  /** Each answer that still fits, one after another. Nothing at all when the threads can't be read. `read`: nobody pressed, and this was just read. */
  private async send(workspaceId: string, key: string, on: readonly Answer[], began: () => void, read?: Tails): Promise<unknown> {
    const patch = (work: (g: Group) => void) => this.change(f => work(PrAnswers.of(f, workspaceId, key, this.iso())));
    let now: Tails;
    try { now = read ?? await this.d.tails(key, on.map(a => a.thread)); } catch (error) {
      await patch(g => { g.told.push(`${UNREAD}: ${line(error)}`); });
      throw new Error(`${UNREAD}: ${line(error)}`);
    }
    // Between the press and its turn here the agent may have prepared another in its place.
    const waits = new Set((await this.group(workspaceId, key))?.answers.flatMap(a => a.state === "waiting" ? [a.id] : []));
    const results: { key: string; state: string; result?: string }[] = [];
    const end = async (a: Answer, why: string | null, state: "sent" | "gone" | "unknown", quiet = false) => {
      await patch(g => {
        const kept = g.answers.find(x => x.id === a.id);
        if (state === "unknown" && kept) kept.state = "unknown"; else g.answers = g.answers.filter(x => x.id !== a.id);
        g.ended[a.id] = why;
        if (why && !quiet) g.told.push(`${a.where}: ${why}`);
      });
      results.push({ key: a.id, state: why === null ? "submitted" : state === "unknown" ? "uncertain" : "failed", ...(why ? { result: why } : {}) });
    };
    for (const [i, a] of on.entries()) {
      // Again right before each one: the answers before it took a while, and another worker may still run during an update.
      if (i) try { now = await this.d.tails(key, [a.thread]); } catch (error) {
        const why = `${UNREAD_REST}: ${line(error)}`;
        if (!read) await patch(g => { g.told.push(why); });
        for (const left of on.slice(i)) results.push({ key: left.id, state: "failed", result: why });
        break;
      }
      const t = now.threads.get(a.thread), there = t && became(a, t.comments), rest = there ? { ...a, body: null } : a;
      if (there && (!a.resolve || t.resolved)) { await end(a, null, "sent"); continue; }
      if (there && there.id !== t.comments.at(-1)!.id) { await end(a, "The answer is there already, and somebody wrote after it, so the thread isn't resolved.", "gone", !!read); continue; }
      const why = noLongerFits(there ? { ...rest, last: there.id } : a, now);
      if (why) { await end(a, `Not sent. ${why}`, "gone", !!read); continue; }
      // Nobody pressed, so it goes by the setting as it is now. The rest waits for a press.
      if (read && !await this.byItself(workspaceId, key)) break;
      // Its very text is there, so what is left is what they pressed too, whoever wrote it.
      if (!there && !waits.has(a.id)) { await end(a, "Not sent. The agent changed this answer after you pressed.", "gone", !!read); continue; }
      this.mine.add(a.id);
      try {
        await patch(g => { const kept = g.answers.find(x => x.id === a.id); if (kept) { kept.state = "sending"; kept.sent = this.iso(); } });
        try { began(); } catch (error) { await patch(g => { const kept = g.answers.find(x => x.id === a.id); if (kept) kept.state = "waiting"; }); throw error; }
        const went = await this.one(key, rest, read ? () => this.byItself(workspaceId, key) : undefined);
        await end(a, went.why, went.state);
      } finally { this.mine.delete(a.id); }
    }
    await this.hold();
    return { results };
  }
  /** Any error is checked against the thread first: only a refusal GitHub stated, with nothing there, means that it wasn't sent. */
  private async one(key: string, a: Answer, /** Asked once more before the resolve, when nobody pressed. */ may?: () => Promise<boolean>): Promise<{ why: string | null; state: "sent" | "gone" | "unknown" }> {
    const refused = (error: unknown) => (error as { posted?: unknown } | null)?.posted === false;
    if (a.body !== null) try {
      const comment = (await this.d.reply(key, a.thread, a.body) as { comments?: { id?: string }[] } | null | undefined)?.comments?.at(-1)?.id;
      if (comment) await this.wrote(comment).catch(error => this.failed(error));
    } catch (error) {
      const now = await this.look(key, a);
      if (!now?.text) return now && refused(error) ? { why: `Not sent. ${line(error)}`, state: "gone" } : { why: `Nobody knows whether it was sent: ${UNCLEAR} Look there first.`, state: "unknown" };
    }
    if (a.resolve && a.body !== null && may && !await may()) return { why: "Sent, but the thread isn't resolved: agents don't answer here by themselves any more.", state: "gone" };
    if (a.resolve) try { await this.d.resolve(key, a.thread); } catch (error) {
      const now = await this.look(key, a), known = now && refused(error);
      if (now?.resolved) return { why: null, state: "sent" };
      if (a.body !== null) return { why: known ? `Sent, but the thread isn't resolved. ${line(error)}` : `Sent, but nobody knows whether the thread was resolved: ${UNCLEAR}`, state: "gone" };
      return known ? { why: `Not resolved. ${line(error)}`, state: "gone" } : { why: `Nobody knows whether it was resolved: ${UNCLEAR} Look there first.`, state: "unknown" };
    }
    return { why: null, state: "sent" };
  }
  /** Whether its very text stands in the thread, and whether the thread is resolved; null when that can't be read. */
  private async look(key: string, a: Answer): Promise<{ text: boolean; resolved: boolean } | null> {
    try {
      const t = (await this.d.tails(key, [a.thread])).threads.get(a.thread);
      return { text: !!became(a, t?.comments ?? []), resolved: !!t?.resolved };
    } catch { return null; }
  }
  /** Answers a restart cut off while they were sent: the thread says whether they are there. */
  private async lookUp(workspaceId: string, key: string): Promise<void> {
    for (const a of (await this.group(workspaceId, key))?.answers.filter(a => a.state === "sending" && !this.mine.has(a.id)) ?? []) {
      const now = await this.look(key, a), there = a.body === null ? !!now?.resolved : !!now?.text, why = there ? a.resolve && !now!.resolved ? "Sent, but Follow-up restarted before the thread was resolved." : null : "Nobody knows whether it was sent: Follow-up restarted in the middle of it. Look there first.";
      await this.change(f => {
        const g = PrAnswers.of(f, workspaceId, key, this.iso()), kept = g.answers.find(x => x.id === a.id);
        if (there) g.answers = g.answers.filter(x => x.id !== a.id); else if (kept) kept.state = "unknown";
        g.ended[a.id] = why;
        if (why) g.told.push(`${a.where}: ${why}`);
      });
    }
  }

  // ---------- what became of the cards ----------

  /** Cards that were answered or closed: what they turned down is noted, and their texts go. */
  private async settle(workspaceId: string): Promise<void> {
    const w = holderOf(await this.d.store.snapshot(), workspaceId), over = (w?.questions ?? []).filter(q => cardOf(q) && !isOpen(q) && !isActing(q) && !this.undoable(q));
    const undo = (w?.questions ?? []).filter(q => this.undoable(q)).map(q => Date.parse(q.closed!.at));
    if (undo.length) this.wake(`${workspaceId} undo`, Math.min(...undo) + UNDO_MS - this.now(), () => this.answered(workspaceId));
    for (const q of over) {
      const { key, ids } = cardOf(q)!, letter = actsOf(q)[0]?.letter, words = !!(q.answer?.words?.trim() || q.answer?.images?.length);
      await this.lookUp(workspaceId, key);
      // Their press is told by `send`. A card this replaced, or one whose pull request is over, turned nothing down.
      const down = q.answer ? q.answer.choice !== letter || words : !!q.closed?.dismissed;
      await this.change(f => {
        const g = PrAnswers.of(f, workspaceId, key, this.iso());
        // A newer answer beside it speaks for its thread now.
        if (down) for (const a of g.answers.filter(a => ids.includes(a.id) && a.state === "waiting" && !superseded(a, g.answers))) g.no.push({ thread: a.thread, last: a.last, at: a.at, ...(words ? { words: true as const } : {}) });
        if (down) g.answers = g.answers.filter(a => !ids.includes(a.id) || a.state !== "waiting");
        for (const id of ids) delete g.ended[id];
      });
      await this.d.store.mutateWorkspace(workspaceId, w => { const kept = w.questions.find(x => x.id === q.id); if (kept?.acts) kept.acts = actsOf(kept).map(({ sends: _text, ...a }) => a.tool === "pr_answers" ? { ...a, args: { key, over: true } } : a); });
    }
    if (over.length) await this.hold();
  }
  /** A card they dismissed a moment ago: its answers are kept as they are, and nobody asks about them. */
  private undoable(q: Question): boolean { return !!cardOf(q) && !!q.closed?.dismissed && this.now() - Date.parse(q.closed.at) < UNDO_MS; }
  private onDismissed(w: Workspace | undefined): Set<string> { return new Set((w?.questions ?? []).filter(q => this.undoable(q)).flatMap(q => cardOf(q)!.ids)); }
  /** Something was answered: the rest that didn't fit on that card comes on the next one. */
  async answered(workspaceId: string): Promise<void> {
    await this.turn(() => this.settle(workspaceId));
    for (const g of [...(await this.load()).groups]) if (g.workspaceId === workspaceId && (g.told.length || g.answers.some(a => a.state === "waiting") && this.wasAsked(g, holderOf(await this.d.store.snapshot(), workspaceId)))) await this.ask(workspaceId, g.key);
  }
  /** Its card came already once, so what is left of it doesn't wait for the turn's end again. */
  private wasAsked(g: Group, w: Workspace | undefined): boolean { return !!w?.questions.some(q => actsOf(q).some(a => a.tool === "pr_answers" && same(String(a.args.key), g.key) && a.args.over)); }

  /** After an engine pass: pull requests that are over, cards that were closed, and marks nobody needs. */
  async pass(): Promise<void> {
    if (!(await this.load()).groups.length) return;
    await this.release();
    await this.turn(async () => {
      const state = await this.d.store.snapshot(), over = (key: string) => state.workspaces.some(w => w.prs.some(p => same(p.key, key) && (p.snapshot?.state === "MERGED" || p.snapshot?.state === "CLOSED")));
      const known = (key: string) => state.workspaces.some(w => !w.archived && w.prs.some(p => same(p.key, key)));
      for (const g of [...(await this.load()).groups]) {
        await this.settle(g.workspaceId);
        const holder = holderOf(state, g.workspaceId);
        if (!over(g.key) && holder && !holder.archived && (known(g.key) || this.now() - Date.parse(g.at) < LOST_MS)) continue;
        const at = this.iso();
        if (holder) await this.d.store.mutateWorkspace(g.workspaceId, w => { for (const q of w.questions) if (isOpen(q) && cardOf(q) && same(cardOf(q)!.key, g.key)) { closeAsk(q, { at, reason: "The pull request isn't open any more.", by: null }); } });
        await this.settle(g.workspaceId);
        await this.change(f => { f.groups = f.groups.filter(x => !(x.workspaceId === g.workspaceId && same(x.key, g.key))); });
      }
      await this.hold();
    });
  }
  evaluate(): void { void this.pass().catch(error => this.failed(error)); }

  /**
   * a-prepared-answer-is-no-repair: which threads wait for the developer and not for the agent, on every workspace's pull
   * request (shared/pr-ownership.ts reads it): until somebody writes in the thread.
   */
  private async hold(): Promise<void> {
    const held = new Map<string, Record<string, string>>();
    for (const g of (await this.load()).groups) for (const a of [...g.answers, ...g.no]) held.set(g.key.toLowerCase(), { ...held.get(g.key.toLowerCase()), [a.thread]: a.at });
    const now = (key: string) => held.get(key.toLowerCase()), differs = (p: Workspace["prs"][number]) => JSON.stringify(p.answering ?? null) !== JSON.stringify(now(p.key) ?? null);
    for (const w of (await this.d.store.snapshot()).workspaces.filter(w => w.prs.some(differs))) await this.d.store.mutateWorkspace(w.id, w => { for (const p of w.prs) if (differs(p)) { const h = now(p.key); if (h) p.answering = h; else delete p.answering; if (p.snapshot) p.snapshot = withHeld(p.snapshot, h); } });
  }
}

/** What a card's act is about, while its texts are still there. */
export function cardOf(q: Pick<Question, "acts">): { workspaceId: string; key: string; ids: string[]; of: number } | null {
  const a = actsOf(q).find(a => a.tool === "pr_answers");
  return !a || a.args.over ? null : a.args as { workspaceId: string; key: string; ids: string[]; of: number };
}
/** The option in the worker's words. */
export function saidOf(key: string, on: readonly Answer[], of: number): Said {
  return { label: on.length === 1 ? SEND_IT : SEND_THEM, detail: of > on.length ? `These ${on.length} of ${of}, as they stand here. The other ${of - on.length} come on the next card.` : `${on.length === 1 ? "This answer" : "These answers"}, as ${on.length === 1 ? "it stands" : "they stand"} here.`,
    sends: { to: key, text: on.map(block).join(RULE) }, items: on.map(a => ({ key: a.id, name: nameOf(a), exact: exactOf(a) })) };
}
const base = (w: Workspace, key: string, by: string | null, mode: QuestionMode, at: string) => {
  const pr = w.prs.find(p => same(p.key, key)), url = prKeyUrl(key);
  return { id: nextQuestionId(w.questions), recommend: null, big: null, background: null, links: url ? [{ url, label: clipText(`Open ${key}`, 200) }] : [], prKey: pr?.key ?? null, taskId: null, taskRevision: null, askedBy: by, askedAt: at, mode, answer: null, closed: null, via: "ask" as const };
};
const said = (head: string) => { const title = questionTitle(clipText(head, QUESTION_ASK_TITLE_MAX)); return { title, question: title }; };
const news = (told: readonly string[]) => told.length ? clipText(`From the last card:\n${told.join("\n")}`, 1500) : null;
function answersCard(w: Workspace, key: string, on: readonly Answer[], of: number, told: readonly string[], mode: QuestionMode, at: string): Question {
  const { items, sends, label, detail } = saidOf(key, on, of), title = w.prs.find(p => same(p.key, key))?.snapshot?.title;
  const act: FrozenAct = { id: randomUUID(), plan: randomUUID(), tool: "pr_answers", args: { workspaceId: w.id, key, ids: on.map(a => a.id), of }, label, detail: detail ?? "", sends, items };
  // Every row and message shows this beside the buttons: which pull request, and how many. The rest stands under it (`background`).
  const head = of > on.length ? `${on.length} of ${of} answers are ready on ${key}` : `${n(of)} ${of === 1 ? "is" : "are"} ready on ${key}`;
  return { ...base(w, key, on.at(-1)!.by, mode, at), ...said(head),
    background: [news(told), title ? `"${clipText(title, 200)}".` : null, `An agent answered ${on.length === 1 ? "a review comment" : "review comments"}. Nothing is sent before you press.`].filter(Boolean).join("\n"),
    options: [{ letter: "A", label, consequence: detail }, { letter: "B", label: NOT_NOW, consequence: "Nothing is sent. The threads stay open, and you aren't asked again until somebody writes there." }],
    acts: [{ ...act, letter: "A", state: "held" }] };
}
/** Nothing is left to send: only what the last press didn't. */
function newsCard(w: Workspace, key: string, told: readonly string[], by: string | null, mode: QuestionMode, at: string): Question {
  const failed = told.filter(t => !t.startsWith(UNREAD)).length;
  return { ...base(w, key, by, mode, at), ...said(failed ? `${n(failed)} didn't go through on ${key}` : `Nothing was sent on ${key}`), background: clipText(told.join("\n"), 1900), options: [{ letter: "A", label: "OK" }] };
}
