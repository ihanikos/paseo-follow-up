import type { TreeCounts } from "./agent-tree";
import { realPrError } from "./pr-error";
import { z } from "zod";
import { type Brief, briefAsks, briefSchema, cardHoldsRow, closedByFollowUp, BRIEF_KINDS, BRIEF_SOURCES, BRIEF_STATES, reviewersBriefPr, reviewersBriefWithdrawn } from "./brief";
import { dateFormat, dateText } from "./kept-intl";
export { reviewersBriefPr, reviewersBriefWithdrawn };
import { agentMergesKey, developerMerges } from "./pr-workflow";
import { parsePrKey, refOf, prRef, KEY_PREFIX_SOURCE } from "./forge";
import { lazySchema } from "./lazy-schema";
import { runsNow, type Quiet } from "./questions";
import { LOAD_TURNS_MAX } from "./coordination";
import { plainWords } from "./words";

/**
 * The "Needs you" inbox: one flag per root agent that only the developer clears, by signing it off or
 * writing to the agent. Opening, reading and Paseo's own unread state never touch it.
 * Everything here is pure so the reducer can be tested row by row against the design's event table.
 */

export const REASONS = ["permission", "error", "paused", "ci", "review", "reviewers", "finished", "pr_closed", "pr_merged"] as const;
export type Reason = typeof REASONS[number];
/** Most urgent first. The displayed reason is the first unresolved one in this order. */
export const reasonRank = (reason: Reason) => REASONS.indexOf(reason);

export type InboxAgent = { id: string; workspaceId: string | null; parentAgentId?: string | null; parentServerId?: string | null; archivedAt?: string | null };

/** A local parent wins over a stale host label. Only an explicit miss (null), never a failed read
 * (undefined), can establish that the parent is on another host. An archived parent reports for nobody: a prompt can
 * bring back an archived child alone, and that child then stands on its own. */
export function inboxParent(child: InboxAgent, parent: InboxAgent | null | undefined, localServerId?: string | null): "subagent" | "delegated" | "independent" {
  if (!child.parentAgentId?.trim() || child.parentAgentId === child.id) return "independent";
  if (parent?.id === child.parentAgentId) {
    if (parent.archivedAt) return "independent";
    if (parent.workspaceId === child.workspaceId) return "subagent";
    return parent.workspaceId ? "delegated" : "independent";
  }
  const host = child.parentServerId?.trim();
  const local = localServerId?.trim();
  return parent === null && child.workspaceId && host && local && host !== local ? "delegated" : "independent";
}

const isoSchema = lazySchema(() => z.string());
export const reasonEntrySchema = lazySchema(() => z.object({ reason: z.enum(REASONS), at: isoSchema, detail: z.string(), dedupeKey: z.string(),
  /** "reviewers" only: the PR it asks about, so the client can withdraw it the moment that PR's repository goes No review. */
  prKey: z.string().optional(),
  /** pr_closed and pr_merged: the PR's title. The headline reads it rather than `detail` ("#240 merged"), which only repeats
   * the PR chip beside it (say-it-once). Flags stored before it existed have none. */
  title: z.string().optional(),
  /** Follow-up's PR facts (FACT_REASONS): the dedupe key of the one it names (standingFlag). Older flags have none. */
  key: z.string().optional() }));
export type ReasonEntry = z.infer<typeof reasonEntrySchema>;
export const needsSchema = lazySchema(() => z.object({ reasons: z.array(reasonEntrySchema), since: isoSchema }));
export type Needs = z.infer<typeof needsSchema>;
/** `until` is an ISO time, "next-event" (any new flag wakes it) or "pr:<repo#n>" (wakes when that PR merges or closes). */
export const snoozeSchema = lazySchema(() => z.object({ until: z.string(), at: isoSchema }));
export type Snooze = z.infer<typeof snoozeSchema>;

export const entrySchema = lazySchema(() => z.object({
  agentId: z.string(),
  needs: needsSchema.nullable().default(null),
  snooze: snoozeSchema.nullable().default(null),
  signedOffAt: isoSchema.nullable().default(null),
  lastTomMessageAt: isoSchema.nullable().default(null),
  seq: z.number().int().default(0),
  /**
   * The last sign-off or Later, for Undo. A Later's undo (`kind: "snooze"`) puts back the snooze it replaced, and only
   * while the snooze it set (`set`) still stands: a flag that broke it since stays broken.
   */
  undo: z.object({ kind: z.enum(["sign_off", "snooze"]).default("sign_off"), seq: z.number().int(), prev: needsSchema.nullable(), prevSnooze: snoozeSchema.nullable().default(null), set: snoozeSchema.nullable().default(null), expires: isoSchema }).nullable().default(null),
  /** D2: "Sign off - mute this turn". The next turn end is absorbed once. */
  muteTurn: z.boolean().default(false),
  /**
   * The ask the developer dismissed (dismissing-anything-in-needs-you-sends-the-agent-nothing): a needs_you that states it
   * again isn't flagged again (sameAsk), and the call says why. Cleared by the developer's own message or Undo.
   */
  dismissedAsk: z.object({ ask: z.string(), kind: z.string(), at: isoSchema }).nullable().optional(),
  /** Per-agent "Don't flag finishes": permission prompts and errors still flag, plain turn ends don't. */
  enable_finish_flags: z.boolean().default(true),
  /** Archived: hidden, kept for 7 days so an unarchive restores it. */
  goneAt: isoSchema.nullable().default(null),
  /** Dedupe keys that already flagged and aren't about a PR (Session Guard pauses), newest last, capped. */
  seenKeys: z.array(z.string()).default([]),
  /**
   * a-pr-flag-fires-once-per-transition: per tracked PR, the state each flag kind last notified ("end": MERGED or
   * CLOSED, "checks": the head, "threads": the thread ids, "conflict": the head, "reviewers": "asked"). One record
   * per PR, kept while the PR is tracked and pruned with it (`pruneNotified`), never a ring: a 200-key ring evicted
   * old merges in a 153-PR workspace and re-flagged "#92 merged" two days later (2026-11-13).
   */
  notified: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** Last turn end or flag this entry saw; restart reconciliation compares agent activity against it. */
  lastEventAt: isoSchema.nullable().default(null),
  /** The brief card for this agent's newest flagged turn (additive; older builds ignore it). */
  brief: briefSchema.nullable().default(null),
  /**
   * The agent's last turn stopped at a provider's usage limit (invariant 494, a-quota-stop-waits): no flag, the row
   * waits under Waiting on others until the agent runs again. `resetsAt`: the first reset Smart Session's usage read
   * gave for it, kept once known. Cleared by any message to the agent or its next turn end.
   */
  quota: z.object({ at: isoSchema, provider: z.enum(["claude", "codex"]), resetsAt: isoSchema.nullable().default(null) }).nullable().optional(),
  /**
   * The agent's full conversation is being compacted (a-full-conversation-is-compacted-never-retried), by Smart Session
   * itself or because the developer asked: no card meanwhile. `turnId`: the turn that failed. `held`: the queue items
   * that wait for it, null until the refused messages were read. server/full-conversations.ts ends it.
   */
  compacting: z.object({ /** The card pressed: each press sends its own. */ card: z.string().optional(), by: z.enum(["smart-session", "follow-up"]), turnId: z.string().nullable(), at: isoSchema, message: z.string(), held: z.array(z.string()).nullable().default(null) }).nullable().optional(),
}));
export type Entry = z.infer<typeof entrySchema>;

