import { clipText } from "../shared/clip-text";
import { endsOnStoppedPrompt } from "../shared/stopped-prompt";
import type { TurnLoad } from "./turn-load";
import { realPrError } from "../shared/pr-error";
import { withLiveStatus } from "../shared/agent-load";
import { prLink } from "../shared/presentation";
import { DEVELOPER, ledgerBy, onBehalfLine, type Actor } from "../shared/actor";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WriteBehind } from "./write-behind";
import { stableMessageId, withDeadline } from "./delivery";
import type { MessageQueue, Resolution } from "./message-queue";
import { wordsOrImages, type ImageRef } from "../shared/images";
import { deliveryOf, envelopeParts, type QueueItem, type QueueItemInput } from "../shared/queue";
import { BackgroundAgents, isRowless } from "./background-agents";
import { deepFreeze } from "./store";
import { copyOnAccess, detach, peek, type Changes } from "./cow";
import { z } from "zod";
import { countStates } from "../shared/agent-tree";
import { AGENT_TREE_MAX, besideAlert, holdsOwnAlert, inboxParent, ownAlert, resolvedBy, type InboxAgent, type AgentTreeNode, type SubagentCounts } from "../shared/inbox";
import { finishedAgent } from "../shared/finished";
import { BRIEF_ORIGINS_MAX, briefOriginSchema, emptyInbox, entrySchema, expired, inboxStateSchema, newEntry, reduce, StaleSignOff, type Entry, type InboxEvent, type InboxRow, type InboxState, type Reason, liveFlag, withoutReasons, withoutRunState, FACT_REASONS, doneOutlived, endedCardKinds, standingFlag, type StandingFact, endedPrs, prEndEvent, reviewersBriefPr, markNotified, notDone, notifiedBefore, prNotice, pruneNotified } from "../shared/inbox";
import type { State as FollowState, Workspace as FollowWorkspace } from "../shared/model";
import { reviewersAskStands } from "../shared/attention";
import { followUpObligations } from "../shared/follow-up";
import { suggestedReviewers } from "../shared/reviewers";
import { messageSender, wordsIn, isHeard } from "../shared/message-sender";
import { classify, compactionOnly, finishedReply, turnPrompt, type Sources } from "./inbox-classifier";
import { isTheirs } from "./sent-records";
import { theirOwn } from "./start-workspace";
import { changingTurn } from "./turn-end";
import { isCompactCommand } from "../shared/status";
import { STALE_BRIEF } from "../shared/errors";
import type { Question } from "../shared/questions";
import { reportsStoppedPrompt, OFFLINE_FINISH, askExpired, cardHoldsRow, briefAnswer, briefReply, briefAsks, briefAnswers, briefOrigin, briefQuestionsEvent, briefStep, sealedStep, pickBrief, shouldReopen, validPick, wholeBrief, type Brief, type BriefEvent, type BriefKind, type BriefSources, type NeedsYouRecord, type PrState } from "../shared/brief";
import { OTHER_LABEL, isOther } from "../shared/questions";
import { foldPointerBrief } from "../shared/needs-block";
import { compactionFailed, RETRY_TEXT } from "../shared/full-conversation";
import { conversationFull, sameError } from "../shared/full-words";
import { quotaResetsAt, quotaStop, type QuotaHint } from "../shared/quota-stop";
import type { Family, Usage } from "../shared/usage";
import { cacheAge } from "../shared/cache-age";
import { repoOfKey, refOf } from "../shared/forge";
import { developersPr, threadsToFix } from "../shared/pr-ownership";
import { ownBytes } from "./own-bytes";
// The brief answer texts live with the brief (shared, so the status invariants build the same message).
export { briefAnswer, briefAnswers } from "../shared/brief";

/**
 * How long lastSeen alone may wait in memory (store-writes-only-real-changes). It only marks, at the next start,
 * which finishes happened while the worker was down; stop flushes it, so only a crash leaves it this stale.
 */
export const LAST_SEEN_WRITE_MS = 300_000;
/**
 * The inbox writes at most once per window (the-inbox-writes-at-most-once-per-window). 2026-11-13 (run W, a copy of a
 * live install under 20 turns a minute): every inbox mutation stringified the whole inbox (133 KB) and wrote it, about
 * twice a turn, 54 MB of garbage every 5 minutes. Now a real change is held in memory, where every in-process reader
 * already reads it (load() returns it first), and one write per window carries all of the window's changes. Nothing
 * outside the worker reads inbox.json: the MCP bridge and the CLI ask the worker over RPC, the hooks read brief.json
 * and scopes.json, onboarding only checks the file exists. Stop flushes it, so only a crash loses at most this window.
 */
export const INBOX_WRITE_MS = 2_000;

