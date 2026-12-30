import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { bareRef } from "./forge";
import { longEnough, wordsIn } from "./words";

/**
 * Issue triage: the Pull requests page's Issues view (docs/prs.md#issues). One repository's open issues nobody has
 * decided on yet, one at a time, with one key per decision, and Undo on each. Pure, so the page, the worker and the
 * agent tool compute the same queue, words and plan.
 *
 * A decision is one of DECISIONS. Each says what GitHub gets (`forge`), what Undo sends back (`undo`), and the one
 * key that makes it. Closing asks nothing GitHub doesn't need: Duplicate asks only which issue (`needs: "issue"`).
 */

export const DECISIONS = ["mine", "duplicate", "not_planned", "completed", "agent"] as const;
export type Decision = (typeof DECISIONS)[number];

export type DecisionSpec = {
  /** The button's words, and the row's word once made. */
  label: string; done: string;
  /** The one key (desktop web): plain, no modifier, not one the list walk uses (J K O G S X /). */
  key: string;
  icon: string;
  /** What GitHub gets. `assign`: the developer is assigned; `close`: closed with this reason; `none`: GitHub is untouched. */
  forge: { kind: "assign" } | { kind: "close"; reason: "DUPLICATE" | "NOT_PLANNED" | "COMPLETED" } | { kind: "none" };
  /** The one thing the decision asks before it runs: the issue this one duplicates. */
  needs?: "issue";
  /** What Undo sends: unassign, reopen, or nothing on GitHub (the hand-off's workspace stays; Undo only puts the issue back). */
  undo: "unassign" | "reopen" | "none";
};

export const DECISION: Record<Decision, DecisionSpec> = {
  mine: { label: "Mine", done: "You follow up", key: "F", icon: "UserCheck", forge: { kind: "assign" }, undo: "unassign" },
  duplicate: { label: "Duplicate…", done: "Duplicate", key: "D", icon: "Copy", forge: { kind: "close", reason: "DUPLICATE" }, needs: "issue", undo: "reopen" },
  not_planned: { label: "Not planned", done: "Not planned", key: "N", icon: "CircleSlash", forge: { kind: "close", reason: "NOT_PLANNED" }, undo: "reopen" },
  completed: { label: "Done", done: "Closed as done", key: "C", icon: "CircleCheck", forge: { kind: "close", reason: "COMPLETED" }, undo: "reopen" },
  agent: { label: "To an agent", done: "Handed to an agent", key: "H", icon: "Bot", forge: { kind: "none" }, undo: "none" },
};

/** The order the decision bar and the keys sheet list them. */
export const DECISION_ORDER: readonly Decision[] = ["mine", "duplicate", "not_planned", "completed", "agent"];

/** Undo stays on a decided row and in its toast this long. */
export const TRIAGE_UNDO_MS = 10 * 60_000;
/** Issues one read asks for (GitHub's page). */
export const TRIAGE_PAGE = 50;
/** Decisions kept per repository (the newest), enough for Decided today and Undo. */
export const DECISIONS_KEPT = 200;

export type TriageIssue = {
  number: number; title: string; url: string; author: string | null; createdAt: number; updatedAt: number;
  labels: { name: string; color: string }[]; comments: number; reactions: number; body: string;
  /** A workspace already on it (issueWorkspaces): Hand to an agent offers Open workspace instead. */
  workspace?: { id: string; title: string } | null;
};

export type DecisionRecord = {
  repo: string; number: number; title: string; decision: Decision; at: number; by: "developer" | "agent";
  duplicateOf?: number; workspaceId?: string;
  /** "done" once GitHub confirmed, "running" while it's out, "failed" with GitHub's words. */
  state: "running" | "done" | "failed"; reason?: string;
  undone?: number;
};

export type TriageView = {
  /** The feature is off (shared/features.mjs `issues`): nothing was read, the view says so and offers the switch. */
  off: boolean;
  /** No GitHub sign-in on this host: nothing was read, the view says how to sign in. */
  signedOut?: boolean;
  settings: TriageSettings;
  repo: string | null;
  /** Repositories the developer can pick from: those with PRs on the page and the ones tracked workspaces follow. */
  repos: string[];
  /** Open issues with no assignee, newest first, less the ones decided here and not undone. */
  queue: TriageIssue[];
  /** Today's decisions in this repository, newest first, each with Undo while it's offered. */
  decided: DecisionRecord[];
  at: number | null; reading: boolean; error: string | null; total: number | null;
};

