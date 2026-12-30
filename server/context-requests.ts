import { clipText } from "../shared/clip-text";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { LookBack, LookedBack } from "./turn-timeline";
import { unlocked, WriteBehind } from "./write-behind";
import { compactionOnly } from "./inbox-classifier";
import { answerInChat, answerInTurn, type TurnAnswer } from "./turn-answer";
import { compactionFailed } from "../shared/full-conversation";
import { CONTEXT_ANSWER_MAX, CONTEXT_KEEP_MS, CONTEXT_MAX, CONTEXT_VERSION, contextFileSchema, plainAnswer, pruneContext, sameCard, type ContextFile, type ContextRequest, type ContextTarget, type ContextVia, type SentNote } from "../shared/catch-up";
import { capturedChatAnswer, plainQuestion, questionAt, developerWrote, migrateContext, newQuestionId } from "../shared/your-questions";

export const CONTEXT_FILE = "context.json";
export const ASKED_ARCHIVED = "The agent was archived before it answered.", ASKED_DELETED = "The agent was deleted before it answered.";

export type AskInput = { workspaceId: string | null; agentId: string | null; cardKey: string | null; card: string; target: ContextTarget; ask: string; via?: ContextVia; parentId?: string | null; origin?: ContextRequest["origin"] };

/**
 * an-ask-goes-only-to-an-agent-that-can-answer-it: who a More context ask goes to. Always the card's workspace's main
 * agent (CONTEXT_REPLY_ROLE), the only role that has context_reply, whoever is named on the card: a contributor's
 * question, or a recovery agent's, is still the workstream's, and its main agent answers. A workspace Follow-up doesn't
 * track has no main agent, so nothing there could answer on the card, and the ask is refused with a way on. A main
 * agent that was closed is still asked: the queue resumes it, or fails the ask if it is gone, and the card comes back.
 */
export function contextRecipient(workspace: { enable_tracking: boolean; mainAgentId: string } | undefined, caller: string | null): { agentId: string } | { error: string } {
  if (!workspace?.enable_tracking || !workspace.mainAgentId) return { error: "Follow-up doesn't track this card's workspace, so no agent can answer on the card. Open its chat to ask there." };
  if (caller && workspace.mainAgentId === caller) return { error: "ask_context asks another agent about its card for the developer; explain your own ask in your reply." };
  return { agentId: workspace.mainAgentId };
}

/**
 * catch-up-says-what-it-sent: who a note from Catch up goes to. Always the card's own agent, the one that owns the item,
 * as named: never rerouted to the Assistant, the Overseer or a main agent. An agent this host doesn't know is refused
 * (`workspaceOf` returns undefined), and an agent never notes itself.
 */
export function noteRecipient(agentId: string, workspaceOf: (agentId: string) => string | null | undefined, caller: string | null): { agentId: string; workspaceId: string | null } | { error: string } {
  const workspaceId = workspaceOf(agentId);
  if (workspaceId === undefined) return { error: "This card's agent isn't on this host any more, so the note can't reach it. Open its chat instead." };
  if (caller && caller === agentId) return { error: "You can't send a note to yourself." };
  return { agentId, workspaceId };
}

/** Notes older than CONTEXT_KEEP_MS go, then each workspace's oldest past CONTEXT_MAX, as the asks do. */
function pruneNotes(notes: readonly SentNote[], now: number): SentNote[] {
  const young = notes.filter(n => now - Date.parse(n.at) < CONTEXT_KEEP_MS);
  const left = new Map<string | null, number>();
  for (const n of young) left.set(n.workspaceId, (left.get(n.workspaceId) ?? 0) + 1);
  return young.filter(n => { const k = left.get(n.workspaceId)!; left.set(n.workspaceId, k - 1); return k <= CONTEXT_MAX; });
}

type TrackedLite = { id: string; enable_tracking: boolean; archived?: boolean; mainAgentId: string; contributorAgentIds?: string[] };
/**
 * an-ask-goes-only-to-an-agent-that-can-answer-it, for a free question (no card): who answers. A named agent (the one
 * whose chat ran /ask, or an agent tool's `agentId`) is asked when it is a tracked workspace's main agent or one of its
 * contributors, the roles that get context_reply; otherwise the workspace's main agent. Never the caller itself.
 */