/** The flag store: plugin-data/follow-up/inbox.json. A new file, so existing state never changes shape. */
export class InboxStore {
  private tail: Promise<unknown> = Promise.resolve();
  /** When inbox.json was last written (the store is its only writer, so the saved state is what it holds). */
  private written: { at: number } | null = null;
  /** A state that differs from the file in lastSeen only, held until LAST_SEEN_WRITE_MS, a real change or flush(). */
  private unsaved: InboxState | null = null;
  /**
   * What inbox.json holds, kept after the first read: this store is the file's only writer, so a mutation never
   * re-reads it (2026-11-12: a 169 KB read and parse per mutation, several a minute live).
   */
  private saved: InboxState | null = null;
  /** Writes to inbox.json, for tests. */
  writes = 0;
  /**
   * inbox.json's writer (the-inbox-writes-at-most-once-per-window): one write per window of the newest state, outside
   * the mutation queue (an-ack-never-waits-on-the-disk, server/write-behind.ts), so a read or a mutation never waits
   * on a write's fsync. 2026-11-13 (CI): follow.inbox-list waited 664 ms for one, queued behind it.
   */
  readonly persist: WriteBehind<InboxState>;
  /** `writeMs` 0 writes each real change through at once (tools, tests); the worker passes INBOX_WRITE_MS. */
  constructor(readonly directory: string, private now: () => number = Date.now, private writeMs = 0) {
    this.persist = new WriteBehind({
      path: this.path, delayMs: writeMs, encode: inboxJsonParts, forget: () => { this.saved = this.unsaved = null; },
      onWritten: state => { this.written = { at: this.now() }; this.saved = state; if (this.unsaved === state) this.unsaved = null; this.writes++; },
    });
  }
  private get path() { return join(this.directory, "inbox.json"); }
  /** A private, mutable copy of the whole inbox. Nothing in the worker needs one; mutate() hands out a draft instead. */
  async read(): Promise<InboxState> { return structuredClone(await this.load()); }
  /**
   * The current state, shared and deep-frozen (unsaved lastSeen included). 2026-11-12: snapshot() deep-copied the whole
   * inbox on every read, about half the idle worker's CPU at 140 workspaces; a caller that changes it now throws.
   */
  private async load(): Promise<InboxState> {
    if (this.unsaved) return this.unsaved;
    if (this.saved) return this.saved;
    let state: InboxState;
    try { state = inboxStateSchema.parse(JSON.parse(await this.persist.read())); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyInbox();
      throw new Error("The Needs-you inbox could not be read. Restore inbox.json or remove it to start fresh.");
    }
    this.written ??= { at: this.now() };
    this.saved = deepFreeze(state);
    return this.saved;
  }
  /**
   * a-mutation-copies-only-what-it-changes (server/cow.ts): the mutation's draft copies an entry (or a top-level field)
   * only when the mutation reads it; untouched and unchanged entries keep their saved, frozen objects. Only what changed
   * is validated, nothing is written when nothing changed, and a write serialises the inbox once. 2026-11-13: every
   * mutation structuredCloned, validated and stringified the whole inbox 4-5 times, 28% of the live worker's allocation
   * under agent turns (RSS 315 -> 405 MB).
   */
  async mutate<T>(work: (state: InboxState) => T | Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      const current = await this.load();
      const { draft, finish } = copyOnAccess(current, INBOX_COLLECTIONS);
      const value = await work(draft);
      const done = finish();
      if (done.changed) await this.save(done.next, done.changes, current);
      return detach(value);
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  async snapshot(): Promise<InboxState> { await this.tail; return this.load(); }
  /**
   * lastSeen alone, without copying the inbox: the worker's tick sets it every few seconds, and a full mutate copied,
   * validated and stringified the whole inbox each time (2026-11-12: 60 MB of the idle worker's garbage in 2 min). It
   * still reaches the file at most every LAST_SEEN_WRITE_MS, through the normal save.
   */
  async touchLastSeen(at: string): Promise<void> {
    const next = this.tail.then(async () => {
      const current = await this.load();
      if (current.lastSeen === at) return;
      await this.save({ ...current, lastSeen: at }, { fields: new Set(["lastSeen"]), items: new Map(), removed: new Map() }, current);
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Writes a held change or lastSeen now; the worker's stop calls it. */
  async flush(): Promise<void> {
    await this.tail;
    if (this.unsaved) this.persist.set(this.unsaved);
    await this.persist.flush();
  }
  /**
   * Validates what changed (each changed entry, each changed top-level field, and of briefOrigins only the items it
   * didn't hold before), then writes a real change at once and a lastSeen-only change at most every LAST_SEEN_WRITE_MS.
   */
  private async save(next: InboxState, changes: Changes, before: InboxState): Promise<void> {
    const entries = next.entries as Record<string, unknown>;
    for (const id of changes.items.get("entries") ?? []) entrySchema.parse(entries[id]);
    const top = [...changes.fields].filter(f => f !== "entries");
    for (const f of top) {
      if (f === "briefOrigins") validateOrigins(next.briefOrigins, before.briefOrigins);
      else (inboxStateSchema.shape as Record<string, z.ZodType>)[f]!.parse((next as Record<string, unknown>)[f]);
    }
    for (const id of changes.items.get("entries") ?? []) deepFreeze(entries[id]);
    for (const f of top) deepFreeze((next as Record<string, unknown>)[f]);
    Object.freeze(entries); Object.freeze(next);
    const lastSeenOnly = top.length === 1 && top[0] === "lastSeen" && !changes.fields.has("entries");
    // A lastSeen-only change rides a write that is already waiting, else waits for LAST_SEEN_WRITE_MS.
    if (lastSeenOnly && !this.persist.queued && this.written && cacheAge(this.now(), this.written.at) < LAST_SEEN_WRITE_MS) { this.unsaved = next; return; }
    this.unsaved = next; this.persist.set(next);
    if (this.writeMs <= 0) await this.persist.flush();
  }
}
/**
 * a-mutation-costs-what-it-changes, for the write: inbox.json is JSON.stringify(state), byte for byte, written as the
 * UTF-8 of each part in order (writev), from a cached buffer per saved (frozen) value, its key in front: each entry, and
 * each top-level field (briefOrigins is 26 KB). The saved state is deep-frozen and a frozen object never changes, so its
 * bytes stay right for as long as the object lives, and a write encodes only what changed since the last one. Cached
 * strings wouldn't do: joining them back into one 133 KB string per write allocated twice what JSON.stringify did.
 * 2026-11-14 (2.0.2-beta.1, live mix): stringifying the whole inbox, ~20 writes a minute, was 26.5 of the inbox's 76 MB
 * per 5 min. The buffers are kept, so each has memory of its own (a-kept-buffer-owns-its-memory), and an entry's key
 * goes with its entry: no list of keys outlives the agents.
 */
const frozenBytes = new WeakMap<object, { key: string; bytes: Buffer }>();
const OPEN = Buffer.from("{"), CLOSE = Buffer.from("}"), COMMA = Buffer.from(",");
/** `"key":value` as JSON.stringify writes it in an object; undefined for a value it leaves out. */
function memberBytes(key: string, value: unknown): Buffer | undefined {
  const frozen = value !== null && typeof value === "object" && Object.isFrozen(value);
  const cached = frozen ? frozenBytes.get(value) : undefined;
  if (cached?.key === key) return cached.bytes;
  const text = JSON.stringify(value);
  if (text === undefined) return undefined;
  if (!frozen) return Buffer.from(`${JSON.stringify(key)}:${text}`);
  const bytes = ownBytes(JSON.stringify(key), ":", text);
  frozenBytes.set(value, { key, bytes });
  return bytes;
}
/** JSON.stringify of a plain object as parts: members in insertion order, undefined, functions and symbols left out. */
function objectParts(value: Record<string, unknown>, out: Buffer[], nested?: string): void {
  out.push(OPEN); let first = true;
  for (const key of Object.keys(value)) {
    const inside = key === nested, bytes = inside ? Buffer.from(`${JSON.stringify(key)}:`) : memberBytes(key, value[key]);
    if (!bytes) continue;
    if (!first) out.push(COMMA);
    first = false; out.push(bytes);
    if (inside) objectParts(value[key] as Record<string, unknown>, out);
  }
  out.push(CLOSE);
}
/** inbox.json's bytes, in parts: the same bytes as Buffer.from(JSON.stringify(state)). */
export function inboxJsonParts(state: InboxState): Buffer[] {
  const out: Buffer[] = [];
  objectParts(state as Record<string, unknown>, out, "entries");
  return out;
}
/**
 * a-mutation-costs-what-it-changes: entries draft per entry; briefOrigins, read whole and replaced whole, drafts as the
 * saved frozen array (2026-11-14: each turn end structuredCloned, shadow-walked and re-validated all 500 origins,
 * 685 KB per turn, 68 MB per 5 min under live's turn rate).
 */
const INBOX_COLLECTIONS = { entries: { kind: "record" }, briefOrigins: { kind: "frozen" } } as const;
/** A replaced briefOrigins: its cap, and the items it didn't hold before (the ones it kept were validated when saved). */
function validateOrigins(next: InboxState["briefOrigins"], before: InboxState["briefOrigins"]): void {
  if (next.length > BRIEF_ORIGINS_MAX) throw new Error(`briefOrigins holds ${next.length} origins; the cap is ${BRIEF_ORIGINS_MAX}.`);
  // A replacement keeps a run of the saved items (an append drops the oldest): match them by identity at their offset,
  // without a lookup structure; anything else is validated.
  const offset = next.length ? before.indexOf(next[0]!) : -1;
  for (let i = 0; i < next.length; i++) if (offset < 0 || next[i] !== before[offset + i]) briefOriginSchema.parse(next[i]);
}

/**
 * F7: whether a completed turn adds nothing. needs_you kind=done is "nothing for the developer"; and while Paseo
 * still shows the agent running (background work after the reply), a plain finish waits for the real one.
 * A turn without needs_you on an idle agent still flags as finished, since nothing says otherwise.
 */
export function finishIsQuiet(kind: string | null, status: string | null): boolean {
  if (kind === "done") return true;
  return (status === "running" || status === "initializing") && (kind === null);
}

export type AgentInfo = InboxAgent & {
  parentAgentId: string | null; title: string | null; status: string;
  archivedAt: string | null; updatedAt: string | null; lastUserMessageAt: string | null;
  requiresAttention: boolean; attentionReason: string | null;
  /** When Paseo marked the agent as needing attention (a turn finished unread). Optional for older hosts and stubs. */
  attentionTimestamp?: string | null; createdAt?: string | null;
  /** Paseo 0.16 background agent (a plugin's helper): its turns never raise rows. Absent on 0.15. */
  background?: boolean;
  /** A background agent the lists carry all the same: the main agent of a followed background workspace. It can have a row. */
  listed?: boolean;
  /** Ids of the permission prompts Paseo shows for this agent right now. Absent or null: unknown, so nothing is cleared. */
  pendingPermissionIds?: string[] | null;
  /** Paseo 0.16: live background work; `status` already reads "running" while it's above 0 (liveStatus). */
  backgroundWork?: number;
};
export interface Directory {
  agents(): Promise<AgentInfo[]>;
  workspaces(): Promise<{ id: string; name: string }[]>;
  /** Local daemon only. Null means absent. An unanswered lookup must reject. "parent": the bounded lookup `root` uses. */
  agent(id: string, purpose?: "parent"): Promise<AgentInfo | null>;
  serverId?(): Promise<string | null>;
  /**
   * The agent's status as the shared directory holds it now, patched by lifecycle events; null when it holds no row.
   * A map read, no request (invariant 276, status-never-waits-on-a-cache-ttl).
   */
  status?(id: string): string | null;
  /** Whether it is a followed background workspace's main agent now, also before a read brings its row. No request. */
  followsMain?(id: string): boolean;
  /** Recent timeline items, oldest first. */
  tail(id: string, limit: number): Promise<unknown[]>;
  /** A tail read off a turn: re-checks the agent is loaded with a fresh fetch first (never wakes one). */
  liveTail?(id: string, limit: number): Promise<unknown[]>;
  /** The ended turn's items, oldest first, read once per turn end and shared with the engine (inbox-directory.ts). */
  turnItems?(id: string, turnId: string | null): Promise<unknown[]>;
  /** A turn start's read: what's new since the agent's last read, normally the prompt (a-turn-s-timeline-is-read-once). */
  turnStart?(id: string): Promise<unknown[]>;
  /** One finished turn by its id, read once more after its own read failed; empty when the agent isn't loaded. */
  turnAgain?(id: string, turnId: string): Promise<unknown[]>;
  /** The chat back to questions the agent owes (turn-timeline.ts lookBack); null when the agent isn't loaded. Read only while one is owed. */
  lookBack?(id: string, o: import("./turn-timeline").LookBack): Promise<import("./turn-timeline").LookedBack | null>;
  /** Messages that joined the agent's running turns since the last call, from those same reads (turn-timeline.ts takeJoined). */
  joined?(id: string): { item: unknown; at: number | null; started?: boolean }[];
  clearAttention(ids: string[]): Promise<void>;
}
export type GuardPause = { id: string; agentId: string; phase: string; turnId?: string | null; anchorResetsAt?: string; dismissed?: boolean; note?: string };
/** What the brief needs from the rest of Follow-up. Absent in older tests: then no briefs are made. */
export type BriefHost = {
  /** Append or replace the timeline row. Failures are swallowed by the caller; the stored brief stays. */
  sink(agentId: string, brief: Brief): Promise<void>;
  /** The newest valid needs_you call this agent made, if any. */
  call(agentId: string): Promise<NeedsYouRecord | null>;
  /**
   * invariant 905: the questions this agent asked since `since` (its turn's start) that are still open, as the needs_you
   * record `questions: [...]` would make. Read only when the turn made no needs_you call. Null when there are none.
   * `heard`: the messages that arrived in the turn, which can tell of a card the worker made (a-new-card-is-in-the-chat).
   */
  turnQuestions?(agentId: string, since: number, until: number, turnId: string | null, heard?: readonly string[]): Promise<NeedsYouRecord | null>;
  /** The agent's newest open PR in a tracked workspace, with facts. */
  pr(agentId: string, event?: string | null): Promise<PrState | null>;
  /** Every open PR in the agent's tracked workspace, each with its own facts: a brief that links one shows that PR. */
  prs?(agentId: string): Promise<PrState[]>;
  /** The tracked workspace the agent is main in, for PR moves and questions. */
  workspaceId?(agentId: string): Promise<string | null>;
  /** Which of these stored questions are settled, and how (invariant 300): a pick on one is refused. */
  settledQuestions?(workspaceId: string, ids: string[], /** A pick is about to be sent: one that starts work is refused (a-press-runs-its-plan). */ picking?: boolean): Promise<ReadonlyMap<string, "answered" | "removed" | "closed">>;
  /** The items on this brief's card right now (shared/card-items.ts cardItemKeys), as it closes. Sync: read inside the inbox's write. */
  beside?(agentId: string, brief: Brief): string[];
  /** A brief collapsed; its decisions stored as questions may need settling. */
  settled?(agentId: string, brief: Brief): Promise<void>;
  /**
   * The developer's message left these linked questions' card open (invariant 280); empty when it picked. The worker
   * keeps the still-open ones for this turn's end check (`hook-state/replied-<agent>.json`).
   */
  replied?(agentId: string, questionIds: string[]): Promise<void>;
  /**
   * Issue #928 (invariant 995): the card's open asks (its linked questions, or "card" while a card without stored
   * questions asks), written when a card opens and emptied when it settles. The worker keeps them in
   * `hook-state/asks-<agent>.json`, which the UserPromptSubmit hook reads to name the open ask at the turn's start.
   */
  asks?(agentId: string, ids: string[]): Promise<void>;
  /**
   * The developer's message that started this agent's turn (invariant 292): a question's pick it carries (Put in chat
   * or Copy, then sent) answers that question now, not at the turn's end.
   */
  sentByDeveloper?(agentId: string, text: string): Promise<void>;
  /**
   * An ended turn's own items: records the picks the developer's messages in it carry, and returns once the open card
   * has them (`questionsChanged`), so the turn's card that follows never keeps a snooze their answer ended.
   */
  settlePicks?(agentId: string, items: readonly unknown[]): Promise<void>;
};
/** A brief's sources plus the linked question ids of the record its `agent` came from (needs_you's, or the turn's own questions). */
type TurnSources = BriefSources & { questionIds?: string[] };
type StartupCard = Extract<BriefEvent, { type: "create" }>;
/** Sends one message to the brief's agent. */
export type Send = (text: string, messageId: string) => Promise<void>;
export type InboxOptions = {
  /** The main agent's load (docs/coordination.md section 3): each root agent's turn start, by what started it. */
  load?: TurnLoad;
  /** Agent-started turns an hour from which a row carries its turn times for the developer's phrase (agents.json). */
  loadThreshold?: () => Promise<number>;
  /** The inbox file's write window (INBOX_WRITE_MS in the worker; 0 writes through, for tests). */
  writeMs?: number;
  enabled: () => Promise<{ enable_inbox: boolean; enable_inbox_pr_closed: boolean }>;
  briefs?: BriefHost;
  directory: Directory;
  sources: Sources;
  guard: () => Promise<GuardPause[] | null>;
  now?: () => number;
  graceMs?: number;
  /** How long a permission row stays before reconcilePermissions checks Paseo still shows its prompt. */
  permissionSettleMs?: number;
  /** How long a turn end waits for Paseo to stop reporting "running" (F7). Tests shorten it. */
  settleMs?: number; settleStepMs?: number;
  /** The Overseer's agent id: it never counts in Needs you; list() returns its row apart (1.4.0-beta.0). */
  overseer?: () => Promise<string | null>;
  /** Whether an ask's command still has an end to tell (TerminalRuns.pending). */
  commandPending?: (workspaceId: string, command: string) => Promise<boolean>;
  /** Agents a live alert names (server/alerts.ts): their own paused inference steps aside (`besideAlert`, invariant 262). */
  alerted?: () => Promise<ReadonlySet<string>>;
  /** Smart Session's usage read (server/usage.ts): a quota stop's reset time (invariant 494). Absent: "reset time unknown". */
  usage?: () => Promise<Usage>;
  /** Whether Session Guard protects this agent (Smart Session's `smart-session.guard.agent`): the quota row's hint line. */
  quotaHint?: (agentId: string) => Promise<QuotaHint>;
  /** A full conversation (server/full-conversations.ts): whether Smart Session compacts this agent by itself, whether its provider can compact at all, and a look at the ones under way. */
  full?: { smart(provider: string): Promise<boolean>; canCompact(agentId: string, provider: string): Promise<boolean>; look(): Promise<void> };
};
/** A brief to append to its chat; `sealed`: only that it closed or reopened is news (Inbox.step). */
type Append = { agentId: string; brief: Brief; sealed?: true };
/** Decides the brief step for one event from the entry before and after it. */
export type BriefDecider = (prev: Entry, next: Entry, at: string) => BriefEvent | null;
/** Brief steps every inbox event implies: sign-off collapses, undo reopens, an answered prompt retires its slim brief. */
export function autoBrief(event: InboxEvent, prev?: Entry): BriefEvent | null {
  if (event.type === "sign_off") return { type: "sign_off", ...(event.dismissed ? { dismissed: true } : {}) };
  // Undoing a Later only moves the snooze back: the brief was never collapsed, so nothing reopens.
  if (event.type === "undo") return prev?.undo?.kind === "snooze" ? null : { type: "undo" };
  if (event.type === "permission_resolved") return event.at && !prev?.needs?.reasons.some(resolvedBy(event)) ? null : { type: "permission_resolved" };
  // A Follow-up PR card closes with its fact: reviewers on its own, a review card once neither CI nor threads hold.
  if (event.type === "facts_live") {
    const kinds: BriefKind[] = endedCardKinds(prev?.brief, event.live, event.still);
    return kinds.length ? { type: "fact_ended", kinds, ...(event.requested?.length ? { requested: event.requested } : {}) } : null;
  }
  if (event.type === "ask_ended") return { type: "ask_ended", briefId: event.briefId, ...(event.why ? { why: event.why } : {}), ...(event.withdrawn ? { withdrawn: event.withdrawn } : {}) };
  if (event.type === "ask_back") return { type: "ask_back", briefId: event.briefId };
  if (event.type === "ask_quiet") return { type: "ask_quiet", briefId: event.briefId, quiet: event.quiet };
  return null;
}
/** Session Guard's note and reset time, read defensively: anything unexpected shows as no detail. */
export function pauseSource(p: GuardPause): { note: string | null; resetsAt: string | null } {
  const note = typeof p.note === "string" && p.note.trim() ? p.note : null;
  const at = typeof p.anchorResetsAt === "string" && Number.isFinite(Date.parse(p.anchorResetsAt)) ? new Date(p.anchorResetsAt) : null;
  return { note, resetsAt: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : null };
}
export type Root = { rootId: string; subagent: AgentInfo | null; delegated: boolean };
const DAY = 24 * 3_600_000;
/** A cached directory snapshot younger than this answers a list without asking Paseo again. */
/**
 * The deliveries Follow-up remembers: an hour of them, newest 200, and what it delivered for the developer for 30 days, so a
 * request they sent from a line still counts as theirs when the work takes days (only-their-message-counts).
 */
const LEDGER_MS = 3_600_000, THEIRS_MS = 30 * 86_400_000, LEDGER_MAX = 200, THEIRS_MAX = 400;
export function keptLedger<L extends { at: string; by?: string; action?: string; messageId: string | null }>(ledger: readonly L[], now: number): L[] {
  const recent = new Set(ledger.filter(l => now - Date.parse(l.at) < LEDGER_MS).slice(-LEDGER_MAX));
  const theirs = new Set(ledger.filter(l => l.by === "developer" && !l.action && l.messageId && now - Date.parse(l.at) < THEIRS_MS).slice(-THEIRS_MAX));
  return ledger.filter(l => recent.has(l) || theirs.has(l));
}
const LIST_FRESH_MS = 3_000;
/** The longest one directory call (list agents, clear the unread dot) may stay in flight. */
const DIRECTORY_MS = 20_000;
/** How many answer messages are kept per agent until a turn of its ends by itself. */
const ANSWERS_HEARD_MAX = 20;
/** What a turn asks, from its needs_you record. */
const asIts = (r: NeedsYouRecord | null): Pick<TurnSources, "agent" | "askedAt" | "questionIds"> => ({ agent: r?.call ?? null, ...(r ? { askedAt: new Date(r.at).toISOString(), questionIds: r.questionIds ?? [] } : {}) });
/** How many agents' parents are looked up at once. */
const PARENTS_AT_ONCE = 8;
/** How long one directory refresh starts parent lookups. The rest keep what the last refresh knew and are asked by the
 * next one, so many parents that hang never use up DIRECTORY_MS on their own. */
const PARENTS_MS = 5_000;
async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  await Promise.all(Array.from({ length: PARENTS_AT_ONCE }, async () => { for (const item of queue) await work(item); }));
}
/** What a stopped turn left beside a flag: a quota stop, or an open card that only reports a failed or paused turn. Over
 * once the agent runs again, also when its flag went before. */
const stoppedTurnLeft = (e: Entry | undefined) => !!e?.quota || e?.brief?.state === "open" && ["error", "paused"].includes(e.brief.kind);
const stub = (a: InboxAgent): AgentInfo => ({ id: a.id, workspaceId: a.workspaceId, parentAgentId: a.parentAgentId ?? null, title: null, status: "", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null });
const one = (text: string, max = 140) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > max ? `${line.slice(0, max - 1)}…` : line; };
const lastLine = (text: string) => one(text.split(/\n+/).map(l => l.trim()).filter(Boolean).at(-1) ?? "");

type Turn = { turnId: string | null; at: number; asked?: boolean };
/** Applies Paseo and Follow-up events to the store. The worker owns one instance. */
export class Inbox {
  readonly store: InboxStore;
  private live = new Set<string>();
  private grace = new Map<string, { timer: ReturnType<typeof setTimeout>; done: () => void }>();
  private resolved = new Set<string>();
  private waiting = new Map<string, string>();
  private cache: { at: number; agents: AgentInfo[]; parents: Map<string, ReturnType<typeof inboxParent>>; workspaces: { id: string; name: string }[] } | null = null;
  private directoryRefresh: Promise<void> | null = null;
  /** How long the first list (no snapshot yet) waits for Paseo's directory before answering "still loading". */
  firstListMs = 300;
  parentsMs = PARENTS_MS;
  /** The list alone can omit a local parent. Look it up as `root` does, during refresh, never on the path that draws
   * the rows. A local row always takes precedence over the host label. */
  private async directorySnapshot() {
    const [agents, workspaces] = await Promise.all([this.o.directory.agents(), this.o.directory.workspaces()]);
    const byId = new Map(agents.map(a => [a.id, a]));
    const parents = new Map<string, ReturnType<typeof inboxParent>>();
    const until = performance.now() + this.parentsMs;
    await eachAtOnce(agents.filter(a => a.parentAgentId && !a.archivedAt), async a => {
      const parent = byId.get(a.parentAgentId!);
      parents.set(a.id, parent && !isRowless(parent) ? inboxParent(a, parent)
        : performance.now() < until ? (await this.lookupParent(a)).kind : this.cache?.parents.get(a.id) ?? "independent");
    });
    return { agents, workspaces, parents };
  }
  /** One directory read at a time, capped so a silent daemon can't keep it in flight forever. */
  refreshDirectory(): Promise<void> {
    return this.directoryRefresh ??= withDeadline(this.directorySnapshot(), DIRECTORY_MS, "Paseo didn't list its agents in time")
      .then(snapshot => { this.cache = { at: this.now(), ...snapshot }; })
      .finally(() => { this.directoryRefresh = null; });
  }
  private hookState: string;
  constructor(directory: string, private o: InboxOptions) { this.store = new InboxStore(directory, Date.now, o.writeMs ?? 0); this.hookState = join(directory, "hook-state"); }
  private now() { return this.o.now?.() ?? Date.now(); }
  /**
   * Paseo still reports "running" for a moment after a turn completes, so a status read at turn end would make
   * every plain finish look like background work (F7) and flag nothing. Re-read until the agent leaves "running"
   * or the window ends; only an agent still running after it counts as running.
   */
  private async settledStatus(agentId: string): Promise<string | null> {
    const read = () => this.o.directory.agent(agentId).then(a => a?.status ?? null, () => null);
    const step = this.o.settleStepMs ?? 500, steps = Math.max(1, Math.ceil((this.o.settleMs ?? 6_000) / step));
    let status = await read();
    for (let i = 0; i < steps && (status === "running" || status === "initializing"); i++) {
      await new Promise(r => setTimeout(r, step));
      status = await read();
    }
    return status;
  }
  private iso() { return new Date(this.now()).toISOString(); }
  private async on() { try { return (await this.o.enabled()).enable_inbox; } catch { return true; } }

  /**
   * Apply events to entries in one write. Unknown agents get an entry on first flag.
   * `brief` decides the brief step from the entry before and after the event (null: none beyond the automatic ones).
   */
  async apply(events: { agentId: string; event: InboxEvent; brief?: BriefDecider }[]): Promise<void> {
    if (!events.length) return;
    const at = this.iso();
    const appends: Append[] = [];
    await this.store.mutate(state => {
      for (const { agentId, event, brief } of events) {
        const prev = peek(state.entries[agentId]) ?? newEntry(agentId);
        const next = reduce(prev, event, at);
        state.entries[agentId] = next;
        const steps = [autoBrief(event, prev), brief?.(prev, next, at) ?? null].filter((s): s is BriefEvent => !!s);
        for (const step of steps) this.step(state, agentId, step, at, appends);
      }
    });
    await this.flush(appends);
  }

  /** One brief step on a stored entry, recording what to append and, for a new flagged brief, where it came from. */
  private step(state: InboxState, agentId: string, event: BriefEvent, at: string, appends: Append[]): void {
    const e = state.entries[agentId];
    if (!e || !this.o.briefs) return;
    if (event.type === "create" && e.goneAt) return;
    const result = sealedStep(e.brief, event, at, this.sealedBriefs.get(agentId) ?? null);
    if (result.sealed) this.sealedBriefs.set(agentId, result.sealed);
    if (result.brief === e.brief) return;
    // Invariant 280: a card the agent's record_answer settled (its question, or "card") takes its row's finish flag
    // with it, since no developer message follows to clear it. Done and the card's Reply send one, which does.
    if (e.brief?.state === "open" && result.brief?.state !== "open" && (event.type === "reply" || event.type === "questions") && e.needs) {
      const reasons = e.needs.reasons.filter(r => r.reason !== "finished");
      e.needs = reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0]! } : null;
      if (!e.needs) e.snooze = null;
    }
    // a-card-stays-until-its-last-item-is-settled: an ask that closes keeps the keys of what its card held. A newer brief's
    // card takes over the old one's items, so a replaced brief records none.
    if (e.brief?.state === "open" && result.brief && result.brief.state !== "open" && result.brief.id === e.brief.id && result.brief.workspaceId) {
      const beside = this.o.briefs.beside?.(agentId, result.brief) ?? [];
      if (beside.length) { const kept = { ...result.brief, beside }; result.appends = result.appends.map(b => b.id === kept.id ? kept : b); result.brief = kept; }
    }
    // A sealed card's chat row stays in its turn, but its close still ends the hooks' notes about it, and Undo brings
    // its open ask back to them.
    if (result.brief && !result.appends.length && (e.brief?.state === "open") !== (result.brief.state === "open")) appends.push({ agentId, brief: result.brief, sealed: true });
    e.brief = result.brief;
    for (const b of result.appends) appends.push({ agentId, brief: b });
    if (event.type === "create" && event.flagged) state.briefOrigins = [...state.briefOrigins, { at, origin: briefOrigin(event.content.source) }].slice(-BRIEF_ORIGINS_MAX);
  }

  private async flush(appends: Append[]): Promise<void> {
    for (const { agentId, brief, sealed } of appends) {
      if (!sealed) await this.o.briefs?.sink(agentId, brief).catch(() => undefined);
      // Invariant 280: a settled card leaves the turn-end note (a no-op unless one is kept for this agent).
      if (brief.state !== "open") await this.o.briefs?.replied?.(agentId, []).catch(() => undefined);
      await this.o.briefs?.asks?.(agentId, brief.state === "open" && cardHoldsRow(brief) ? brief.questionIds.length ? brief.questionIds : ["card"] : []).catch(() => undefined);
      if (!sealed && brief.state !== "open" && brief.questionIds.length) await this.o.briefs?.settled?.(agentId, brief).catch(() => undefined);
    }
  }

  /**
   * Invariant 392: per agent, the id of the brief a later turn sealed (`sealedStep`). In memory, never in the brief, so
   * sealing writes nothing; after a worker restart the next turn start seals again.
   */
  private sealedBriefs = new Map<string, string>();
  /** Invariant 392: a later turn sealed this brief, so its chat row is never re-appended (`BriefTimeline`). */
  sealed(agentId: string, briefId: string): boolean { return this.sealedBriefs.get(agentId) === briefId; }

  /** The current turn per agent, from turn starts, so a needs_you call is matched to the turn it was made in. */
  /** Each running root turn: its id, when it started, and `asked`: the developer's own message started it (invariant 281).
   * Newest last, at most two: the next turn's start can be told before this one's end, which then finds its own by id. */
  private turns = new Map<string, Turn[]>();
  private setTurns(agentId: string, turns: Turn[]): void { if (turns.length) this.turns.set(agentId, turns); else this.turns.delete(agentId); }
  /**
   * a-new-card-is-in-the-chat: what Follow-up told each agent of the developer's answers since its last turn that ended by
   * itself. A turn's items start at its last message, so one that arrived before that isn't among them.
   */
  private answersHeard = new Map<string, string[]>();
  private hears(agentId: string, items: readonly unknown[]): void {
    const told = items.flatMap(i => { const m = i as { type?: string; text?: unknown } | null; return m?.type === "user_message" && typeof m.text === "string" && envelopeParts(m.text).some(p => p.startsWith("Follow-up answer ")) ? [m.text] : []; });
    if (told.length) this.answersHeard.set(agentId, [...new Set([...this.answersHeard.get(agentId) ?? [], ...told])].slice(-ANSWERS_HEARD_MAX));
  }
  private async previousBriefAt(agentId: string): Promise<number | null> {
    const at = (await this.store.snapshot()).entries[agentId]?.brief?.at;
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? ms + 1 : null;
  }
  currentTurn(agentId: string): { turnId: string | null; at: number } | null { return this.turns.get(agentId)?.at(-1) ?? null; }

