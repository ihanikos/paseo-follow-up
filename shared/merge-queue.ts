import { clipText } from "./clip-text";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { english, type Tr } from "./i18n";
import type { ListSnapshot } from "./list";

/**
 * A repository's merge queue (invariant 829, `merge-uses-the-repo-merge-queue`): Graphite's or GitHub's, how Follow-up
 * knows it, and where one PR stands in it. Every surface that merges or shows a PR's merge reads this module, so the
 * Merge button, the row, the pane head, the hover preview, Needs you and the agent tools all agree.
 *
 * How Follow-up knows (docs/prs.md#merge-queues):
 * - GitHub's own queue: the repository's `mergeQueue` (GraphQL), read with the PR. Reliable.
 * - Graphite's queue: Graphite publishes no API for its queue settings (the CLI's token reaches only merge and
 *   mergeability). Its documented way in is a GitHub label the repository's queue watches. Follow-up looks for that
 *   label on GitHub (`graphiteLabelOf`): a heuristic, said as one in Settings, and the developer's setting overrides it.
 * - A label queue (kind "label"): an app merges a PR a person puts a label on, and says how it goes in one check. Known
 *   from the developer's setting, or from the repository's own landed PRs (server/label-queues.ts) when nothing is left
 *   to guess. In a stack only the top PR has the label; the ones under it are in the queue through it (`above`).
 *   With `every`, each PR of a stack needs the label itself, so none is in the queue through another.
 * - Main takes pushes from an app only and the rest isn't clear (kind "other"): Merge can't work, so it isn't offered.
 *   The developer's own setting of that kind names a queue's check alone: Follow-up shows its line and never merges there.
 * - Nothing found: Merge merges as before.
 *
 * 2026-12-15, the developer: "make sure that if I have a graphite merge queue turned on, it uses that, maybe even
 * displays it somehow ... just figure out how to read these settings for the user".
 */
export const QUEUE_KINDS = ["none", "github", "graphite", "label", "other"] as const;
export type QueueKind = typeof QUEUE_KINDS[number];
const labelSchema = lazySchema(() => z.string().trim().min(1).max(50));
/** A queue's own check, by the name GitHub lists it under. */
const checkSchema = lazySchema(() => z.string().trim().min(1).max(100));
/** The developer's setting for one repository (Settings → Pull requests, `set_pr_workflow` `mergeQueue`); absent: detect. */
/** The labels named more than once, lowercased (GitHub's label names ignore case); empty ones don't count. */
export function labelClashes(names: readonly (string | undefined)[]): string[] {
  const all = names.map(n => (n ?? "").trim().toLowerCase()).filter(Boolean);
  return [...new Set(all.filter((n, i) => all.indexOf(n) !== i))];
}
export const mergeQueueSettingSchema = lazySchema(() => z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("github") }),
  z.strictObject({ kind: z.literal("graphite"), label: labelSchema }),
  z.strictObject({ kind: z.literal("label"), label: labelSchema, check: checkSchema.optional(), needsYou: labelSchema.optional(), fast: labelSchema.optional(), every: z.boolean().optional() })
    .refine(s => !labelClashes([s.label, s.needsYou, s.fast]).length, "One label can't mean two things: label, needsYou and fast each need their own."),
  z.strictObject({ kind: z.literal("other"), check: checkSchema }),
]));
export type MergeQueueSetting = z.infer<typeof mergeQueueSettingSchema>;
/** What a repository merges through, as resolved: `from` says how it's known (Settings shows it). */
export const repoQueueSchema = lazySchema(() => z.object({
  kind: z.enum(QUEUE_KINDS),
  /** Graphite's or a label queue's label (the way in). */
  label: z.string().nullable().default(null),
  /** The queue's own check ("label", "other"): its title says where the PR stands, and it is never one of the PR's checks. */
  check: z.string().optional(),
  /** A label queue's two other labels, only ever from the developer's setting: the one it puts on a PR it can't land, and the one that jumps the line. */
  needsYou: z.string().optional(),
  fast: z.string().optional(),
  /** A label queue without stacks, only from the setting: every PR of a stack gets the label, not the top one alone (invariant 1243). */
  every: z.literal(true).optional(),
  /**
   * setting: the developer's; github: GitHub reports its queue; label: a label found on GitHub (heuristic); history: the
   * repository's own landed PRs; rules: main takes pushes from an app only; none: nothing found.
   */
  from: z.enum(["setting", "github", "label", "history", "rules", "none"]),
}));
export type RepoQueue = z.infer<typeof repoQueueSchema>;
export const NO_QUEUE: RepoQueue = { kind: "none", label: null, from: "none" };
/** Graphite's default label, and what its settings page suggests. */
export const GRAPHITE_DEFAULT_LABEL = "merge-queue";