export function questionRecipient(workspaces: readonly TrackedLite[], input: { workspaceId?: string | null; agentId?: string | null }, caller: string | null): { agentId: string; workspaceId: string } | { error: string } {
  const live = workspaces.filter(w => w.enable_tracking && !w.archived);
  if (input.agentId) {
    const w = live.find(x => x.mainAgentId === input.agentId || x.contributorAgentIds?.includes(input.agentId!));
    if (!w || (input.workspaceId && w.id !== input.workspaceId)) return { error: "Follow-up doesn't track this agent's workspace, so its answer can't land in Your questions. Ask in its chat instead." };
    if (caller && caller === input.agentId) return { error: "You can't ask yourself; explain it in your reply." };
    return { agentId: input.agentId, workspaceId: w.id };
  }
  const w = input.workspaceId ? live.find(x => x.id === input.workspaceId) : undefined;
  if (!w?.mainAgentId) return { error: "Follow-up doesn't track this workspace, so no agent can answer in Your questions. Open its chat to ask there." };
  if (caller && caller === w.mainAgentId) return { error: "You can't ask yourself; explain it in your reply." };
  return { agentId: w.mainAgentId, workspaceId: w.id };
}

/** Turns that were stopped or failed while a question was owed, kept in memory: this many. */
const CUT_KEPT = 50;
/** A question this short ("Why?") stands inside too many others to be one of them. */
const SAME_WORDS_MIN = 4;
/** The same question in other punctuation or case, or, from SAME_WORDS_MIN words on, one said with more around it. */
function sameWords(a: string, b: string): boolean {
  const words = (t: string): string[] => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const x = words(a), y = words(b), [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!short.length) return false;
  const inside = ` ${long.join(" ")} `.includes(` ${short.join(" ")} `);
  return inside && (short.length === long.length || short.length >= SAME_WORDS_MIN);
}

/**
 * Your questions and Catch up's More context requests (docs/needs-you.md#your-questions): what the developer asked about a card, who answers
 * (the card's workspace's main agent), and the answer once `context_reply` brings it. The value lives in memory and
 * saves behind the reply (an-ack-never-waits-on-the-disk); a change calls `onChange`, which pushes Home's feed, so the
 * client learns an answer arrived without polling. Small by construction: at most CONTEXT_MAX requests a workspace,
 * none older than CONTEXT_KEEP_MS (30 days).
 */
export class ContextRequests {
  private value: ContextFile | null = null;
  /** Each agent's last turn end this run (memory only): a chat answer settled before it was in the chat the developer wrote back to. */
  private lastTurnEnd = new Map<string, number>();
  /** Open questions that weren't in the chat when it was looked at, and when that was: the next look goes back no further. */
  private notBefore = new Map<string, number>();
  private cut: string[] = [];
  /** Reads an agent's chat back to these questions (server/turn-timeline.ts); null when it can't be read. */
  look: ((agentId: string, o: LookBack) => Promise<LookedBack | null>) | null = null;
  readonly persist: WriteBehind<ContextFile>;
  onChange: () => void = () => undefined;
  constructor(readonly directory: string, private now: () => number = Date.now) {
    this.persist = new WriteBehind({ path: join(directory, CONTEXT_FILE), encode: v => JSON.stringify(v), forget: () => { this.value = null; } });
  }
  async flush(): Promise<void> { await this.persist.flush(); }

  /**
   * What an older version's file says is given back in the new form at once, and written by the first read after the lock:
   * until then the previous worker may still save it (nothing-from-before-the-lock-is-kept), and a read never fails for that.
   */
  private async load(): Promise<ContextFile> {
    if (this.value) return this.value;
    let value: ContextFile;
    let migrated = false;
    // v1 → v2 on load (shared/your-questions.ts migrateContext): old asks become history rows already read.
    try { ({ file: value, migrated } = migrateContext(JSON.parse(await this.persist.read()))); }
    catch { value = { version: CONTEXT_VERSION, requests: [], notes: [] }; } // Lost questions cost a re-ask, never a broken Home.
    if (this.value) return this.value;
    // 2.2.0-beta.3 could ask the Overseer, which has no context_reply: an ask of it still open never ends on its own.
    // Its answer, if any, is in the Overseer's chat (an-ask-goes-only-to-an-agent-that-can-answer-it).
    const at = new Date(this.now()).toISOString();
    const stuck = value.requests.some(r => r.target === "overseer" && r.state === "asking");
    this.value = stuck ? { version: CONTEXT_VERSION, notes: value.notes, requests: value.requests.map(r => r.target === "overseer" && r.state === "asking" ? { ...r, state: "chat" as const, settledAt: at } : r) } : value;
    if ((stuck || migrated) && !this.persist.waiting) this.persist.set(this.value);
    return this.value;
  }
  /**
   * What a change starts from, taken once load() is done and never from what load() returns: of two changes in one tick,
   * both would get the same copy, and the second save would lose the first. Gone again when the other one was refused
   * during the wait for the lock, so this one is too.
   */
  private latest(): ContextFile { if (!this.value) throw unlocked(); return this.value; }
  private save(requests: ContextRequest[], notes: SentNote[] = this.value?.notes ?? []): void {
    this.value = contextFileSchema.parse({ version: CONTEXT_VERSION, requests: pruneContext(requests, this.now()), notes: pruneNotes(notes, this.now()) });
    this.persist.set(this.value);
    this.onChange();
  }