  /**
   * The sources every brief has: the agent's needs_you for this turn and its PR state. A turn that made no needs_you
   * call but asked questions that are still open has those questions as its ask (invariant 905,
   * a-turn-s-questions-are-its-ask), so whatever brief the turn would otherwise get (the fallback, a PR card) links
   * them and the chat draws the question card. `questionIds` is the record's, for the brief's links. `until` is when
   * the turn ended (or the event happened), taken before any read: a later turn can start while these reads wait, and
   * what it states or asks is its own, never this turn's.
   */
  private async sources(agentId: string, since: number | null, turnId: string | null, until = this.now()): Promise<TurnSources> {
    const b = this.o.briefs;
    if (!b) return {};
    const [record, pr, prs] = await Promise.all([b.call(agentId).catch(() => null), b.pr(agentId).catch(() => null), b.prs?.(agentId).catch(() => []) ?? []]);
    const stated = record && (turnId && record.turnId === turnId || since !== null && record.at >= since && record.at <= until) ? record : null;
    const current = stated ?? (since !== null ? await b.turnQuestions?.(agentId, since, until, turnId).catch(() => null) ?? null : null);
    return { ...asIts(current), pr, prs };
  }
  /**
   * a-new-card-is-in-the-chat: a turn that heard of a card the worker made has it as its ask, also when it said that
   * nothing is needed. One that asks something itself keeps that, and its card shows every open item anyway.
   */
  private async withNewCards(agentId: string, stated: TurnSources, heard: readonly string[], since: number | null, until: number, turnId: string | null): Promise<TurnSources> {
    const done = stated.agent?.kind === "done";
    if (!heard.length || stated.agent && !done) return stated;
    const asks = await this.o.briefs?.turnQuestions?.(agentId, done || since === null ? Infinity : since, until, turnId, heard).catch(() => null);
    return asks ? { ...stated, ...asIts(asks) } : stated;
  }

  /** A decider that creates a brief, flagged when the event's reason is newly on the entry. */
  private async creator(agentId: string, turnId: string | null, suffix: string, reason: Reason | null, content: TurnSources, keepUnflagged = false, quiet = false, standing = false): Promise<BriefDecider> {
    const picked = pickBrief(content);
    const workspaceId = await this.o.briefs?.workspaceId?.(agentId).catch(() => null) ?? null;
    const questionIds = picked.source !== "agent" ? [] : content.questionIds ?? (await this.o.briefs?.call(agentId).catch(() => null))?.questionIds ?? [];
    return (_prev, next, at) => {
      const flagged = !!reason && !!next.needs?.reasons.some(r => r.reason === reason && r.at === at) && !next.goneAt;
      if (!flagged && !(keepUnflagged && picked.source === "agent")) return null;
      // F7: a quiet finish never replaces an older ask that still needs the developer; its card stays. An older brief
      // that asks nothing ("No ask stated", an earlier done) is replaced: the newest brief decides (newest-brief-decides).
      // needs-you-only-after-a-changing-turn: a turn that stated nothing and changed nothing (`standing`) was never nudged
      // to call needs_you, so the older ask is still its report: it stays, as after a quiet finish.
      if ((quiet || standing) && next.needs && next.brief?.state === "open" && next.brief.flagged && briefAsks(next.brief, next)) return null;
      return { type: "create", id: `brief:${turnId ?? at}${suffix}`, turnId, content: picked, flagged, seq: next.seq, questionIds, workspaceId };
    };
  }

  /** How long one parent lookup may take. An unanswered one never says "delegated", so it silences nothing. */
  parentMs = 5_000;
  /** Whom an agent reports to. A helper without a row (`isRowless`) passes its child on to the first agent above it that
   * can have one in this workspace. With none, the child's alerts are its own and its routine finishes stay the helper's
   * to read. The main agent of a followed background workspace has a row, so it takes its child's alerts as any parent.
   * `parent` is undefined when Paseo gave no answer, null when there is none on this host. */
  private async lookupParent(agent: InboxAgent) {
    let at = agent;
    for (let depth = 0; depth < 8; depth++) {
      const parent = at.parentAgentId && at.parentAgentId !== at.id
        ? await withDeadline(this.o.directory.agent(at.parentAgentId, "parent"), this.parentMs, "Paseo didn't answer about the parent in time").catch(() => undefined) : null;
      const local = parent === null && at.parentServerId ? await this.o.directory.serverId?.().catch(() => null) : null;
      const kind = inboxParent(at, parent, local);
      if (kind !== "subagent" || !parent || !isRowless(parent)) return { parent, kind: at !== agent && kind === "independent" ? "delegated" as const : kind };
      at = parent;
    }
    return { parent: undefined, kind: "delegated" as const };
  }

  /** Same-workspace children roll up to their live parent. Other workspaces and other hosts delegate. Changes
   * nothing: only an alert opens an archived row again (`forAlert`). */
  async root(agent: InboxAgent): Promise<Root> {
    let current = agent;
    let subagent: AgentInfo | null = null;
    for (let depth = 0; depth < 8 && current.parentAgentId; depth++) {
      const { parent, kind } = await this.lookupParent(current);
      if (!parent || kind !== "subagent") return { rootId: current.id, subagent, delegated: kind === "delegated" };
      if (holdsOwnAlert((await this.store.snapshot()).entries[current.id])) return { rootId: current.id, subagent, delegated: true };
      if (!subagent) subagent = await this.o.directory.agent(agent.id, "parent").catch(() => null) ?? stub(agent);
      current = parent;
    }
    return { rootId: current.id, subagent, delegated: false };
  }

  /** What opens the root's archived row for a subagent's alert, applied with it: an archived row takes no flag, and an
   * agent Paseo unarchived without a prompt had no turn start to open it. Nothing while Paseo has the root archived. */
  private async forAlert(root: Root) { return root.subagent ? this.reopening(root.rootId, false, false, "parent") : []; }

  /** A subagent's parent reports from here on: a finish left on its own entry (its parent resolved late, or its ask was
   * answered since) goes, and an outlived failure's card or quota stop ends, as on any turn start, even when its flag went before.
   * Decided again at the write: an archived entry keeps all it holds for its return, and an ask made since stays. */
  private async clearLeftover(agentId: string): Promise<void> {
    const finished = (e: Entry) => !!e.needs?.reasons.some(r => r.reason === "finished");
    const due = (e: Entry | undefined): e is Entry => !!e && !e.goneAt && !holdsOwnAlert(e)
      && (finished(e) || stoppedTurnLeft(e));
    if (!due((await this.store.snapshot()).entries[agentId])) return;
    const at = this.iso();
    const appends: Append[] = [];
    await this.store.mutate(state => {
      const prev = peek(state.entries[agentId]);
      if (!due(prev)) return;
      const next = reduce(prev, { type: "message", from: "automation" }, at);
      if (finished(next)) { next.needs = withoutReasons(next.needs, ["finished"]); if (!next.needs) next.snooze = null; next.seq = prev.seq + 1; }
      state.entries[agentId] = next;
      this.step(state, agentId, { type: prev.brief?.source === "none" ? "moved_on" : "turn_start" }, at, appends);
    });
    await this.flush(appends);
  }

  /** Whether an agent's prompts may be `rootId`'s to show. Only an answer from Paseo about every parent says no. */
  private async mayReportTo(agent: InboxAgent, rootId: string): Promise<boolean> {
    let at = agent;
    for (let depth = 0; depth < 8; depth++) {
      if (at.id === rootId) return true;
      const { parent, kind } = await this.lookupParent(at);
      if (parent === undefined) return true;
      if (!parent || kind !== "subagent") return false;
      at = parent;
    }
    return true;
  }

  /** Paseo 0.16 background agents are another plugin's helpers: their turns never raise rows (background-agents.ts). */
  private backgroundAgents = new BackgroundAgents();
  /**
   * Invariant 276 (status-never-waits-on-a-cache-ttl): the list's copy of Paseo's agents is kept LIST_FRESH_MS, but an
   * agent's running or idle is read live from the shared directory, which lifecycle events patch at once: one map read
   * per row, and a new object only for a row whose status moved. 2026-12-05 (#506's running-needs render): the copy
   * was taken before another agent's note was sent and kept for LIST_FRESH_MS, so the note's turn starting inside that
   * window never reached the list: the working agent read idle and "Finished" after agent.turn_started had already
   * patched the directory to running.
   */
  private withLiveStatus(a: AgentInfo): AgentInfo { return withLiveStatus(a, this.o.directory.status?.(a.id)); }
  /** Turn hooks carry no host labels. Reuse the snapshot already read for the background check,
   * provided it still describes this launch. */
  private async turnAgent(agent: InboxAgent): Promise<InboxAgent | null> {
    let current = agent;
    // It may have been a helper before its workspace was followed.
    if (this.o.directory.followsMain?.(agent.id)) this.backgroundAgents.forget([agent.id]);
    const background = await this.backgroundAgents.check(agent.id, async id => {
      const snapshot = await this.o.directory.agent(id);
      if (snapshot?.id === id && snapshot.workspaceId === agent.workspaceId &&
          (!agent.parentAgentId || snapshot.parentAgentId === agent.parentAgentId)) current = snapshot;
      // One with a row of its own (`isRowless`) is no helper here: what its child raised on that row ends with its turns.
      return snapshot && !isRowless(snapshot) ? null : snapshot;
    });
    return background ? null : current;
  }

  /** A helper's turn raises nothing. One that was a followed workspace's main agent may still hold a failure, a pause or
   * a quota stop from then: this turn ends it, as any agent's does, so it isn't back once the workspace is followed again. */
  private async helperStarted(agentId: string): Promise<void> {
    const e = (await this.store.snapshot()).entries[agentId];
    if (e?.needs || stoppedTurnLeft(e)) await this.apply([{ agentId, event: { type: "message", from: "automation" }, brief: () => ({ type: "turn_start" }) }]);
  }

  async turnStarted(agent: InboxAgent, turnId?: string | null): Promise<void> {
    // Before any await (invariant 1363): the end of a short turn comes while this start still reads, and takes it.
    const turns = this.turns.get(agent.id) ?? [], told = turnId ? turns.find(t => t.turnId === turnId) : undefined; // told twice: one turn
    const turn: Turn = told ?? { turnId: turnId ?? null, at: this.now() };
    if (!told) this.turns.set(agent.id, [...turns.slice(-1), turn]);
    const notItsOwn = () => this.setTurns(agent.id, (this.turns.get(agent.id) ?? []).filter(t => t !== turn));
    if (!await this.on()) { notItsOwn(); this.live.add(agent.id); return; }
    const current = await this.turnAgent(agent);
    if (!current) { notItsOwn(); return this.helperStarted(agent.id); }
    this.live.add(agent.id);
    // A turn runs only once Paseo has unarchived the agent, so its start reopens an archived row (shared/reopen.ts).
    // A failure or pause from before the archive is over: left on, it would make a subagent its own root for this start.
    await this.apply(await this.reopening(agent.id, true, true));
    const root = await this.root(current);
    if (root.subagent) { notItsOwn(); return this.clearLeftover(agent.id); }
    const { at } = turn;
    const items = await (this.o.directory.turnStart?.(agent.id) ?? this.o.directory.tail(agent.id, 20)).catch(() => []);
    this.hears(agent.id, items);
    const prompt = turnPrompt(items);
    const sender = prompt.from ?? await classify(prompt.message, agent.id, at, this.o.sources);
    // The messages of the turn before (a stopped one is read only now) come first: one may be that turn's own prompt.
    await this.countJoined(agent.id, at);
    this.o.load?.record(agent.id, sender, at, true, prompt.by);
    // Only the developer's own message answers the open brief. Another agent's message, Follow-up's prompts, a
    // continuation after compaction or a schedule start a turn but leave the card open: its questions still are.
    // A developer's /compact asks for a compaction, not an answer: the ask stays open (a-compaction-is-not-a-finish).
    // A message they only forwarded is someone else's words: it answers nothing either (invariant 1282).
    // spoken-counts-as-typed: a spoken one the voice plugin vouches for is read as its words.
    const marked = !!prompt.message && isHeard(prompt.message.text), { messageId, clientMessageId } = prompt.message ?? {};
    const spoken = marked ? await theirOwn({ type: "user_message", text: prompt.message!.text, ...(messageId ? { messageId } : {}), ...(clientMessageId ? { clientMessageId } : {}) }, at, agent.id, this.o.sources) : null;
    const words = spoken ?? (prompt.message ? wordsIn(prompt.message.text) : null);
    const answers = sender === "tom" && !isCompactCommand(prompt.message?.text) && !(words === "" && prompt.message?.text.trim());
    if (answers) turn.asked = true;
    const brief: BriefEvent = answers ? { type: "message", text: words } : { type: "turn_start" };
    await this.apply([{ agentId: root.rootId, event: { type: "message", from: answers ? "tom" : "automation" }, brief: () => brief }]);
    // heard-words-allow-nothing: it picks nothing, and the agent isn't asked to record it.
    const heard = marked && !spoken;
    // A pick settles its question only from a message that is theirs (only-their-message-counts); the flags here keep `classify`.
    const theirs = answers && !!words && !heard && (!!spoken || await isTheirs(prompt.message!, agent.id, this.o.sources));
    if (theirs) await this.o.briefs?.sentByDeveloper?.(agent.id, words!).catch(() => undefined);
    // Invariant 280: the developer wrote while the card's stored questions are open, and the words picked nothing. Only
    // the agent can tell whether they answered; the worker notes it so this turn's end can name what is still open.
    // An answer to one question says nothing about the card's others, so it leaves no note, unless it settled nothing.
    const text = prompt.message ? messageSender(prompt.message.text) : null;
    if (answers && !heard && this.o.briefs?.replied && !(theirs && text?.kind === "follow-up" && text.what === "answer")) {
      const b = (await this.store.snapshot()).entries[root.rootId]?.brief;
      // A card without stored questions is named as "card" (record_answer id "card"), only while it asks: the one rule
      // recordReply takes it by (cardHoldsRow). The fallback card ("It didn't say what it needs from you") asks nothing
      // (invariant 21), so a message after it notes nothing to record (no-record-answer-loop, invariant 432).
      const asks = cardHoldsRow(b);
      if (b) await this.o.briefs.replied(root.rootId, !asks ? [] : b.questionIds.length ? b.questionIds : ["card"]).catch(() => undefined);
    }
  }

  /**
   * the-main-agents-load-is-counted: a message Paseo added to a running turn counts like one that started a turn, by
   * the same classification. The provider's own wrappers and hook feedback are in the turn too, but nobody sent them.
   * `started`: the turn's own prompt, added after the turn start was read and counted; it corrects that count.
   */
  private async countJoined(agentId: string, now: number): Promise<void> {
    const joined = this.o.directory.joined?.(agentId) ?? [];
    this.hears(agentId, joined.map(j => j.item));
    if (!this.o.load) return;
    for (const { item, at, started } of joined) {
      const { message, from, by } = turnPrompt([item]);
      if (started && this.o.load.startedBy(agentId, from ?? await classify(message, agentId, at ?? now, this.o.sources), by)) continue;
      const text = message ? messageSender(message.text) : null;
      if (text?.kind === "system" && text.source === "harness" || text?.kind === "follow-up" && text.what === "hook") continue;
      const when = Math.min(at ?? now, now);
      this.o.load.record(agentId, from ?? await classify(message, agentId, when, this.o.sources), when, false, by);
    }
  }