export const triageIssueSchema = lazySchema(() => z.object({
  number: z.number().int().positive(), title: z.string(), url: z.string(), author: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(),
  labels: z.array(z.object({ name: z.string(), color: z.string() })), comments: z.number(), reactions: z.number(), body: z.string(),
  workspace: z.object({ id: z.string(), title: z.string() }).nullable().optional(),
}));
export const decisionSchema = lazySchema(() => z.enum(DECISIONS));
export const decisionRecordSchema = lazySchema(() => z.object({
  repo: z.string(), number: z.number().int(), title: z.string(), decision: decisionSchema, at: z.number(), by: z.enum(["developer", "agent"]),
  duplicateOf: z.number().int().optional(), workspaceId: z.string().optional(),
  state: z.enum(["running", "done", "failed"]), reason: z.string().optional(), undone: z.number().optional(),
}));
export const triageViewSchema = lazySchema(() => z.object({
  off: z.boolean(), signedOut: z.boolean().optional(), settings: triageSettingsSchema,
  repo: z.string().nullable(), repos: z.array(z.string()), queue: z.array(triageIssueSchema), decided: z.array(decisionRecordSchema),
  at: z.number().nullable(), reading: z.boolean(), error: z.string().nullable(), total: z.number().nullable(),
}));

// ---------- settings (Settings → Pull requests → Issue triage; Display `issue_triage`, saved per developer) ----------

export const QUEUES = ["unassigned", "open"] as const;
export type TriageSettings = {
  /** Repositories the tab offers; empty: every GitHub repository the Pull requests page or a workspace follows. */
  repos: string[];
  /** What the queue holds: open issues nobody is assigned to (the default), or every open issue. */
  queue: (typeof QUEUES)[number];
  /** Only issues with any of these labels; empty: every label. */
  labels: string[];
  /** The decision buttons shown (and keys that work), in DECISION_ORDER. */
  decisions: Decision[];
  /** Looks like: open issues with a confident title match. */
  lookalikes: boolean;
};
export const TRIAGE_DEFAULTS: TriageSettings = { repos: [], queue: "unassigned", labels: [], decisions: [...DECISION_ORDER], lookalikes: true };
export const TRIAGE_REPOS_MAX = 30;
export const TRIAGE_LABELS_MAX = 10;
/** Lenient on read (invariant 7): anything it doesn't know falls back to the default, field by field. */
export const triageSettingsSchema = lazySchema(() => z.object({
  repos: z.array(z.string().min(3).max(200).regex(/^[^/\s]+\/[^/\s]+$/)).max(TRIAGE_REPOS_MAX).catch([]).default([]),
  queue: z.enum(QUEUES).catch("unassigned").default("unassigned"),
  labels: z.array(z.string().min(1).max(50)).max(TRIAGE_LABELS_MAX).catch([]).default([]),
  decisions: z.array(z.enum(DECISIONS)).min(1).catch([...DECISION_ORDER]).default([...DECISION_ORDER]),
  lookalikes: z.boolean().catch(true).default(true),
}));
export const triageSettingsOf = (v: unknown): TriageSettings => triageSettingsSchema.parse(v ?? {}) as TriageSettings;
/** The decisions shown, in the bar's order. */
export const shownDecisions = (s: Pick<TriageSettings, "decisions">): Decision[] => DECISION_ORDER.filter(d => s.decisions.includes(d));

/** GitHub's search words for a repository's queue under these settings. */
export function searchWords(repo: string, s: Pick<TriageSettings, "queue" | "labels"> = TRIAGE_DEFAULTS): string {
  const labels = s.labels.length ? ` label:${s.labels.map(l => /[\s,"]/.test(l) ? `"${l.replace(/"/g, "")}"` : l).join(",")}` : "";
  return `repo:${repo} is:issue is:open${s.queue === "unassigned" ? " no:assignee" : ""}${labels} sort:created-desc`;
}

/** Which decision a key press makes, or null (case-insensitive; modifiers never). */
export function decisionOfKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, shown: readonly Decision[] = DECISION_ORDER): Decision | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return null;
  const k = e.key.toUpperCase();
  return shown.find(d => DECISION[d].key === k) ?? null;
}

