import { prUrl } from "./forge";
import { z } from "zod";
import { batchSchema, deploymentSchema, obligationSchema, prObjectSchema, snapshotSchema, workspaceSchema, type Workspace } from "./model";
import { isOpen, questionSchema } from "./questions";
import { liteHistory, settledCountsSchema, settledPrSchema, settledQuestionSchema, settledTaskSchema, type SettledCounts, type SettledPr, type SettledTask } from "./lite-list";
import { lazySchema } from "./lazy-schema";

/**
 * What follow.list and the workspaces feed carry: each followed workspace as the list views draw it (Home, the pill,
 * the sidebar count, header dots, search), never its detail. Invariant a-list-carries-only-what-lists-draw.
 *
 * 2026-11-13 (live 2.0.1-beta.4, 139 followed workspaces): a full follow.list answer was 1.41 MB, and a burst of them
 * stepped the worker's RSS 204 → 236 MB. Most of it was detail only the panel, the PR sheet and agent tools read:
 * deployment evidence, inventory, task evidence, question background, settled batch results, and archived
 * workspaces in full although search only reads their title and PRs. The detail stays one follow.get away
 * (client/workspace-data.ts useWorkspace), and agent tools read the stored workspace on the worker.
 *
 * Each schema below is the stored one minus named fields, so a new stored field reaches the lists by default and
 * the budget test (tests/list-reply-budget.test.ts) says when the list outgrows LIST_REPLY_BUDGET_KB. The types
 * are the enforcement: a list view takes a ListWorkspace, so reading a dropped field there doesn't compile.
 */
const DEPLOYMENT_DETAIL = { evidence: true, commits: true } as const;
// repoMerge stays: Home's Merge button reads it to say "Add to merge queue" (shared/merge-click.ts mergeScope).
// files: only the panel (follow.get) and agent tools read them (coordination's hot files).
const SNAPSHOT_DETAIL = { missingChecks: true, runningChecks: true, stackChecks: true, base: true, trunk: true, headBranch: true, baseIsPr: true, basePr: true, approvedByAnyone: true, approvals: true, approvedBy: true, files: true } as const;
const PR_DETAIL = { discoveredFromSubmission: true, openedBy: true } as const;
const OBLIGATION_DETAIL = { evidence: true, previousTitles: true, createdBy: true, unheard: true, opened: true } as const;
const BATCH_DETAIL = { contextPath: true, recoveryHandoffs: true, acknowledgmentError: true } as const;
const QUESTION_DETAIL = { background: true, links: true, text: true } as const;
const WORKSPACE_DETAIL = { inventory: true, excludedStacks: true, nextMessage: true } as const;

/**
 * What only an open PR's line reads. A merged PR is terminal: its list form keeps identity, title, url, when it merged
 * and its deploy state (stack bars, "N more merged", deploy waits, search), never its checks, threads or reviewers.
 * Optional in the list type, so a list view that reads one must handle a merged PR without it.
 */