  async turnEnded(agent: InboxAgent, outcome: { kind: "completed" } | { kind: "failed"; error: { message: string } } | { kind: "canceled"; reason: string }, turnId: string | null): Promise<void> {
    // The turn's end, before any await: a next turn can start while this one's brief is built (sources).
    const endedAt = this.now();
    // Its start goes whoever it was for: left behind, a later turn whose start was missed would read it as its own. With
    // no id to go by it is the newest. What came before it is over; what came after it is the next turn, still live.
    const turns = this.turns.get(agent.id) ?? [], own = turnId ? turns.findIndex(t => t.turnId === turnId) : -1;
    const took = own < 0 && !(turnId && turns.at(-1)?.turnId) ? turns.length - 1 : own;
    const started = turns[took], next = turns.slice(took + 1);
    this.setTurns(agent.id, next);
    if (!next.length) this.live.delete(agent.id);
    if (!await this.on()) return;
    const current = await this.turnAgent(agent);
    if (!current) return;
    // A turn whose start this worker missed (a reload) still reopens the row, once Paseo shows the agent unarchived:
    // a turn the archive itself ended leaves it archived.
    await this.apply(await this.reopening(agent.id, false, true));
    const root = await this.root(current);
    // a-stopped-prompt-is-not-a-failed-turn: the error is about an earlier message, and this agent's turn goes on. No
    // flag, no card and no "Earlier ask" line; a message that never ran has its own row (server/stopped-prompts.ts).
    if (endsOnStoppedPrompt(outcome)) {
      if (root.subagent) return;
      await this.apply([{ agentId: root.rootId, event: { type: "turn_end", outcome: "canceled", guard: null, detail: "" } }]);
      return;
    }
    if (root.subagent) {
      await this.clearLeftover(agent.id); // its start may have been missed
      // Subagent finishes are covered by the parent's own turn end; failures surface on the parent's brief.
      if (outcome.kind === "failed") {
        const message = `Subagent ${root.subagent.title ?? ""}: ${outcome.error.message}`.replace("Subagent : ", "A subagent: ");
        const brief = await this.creator(root.rootId, turnId, `:sub:${agent.id}`, "error", { error: { message } });
        await this.apply([...await this.forAlert(root), { agentId: root.rootId, event: { type: "turn_end", outcome: "failed", detail: one(message) }, brief }]);
      }
      return;
    }
    // After a plugin reload mid-turn the turn start is lost; anything stated since the previous brief belongs to this turn.
    const turnAt = started?.at ?? null;
    const since = turnAt ?? await this.previousBriefAt(root.rootId);
    let stated = await this.sources(agent.id, since, turnId, endedAt);
    const read = () => (this.o.directory.turnItems?.(agent.id, turnId) ?? this.o.directory.tail(agent.id, 20)).catch(() => []);
    if (outcome.kind === "failed" && this.o.briefs?.settlePicks) await this.picksFirst(agent.id, await read());
    if (outcome.kind === "completed") {
      const items = await read();
      await this.countJoined(agent.id, endedAt);
      // A turn that only compacted (/compact, Smart Session's request, a provider's auto-compaction) is not the agent
      // finishing: no flag, no brief, and the ask from before stays open and current (a-compaction-is-not-a-finish).
      if (compactionOnly(items)) return;
      // One that failed to, while a full conversation is compacted: whoever runs it says what came of it, on the card.
      if (compactionFailed(items) && (await this.store.snapshot()).entries[root.rootId]?.compacting) return;
      await this.picksFirst(agent.id, items);
      this.hears(agent.id, items);
      const heard = this.answersHeard.get(agent.id) ?? [];
      this.answersHeard.delete(agent.id);
      stated = await this.withNewCards(agent.id, stated, heard, since, endedAt, turnId);
      // Never Follow-up's own bookkeeping continuation's reply (finishedReply).
      const saved = /^[\w-]+$/.test(agent.id) ? await readFile(join(this.hookState, `bookkeeping-${agent.id}.json`), "utf8").then(t => JSON.parse(t), () => null) : null;
      const reply = { text: finishedReply(items, saved, turnAt) };
      // F7: needs_you kind=done means nothing for the developer, and while Paseo still shows the agent running
      // (background work) its own running state is enough. Neither flags; a decision, action or review still does.
      const status = await this.settledStatus(agent.id);
      const quiet = finishIsQuiet(stated.agent?.kind ?? null, status);
      // The ask replaces the reply's last line as the reason's detail (§4); the fallback keeps the old detail.
      const moved = !stated.agent && changingTurn(items), commandPending = root.delegated && await this.commandPending(root.rootId);
      const create = await this.creator(root.rootId, turnId, "", "finished", stated, !quiet || stated.agent?.kind === "done", quiet, !stated.agent && !moved);
      const finished = (e: Entry) => !!e.needs?.reasons.some(r => r.reason === "finished");
      const brief: BriefDecider = (prev, next, at) => create(prev, next, at) ?? (finished(prev) && !finished(next) && (prev.brief?.source === "none" || briefAsks(prev.brief, prev) && prev.brief.source === "agent") ? { type: "moved_on" } : null);
      // A turn the developer started (their own message): its declared Done is an update, not silence (invariant 281).
      // Unknown after a reload, so it stays quiet: an agent's own follow-up turns never raise one. Read last: the start of
      // a short turn may still be finding out whose message it was.
      const asked = !!started?.asked;
      await this.apply([{ agentId: root.rootId, event: { type: "turn_end", outcome: "completed", detail: reply?.text ? lastLine(reply.text) : "", delegated: root.delegated, hasAsk: !!stated.agent && !quiet, quiet, moved, commandPending, ...(stated.agent?.kind === "done" ? { done: true, ...(asked ? { asked: true } : {}) } : {}) }, brief }]);
    } else if (outcome.kind === "failed" && quotaStop(outcome.error.message, (agent as { provider?: string }).provider)) {
      // Invariant 494 (a-quota-stop-waits): the provider's usage limit stopped the turn. Session Guard's waiting path: no
      // flag and no error brief, so Needs you and Catch up skip it; the row waits under Waiting on others.
      const provider = quotaStop(outcome.error.message, (agent as { provider?: string }).provider)!;
      const resetsAt = await this.quotaReset(provider);
      await this.apply([{ agentId: root.rootId, event: { type: "turn_end", outcome: "canceled", guard: "waiting", detail: one(outcome.error.message), quota: { provider, resetsAt } } }]);
    } else if (outcome.kind === "failed" && this.o.full && (conversationFull(outcome.error.message, (outcome.error as { code?: unknown }).code) || (await this.store.snapshot()).entries[root.rootId]?.compacting?.by === "follow-up")) {
      await this.conversationFull(root.rootId, (agent as { provider?: string }).provider ?? "", outcome.error.message || "Turn failed", turnId, stated);
    } else if (outcome.kind === "failed") {
      const message = outcome.error.message || "Turn failed";
      // Any error that comes back the same right after the card's Retry: that Retry isn't the first button again.
      const entry = (await this.store.snapshot()).entries[root.rootId], last = entry?.brief;
      const again = last?.source === "error" && last.state === "answered" && !!last.outcomeAt && last.outcomeAt >= (entry!.lastEventAt ?? "") && sameError(last.mono, message);
      await this.apply([{ agentId: root.rootId, event: { type: "turn_end", outcome: "failed", detail: one(message) }, brief: await this.creator(root.rootId, turnId, "", "error", { ...stated, error: { message, ...(again ? { again } : {}) } }) }]);
    } else {
      const pauses = await this.o.guard().catch(() => null);
      const pause = turnId ? pauses?.find(p => p.agentId === agent.id && p.turnId === turnId && !p.dismissed) : undefined;
      const guard = !pause ? null : pause.phase === "attention" ? "attention" as const : "waiting" as const;
      if (guard === "attention" && this.o.briefs?.settlePicks) await this.picksFirst(agent.id, await read()); // it gets a card too
      const brief = guard === "attention" ? await this.creator(root.rootId, turnId, ":paused", "paused", { ...stated, paused: pauseSource(pause!) }) : undefined;
      await this.apply([{ agentId: root.rootId, event: { type: "turn_end", outcome: "canceled", guard, detail: one(pause?.note ?? "Usage limit · pick an account to resume") }, brief }]);
    }
  }

  /** Whether its open card's command has an end to tell. */
  private async commandPending(agentId: string): Promise<boolean> {
    const b = (await this.store.snapshot()).entries[agentId]?.brief;
    return b?.state === "open" && !!b.command && !!b.workspaceId && !!await this.o.commandPending?.(b.workspaceId, b.command).catch(() => false);
  }

  /**
   * Before a turn's end writes its card (invariant 292), by order and not by speed: the end's other reader records the
   * same picks in its own time. One that came after the card left the row's snooze and old flag, or found its question
   * closed by that card when nobody had seen the turn start.
   */
  private async picksFirst(agentId: string, items: readonly unknown[]): Promise<void> { await this.o.briefs?.settlePicks?.(agentId, items).catch(() => undefined); }

  /** #4 with a grace period, so a plugin that answers automatically never flashes a row. */
  permissionRequested(agent: InboxAgent, request: { id: string; title?: string; name?: string; description?: string }): Promise<void> {
    const key = `${agent.id}:${request.id}`;
    this.resolved.delete(key);
    return new Promise(resolve => {
      this.grace.set(key, { done: resolve, timer: setTimeout(() => {
        this.grace.delete(key);
        void (async () => {
          if (this.resolved.has(key) || !await this.on()) return;
          const root = await this.root(agent);
          const question = one(request.title || request.description || request.name || "Permission requested");
          const turn = this.currentTurn(root.rootId) ?? this.currentTurn(agent.id);
          const stated = await this.sources(root.rootId, turn?.at ?? null, turn?.turnId ?? null);
          const brief = await this.creator(root.rootId, turn?.turnId ?? null, `:permission:${request.id}`, "permission", { ...stated, permission: { title: question, subagent: root.subagent ? { id: agent.id, title: root.subagent.title } : null } });
          const opens = await this.forAlert(root);
          // Answered while the brief was being built: its resolve already ran against an unflagged entry, so flagging now would stick.
          if (this.resolved.has(key)) return;
          this.pending.set(key, { on: root.rootId });
          await this.apply([...opens, { agentId: root.rootId, event: { type: "permission", requestId: request.id, detail: root.subagent ? `Subagent asks · ${question}` : question }, brief }]);
        })().catch(() => undefined).finally(resolve);
      }, this.o.graceMs ?? 3_000) });
    });
  }

  async permissionResolved(agent: InboxAgent, requestId: string): Promise<void> {
    const key = `${agent.id}:${requestId}`;
    this.resolved.add(key);
    const pending = this.grace.get(key);
    if (pending) { clearTimeout(pending.timer); this.grace.delete(key); pending.done(); return; }
    // The root now may not be the entry it was recorded on, which only this worker remembers. After a restart the root
    // is the best guess (an agent that holds its own prompt is its own root); reconcilePermissions clears any other.
    const asked = this.pending.get(key);
    const on = asked?.on ?? (await this.root(agent)).rootId;
    if (asked) this.pending.delete(key);
    // Another prompt with the same id is on that entry too: its flag stays until that one is over (reconcilePermissions).
    if ([...this.pending].some(([other, { on: at }]) => at === on && other.slice(other.indexOf(":") + 1) === requestId)) return;
    await this.clearPermissions([{ agentId: on, requestId }]);
  }
  private async clearPermissions(answered: { agentId: string; requestId: string; at?: string }[]): Promise<void> {
    const asked = [...this.pending];
    await this.apply(answered.map(({ agentId, requestId, at }) => ({ agentId, event: { type: "permission_resolved", requestId, ...(at ? { at } : {}) } })));
    const { entries } = await this.store.snapshot();
    // Asked again since: the new prompt is still open.
    const over = answered.filter(({ agentId, requestId }) => !entries[agentId]?.needs?.reasons.some(resolvedBy({ requestId })));
    for (const { agentId, requestId } of over) for (const [key, was] of asked) if (was.on === agentId && key.slice(key.indexOf(":") + 1) === requestId && this.pending.get(key) === was) this.pending.delete(key);
  }

  /**
   * A permission row whose prompt Paseo no longer shows is cleared, for resolves the hook never delivered (a mode change,
   * a provider that answers on its own, a worker restart). Reads only the daemon's agent list, never a timeline, and only
   * when a permission row has been up past the settle time. The list keeps an archived agent until its next full read.
   *
   * | Row's agent             | Who asked     | The row |
   * | archived, or not listed | any           | is left alone, and nobody is asked about |
   * | live                    | known         | holds while one of them may still ask (`stillAsks`) |
   * | live                    | not known (*) | holds while a live agent of its workspace that may report to it shows the prompt, or has unknown prompts |
   * | live                    | both          | holds while either does; unknown prompts of an agent not known to have asked don't count |
   *
   * `stillAsks`: archived or gone, no; else its prompts say, and unknown prompts, no answer, or asked since the list was read are a yes.
   * (*) "import", or a request from before a restart: `pending` is in memory only.
   */
  async reconcilePermissions(): Promise<void> {
    const now = this.now();
    const settle = this.o.permissionSettleMs ?? 30_000;
    const state = await this.store.snapshot();
    const open = Object.entries(state.entries).flatMap(([rootId, e]) => (e.needs?.reasons ?? [])
      .filter(r => r.reason === "permission" && now - Date.parse(r.at) >= settle)
      .map(r => ({ rootId, requestId: r.dedupeKey.replace(/^permission:/, ""), at: r.at })));
    // Every prompt this worker saw asked, of an agent named in its key. A flag cleared another way (the developer's
    // message, a sign-off) leaves its prompt remembered: forgotten here once Paseo no longer shows it.
    const prompts = () => [...this.pending].map(([key, asked]) => ({ key, asked, agentId: key.slice(0, key.indexOf(":")), requestId: key.slice(key.indexOf(":") + 1) }));
    const unflagged = prompts().filter(({ asked, requestId }) => !state.entries[asked.on]?.needs?.reasons.some(r => r.dedupeKey === `permission:${requestId}`));
    if (!open.length && !unflagged.length) return;
    const before = new Set(this.pending.values());
    const agents = await this.o.directory.agents();
    const byId = new Map(agents.map(a => [a.id, a]));
    const rows = open.filter(o => { const a = byId.get(o.rootId); return !!a && !a.archivedAt; });
    // An asker the list lacks (a helper) is asked about itself: once a pass however many prompts it has, and not again
    // within the settle time.
    const askedOf = prompts().filter(p => !byId.has(p.agentId) && cacheAge(now, p.asked.lookedAt ?? -Infinity) >= settle
      && (unflagged.some(u => u.key === p.key) || rows.some(o => o.rootId === p.asked.on && o.requestId === p.requestId)));
    const unlisted = new Map<string, AgentInfo | null | undefined>();
    await eachAtOnce([...new Set(askedOf.map(p => p.agentId))], async id => {
      unlisted.set(id, await withDeadline(this.o.directory.agent(id), this.parentMs, "Paseo didn't answer about an agent's prompt in time").catch(() => undefined));
    });
    for (const { asked } of askedOf) asked.lookedAt = now;
    /** Whether an asker may still show its prompt, wherever it is now. Not asked, no answer, or prompts unknown, is no
     * "answered", and a list from before the prompt says nothing about it. */
    const stillAsks = ({ agentId, requestId, asked }: ReturnType<typeof prompts>[number]) => {
      const a = byId.get(agentId) ?? unlisted.get(agentId);
      return !before.has(asked) || a === undefined || !!a && !a.archivedAt && (a.pendingPermissionIds?.includes(requestId) ?? true);
    };
    // One that is over no longer counts, also while another with its id holds their row. Not one asked again since.
    const forget = (asked: ReturnType<typeof prompts>) => { for (const p of asked) if (this.pending.get(p.key) === p.asked && !stillAsks(p)) this.pending.delete(p.key); };
    forget(unflagged);
    const answered: { agentId: string; requestId: string; at: string }[] = [];
    for (const { rootId, requestId, at } of rows) {
      const askers = prompts().filter(p => p.asked.on === rootId && p.requestId === requestId);
      let held = askers.some(stillAsks);
      // "import" stands for whatever prompt was up when the worker started; it clears once none is.
      // Someone else may have asked under this id before a restart, so an agent that shows it counts beside the known askers.
      const shows = ({ pendingPermissionIds: ids }: AgentInfo) => ids ? requestId === "import" ? ids.length > 0 : ids.includes(requestId) : !askers.length;
      if (!held) await eachAtOnce(agents.filter(a => !a.archivedAt && a.workspaceId === byId.get(rootId)!.workspaceId && shows(a)), async a => { if (await this.mayReportTo(a, rootId)) held = true; });
      if (held) { forget(askers); continue; }
      answered.push({ agentId: rootId, requestId, at });
    }
    if (answered.length) await this.clearPermissions(answered);
  }

  /** Each open prompt (`agent:request`) and the entry it was recorded on: a new object each time it is asked. Request ids
   * can repeat across agents. `lookedAt`: when Paseo was last asked about an asker the list lacks. */
  private pending = new Map<string, { on: string; lookedAt?: number }>();
  /** Root agents with a permission prompt showing, for the Stop-hook nudge to skip (R2). */
  pendingPermissions(): string[] { return [...new Set([...this.pending.values()].map(p => p.on))]; }

  /** Stop pending grace timers when the worker stops. Answers in flight belong to the message queue, which stops itself. */
  stop(): void { this.stopped = true; for (const { timer, done } of this.grace.values()) { clearTimeout(timer); done(); } this.grace.clear(); }
  private stopped = false;

  async closed(agent: InboxAgent): Promise<void> {
    const wasLive = this.live.delete(agent.id);
    if (!wasLive || !await this.on()) return;
    const root = await this.root(agent);
    const detail = root.subagent ? "Subagent closed during a turn" : "Closed during a turn";
    const brief = await this.creator(root.rootId, null, ":closed", "error", { error: { message: detail } });
    await this.apply([...await this.forAlert(root), { agentId: root.rootId, event: { type: "crash", detail }, brief }]);
  }

  /**
   * The reopen event for an archived (gone) row whose agent is live again; nothing for a row that isn't gone. `live`:
   * the caller knows the agent runs (a turn start, its own tool call), else Paseo's snapshot decides. Invariant 111.
   * `outlived`: a turn runs whose start this worker missed, so a failure or pause from before the archive is over.
   */
  private async reopening(agentId: string, live: boolean, outlived = false, purpose?: "parent"): Promise<{ agentId: string; event: InboxEvent; brief?: BriefDecider }[]> {
    if (!(await this.store.snapshot()).entries[agentId]?.goneAt) return [];
    if (!live) {
      // Read after the row: an archive reaches the directory first, then the row.
      const agent = await this.o.directory.agent(agentId, purpose).catch(() => null);
      if (!agent || agent.archivedAt) return [];
    }
    return [{ agentId, event: { type: "reopen" } }, ...(outlived ? [{ agentId, event: { type: "message", from: "automation" } as const, brief: () => ({ type: "turn_start" }) as const }] : [])];
  }

  /** An unarchived agent's archived row reopens. `runs`: it called a tool (needs_you), so a turn of its own runs. */
  async reopen(agentId: string, runs = false): Promise<boolean> {
    const events = await this.reopening(agentId, true, runs);
    await this.apply(events);
    return events.length > 0;
  }

  async archived(agentIds: string[]): Promise<void> {
    const state = await this.store.snapshot();
    agentIds = agentIds.filter(id => state.entries[id]);
    await this.apply(agentIds.map(agentId => ({ agentId, event: { type: "archive" } as const })));
  }

  /**
   * Follow-up's state changed (store.onChanged): an open brief whose questions are now all answered or withdrawn, by
   * any path, resolves here, keeps the answers, and its chat row is re-appended. Cheap: only open briefs with questions.
   */
  async questionsChanged(workspaces: readonly { id: string; questions: Question[] }[]): Promise<void> {
    const snap = await this.store.snapshot();
    const eventFor = (b: Brief | null | undefined) => {
      const w = b?.workspaceId ? workspaces.find(w => w.id === b.workspaceId) : undefined;
      return b && w ? briefQuestionsEvent(b, w.questions) : null;
    };
    // a-mutation-costs-what-it-changes: decide on the frozen snapshot, and draft the inbox only when a brief's questions
    // moved (2026-11-14: half the turns called this, and every call changed nothing).
    const due = Object.entries(snap.entries).filter(([, e]) => e?.brief?.state === "open" && e.brief.questionIds.length && e.brief.workspaceId && eventFor(e.brief));
    if (!due.length) return;
    const appends: Append[] = [];
    await this.store.mutate(state => {
      for (const [agentId] of due) {
        const event = eventFor(state.entries[agentId]?.brief);
        if (event) this.step(state, agentId, event, this.iso(), appends);
      }
    });
    await this.flush(appends);
  }

  async workspaceArchived(workspaceId: string): Promise<void> {
    const agents = await this.o.directory.agents().catch(() => []);
    await this.archived(agents.filter(a => a.workspaceId === workspaceId).map(a => a.id));
  }