export const outboxSchema = lazySchema(() => z.object({
  answerId: z.string(), agentId: z.string(), briefId: z.string(), messageId: z.string(), text: z.string(), at: isoSchema,
  attempts: z.number().int().default(0), state: z.enum(["sending", "failed"]).default("sending"), error: z.string().nullable().default(null),
}));
/** The newest flagged briefs' origins kept (InboxState.briefOrigins). */
export const BRIEF_ORIGINS_MAX = 500;
export const briefOriginSchema = lazySchema(() => z.object({ at: isoSchema, origin: z.enum(["tool", "structured", "extraction", "fallback"]) }));
export const inboxStateSchema = lazySchema(() => z.object({
  version: z.literal(1),
  entries: z.record(z.string(), entrySchema).default({}),
  /** D4 first-run import. Null until it has run once. */
  importedAt: isoSchema.nullable().default(null),
  /** Older idle agents that were not imported. Null once emptied or dismissed. */
  unsorted: z.array(z.string()).nullable().default(null),
  /** One Undo for a confirmed batch sign-off, kept 24 h. */
  batchUndo: z.object({ at: isoSchema, expires: isoSchema, entries: z.array(z.object({ agentId: z.string(), seq: z.number().int(), prev: needsSchema.nullable(), prevSnooze: snoozeSchema.nullable().default(null) })), unsorted: z.array(z.string()).nullable().default(null) }).nullable().default(null),
  /** Follow-up's own deliveries, written before sending, so its messages never count as the developer's. */
  ledger: z.array(z.object({ agentId: z.string(), messageId: z.string().nullable(), at: isoSchema,
    /** "developer": a brief option or move the developer clicked. It counts as their message (design section 6, F6). */
    /** "agent:<id>": a Follow-up action another agent took through its tools (agent parity). Never the developer's. */
    by: z.union([z.enum(["follow-up", "developer"]), z.string().regex(/^agent:[\w-]+$/)]).optional(),
    /** Set on an agent action's record (no message was sent), so the classifier never matches it to a message. */
    action: z.string().max(60).optional() })).default([]),
  /**
   * Brief answers recorded but not yet confirmed by Paseo (AnswerOutbox in server/inbox.ts). The card's RPC replies once
   * the answer is here; delivery runs after, retried with the same messageId (Paseo's receipts make a resend a no-op).
   */
  outbox: z.array(outboxSchema).default([]),
  /** Last time the worker was alive; anything that finished after it was missed. */
  lastSeen: isoSchema.nullable().default(null),
  /** Set once Follow-up's existing PR states were recorded as already seen. */
  primedAt: isoSchema.nullable().default(null),
  /** Set once every PR flag's state was backfilled into `notified` without flagging (the upgrade off the ring). */
  notifiedAt: isoSchema.nullable().default(null),
  signOffs: z.number().int().default(0),
  /** One-time repairs applied to this store (additive; `version` stays 1 so older builds still read it). */
  revision: z.number().int().default(0),
  /** Where each flagged turn's brief came from, newest last, for the adoption share (R2). Capped. */
  /**
   * Where each flagged brief's content came from, newest last, for the brief share (briefShare). Only ever read whole and
   * replaced whole (InboxStore drafts it as cow kind "frozen"), so it is readonly: a reader never changes it in place.
   */
  briefOrigins: z.array(briefOriginSchema).max(BRIEF_ORIGINS_MAX).default([]),
}));
export type BriefOrigin = z.infer<typeof briefOriginSchema>;
/** briefOrigins is readonly for every reader (the store deep-freezes it; see its schema). */
export type InboxState = Omit<z.infer<typeof inboxStateSchema>, "briefOrigins"> & { briefOrigins: readonly BriefOrigin[] };
export const emptyInbox = (): InboxState => inboxStateSchema.parse({ version: 1 });

export type InboxEvent =
  | { type: "turn_end"; outcome: "completed"; detail: string; delegated?: boolean;
      /** An explicit ask (including the turn's open questions) needs a row even on a delegated agent. */
      hasAsk?: boolean;
      /** F7: the agent said there is nothing for the developer (needs_you kind=done), or Paseo still shows it running. No finish flag. */
      quiet?: boolean;
      /** newest-brief-decides: the agent said so itself (needs_you kind=done), not only a still-running turn. */
      done?: boolean;
      /**
       * news-is-not-an-ask (invariant 281): the developer's own message started this turn, so its declared Done is news
       * for them: it flags `finished` (an update, uncounted), where an agent's own follow-up turn stays quiet.
       */
      asked?: boolean;
      /** The turn changed something and stated nothing, so a delegated child's older ask is over (newest-brief-decides). */
      moved?: boolean;
      /** The open card's command, run on it or opened in a terminal, has an end to tell, and only the open card brings it. */
      commandPending?: boolean }
  | { type: "turn_end"; outcome: "failed"; detail: string }
  | { type: "turn_end"; outcome: "canceled"; guard: "attention" | "waiting" | null; detail: string;
      /** Invariant 494: a failed turn the provider's usage limit stopped, on Session Guard's waiting path (no flag). */
      quota?: { provider: "claude" | "codex"; resetsAt: string | null };
      /** A full conversation Smart Session compacts by itself: the same quiet wait. */
      compacting?: { turnId: string | null; message: string } }
  /** `since`: when its turn started, for a message told after that turn's end: what came since is the turn's own. */
  | { type: "message"; from: "tom" | "automation"; since?: string }
  | { type: "permission"; requestId: string; detail: string }
  /** `at`: only the flag raised then, so a prompt asked again under the same id keeps its own. */
  | { type: "permission_resolved"; requestId: string; at?: string }
  | { type: "crash"; detail: string }
  | { type: "paused"; pauseId: string; detail: string }
  | { type: "ci"; dedupeKey: string; detail: string; suppressed?: boolean }
  | { type: "review"; dedupeKey: string; detail: string; suppressed?: boolean }
  /** An open, non-draft PR with nobody asked to review it: the developer's job (it never waits on open threads). */
  | { type: "reviewers"; dedupeKey: string; detail: string; prKey: string; url: string | null; names: string[] }
  /** A registered PR left OPEN. `merged`: it merged (else it closed unmerged). `quiet`: the agent merged it itself
   * (register_pr agentMerges) or its repository's maintainers did, so it wakes a "until this PR merges" snooze but flags nobody. Older events: neither. */
  | { type: "pr_closed"; dedupeKey: string; detail: string; prKey: string; merged?: boolean; quiet?: boolean; title?: string }
  /** The outside facts (FACT_REASONS) that still hold for this agent's PRs: a flag whose fact ended is withdrawn. */
  | { type: "facts_live"; live: Reason[]; /** PRs with a review request sent or in flight: their reviewers card was answered, not moved on. */ requested?: string[];
      /** The PRs it was told about that are away from it: on workspaces the developer stopped following (invariant 1142), or taken over by another agent. A flag withdrawn for that may come back with them. */ unfollowed?: string[];
      /** Each fact behind `live`, in the order the PRs are read: a flag that names another PR's ended fact moves to one of these. */ still?: StandingFact[] }
  /** The agent's open ask whose linked PRs all ended (shared/brief.ts askExpired): its finish stops asking. */
  | { type: "ask_ended"; briefId: string; why?: string; /** Its agent took it back, and why. */ withdrawn?: string }
  /** Undo on an ask Follow-up closed on a fact (server/outdated-asks.ts): its card and its flag are back. */
  | { type: "ask_back"; briefId: string }
  /** Still needed? takes the agent's old ask over, or gives it back (null): its card alone changes, the flag stays. */
  | { type: "ask_quiet"; briefId: string; quiet: Quiet | null }
  /** `dismissed`: the developer's Dismiss, a sign-off that also remembers the brief's ask so it isn't flagged again. */
  | { type: "sign_off"; seq?: number; muteTurn?: boolean; dismissed?: boolean }
  | { type: "undo" }
  | { type: "snooze"; until: string }
  /** Bring back now: ends a Later early. */
  | { type: "unsnooze" }
  | { type: "tick" }
  | { type: "open" }
  | { type: "archive" }
  | { type: "unarchive" }
  /**
   * The agent is live again (a turn of its own, a needs_you call): Paseo unarchives an agent when it is prompted and
   * sends no event for it, so its activity reopens the row whatever the archive's age. A flag from before a keep that
   * ran out is stale and goes. Invariant 111, an-ask-from-a-live-agent-reaches-the-developer (shared/reopen.ts).
   * `outlived`: a turn runs whose start opened no row, so a failure or pause from before the archive is over. Only a row
   * that is still archived at the write: one opened since holds the newer turn's own.
   */
  | { type: "reopen"; outlived?: boolean }
  | { type: "set_finish_flags"; value: boolean }
  | { type: "reconcile"; detail: string };

export type State = "QUIET" | "NEEDS" | "LATER" | "GONE";
export function stateOf(e: Entry | undefined): State {
  if (!e) return "QUIET";
  if (e.goneAt) return "GONE";
  if (!e.needs) return "QUIET";
  return e.snooze ? "LATER" : "NEEDS";
}

export const newEntry = (agentId: string): Entry => entrySchema.parse({ agentId });
const UNDO_MS = 24 * 3_600_000;
const GONE_MS = 7 * 24 * 3_600_000;
const SEEN_LIMIT = 200;

export class StaleSignOff extends Error {
  constructor() { super("This agent changed since you looked. Its newest flag is still showing."); }
}

