import { z } from "zod";
import type { Pr, Snapshot } from "../shared/model";
import { cacheAge } from "../shared/cache-age";
import type { PluginCallResult } from "./call-plugin";
import type { Observation } from "./github";

/**
 * Forgejo pull requests, read through the paseo-forgejo plugin (invariant 1004, `forgejo-reads-through-its-plugin`).
 *
 * A Forgejo repository is `owner/name`, the same shape as GitHub's, so nothing in a key says which forge it lives on.
 * Follow-up reads every `owner/name` PR on GitHub first. Only a PR GitHub couldn't read (no complete status and an
 * error) is asked about here, and only when Paseo's plugin list shows paseo-forgejo installed and on. A repository it
 * answered for is remembered in memory and read here first from then on, so GitHub isn't asked (and doesn't 404) on
 * every tick. Read-only: nothing here writes, and without the plugin nothing here calls anything.
 *
 * The plugin's RPC isn't published anywhere Follow-up can read its contract from, so `forgejoPullSchema` is the shape
 * this reader expects, from the issue that asked for it (#981): `forgejo.items.detail` with
 * `{ owner, repo, number, kind: "pull", force }`, answering the pull request's state, URL, head SHA, branches,
 * mergeability, reviews and its Forgejo Actions commit statuses (`checks[]`, `checkState`, `checksError`). The schema is
 * lenient (unknown fields pass, a few common aliases are read) and anything it can't read is "status unavailable",
 * never a guess.
 */
export const FORGEJO_PLUGIN_ID = "paseo-forgejo";
export const FORGEJO_DETAIL_RPC = "forgejo.items.detail";
/** How often an open Forgejo PR is read in the background; a hot, fresh or watched PR is read every pass. */
export const FORGEJO_OPEN_READ_MS = 30_000;
/** How many detail calls run at once. */
const FORGEJO_PARALLEL = 4;
/** One detail call's limit: the plugin reads its own host. */
export const FORGEJO_TIMEOUT_MS = 8_000;
export const FORGEJO_UNAVAILABLE = "Forgejo status unavailable; check the paseo-forgejo plugin and its access to the repository";

/** How many reviews and checks one answer may carry, and how many labels. */
const FORGEJO_ITEMS_MAX = 500;
const FORGEJO_LABELS_MAX = 100;
const text = z.string().max(2_000);
const check = z.object({
  name: text.optional(), context: text.optional(),
  state: text.optional(), status: text.optional(),
}).passthrough();
const review = z.object({
  state: text.optional(),
  user: z.union([text, z.object({ login: text.optional() }).passthrough()]).optional(),
  author: text.optional(),
  submittedAt: text.optional(), submitted_at: text.optional(),
  commit: text.optional(), commit_id: text.optional(),
}).passthrough();
/** What `forgejo.items.detail` answers for a pull request, as this reader expects it (see the module comment). */
export const forgejoPullSchema = z.object({
  title: text.default(""),
  url: text,
  state: text,
  merged: z.boolean().optional(),
  draft: z.boolean().optional(),
  head: z.union([text, z.object({ sha: text.optional(), ref: text.optional() }).passthrough()]).optional(),
  headSha: text.optional(),
  headBranch: text.optional(), branch: text.optional(),
  base: z.union([text, z.object({ ref: text.optional() }).passthrough()]).optional(),
  baseBranch: text.optional(),
  defaultBranch: text.optional(),
  mergeable: z.boolean().nullable().optional(),
  reviewDecision: text.optional(),
  reviews: z.array(review).max(FORGEJO_ITEMS_MAX).optional(),
  checks: z.array(check).max(FORGEJO_ITEMS_MAX).optional(),
  checkState: text.optional(),
  checksError: text.nullable().optional(),
  mergedAt: text.nullable().optional(), merged_at: text.nullable().optional(),
  closedAt: text.nullable().optional(), closed_at: text.nullable().optional(),
  mergeCommit: text.nullable().optional(), merge_commit_sha: text.nullable().optional(),
  labels: z.array(z.union([text, z.object({ name: text }).passthrough()])).max(FORGEJO_LABELS_MAX).optional(),
}).passthrough();
export type ForgejoPull = z.infer<typeof forgejoPullSchema>;

const FAILED = new Set(["failure", "failed", "error", "errored"]);
const PENDING = new Set(["pending", "running", "queued", "waiting", "blocked", "in_progress"]);
const CANCELLED = new Set(["cancelled", "canceled"]);
const lower = (s: string | undefined) => (s ?? "").toLowerCase();