/** Labels Settings suggests at most for a queue Follow-up couldn't read. */
export const LIKELY_LABELS_MAX = 5;
/** Labels that may be a label queue's other two, for Settings to suggest. */
export const queueOthersSchema = lazySchema(() => z.object({ needsYou: z.array(z.string().max(100)).max(LIKELY_LABELS_MAX), fast: z.array(z.string().max(100)).max(LIKELY_LABELS_MAX) }));
export type QueueOthers = z.infer<typeof queueOthersSchema>;
/** One label as GitHub lists it (the repository's labels matching "queue"). */
export type RepoLabel = { name: string; description?: string | null };
const QUEUE_NAME = /^(graphite[\s_:/-]*)?merge[\s_-]*queue$/i;
/**
 * The repository's Graphite queue label among its GitHub labels: one that says Graphite in its description, else one
 * named like a merge queue label ("merge-queue", "merge queue", "graphite-merge-queue"). Null: none found.
 */
export function graphiteLabelOf(labels: readonly RepoLabel[] | null | undefined): string | null {
  const list = (labels ?? []).filter(l => typeof l?.name === "string" && l.name.trim());
  const described = list.find(l => /graphite/i.test(l.description ?? "") && /queue/i.test(`${l.name} ${l.description ?? ""}`));
  return (described ?? list.find(l => QUEUE_NAME.test(l.name.trim())))?.name ?? null;
}

/** A label setting that names no check: the one the repository itself shows stands in, or the queue's would count as the PR's. */
export const needsCheck = (s: MergeQueueSetting | null | undefined): boolean => s?.kind === "label" && !s.check;
/** Whether a read of the repository itself resolved this queue (server/label-queues.ts), so it outlives a setting. */
export const queueDetected = (q: RepoQueue | null | undefined): q is RepoQueue => q?.from === "history" || q?.from === "rules";

/**
 * The queue a repository uses: the developer's setting first, then GitHub's own queue (reliable), then what the
 * repository's rules and landed PRs show (`found`), then, where the repository ships through Graphite, its queue label
 * found on GitHub. `found` comes before Graphite's label: a repository that moved off Graphite's queue keeps the old
 * label, and adding it does nothing. One repository has at most one queue.
 */
export function resolveQueue(o: { setting?: MergeQueueSetting | null; githubQueue?: boolean; labels?: readonly RepoLabel[] | null; graphite: boolean; found?: RepoQueue | null }): RepoQueue {
  // GitHub enforces its own queue: a merge into that repository goes through it whatever is saved here (`gh pr merge`
  // enqueues; only an admin bypass skips it), so "No queue" can't turn it off, and a merge is never recorded as done
  // when GitHub only queued it.
  if (o.githubQueue && o.setting?.kind === "none") return { kind: "github", label: null, from: "github" };
  if (o.setting?.kind === "graphite") return { kind: "graphite", label: o.setting.label, from: "setting" };
  if (o.setting?.kind === "label") {
    const check = o.setting.check ?? (queueDetected(o.found) ? o.found.check : undefined);
    return { kind: "label", label: o.setting.label, ...(check ? { check } : {}), ...(o.setting.needsYou ? { needsYou: o.setting.needsYou } : {}), ...(o.setting.fast ? { fast: o.setting.fast } : {}), ...(o.setting.every ? { every: true as const } : {}), from: "setting" };
  }
  if (o.setting?.kind === "other") return { kind: "other", label: null, check: o.setting.check, from: "setting" };
  if (o.setting) return { kind: o.setting.kind, label: null, from: "setting" };
  if (o.githubQueue) return { kind: "github", label: null, from: "github" };
  if (queueDetected(o.found)) return o.found;
  const label = o.graphite ? graphiteLabelOf(o.labels) : null;
  return label ? { kind: "graphite", label, from: "label" } : NO_QUEUE;
}