const OPEN_ONLY = { head: true, draft: true, graphiteMergeStatus: true, conflict: true, reviewDecision: true, stackReview: true, changesRequested: true, mine: true, reviewers: true, mergeWhenReady: true, threads: true, failedChecks: true, otherFailedChecks: true, checksPending: true, checksRunning: true, mergeStateStatus: true, inMergeQueue: true, queueEntry: true, labels: true, queueEvents: true, queueCheck: true, queueAbove: true, queueNext: true, queueMovedAt: true, baseMerged: true } as const;
export const listSnapshotSchema = lazySchema(() => snapshotSchema.omit(SNAPSHOT_DETAIL).partial(OPEN_ONLY).extend({
  // Read stamps travel apart from the entry (splitReadStamps, read-stamps-never-count): optional on the wire, filled
  // back in by the client store before any reader sees the entry.
  observedAt: snapshotSchema.shape.observedAt.optional(),
  deployment: deploymentSchema.omit(DEPLOYMENT_DETAIL).extend({ observedAt: deploymentSchema.shape.observedAt.optional() }).nullable().optional(),
  // Defaulted in the stored schema; a merged PR's list form leaves them out, so parsing mustn't put them back.
  graphiteMergeStatus: z.string().nullable().optional(), mergeWhenReady: z.enum(["on", "off", "unknown"]).optional(),
}));
export const listPrSchema = lazySchema(() => prObjectSchema.omit(PR_DETAIL).extend({ snapshot: listSnapshotSchema.nullable() }));
export const listBatchSchema = lazySchema(() => batchSchema.omit(BATCH_DETAIL).extend({}));
// An open question keeps its background and links: Needs you shows it inline (client/questions.tsx QuestionBody).
export const listQuestionSchema = lazySchema(() => questionSchema.omit(QUESTION_DETAIL).extend({ background: questionSchema.shape.background.unwrap().optional(), links: questionSchema.shape.links.unwrap().optional(), text: questionSchema.shape.text }));
export const listWorkspaceSchema = lazySchema(() => workspaceSchema.omit(WORKSPACE_DETAIL).extend({
  // A task's evidence goes out only while it's blocked: the list line reads "Blocked - waits for Q1" from it (shared/task-status.ts blockedLine).
  prs: z.array(listPrSchema), obligations: z.array(obligationSchema.omit(OBLIGATION_DETAIL).extend({ evidence: obligationSchema.shape.evidence.optional(), createdBy: obligationSchema.shape.createdBy.optional() })), batches: z.array(listBatchSchema),
  questions: z.array(listQuestionSchema).default([]),
  // a-list-carries-live-work: what the list left out, as counts, and the settled PRs, tasks and questions in link form
  // (shared/lite-list.ts). Optional: an older worker sends every item and none of these.
  settled: settledCountsSchema.optional(), settledPrs: z.array(settledPrSchema).optional(),
  settledTasks: z.array(settledTaskSchema).optional(), settledQuestions: z.array(settledQuestionSchema).optional(),
}));
/** An archived workspace, only for search ("Archived" at the bottom of results): its name and its PRs' numbers, titles and stacks. */
export const archivedListWorkspaceSchema = lazySchema(() => z.object({
  id: workspaceSchema.shape.id, title: workspaceSchema.shape.title, updatedAt: z.string(), archived: z.literal(true), enable_tracking: z.boolean(),
  prs: z.array(z.object({ key: z.string(), number: z.number(), stack: z.string(), snapshot: z.object({ title: z.string() }).nullable() })),
}));
export const listEntrySchema = lazySchema(() => z.union([listWorkspaceSchema, archivedListWorkspaceSchema]));

export type ListWorkspace = z.infer<typeof listWorkspaceSchema>;
export type ArchivedListWorkspace = z.infer<typeof archivedListWorkspaceSchema>;
export type ListEntry = ListWorkspace | ArchivedListWorkspace;
export const isArchivedEntry = (w: ListEntry): w is ArchivedListWorkspace => w.archived;

const drop = <T extends object, K extends string>(value: T, keys: Readonly<Record<K, true>>): Omit<T, K> => {
  const out = { ...value } as Record<string, unknown>;
  for (const k of Object.keys(keys)) delete out[k];
  return out as Omit<T, K>;
};

/** The list form of one stored workspace. Pure; ListCache keeps one per saved workspace object, so an unchanged workspace isn't projected again. */
export function listEntry(whole: Workspace): ListEntry {
  // Settled history goes out only as counts (a-list-carries-live-work, shared/lite-list.ts); follow.get, follow.activity
  // and follow.log read the rest. An archived workspace is a search hit, with every PR.
  return listForm(whole.archived ? whole : liteHistory(whole));
}
/**
 * The list form of a workspace with every item it holds: listEntry's projection without the settled cut. What an
 * older worker sent (with its 30-item history cap, shared/history.ts boundHistory); tests compare the two.
 */
export function listForm(w: Workspace & Pick<ListWorkspace, "settled" | "settledPrs" | "settledTasks" | "settledQuestions">): ListEntry {
  if (w.archived) return { id: w.id, title: w.title, updatedAt: w.updatedAt, archived: true, enable_tracking: w.enable_tracking,
    prs: w.prs.map(p => ({ key: p.key, number: p.number, stack: p.stack, snapshot: p.snapshot ? { title: p.snapshot.title } : null })) };
  return {
    ...drop(w, WORKSPACE_DETAIL),
    prs: w.prs.map(p => ({ ...drop(p, PR_DETAIL), snapshot: p.snapshot && {
      ...drop(p.snapshot.state === "MERGED" && p.snapshot.complete ? drop(p.snapshot, OPEN_ONLY) : p.snapshot, SNAPSHOT_DETAIL),
      ...(p.snapshot.deployment !== undefined ? { deployment: p.snapshot.deployment && drop(p.snapshot.deployment, DEPLOYMENT_DETAIL) } : {}),
    } })),
    // A blocked task's creator too: another plugin's item matches its card by it (one-request-one-item, alertCard).
    obligations: w.obligations.map(o => o.status === "blocked" ? { ...drop(o, OBLIGATION_DETAIL), evidence: o.evidence, ...(o.createdBy !== undefined ? { createdBy: o.createdBy } : {}) } : drop(o, OBLIGATION_DETAIL)),
    batches: w.batches.map(b => drop(b, BATCH_DETAIL)),
    questions: w.questions.map(q => isOpen(q) ? q : drop(q, QUESTION_DETAIL)),
  };
}