  async list(filter: { workspaceId?: string } = {}): Promise<ContextRequest[]> {
    const { requests } = await this.load();
    const live = pruneContext(requests, this.now());
    return filter.workspaceId ? live.filter(r => r.workspaceId === filter.workspaceId) : live;
  }

  /** Catch up's sent notes (catch-up-says-what-it-sent), oldest first. */
  async notes(): Promise<SentNote[]> { return pruneNotes((await this.load()).notes ?? [], this.now()); }

  /** Records a note from Catch up as queued; the caller enqueues it under the note's id. */
  async sendNote(input: { workspaceId: string | null; agentId: string; cardKey: string; words: string }, by: string): Promise<SentNote> {
    await this.load(); const { requests, notes = [] } = this.latest();
    let id: string;
    do id = `note-${randomBytes(4).toString("hex")}`; while (notes.some(n => n.id === id));
    const note: SentNote = { id, workspaceId: input.workspaceId, agentId: input.agentId, cardKey: input.cardKey, words: clipText(input.words.trim(), 200), by, state: "queued", at: new Date(this.now()).toISOString(), sentAt: null, error: null };
    this.save(requests, [...notes, note]);
    return note;
  }
  private async updateNote(id: string, change: (n: SentNote) => SentNote): Promise<SentNote | null> {
    await this.load(); const { requests, notes = [] } = this.latest();
    const i = notes.findIndex(n => n.id === id);
    if (i < 0) return null;
    const next = change(notes[i]);
    if (next !== notes[i]) this.save(requests, notes.map((n, j) => j === i ? next : n));
    return next;
  }
  /** The queue sent the note. The first delivery wins; a failed note stays failed. */
  noteDelivered(id: string, at: string): Promise<SentNote | null> {
    return this.updateNote(id, n => n.state !== "queued" ? n : { ...n, state: "sent", sentAt: at });
  }
  /** The send can't happen (the agent is gone, or the developer cancelled it in Needs you). */
  noteFailed(id: string, error: string): Promise<SentNote | null> {
    return this.updateNote(id, n => n.state !== "queued" ? n : { ...n, state: "failed", error: error.slice(0, 500) });
  }

  async get(id: string): Promise<ContextRequest | null> { return (await this.list()).find(r => r.id === id) ?? null; }

  /**
   * Records a question. One open ask per card, from whichever surface (`sameCard`: Catch up's key or the question's
   * own): asking again while it's open returns that one (`fresh: false`). A free question (no card) is always new.
   */
  async ask(input: AskInput, by: string, askedOf: string | null): Promise<{ request: ContextRequest; fresh: boolean }> {
    await this.load(); const { requests } = this.latest();
    const card = input.cardKey;
    const open = card ? requests.find(r => r.state === "asking" && sameCard(r, { workspaceId: input.workspaceId, cardKey: card })) : undefined;
    if (open) return { request: open, fresh: false };
    const request: ContextRequest = {
      id: newQuestionId(id => requests.some(r => r.id === id), () => randomBytes(4).toString("hex")), ...input, via: input.via ?? "more", parentId: input.parentId ?? null, origin: input.origin ?? null, askedOf, state: "asking", answer: null, error: null,
      askedAt: new Date(this.now()).toISOString(), settledAt: null, deliveredAt: null, by, readAt: null, done: null, task: null,
    };
    this.save([...requests, request]);
    return { request, fresh: true };
  }