/**
 * A stored snapshot's queue under a changed setting, from what its last read found (invariant 829): GitHub's queue
 * (its merge settings, or a read that found it), a queue the repository itself showed, and a Graphite label the read
 * guessed. One guessed before an override was saved isn't kept, so clearing that override waits for the next full read.
 */
export function requeue(s: { queue?: RepoQueue | null; repoMerge?: { mergeQueue?: boolean } | null; prWorkflow?: string | null }, setting: MergeQueueSetting | null, found: RepoQueue | null = null): RepoQueue {
  const githubQueue = !!s.repoMerge?.mergeQueue || s.queue?.kind === "github" && s.queue.from === "github";
  const label = s.queue?.from === "label" ? s.queue.label : null;
  return resolveQueue({ setting, githubQueue, found: found ?? s.queue, labels: label ? [{ name: label, description: "Graphite merge queue" }] : null, graphite: s.prWorkflow === "graphite" });
}

/** A label queue: its label on a PR merges it and every PR under it (with `every`, that PR alone). */
export const labelQueue = (q: RepoQueue | null | undefined): q is RepoQueue & { label: string } => q?.kind === "label" && !!q.label;
/** A queue Follow-up only shows (invariant 1243.2): the developer named its check, and joins it another way. */
export const statusOnly = (q: RepoQueue | null | undefined): boolean => q?.kind === "other" && q.from === "setting";
/** The queue is joined by a label (Graphite's own queue, or a label queue). */
export const joinsByLabel = (q: RepoQueue | null | undefined): q is RepoQueue & { label: string } => (q?.kind === "label" || q?.kind === "graphite") && !!q.label;
/** The labels one click puts on: the queue's, and with `fast` the one that jumps the line. Taking it out takes both off. */
export const joinLabels = (q: RepoQueue & { label: string }, fast = false): string[] => fast && q.fast ? [q.label, q.fast] : [q.label];
/** One of these labels joins or jumps this queue, so putting it on is a merge (invariants 1234, 1468). */
export const queueLabelIn = (q: RepoQueue | null | undefined, labels: readonly string[]): boolean => joinsByLabel(q) && joinLabels(q, true).some(l => hasLabel(labels, l));
/** GitHub calls a PR blocked there whatever its state (only the app may push to main), so blocked says nothing about the PR. */
export const blockedByDesign = (q: RepoQueue | null | undefined): boolean => q?.kind === "label" || q?.kind === "other";

/** The queue's own check on a PR's head: its title as the queue wrote it, its page, and whether it has finished. */
export const queueCheckSchema = lazySchema(() => z.object({ title: z.string().max(200), url: z.string().max(2000).nullable(), done: z.literal(true).optional() }));
export type QueueCheck = z.infer<typeof queueCheckSchema>;
const sameName = (a: unknown, b: string) => typeof a === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();
/**
 * A PR's checks without its queue's own (invariant 1234): the queue's check says where the PR stands in the queue, and
 * may run the whole time it is queued, so counted as a check the PR's CI would never look finished. Every read that
 * counts checks splits them here.
 */