  /** Written before Follow-up sends, so the classifier recognises its own messages. */
  async noteDelivery(agentId: string, messageId: string | null, by?: "developer" | `agent:${string}`, /** When they wrote it, for one that waited. */ written?: string): Promise<void> {
    const at = written ?? this.iso();
    // One entry per message: a resend (or the send after the click noted it) keeps the first, which says who sent it.
    if (messageId && (await this.store.snapshot()).ledger.some(l => l.agentId === agentId && l.messageId === messageId)) return;
    await this.store.mutate(state => { state.ledger = keptLedger([...state.ledger, { agentId, messageId, at, ...(by ? { by } : {}) }], this.now()); });
  }

  /** An agent's Follow-up action (agent parity), kept beside the deliveries as `by: "agent:<id>"`. Not a message. */
  async noteAction(by: string, agentId: string, action: string): Promise<void> {
    const at = this.iso();
    await this.store.mutate(state => { state.ledger = keptLedger([...state.ledger, { agentId, messageId: null, at, by, action }], this.now()); });
  }

  /**
   * The developer clicked an option or a move on the brief. Validated against the stored brief (a stale card is refused),
   * then recorded: the ledger notes the message as the developer's (so the classifier clears the flag, #11), the brief
   * collapses, and the answer goes into the outbox, all before this returns. Getting it to the agent runs after
   * (deliverAnswer): Paseo may first have to resume a dormant agent and wait for its run to start, which took 86 s on
   * 2026-11-11, far past the 30 s a plugin RPC gets ("Plugin RPC timed out: follow-up.invoke" for an answer that
   * did arrive). See docs/needs-you.md#answering-a-brief.
   *
   * `answerId` makes it idempotent: the client sends the same one on Retry, so a retry or a double click returns the
   * recorded answer instead of sending it twice. The messageId is derived from it, so Paseo's own receipts also make a
   * resend a no-op.
   */
  async briefAction(agentId: string, input: { briefId: string; decisionId?: string; choice?: string; words?: string; choices?: { decisionId: string; choice: string; words?: string }[]; move?: "retry" | "done"; answerId?: string; images?: ImageRef[]; reply?: string; /** What Follow-up saw of the command, with Done (invariant 1537). */ note?: string }, actor: Actor = DEVELOPER): Promise<Brief> {
    const state = await this.store.snapshot();
    const b = state.entries[agentId]?.brief;
    // The same answer again (Retry after a lost reply, a double click): what was recorded, and delivery resumed if it had failed.
    if (input.answerId && b?.id === input.briefId && b.answerId === input.answerId) {
      const queued = this.queue?.get(briefItemId(agentId, input.answerId));
      if (queued && ["failed", "queued", "uncertain"].includes(queued.state)) { await this.queue!.retry(queued.id); return (await this.store.snapshot()).entries[agentId]?.brief ?? b; }
      return b;
    }
    if (!b || b.id !== input.briefId) throw new Error(STALE_BRIEF.replaced);
    if (b.state !== "open") throw new Error(STALE_BRIEF.answered);
    // one-eligibility-for-needs-you (invariant 300): a pick is checked against the worker's own store when it arrives,
    // so a screen that drew a decision whose question was answered or removed since (or past its bounded history)
    // sends nothing.
    const picked = [input.decisionId, ...(input.choices ?? []).map(c => c.decisionId)].filter((id): id is string => !!id && b.questionIds.includes(id));
    if (picked.length && b.workspaceId && this.o.briefs?.settledQuestions) {
      const settled = await this.o.briefs.settledQuestions(b.workspaceId, picked, true);
      const [id, how] = [...settled][0] ?? [];
      if (id) throw new Error(`${id} was already ${how}, so nothing was sent. Reload to see the card as it is now.`);
    }
    // an-image-alone-is-enough: an image with no words is the answer (or the reply), said in a plain line.
    const pictures = input.images?.length ?? 0;
    // It answers one decision: with several left without words nothing says which, so each is asked for its own.
    const wordless = (input.choices ?? []).filter(p => isOther(p.choice) && !p.words?.trim()).length;
    const said = (choice: string | undefined, words: string | undefined) => choice && isOther(choice) ? wordsOrImages(words, wordless > 1 ? 0 : pictures, "answer") || undefined : words;
    if (input.reply !== undefined) input = { ...input, reply: wordsOrImages(input.reply, pictures, "message") };
    if (input.choices) input = { ...input, choices: input.choices.map(p => ({ ...p, words: said(p.choice, p.words) })) };
    else if (input.choice) input = { ...input, words: said(input.choice, input.words) };
    let text: string; let event: BriefEvent;
    if (input.move === "retry") {
      if (b.kind !== "error") throw new Error("Only a failed turn can be retried from its brief.");
      text = RETRY_TEXT; event = b.full ? { type: "retry", outcome: "Compacting, then continuing" } : { type: "retry" };
    } else if (input.reply !== undefined) {
      // Invariant 280: the card's Reply settles it as "You replied" and sends the words tied to it. A card that asks a
      // stored question takes its words as that question's answer (Something else), so the two never disagree.
      if (b.kind === "done") throw new Error("This card asks nothing to reply to.");
      if (b.questionIds.length) throw new Error(`This card asks ${b.questionIds.join(", ")}: answer it with Something else and your words.`);
      if (!input.reply?.trim()) throw new Error("Write your reply first.");
      text = briefReply(b.ask, input.reply); event = { type: "reply" };
    } else if (input.move === "done") {
      if (b.kind !== "action") throw new Error("Only an Action brief can be marked done. Answer a decision with its options.");
      text = `Done: ${b.ask}${input.note ? `\n${input.note}` : ""}`; event = { type: "done" };
    } else if (input.choices) {
      // A multi-decision card sends every pick in one message; at least one, each a real option of its decision.
      const picks: Record<string, string> = {}; const words: Record<string, string> = {};
      for (const p of input.choices) {
        const d = b.decisions.find(d => d.id === p.decisionId);
        if (!d || !validPick(d, p.choice, p.words)) throw new Error(isOther(p.choice) ? `${OTHER_LABEL} needs your answer in words.` : "Pick one of the options on the card.");
        picks[d.id] = p.choice;
        // a-pick-note-reaches-the-agent: a note rides with a letter as well as with Something else.
        if (p.words?.trim()) words[d.id] = p.words.trim();
      }
      if (!Object.keys(picks).length) throw new Error("Pick at least one option before sending.");
      text = briefAnswers(b.ask, b.decisions, picks, words);
      event = { type: "options", picks: Object.entries(picks).map(([decisionId, choice]) => ({ decisionId, choice, ...(words[decisionId] ? { words: words[decisionId] } : {}) })) };
    } else {
      const d = b.decisions.find(d => d.id === input.decisionId);
      if (!d || !input.choice || !validPick(d, input.choice, input.words)) throw new Error(input.choice && isOther(input.choice) ? `${OTHER_LABEL} needs your answer in words.` : "Pick one of the options on the card.");
      const o = d.options.find(o => o.letter === input.choice);
      text = briefAnswer(d.id, d.question, input.choice, o?.label ?? "", input.words);
      event = { type: "option", decisionId: d.id, choice: input.choice, ...(input.words?.trim() ? { words: input.words.trim() } : {}) };
    }
    const answerId = input.answerId ?? randomUUID();
    const messageId = stableMessageId(`brief:${agentId}:${b.id}:${answerId}`);
    // The developer's click counts as their message (F6); another agent's brief_action is that agent's, never theirs.
    const byline = onBehalfLine(actor);
    if (byline) text = `${text}\n${byline}`;
    // The click is the developer's (or that agent's) message from now on, whatever the send's timing.
    await this.noteDelivery(agentId, messageId, ledgerBy(actor));
    const appends: Append[] = [];
    const at = this.iso();
    // Compact and continue: nothing is sent as the answer; server/full-conversations.ts sends /compact and what was refused.
    const compacts = input.move === "retry" && b.full?.canCompact && this.o.full ? b.mono ?? "" : null;
    const result = await this.store.mutate(s => {
      const current = s.entries[agentId]?.brief;
      // Another answer won the race between the check above and this write: refuse rather than send both.
      if (current?.id !== b.id || current.state !== "open") throw new Error(STALE_BRIEF.answered);
      this.step(s, agentId, event, at, appends);
      if (compacts !== null) { const e = s.entries[agentId]!; e.compacting = { card: b.id, by: "follow-up", turnId: b.turnId, at, message: compacts, held: null }; e.needs = withoutRunState(e.needs); if (!e.needs) e.snooze = null; e.seq++; }
      const brief = s.entries[agentId]?.brief;
      if (brief?.id === b.id) {
        brief.answerId = answerId;
        if (input.images?.length) brief.answerImages = input.images;
        if (compacts === null) brief.delivery = { state: "sending", error: null };
        if (brief.state !== "open") {
          brief.answeredBy = ledgerBy(actor);
          if (actor.kind === "agent") brief.answeredByTitle = actor.title;
          if (actor.kind === "agent" && brief.outcome) brief.outcome = brief.outcome.replace(/^You /, `${actor.title ?? "Another agent"} `);
        }
        for (const a of appends) if (a.brief.id === b.id) Object.assign(a.brief, { answeredBy: brief.answeredBy, answeredByTitle: brief.answeredByTitle, outcome: brief.outcome, answerId, delivery: brief.delivery, ...(brief.answerImages ? { answerImages: brief.answerImages } : {}) });
      }
      return s.entries[agentId]?.brief ?? b;
    });
    if (compacts !== null) { this.after(() => this.flush(appends)); this.after(() => this.o.full!.look()); return result; }
    // Recorded: the message goes through the queue (server/message-queue.ts), saved before it is sent. The timeline row
    // runs after the reply.
    const by = ledgerBy(actor);
    if (this.queue) {
      // The reply path calls no Paseo: the workspace comes from the inbox's cached directory (the partition only groups sends).
      const key = this.cache?.agents.find(a => a.id === agentId)?.workspaceId ?? `agent:${agentId}`;
      this.queue.enqueue({ id: briefItemId(agentId, answerId), kind: "brief", key, ref: { agentId, briefId: b.id, answerId }, messageId, text, by, ...(input.images?.length ? { images: input.images } : {}), priority: "now", state: "queued" });
    }
    this.after(() => this.flush(appends));
    return result;
  }

  /** Open asks of this workspace that show this command (invariant 1537). */
  async commandBriefs(workspaceId: string, command: string): Promise<{ agentId: string; brief: Brief }[]> {
    return Object.entries((await this.store.snapshot()).entries).flatMap(([agentId, e]) => e.brief?.state === "open" && e.brief.command === command && e.brief.workspaceId === workspaceId ? [{ agentId, brief: e.brief }] : []);
  }
  /** Its command is running from the card (`running`), or how it ended (`ran`): one takes the other's place. */
  async commandIs(agentId: string, briefId: string, now: Pick<Brief, "ran" | "running">): Promise<void> {
    await this.store.mutate(s => { const b = s.entries[agentId]?.brief; if (b?.id === briefId && b.state === "open") { b.ran = now.ran; b.running = now.running; } });
  }
  /** No brief says this terminal's command runs any more, whatever became of the brief (`running-means-heard`). */
  async notRunning(terminal: string): Promise<boolean> {
    const has = (b: Brief | null | undefined) => b?.running?.terminal === terminal;
    if (!Object.values((await this.store.snapshot()).entries).some(e => has(e.brief))) return false;
    await this.store.mutate(s => { for (const e of Object.values(s.entries)) if (has(e.brief)) delete e.brief!.running; }); return true;
  }

  /** Background work after an RPC replied; failures are kept on the record, never thrown at nobody. Tests await `idle()`. */
  private running = new Set<Promise<unknown>>();
  private after(work: () => Promise<unknown>): void {
    if (this.stopped) return;
    const p = work().catch(error => console.warn(`[follow-up] background inbox work failed: ${error instanceof Error ? error.message : String(error)}`)).finally(() => this.running.delete(p));
    this.running.add(p);
  }
  async idle(): Promise<void> { while (this.running.size) await Promise.allSettled([...this.running]); await this.queue?.idle(); while (this.running.size) await Promise.allSettled([...this.running]); }