export type ListPr = ListWorkspace["prs"][number];
export type ListSnapshot = NonNullable<ListPr["snapshot"]>;
export type ListObligation = ListWorkspace["obligations"][number];
export type ListBatch = ListWorkspace["batches"][number];
export type ListQuestion = ListWorkspace["questions"][number];

/**
 * Read-time stamps (read-stamps-never-count, invariant 140): when Follow-up last read a PR (`snapshot.observedAt`) and
 * its deploy target (`snapshot.deployment.observedAt`). Every GitHub probe moves them, so inside a list entry they made
 * every poll a change: the workspaces feed resent whole workspaces (2026-11-27, live-sized seed: 342 KB every ~15 s,
 * the 153-PR workspace's entry alone 317 KB, and all 140 workspaces, 2 MB, about once a minute) and every client
 * rebuilt Home and re-rendered its panel for nothing it could see. ListCache splits them off: the entry it diffs and
 * sends has none, and the stamps ride beside it (`reads`), stamps-only at most once per READS_PUSH_MS. The client
 * store puts them back (withReadStamps), so readers (deployState's freshness, Home's "GitHub" source line) keep them.
 */
export const readStampsSchema = lazySchema(() => z.record(z.string(), z.record(z.string(), z.union([z.tuple([z.string()]), z.tuple([z.string(), z.string()])]))));
export type ReadStamps = Record<string, [observed: string, deployment?: string]>;
/** How often a feed sends stamps that changed while nothing else did: inside DEPLOY_FRESH_MS (2 min) with a tick to spare. */
export const READS_PUSH_MS = 60_000;

/** The entry without its read stamps, and the stamps (null when it has none, e.g. archived or no PR read yet). */
export function splitReadStamps(entry: ListEntry): { bare: ListEntry; stamps: ReadStamps | null } {
  if (isArchivedEntry(entry)) return { bare: entry, stamps: null };
  let stamps: ReadStamps | null = null;
  const prs = entry.prs.map(p => {
    const s = p.snapshot;
    if (!s || (s.observedAt === undefined && s.deployment?.observedAt === undefined)) return p;
    (stamps ??= {})[p.key] = s.deployment?.observedAt !== undefined ? [s.observedAt ?? "", s.deployment.observedAt] : [s.observedAt ?? ""];
    const { observedAt: _o, deployment, ...rest } = s;
    const bare = deployment ? (({ observedAt: _d, ...d }) => d)(deployment) : deployment;
    return { ...p, snapshot: deployment !== undefined ? { ...rest, deployment: bare } : rest };
  });
  return { bare: stamps ? { ...entry, prs } : entry, stamps };
}

/**
 * A full workspace (follow.get) with the list copy's read stamps where they are newer: the open view's "Checked" line
 * follows the feed's stamps without reading the whole workspace again (invariant 150). Same object when none is newer.
 */
export function newerReadStamps<W extends { prs: { key: string; snapshot?: { observedAt?: string; deployment?: { observedAt?: string } | null } | null }[] }>(full: W, stamps: ReadStamps | null | undefined): W {
  if (!stamps) return full;
  let moved = false;
  const prs = full.prs.map(p => {
    const st = stamps[p.key]; const s = p.snapshot;
    if (!st || !s) return p;
    const observed = st[0] && (!s.observedAt || st[0] > s.observedAt) ? st[0] : undefined;
    const deployed = s.deployment && st[1] && (!s.deployment.observedAt || st[1] > s.deployment.observedAt) ? st[1] : undefined;
    if (!observed && !deployed) return p;
    moved = true;
    return { ...p, snapshot: { ...s, ...(observed ? { observedAt: observed } : {}), ...(deployed ? { deployment: { ...s.deployment, observedAt: deployed } } : {}) } };
  });
  return moved ? { ...full, prs } : full;
}