function add(e: Entry, reason: Reason, detail: string, dedupeKey: string, at: string, extra: { prKey?: string; title?: string; key?: string } = {}) {
  const reasons = (e.needs?.reasons ?? []).filter(r => r.dedupeKey !== dedupeKey);
  reasons.push({ reason, at, detail, dedupeKey, ...(extra.prKey ? { prKey: extra.prKey } : {}), ...(extra.title ? { title: extra.title } : {}), ...(extra.key ? { key: extra.key } : {}) });
  e.needs = { reasons, since: e.needs?.since ?? at };
}
/** A PR flag's dedupe key ("owner/repo#7:<head>:checks", "...#7:MERGED"), split into its PR, flag kind and state. */
export function prNotice(key: string): { pr: string; kind: string; value: string } | null {
  const m = new RegExp(`^(${KEY_PREFIX_SOURCE}):(.+)$`).exec(key);
  if (!m) return null;
  const [, pr, rest] = m;
  if (rest === "MERGED" || rest === "CLOSED") return { pr, kind: "end", value: rest };
  if (rest === "reviewers") return { pr, kind: "reviewers", value: "asked" };
  if (rest.endsWith(":checks")) return { pr, kind: "checks", value: rest.slice(0, -":checks".length) };
  const c = /^(threads|conflict):(.*)$/.exec(rest);
  return c ? { pr, kind: c[1], value: c[2] } : null;
}
/** Whether this entry already notified the state a dedupe key names (no change to the entry). */
export function notifiedBefore(e: Pick<Entry, "seenKeys" | "notified"> | undefined, key: string): boolean {
  if (!e) return false;
  const n = prNotice(key);
  return n ? e.notified?.[n.pr]?.[n.kind] === n.value : e.seenKeys.includes(key);
}
/** Records keys as notified, without flagging: first-run priming and the upgrade backfill. */
export function markNotified(e: Entry, keys: readonly string[]): Entry {
  let out = e;
  for (const key of keys) if (!notifiedBefore(out, key)) { out = { ...out, notified: { ...out.notified ?? {} }, seenKeys: [...out.seenKeys] }; seen(out, key); }
  return out;
}
/** Drops the records of PRs no longer tracked; the same entry when nothing goes (so a quiet tick copies nothing). */
export function pruneNotified(e: Entry, tracked: ReadonlySet<string>): Entry {
  const gone = Object.keys(e.notified ?? {}).filter(pr => !tracked.has(pr));
  const ring = e.seenKeys.filter(k => !prNotice(k));
  if (!gone.length && ring.length === e.seenKeys.length) return e;
  const notified = { ...e.notified ?? {} }; for (const pr of gone) delete notified[pr];
  return { ...e, notified, seenKeys: ring };
}
function seen(e: Entry, key: string): boolean {
  if (notifiedBefore(e, key)) return true;
  const n = prNotice(key);
  if (n) e.notified = { ...e.notified ?? {}, [n.pr]: { ...e.notified?.[n.pr], [n.kind]: n.value } };
  else e.seenKeys = [...e.seenKeys, key].slice(-SEEN_LIMIT);
  return false;
}
/** Permission, error and paused always break a snooze; a plain finish never does. */
const BREAKS: Reason[] = ["permission", "error", "paused", "ci", "review", "pr_closed", "pr_merged"];
/**
 * Reasons that describe the agent's last turn, not an outside fact: a newer turn start from anyone (the developer,
 * another agent, the host resuming it) supersedes them, and a new failure flags again. Outside facts (permission by
 * request, ci, review, reviewers, pr_closed) and the agent's own finish with its ask stay until handled.
 */
export const RUN_STATE_REASONS: readonly Reason[] = ["error", "paused"];
/**
 * Reasons that mirror a PR fact Follow-up observes (red CI, threads or a conflict, no reviewers): they last as long as
 * the fact does. Once no PR of the agent shows it (fixed, merged, reviewers added, or the agent is on it), the flag is
 * withdrawn (`facts_live`), so a merged PR never leaves "Add reviewers" behind. Status invariant outside-fact-is-live.
 */
export const FACT_REASONS: readonly Reason[] = ["ci", "review", "reviewers"];
/** One PR fact that holds now: its flag kind, its event's dedupe key and what the flag says about it. `paused`: its agent is on it, so it asks nobody for now. */
export type StandingFact = { reason: Reason; key: string; detail: string; prKey?: string; paused?: boolean };
/** What each fact flag is told by, as `notified` records it (prNotice). */
const FACT_KINDS: Partial<Record<Reason, readonly string[]>> = { ci: ["checks"], review: ["threads", "conflict"], reviewers: ["reviewers"] };
const factKinds = (needs: Needs | null): string[] => (needs?.reasons ?? []).flatMap(r => FACT_KINDS[r.reason] ?? []);
/** The mark beside a told fact that the developer was done with (Done, or their message): `<kind>:done`. */
const DONE = ":done";
const eachNotified = (e: Entry, f: (kinds: Record<string, string>, pr: string) => Record<string, string>): void => { if (e.notified) e.notified = Object.fromEntries(Object.entries(e.notified).map(([pr, kinds]) => [pr, f(kinds, pr)])); };
const without = (kinds: Record<string, string>, drop: (k: string) => boolean) => Object.fromEntries(Object.entries(kinds).filter(([k]) => !drop(k)));
/** The developer cleared the row: every fact its flags could have named is done with, until it ends or changes. Not the
 * one a flag they keep names: it came after their message. */
function markDone(e: Entry, keep: Needs | null = null): void {
  const flagged = factKinds(e.needs), kept = new Set((keep?.reasons ?? []).flatMap(r => r.key ? [factSlot(r.key)] : []));
  if (flagged.length) eachNotified(e, (kinds, pr) => ({ ...kinds, ...Object.fromEntries(flagged.filter(k => k in kinds && !kept.has(`${pr} ${k}`)).map(k => [k + DONE, kinds[k]!])) }));
}
/** Undo, of one agent or of several at once: what comes back isn't done with. */
export function notDone(notified: Entry["notified"], back: Entry["needs"]): Entry["notified"] {
  const marks = factKinds(back).map(k => k + DONE);
  return notified && marks.length ? Object.fromEntries(Object.entries(notified).map(([pr, kinds]) => [pr, without(kinds, k => marks.includes(k))])) : notified;
}
const doneWith = (notified: Entry["notified"], key: string): boolean => { const n = prNotice(key); return !!n && notified?.[n.pr]?.[n.kind + DONE] === n.value; };
/** A fact by its PR and kind: a repair's push or one resolved thread gives the same red checks or threads a new key. */
const factSlot = (key: string): string => { const n = prNotice(key); return n ? `${n.pr} ${n.kind}` : key; };
/** Whether a done mark outlived its fact: that fact is news again if it comes back. A PR that is `away` (another agent's now, or not followed) keeps its mark: its fact didn't end. */
export const doneOutlived = (notified: Entry["notified"], still: readonly StandingFact[], away: ReadonlySet<string>): boolean => {
  if (!Object.values(notified ?? {}).some(kinds => Object.keys(kinds).some(k => k.endsWith(DONE)))) return false;
  const holds = new Set(still.map(f => factSlot(f.key)));
  return Object.entries(notified!).some(([pr, kinds]) => !away.has(pr) && Object.keys(kinds).some(k => k.endsWith(DONE) && !holds.has(`${pr} ${k.slice(0, -DONE.length)}`)));
};
const needsOf = (reasons: ReasonEntry[]): Needs | null => reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0]! } : null;
/**
 * A flag against the facts that hold now (a-flag-names-a-pr-that-still-asks): the same object while the fact it names
 * asks, one that names another PR's once that one ended or paused, or null when none asks. Any fact of its kind will do,
 * except one the developer was done with: a fact can be told without a flag (its agent was on it, or it ended and came
 * back), and no event tells it again.
 */
export function standingFlag(r: ReasonEntry, still: readonly StandingFact[], notified?: Entry["notified"]): ReasonEntry | null {
  if (!FACT_REASONS.includes(r.reason)) return r;
  const asks = still.filter(f => f.reason === r.reason && !f.paused);
  const key = r.key ?? (r.reason === "reviewers" && r.prKey ? `${r.prKey}:reviewers` : null);
  const named = asks.find(f => key ? factSlot(f.key) === factSlot(key) : f.detail === r.detail);
  if (named && (!key || named.key === key)) return r;
  const next = named ?? asks.findLast(f => !doneWith(notified, f.key));
  if (!next) return null;
  const { prKey: _, ...rest } = r;
  return { ...rest, detail: next.detail, ...(next.prKey ? { prKey: next.prKey } : {}), key: next.key };
}
/** Which of Follow-up's own PR cards ended: the PR it is about has no such fact any more, whatever its agent's other PRs show. A paused one hasn't ended. */
export function endedCardKinds(b: Pick<Brief, "kind" | "moves" | "factsPr"> | null | undefined, live: readonly Reason[], still?: readonly StandingFact[]): ("reviewers" | "review")[] {
  const holds = (pr: string | null | undefined, kinds: readonly Reason[]) => live.some(r => kinds.includes(r)) && (!still || !pr || still.some(f => kinds.includes(f.reason) && prNotice(f.key)?.pr === pr));
  return [...holds(b?.kind === "reviewers" ? reviewersBriefPr(b) : null, ["reviewers"]) ? [] : ["reviewers" as const], ...holds(b?.kind === "review" ? b.factsPr : null, ["ci", "review"]) ? [] : ["review" as const]];
}
/**
 * What a row shows for an agent: a running agent has outlived its last turn's run-state flags and the card that only
 * reported them (`running-is-not-stale`). A card with open questions stays: only the developer closes it.
 */