/** The next issue to show after `number` is decided: the one below it, else the one above, else none. */
export function nextAfter(order: readonly number[], number: number, decided: ReadonlySet<number>): number | null {
  const i = order.indexOf(number);
  const open = (n: number) => n !== number && !decided.has(n);
  for (let j = i + 1; j < order.length; j++) if (open(order[j]!)) return order[j]!;
  for (let j = i - 1; j >= 0; j--) if (open(order[j]!)) return order[j]!;
  return null;
}

/** Undo is offered on a record that ran, wasn't undone, and is inside the window (the hand-off: nothing to send back). */
export const canUndo = (r: DecisionRecord, now: number) => !r.undone && r.state !== "running" && now - r.at < TRIAGE_UNDO_MS;

/**
 * Open issues that look like this one, for Duplicate of…'s list: most shared title words first (words of three
 * letters or more, any case), then newest. The issue itself never. Pure and cheap: the queue is at most a page.
 */
export function likelyDuplicates(issue: Pick<TriageIssue, "number" | "title">, others: readonly Pick<TriageIssue, "number" | "title" | "createdAt">[], max = 5) {
  const words = (s: string) => new Set(wordsIn(s).filter(w => longEnough(w) && !STOP.has(w)));
  const mine = words(issue.title);
  return others.filter(o => o.number !== issue.number)
    .map(o => ({ o, score: [...words(o.title)].filter(w => mine.has(w)).length }))
    // Confident only (Q324 review, 12-17: "Looks like" offered a v1 importer bug for a CSV export bug on one shared
    // word): at least LIKE_MIN_WORDS shared words, and they make LIKE_MIN_SHARE of the shorter title's words.
    .filter(x => x.score >= LIKE_MIN_WORDS && x.score / Math.max(1, Math.min(mine.size, words(x.o.title).size)) >= LIKE_MIN_SHARE)
    .sort((a, b) => b.score - a.score || b.o.createdAt - a.o.createdAt)
    .slice(0, max).map(x => x.o);
}
/** A look-alike shares at least this many title words with the issue… */
export const LIKE_MIN_WORDS = 2;
/** …and they are at least this share of the shorter title's words. */
export const LIKE_MIN_SHARE = 0.4;
const STOP = new Set(["the", "and", "for", "with", "when", "not", "from", "into", "this", "that", "are", "was", "does", "doesn", "can", "cannot", "don", "doesn", "isn", "won", "after", "before", "on", "off"]);

/** "#12" or "12" or an issue URL in this repository → 12; anything else null. */
export function issueNumberOf(input: string, repo: string): number | null {
  const s = input.trim();
  const bare = /^#?(\d{1,9})$/.exec(s);
  if (bare) return Number(bare[1]);
  const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d{1,9})\b/.exec(s);
  return url && url[1]!.toLowerCase() === repo.toLowerCase() ? Number(url[2]) : null;
}

/** The toast and the row's word once a decision ran: "Closed #41 as a duplicate of #12". */
export function decisionLine(r: Pick<DecisionRecord, "number" | "decision" | "duplicateOf">): string {
  switch (r.decision) {
    case "mine": return `Assigned ${bareRef(r.number)} to you`;
    case "duplicate": return `Closed ${bareRef(r.number)} as a duplicate of ${bareRef(r.duplicateOf ?? "")}`;
    case "not_planned": return `Closed ${bareRef(r.number)} as not planned`;
    case "completed": return `Closed ${bareRef(r.number)} as done`;
    case "agent": return `Started a workspace for ${bareRef(r.number)}`;
  }
}

/** The keys sheet's lines for the Issues view, only the ones that work now. */
export function triageKeysSheet(o: { issue: boolean; undo: boolean; shown?: readonly Decision[] }) {
  const walk = { title: "Move", keys: [{ key: "J / K", what: "Next or previous issue" }, { key: "↵ / O", what: "Open the issue" }, { key: "/", what: "Search" }] };
  const decide = { title: "Decide", keys: (o.shown ?? DECISION_ORDER).map(d => ({ key: DECISION[d].key, what: DECISION[d].label.replace("…", "") })) };
  const other = { title: "Other", keys: [...(o.undo ? [{ key: "U", what: "Undo the last decision" }] : []), { key: "S", what: "Show or hide these keys" }] };
  return o.issue ? [walk, decide, other] : [walk, other];
}