/** The entry with its read stamps back (the client store, before any reader sees it). Unknown keys are ignored. */
export function withReadStamps<E extends ListEntry>(entry: E, stamps: ReadStamps | null | undefined): E {
  if (!stamps || isArchivedEntry(entry)) return entry;
  return { ...entry, prs: (entry as ListWorkspace).prs.map(p => {
    const st = stamps[p.key]; const s = p.snapshot;
    if (!st || !s) return p;
    return { ...p, snapshot: { ...s, ...(st[0] ? { observedAt: st[0] } : {}), ...(s.deployment && st[1] !== undefined ? { deployment: { ...s.deployment, observedAt: st[1] } } : {}) } };
  }) } as E;
}

/** A settled PR's link form (shared/lite-list.ts) as a list PR: settled, its read complete, nothing else known. */
function settledListPr(p: SettledPr): ListPr {
  return { key: p.key, repo: p.repo, number: p.number, stack: p.stack, parent: p.parent, disposition: null, error: null,
    ...(p.snapshot ? { snapshot: { title: p.snapshot.title, url: p.snapshot.url ?? prUrl(p.repo, p.number), state: p.state, complete: true, ...(p.snapshot.prWorkflow ? { prWorkflow: p.snapshot.prWorkflow } : {}) } }
      : { snapshot: null, recordedState: p.state }) } as ListPr;
}

/** A settled task's link form as a task: finished (or moved), counted and titled, nothing else known. */
function settledListTask(o: SettledTask): ListObligation {
  return { id: o.id, title: o.title, status: o.status, afterPrs: [], evidence: "", enable_follow_up: true, revision: 0, category: "follow_up",
    ...(o.finishedAt ? { finishedAt: o.finishedAt } : {}), ...(o.movedTo ? { movedTo: o.movedTo } : {}) } as ListObligation;
}

/**
 * The workspace view's first frame (the-view-draws-before-its-read): a full-shaped workspace from the list copy the
 * client already holds, so the view draws at once while `follow.get` reads the detail. Every dropped field gets the
 * value that draws nothing (no note, no message text, no inventory), never a value that says something false: a section
 * that shows a detail field (a task's note, the next message's text, a sheet) reads `partial` and draws a skeleton
 * row for it until the read lands (client/workspace-data.ts). Pure; no copy of a field the list keeps.
 */
export function provisionalWorkspace(entry: ListWorkspace): Workspace {
  // a-list-carries-live-work: the settled PRs the list carries in link form come back as PRs, so the first frame counts,
  // folds and orders every PR as the read will; their checks, deploy and reviews wait for it (drawn as nothing). The
  // settled tasks come back too ("N tasks done", the Tasks card's finished and this week). Settled questions don't:
  // their chat cards read the link form (shared/moments.ts), and the view's question lists wait for the read.
  // `settled` and `settledQuestions` stay on the frame (in `rest`): they say it is a lite copy, so a brief's question in
  // neither list is on its way, not settled (shared/ask-ended.ts askEnded); the read replaces the frame whole.
  const { settledPrs = [], settledTasks = [], ...rest } = entry;
  return {
    ...rest,
    inventory: null, excludedStacks: [], nextMessage: undefined,
    prs: [...entry.prs, ...settledPrs.map(settledListPr)].map(p => {
      const s = p.snapshot;
      if (!s) return { ...p, snapshot: null };
      const { deployment, ...rest } = s;
      return { ...p, snapshot: {
        head: "", draft: false, graphiteMergeStatus: null, conflict: false, reviewDecision: "", mergeWhenReady: "unknown" as const, threads: [], failedChecks: [], checksPending: false,
        ...rest, base: "", trunk: "", headBranch: "", observedAt: s.observedAt ?? "",
        ...(deployment !== undefined ? { deployment: deployment && { ...deployment, commits: [], evidence: "", observedAt: deployment.observedAt ?? "" } } : {}),
      } };
    }),
    obligations: [...entry.obligations, ...settledTasks.map(settledListTask)].map(o => ({ ...o, evidence: o.evidence ?? "" })),
    batches: entry.batches.map(b => ({ ...b, contextPath: null, recoveryHandoffs: [], acknowledgmentError: null })),
    questions: entry.questions.map(q => ({ ...q, background: q.background ?? null, links: q.links ?? [] })),
  } satisfies Workspace;
}