  /** The queue that carries brief answers; the worker attaches it. */
  private queue: MessageQueue | null = null;
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("brief", { resolve: item => this.resolveBrief(item), project: item => this.projectBrief(item) });
  }
  private async resolveBrief(item: QueueItem): Promise<Resolution> {
    const agent = await this.o.directory.agent(item.ref.agentId!).catch(() => undefined);
    if (agent === undefined) return { defer: "Paseo unreachable" };
    if (!agent || agent.archivedAt) return { cancel: "The agent was archived, so the answer wasn't sent." };
    return { target: { workspaceId: null, recipients: [item.ref.agentId!] } };
  }
  /** The card's mirror of its queue item: null once sent, else the queue's state; the chat row is updated after it. */
  private async projectBrief(item: QueueItem): Promise<void> {
    const { agentId, briefId, answerId } = item.ref as { agentId: string; briefId: string; answerId: string };
    const state = deliveryOf(item);
    const next = state === "sent" ? null : { state, error: item.reason, ...(item.nextAt ? { nextAt: item.nextAt } : {}) };
    const before = (await this.store.snapshot()).entries[agentId]?.brief;
    if (before?.id !== briefId || before.answerId !== answerId || JSON.stringify(before.delivery ?? null) === JSON.stringify(next)) return;
    await this.store.mutate(s => {
      const own = s.entries[agentId]?.brief;
      if (own?.id === briefId && own.answerId === answerId) own.delivery = next;
    });
    const brief = (await this.store.snapshot()).entries[agentId]?.brief;
    // The chat card's update reaches Paseo (BriefTimeline reads the agent, then appends): it runs after, so a queue
    // projection never holds an RPC's reply (a-message-is-saved-before-sent-and-arrives-once; Try now waited 10 s).
    const sink = this.o.briefs?.sink;
    if (brief?.id === briefId && sink) this.after(() => sink(agentId, brief));
  }
  /**
   * Once, on the upgrade from 2.0's per-answer outbox: its entries move into queue.json (a sending one is `uncertain`,
   * so its chat is read before it goes again), and the outbox empties only after queue.json holds them.
   */
  async adoptOutbox(): Promise<void> {
    if (!this.queue) return;
    const outbox = (await this.store.snapshot()).outbox;
    if (this.queue.migrated("inbox-outbox-v1") && !outbox.length) return;
    const now = this.iso();
    const keyOf = async (agentId: string) => (await this.o.directory.agent(agentId).catch(() => null))?.workspaceId ?? `agent:${agentId}`;
    const inputs: QueueItemInput[] = [];
    for (const o of outbox) inputs.push({ id: briefItemId(o.agentId, o.answerId), kind: "brief", key: await keyOf(o.agentId), ref: { agentId: o.agentId, briefId: o.briefId, answerId: o.answerId },
      messageId: o.messageId, text: o.text, priority: "now", state: o.state === "failed" ? "failed" : "uncertain", reason: o.error, nextAt: o.state === "failed" ? null : now,
      envelope: { messageId: o.messageId, to: o.agentId, at: o.at }, createdAt: o.at });
    await this.queue.adopt("inbox-outbox-v1", inputs);
    if (outbox.length) await this.store.mutate(s => { s.outbox = []; });
  }

  /** #7: Session Guard pauses that need a decision flag; waiting ones show on the Running row. */
  async observeGuard(): Promise<void> {
    const pauses = await this.o.guard().catch(() => null);
    this.waiting = new Map((pauses ?? []).filter(p => p.phase === "waiting" && p.anchorResetsAt).map(p => [p.agentId, p.anchorResetsAt!]));
    if (!pauses || !await this.on()) return;
    // Flagged once, on whichever entry was its root then: a parent that resolves later never raises it again.
    const flagged = Object.values((await this.store.snapshot()).entries);
    for (const p of pauses.filter(p => p.phase === "attention" && !p.dismissed && !flagged.some(e => e.seenKeys.includes(`paused:${p.id}`)))) {
      const root = await this.root((await this.o.directory.agent(p.agentId).catch(() => null)) ?? { id: p.agentId, workspaceId: null });
      const brief = await this.creator(root.rootId, p.turnId ?? null, `:paused:${p.id}`, "paused", { paused: pauseSource(p) });
      await this.apply([...await this.forAlert(root), { agentId: root.rootId, event: { type: "paused", pauseId: p.id, detail: one(p.note ?? "Paused at the usage limit") }, brief }]);
    }
  }

  /** `pr-linked-asks-expire`: an agent's open Review or Action whose linked PRs have all merged or closed stops asking. */
  private prAskExpiry(follow: FollowState, entries: Readonly<Record<string, Entry>>): { agentId: string; event: InboxEvent }[] {
    const open = Object.values(entries).filter(e => e.brief?.state === "open" && e.brief.source === "agent");
    if (!open.length) return [];
    const ended = endedPrs(follow.workspaces);
    // A workspace's PRs by number, for an ask that names them only in words; a number two repositories share is left out.
    const refs = new Map<string, Map<number, string>>();
    for (const w of follow.workspaces) {
      const m = new Map<number, string>(); const twice = new Set<number>();
      for (const p of w.prs) { if (m.has(p.number) && m.get(p.number) !== p.key) twice.add(p.number); m.set(p.number, p.key); }
      for (const n of twice) m.delete(n);
      refs.set(w.id, m);
    }
    return open.flatMap(({ agentId, brief }) => askExpired(brief!, ended, brief!.workspaceId ? refs.get(brief!.workspaceId) : undefined) ? [{ agentId, event: { type: "ask_ended" as const, briefId: brief!.id } }] : []);
  }

  /** #8-#10 from Follow-up's own PR observations. The first pass only primes dedupe keys. */
  /** Main agents whose workspace has a working or waiting task: their declared wait (liveFlag `waiting`). */
  private waitingMains = new Set<string>();
  async observeFollowUp(follow: FollowState): Promise<void> {
    this.waitingMains = new Set(follow.workspaces.filter(w => w.enable_tracking && !w.archived && w.mainAgentId && followUpObligations(w).some(o => o.status === "working" || o.status === "waiting")).map(w => w.mainAgentId!));
    const settings = await this.o.enabled().catch(() => ({ enable_inbox: true, enable_inbox_pr_closed: true }));
    if (!settings.enable_inbox) return;
    const events = followUpEvents(follow, settings.enable_inbox_pr_closed);
    const state = await this.store.snapshot();
    if (!state.importedAt) return;
    if (!state.primedAt || !state.notifiedAt) {
      // Existing red CI and open threads predate the inbox: remember them without flagging. The same once on the upgrade
      // off the 200-key ring (a-pr-flag-fires-once-per-transition): the ring had evicted old merges, so every ended or
      // flagged PR is recorded in `notified` first, and nothing it already knows re-flags.
      await this.store.mutate(s => {
        const keys = new Map<string, string[]>();
        for (const { agentId, event } of events) if ("dedupeKey" in event) keys.set(agentId, [...keys.get(agentId) ?? [], event.dedupeKey]);
        for (const [agentId, e] of Object.entries(s.entries)) s.entries[agentId] = markNotified(e, e.seenKeys);
        for (const [agentId, list] of keys) s.entries[agentId] = markNotified(s.entries[agentId] ?? newEntry(agentId), list);
        // The ring keeps only what isn't about a PR (Session Guard pauses).
        for (const [agentId, e] of Object.entries(s.entries)) s.entries[agentId] = { ...e, seenKeys: e.seenKeys.filter(k => !prNotice(k)) };
        const at = this.iso(); s.primedAt ??= at; s.notifiedAt = at;
      });
      await this.apply(this.prAskExpiry(follow, (await this.store.snapshot()).entries));
      return;
    }
    // An event whose state the entry already notified changes nothing (reduce dedupes it), and every tick re-derives the
    // same facts for ~400 PRs: drop those before apply, so a quiet tick neither copies the inbox nor builds briefs.
    const unseen = events.filter(({ agentId, event }) => !("dedupeKey" in event) || !notifiedBefore(state.entries[agentId], event.dedupeKey));
    await this.apply(await Promise.all(unseen.map(async ({ agentId, event }) => ({ agentId, event, brief: await this.prBrief(agentId, event) }))));
    // A PR's record lives while some workspace tracks it: prune the rest (only when something goes).
    const tracked = new Set(follow.workspaces.flatMap(w => w.prs.map(p => p.key)));
    const before = (await this.store.snapshot()).entries;
    // Only the entries that lose something are read (a-mutation-copies-only-what-it-changes: reading one copies it).
    const pruned = Object.keys(before).filter(id => pruneNotified(before[id]!, tracked) !== before[id]);
    if (pruned.length) await this.store.mutate(s => { for (const id of pruned) if (s.entries[id]) s.entries[id] = pruneNotified(s.entries[id], tracked); });
    // Then withdraw the flags (and Follow-up's PR cards) whose fact ended since: merged, fixed, reviewed, or the agent is on it.
    const { entries } = await this.store.snapshot();
    const live = liveFacts(follow, events, Object.values(entries).filter(e => e.needs?.reasons.some(r => FACT_REASONS.includes(r.reason))).map(e => e.agentId));
    const standing = standingFacts(events);
    const holders = new Map<string, Set<string>>();
    for (const w of follow.workspaces) if (w.enable_tracking && !w.archived) for (const pr of w.prs) { const id = pr.registeredAgentId ?? w.mainAgentId; if (id) (holders.get(id) ?? holders.set(id, new Set()).get(id)!).add(pr.key); }
    const unfollowed = unfollowedPrs(follow, live);
    const asked = reviewersAskedOn(follow.workspaces);
    const away = (agentId: string) => new Set([...unfollowed.get(agentId) ?? [], ...Object.keys(entries[agentId]?.notified ?? {}).filter(pr => !holders.get(agentId)?.has(pr))]);
    // Only the open reviewers card's own PR rides on the event, never every request on record.
    const requestedFor = (agentId: string) => { const b = entries[agentId]?.brief; return b?.state === "open" && b.kind === "reviewers" ? b.moves.flatMap(m => m.kind === "add_reviewers" && m.prKey && asked.has(m.prKey) ? [m.prKey] : []) : []; };
    const stale = [...live].filter((pair): pair is [string, Reason[]] => {
      const [agentId, facts] = pair; const e = entries[agentId];
      if (!facts || !e) return false;
      const still = standing.get(agentId) ?? [];
      const card = e.brief?.state === "open" && e.brief.source === "followup" ? e.brief : null;
      return !!e.needs?.reasons.some(r => standingFlag(r, still, e.notified) !== r) || doneOutlived(e.notified, still, away(agentId)) || !!card && endedCardKinds(card, facts, still).includes(card.kind === "reviewers" ? "reviewers" : "review");
    });
    await this.apply([
      ...stale.map(([agentId, facts]) => {
        const requested = requestedFor(agentId); const off = [...away(agentId)];
        return { agentId, event: { type: "facts_live" as const, live: facts, still: standing.get(agentId) ?? [], ...(requested.length ? { requested } : {}), ...(off.length ? { unfollowed: off } : {}) } };
      }),
      ...this.prAskExpiry(follow, entries),
    ]);
  }

  /** CI red or review threads on an idle agent (#8-9): refresh the open brief's facts, or make an S5 brief. */
  private async prBrief(agentId: string, event: InboxEvent): Promise<BriefDecider | undefined> {
    if (!this.o.briefs || (event.type !== "ci" && event.type !== "review" && event.type !== "reviewers")) return undefined;
    const reason = event.type;
    // The detail already reads as a sentence ("1 review thread to fix on #87"); CI's is a list of checks.
    const pr = await this.o.briefs.pr(agentId, reason === "ci" ? `Checks failed on ${event.detail}` : reason === "review" ? event.detail : null).catch(() => null);
    if (!pr && reason !== "reviewers") return undefined;
    const sources: BriefSources = event.type === "reviewers" ? { pr, reviewers: { prKey: event.prKey, repo: repoOfKey(event.prKey), number: Number(event.detail.slice(1)), url: event.url, names: event.names } } : { pr };
    const create = await this.creator(agentId, null, `:${reason}:${event.dedupeKey.replace(/[^\w#:,.-]/g, "")}`, reason, sources);
    return (prev, next, at) => {
      if (!next.needs?.reasons.some(r => r.reason === reason && r.at === at)) return null;
      const open = next.brief?.state === "open" ? next.brief : null;
      // Reviewers replace only a card that asks nothing (a plain finish); an agent's own ask stays on top.
      if (event.type === "reviewers") return !open || open.kind === "unknown" || open.kind === "done" ? create(prev, next, at) : null;
      // Only a card about this PR takes its new state; one about something else keeps what it has (briefStep checks).
      return open ? (pr ? { type: "facts", prKey: pr.key, facts: pr.facts } : null) : create(prev, next, at);
    };
  }

  /** Snooze expiry, undo expiry and the 7-day keep for archived agents. Records liveness for #20. */
  async tick(): Promise<void> {
    const at = this.iso(); const now = this.now();
    // Most ticks change nothing but lastSeen: decide on the frozen snapshot, and copy the inbox only when an entry expires,
    // a snooze or undo runs, or the batch undo ends.
    const seen = await this.store.snapshot();
    const moves = (e: Entry) => { try { return JSON.stringify(reduce(e, { type: "tick" }, at)) !== JSON.stringify(e); } catch { return true; } };
    const due = !!seen.batchUndo && Date.parse(seen.batchUndo.expires) < now || Object.values(seen.entries).some(e => expired(e, now) || (e.snooze || e.undo) && moves(e));
    if (!due) return this.store.touchLastSeen(at);
    await this.store.mutate(state => {
      for (const [id, e] of Object.entries(state.entries)) {
        if (expired(e, now)) { delete state.entries[id]; continue; }
        if (e.snooze || e.undo) state.entries[id] = reduce(e, { type: "tick" }, at);
      }
      if (state.batchUndo && Date.parse(state.batchUndo.expires) < now) state.batchUndo = null;
      state.lastSeen = at;
    });
  }

  /**
   * The card for a turn that ended while Follow-up was offline, from what is still known. Read before start()'s
   * write, so the flag and its card land together. Null when every question the ask links is settled already, or when
   * its record can't make a card: one bad record never stops the start.
   */
  private async startupCard(agentId: string, stated: TurnSources, at: string): Promise<StartupCard | null> {
    try {
      const content = pickBrief(stated);
      // The card's links to its questions, as `creator` gives them: an answer on either side settles the other.
      const workspaceId = await this.o.briefs?.workspaceId?.(agentId).catch(() => null) ?? null;
      const questionIds = content.source === "agent" ? stated.questionIds ?? [] : [];
      if (workspaceId && questionIds.length) {
        const settled = await this.o.briefs?.settledQuestions?.(workspaceId, questionIds).catch(() => null);
        if (settled && questionIds.every(id => settled.has(id))) return null;
      }
      const card: StartupCard = { type: "create", id: "brief:offline", turnId: null, content, flagged: true, seq: 0, questionIds, workspaceId };
      briefStep(null, card, at);
      return card;
    } catch { return null; }
  }

  /** D4 on the very first start; afterwards, #20 for turns that ended while the worker was down. */
  async start(): Promise<void> {
    if (!await this.on()) return;
    const agents = await this.o.directory.agents();
    // §2.5: archived agents are gone and closed ones without a flag stay hidden, so neither is imported.
    const open = agents.filter(a => !a.archivedAt && a.status !== "closed");
    const found = new Map<string, Root>();
    await eachAtOnce(open, async agent => { found.set(agent.id, await this.root(agent)); });
    const roots = open.map(agent => ({ agent, root: found.get(agent.id)! })).filter(({ agent, root }) => !root.subagent && root.rootId === agent.id);
    const now = this.now();
    const at = this.iso();
    const cards = new Map<string, StartupCard>();
    // A delegated agent's finish is quiet, but what it asked in a turn that ended while the worker was down is not.
    const asks = new Set<string>();
    const before = await this.store.snapshot();
    if (this.o.briefs) for (const { agent, root } of roots) {
      const ended = agent.requiresAttention && agent.attentionReason === "finished" ? agent.attentionTimestamp : null;
      if (!ended) continue;
      if (!root.delegated) {
        // The first run makes no card for the developer's own agents. The write below decides again on the live state.
        const card = before.importedAt && before.lastSeen && ended > before.lastSeen ? await this.startupCard(agent.id, await this.sources(agent.id, null, null), at) : null;
        if (card) cards.set(agent.id, card);
        continue;
      }
      const stated = await this.sources(agent.id, await this.previousBriefAt(agent.id) ?? 0, null, Date.parse(ended));
      const card = stated.agent && stated.agent.kind !== "done" ? await this.startupCard(agent.id, stated, at) : null;
      if (card) { asks.add(agent.id); cards.set(agent.id, card); }
    }
    const appends: Append[] = [];
    await this.store.mutate(state => {
      const addCard = (agentId: string) => {
        const card = cards.get(agentId); const e = state.entries[agentId];
        if (card && e?.needs) this.step(state, agentId, { ...card, id: `brief:offline:${e.lastEventAt ?? at}`, seq: e.seq }, at, appends);
      };
      if (!state.importedAt) {
        const unsorted: string[] = [];
        for (const { agent, root } of roots) {
          const idle = !["running", "initializing"].includes(agent.status);
          const reason = agent.requiresAttention ? agent.attentionReason : null;
          const last = lastActivity(agent);
          // The flag dates from the agent's last activity, so ages and D9 ordering mean something.
          const since = last && last < at ? last : at;
          const e = state.entries[agent.id] ?? newEntry(agent.id);
          if (reason === "permission") state.entries[agent.id] = reduce(e, { type: "permission", requestId: "import", detail: "Waiting for your answer" }, since);
          else if (reason === "error") state.entries[agent.id] = reduce(e, { type: "crash", detail: "Errored before Follow-up started" }, since);
          else if (agent.requiresAttention && !(root.delegated && reason === "finished" && !asks.has(agent.id))) {
            state.entries[agent.id] = reduce(e, { type: "reconcile", detail: IMPORT_UNREAD }, since);
            // Without its card, a delegated agent's ask reads as a quiet finish and Home leaves it out.
            if (asks.has(agent.id)) addCard(agent.id);
          }
          else if (idle && !root.delegated && recent(last, now) && unanswered(agent, last)) state.entries[agent.id] = reduce(e, { type: "reconcile", detail: IMPORT_UNANSWERED }, since);
          else if (idle && !root.delegated) unsorted.push(agent.id);
        }
        state.importedAt = at;
        state.unsorted = unsorted.length ? unsorted : null;
        state.revision = REVISION;
      } else {
        if (state.revision < REVISION) migrateFirstRun(state, new Map(agents.map(a => [a.id, a])), now);
        // A failed-turn card an older version made of a stopped prompt never reported a failure: it and its flag go.
        for (const [id, e] of Object.entries(state.entries)) {
          if (!e.brief || !reportsStoppedPrompt(e.brief)) continue;
          const needs = e.brief.state === "open" ? withoutRunState(e.needs) : e.needs;
          state.entries[id] = { ...e, brief: null, needs, snooze: needs ? e.snooze : null, seq: e.seq + 1 };
        }
        // A failure or pause from before a restart is history for an agent that is running now (RUN_STATE_REASONS);
        // a 0.16 host resumes the turns a restart cut off, 0.15 leaves them stopped, so those flags stay.
        for (const { agent } of roots) {
          const e = state.entries[agent.id];
          if (!e?.needs || !["running", "initializing"].includes(agent.status)) continue;
          const needs = withoutRunState(e.needs);
          if (needs !== e.needs) state.entries[agent.id] = { ...e, needs, snooze: needs ? e.snooze : null, seq: e.seq + 1 };
        }
        if (state.lastSeen) for (const { agent, root } of roots) {
          const e = state.entries[agent.id];
          // A finish missed while the worker was down is one Paseo itself marked unread after lastSeen.
          // Paseo's updatedAt can't tell: the daemon bumps it in bulk (restarts, migrations).
          const last = agent.requiresAttention && agent.attentionReason === "finished" ? agent.attentionTimestamp ?? null : null;
          const finishedAfter = !!last && last > state.lastSeen && last > (e?.lastEventAt ?? "");
          if (last && finishedAfter && agent.status === "idle" && (!root.delegated || asks.has(agent.id)) && !e?.goneAt) { state.entries[agent.id] = reduce(e ?? newEntry(agent.id), { type: "reconcile", detail: OFFLINE_FINISH }, last); addCard(agent.id); }
        }
      }
      state.lastSeen = at;
    });
    await this.flush(appends);
  }

  async act(input: InboxAction, actor: Actor = DEVELOPER): Promise<{ results: { agentId: string; ok: boolean; cameBack: boolean }[] }> {
    // An agent's inbox_act is recorded against every row it touched as that agent (agent parity), never the developer.
    if (actor.kind === "agent") for (const id of input.agentIds ?? []) await this.noteAction(ledgerBy(actor), id, input.action).catch(() => undefined);
    const at = this.iso(); const now = this.now();
    const results: { agentId: string; ok: boolean; cameBack: boolean }[] = [];
    const cleared: string[] = [];
    const appends: Append[] = [];
    await this.store.mutate(state => {
      const each = (event: (id: string) => InboxEvent) => {
        for (const agentId of input.agentIds ?? []) {
          const prev = peek(state.entries[agentId]) ?? newEntry(agentId);
          const ev = event(agentId);
          try { state.entries[agentId] = reduce(prev, ev, at); results.push({ agentId, ok: true, cameBack: false }); }
          catch (error) { if (!(error instanceof StaleSignOff)) throw error; results.push({ agentId, ok: false, cameBack: true }); continue; }
          const step = autoBrief(ev, prev);
          if (step) this.step(state, agentId, step, at, appends);
        }
      };
      switch (input.action) {
        case "sign_off": {
          const before = Object.fromEntries((input.agentIds ?? []).map(id => [id, state.entries[id]]));
          each(id => ({ type: "sign_off", ...(input.seqs?.[id] !== undefined ? { seq: input.seqs[id] } : {}), ...(input.muteTurn ? { muteTurn: true } : {}), ...(input.dismissed ? { dismissed: true } : {}) }));
          const done = results.filter(r => r.ok).map(r => r.agentId);
          cleared.push(...done); state.signOffs += done.length;
          if (done.length > 1) state.batchUndo = { at, expires: new Date(now + DAY).toISOString(), unsorted: null, entries: done.map(id => ({ agentId: id, seq: state.entries[id].seq, prev: before[id]?.needs ?? null, prevSnooze: before[id]?.snooze ?? null })) };
          break;
        }
        case "undo": each(() => ({ type: "undo" })); break;
        case "snooze": each(() => ({ type: "snooze", until: input.until ?? "next-event" })); break;
        case "unsnooze": each(() => ({ type: "unsnooze" })); break;
        case "mute_turn": each(id => ({ type: "sign_off", ...(input.seqs?.[id] !== undefined ? { seq: input.seqs[id] } : {}), muteTurn: true })); cleared.push(...results.filter(r => r.ok).map(r => r.agentId)); break;
        case "set_finish_flags": each(() => ({ type: "set_finish_flags", value: input.value ?? true })); break;
        case "unsorted_flag": {
          each(() => ({ type: "reconcile", detail: "Moved from Unsorted" }));
          state.unsorted = state.unsorted?.filter(id => !input.agentIds?.includes(id)) ?? null;
          if (!state.unsorted?.length) state.unsorted = null;
          break;
        }
        case "unsorted_sign_off": {
          // One confirmed batch; a single Undo restores the whole list for 24 h.
          const removed = input.agentIds ?? state.unsorted ?? [];
          state.batchUndo = { at, expires: new Date(now + DAY).toISOString(), unsorted: state.unsorted, entries: [] };
          state.unsorted = state.unsorted?.filter(id => !removed.includes(id)) ?? null;
          if (!state.unsorted?.length) state.unsorted = null;
          state.signOffs += removed.length;
          results.push(...removed.map(agentId => ({ agentId, ok: true, cameBack: false })));
          break;
        }
        case "batch_undo": {
          const batch = state.batchUndo;
          if (!batch || Date.parse(batch.expires) < now) break;
          for (const b of batch.entries) {
            const e = state.entries[b.agentId];
            if (e && !e.needs) { state.entries[b.agentId] = { ...e, needs: b.prev, notified: notDone(e.notified, b.prev), snooze: b.prevSnooze, undo: null, signedOffAt: null, seq: e.seq + 1 }; this.step(state, b.agentId, { type: "undo" }, at, appends); }
            results.push({ agentId: b.agentId, ok: true, cameBack: false });
          }
          if (batch.unsorted) state.unsorted = batch.unsorted;
          state.batchUndo = null;
          break;
        }
      }
    });
    // After the reply (tests/rpc-ack.test.ts): the rows moved in our store above. The chat cards follow, and (D8, one
    // way) signing off clears Paseo's own unread dot, when the daemon answers.
    this.after(async () => {
      await this.flush(appends);
      if (cleared.length) await withDeadline(this.o.directory.clearAttention(cleared), DIRECTORY_MS, "Paseo didn't clear the unread dot in time").catch(() => undefined);
    });
    return { results };
  }

  /**
   * record_answer with id "card" (invariant 280): the agent says the developer's chat message answered its own open
   * card, so the card reads "You replied" (the developer's words; the agent only recorded them). Nothing is sent: the
   * agent already has the message. A card that asks stored questions is answered through them (record_answer Qn).
   */
  async recordReply(agentId: string): Promise<Brief> {
    const b = (await this.store.snapshot()).entries[agentId]?.brief;
    if (!b || !cardHoldsRow(b)) throw new Error("You have no open card to record an answer on. record_answer with id \"card\" settles your own open needs_you card after the developer answered it in chat.");
    if (b.questionIds.length) throw new Error(`Your card asks ${b.questionIds.join(", ")}: call record_answer with that question's id instead.`);
    const appends: Append[] = [];
    const at = this.iso();
    await this.store.mutate(s => {
      this.step(s, agentId, { type: "reply" }, at, appends);
      const brief = s.entries[agentId]?.brief;
      if (brief?.id === b.id && brief.state !== "open") { brief.answeredBy = "developer"; for (const a of appends) if (a.brief.id === b.id) a.brief.answeredBy = "developer"; }
    });
    await this.flush(appends);
    await this.o.briefs?.replied?.(agentId, []).catch(() => undefined);
    return (await this.store.snapshot()).entries[agentId]?.brief ?? b;
  }

  /**
   * withdraw_question with id "card" (an-ask-can-be-taken-back): the agent's own open card asks for something that is
   * done or no longer matters. A card that asks stored questions closes through them, as with recordReply.
   */
  async withdrawCard(agentId: string, reason: string): Promise<Brief> {
    const b = (await this.store.snapshot()).entries[agentId]?.brief;
    if (!b || !cardHoldsRow(b)) throw new Error("You have no open card to withdraw. withdraw_question with id \"card\" takes back your own open needs_you card.");
    if (b.questionIds.length) throw new Error(`Your card asks ${b.questionIds.join(", ")}: call withdraw_question with that question's id instead.`);
    await this.apply([{ agentId, event: { type: "ask_ended", briefId: b.id, withdrawn: clipText(reason.replace(/\s+/g, " ").trim(), 200) } }]);
    await this.o.briefs?.replied?.(agentId, []).catch(() => undefined);
    return (await this.store.snapshot()).entries[agentId]?.brief ?? b;
  }
  /** The agent's own card that still asks while it says nothing is needed: one without stored questions, which a finish never closes (F7). */
  async standingCard(agentId: string): Promise<Brief | null> {
    const e = (await this.store.snapshot()).entries[agentId], b = e?.brief;
    return b && e.needs && b.source === "agent" && !b.questionIds.length && cardHoldsRow(b) ? b : null;
  }

  /**
   * One-time repair (1.4.0-beta.25, again in 2.7 for invariant 280): an agent's current card that a non-developer turn,
   * or any message ("You replied"), collapsed while its questions are still open comes back open, in the inbox and in
   * the chat (the timeline item is re-appended with the same id).
   * Only cards collapsed in the last week; `openQuestions` says which of an agent's linked questions are open.
   */
  async reopenCollapsed(openQuestions: (agentId: string, ids: string[]) => Promise<ReadonlySet<string>>): Promise<string[]> {
    const state = await this.store.snapshot();
    const due: string[] = [];
    for (const [agentId, e] of Object.entries(state.entries)) {
      const b = e?.brief;
      if (!b || b.state === "open" || !b.questionIds.length || !b.outcomeAt || this.now() - Date.parse(b.outcomeAt) > 7 * 86_400_000) continue;
      if (shouldReopen(b, await openQuestions(agentId, b.questionIds).catch(() => new Set<string>()))) due.push(agentId);
    }
    const appends: Append[] = [];
    if (due.length) await this.store.mutate(s => {
      for (const agentId of due) {
        const b = s.entries[agentId]?.brief;
        if (!b || b.state === "open") continue;
        const { beside: _closed, ...was } = b;
        const reopened: Brief = { ...was, state: "open", outcome: null, outcomeAt: null };
        s.entries[agentId]!.brief = reopened; appends.push({ agentId, brief: reopened });
      }
    });
    await this.flush(appends);
    return appends.map(a => a.agentId);
  }

  /**
   * One-time repair (invariant 302, a-pointer-ask-is-its-question): an open brief stored before the fold, whose ask only
   * points at open questions, becomes the questions it points at (`foldPointerBrief`), in the inbox and in the chat
   * (the timeline item is re-appended with the same id). `questionsOf` gives the questions of the brief's workspace.
   * Decided on the frozen snapshot; nothing is drafted when no brief is a pointer.
   */
  async foldPointers(questionsOf: (agentId: string, workspaceId: string | null) => readonly Question[] | undefined): Promise<string[]> {
    const snap = await this.store.snapshot();
    const fold = (agentId: string, b: Brief | null | undefined) => { const qs = b ? questionsOf(agentId, b.workspaceId ?? null) : undefined; return b && qs ? foldPointerBrief(wholeBrief(b), qs) : null; };
    const due = Object.entries(snap.entries).filter(([agentId, e]) => fold(agentId, e?.brief));
    if (!due.length) return [];
    const appends: Append[] = [];
    await this.store.mutate(s => {
      for (const [agentId] of due) {
        const folded = fold(agentId, s.entries[agentId]?.brief);
        if (folded) { s.entries[agentId]!.brief = folded; appends.push({ agentId, brief: folded }); }
      }
    });
    await this.flush(appends);
    return appends.map(a => a.agentId);
  }

  /**
   * Dismiss an agent's turn-end brief (dismissing-anything-in-needs-you-sends-the-agent-nothing): a sign-off that sends
   * the agent nothing and remembers the ask, so a needs_you restating it isn't flagged again (`dismissedAsk`). Undo
   * brings the row and its card back. An agent can't dismiss its own brief.
   */
  async dismiss(agentId: string, undo: boolean, actor: Actor = DEVELOPER): Promise<{ name: string }> {
    if (actor.kind === "agent" && actor.agentId === agentId) throw new Error("This is your own brief: it is the developer's to dismiss. dismiss_item dismisses another agent's brief for the developer.");
    const e = (await this.store.snapshot()).entries[agentId];
    if (undo) {
      if (!e?.dismissedAsk || e.undo?.kind !== "sign_off") throw new Error("This agent's ask isn't dismissed, so there is nothing to undo.");
      await this.act({ action: "undo", agentIds: [agentId] }, actor);
      return { name: "the agent's ask" };
    }
    if (!e?.needs) throw new Error("This agent's ask is already gone from Needs you.");
    await this.act({ action: "sign_off", agentIds: [agentId], dismissed: true }, actor);
    return { name: "the agent's ask" };
  }

  /** The ask the developer dismissed on this agent's row, if it still stands (cleared by their next message or Undo). */
  async dismissedAsk(agentId: string): Promise<{ ask: string; kind: string; at: string } | null> {
    return (await this.store.snapshot()).entries[agentId]?.dismissedAsk ?? null;
  }

  /** The stored brief for one agent, for Home's detail pane. */
  async brief(agentId: string): Promise<Brief | null> {
    if (!await this.on()) return null;
    const brief = (await this.store.snapshot()).entries[agentId]?.brief ?? null;
    return (await this.alerted()).has(agentId) ? besideAlert({ needs: null, brief }).brief : brief;
  }

  /**
   * a-full-conversation-is-compacted-never-retried: Smart Session compacts it by itself (a quiet wait, no card), or the
   * card offers to. While the card's own compaction runs, no turn's failure makes another card.
   */
  private async conversationFull(agentId: string, provider: string, message: string, turnId: string | null, stated: TurnSources): Promise<void> {
    const now = (await this.store.snapshot()).entries[agentId]?.compacting;
    if (now?.by === "follow-up") {
      // Its own /compact's failure, or a message's that came before it ran: server/full-conversations.ts tells which.
      await this.apply([{ agentId, event: { type: "turn_end", outcome: "canceled", guard: "waiting", detail: one(message) } }]);
      return;
    }
    if ((now || await this.o.full!.smart(provider).catch(() => false))) {
      await this.apply([{ agentId, event: { type: "turn_end", outcome: "canceled", guard: "waiting", detail: one(message), compacting: { turnId, message } } }]);
      this.after(() => this.o.full!.look());
      return;
    }
    const canCompact = await this.o.full!.canCompact(agentId, provider).catch(() => true);
    await this.apply([{ agentId, event: { type: "turn_end", outcome: "failed", detail: "The conversation is full" }, brief: await this.creator(agentId, turnId, "", "error", { ...stated, error: { message, full: { canCompact } } }) }]);
  }
  /** Whether a full conversation of this agent gets a card of its own: a subagent's shows on its parent's. */
  async showsCard(agentId: string): Promise<boolean> {
    if (!this.o.full || !await this.on()) return false;
    const agent = await this.o.directory.agent(agentId);
    if (!agent || agent.archivedAt || isRowless(agent)) return false;
    return !(await this.root(agent)).subagent;
  }
  /** The agents whose conversation is being compacted now, from the saved entries. */
  async compactingAgents(): Promise<[string, NonNullable<Entry["compacting"]>][]> {
    return Object.entries((await this.store.snapshot()).entries).flatMap(([id, e]) => e.compacting && !e.goneAt ? [[id, e.compacting] as [string, NonNullable<Entry["compacting"]>]] : []);
  }
  async compactionHeld(agentId: string, turnId: string | null, held: string[]): Promise<void> {
    await this.store.mutate(s => { const c = s.entries[agentId]?.compacting; if (c && c.turnId === turnId) c.held = held; });
  }
  /** The compaction is over. `failed`: the card (back) with why; a null reason is Smart Session never starting one. */
  async compactionOver(agentId: string, turnId: string | null, provider: string, failed?: { reason: string | null }): Promise<void> {
    const c = (await this.store.snapshot()).entries[agentId]?.compacting;
    if (!c || c.turnId !== turnId) return;
    if (!failed) { await this.store.mutate(s => { const e = s.entries[agentId]; if (e?.compacting?.turnId === turnId) { e.compacting = null; e.seq++; } }); return; }
    const canCompact = await this.o.full!.canCompact(agentId, provider).catch(() => true);
    const full = { canCompact, ...(failed.reason === null ? {} : { tried: true }) };
    await this.apply([{ agentId, event: { type: "turn_end", outcome: "failed", detail: "The conversation is full" }, brief: await this.creator(agentId, turnId, failed.reason === null ? "" : `:compact:${this.now()}`, "error", { error: { message: failed.reason ?? c.message, full } }) }]);
  }
  /** A quota stop's reset (invariant 494): from Smart Session's usage read, null when it can't say. */
  private async quotaReset(provider: Family): Promise<string | null> {
    try { const u = await this.o.usage?.(); return u?.available ? quotaResetsAt(u.accounts, provider, this.now()) : null; } catch { return null; }
  }
  /** The quota row's hint, cached a minute per agent; "none" when Follow-up can't tell. */
  private hints = new Map<string, { at: number; hint: QuotaHint }>();
  private async quotaHintFor(agentId: string): Promise<QuotaHint> {
    const hit = this.hints.get(agentId);
    if (hit && cacheAge(this.now(), hit.at) < 60_000) return hit.hint;
    let hint: QuotaHint = "none";
    try { hint = await this.o.quotaHint?.(agentId) ?? "none"; } catch { hint = "none"; }
    this.hints.set(agentId, { at: this.now(), hint });
    return hint;
  }

  /** Agents a live alert names; empty when there is no source or it fails (the native read then stands). */
  private async alerted(): Promise<ReadonlySet<string>> {
    try { return await this.o.alerted?.() ?? new Set(); } catch { return new Set(); }
  }

  /**
   * One root agent's subagents as a tree (invariant 221, agents-as-a-tree): every live descendant by Paseo's
   * parentAgentId, from the directory snapshot the list already holds. No daemon request and no timeline read, so
   * opening a folded "N subagents" row never wakes an agent (invariant 1).
   */
  async tree(agentId: string, all = false): Promise<{ nodes: AgentTreeNode[]; more: number }> {
    // From the last directory snapshot only, never waiting on Paseo (tests/rpc-ack.test.ts); with none yet, it starts a
    // read and the client's next open gets it.
    if (!this.cache) void this.refreshDirectory().catch(() => undefined);
    const agents = (this.cache?.agents ?? []).map(a => this.withLiveStatus(a));
    const nodes = agentTree(agents, agentId, AGENT_TREE_MAX, all);
    return { nodes, more: Math.max(0, descendants(childrenOf(agents), agentId, all) - nodes.length) };
  }

  /** Rows for every root agent that is flagged, snoozed, running or signed off today, plus Unsorted. */
  async list(): Promise<{ enabled: boolean; rows: InboxRow[]; unsorted: InboxRow[] | null; firstRun: boolean; batchUndo: { at: string; count: number } | null; signOffs: number; briefStats: BriefStats; overseer: InboxRow | null; subagents: SubagentCounts }> {
    const enabled = await this.on();
    const state = await this.store.snapshot();
    const briefStats = briefShare(state, this.now());
    const overseerId = await this.o.overseer?.().catch(() => null) ?? null;
    const now = this.now();
    const loadAt = this.o.load && this.o.loadThreshold ? await this.o.loadThreshold().catch(() => null) : null;
    // Stale-while-revalidate: answer from the last directory snapshot and refresh after; the client polls this list, so
    // the next poll carries the fresh one. Only the very first list waits, briefly (tests/rpc-ack.test.ts).
    if (!this.cache || cacheAge(now, this.cache.at) > LIST_FRESH_MS) void this.refreshDirectory().catch(() => undefined);
    // The workspace view's subagent counts don't depend on the Needs-you inbox being on (invariant 316).
    if (!enabled) return { enabled, rows: [], unsorted: null, firstRun: false, batchUndo: null, signOffs: state.signOffs, briefStats, overseer: null, subagents: this.subagentCounts() };
    if (!this.cache) await Promise.race([this.directoryRefresh?.catch(() => undefined), new Promise(r => setTimeout(r, this.firstListMs))]);
    if (!this.cache) throw new Error("Paseo's agent list is still loading");
    const { agents, workspaces, parents } = this.cache;
    const names = new Map(workspaces.map(w => [w.id, w.name]));
    const roots = new Map<string, { agent: AgentInfo; delegatedFrom: string | null; e: Entry | undefined }>();
    for (const a of agents) {
      if (a.archivedAt) continue;
      const kind = parents.get(a.id);
      const e = state.entries[a.id];
      if (kind === "subagent" && !holdsOwnAlert(e)) continue;
      roots.set(a.id, { agent: this.withLiveStatus(a), e: kind === "subagent" && e ? ownAlert(e) : e, delegatedFrom: kind === "independent" || !kind ? null : a.parentAgentId });
    }
    const rootsPer = new Map<string, number>();
    for (const { agent } of roots.values()) if (agent.workspaceId) rootsPer.set(agent.workspaceId, (rootsPer.get(agent.workspaceId) ?? 0) + 1);
    const alerted = await this.alerted();
    // Invariant 494: each quota-stopped root agent's reset (kept once known) and hint, read only for those rows.
    const quotas = new Map<string, NonNullable<InboxRow["quota"]>>();
    for (const { agent } of roots.values()) {
      const q = state.entries[agent.id]?.quota;
      if (!q || agent.status === "closed" || ["running", "initializing"].includes(agent.status)) continue;
      const resetsAt = q.resetsAt ?? await this.quotaReset(q.provider);
      if (resetsAt && !q.resetsAt) await this.store.mutate(s => { const e = s.entries[agent.id]; if (e?.quota && !e.quota.resetsAt) e.quota.resetsAt = resetsAt; }).catch(() => undefined);
      quotas.set(agent.id, { provider: q.provider, resetsAt, hint: await this.quotaHintFor(agent.id) });
    }
    const row = (agent: AgentInfo, delegatedFrom: string | null, e: Entry | undefined): InboxRow => {
      const turn = this.currentTurn(agent.id);
      // A worker started mid-turn (a reload, an update) never saw this turn start: the prompt that started it (Paseo's
      // lastUserMessageAt, Follow-up's own messages included) stands in. A flag newer than that prompt stays (a turn
      // that failed after it, or one Paseo started on its own), so it only drops what a newer turn outlived
      // (a-running-agent-is-not-finished, running-is-not-stale).
      const running = ["running", "initializing"].includes(agent.status);
      const turnStartedAt = !running ? null : turn ? new Date(turn.at).toISOString() : agent.lastUserMessageAt ?? null;
      const flagged = liveFlag(agent.status, e?.needs ?? null, e?.brief ? { kind: e.brief.kind, source: e.brief.source, state: e.brief.state, ask: e.brief.ask, questionIds: e.brief.questionIds, at: e.brief.at, ...(reviewersBriefPr(e.brief) ? { prKey: reviewersBriefPr(e.brief)! } : {}), ...(e.brief.quiet ? { quiet: true } : {}), ...(e.brief.running || e.brief.ran ? { commandAt: `${(e.brief.running ?? e.brief.ran)!.at}${e.brief.running?.asks ? " asks" : ""}`, ...(e.brief.running ? { running: true, ...(e.brief.command ? { command: clipText(e.brief.command, 200) } : {}), ...(e.brief.running.asks ? { asks: true } : {}) } : {}) } : {}) } : null, turnStartedAt, !!agent.backgroundWork, this.waitingMains.has(agent.id));
      const live = alerted.has(agent.id) ? besideAlert(flagged) : flagged;
      return {
      agentId: agent.id, workspaceId: agent.workspaceId, title: agent.title || "Agent",
      workspaceTitle: agent.workspaceId ? names.get(agent.workspaceId) ?? null : null,
      multiRoot: (rootsPer.get(agent.workspaceId ?? "") ?? 0) > 1, status: agent.status, delegatedFrom,
      resumesAt: this.waiting.get(agent.id) ?? null, lastActivityAt: agent.updatedAt,
      // A running agent never headlines its last turn's failure or pause (status invariant running-is-not-stale).
      needs: live.needs, snooze: e?.snooze ?? null, signedOffAt: e?.signedOffAt ?? null,
      undoable: !!e?.undo && Date.parse(e.undo.expires) > now, seq: e?.seq ?? 0, muteTurn: e?.muteTurn ?? false, enable_finish_flags: e?.enable_finish_flags ?? true,
      brief: live.brief,
      turnStartedAt,
      ...(agent.backgroundWork ? { backgroundWork: agent.backgroundWork } : {}),
      ...(quotas.has(agent.id) ? { quota: quotas.get(agent.id)! } : {}),
      ...(e?.compacting ? { compacting: true } : {}),
      // The developer's load phrase (coordination section 3): only at or above the threshold, counted on the client's clock.
      ...(loadAt !== null && this.o.load!.counts(agent.id, now).agents >= loadAt ? { load: { threshold: loadAt, ...this.o.load!.times(agent.id, now)! } } : {}),
      };
    };
    const rows: InboxRow[] = [];
    let overseer: InboxRow | null = null;
    for (const { agent, delegatedFrom, e } of roots.values()) {
      // The Overseer stands apart: its own pinned row, never in Needs you or its counts.
      if (agent.id === overseerId) { overseer = row(agent, delegatedFrom, e); continue; }
      if (e?.goneAt) continue;
      if (agent.status === "closed" && !e?.needs) continue; // §2.5
      const running = ["running", "initializing"].includes(agent.status) || this.waiting.has(agent.id);
      if (e?.needs || quotas.has(agent.id) || e?.compacting || e?.signedOffAt && now - Date.parse(e.signedOffAt) < DAY || running || e && !e.enable_finish_flags) rows.push(row(agent, delegatedFrom, e));
    }
    const unsorted = state.unsorted?.flatMap(id => { const r = roots.get(id); return r && id !== overseerId && r.agent.status !== "closed" && !state.entries[id]?.needs ? [row(r.agent, r.delegatedFrom, state.entries[id])] : []; }) ?? null;
    const batch = state.batchUndo && Date.parse(state.batchUndo.expires) > now ? { at: state.batchUndo.at, count: state.batchUndo.entries.length || (state.batchUndo.unsorted?.length ?? 0) } : null;
    return { enabled, rows, unsorted: unsorted?.length ? unsorted : null, firstRun: state.signOffs < 10, batchUndo: batch, signOffs: state.signOffs, briefStats, overseer, subagents: this.subagentCounts() };
  }

  /**
   * Every agent's subagent counts (invariant 221, agents-as-a-tree; invariant 316, a-subagent-count-is-the-tree-s): its
   * descendants by Paseo's parentAgentId, from the same directory snapshot and live status follow.agent-tree reads, for
   * every agent that has any, whatever its own state. Never on an inbox row: a row exists only while its agent is
   * flagged, running or signed off today, so 2.7.2's "N subagents" vanished whenever the main agent went idle. Counted
   * once per list from the snapshot already held (no daemon request, never a timeline read: invariant 1).
   */
  private subagentCounts(): SubagentCounts {
    if (!this.cache) return {};
    return subagentCounts(this.cache.agents.map(a => this.withLiveStatus(a)));
  }
}