  /**
   * The developer's chat question, recorded by the agent they asked (note_question; your-question-always-gets-its-answer).
   * It is in that agent's chat already, so it is delivered now and the turn's end settles it. No doubles: a question
   * delivered to the agent and still asking in the same words (`/ask`, the field, More context), or this tool's own from
   * earlier in the turn, is returned instead (`already`), and never one about something else: its answer isn't this one; a second call in the turn may sharpen the chat row's words. With `answer` (given at the
   * turn's end, with the question) it is answered at once, as context_reply would: one call per chat question
   * (note-question-takes-the-answer), and the turn-end capture leaves an answered request alone.
   */
  async note(input: { workspaceId: string; agentId: string; question: string; answer?: string }): Promise<{ request: ContextRequest; already: boolean }> {
    const noted = await this.noteOnly(input);
    if (!input.answer?.trim()) return noted;
    return { request: await this.reply(noted.request.id, input.agentId, input.answer), already: noted.already };
  }
  private async noteOnly(input: { workspaceId: string; agentId: string; question: string }): Promise<{ request: ContextRequest; already: boolean }> {
    const ask = clipText(plainQuestion(input.question), 2000);
    if (!ask) throw new Error("note_question: give question, the developer's words.");
    await this.load(); const { requests } = this.latest();
    const open = requests.findLast(r => r.state === "asking" && r.askedOf === input.agentId && (r.via === "chat" || !!r.deliveredAt && sameWords(r.ask, ask)));
    if (open) {
      if (open.via !== "chat" || open.ask === ask) return { request: open, already: true };
      return { request: (await this.update(open.id, r => ({ ...r, ask })))!, already: true };
    }
    const at = new Date(this.now()).toISOString();
    const request: ContextRequest = {
      id: newQuestionId(id => requests.some(r => r.id === id), () => randomBytes(4).toString("hex")), workspaceId: input.workspaceId, agentId: input.agentId, cardKey: null, card: "", target: "agent", ask,
      via: "chat", parentId: null, askedOf: input.agentId, state: "asking", answer: null, error: null, askedAt: at, settledAt: null, deliveredAt: at, by: "developer", readAt: null, done: null, task: null, origin: null,
    };
    this.save([...requests, request]);
    return { request, already: false };
  }

  private async update(id: string, change: (r: ContextRequest) => ContextRequest | null): Promise<ContextRequest | null> {
    await this.load(); const { requests } = this.latest();
    const i = requests.findIndex(r => r.id === id);
    if (i < 0) return null;
    const next = change(requests[i]);
    if (!next || next === requests[i]) return requests[i];
    if (next.state !== "asking") this.notBefore.delete(id);
    this.save(requests.map((r, j) => j === i ? next : r));
    return next;
  }

  /**
   * The asked agent's answer (context_reply). Only the agent it was asked of may answer it (ownership comes from the
   * daemon, invariant 5). One to a request that had settled replaces what stood there: another text is news again
   * (`late`, unread), to the developer here and to the Assistant when it asked (server/answers-back.ts); the same text isn't.
   * One the developer withdrew takes its replies for the history only, however many come.
   */
  async reply(id: string, caller: string, text: string): Promise<ContextRequest> {
    const r = (await this.list()).find(x => x.id === id);
    if (!r) throw new Error(`No open context request ${id}. It may have expired; the developer can ask again.`);
    if (r.askedOf !== caller) throw new Error("This context request was asked of another agent.");
    const answer = plainAnswer(text).slice(0, CONTEXT_ANSWER_MAX);
    if (!answer) throw new Error("context_reply: give text, the explanation for the developer.");
    const at = new Date(this.now()).toISOString();
    return (await this.update(id, x => {
      if (x.state === "asking") return { ...x, state: "answered", answer, error: null, settledAt: at };
      if (x.state === "withdrawn" || x.withdrawn) return { ...x, state: "answered", answer, error: null, settledAt: at, withdrawn: true };
      if (x.answer === answer) return x.state === "answered" ? x : { ...x, state: "answered", error: null };
      return { ...x, state: "answered", answer, error: null, settledAt: at, late: (x.late ?? 0) + 1, readAt: null, done: null };
    }))!;
  }

  /** The send failed for good (the agent is gone): the card comes back saying so. */
  fail(id: string, error: string): Promise<ContextRequest | null> {
    return this.update(id, r => r.state !== "asking" ? r : { ...r, state: "failed", error: error.slice(0, 500), settledAt: new Date(this.now()).toISOString() });
  }