/** A detail answer as a Follow-up snapshot, `askedAt` being when it was asked (checks-belong-to-the-current-head). */
export function forgejoSnapshot(pull: ForgejoPull, askedAt: string): { snapshot: Snapshot; error: string | null } {
  const head = (typeof pull.head === "string" ? pull.head : pull.head?.sha) || pull.headSha || "";
  const headBranch = pull.headBranch ?? pull.branch ?? (typeof pull.head === "object" ? pull.head?.ref : undefined) ?? "";
  const base = pull.baseBranch ?? (typeof pull.base === "string" ? pull.base : pull.base?.ref) ?? "";
  const merged = pull.merged === true || lower(pull.state) === "merged";
  const state: Snapshot["state"] = merged ? "MERGED" : lower(pull.state) === "closed" ? "CLOSED" : "OPEN";
  const checks = (pull.checks ?? []).map(c => ({ name: c.name ?? c.context ?? "check", state: lower(c.state ?? c.status) }));
  const failedChecks = [...new Set(checks.filter(c => FAILED.has(c.state)).map(c => c.name))];
  const cancelledChecks = [...new Set(checks.filter(c => CANCELLED.has(c.state)).map(c => c.name))];
  const overall = lower(pull.checkState);
  const runningChecks = [...new Set(checks.filter(c => PENDING.has(c.state)).map(c => c.name))];
  const running = !!runningChecks.length || (!checks.length && PENDING.has(overall));
  if (!checks.length && FAILED.has(overall)) failedChecks.push("Forgejo Actions");
  const checksError = pull.checksError || null;
  return {
    snapshot: {
      title: pull.title, url: pull.url, state, head, base, trunk: pull.defaultBranch ?? base, draft: !!pull.draft,
      headBranch, graphiteMergeStatus: null,
      conflict: state === "OPEN" && pull.mergeable === false,
      reviewDecision: pull.reviewDecision ?? reviewDecisionOf(pull.reviews ?? []),
      changesRequested: changesRequestedOf(pull.reviews ?? []), ...approvedByOf(pull.reviews ?? []),
      mergeWhenReady: "unknown",
      threads: [],
      failedChecks, checksPending: running, checksRunning: running, ...(runningChecks.length ? { runningChecks } : {}),
      ...(cancelledChecks.length ? { cancelledChecks } : {}),
      checksHead: head || null, checksSeen: checks.length,
      // Checks Forgejo couldn't say: the status isn't complete, so no surface reads "passed" off an empty list.
      complete: !!head && (state !== "OPEN" || !checksError),
      observedAt: askedAt,
      mergedAt: pull.mergedAt ?? pull.merged_at ?? null,
      closedAt: state === "OPEN" ? null : pull.closedAt ?? pull.closed_at ?? pull.mergedAt ?? pull.merged_at ?? undefined,
      mergeCommit: pull.mergeCommit ?? pull.merge_commit_sha ?? null,
      ...(pull.labels ? { labels: pull.labels.map(l => typeof l === "string" ? l : l.name).slice(0, FORGEJO_LABELS_MAX) } : {}), // blind-cut-ok: a list of labels capped by count, no text cut
      prWorkflow: "github",
    },
    error: checksError && state === "OPEN" ? `Forgejo checks unavailable: ${checksError.slice(0, 200)}` : null,
  };
}

const reviewer = (r: z.infer<typeof review>) => (typeof r.user === "string" ? r.user : r.user?.login) ?? r.author ?? "";
/** Each reviewer's newest deciding review (a comment decides nothing): any change request wins, then an approval. */
function latestByReviewer(reviews: readonly z.infer<typeof review>[]) {
  const latest = new Map<string, z.infer<typeof review>>();
  for (const r of reviews) { const s = lower(r.state); if (s === "approved" || s === "request_changes" || s === "changes_requested") latest.set(reviewer(r), r); }
  return [...latest.values()];
}
function reviewDecisionOf(reviews: readonly z.infer<typeof review>[]): string {
  const latest = latestByReviewer(reviews).map(r => lower(r.state));
  if (latest.some(s => s !== "approved")) return "CHANGES_REQUESTED";
  return latest.length ? "APPROVED" : "";
}
function changesRequestedOf(reviews: readonly z.infer<typeof review>[]): Snapshot["changesRequested"] {
  const asks = latestByReviewer(reviews).filter(r => lower(r.state) !== "approved");
  const newest = asks.at(-1);
  if (!newest) return null;
  return { at: newest.submittedAt ?? newest.submitted_at ?? "", commit: newest.commit ?? newest.commit_id ?? null, by: reviewer(newest) || null };
}

function approvedByOf(reviews: readonly z.infer<typeof review>[]): Pick<Snapshot, "approvedBy"> {
  const by = latestByReviewer(reviews).filter(r => lower(r.state) === "approved" && reviewer(r)).map(r => ({ by: reviewer(r), ...(r.commit ?? r.commit_id ? { commit: (r.commit ?? r.commit_id)! } : {}) })).slice(-5).reverse();
  return by.length ? { approvedBy: by } : {};
}

export type ForgejoCall = (input: { owner: string; repo: string; number: number; kind: "pull"; force: boolean }) => Promise<PluginCallResult<unknown>>;

