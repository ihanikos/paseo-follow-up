/**
 * Only the newest run of each check on a head decides it (invariant 497, `superseded-runs-never-decide`).
 *
 * GitHub keeps every run on a commit: a PR opened with a label gets one workflow run from `opened` and one from
 * `labeled`, a re-run or a second push event adds another, and each run's jobs report as their own check runs under the
 * same name. The rollup lists all of them, so a stale run's failure (or the cancelled run a newer one superseded) read
 * as the head's result and ended a wait while the real run was still queued. Every reader of a head's checks goes
 * through `latestChecks` first: one entry per check (its kind, name and workflow), the newest run's. Two workflows
 * can each have a job of the same name: those are two checks, and a pass of one never hides the other's failure.
 *
 * Between two runs of a workflow the run's own id decides, not the job's: GitHub numbers jobs as it creates them, so an
 * older run's job can have the larger id (two runs created together, or a job that waited for another). Within a run,
 * and where no run is known, the order below. Two things follow:
 * - An older run started again keeps its id, so the newer one still counts: the older one replays the older event.
 * - A newer run that skipped the job or was cancelled says nothing about it, so it replaces only what was created before
 *   its entry. A label's run skips within seconds; what the first run's job finds after that still counts.
 *
 * Order within a run: GitHub's numeric id (`databaseId` in GraphQL, `id` in REST, GitLab's job `id`) grows with creation, so a newer
 * run that is still queued (no start time yet) wins over an older one that already finished. Without an id the start
 * time decides, then the creation time; without either the later entry in the list.
 */