export type BriefStats = { days: number; total: number; tool: number; structured: number; extraction: number; fallback: number };
/** The adoption share over the last 7 days: how many flagged turns had a brief the agent stated. */
export function briefShare(state: Pick<InboxState, "briefOrigins">, now: number, days = 7): BriefStats {
  const recent = state.briefOrigins.filter(o => now - Date.parse(o.at) <= days * DAY);
  const count = (origin: string) => recent.filter(o => o.origin === origin).length;
  return { days, total: recent.length, tool: count("tool"), structured: count("structured"), extraction: count("extraction"), fallback: count("fallback") };
}

export type InboxAction = {
  action: "sign_off" | "undo" | "snooze" | "unsnooze" | "mute_turn" | "set_finish_flags" | "unsorted_flag" | "unsorted_sign_off" | "batch_undo";
  agentIds?: string[]; seqs?: Record<string, number>; until?: string; value?: boolean; muteTurn?: boolean;
  /** Dismiss (follow.dismiss, never the inbox RPC): a sign-off that remembers the ask, so a restated ask isn't flagged again. */
  dismissed?: boolean;
};

/**
 * The agent's last activity, from fields Paseo doesn't rewrite in bulk: when a turn finished unread, else the
 * developer's last message (an idle agent finished the turn it started), else creation. `updatedAt` is not
 * used: the daemon bumps it on restarts and migrations, and reading timelines would load every agent.
 */