  /** The agents that have a question and owe its answer. */
  async owing(): Promise<Set<string>> {
    return new Set((await this.list()).filter(r => r.state === "asking" && r.askedOf && r.deliveredAt).map(r => r.askedOf!));
  }
  /** The agent can't answer any more: what it owes comes back as failed, now. */
  async gone(agentId: string, error: string): Promise<void> {
    for (const r of (await this.list()).filter(x => x.state === "asking" && x.askedOf === agentId && x.deliveredAt)) await this.fail(r.id, error);
  }
  /**
   * Paseo's agent list was read: a question to an agent that is archived, or missing and `confirm`ed deleted (null),
   * fails. Paseo tells an archive but not a delete, so the list is what shows one. In memory, unless one is missing.
   */
  async closeGone(rows: readonly { agent: { id: string; archivedAt?: string | null } }[], confirm: (agentId: string) => Promise<{ archivedAt?: string | null } | null>): Promise<void> {
    for (const id of await this.owing()) {
      const listed = rows.find(r => r.agent.id === id)?.agent;
      const agent = listed ?? await confirm(id).catch(() => undefined);
      if (agent === null) await this.gone(id, ASKED_DELETED);
      else if (agent?.archivedAt) await this.gone(id, ASKED_ARCHIVED);
    }
  }

  /** The ask reached its agent (the queue sent it). Earlier deliveries win: it is the first. */
  delivered(id: string, at: string): Promise<ContextRequest | null> {
    return this.update(id, r => r.state !== "asking" || r.deliveredAt ? r : { ...r, deliveredAt: at });
  }

  /**
   * An agent's turn ended: which of the questions it owes did that turn answer without `context_reply`? Those settle as
   * `chat`, with the agent's last message after the question as the answer, "from its chat". `turn` is the turn's items
   * the worker already read for this end (a-turn-s-timeline-is-read-once; any provider, no hook), or a function that
   * reads them, called only when a question is owed.
   *
   * a-turn-answers-only-what-it-had: a question settles only by a turn that finished and that began with it, or that went
   * on working once it had joined (server/turn-answer.ts). `startedAt` tells which: the items start at the last message, so
   * one that joined looks like the prompt. Where the start isn't known, or the items don't show the message, `look` reads
   * the chat back to it.
   * Anything else (a compaction, a turn stopped or failed, one that never had the question, one that can't be read) leaves
   * it open: the next turn that finishes is looked at the same way, and whoever asked hears after ten minutes that it waits.
   * A question recorded in the agent's own chat was typed there in this very turn, so its end is enough.
   */
  async turnEnded(agentId: string, turn: readonly unknown[] | null | (() => Promise<readonly unknown[] | null>) = null, end: { turnId?: string | null; finished?: boolean; at?: number; startedAt?: number | null } = {}): Promise<void> {
    const owed = await this.owedBy(agentId, end.at ?? this.now()), sent = end.finished === false ? [] : owed.filter(r => r.via !== "chat");
    if (end.finished === false && end.turnId && owed.length) this.cut = [...this.cut, end.turnId].slice(-CUT_KEPT);
    const items = typeof turn !== "function" ? turn : sent.length ? await turn().catch(() => null) : null;
    // a-compaction-is-not-a-finish: a turn that only compacted, or tried to, answered nothing.
    if (items && (compactionOnly(items) || compactionFailed(items))) return;
    // The developer wrote in this chat again: a chat question's answer settled before this turn was read there (D3).
    const before = this.lastTurnEnd.get(agentId);
    this.lastTurnEnd.set(agentId, this.now());
    if (before !== undefined && developerWrote(items)) {
      const read = (await this.list()).filter(r => r.via === "chat" && r.askedOf === agentId && r.state !== "asking" && !r.readAt && r.settledAt && Date.parse(r.settledAt) <= before);
      for (const r of read) await this.read(r.id);
    }
    const settle = (id: string, answer: string | null) => this.update(id, x => x.state !== "asking" ? x : { ...x, state: "chat", answer, settledAt: new Date(this.now()).toISOString() });
    for (const r of owed) if (r.via === "chat") await settle(r.id, capturedChatAnswer(items));
    const elsewhere: ContextRequest[] = [], take = async (id: string, got: TurnAnswer | null) => { if (got) await settle(id, got.answer); };
    const startedAt = end.startedAt ?? null;
    for (const r of sent) {
      if (!items || questionAt(items, r.id) < 0 || startedAt === null && this.look) elsewhere.push(r);
      else await take(r.id, answerInTurn(items, r.id, startedAt !== null && startedAt >= Date.parse(r.deliveredAt!)));
    }
    if (!elsewhere.length || !this.look) return;
    const from = this.now(), since = Math.min(...elsewhere.map(r => this.notBefore.get(r.id) ?? Date.parse(r.deliveredAt!)));
    const seen = await this.look(agentId, { ids: elsewhere.map(r => r.id), since, turnId: end.turnId ?? null }).catch(() => null);
    if (!seen) return;
    for (const r of elsewhere) {
      if (seen.missing.includes(r.id)) this.notBefore.set(r.id, from);
      else await take(r.id, answerInChat(seen, r.id, end.turnId ?? null, t => this.cut.includes(t)));
    }
  }