/**
 * The Forgejo reader. `installed` answers from Paseo's plugin list (one shared, cached read); `call` is the worker's
 * callPlugin bound to `paseo-forgejo` / `forgejo.items.detail`. Never throws.
 */
export class Forgejo {
  /** Repositories paseo-forgejo answered for: read here first, GitHub isn't asked. Lower-case. */
  private repos = new Set<string>();
  private last = new Map<string, { observation: Observation; at: number }>();
  /** Detail calls made, for tests. */
  calls = 0;
  constructor(private installed: () => Promise<boolean>, private call: ForgejoCall, private now = Date.now) {}

  /** Whether `repo` is known to be on Forgejo (paseo-forgejo answered for it in this process). */
  known(repo: string): boolean { return this.repos.has(repo.toLowerCase()); }

  /** Whether the plugin is there to ask; false on any doubt (no list, a failed read). */
  async available(): Promise<boolean> { return this.installed().catch(() => false); }

  /**
   * Reads `prs` through the plugin. A PR it has no answer for gets `fallback`'s observation (GitHub's, or for a known
   * Forgejo repository its last known status with an error). `fresh` reads skip the background pace.
   */
  async observe(prs: readonly Pr[], o: { background?: boolean; fresh?: Set<string>; hot?: Set<string>; watched?: ReadonlyMap<string, number> }, fallback: (p: Pr) => Observation): Promise<Map<string, Observation>> {
    const result = new Map<string, Observation>();
    const queue = [...prs];
    const work = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) result.set(p.key, await this.read(p, o, fallback));
    };
    await Promise.all(Array.from({ length: Math.min(FORGEJO_PARALLEL, queue.length) }, work));
    return result;
  }

  /** The plugin was removed or turned off: forget what it answered, so GitHub reads those repositories again. */
  forget(): void { this.repos.clear(); this.last.clear(); }

  /** Drops the status of every PR no longer tracked (a-map-by-id-forgets-what-is-gone); `tracked` is asked only when there is one. */
  keep(tracked: () => ReadonlySet<string>): void {
    if (!this.last.size) return;
    const keys = tracked();
    for (const key of this.last.keys()) if (!keys.has(key)) this.last.delete(key);
  }
  /** How many PRs' statuses are in memory, for tests. */
  held(): number { return this.last.size; }

  private async read(p: Pr, o: { background?: boolean; fresh?: Set<string>; hot?: Set<string>; watched?: ReadonlyMap<string, number> }, fallback: (p: Pr) => Observation): Promise<Observation> {
    const fresh = !!o.fresh?.has(p.key);
    const last = this.last.get(p.key);
    if (last && !fresh && o.background && !o.hot?.has(p.key)) {
      const settled = last.observation.snapshot?.complete && last.observation.snapshot.state !== "OPEN";
      // A closed one an agent began to wait on since its last read is read again: it may have been reopened.
      const reopened = last.observation.snapshot?.state === "CLOSED" && last.at < (o.watched?.get(p.key) ?? 0);
      if (settled && !reopened || cacheAge(this.now(), last.at) < FORGEJO_OPEN_READ_MS) return last.observation;
    }
    const [owner, name] = p.repo.split("/");
    const askedAt = new Date(this.now()).toISOString();
    this.calls++;
    const answer = await this.call({ owner: owner!, repo: name!, number: p.number, kind: "pull", force: fresh }).catch((error: unknown): PluginCallResult<unknown> => ({ status: "unknown", reason: "error", message: String(error) }));
    const parsed = answer.status === "ok" ? forgejoPullSchema.safeParse(pullOf(answer.value)) : null;
    if (!parsed?.success) {
      if (!this.known(p.repo)) return fallback(p);
      // A repository on Forgejo whose read failed this time: keep what is known (a-github-limit-never-blanks-a-known-pr).
      const known = last?.observation.snapshot ?? (p.snapshot?.complete ? p.snapshot : null);
      return { snapshot: known ? { ...known } : null, error: FORGEJO_UNAVAILABLE };
    }
    this.repos.add(p.repo.toLowerCase());
    const observation = forgejoSnapshot(parsed.data, askedAt);
    this.last.set(p.key, { observation, at: this.now() });
    return observation;
  }
}

/** The pull request in an answer: the item itself, or under `item` / `pull`. */
function pullOf(value: unknown): unknown {
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (v.item && typeof v.item === "object") return v.item;
    if (v.pull && typeof v.pull === "object") return v.pull;
  }
  return value;
}

/** Whether paseo-forgejo is installed and on, from Paseo's plugin list rows; false when the list isn't known. */
export function forgejoInstalled(rows: readonly { id: string; enabled?: boolean; status?: string }[] | null | undefined): boolean {
  const row = rows?.find(r => r.id === FORGEJO_PLUGIN_ID);
  return !!row && row.enabled !== false && (!row.status || ["running", "loaded", "ready"].includes(row.status));
}