export type CheckLike = {
  __typename?: string; name?: string | null; context?: string | null;
  databaseId?: number | string | null; id?: number | string | null;
  checkSuite?: { app?: { databaseId?: number | null } | null; workflowRun?: { databaseId?: number | null; workflow?: { databaseId?: number | null } | null } | null } | null;
  startedAt?: string | null; started_at?: string | null; createdAt?: string | null; created_at?: string | null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const time = (v: unknown): number | null => {
  const n = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** What a query asks of a check run so `checkKey` can tell whose it is. Every query that lists a head's checks has it. */
export const CHECK_SOURCE = "checkSuite{app{databaseId} workflowRun{databaseId workflow{databaseId}}}";
/** A check's kind and name: a status context and a check run never replace each other. */
export const checkName = (c: CheckLike): string => `${c.__typename === "StatusContext" || (!c.name && c.context) ? "status" : "run"}:${c.name ?? c.context ?? ""}`;
/** What makes two entries the same check: its kind and name, and the workflow (or, outside Actions, the app) it comes from. */
export const checkKey = (c: CheckLike): string => `${checkName(c)}\n${c.checkSuite?.workflowRun?.workflow?.databaseId ?? `app ${c.checkSuite?.app?.databaseId ?? ""}`}`;

/** Whether `b` was created after `a` (see the order above). */
function newer(a: CheckLike, b: CheckLike): boolean {
  const ia = num(a.databaseId ?? a.id), ib = num(b.databaseId ?? b.id);
  if (ia !== null && ib !== null && ia !== ib) return ib > ia;
  const sa = time(a.startedAt ?? a.started_at), sb = time(b.startedAt ?? b.started_at);
  if (sa !== null && sb === null) return true; // started vs not started yet: the queued one is the newer run
  if (sa === null && sb !== null) return false;
  if (sa !== null && sb !== null && sa !== sb) return sb > sa;
  const ca = time(a.createdAt ?? a.created_at), cb = time(b.createdAt ?? b.created_at);
  if (ca !== null && cb !== null && ca !== cb) return cb > ca;
  return true; // no order known: the later entry in the list
}

/** The one of a check's entries that counts, whatever order they come in (see above). Never empty. */
function newestOf<T extends CheckLike>(all: readonly T[]): T {
  const last = (of: readonly T[]) => of.reduce((a, b) => newer(a, b) ? b : a);
  const runs = new Map<number, T[]>();
  for (const c of all) {
    const run = num(c.checkSuite?.workflowRun?.databaseId);
    if (run === null) return last(all);
    runs.set(run, [...runs.get(run) ?? [], c]);
  }
  // Each run's own result, the newest run first. Compared all at once: in pairs, three runs could each beat the next.
  const each = [...runs].sort(([a], [b]) => b - a).map(([, of]) => last(of));
  const told = each.find(c => !["skipped", "cancelled"].includes(checkVerdict(c)));
  return each.find(c => !told || c === told || newer(told, c))!;
}

/** One entry per check, the newest run of each, in the order each check first appeared. Unnamed entries are kept as they are. `keyOf`: `checkName` for one check known by name alone (a queue's). */
export function latestChecks<T extends CheckLike>(checks: readonly T[], keyOf: (c: CheckLike) => string = checkKey): T[] {
  const same = new Map<string, T[]>(), out: (T | T[])[] = [];
  for (const c of checks) {
    if (!c || (!c.name && !c.context)) { out.push(c); continue; }
    const key = keyOf(c), seen = same.get(key);
    if (seen) seen.push(c); else { const first = [c]; same.set(key, first); out.push(first); }
  }
  return out.map(x => Array.isArray(x) ? newestOf(x) : x).filter(c => c !== null);
}

/**
 * What one check's newest run says, the one rule every reader of a head's checks uses (invariant 855,
 * `a-cancelled-check-never-failed`): the checks notice and `wait_for_checks` (`parsePr`), rows and chips, the Pull
 * requests page's rows and facts, and GitLab's `checksOf`.
 *
 * - `cancelled`: CANCELLED or STALE (GitHub), `canceled` (GitLab). Never a failure: a newer run cancels an older one
 *   on the same head (CI's `concurrency`), and a job only the older event ran stays cancelled with no newer run. It
 *   counts as nothing reported: a required one is still awaited, any other is left out.
 * - `skipped`: SKIPPED or NEUTRAL; reported, never a failure.
 * - `running`: not finished (no conclusion yet counts as running).
 */
export type CheckVerdict = "running" | "failed" | "passed" | "skipped" | "cancelled";
const RUNNING_STATES = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"]);
/** Conclusions (GitHub check runs and statuses, upper case) that are a failure. CANCELLED is not one (above). */
export const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const CANCELLED_STATES = new Set(["CANCELLED", "STALE"]);
const SKIPPED_STATES = new Set(["SKIPPED", "NEUTRAL"]);

export function checkVerdict(c: CheckLike & { status?: string | null; conclusion?: string | null; state?: string | null }): CheckVerdict {
  const status = c.__typename === "StatusContext" ? null : c.status ?? null;
  const state = (status && status.toUpperCase() !== "COMPLETED" ? "PENDING" : c.conclusion ?? c.state ?? null)?.toUpperCase() ?? null;
  if (!state || RUNNING_STATES.has(state)) return "running";
  if (FAILED_CONCLUSIONS.has(state)) return "failed";
  if (CANCELLED_STATES.has(state)) return "cancelled";
  if (SKIPPED_STATES.has(state)) return "skipped";
  return "passed";
}

/**
 * Graphite's own check on a PR stacked on another: in progress until the PRs below it merge, with no run behind it. Its
 * title is the proof; the caller knows whether an open PR is below. 2026-12-29, public repositories: this name and title
 * on 29 of 29 PRs above an open one, finished on 9 of 9 PRs on the default branch.
 */
export const waitsForStack = (c: CheckLike & { title?: string | null }): boolean =>
  c.name === "Graphite / mergeability_check" && !c.checkSuite?.workflowRun && /\bdownstack\b/i.test(c.title ?? "");

/** Check counts by state in a rollup's query: the whole connection's, whatever page of nodes comes back. */
export const CHECK_COUNTS = "checkRunCountsByState{state count} statusContextCountsByState{state count}";
/**
 * The failed and running checks a rollup's counts report past the page of checks that came with it (invariant
 * 1215, `a-row-sees-every-check`). GitHub counts every run, so this subtracts what the page itself holds, replaced runs
 * included. It can't tell a replaced run past the page from a current one: such a failure counts until its PR is read
 * whole. Without counts (GitLab, Forgejo) or with every check on the page: nothing.
 */
export function pastPage(contexts: { nodes?: readonly CheckLike[] | null; checkRunCountsByState?: readonly StateCount[] | null; statusContextCountsByState?: readonly StateCount[] | null } | null | undefined): { failed: number; running: number } {
  const counts = [...contexts?.checkRunCountsByState ?? [], ...contexts?.statusContextCountsByState ?? []];
  const past = (verdict: CheckVerdict) => Math.max(0,
    counts.reduce((sum, c) => sum + (c?.state && checkVerdict({ state: c.state }) === verdict ? Number(c.count) || 0 : 0), 0)
    - (contexts?.nodes ?? []).filter(c => c && checkVerdict(c) === verdict).length);
  return { failed: past("failed"), running: past("running") };
}
type StateCount = { state?: string | null; count?: number | null };