/**
 * A change inside one workspace, by item id (a-change-sends-only-what-changed, invariant 253). A busy workspace's list
 * entry is large (its settled history, every merged PR's title), and before this a change to one of its tasks sent
 * the whole entry again to every client: on a slow phone link the feed's pushes of one busy workspace were megabytes
 * every few minutes. ListCache sends a client that asks for patches (`patch: true`) only what moved in an entry it
 * already holds: changed top-level fields (`set`, `unset`) and, for each list of items with an id (`key` for PRs, `id`
 * for tasks, batches, questions, PR actions), the items that changed or arrived (`items[field].set`), the ids that
 * left (`drop`) and the order when it isn't the old order with new items appended (`order`). A record by id
 * (`BY_KEY`: the agents a workspace's tasks name) goes the same way in `maps`, to a client that asks for it
 * (`maps: true`): 2026-12-23, one agent changing state resent every agent, 24 of a patch's 25 KB.
 *
 * `from`..`to` is the revision range in which the client's copy is the base the patch was made from: the client
 * applies it only when the revision it holds that entry at is in the range, and otherwise reads the list whole once
 * (client/live.tsx). The result is exactly the entry a whole push would carry (tests/feed-patches.test.ts).
 */
const itemsPatchSchema = lazySchema(() => z.object({ set: z.array(z.record(z.string(), z.unknown())).optional(), drop: z.array(z.string()).optional(), order: z.array(z.string()).optional() }));
export const entryPatchSchema = lazySchema(() => z.object({
  id: z.string(), from: z.number(), to: z.number(),
  set: z.record(z.string(), z.unknown()).optional(), unset: z.array(z.string()).optional(),
  items: z.record(z.string(), itemsPatchSchema).optional(),
  maps: z.record(z.string(), z.object({ set: z.record(z.string(), z.unknown()).optional(), drop: z.array(z.string()).optional() })).optional(),
}));
export type EntryPatch = z.infer<typeof entryPatchSchema>;
type Body = Omit<EntryPatch, "id" | "from" | "to">;
/** The entry's records keyed by an id, patched by key (`maps`). */
const BY_KEY: ReadonlySet<string> = new Set(["taskAgents"]);

/** An item's id in a list the patch can address by id: a PR's `key`, everything else's `id`. */
const itemId = (x: unknown): string | null => {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as { key?: unknown; id?: unknown };
  return typeof o.key === "string" ? o.key : typeof o.id === "string" ? o.id : null;
};
/** The ids of a list whose every item has a distinct one, else null (such a list goes whole). */
const keyedIds = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  const ids = value.map(itemId);
  if (ids.some(id => id === null) || new Set(ids).size !== ids.length) return null;
  return ids as string[];
};
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * `JSON.stringify(a) === JSON.stringify(b)` with key order ignored, without building either string or a key-sorted
 * copy: undefined and function members are skipped and undefined array slots read as null, as JSON does. The status
 * check a-change-sends-only-what-changed compares entries with it on every workspace, cold-start tick included, where a
 * sorted-key stringify allocated ~190 MB on test:scale's seed (2026-12-06).
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return !Number.isFinite(a) && !Number.isFinite(b);
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const y = b as unknown[];
    if (a.length !== y.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(slot(a[i]), slot(y[i]))) return false;
    return true;
  }
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  let n = 0;
  for (const k in x) {
    if (!Object.hasOwn(x, k) || absent(x[k])) continue;
    n++;
    if (!Object.hasOwn(y, k) || absent(y[k]) || !sameJson(x[k], y[k])) return false;
  }
  for (const k in y) if (Object.hasOwn(y, k) && !absent(y[k])) n--;
  return n === 0;
}
const absent = (v: unknown) => v === undefined || typeof v === "function" || typeof v === "symbol";
const slot = (v: unknown) => absent(v) ? null : v;

/** The keys of a record that changed or left; null when only their order did, so the caller sends the record whole. */
function diffMap(was: Record<string, unknown>, value: Record<string, unknown>): NonNullable<Body["maps"]>[string] | null {
  const set = Object.fromEntries(Object.entries(value).filter(([id, v]) => v !== undefined && JSON.stringify(was[id]) !== JSON.stringify(v)));
  const drop = Object.keys(was).filter(id => was[id] !== undefined && value[id] === undefined);
  if (!Object.keys(set).length && !drop.length) return null;
  return { ...(Object.keys(set).length ? { set } : {}), ...(drop.length ? { drop } : {}) };
}