export function liveFlag<B extends { kind: string; state: string; questionIds?: string[]; at?: string; source?: string; running?: boolean; asks?: boolean }>(status: string, needs: Needs | null, brief: B | null, turnStartedAt: string | null = null, background = false, waiting = false): { needs: Needs | null; brief: B | null } {
  // a-running-command-needs-nobody: the card stays, its flag doesn't count until the command asks, fails or stops.
  if (brief?.state === "open" && runsNow(brief)) needs = withoutReasons(needs, ["finished"]);
  // Paseo 0.16 background work still live: the agent isn't finished yet, so a finish waits (shown, not erased).
  if (background) needs = withoutReasons(needs, ["finished"]);
  // The main agent declared a wait (a working or waiting task in its workspace): a finish that states no ask is that
  // wait, not news, so it waits too (shown again once the task settles). An agent's own ask still flags.
  // Status invariant in-flight-reads-waiting; tests/in-flight-status.test.ts.
  if (waiting && !(brief?.state === "open" && brief.source !== "none" && !["done", "unknown"].includes(brief.kind))) needs = withoutReasons(needs, ["finished"]);
  // Only a flag older than the current turn's start is stale. Paseo can still read "running" for a moment after a
  // turn fails (server/directory.ts keeps a failed agent busy until its re-read), so status alone isn't enough, and
  // without a known turn start nothing is dropped here (the reducer and the load repair cover those turns).
  if (!["running", "initializing"].includes(status) || !turnStartedAt) return { needs, brief };
  const stale = brief?.state === "open" && (brief.kind === "error" || brief.kind === "paused") && !brief.questionIds?.length && !!brief.at && brief.at < turnStartedAt;
  // a-running-agent-is-not-finished: a finish that asked nothing is outlived by the agent's next turn, whoever started
  // it (Follow-up's own message, another agent, a schedule). Shown, not erased: the stored flag stays, and the next turn
  // end replaces it. A finish with a real ask or an open question still stands while the agent works.
  const outlived = finishOutlived(needs, brief, turnStartedAt);
  // Its card goes with it: Home's detail and the chat drew "Finished - No ask stated" above a working agent.
  const outlivedCard = outlived && brief?.state === "open" && (!brief.at || brief.at < turnStartedAt);
  return { needs: withoutRunState(outlived ? withoutFinishBefore(needs, turnStartedAt) : needs, turnStartedAt), brief: stale || outlivedCard ? null : brief };
}
/**
 * A row as the client draws it: without the add-reviewers flags and brief of PRs the agent merges itself. The daemon
 * withdraws those on its next tick; this closes the gap, so the moment a repository flips to No review its asks leave
 * the pill, the inbox row, Home and the panel count together, and come back on Undo. The client inbox store applies it
 * to every row it hands out (client/inbox-store.ts); invariant a-no-review-repo-never-asks-for-review-or-merge.
 */
export function withoutWithdrawnAsks<R extends Pick<InboxRow, "needs" | "brief">>(row: R): R {
  // A flag stored before reasons carried their PR falls back on the add-reviewers brief's PR.
  const briefPr = row.brief ? reviewersBriefPr(row.brief) : null;
  const reasons = row.needs?.reasons.filter(r => { const pr = r.reason === "reviewers" ? r.prKey ?? briefPr : null; return !(pr && agentMergesKey(pr)); });
  const needsGone = !!row.needs && reasons!.length !== row.needs.reasons.length;
  const briefGone = !!row.brief && reviewersBriefWithdrawn(row.brief);
  if (!needsGone && !briefGone) return row;
  const needs = needsGone ? reasons!.length ? { reasons: reasons!, since: reasons!.map(r => r.at).sort()[0] } : null : row.needs;
  return { ...row, needs, brief: briefGone ? null : row.brief };
}
/**
 * Whether a running agent's newer turn outlived this open brief, which asked nothing (no ask in words, no question):
 * every surface reads it as the turn before ("No ask was stated - the agent kept going"), never "Finished - No ask
 * stated" above the work (a-running-agent-is-not-finished). The chat's card reads the stored brief, so it asks this
 * of the agent's inbox row.
 */
export function briefOutlived(b: { kind: string; state: string; source?: string; questionIds?: string[]; at?: string } | null | undefined, row: { status?: string; turnStartedAt?: string | null } | null | undefined): boolean {
  if (!b || b.state !== "open" || !row?.turnStartedAt || !["running", "initializing"].includes(row.status ?? "")) return false;
  if (b.questionIds?.length || !(b.source === "none" || ["done", "unknown"].includes(b.kind))) return false;
  return !b.at || b.at < row.turnStartedAt;
}
/** Whether a running agent's last finish asked nothing: no ask in words (source none, or a done brief), no question. */
export function finishOutlived(needs: Needs | null, brief: { kind: string; state: string; source?: string; questionIds?: string[] } | null, turnStartedAt: string): boolean {
  if (!needs?.reasons.some(r => r.reason === "finished" && r.at < turnStartedAt)) return false;
  if (brief?.state !== "open") return true;
  return !brief.questionIds?.length && (brief.source === "none" || ["done", "unknown"].includes(brief.kind));
}
function withoutFinishBefore(needs: Needs | null, before: string): Needs | null {
  if (!needs) return null;
  const reasons = needs.reasons.filter(r => !(r.reason === "finished" && r.at < before));
  return reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0] } : null;
}
export function withoutReasons(needs: Needs | null, drop: readonly Reason[]): Needs | null {
  if (!needs) return null;
  const reasons = needs.reasons.filter(r => !drop.includes(r.reason));
  if (reasons.length === needs.reasons.length) return needs;
  return reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0] } : null;
}
const raisedSince = (needs: Needs | null, since: string): Needs | null => {
  const reasons = (needs?.reasons ?? []).filter(r => r.at >= since);
  return reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0] } : null;
};
/** The permission flag an answer clears. */
export const resolvedBy = (event: { requestId: string; at?: string }) => (r: Pick<ReasonEntry, "dedupeKey" | "at">): boolean =>
  r.dedupeKey === `permission:${event.requestId}` && (!event.at || r.at === event.at);
/** Drop the run-state flags a newer turn has outlived (all of them without `before`); null when nothing is left. */
/**
 * Follow-up's own inference that steps aside for another plugin's word (invariant 262): `paused`, read from a guard's
 * state. While a live alert names the agent (`follow.attention-set` with its agentId), the plugin that owns the hold
 * already says what it needs, so the row and the card say it once, in the alert's words: the paused reason and an open
 * paused brief are left out. Read-time only: the stored flag stays, and applies again once the alert is gone.
 */
export const ALERT_OWNED_REASONS: readonly Reason[] = ["paused"];
export function besideAlert<B extends { kind: string; state: string }>(live: { needs: Needs | null; brief: B | null }): { needs: Needs | null; brief: B | null } {
  return { needs: withoutReasons(live.needs, ALERT_OWNED_REASONS), brief: live.brief && live.brief.state === "open" && ALERT_OWNED_REASONS.includes(live.brief.kind as Reason) ? null : live.brief };
}
export function withoutRunState(needs: Needs | null, before?: string): Needs | null {
  if (!needs) return null;
  const reasons = needs.reasons.filter(r => !RUN_STATE_REASONS.includes(r.reason) || (before !== undefined && r.at >= before));
  if (reasons.length === needs.reasons.length) return needs;
  return reasons.length ? { reasons, since: reasons.map(r => r.at).sort()[0] } : null;
}

/**
 * Apply one event to one agent's entry (design section 2.3). Returns the next entry; the input is not mutated.
 * Throws StaleSignOff when a sign-off carries a seq that moved, so an offline replay never clears newer news.
 */
/**
 * newest-brief-decides (2026-11-13, beta.4 live): an agent's turn said nothing (source none, "No ask stated"), and
 * every later turn said needs_you kind=done, yet the old finish flag and its brief stayed open for hours: a quiet
 * finish kept any older open flag, and only a message from the developer clears needs. The agent's own done resolves
 * an older "finished" flag unless its brief is still a live ask (an unanswered decision, action or review).
 */
function resolveStaleFinish(e: Entry): void {
  if (!e.needs || briefAsks(e.brief, e)) return;
  const reasons = e.needs.reasons.filter(r => r.reason !== "finished");
  if (reasons.length === e.needs.reasons.length) return;
  e.needs = reasons.length ? { ...e.needs, reasons } : null;
  if (!e.needs) e.snooze = null;
}

/**
 * A private copy of a JSON value. `prev` may be a store mutation's draft view of an entry (server/cow.ts: copied only
 * when changed), which structuredClone refuses; JSON is what the inbox saves, so the fallback loses nothing.
 */
const plainCopy = <T>(v: T): T => { try { return structuredClone(v); } catch { return JSON.parse(JSON.stringify(v)) as T; } };