  /** The questions that reached this agent and are still open. */
  private async owedBy(agentId: string, at: number): Promise<ContextRequest[]> {
    return (await this.list()).filter(r => r.state === "asking" && r.askedOf === agentId && r.deliveredAt && Date.parse(r.deliveredAt) <= at);
  }

  /**
   * Done, Make a task's record, Withdraw: what happened to a question after it was asked. `by` is "developer" or
   * "agent:<id>"; only the developer's act marks the answer read (only-developer-acts-as-developer).
   */
  async done(id: string, by: string): Promise<ContextRequest> {
    const r = await this.must(id);
    if (r.state === "asking") throw new Error("This question is still asking; withdraw it instead.");
    const at = new Date(this.now()).toISOString();
    return (await this.update(id, x => ({ ...x, done: x.done ?? { at, by }, readAt: by === "developer" ? x.readAt ?? at : x.readAt })))!;
  }
  /** The developer read it (Reply, Make a task): marks read without closing it. Agents never do this. */
  async read(id: string): Promise<ContextRequest | null> {
    const at = new Date(this.now()).toISOString();
    return this.update(id, x => x.readAt ? x : { ...x, readAt: at });
  }
  /**
   * The developer's chat was on screen when this chat question's answer landed (shared/your-questions.ts
   * `landedOnScreen`): read. Only the client's act; agents never call it.
   */
  async seen(id: string): Promise<ContextRequest> {
    const r = await this.must(id);
    if (r.via !== "chat") throw new Error("Only a question asked in a chat is read by seeing its chat.");
    if (r.state === "asking") throw new Error("This question is still asking.");
    return (await this.read(id)) ?? r;
  }
  async tasked(id: string, taskId: string, by: string): Promise<ContextRequest> {
    const r = await this.must(id);
    if (r.state === "asking" || r.state === "withdrawn") throw new Error("Make a task needs an answer first.");
    if (r.task) return r;
    const at = new Date(this.now()).toISOString();
    return (await this.update(id, x => ({ ...x, task: { id: taskId, at, by }, readAt: by === "developer" ? x.readAt ?? at : x.readAt })))!;
  }
  /** Withdraw while asking: settles as withdrawn (the caller drops the message if it is still queued). */
  async withdraw(id: string, by: string): Promise<ContextRequest> {
    const r = await this.must(id);
    if (r.state !== "asking") throw new Error("Only a question still asking can be withdrawn.");
    const at = new Date(this.now()).toISOString();
    return (await this.update(id, x => x.state !== "asking" ? x : { ...x, state: "withdrawn", settledAt: at, done: { at, by }, readAt: at }))!;
  }
  private async must(id: string): Promise<ContextRequest> {
    const r = await this.get(id);
    if (!r) throw new Error(`No question ${id}. It may have expired (questions are kept 30 days).`);
    return r;
  }

  /**
   * After a restart: anything still asking is re-derived from what the worker can read without waking anyone. `sent`
   * says when the queue delivered it (null: not yet, or not a queued ask); `idle` says the agent isn't in a turn now.
   * Delivered to an agent that is idle, a turn may have ended while the worker was down: it settles as `chat` when the
   * chat shows the agent worked on it, and stays open otherwise. A send that failed for good fails the ask.
   */
  async reconcile(look: (r: ContextRequest) => { sent: string | null; failed: string | null; idle: boolean }): Promise<void> {
    const idle = new Set<string>();
    for (const r of (await this.list()).filter(x => x.state === "asking" && x.askedOf)) {
      const seen = look(r);
      if (seen.failed) { await this.fail(r.id, seen.failed); continue; }
      const at = r.deliveredAt ?? seen.sent;
      if (at && !r.deliveredAt) await this.delivered(r.id, at);
      if (at && seen.idle) idle.add(r.askedOf!);
    }
    for (const agent of idle) await this.turnEnded(agent);
  }
}