/**
 * What changed from `prev` to `next` (both list entries of one workspace); null when nothing did. `maps`: the client
 * takes records by key; without it (an older client) a changed record goes whole. Pure.
 */
export function diffEntry(prev: ListEntry, next: ListEntry, opts: { maps?: boolean } = {}): Body | null {
  const a = prev as Record<string, unknown>, b = next as Record<string, unknown>;
  const set: Record<string, unknown> = {}; const unset: string[] = []; const items: NonNullable<Body["items"]> = {}; const maps: NonNullable<Body["maps"]> = {};
  for (const k of Object.keys(a)) if (b[k] === undefined && a[k] !== undefined) unset.push(k);
  for (const [k, value] of Object.entries(b)) {
    if (value === undefined) continue;
    const was = a[k];
    const before = keyedIds(was), after = keyedIds(value);
    if (before && after) {
      const old = new Map((was as unknown[]).map((x, i) => [before[i]!, JSON.stringify(x)]));
      const changed = (value as unknown[]).filter((x, i) => old.get(after[i]!) !== JSON.stringify(x)) as Record<string, unknown>[];
      const kept = new Set(after); const drop = before.filter(id => !kept.has(id));
      const expected = [...before.filter(id => kept.has(id)), ...after.filter(id => !old.has(id))];
      const order = same(expected, after) ? null : after;
      if (changed.length || drop.length || order) items[k] = { ...(changed.length ? { set: changed } : {}), ...(drop.length ? { drop } : {}), ...(order ? { order } : {}) };
      continue;
    }
    if (was !== undefined && JSON.stringify(was) === JSON.stringify(value)) continue;
    const map = opts.maps && BY_KEY.has(k) && was ? diffMap(was as Record<string, unknown>, value as Record<string, unknown>) : null;
    if (map) maps[k] = map; else set[k] = value;
  }
  if (!Object.keys(set).length && !unset.length && !Object.keys(items).length && !Object.keys(maps).length) return null;
  return { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}), ...(Object.keys(items).length ? { items } : {}), ...(Object.keys(maps).length ? { maps } : {}) };
}

/** `base` with `patch` applied: the entry the patch was made toward, before parsing (client/live.tsx parses it). Pure. */
export function applyEntryPatch(base: ListEntry, patch: Body): ListEntry {
  const out = { ...base } as Record<string, unknown>;
  for (const k of patch.unset ?? []) delete out[k];
  for (const [k, v] of Object.entries(patch.set ?? {})) out[k] = v;
  for (const [k, p] of Object.entries(patch.maps ?? {})) {
    const held = { ...(out[k] as Record<string, unknown> | undefined), ...p.set };
    for (const id of p.drop ?? []) delete held[id];
    out[k] = held;
  }
  for (const [k, p] of Object.entries(patch.items ?? {})) {
    const held = Array.isArray(out[k]) ? out[k] as unknown[] : [];
    const byId = new Map(held.map(x => [itemId(x) ?? "", x]));
    const dropped = new Set(p.drop ?? []);
    for (const id of dropped) byId.delete(id);
    const fresh: string[] = [];
    for (const x of p.set ?? []) { const id = itemId(x) ?? ""; if (!byId.has(id)) fresh.push(id); byId.set(id, x); }
    const order = p.order ?? [...held.map(x => itemId(x) ?? "").filter(id => !dropped.has(id)), ...fresh];
    out[k] = order.filter(id => byId.has(id)).map(id => byId.get(id));
  }
  return out as ListEntry;
}

/**
 * Whether the open view's full read is behind its list copy (a-delta-feed-heals-itself, invariant 290): the list copy
 * changed at a later list revision than the read was answered at. By revision, never by `updatedAt`: another plugin's
 * row, a dismissal or a read stamp changes a workspace without moving `updatedAt`, and the view kept drawing a row the
 * worker had dropped (2026-12-06). An older worker sends no revision, so `updatedAt` decides there, as before.
 */
export function detailBehind(o: { listedRevision: number | undefined; readRevision: number | undefined; listedAt: string | null; readAt: string | null }): boolean {
  if (o.readRevision !== undefined) return o.listedRevision !== undefined && o.listedRevision > o.readRevision;
  return !!o.listedAt && !!o.readAt && Date.parse(o.listedAt) > Date.parse(o.readAt);
}