export function reduce(prev: Entry, event: InboxEvent, now: string): Entry {
  const e: Entry = plainCopy(prev);
  const before = JSON.stringify(e);
  const flag = (reason: Reason, detail: string, dedupeKey: string, extra: { prKey?: string; title?: string; key?: string } = {}) => {
    if (e.goneAt) return;
    add(e, reason, detail, dedupeKey, now, extra);
    e.lastEventAt = now;
    const wake = BREAKS.includes(reason) || e.snooze?.until === "next-event";
    if (e.snooze && wake) e.snooze = null;
  };
  switch (event.type) {
    case "turn_end":
      e.lastEventAt = now;
      // Invariant 494: only the newest turn end says whether the agent waits on its provider's quota.
      if (event.outcome === "canceled" && event.quota) e.quota = { at: now, provider: event.quota.provider, resetsAt: event.quota.resetsAt };
      else if (e.quota) e.quota = null;
      // A second refusal while Smart Session is at it changes nothing; any other turn end says the compaction is over.
      if (event.outcome === "canceled" && event.compacting) e.compacting ??= { by: "smart-session", turnId: event.compacting.turnId, at: now, message: event.compacting.message, held: null };
      // Follow-up's own ends only by what its /compact did (server/full-conversations.ts), never by another turn's end.
      else if (e.compacting && (event.outcome === "failed" || event.outcome === "completed" && e.compacting.by !== "follow-up")) e.compacting = null;
      if (event.outcome === "completed") {
        // #1, #1b. D2 mute absorbs one finish; "Don't flag finishes" and D3 delegated agents skip it.
        if (e.muteTurn) { e.muteTurn = false; break; }
        // F7: "Nothing needed" and still-running turns add nothing. An older ask the developer hasn't answered stays.
        // newest-brief-decides: an older finish that asked nothing ("No ask stated") is resolved by the agent's done.
        if (event.quiet) {
          if (event.done) resolveStaleFinish(e);
          // invariant 281: a turn the developer started that the agent declared done is an update for them.
          if (event.done && event.asked && e.enable_finish_flags && !event.delegated) flag("finished", event.detail, "finished");
          break;
        }
        if (!e.enable_finish_flags) break;
        if (event.delegated && !event.hasAsk) {
          // Its open card still waits on a stored question, and only the answer closes that (brief-follows-questions): a
          // finish flagged now would bring a card that asks nothing, which no surface draws (quietFinish). One whose command
          // has an end to tell stays too: that reaches the agent through its open card alone.
          if (e.brief?.state === "open" && (e.brief.questionIds.length || event.commandPending)) break;
          // A delegated child's finish is its parent's to read, and one that moved on takes the finish of its older ask along.
          // An archived one keeps its ask for its return.
          if (!e.lastTomMessageAt) {
            if (event.moved && !e.goneAt) { e.needs = withoutReasons(e.needs, ["finished"]); if (!e.needs) e.snooze = null; }
            break;
          }
        }
        flag("finished", event.detail, "finished");
      } else if (event.outcome === "failed") flag("error", event.detail, "error"); // #2
      else if (event.guard === "attention") flag("paused", event.detail, "paused"); // #3b -> #7
      // #3: the developer's own interrupt, or a Session Guard pause that will resume by itself.
      break;
    case "message":
      // #11 clears everything. #12 automation changes nothing, except that its turn supersedes the last turn's
      // failure or pause (RUN_STATE_REASONS): the agent is running again.
      // Invariant 280: an open card that asks keeps its row through the developer's message (cardHoldsRow): a chat
      // message settles nothing, so only its run-state flags go; Done, the card's Reply or record_answer clear it.
      if (e.quota && !(event.since && e.quota.at >= event.since)) e.quota = null; // invariant 494: the agent runs again.
      if (event.from === "tom") { const holds = cardHoldsRow(e.brief), kept = holds ? withoutRunState(e.needs, event.since) : event.since ? raisedSince(e.needs, event.since) : null; if (!holds) markDone(e, kept); e.needs = kept; e.snooze = null; e.muteTurn = false; e.dismissedAsk = null; e.lastTomMessageAt = now; }
      else { e.needs = withoutRunState(e.needs, event.since); if (!e.needs) e.snooze = null; }
      break;
    case "permission": flag("permission", event.detail, `permission:${event.requestId}`); break; // #4
    case "permission_resolved": // #5, D1: answering is attending.
      if (e.needs) {
        const reasons = e.needs.reasons.filter(r => !resolvedBy(event)(r));
        e.needs = reasons.length ? { ...e.needs, reasons } : null;
        if (!e.needs) e.snooze = null;
      }
      break;
    case "crash": flag("error", event.detail, "error"); break; // #6
    case "paused": if (!e.goneAt && !seen(e, `paused:${event.pauseId}`)) flag("paused", event.detail, "paused"); break; // #7
    case "ci": if (!seen(e, event.dedupeKey) && !event.suppressed) flag("ci", event.detail, "ci", { key: event.dedupeKey }); break; // #8
    case "review": if (!seen(e, event.dedupeKey) && !event.suppressed) flag("review", event.detail, "review", { key: event.dedupeKey }); break; // #9
    case "reviewers": if (!seen(e, event.dedupeKey)) flag("reviewers", event.detail, "reviewers", { prKey: event.prKey, key: event.dedupeKey }); break;
    case "facts_live": {
      const dead = FACT_REASONS.filter(r => !event.live.includes(r));
      const away = new Set(event.unfollowed);
      // A done mark ends with its fact. "reviewers" has no newer key to come back under, so what was told goes with it.
      if (event.still) { const holds = new Set(event.still.map(f => factSlot(f.key))); eachNotified(e, (kinds, pr) => away.has(pr) ? kinds : without(kinds, k => (k.endsWith(DONE) || k === "reviewers" && k + DONE in kinds) && !holds.has(`${pr} ${k.replace(DONE, "")}`))); }
      if (e.needs) {
        const flagged = factKinds(e.needs);
        // A PR that no longer asks may ask again (Undo on No review, reviewers removed): forget its key, so the same PR
        // can. CI and threads key on the head or the threads, so a new fact already has a new key.
        const asking = new Set((event.still ?? []).filter(f => f.reason === "reviewers").map(f => prNotice(f.key)?.pr));
        if (flagged.includes("reviewers") && (event.still || dead.includes("reviewers"))) eachNotified(e, (kinds, pr) => asking.has(pr) || away.has(pr) && kinds["reviewers" + DONE] === kinds.reviewers ? kinds : without(kinds, k => k === "reviewers"));
        // Stop following withdrew the flag, not its fact: forget the notified state of those PRs' withdrawn kinds, so
        // following again flags a still-current conflict, red head or threads once (invariant 1142). Merged/closed stay,
        // and so does what the developer was done with. The same for a PR another agent took over, once it comes back.
        if (away.size) eachNotified(e, (kinds, pr) => away.has(pr) ? without(kinds, k => k !== "reviewers" && flagged.includes(k) && kinds[k + DONE] !== kinds[k]) : kinds);
        e.needs = event.still ? needsOf(e.needs.reasons.flatMap(r => standingFlag(r, event.still!, e.notified) ?? [])) : withoutReasons(e.needs, dead);
        if (!e.needs) e.snooze = null;
      }
      break;
    }
    case "ask_ended": {
      const brief = e.brief;
      if (brief?.state !== "open" || brief.id !== event.briefId || brief.questionIds.length || !brief.flagged || !e.needs) break;
      const reasons = e.needs.reasons.filter(r => r.reason !== "finished" || r.at !== brief.at);
      if (reasons.length === e.needs.reasons.length) break;
      e.needs = reasons.length ? { ...e.needs, reasons } : null;
      if (!e.needs) e.snooze = null;
      break;
    }
    case "ask_back":
      if (closedByFollowUp(e.brief, event.briefId)) add(e, "finished", e.brief!.ask, `ask:${event.briefId}`, e.brief!.at);
      break;
    case "pr_closed": // #10, and a "until this PR merges" snooze wakes here.
      if (!seen(e, event.dedupeKey)) {
        if (e.snooze?.until === `pr:${event.prKey}`) e.snooze = null;
        // pr-label-matches-state: a merge flags as merged; a-merge-the-agent-made-never-flags-the-developer: quiet flags nothing.
        const merged = event.merged ?? / merged$/.test(event.detail);
        if (!event.quiet) flag(merged ? "pr_merged" : "pr_closed", event.detail, merged ? "pr_merged" : "pr_closed", { prKey: event.prKey, title: event.title });
      }
      break;
    case "sign_off": { // #13
      if (event.seq !== undefined && event.seq !== e.seq) throw new StaleSignOff();
      if (e.needs || e.snooze) e.undo = { kind: "sign_off", seq: e.seq + 1, prev: e.needs, prevSnooze: e.snooze, set: null, expires: new Date(Date.parse(now) + UNDO_MS).toISOString() };
      markDone(e); e.needs = null; e.snooze = null; e.signedOffAt = now;
      if (event.muteTurn) e.muteTurn = true;
      if (event.dismissed && e.brief?.ask) e.dismissedAsk = { ask: e.brief.ask, kind: e.brief.kind, at: now };
      break;
    }
    case "undo": { // #14
      const u = e.undo;
      if (!u || Date.parse(u.expires) < Date.parse(now)) break;
      if (u.kind === "snooze") {
        if (e.snooze && u.set && e.snooze.until === u.set.until && e.snooze.at === u.set.at) e.snooze = u.prevSnooze;
        e.undo = null;
        break;
      }
      e.notified = notDone(e.notified, u.prev);
      if (!e.needs) { e.needs = u.prev; e.snooze = u.prevSnooze; }
      else if (u.prev) {
        // Something new flagged since: keep it and bring the signed-off reasons back too.
        const keys = new Set(e.needs.reasons.map(r => r.dedupeKey));
        e.needs = { reasons: [...u.prev.reasons.filter(r => !keys.has(r.dedupeKey)), ...e.needs.reasons], since: u.prev.since < e.needs.since ? u.prev.since : e.needs.since };
      }
      e.undo = null; e.signedOffAt = null; e.muteTurn = false; e.dismissedAsk = null;
      break;
    }
    case "snooze": // #15, and #15b: Later is undoable like a sign-off.
      if (e.needs && !e.goneAt) {
        const set = { until: event.until, at: now };
        e.undo = { kind: "snooze", seq: e.seq + 1, prev: e.needs, prevSnooze: e.snooze, set, expires: new Date(Date.parse(now) + UNDO_MS).toISOString() };
        e.snooze = set;
      }
      break;
    case "unsnooze": if (e.snooze && e.needs) e.snooze = null; break; // #15c
    case "tick": // #16, plus housekeeping.
      if (e.snooze && /^\d{4}-/.test(e.snooze.until) && Date.parse(e.snooze.until) <= Date.parse(now)) e.snooze = null;
      if (e.undo && Date.parse(e.undo.expires) < Date.parse(now)) e.undo = null;
      break;
    case "open": break; // #17: opening, reading, switching away and Paseo's read state change nothing.
    case "archive": if (!e.goneAt) e.goneAt = now; break; // #18
    case "unarchive": if (e.goneAt && Date.parse(now) - Date.parse(e.goneAt) <= GONE_MS) e.goneAt = null; break;
    case "reopen":
      if (!e.goneAt) break;
      if (Date.parse(now) - Date.parse(e.goneAt) > GONE_MS) { e.needs = null; e.snooze = null; }
      e.goneAt = null;
      if (event.outlived) { e.quota = null; e.needs = withoutRunState(e.needs); if (!e.needs) e.snooze = null; }
      break;
    case "set_finish_flags": e.enable_finish_flags = event.value; break;
    case "reconcile": // #20
      if (e.enable_finish_flags) flag("finished", event.detail, "finished");
      break;
  }
  if (JSON.stringify(e) !== before) e.seq = prev.seq + 1;
  return e;
}