export function splitQueueCheck<C extends { name?: unknown; context?: unknown }>(checks: readonly C[], queue: RepoQueue | null | undefined): { checks: C[]; queue: C[] } {
  const name = queue?.check;
  if (!name) return { checks: [...checks], queue: [] };
  const own: C[] = [], rest: C[] = [];
  for (const c of checks) (sameName(c.name, name) || sameName(c.context, name) ? own : rest).push(c);
  return { checks: rest, queue: own };
}
/** What the queue's check says, from the run a read kept; null when it says nothing. */
export function queueCheckOf(run: { title?: unknown; detailsUrl?: unknown; description?: unknown; targetUrl?: unknown; status?: unknown; state?: unknown } | null | undefined): QueueCheck | null {
  const said = [run?.title, run?.description].find((t): t is string => typeof t === "string" && !!t.trim());
  if (!said) return null;
  const url = run!.detailsUrl ?? run!.targetUrl;
  return { title: clipText(said.replace(/\s+/g, " ").trim(), 200), url: typeof url === "string" && /^https:\/\//.test(url) && url.length <= 2000 ? url : null, ...(run!.status === "COMPLETED" || typeof run!.state === "string" && !["PENDING", "EXPECTED"].includes(run!.state) ? { done: true as const } : {}) };
}
/**
 * A queue Follow-up only shows, whose check still runs on this PR (invariant 1243.2): its line moves with nothing else on
 * the PR, so the narrow read (server/queue-reads.ts) asks for it. It says nothing about the PR being in a queue.
 */
export const lineMoves = (q: RepoQueue | null | undefined, check: QueueCheck | null | undefined): boolean => statusOnly(q) && !!q!.check && !!check && !check.done;

/** GitHub's merge queue entry for a PR (`PullRequest.mergeQueueEntry`). */
export const queueEntrySchema = lazySchema(() => z.object({ position: z.number().int().nonnegative(), state: z.string() }));
/** The PR's latest queue and label events (newest last): how a removal and its reason are known. */
export const queueEventSchema = lazySchema(() => z.object({
  kind: z.enum(["added", "removed", "labeled", "unlabeled"]),
  at: z.string(),
  reason: z.string().max(300).optional(),
  label: z.string().max(100).optional(),
  /** Who did it: a bot (Graphite's app, GitHub's queue) or a person. */
  bot: z.boolean().optional(),
}));
export type QueueEvent = z.infer<typeof queueEventSchema>;
/** GitHub's timeline nodes (`queueEvents` in the read) as queue events, newest last. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const EVENT_KINDS: Record<string, QueueEvent["kind"]> = { AddedToMergeQueueEvent: "added", RemovedFromMergeQueueEvent: "removed", LabeledEvent: "labeled", UnlabeledEvent: "unlabeled" };
export function queueEventsOf(nodes: readonly any[]): QueueEvent[] {
  return nodes.flatMap((n: any): QueueEvent[] => {
    const kind = EVENT_KINDS[n?.__typename]; if (!kind || typeof n.createdAt !== "string") return [];
    return [{ kind, at: n.createdAt, ...(typeof n.reason === "string" && n.reason ? { reason: n.reason.slice(0, 300) } : {}),
      ...(typeof n.label?.name === "string" ? { label: clipText(n.label.name, 100) } : {}), ...(n.actor ? { bot: n.actor.__typename === "Bot" } : {}) }];
  }).slice(-10);
}

/** What a read knows about one PR's place in a queue. */
export type QueueFacts = {
  open: boolean; inMergeQueue?: boolean; entry?: { position: number; state: string } | null;
  labels?: readonly string[] | null; events?: readonly QueueEvent[] | null; graphiteStatus?: string | null;
  /** A label queue: what its check says on this PR, and the PR above in the stack whose label covers this one. */
  check?: QueueCheck | null; above?: number | null; next?: string | null;
};
/**
 * `line`, `url`: the queue's own words and page (a label queue). `above`: in the queue through the label on that PR.
 * `stuck` (invariant 1235): the queue put its needs-a-person label on this PR; `next`: what it says to do.
 */
export type QueueState = { state: "queued"; position: number | null; line?: string; url?: string; above?: number; stuck?: true; next?: string } | { state: "merging" } | { state: "removed"; reason: string | null; at: string };

/** A removal older than this stops showing (the PR reads as it is). */
export const REMOVED_SHOWN_MS = 3 * 24 * 3600_000;
const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Whether a PR carries this label. */
export const hasLabel = (labels: readonly string[] | null | undefined, label: string): boolean => (labels ?? []).some(l => sameLabel(l, label));
/** Graphite's mergeability states that say why its queue let a PR go (the CLI's own list). */
const GRAPHITE_REASON: Record<string, "checks" | "conflicts" | "required" | "changes"> = {
  FAILED_MQ_ENTRY_AT_CURRENT_HEAD: "checks", FAILURE_HANDLING: "checks", MERGE_CONFLICTS: "conflicts", FAILING_REQUIRED: "required", CHANGES_REQUESTED: "changes",
};

/**
 * Where one PR stands in its repository's queue, from the last read; null when it isn't in one and wasn't just
 * removed. GitHub: `isInMergeQueue` and its entry (position 1 being merged reads Merging); a removal from the queue's
 * own event, with GitHub's reason. Graphite: the queue label on the PR (Graphite takes it off when the PR leaves its
 * queue), Merging while Graphite rebases it; a removal is the label taken off by a bot, with Graphite's reason. A label
 * queue: its label on the PR or on one above it, with the line its check shows, printed as the queue wrote it.
 */
export function queueState(f: QueueFacts, q: RepoQueue | null | undefined, now = Date.now()): QueueState | null {
  if (!f.open || !q || q.kind === "none" || q.kind === "other") return null;
  const recent = (e: QueueEvent | undefined) => !!e && now - Date.parse(e.at) <= REMOVED_SHOWN_MS;
  if (q.kind === "github") {
    const e = f.entry ?? null;
    if (f.inMergeQueue || e) return e && (e.state === "LOCKED" || e.position <= 1 && e.state !== "QUEUED") ? { state: "merging" } : { state: "queued", position: e?.position ? e.position : null };
    const last = [...f.events ?? []].reverse().find(x => x.kind === "added" || x.kind === "removed");
    return last?.kind === "removed" && recent(last) ? { state: "removed", reason: last.reason?.trim() || null, at: last.at } : null;
  }
  const label = q.label;
  if (q.kind === "label" && (f.above || label && hasLabel(f.labels, label)))
    return { state: "queued", position: null, ...(f.check ? { line: f.check.title, ...(f.check.url ? { url: f.check.url } : {}) } : {}), ...(f.above && !hasLabel(f.labels, label!) ? { above: f.above } : {}),
      ...(q.needsYou && hasLabel(f.labels, q.needsYou) ? { stuck: true as const, ...(f.next ? { next: f.next } : {}) } : {}) };
  if (label && (f.labels ?? []).some(l => sameLabel(l, label))) return f.graphiteStatus === "REBASING" ? { state: "merging" } : { state: "queued", position: null };
  const last = label ? [...f.events ?? []].reverse().find(x => (x.kind === "labeled" || x.kind === "unlabeled") && !!x.label && sameLabel(x.label, label)) : undefined;
  if (last?.kind === "unlabeled" && last.bot && recent(last)) return { state: "removed", reason: q.kind === "label" ? f.check?.title ?? null : GRAPHITE_REASON[f.graphiteStatus ?? ""] ?? null, at: last.at };
  return null;
}
/**
 * The PRs in a label queue through a PR above them (`QueueFacts.above`): the label goes on the top PR of a stack and
 * covers every open PR under it, so each of those reads as queued. Per covered PR, the number of the nearest labelled
 * one. None where every PR needs the label itself. One pass: a base named by a head branch of the same repository, never past a merged or closed PR.
 */
export function coveredBelow<P extends { repo: string; number: number; open: boolean; head: string; base: string; labels?: readonly string[] | null; queue?: RepoQueue | null }>(prs: readonly P[]): Map<P, number> {
  const at = (repo: string, branch: string) => `${repo.toLowerCase()}:${branch}`;
  const byHead = new Map<string, P>();
  for (const p of prs) if (p.open && p.head) byHead.set(at(p.repo, p.head), p);
  const out = new Map<P, number>();
  for (const top of prs) {
    if (!top.open || !labelQueue(top.queue) || top.queue.every || !hasLabel(top.labels, top.queue.label)) continue;
    const seen = new Set<P>([top]);
    for (let p = byHead.get(at(top.repo, top.base)); p && !seen.has(p); p = byHead.get(at(p.repo, p.base))) {
      // Another labelled PR covers the rest itself.
      if (hasLabel(p.labels, top.queue.label)) break;
      seen.add(p); out.set(p, top.number);
    }
  }
  return out;
}

/** The queue can't land this PR until someone acts on it (invariant 1235). */
export const queueStuck = (s: QueueState | null | undefined): s is QueueState & { state: "queued"; stuck: true } => s?.state === "queued" && !!s.stuck;
/** What is wrong, without what changes between two tries of the same thing ("Tests failed in batch 12"): one problem, one fingerprint. */
export const queueProblem = (s: Pick<QueueState & { state: "queued" }, "line">): string => (s.line ?? "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
/**
 * The queue's next step, from its check's summary: the first line of plain words, its Markdown marks gone. A line that
 * is only links leads to the queue's own page and says nothing to do, so it is passed over. A summary is the queue's to
 * word, so nothing in it decides anything.
 */
export function nextStepOf(summary: unknown): string | null {
  if (typeof summary !== "string") return null;
  // Images first, then links: one pattern for both repeats inside a repeat, and a long summary would hold the worker.
  const unlinked = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<a\b[^>]*>.*?<\/a>|!?\[[^\]]*\]\([^)]*\)|<?https?:\/\/[^\s>]+>?/gi, "");
  for (const raw of summary.slice(0, 4000).split(/\n+/)) {
    if (!/\p{L}/u.test(unlinked(raw).replace(/<[^>]*>/g, ""))) continue;
    const line = raw.replace(/<[^>]*>/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]+/g, "").replace(/^\s*(?:[#>-]+|\d+\.)\s*/, "").replace(/\s+/g, " ").trim();
    if (/\p{L}{2,}\s+\p{L}/u.test(line) && !/^\|/.test(line)) return clipText(line, 300);
  }
  return null;
}
/** In the queue now (queued or merging). */
export const inQueue = (s: QueueState | null): boolean => s?.state === "queued" || s?.state === "merging";

/** "1st", "2nd", "3rd", "4th" in the UI's language (English ordinals by default). */
export function ordinal(n: number, t: Tr = english, locale = "en"): string {
  let form: string;
  try { form = new Intl.PluralRules(locale, { type: "ordinal" }).select(n); } catch { form = "other"; }
  const key = form === "one" ? "prs.queue.ordinal.one" : form === "two" ? "prs.queue.ordinal.two" : form === "few" ? "prs.queue.ordinal.few" : "prs.queue.ordinal.other";
  return t(key, { n });
}
/** A PR's queue state in words, with its tone: "Queued, 3rd", "Merging", "Removed from queue: merge conflicts". */
export function queueWords(s: QueueState, t: Tr = english): { text: string; tone: "muted" | "danger" } {
  if (s.state === "merging") return { text: t("prs.queue.merging"), tone: "muted" };
  if (s.state === "queued" && s.stuck) return { text: s.line ?? t("prs.queue.stuck"), tone: "danger" };
  if (s.state === "queued" && s.line) return { text: s.line, tone: "muted" };
  if (s.state === "queued") return { text: s.position ? t("prs.queue.queuedAt", { position: ordinal(s.position, t) }) : t("prs.queue.queued"), tone: "muted" };
  const reason = s.reason ? (["checks", "conflicts", "required", "changes"].includes(s.reason) ? t(`prs.queue.reason.${s.reason as "checks" | "conflicts" | "required" | "changes"}`) : s.reason) : null;
  return { text: reason ? t("prs.queue.removedBecause", { reason }) : t("prs.queue.removed"), tone: "danger" };
}

/** A ready PR's words where Follow-up can't merge it: its queue's own line where the developer named the check, else that it merges another way. */
export function otherWords(q: RepoQueue | null | undefined, check: QueueCheck | null | undefined, t: Tr = english): { text: string; url?: string } {
  return statusOnly(q) && check ? { text: check.title, ...(check.url ? { url: check.url } : {}) } : { text: t("prs.queue.other") };
}

/** Merge's words on a queued repository: "Add to merge queue", "Add 3 to merge queue" (the scope is in the label). */
export function queueButton(count: number, t: Tr = english): string {
  return count > 1 ? t("prs.queue.addCount", { count }) : t("prs.queue.add");
}
/** Remove's words: how many PRs leave with it, where each has the label itself. */
export const removeButton = (count: number, t: Tr = english): string => count > 1 ? t("prs.queue.removeCount", { count }) : t("prs.queue.remove");

/**
 * Whether Settings draws a repository's Merge queue line: only where a queue was found or the developer set one, so a
 * long list of repositories without queues stays one row each ("Set merge queue…" opens it elsewhere).
 */
export const queueLineShown = (row: { queue: RepoQueue | null; queueSetting: MergeQueueSetting | null }): boolean =>
  !!row.queueSetting || !!row.queue && row.queue.kind !== "none";

/** The Settings line for a repository: "Merge queue: Graphite, label merge-queue", with how it's known. */
export function queueSettingsLine(q: RepoQueue, t: Tr = english): { text: string; from: string } {
  const text = q.kind === "label" ? t(q.every ? "prs.queue.settings.byLabelEvery" : "prs.queue.settings.byLabel", { label: q.label ?? "" }) : q.kind === "other" ? statusOnly(q) && q.check ? t("prs.queue.settings.byCheck", { check: q.check }) : t("prs.queue.settings.other") : q.kind === "graphite" ? t("prs.queue.settings.graphite", { label: q.label ?? GRAPHITE_DEFAULT_LABEL }) : q.kind === "github" ? t("prs.queue.settings.github") : t("prs.queue.settings.none");
  const from = q.from === "setting" ? t("prs.queue.settings.fromSetting") : q.from === "github" ? t("prs.queue.settings.fromGithub") : q.from === "label" ? t("prs.queue.settings.fromLabel") : q.from === "history" ? t("prs.queue.settings.fromHistory") : q.from === "rules" ? t("prs.queue.settings.fromRules") : t("prs.queue.settings.fromNone");
  return { text, from };
}

/**
 * The merge queue a PR's repository uses (invariant 829): what the read resolved, else (a snapshot from before 2.9)
 * GitHub's queue as the repository's merge settings report it.
 */
export function prQueue(s: Pick<ListSnapshot, "queue" | "repoMerge"> | null | undefined): RepoQueue {
  return s?.queue ?? (s?.repoMerge?.mergeQueue ? { kind: "github", label: null, from: "github" } : NO_QUEUE);
}
/** How long after a queue moved a PR's head or base nothing starts for it: a landing shows as merged seconds later. */
export const QUEUE_LANDING_MS = 2 * 60_000;
/**
 * A queue is landing this PR: it moves the base onto main and rewrites the head seconds before GitHub shows it merged,
 * which reads exactly like a push onto a new base (invariant 1234.2, `a-landing-starts-nothing`).
 */
export const landing = (s: { state: string; queueMovedAt?: string } | null | undefined, now = Date.now()): boolean =>
  s?.state === "OPEN" && !!s.queueMovedAt && now - Date.parse(s.queueMovedAt) < QUEUE_LANDING_MS && now >= Date.parse(s.queueMovedAt) - 60_000;
/** Where a PR stands in its repository's queue, from its last read. */
export function prQueueState(pr: { snapshot: ListSnapshot | null }, now = Date.now()): QueueState | null {
  const s = pr.snapshot;
  if (!s) return null;
  return queueState({ open: s.state === "OPEN", inMergeQueue: s.inMergeQueue, entry: s.queueEntry, labels: s.labels, events: s.queueEvents, graphiteStatus: s.graphiteMergeStatus, check: s.queueCheck, above: s.queueAbove, next: s.queueNext }, prQueue(s), now);
}