export const lastActivity = (a: AgentInfo): string | null => {
  const stamps = [a.lastUserMessageAt, a.requiresAttention ? a.attentionTimestamp : null].filter((t): t is string => !!t && !Number.isNaN(Date.parse(t)));
  return stamps.sort().at(-1) ?? a.createdAt ?? null;
};
/** D4's 7-day window, on the agent's real last activity. Unknown activity is not recent. */
const recent = (last: string | null, now: number) => !!last && now - Date.parse(last) <= 7 * DAY;
/** The agent spoke last: idle after the developer's last message, so the turn it started has ended. */
const unanswered = (a: AgentInfo, last: string | null) => !!last && !!a.lastUserMessageAt && last >= a.lastUserMessageAt;

const IMPORT_UNANSWERED = "You haven't replied";
const IMPORT_UNREAD = "Unread in Paseo";
/** Store revision: 1 = the first-run import fix below has been applied. */
export const REVISION = 1;
/** An entry untouched since 1.1.0-beta.0 created it on start: one finish reason it wrote, and nothing the developer did. */
const importOnly = (e: Entry) => !!e.needs && e.needs.reasons.length === 1 && e.needs.reasons[0].reason === "finished"
  && [IMPORT_UNANSWERED, IMPORT_UNREAD, OFFLINE_FINISH].includes(e.needs.reasons[0].detail)
  && !e.signedOffAt && !e.snooze && !e.undo && !e.muteTurn && e.enable_finish_flags && !e.goneAt;

/**
 * One-time repair of a store imported by 1.1.0-beta.0, which read Paseo's `updatedAt` as last activity and
 * imported closed agents. Only entries that are still exactly what that import wrote change:
 * - a closed or archived agent's imported flag is dropped (§2.5: closed without a real flag stays hidden);
 * - an "unanswered" flag whose agent was really idle for more than 7 days moves to Unsorted (D4);
 * - every other imported flag keeps its place but dates from the agent's real last activity.
 * Entries with a newer real event, or that the developer acted on, are left alone.
 */
export function migrateFirstRun(state: InboxState, agents: Map<string, AgentInfo>, now: number): void {
  const unsorted = new Set(state.unsorted ?? []);
  for (const e of Object.values(state.entries)) {
    if (!importOnly(e)) continue;
    const agent = agents.get(e.agentId);
    if (!agent) continue; // Unknown to the daemon right now: leave it for the archive and gone rules.
    const last = lastActivity(agent);
    const detail = e.needs!.reasons[0].detail;
    const drop = agent.archivedAt || agent.status === "closed"
      || detail !== IMPORT_UNREAD && (!recent(last, now) || !unanswered(agent, last));
    if (drop) {
      e.needs = null; e.seq += 1;
      if (!agent.archivedAt && agent.status !== "closed") unsorted.add(e.agentId);
    } else if (last && last < e.needs!.since) {
      e.needs = { since: last, reasons: e.needs!.reasons.map(r => ({ ...r, at: last })) }; e.seq += 1;
    }
  }
  state.unsorted = unsorted.size ? [...unsorted] : null;
  state.revision = REVISION;
}

/**
 * Whether red CI and review threads are the agent's work right now: Follow-up sends the repair batch on its own
 * (auto-send on, no hold, no batch stuck or unconfirmed). Then the inbox doesn't flag them; it flags only when the
 * developer has to act (auto-send off, a hold, or a blocked/unconfirmed repair).
 */
export function repairsGoToAgent(w: Pick<FollowWorkspace, "enable_auto_sends" | "hold" | "batches">): boolean {
  return w.enable_auto_sends && !w.hold && !w.batches.some(b => ["blocked", "uncertain"].includes(b.state) && !b.movedOn);
}

/**
 * The outside facts (FACT_REASONS) that still hold per agent, from the same events that flag them. An agent with a PR
 * Follow-up couldn't read maps to null: unknown is not off, so nothing of theirs is withdrawn.
 */
/** PRs with a review request sent or in flight: a reviewers card on one ended because it was answered. */
export function reviewersAskedOn(workspaces: readonly Pick<FollowWorkspace, "prActions">[]): Set<string> {
  return new Set(workspaces.flatMap(w => w.prActions.filter(a => a.kind === "request_reviewers" && (a.state === "submitted" || a.state === "sending")).flatMap(a => a.prs)));
}

export function liveFacts(follow: FollowState, events: { agentId: string; event: InboxEvent }[], flagged: readonly string[] = []): Map<string, Reason[] | null> {
  const out = new Map<string, Reason[] | null>();
  for (const w of follow.workspaces.filter(w => w.enable_tracking && !w.archived)) for (const pr of w.prs) {
    const agentId = pr.registeredAgentId ?? w.mainAgentId;
    if (!pr.snapshot?.complete || realPrError(pr.error)) out.set(agentId, null);
    else if (!out.has(agentId)) out.set(agentId, []);
  }
  // A workspace the developer stopped following holds no live PR fact: its agents' Follow-up flags end with the
  // following (invariant 1142, stop-following-ends-follow-ups-flags). An agent still on a followed workspace keeps its facts.
  for (const w of follow.workspaces.filter(w => !w.enable_tracking && !w.archived))
    for (const id of [w.mainAgentId, ...w.prs.map(p => p.registeredAgentId)]) if (id && !out.has(id)) out.set(id, []);
  // A flagged agent whose PRs all went to another agent (its subagent's PR taken over) has no fact left of its own:
  // nothing else would look at its flag again. One of an archived workspace keeps what it had, for its unarchive.
  const shelved = new Set(follow.workspaces.filter(w => w.archived).flatMap(w => [w.mainAgentId, ...w.prs.map(p => p.registeredAgentId)]));
  for (const id of flagged) if (!out.has(id) && !shelved.has(id)) out.set(id, []);
  for (const [agentId, facts] of standingFacts(events)) { const live = out.get(agentId); if (live) live.push(...new Set(facts.filter(f => !f.paused).map(f => f.reason))); }
  return out;
}

/** Every outside fact that holds now, per agent (a-flag-names-a-pr-that-still-asks): one the agent already repairs is paused, not the developer's for now. */
export function standingFacts(events: readonly { agentId: string; event: InboxEvent }[]): Map<string, StandingFact[]> {
  const out = new Map<string, StandingFact[]>();
  for (const { agentId, event } of events) {
    if (event.type !== "ci" && event.type !== "review" && event.type !== "reviewers") continue;
    const list = out.get(agentId) ?? out.set(agentId, []).get(agentId)!;
    list.push({ reason: event.type, key: event.dedupeKey, detail: event.detail, ...(event.type === "reviewers" ? { prKey: event.prKey } : event.suppressed ? { paused: true } : {}) });
  }
  return out;
}

/**
 * Per agent whose facts all ended because its workspace isn't followed (liveFacts gave it []), the PRs it had there:
 * the withdrawal forgets their notified checks, threads and conflict, so following again flags a still-current one.
 */
export function unfollowedPrs(follow: FollowState, live: Map<string, Reason[] | null>): Map<string, string[]> {
  const followed = new Set(follow.workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => [w.mainAgentId, ...w.prs.map(p => p.registeredAgentId ?? w.mainAgentId)]));
  const out = new Map<string, string[]>();
  for (const w of follow.workspaces.filter(w => !w.enable_tracking && !w.archived)) for (const pr of w.prs) {
    const agentId = pr.registeredAgentId ?? w.mainAgentId;
    if (!agentId || followed.has(agentId) || live.get(agentId)?.length !== 0) continue;
    out.set(agentId, [...out.get(agentId) ?? [], pr.key]);
  }
  return out;
}

/** CI, review, reviewer and PR-state events from Follow-up's tracked workspaces, keyed so the same state never re-flags. */
export function followUpEvents(follow: FollowState, enablePrClosed: boolean): { agentId: string; event: InboxEvent }[] {
  const events: { agentId: string; event: InboxEvent }[] = [];
  for (const w of follow.workspaces.filter(w => w.enable_tracking && !w.archived)) {
    const automatic = repairsGoToAgent(w);
    for (const pr of w.prs) {
      const s = pr.snapshot;
      if (!s?.complete || realPrError(pr.error)) continue;
      const agentId = pr.registeredAgentId ?? w.mainAgentId;
      // The agent is already repairing: its own turn end will flag when it's done.
      const repairing = w.batches.some(b => (b.recipientAgentId ?? w.mainAgentId) === agentId && ["sending", "sent"].includes(b.state) && !b.settledAt);
      // Someone else's PR (invariant 381): its checks, threads and conflicts are its author's, never "to fix" here.
      const fixes = developersPr(s);
      const toFix = threadsToFix(s);
      if (s.state === "OPEN") {
        if (fixes && s.failedChecks.length) events.push({ agentId, event: { type: "ci", dedupeKey: `${pr.key}:${s.head}:checks`, detail: `${refOf(pr.repo, pr.number)} ${s.failedChecks.slice(0, 3).join(", ")}`, suppressed: repairing || automatic } });
        if (toFix.length) events.push({ agentId, event: { type: "review", dedupeKey: `${pr.key}:threads:${toFix.map(t => t.id).sort().join(",")}`, detail: `${toFix.length} review thread${toFix.length === 1 ? "" : "s"} to fix on ${refOf(pr.repo, pr.number)}`, suppressed: repairing || automatic } });
        if (fixes && s.conflict) events.push({ agentId, event: { type: "review", dedupeKey: `${pr.key}:conflict:${s.head}`, detail: `Merge conflict to fix on ${refOf(pr.repo, pr.number)}`, suppressed: repairing || automatic } });
        // Reviewers are the developer's job, and don't wait for threads or CI. Skipped only while a reviewer request
        // or merge is already in flight for this PR (so a second request isn't asked for while GitHub catches up).
        if (reviewersAskStands(pr, w))
          events.push({ agentId, event: { type: "reviewers", dedupeKey: `${pr.key}:reviewers`, detail: `${refOf(pr.repo, pr.number)}`, prKey: pr.key, url: prLink(pr).url,
            names: suggestedReviewers(pr.repo, s.reviewers?.author) } });
      } else if (enablePrClosed) {
        const event = prEndEvent(pr);
        if (event) events.push({ agentId, event });
      }
    }
  }
  return events;
}

/** A brief answer's queue item: one per answer, so Retry and a double click are the same item. */
export const briefItemId = (agentId: string, answerId: string) => `brief:${agentId}:${answerId}`;

/** Live (not archived) agents by parent id, in the directory's order. */
export function childrenOf(agents: readonly AgentInfo[]): Map<string, AgentInfo[]> {
  const out = new Map<string, AgentInfo[]>();
  for (const a of agents) if (a.parentAgentId && !a.archivedAt && a.background !== true) { const list = out.get(a.parentAgentId) ?? []; list.push(a); out.set(a.parentAgentId, list); }
  return out;
}
/**
 * How many descendants an agent has, any depth (a cycle counts each agent once): unsettled ones (not closed) unless
 * `all`, which counts every live (not archived) one. Invariant 271 (only-unsettled-by-default): Paseo closes a finished
 * subagent (idle unload) and never archives it, so a count of every live one only grows; 2026-12-05 live, one main
 * agent's "531 subagents" were 4 running, 23 idle and 504 closed. A closed subagent's live children still count.
 */
export function descendants(kids: ReadonlyMap<string, readonly AgentInfo[]>, id: string, all = false): number {
  const seen = new Set<string>([id]); const todo = [id]; let n = 0;
  while (todo.length) for (const k of kids.get(todo.pop()!) ?? []) if (!seen.has(k.id)) { seen.add(k.id); if (all || !finishedAgent(k)) n++; todo.push(k.id); }
  return n;
}
/**
 * Each agent's descendant counts, for every agent with at least one live (not archived) descendant: `live` leaves closed
 * ones out (invariant 271), `all` counts them too ("Show all N"). The one source of every surface's subagent count.
 */
export function subagentCounts(agents: readonly AgentInfo[]): SubagentCounts {
  const kids = childrenOf(agents); const out: SubagentCounts = {};
  for (const id of kids.keys()) {
    const all = descendants(kids, id, true);
    if (!all) continue;
    // the-agents-pill-counts-the-whole-tree: every level's states, not only the direct children's (Paseo's own pill).
    const { all: _all, ...states } = countStates(descendantList(kids, id).map(treeFacts));
    out[id] = { live: descendants(kids, id), all, ...(Object.keys(states).length ? { states } : {}) };
  }
  return out;
}
/** Every live (not archived) descendant, any depth, each once. */
export function descendantList(kids: ReadonlyMap<string, readonly AgentInfo[]>, id: string): AgentInfo[] {
  const seen = new Set<string>([id]); const todo = [id]; const out: AgentInfo[] = [];
  while (todo.length) for (const k of kids.get(todo.pop()!) ?? []) if (!seen.has(k.id)) { seen.add(k.id); out.push(k); todo.push(k.id); }
  return out;
}
/** What the tree's state rule reads off an agent (shared/agent-tree.ts `stateOf`). */
export const treeFacts = (a: AgentInfo) => ({ status: a.status, backgroundWork: a.backgroundWork ?? 0, asking: !!a.pendingPermissionIds?.length });
/** An agent's live descendants, depth first (each parent before its children), with their depth under it (1 = a child). */
export function agentTree(agents: readonly AgentInfo[], rootId: string, cap = AGENT_TREE_MAX, all = true): AgentTreeNode[] {
  const kids = childrenOf(agents); const out: AgentTreeNode[] = []; const seen = new Set<string>([rootId]);
  // Unsettled only (invariant 271): a closed subagent is listed only when an unsettled one sits under it.
  const shown = (a: AgentInfo) => all || !finishedAgent(a) || descendants(kids, a.id) > 0;
  const walk = (id: string, depth: number) => {
    for (const a of kids.get(id) ?? []) {
      if (seen.has(a.id) || out.length >= cap || !shown(a)) continue;
      seen.add(a.id);
      out.push({ agentId: a.id, parentAgentId: id, depth, title: a.title?.trim() || null, status: a.status, workspaceId: a.workspaceId, lastActivityAt: a.updatedAt ?? null,
        ...(a.pendingPermissionIds?.length ? { permission: true } : {}), ...(a.backgroundWork ? { backgroundWork: a.backgroundWork } : {}) });
      walk(a.id, depth + 1);
    }
  };
  walk(rootId, 1);
  return out;
}