/** True once a gone entry is past its 7-day keep. */
export const expired = (e: Entry, now: number) => !!e.goneAt && now - Date.parse(e.goneAt) > GONE_MS;

export function displayReason(needs: Needs | null): ReasonEntry | null {
  if (!needs?.reasons.length) return null;
  return [...needs.reasons].sort((a, b) => reasonRank(a.reason) - reasonRank(b.reason) || a.at.localeCompare(b.at))[0];
}

/** D9: by urgency group, then oldest first, so the longest wait floats up. Ties break on id for stability. */
export function compareNeeds(a: { agentId: string; needs: Needs | null }, b: { agentId: string; needs: Needs | null }): number {
  const ra = displayReason(a.needs), rb = displayReason(b.needs);
  const ua = ra ? reasonRank(ra.reason) : REASONS.length, ub = rb ? reasonRank(rb.reason) : REASONS.length;
  return ua - ub || (a.needs?.since ?? "").localeCompare(b.needs?.since ?? "") || a.agentId.localeCompare(b.agentId);
}

/** "12m", "3h", "2d": the compact age the rows and the composer control show. */
export function age(iso: string | null | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * A wall-clock time (day offset from today, hour) in an IANA timezone, as an instant. Two passes settle the zone's
 * offset, including across a daylight-saving change between now and then.
 */
function zonedAt(now: Date, timeZone: string, dayOffset: number, hour: number): Date {
  const parts = (t: Date) => Object.fromEntries(dateFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(t).map(p => [p.type, Number(p.value)])) as Record<string, number>;
  const offset = (t: Date) => { const p = parts(t); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t.getTime() / 1000) * 1000; };
  const today = parts(now);
  const wall = Date.UTC(today.year, today.month - 1, today.day + dayOffset, hour, 0, 0);
  let at = wall - offset(new Date(wall));
  at = wall - offset(new Date(at));
  return new Date(at);
}

/** Whether a string names a timezone this runtime knows ("Asia/Jerusalem", "UTC"). */
export function isTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; }
}

/**
 * Snooze presets offered by "Later...". Times are local to the device that picks them, or, given `timeZone`, to that
 * zone: the daemon resolves an agent tool's "tonight"/"tomorrow" in the developer's timezone (the one their Follow-up
 * client last reported), not the host's, which is often UTC.
 */
export function snoozeUntil(choice: "hour" | "tonight" | "tomorrow" | "next-event", now: Date, timeZone?: string | null): string {
  if (choice === "next-event") return "next-event";
  if (choice === "hour") return new Date(now.getTime() + 3_600_000).toISOString();
  if (isTimeZone(timeZone)) {
    if (choice === "tonight") { const d = zonedAt(now, timeZone, 0, 18); return (d > now ? d : zonedAt(now, timeZone, 1, 18)).toISOString(); }
    return zonedAt(now, timeZone, 1, 9).toISOString();
  }
  const d = new Date(now);
  if (choice === "tonight") { d.setHours(18, 0, 0, 0); if (d <= now) d.setDate(d.getDate() + 1); return d.toISOString(); }
  d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.toISOString();
}

/**
 * The words the snooze tools accept ("1h", "hour", "tonight", "tomorrow", "next-event", "pr:<repo#n>", an ISO time) as
 * what a snooze stores: an ISO time or a wake word. Null for anything else. A raw "1h" stored as-is never woke.
 * `timeZone`: where "tonight" and "tomorrow" are (snoozeUntil).
 */
export function resolveUntil(until: string, now: Date, timeZone?: string | null): string | null {
  const u = until.trim().toLowerCase();
  if (u === "1h" || u === "hour") return snoozeUntil("hour", now);
  if (u === "tonight" || u === "tomorrow" || u === "next-event") return snoozeUntil(u, now, timeZone);
  // The key as validated (parsePrKey trims), so the stored `pr:<key>` matches the merge's key exactly and wakes it.
  const key = u.startsWith("pr:") ? until.trim().slice(3).trim() : "";
  if (key && parsePrKey(key)) return `pr:${key}`;
  return /^\d{4}-\d{2}-\d{2}T/.test(until.trim()) && Number.isFinite(Date.parse(until)) ? new Date(until).toISOString() : null;
}

/**
 * The Later group's time column: when the row comes back, short. "in 25m", "in 2h" within three hours, then "18:00",
 * "tomorrow 09:00", "Tue 09:00"; "next event"; "#12 merges". "now" once the time has passed and the row hasn't moved yet.
 */
export function wakeShort(until: string | null | undefined, now: number): string {
  if (!until) return "";
  if (until === "next-event") return "next event";
  if (until.startsWith("pr:")) return `${prRef(until)} merges`;
  const at = Date.parse(until);
  if (!Number.isFinite(at)) return "";
  const m = Math.ceil((at - now) / 60_000);
  if (m <= 0) return "now";
  if (m < 60) return `in ${m}m`;
  if (m < 180) return `in ${Math.floor(m / 60)}h`;
  return wakeLabel({ until, at: new Date(now).toISOString() }, now);
}

/** "Back at 22:19", "Back tomorrow 09:00", "Back at the next event", "Back when #12 merges": a Later row's return, as a sentence. */
export function backLabel(until: string, now: number): string {
  const w = wakeLabel({ until, at: new Date(now).toISOString() }, now);
  if (!w) return "In Later";
  return w === "next event" ? "Back at the next event" : /^\d/.test(w) ? `Back at ${w}` : `Back ${w}`;
}

export function wakeLabel(snooze: Snooze, now: number): string {
  if (snooze.until === "next-event") return "next event";
  if (snooze.until.startsWith("pr:")) return `when ${prRef(snooze.until)} merges`;
  const at = new Date(snooze.until);
  if (!Number.isFinite(at.getTime())) return "";
  const sameDay = new Date(now).toDateString() === at.toDateString();
  const next = new Date(now); next.setDate(next.getDate() + 1);
  const time = dateText(at, [], { hour: "2-digit", minute: "2-digit", hour12: false });
  // "Tomorrow 09:00" reads back as "tomorrow 09:00", not the weekday the developer has to work out.
  return sameDay ? time : next.toDateString() === at.toDateString() ? `tomorrow ${time}` : `${dateText(at, [], { weekday: "short" })} ${time}`;
}

/** An optimistic action queued while the host was unreachable. */
export type PendingAction = { agentId: string; seq: number; action: "sign_off" };
/**
 * Replay queued sign-offs after reconnecting. A sign-off whose entry moved on (a newer event arrived)
 * is dropped and reported, so the developer sees what came back instead of it vanishing.
 */
export function replay(pending: PendingAction[], entries: Record<string, Entry>, now: string): { entries: Record<string, Entry>; applied: string[]; cameBack: string[] } {
  const next = { ...entries }; const applied: string[] = []; const cameBack: string[] = [];
  for (const p of pending) {
    const e = next[p.agentId];
    if (!e) continue;
    try { next[p.agentId] = reduce(e, { type: "sign_off", seq: p.seq }, now); applied.push(p.agentId); }
    catch (error) { if (error instanceof StaleSignOff) cameBack.push(p.agentId); else throw error; }
  }
  return { entries: next, applied, cameBack };
}

/** What the list RPC returns per root agent. Agent facts come from Paseo; the flag comes from the store. */
export const inboxRowSchema = lazySchema(() => z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string(),
  workspaceTitle: z.string().nullable(),
  /** More than one agent of the workspace reports for itself (a child with an alert of its own too), so a row reads "Workspace > Agent". */
  multiRoot: z.boolean(),
  status: z.string(),
  delegatedFrom: z.string().nullable(),
  /** Session Guard "waiting" pause: shown on the Running row, not a flag. */
  resumesAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  needs: needsSchema.nullable(),
  snooze: snoozeSchema.nullable(),
  signedOffAt: z.string().nullable(),
  undoable: z.boolean(),
  seq: z.number().int(),
  muteTurn: z.boolean(),
  enable_finish_flags: z.boolean(),
  /** The open or collapsed brief's one-liner, so every surface says the same thing (section 4). */
  brief: z.object({ kind: z.enum(BRIEF_KINDS), source: z.enum(BRIEF_SOURCES), state: z.enum(BRIEF_STATES), ask: z.string(), questionIds: z.array(z.string()).optional(), at: z.string().optional(),
    /** An add-reviewers brief's PR, so the client withdraws it with the PR's reviewers flag (`withoutWithdrawnAsks`). */ prKey: z.string().optional(),
    /** Still needed? asks about it (Brief.quiet). */ quiet: z.boolean().optional(),
    /** When its command last started, asked or ended (`run-on-the-card`): an open card reads its brief again when this moves. */ commandAt: z.string().optional(),
    /** Its command runs now, so no row offers Done. */ running: z.boolean().optional(), /** And waits for the developer. */ asks: z.boolean().optional(), /** The command that runs. */ command: z.string().optional() }).nullable().optional(),
  /** When the agent's current turn started, if the worker saw it start (status invariant running-is-not-stale). */
  turnStartedAt: z.string().nullable().optional(),
  /** Paseo 0.16: the agent's live background work (shells, tasks); absent means none or a 0.15 host. */
  backgroundWork: z.number().int().positive().optional(),
  /**
   * Invariant 494: the agent's last turn stopped at its provider's usage limit. Home lists it under Waiting on others
   * ("Waiting for provider quota - resets 15:40"), never Needs you or Catch up. `hint`: the quiet Smart Session line.
   */
  quota: z.object({ provider: z.enum(["claude", "codex"]), resetsAt: z.string().nullable(), hint: z.enum(["none", "settings", "readme"]) }).nullable().optional(),
  /** Its full conversation is being compacted: the row says "Compacting" and asks nothing. */
  compacting: z.boolean().optional(),
  /**
   * The main agent's load (docs/coordination.md section 3), only while its messages from agents in the last hour are at
   * or above `threshold`: those turns' start times and the rest's (ms). The line counts them on its own clock, so the
   * phrase leaves on time with no new read.
   */
  load: z.object({ threshold: z.number(), agents: z.array(z.number()).max(LOAD_TURNS_MAX), other: z.array(z.number()).max(LOAD_TURNS_MAX) }).optional(),
}));
export type InboxRow = z.infer<typeof inboxRowSchema>;

/**
 * A quiet finish (one-ask-reads-the-same-everywhere): a flag that is only "finished" with no ask stated, from an agent
 * that doesn't speak for its workspace: a child started from another workspace (`delegatedFrom`; its parent reports
 * for it) or a contributor (a root agent beside the workspace's main agent; the workspace's row reports for it). No
 * surface draws it as a Needs-you row or counts it; the Agents section shows the agent idle. An ask, an error, a pause
 * or a permission keeps the agent's own row.
 */
export function quietFinish(row: Pick<InboxRow, "agentId" | "needs" | "brief" | "delegatedFrom">, mainAgentId: string | null | undefined): boolean {
  if (!row.needs?.reasons.length || row.needs.reasons.some(r => r.reason !== "finished")) return false;
  if (row.brief && row.brief.state === "open" && briefAsks(row.brief, row)) return false;
  return !!row.delegatedFrom || (!!mainAgentId && row.agentId !== mainAgentId);
}

/** Reasons an agent's own turn raises. The others but "finished" are about its PRs, and its next turn settles none of them. */
const TURN_REASONS: readonly Reason[] = ["permission", ...RUN_STATE_REASONS];
/**
 * A same-workspace child whose own entry holds an alert from its turns nobody handled yet (a permission, a failure, a
 * pause or its own open ask), recorded while no parent could take it. Until it is handled the child is its own root for
 * turns, permissions and pauses, so the events that would clear the alert reach the entry that holds it. A finish alone
 * is the parent's to report, and a flag about the child's PR neither draws a row nor moves the child's turns off its
 * parent. An archived entry takes no flag, so it holds nothing.
 */
export const holdsOwnAlert = (e: Pick<Entry, "needs" | "brief" | "goneAt"> | undefined): boolean =>
  !!e?.needs && !e.goneAt && (e.needs.reasons.some(r => TURN_REASONS.includes(r.reason))
    || e.needs.reasons.some(r => r.reason === "finished") && e.brief?.source === "agent" && briefAsks(e.brief, e));
/** What a subagent's row shows: the alert it holds, never a flag or Follow-up's card about its PR. */
export const ownAlert = (e: Entry): Entry => ({ ...e, brief: e.brief?.source === "followup" ? null : e.brief,
  needs: withoutReasons(e.needs, REASONS.filter(r => r !== "finished" && !TURN_REASONS.includes(r))) });

/** An inbox row's agent is at work (invariant 240): the one rule Home's running count and the view's "N working" read. */
export const agentRunning = (row: Pick<InboxRow, "status">): boolean => row.status === "running" || row.status === "initializing";

export type Section = "needs" | "later" | "running" | "signed";
export function sectionOf(row: InboxRow, now: number): Section | null {
  if (row.needs && !row.snooze) return "needs";
  if (row.needs && row.snooze) return "later";
  if (["running", "initializing"].includes(row.status) || row.resumesAt) return "running";
  if (row.signedOffAt && now - Date.parse(row.signedOffAt) < 24 * 3_600_000 && new Date(row.signedOffAt).toDateString() === new Date(now).toDateString()) return "signed";
  return null;
}

// ---------- briefs from closed agents (briefs-from-closed-agents) ----------
//
// 2026-11-22, live: 49 agents flagged in Needs you, 42 of them closed. A closed agent's "No ask stated" or "finished"
// flag asked nothing and nobody was left to read an answer; two sat in workspaces archived 13 days before.

/**
 * A closed agent's row as the lists of asks read it (old-asks-join-still-needed): without the card Still needed? asks about
 * and the finish that brought it, so its other reasons (red checks, a merge) speak for the row and the ask shows once. Its workspace's own view reads the card.
 */
export const withoutQuietAsk = <R extends Pick<InboxRow, "status" | "brief" | "needs">>(row: R): R => row.brief?.quiet && row.status === "closed" ? { ...row, brief: null, needs: withoutReasons(row.needs, ["finished"]) } : row;
/** A closed agent's ask folds into Home's Older group after this long without a new flag or brief. */
export const OLDER_AFTER_MS = 3 * 24 * 3_600_000;
/** Flags that report, never ask: with no asking brief, a closed agent flagged only for these asks nothing. */
const REPORT_REASONS: readonly Reason[] = ["finished", "pr_merged", "pr_closed"];
export type FlagFate = "show" | "drop" | "older";
/**
 * Invariant briefs-from-closed-agents: what Needs you does with a flagged agent that can't be waiting on the developer.
 * - drop: its workspace is archived or gone from Paseo's list (and the agent isn't running), or the agent is closed
 *   and its flag asks nothing (no brief that asks, no question, only finished or PR-closed/merged flags);
 *   An old ask Still needed? took over counts as none here;
 * - older: the agent is closed and nothing new came for 3 days; Home folds it into Older, and it comes back the
 *   moment the agent runs again or a new flag comes;
 * - show: everything else, including every running or idle agent's ask.
 * Never stored: the flag and its brief stay, so `inbox_list` still lists them (quiet). Dropping a row never hides a workspace
 * item (an open question, a task): Home shows the workspace's own row for those.
 */
export function flagFate(row: Pick<InboxRow, "status" | "needs" | "brief" | "workspaceId" | "workspaceTitle">, now: number, archivedWorkspace = false): FlagFate {
  if (!row.needs || ["running", "initializing"].includes(row.status)) return "show";
  if (row.workspaceId && (archivedWorkspace || row.workspaceTitle === null)) return "drop";
  if (row.status !== "closed") return "show";
  // An old ask is asked about in Still needed? (shared/outdated-closes.ts): here the flag stands on its other reasons.
  const b = row.brief?.state === "open" && !row.brief.quiet ? row.brief : null;
  const asks = !!b && (!!b.questionIds?.length || (b.source !== "none" && b.kind !== "done" && b.kind !== "unknown"));
  if (!asks && row.needs.reasons.every(r => REPORT_REASONS.includes(r.reason))) return "drop";
  const last = Math.max(...row.needs.reasons.map(r => Date.parse(r.at)), b?.at ? Date.parse(b.at) : 0);
  return now - last > OLDER_AFTER_MS ? "older" : "show";
}

/** The rows of one section in display order. Needs you follows D9; the others put the newest first. */
export function sectionRows(rows: InboxRow[], section: Section, now: number): InboxRow[] {
  const picked = rows.filter(r => sectionOf(r, now) === section);
  if (section === "needs") return picked.sort(compareNeeds);
  if (section === "later") return picked.sort((a, b) => (a.snooze!.until).localeCompare(b.snooze!.until));
  if (section === "signed") return picked.sort((a, b) => (b.signedOffAt ?? "").localeCompare(a.signedOffAt ?? ""));
  return picked.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
}

/**
 * "Sign off & next" opens the top of Needs you, never the row below, so it can't walk past a permission. Only a row
 * Home shows is next (briefs-from-closed-agents): a row `flagFate` drops or folds into Older never is. `archived` holds
 * the archived workspaces' ids, as Home reads them from tracked state. `keep` is Display's filters (shared/filters.ts): next never
 * leaves them, so "& next" opens the next ask they keep, never a row the list hides.
 */
export function nextAfter(rows: InboxRow[], currentAgentId: string | null, now: number, archived: ReadonlySet<string> = new Set(), keep: (r: InboxRow) => boolean = () => true): InboxRow | null {
  return sectionRows(rows, "needs", now).find(r => r.agentId !== currentAgentId && flagFate(r, now, !!r.workspaceId && archived.has(r.workspaceId)) === "show" && keep(r)) ?? null;
}

/**
 * Title for a row: "Workspace > Agent" only when more than one agent of the workspace reports for itself, and only when the agent's
 * name says something the workspace's doesn't ("Retry failed card payments > Retry failed card payments" said it twice).
 */
export function rowTitle(row: Pick<InboxRow, "title" | "workspaceTitle" | "multiRoot">): { primary: string; agent: string | null } {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  if (row.multiRoot && row.workspaceTitle) return { primary: row.workspaceTitle, agent: same(row.title, row.workspaceTitle) ? null : row.title };
  return { primary: row.workspaceTitle || row.title, agent: null };
}

/**
 * The inbox event for a registered PR that left OPEN, or null while it is open (or unread). One place for the rule, so
 * the worker (server/inbox.ts followUpEvents) and the status invariants agree: a merge is `merged`, and a merge the
 * agent made itself (register_pr agentMerges, or any merge in a No review repository: `agentMerges`) or the repository's
 * maintainers made (the developer can't merge there: `whoMerges`) is `quiet`.
 */
export function prEndEvent(pr: { key: string; repo: string; number: number; agentMerges?: boolean; snapshot: { state: string; complete: boolean; title?: string; maintainersMerge?: boolean } | null }): Extract<InboxEvent, { type: "pr_closed" }> | null {
  const s = pr.snapshot;
  if (!s?.complete || (s.state !== "MERGED" && s.state !== "CLOSED")) return null;
  const merged = s.state === "MERGED";
  return { type: "pr_closed", dedupeKey: `${pr.key}:${s.state}`, detail: `${refOf(pr.repo, pr.number)} ${merged ? "merged" : "closed"}`, prKey: pr.key, merged, ...(s.title ? { title: s.title } : {}), ...(merged && !developerMerges(pr) ? { quiet: true } : {}) };
}

/**
 * The PRs known merged or closed: every tracked copy of the PR read it ended (an unread copy keeps it open). Each maps
 * to GitHub's newest close time any copy read (`closedAt`), -Infinity when none has one.
 */
export function endedPrs(workspaces: readonly { enable_tracking: boolean; archived: boolean; prs: readonly (Parameters<typeof prEndEvent>[0] & { error: string | null; snapshot: { closedAt?: string | null } | null })[] }[]): Map<string, number> {
  const ended = new Map<string, number>();
  const unknownOrOpen = new Set<string>();
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    for (const pr of w.prs) {
      if (realPrError(pr.error) || !prEndEvent(pr)) { unknownOrOpen.add(pr.key); continue; }
      ended.set(pr.key, Math.max(ended.get(pr.key) ?? -Infinity, Date.parse(pr.snapshot?.closedAt ?? "") || -Infinity));
    }
  }
  for (const key of unknownOrOpen) ended.delete(key);
  return ended;
}

/**
 * Whether a needs_you ask restates one the developer dismissed (dismissing-anything-in-needs-you-sends-the-agent-nothing):
 * the same words once case, punctuation and spacing are set aside. A different ask is news and flags as usual.
 */
export function sameAsk(a: string, b: string): boolean {
  return !!plainWords(a) && plainWords(a) === plainWords(b);
}
/** What needs_you tells an agent whose restated ask the developer had dismissed. */
export const DISMISSED_ASK_NOTE = "The developer dismissed this ask: it no longer needs them, so it wasn't flagged again and nothing was sent. Don't raise it again; if something really changed, say what changed in a new ask.";

/**
 * An agent's subagents by Paseo's parentAgentId, any depth (invariant 221): `live` its unsettled ones, not closed (Paseo's
 * idle unload ends a finished subagent, never archives it; invariant 271), `all` every live (not archived) one, closed
 * ones included (the "Show all N" count). follow.agent-tree lists them.
 */
export const subagentCountSchema = lazySchema(() => z.object({ live: z.number().int().nonnegative(), all: z.number().int().positive(),
  /**
   * How many descendants (any depth) are in each of Paseo's live states (shared/agent-tree.ts `stateOf`): the agents
   * pill's counts, read from the list the pill already polls. Absent on older workers and when none is live.
   */
  states: z.object({ needs_input: z.number().int().positive().optional(), failed: z.number().int().positive().optional(), working: z.number().int().positive().optional(), waiting: z.number().int().positive().optional() }).optional() }));
/**
 * Every agent's subagent counts by agent id (follow.inbox-list `subagents`); an agent with none is absent. Kept apart
 * from the inbox rows (invariant 316, a-subagent-count-is-the-tree-s): a row exists only while its agent is flagged,
 * running or signed off today, and the count doesn't depend on the parent's run state.
 */
export const subagentCountsSchema = lazySchema(() => z.record(z.string(), subagentCountSchema));
export type SubagentCounts = z.infer<typeof subagentCountsSchema>;
/** One empty map, never a fresh {} per read: readers memoize on it. */
export const NO_SUBAGENTS: SubagentCounts = Object.freeze({}) as SubagentCounts;
/** One agent's counts from a list's `subagents` (absent: none). */
export function subagentsOf(counts: SubagentCounts | null | undefined, agentId: string): { live: number; all: number } {
  const c = counts?.[agentId];
  return c ? { live: c.live, all: Math.max(c.live, c.all) } : { live: 0, all: 0 };
}
/** One agent's tree counts for the agents pill (every depth, by state), from a list's `subagents`. */
export function treeCountsOf(counts: SubagentCounts | null | undefined, agentId: string): TreeCounts {
  const c = counts?.[agentId];
  return c ? { ...c.states, all: Math.max(c.live, c.all) } : { all: 0 };
}
/** The most subagents follow.agent-tree lists for one agent (the rest are counted, not listed). */
export const AGENT_TREE_MAX = 200;
/** One subagent under a root agent (follow.agent-tree): its parent, its depth under the root (1 = a child) and its state. */
export const agentTreeNodeSchema = lazySchema(() => z.object({ agentId: z.string(), parentAgentId: z.string(), depth: z.number().int().positive(), title: z.string().nullable(), status: z.string(), workspaceId: z.string().nullable(), lastActivityAt: z.string().nullable(),
  /** A permission prompt is open for it (the tree's "needs input"); absent when none. */
  permission: z.boolean().optional(),
  /** Shells and monitors it left running (the tree's "waiting"); absent when none. */
  backgroundWork: z.number().int().nonnegative().optional(),
  /** What it is doing now (asked with `lines`): the first source that has one, never a model call (server/agent-tree-lines.ts). */
  line: z.string().nullable().optional() }));
export type AgentTreeNode = z.infer<typeof agentTreeNodeSchema>;
