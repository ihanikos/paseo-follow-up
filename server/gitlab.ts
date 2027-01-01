import { latestChecks } from "../shared/latest-checks";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import type { Pr, Snapshot } from "../shared/model";
import { cadence, dueForRead, GITLAB_RESERVE, paceKey, paceLimited, paceNow, paceRoom, paceTake, type ServerRate, PACE_PAUSE_MAX_MS, PACE_PAUSE_MS, UNREAD_FIRST_MS, UNREAD_MAX_MS, unreadPace, type Budget } from "../shared/poll";
import { cacheAge } from "../shared/cache-age";
import { gitlabMrApi, gitlabParts, gitlabProjectApi, NOT_ARCHIVED, parsePrKey, repoUrl, prKeyOf, prOfUrl, prUrl } from "../shared/forge";
import type { InboxPr } from "../shared/pr-inbox";
import { GITLAB_USER } from "../shared/reviewers";
import { GITLAB_LIMITED, GITLAB_NO_PIPELINE, gitlabPipelineOnHead, realPrError } from "../shared/pr-actions";
import { GithubWriteError, ReviewRequestError, type Observation } from "./github";
import { ReadBackoff } from "./read-backoff";
import { httpStatusOf } from "./http-status";
import { mergeUnread } from "./deployment-anchor";

/**
 * GitLab merge requests, read through `glab api` (invariant 335, `gitlab-reads-load-on-demand`). Loaded only by a
 * dynamic import from `Github.observe` when a tracked PR is a GitLab one, so a GitHub-only host never loads it. Each MR
 * maps onto the same Snapshot GitHub's reader fills, so every surface, repair and wait reads it unchanged:
 * state, head (sha), base (target_branch), draft, conflicts, approvals (reviewDecision), unresolved resolvable
 * discussions (threads), the head pipeline's jobs (failedChecks; an allow_failure job is optional, otherFailedChecks),
 * detailed_merge_status (mergeStateStatus) and `prWorkflow: "gitlab"`. Auth is glab's own, per host (`glab auth login`,
 * or GITLAB_TOKEN with GITLAB_HOST); `FOLLOW_UP_GLAB_BIN` names another glab (the tests' fake).
 *
 * Cost (`gitlab-hot-reads-cost-two-calls`): the backoff is GitHub's (shared/poll.ts `dueForRead`). A due MR, hot or
 * not, costs the MR and its approvals (two calls: gitlab.com moves no MR field on an approval, checked live). Its head
 * pipeline's jobs are read again only while it runs or when it moved (`pipelinePrint`: head, id, status); its
 * discussions only while the last read had an unresolved one (a resolve moves no MR field either), when what tells of a
 * new one moved (`notesPrint`: user_notes_count, updated_at, head, merge status, state, target), on a fresh read
 * (Refresh), or when the last full read is FULL_READ_MS (10 min) old.
 *
 * Pace (`gitlab-reads-are-paced-per-host`, shared/poll.ts `Pace`): each host's calls a minute live in the same budgets
 * map as GitHub's accounts (Github passes its own). A tick reads the developer's Refresh and foreground reads first and
 * never holds them back, then hot MRs, then settled ones, longest unread first, while the host's window has calls left
 * for the MR's likely cost (`likelyCost`); an MR held back keeps its last snapshot, whose age shows as GitHub's does.
 * A host that sends RateLimit headers (read with `glab api -i`, `glabInclude`) paces background reads by its own
 * Remaining instead, keeping GITLAB_RESERVE for the developer until Reset (`gitlab-reads-follow-the-host-budget`).
 *
 * Rate limits (HTTP 429, `gitlab-rate-limit-pauses-the-host`): the pace halves, and like GitHub's out-of-budget nothing
 * more is read on that host until the pause ends; each MR keeps its last snapshot, with a plain line ("GitLab is
 * rate-limiting requests; status as of HH:MM UTC", not a failed read: it never makes an MR hot or forces a full read),
 * nothing blanked, and an MR never read yet says when reads resume. glab 1.132.0 prints only `glab: HTTP 429` (no
 * Retry-After), so the pause is GitLab.com's one-minute window, doubling while 429s repeat, up to 15 minutes; a
 * successful read ends the doubling.
 * Writes (the developer's Merge, When ready, a stacked MR's retarget, Add reviewers; never on its own, invariant 6) run
 * `glab mr update` with `--repo <project URL>` (`glabRun`), and `glab api` for merging and turning auto-merge off. Merge
 * and When ready are one `PUT .../merge` pinned to the reviewed head (`sha`): glab 1.132.0's `mr merge --auto-merge` asks for
 * auto-merge only while the MR's deprecated `pipeline` field runs, which gitlab.com leaves null, so it merged at once.
 */
export type GlabApi = (host: string, path: string) => Promise<unknown>;
type Node = Record<string, any>;

export class GlabError extends Error {
  constructor(message: string, readonly status: number | null, readonly missing = false, readonly retryAfterMs: number | null = null, readonly rate: ServerRate | null = null) { super(message); }
}
/** The host's RateLimit numbers on a `glab api` answer (`-i`), by the parsed body: GlabApi stays body-only. */
export const glabRates = new WeakMap<object, ServerRate>();
/**
 * Splits `glab api -i` output (glab 1.132.0: `HTTP/2.0 200 OK`, `Name: value` lines, a blank line, then the body) into
 * the body and GitLab's RateLimit-Limit/-Remaining/-Reset (Reset: Unix seconds; a small number is seconds from now).
 * Output without a status line is all body; a response without all three headers has no rate.
 */
export function glabInclude(out: string, now = Date.now()): { body: string; rate: ServerRate | null } {
  if (!out.startsWith("HTTP/")) return { body: out, rate: null };
  const m = /\r?\n\r?\n/.exec(out);
  const head = m ? out.slice(0, m.index) : out, body = m ? out.slice(m.index + m[0].length) : "";
  const h = new Map(head.split(/\r?\n/).slice(1).map(l => { const i = l.indexOf(":"); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()] as const; }));
  const limit = Number(h.get("ratelimit-limit")), remaining = Number(h.get("ratelimit-remaining")), reset = Number(h.get("ratelimit-reset"));
  if (![limit, remaining, reset].every(n => Number.isFinite(n) && n >= 0) || !h.has("ratelimit-limit") || !h.has("ratelimit-remaining") || !h.has("ratelimit-reset")) return { body, rate: null };
  return { body, rate: { limit, remaining, resetAt: reset > 1e9 ? reset * 1000 : now + reset * 1000 } };
}
/**
 * GitLab's Retry-After, as glab prints it when the 429 carries RateLimit headers: `glab: rate limited by <name>, retry
 * after 42s` (checked against glab 1.132.0; gitlab.com's edge 429 carries none and prints only `glab: HTTP 429`).
 */
export const glabRetryAfterMs = (stderr: string): number | null => { const m = /retry after (\d+)\s*s\b/i.exec(stderr); return m ? Number(m[1]) * 1000 : null; };
const TIMEOUT_MS = 25_000;
/**
 * The arguments and environment for `glab api` against `host` (checked against glab 1.132.0): `--hostname` names a host
 * explicitly, but glab refuses one with a port, so a `host:port` goes in `GITLAB_HOST` instead. glab's own update check
 * (a request to gitlab.com) is off, so is its usage telemetry (otherwise a POST to the host's /usage_data/track_event on
 * every call, outside the project), and the worker's directory is never glab's git context. Prompts are off with
 * GLAB_NO_PROMPT (1.132.0 deprecates NO_PROMPT and prints a warning ahead of every error for it).
 */
export function glabArgs(host: string, path: string, env: NodeJS.ProcessEnv): { args: string[]; env: NodeJS.ProcessEnv } {
  const ported = host.includes(":");
  return {
    args: ["api", ...(ported ? [] : ["--hostname", host]), path],
    env: { ...env, ...(ported ? { GITLAB_HOST: host } : {}), GLAB_CHECK_UPDATE: "false", GLAB_SEND_TELEMETRY: "false", NO_COLOR: "1", GLAB_NO_PROMPT: "1" },
  };
}
/** The HTTP status in glab's error text: `HTTP nnn` or a status leading a line, never a number in a URL (server/http-status.ts). */
export const glabStatus = (stderr: string): number | null => httpStatusOf(stderr);
/** `glab api`, parsed as JSON. An argument array, never a shell. Paging is ours: glab's `--paginate` prints one array per page back to back. */
export function glabApi(env: NodeJS.ProcessEnv = process.env): GlabApi {
  const bin = env.FOLLOW_UP_GLAB_BIN || "glab";
  return (host, path) => new Promise((resolve, reject) => {
    const run = glabArgs(host, path, env);
    // -i: the response headers come first, for the host's RateLimit numbers (glabInclude).
    execFile(bin, ["api", "-i", ...run.args.slice(1)], { env: run.env, cwd: tmpdir(), timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const { body, rate } = glabInclude(String(stdout ?? ""));
      if (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const text = String(stderr ?? "");
        reject(new GlabError(text.trim().split("\n")[0] || error.message, glabStatus(text), code === "ENOENT", glabRetryAfterMs(text), rate));
        return;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(body); } catch { reject(new GlabError("glab returned something that isn't JSON", null)); return; }
      if (rate && parsed && typeof parsed === "object") glabRates.set(parsed, rate);
      resolve(parsed);
    });
  });
}

/**
 * Any other glab command (`mr update`, a PUT or POST through `glab api`) against `host`, its stdout: the same
 * environment as glabArgs (no update check, `GITLAB_HOST` for a host with a port, run outside any git checkout). An
 * argument array, never a shell.
 */
export type GlabRun = (args: string[], host: string) => Promise<string>;
export function glabRun(env: NodeJS.ProcessEnv = process.env, timeoutMs = TIMEOUT_MS): GlabRun {
  const bin = env.FOLLOW_UP_GLAB_BIN || "glab";
  return (args, host) => new Promise((resolve, reject) => {
    const { env: runEnv } = glabArgs(host, "", env);
    execFile(bin, args, { env: runEnv, cwd: tmpdir(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) { reject(Object.assign(error, { stderr: String(stderr ?? "") })); return; }
      resolve(String(stdout));
    });
  });
}
/** `glab api` for a file's raw bytes (an upload GitLab serves as stored, never JSON), at most `max` bytes. */
export type GlabBytes = (host: string, path: string, max: number) => Promise<Buffer>;
export function glabBytes(env: NodeJS.ProcessEnv = process.env): GlabBytes {
  const bin = env.FOLLOW_UP_GLAB_BIN || "glab";
  return (host, path, max) => new Promise((resolve, reject) => {
    const run = glabArgs(host, path, env);
    // One byte over the cap fails the read: an image over 5 MB is never held whole.
    execFile(bin, run.args, { env: run.env, cwd: tmpdir(), timeout: TIMEOUT_MS, maxBuffer: max + 1, encoding: "buffer", windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const text = Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? "");
        if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") { reject(new GlabError("The image is over 5 MB.", null)); return; }
        reject(new GlabError(text.trim().split("\n")[0] || error.message, glabStatus(text), (error as NodeJS.ErrnoException).code === "ENOENT", glabRetryAfterMs(text)));
        return;
      }
      resolve(stdout as Buffer);
    });
  });
}
type Method = "squash" | "merge" | "rebase";
/**
 * Merge or When ready as one `glab api --method PUT .../merge` (never `glab mr merge`, see above), pinned to the reviewed
 * head. When ready sends `auto_merge` and its pre-17 name `merge_when_pipeline_succeeds` (self-managed GitLab before
 * `auto_merge` ignores the new key and would merge at once). `squash` only when chosen: otherwise, and for "rebase", the
 * project's own merge method and squash setting apply. Fields go with -f (string) and -F (typed booleans), the path last.
 */
export function glabMergeArgs(repo: string, iid: number, o: { method?: Method | null; head: string; auto: boolean }): string[] {
  const call = glabArgs(gitlabParts(repo).host, gitlabMrApi(repo, iid, "/merge"), {});
  const fields = ["-f", `sha=${o.head}`, ...(o.auto ? ["-F", "auto_merge=true", "-F", "merge_when_pipeline_succeeds=true"] : []), ...(o.method === "squash" ? ["-F", "squash=true"] : [])];
  return ["api", "--method", "PUT", ...fields, ...call.args.slice(1)];
}
/** `glab mr update` to point a stacked MR at a new target branch. */
export const glabRetargetArgs = (repo: string, iid: number, base: string) => ["mr", "update", String(iid), "--repo", repoUrl(repo), "--yes", "--target-branch", base];
/** `glab mr update` adding reviewers (`+login` adds, never replaces who is already asked). */
export const glabReviewerArgs = (repo: string, iid: number, logins: string[]) => ["mr", "update", String(iid), "--repo", repoUrl(repo), "--yes", ...logins.flatMap(l => ["--reviewer", `+${l}`])];
/** `glab mr update` taking review requests back (`-login` removes only that reviewer; Undo of Add reviewers). */
export const glabRemoveReviewerArgs = (repo: string, iid: number, logins: string[]) => ["mr", "update", String(iid), "--repo", repoUrl(repo), "--yes", ...logins.flatMap(l => ["--reviewer", `-${l}`])];
/**
 * Approve (invariant 409, `gitlab-approve-is-pinned`): `POST .../approve` with `sha`, the head the developer saw, so a push
 * since answers 409 and nothing is approved; `POST .../unapprove` takes the developer's own approval back (the page's Undo).
 */
export function glabApproveArgs(repo: string, iid: number, head: string | null): string[] {
  const call = glabArgs(gitlabParts(repo).host, gitlabMrApi(repo, iid, head === null ? "/unapprove" : "/approve"), {});
  return ["api", "--method", "POST", ...(head === null ? [] : ["-f", `sha=${head}`]), ...call.args.slice(1)];
}
/** What GitLab's 409 on a pinned approve means, in the page's words. */
/** Rerun failed checks on GitLab: a push since the developer looked, or no pipeline on the head to retry. */
export const GITLAB_RETRY_PUSHED_SINCE = "New commits on it since you looked, so no pipeline was retried. Look again first.";
export const GITLAB_NO_PIPELINE_TO_RETRY = "Its latest commit has no pipeline on GitLab to retry.";
export const GITLAB_PUSHED_SINCE = "New commits on it since you looked, so nothing was approved. Look again first.";
/** What a rate-limited write says: GitLab refused it before doing anything, so it's certain. */
export const gitlabRateLimited = (nothing: string) => `GitLab is rate-limiting requests right now; ${nothing}. Try again in a minute.`;
/**
 * A failed glab write. Certain only with evidence (gitlab-write-certain-only-with-evidence): GitLab answered a 4xx
 * (`glabStatus`, the one status reader; a 429 is a rate limit), or GitLab wasn't reached (glab missing, "no such host",
 * "connection refused"). Everything else is uncertain, every 5xx included, and a Go error after the request went out
 * (EOF, a GOAWAY, a broken pipe): the request may have gone through, so the follow-up read decides. A glab killed on the
 * timeout is uncertain whatever it printed.
 */
function writeError(error: unknown, fallback: string, nothing = "nothing changed", host = "GitLab"): GithubWriteError {
  // glab's notices aren't the error: a deprecation warning can be the first line, and "!" lines are its warnings.
  const lines = String((error as { stderr?: string }).stderr ?? "").split("\n").map(l => l.trim()).filter(l => l && !/^ERROR$/i.test(l) && !/^DEPRECATION WARNING/i.test(l) && !l.startsWith("!"));
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return new GithubWriteError("glab isn't installed on this machine, so Follow-up can't act on GitLab merge requests.", false);
  if ((error as { killed?: boolean }).killed) return new GithubWriteError(fallback, true);
  const unreached = /no such host|connection refused/i.exec(lines.join("\n"))?.[0].toLowerCase();
  if (unreached) return new GithubWriteError(`Couldn't reach ${host} (${unreached}), so ${nothing}. Check the host name and the network.`, false);
  const status = statusOf(error);
  if (status === 429) return new GithubWriteError(gitlabRateLimited(nothing), false, true);
  if (status !== null && status >= 400 && status < 500) return new GithubWriteError(`GitLab refused it: ${(lines[0] ?? "").replace(/^(?:glab:|ERROR|X)\s*:?\s*/i, "").slice(0, 300)}`, false);
  return new GithubWriteError(fallback, true);
}

const statusOf = (error: unknown) => error instanceof GlabError ? error.status : glabStatus(String((error as { stderr?: string }).stderr ?? ""));
const rateLimited = (error: unknown) => statusOf(error) === 429;

/** Jobs that still run (or wait to): their pipeline isn't done. */
const RUNNING_JOB = new Set(["created", "pending", "running", "preparing", "waiting_for_resource", "waiting_for_callback", "scheduled", "canceling"]);
/** Jobs that never ran and won't on their own: they count as nothing reported, like a skipped GitHub check. */
const NOT_RUN = new Set(["skipped", "manual"]);
/** A canceled job is never a failure (invariant 855, `checkVerdict` in shared/latest-checks.ts). */
const FAILED_JOB = new Set(["failed"]);
const CANCELED_JOB = new Set(["canceled"]);
const RUNNING_PIPELINE = new Set(["created", "pending", "running", "preparing", "waiting_for_resource", "scheduled", "canceling"]);
/** GitLab's detailed_merge_status in GitHub's mergeStateStatus words (shared/poll.ts and the merge blockers read those). */
const MERGE_STATE: Record<string, string> = {
  mergeable: "CLEAN", conflict: "DIRTY", broken_status: "DIRTY", need_rebase: "BEHIND", draft_status: "DRAFT",
  checking: "UNKNOWN", unchecked: "UNKNOWN", preparing: "UNKNOWN", approvals_syncing: "UNKNOWN",
};
const MERGE_STATUS: Record<string, string> = { can_be_merged: "CLEAN", cannot_be_merged: "DIRTY", cannot_be_merged_recheck: "UNKNOWN", checking: "UNKNOWN", unchecked: "UNKNOWN", cannot_be_merged_rechecking: "UNKNOWN" };
export function mergeState(mr: Node): string {
  const detailed = typeof mr.detailed_merge_status === "string" ? mr.detailed_merge_status : null;
  if (detailed) return MERGE_STATE[detailed] ?? "BLOCKED";
  return MERGE_STATUS[mr.merge_status] ?? "UNKNOWN";
}
const STATE: Record<string, Snapshot["state"]> = { opened: "OPEN", locked: "OPEN", merged: "MERGED", closed: "CLOSED" };
/** Approvals in GitHub's reviewDecision words: approved, review required, changes requested, or nothing asked. */
export function reviewDecision(mr: Node, approvals: Node | null): string {
  if (mr.detailed_merge_status === "requested_changes") return "CHANGES_REQUESTED";
  if (!approvals) return "";
  if (approvals.approved === true && (approvals.approved_by ?? []).length > 0) return "APPROVED";
  if (Number(approvals.approvals_left) > 0) return "REVIEW_REQUIRED";
  return "";
}
/**
 * Unresolved resolvable discussions, as threads (id, when their last note changed). With the signed-in username (`me`),
 * also who started each and whether the developer did, or wrote its newest note (invariant 382); without it, unknown.
 */
export function threadsOf(discussions: Node[], observedAt: string, me?: string | null): Snapshot["threads"] {
  const user = (n: Node | undefined) => typeof n?.author?.username === "string" ? n.author.username as string : null;
  const isMe = (n: Node | undefined) => !!me && user(n)?.toLowerCase() === me.toLowerCase();
  return discussions.flatMap(d => {
    const notes: Node[] = Array.isArray(d.notes) ? d.notes : [];
    const resolvable = notes.filter(n => n.resolvable);
    if (!resolvable.length || resolvable.every(n => n.resolved)) return [];
    const at = notes.map(n => n.updated_at ?? n.created_at).filter((t): t is string => typeof t === "string").sort().at(-1);
    const people = notes.filter(n => !n.system);
    const first = people[0]; const last = people.at(-1);
    return [{ id: String(d.id), updatedAt: at ?? observedAt,
      ...(user(first) ? { by: user(first)! } : {}),
      ...(me && isMe(first) ? { own: true } : {}), ...(me && isMe(last) ? { answered: true } : {}) }];
  });
}
/** The head pipeline's jobs as checks. Results for a pipeline on another commit count as nothing reported on the head yet. */
export function checksOf(mr: Node, jobs: Node[]): Pick<Snapshot, "failedChecks" | "otherFailedChecks" | "cancelledChecks" | "checksPending" | "checksRunning" | "runningChecks" | "checksSeen"> & { checksHead?: string } {
  const pipeline = mr.head_pipeline;
  if (!pipeline) return { failedChecks: [], otherFailedChecks: [], checksPending: false, checksRunning: false, checksSeen: 0 };
  const checksHead: string | undefined = typeof pipeline.sha === "string" ? pipeline.sha : undefined;
  if (checksHead && checksHead !== mr.sha) return { failedChecks: [], otherFailedChecks: [], checksPending: true, checksRunning: true, checksSeen: 0, checksHead };
  const failedChecks: string[] = []; const otherFailedChecks: string[] = []; const cancelledChecks: string[] = []; const runningChecks: string[] = [];
  let checksPending = false, checksRunning = false, checksSeen = 0;
  // A retried job lists beside its retry when GitLab sends both: only the newest of each name counts (invariant 497).
  for (const job of latestChecks<Node>(jobs)) {
    const name = String(job.name ?? job.id);
    if (NOT_RUN.has(job.status)) continue;
    // A canceled required job (no newer one: latestChecks) is its own final state; an allowed-to-fail one is left out.
    if (CANCELED_JOB.has(job.status)) { if (!job.allow_failure) { cancelledChecks.push(name); checksSeen++; } continue; }
    checksSeen++;
    if (RUNNING_JOB.has(job.status)) { checksRunning = true; runningChecks.push(name); if (!job.allow_failure) checksPending = true; continue; }
    if (FAILED_JOB.has(job.status)) (job.allow_failure ? otherFailedChecks : failedChecks).push(name);
  }
  // A pipeline that started but has no job listed yet is running, like a push before CI has created its runs.
  if (!jobs.length && RUNNING_PIPELINE.has(pipeline.status)) { checksRunning = true; checksPending = true; }
  return { failedChecks: [...new Set(failedChecks)], otherFailedChecks: [...new Set(otherFailedChecks)], ...(cancelledChecks.length ? { cancelledChecks: [...new Set(cancelledChecks)] } : {}), checksPending, checksRunning, ...(runningChecks.length ? { runningChecks: [...new Set(runningChecks)] } : {}), checksSeen, ...(checksHead ? { checksHead } : {}) };
}
/** Who is asked to review and who approved, in the Snapshot's reviewers shape (GitLab has no team reviewers). */
export function reviewersOf(mr: Node, approvals: Node | null): Snapshot["reviewers"] {
  const name = (u: Node) => typeof u?.username === "string" ? u.username : null;
  const reviewed = (approvals?.approved_by ?? []).map((a: Node) => name(a?.user)).filter((u: string | null): u is string => !!u);
  const asked = (Array.isArray(mr.reviewers) ? mr.reviewers : []).map(name).filter((u: string | null): u is string => !!u);
  return { author: name(mr.author), requested: asked.filter((u: string) => !reviewed.some((r: string) => r.toLowerCase() === u.toLowerCase())), teams: [], reviewed, complete: Array.isArray(mr.reviewers) && !!approvals };
}
/** Who approved it: GitLab doesn't say on which commit. */
const approvedByOf = (approvals: Node | null): Pick<Snapshot, "approvedBy"> => {
  const by = (approvals?.approved_by ?? []).flatMap((a: Node) => typeof a?.user?.username === "string" ? [{ by: a.user.username }] : []).slice(0, 5);
  return by.length ? { approvedBy: by } : {};
};
/** One merge request as a Snapshot. `complete`: every list came back whole, and GitLab knew whether it can merge. */
export function parseMr(mr: Node, parts: { trunk: string; approvals: Node | null; threads: Snapshot["threads"]; jobs: Node[]; whole: boolean; observedAt: string; me?: string | null }): Snapshot {
  const state = STATE[mr.state] ?? "OPEN";
  const mergeStateStatus = mergeState(mr);
  const open = state === "OPEN";
  return {
    title: String(mr.title ?? ""), url: String(mr.web_url ?? ""), state, head: String(mr.sha ?? ""), base: String(mr.target_branch ?? ""), headBranch: String(mr.source_branch ?? ""),
    trunk: parts.trunk, draft: !!(mr.draft ?? mr.work_in_progress), conflict: mr.has_conflicts === true || mergeStateStatus === "DIRTY",
    graphiteMergeStatus: null, reviewDecision: reviewDecision(mr, parts.approvals), changesRequested: null, ...approvedByOf(parts.approvals),
    mergeWhenReady: open ? (mr.merge_when_pipeline_succeeds || mr.auto_merge_enabled ? "on" : "off") : "unknown",
    threads: parts.threads, ...checksOf(mr, parts.jobs), reviewers: reviewersOf(mr, parts.approvals),
    mergeCommit: mr.merge_commit_sha ?? mr.squash_commit_sha ?? null, mergedAt: mr.merged_at ?? null, closedAt: mr.closed_at ?? mr.merged_at ?? (open ? null : undefined),
    complete: !open || parts.whole && mergeStateStatus !== "UNKNOWN", observedAt: parts.observedAt,
    prWorkflow: "gitlab", mergeStateStatus,
    // Invariant 381: the developer opened it when its author is the signed-in user; unknown when glab didn't say.
    ...(parts.me && typeof mr.author?.username === "string" ? { mine: mr.author.username.toLowerCase() === parts.me.toLowerCase() } : {}),
  };
}
/**
 * What, on the MR itself, tells that its approvals or discussions may have moved: unchanged means the last full read's
 * approvals and threads stand. updated_at, the head and user_notes_count, plus the merge status and
 * blocking_discussions_resolved, since an approval or a resolved thread need not move the others (system notes aren't
 * user notes).
 */
export function notesPrint(mr: Node): string {
  return JSON.stringify([mr.updated_at ?? null, mr.sha, mr.user_notes_count ?? null, mr.detailed_merge_status ?? mr.merge_status ?? null, mr.blocking_discussions_resolved ?? null, mr.state, mr.target_branch]);
}
/** The head pipeline as the MR shows it: its jobs are read again when this moves, or while it runs. */
export function pipelinePrint(mr: Node): string {
  const p = mr.head_pipeline;
  return JSON.stringify([mr.sha, p?.id ?? null, p?.status ?? null, p?.sha ?? null]);
}
const pipelineRunning = (mr: Node) => !!mr.head_pipeline && RUNNING_PIPELINE.has(mr.head_pipeline.status);

const PAGE = 100;
const MAX_PAGES = 10;
/** MRs read at once; each runs up to four glab calls. */
const PARALLEL = 4;
/** How long a project's default branch is trusted. */
export const TRUNK_TTL_MS = 60 * 60_000;
/** The backstop: approvals and discussions are read in full at least this often, whatever the MR shows. */
export const FULL_READ_MS = 10 * 60_000;
const UNAVAILABLE = "GitLab status unavailable; check glab authentication and project access";
const MISSING = "GitLab status unavailable: glab isn't installed on this machine";
const GONE = "Merge request unavailable; check access and its number";
/** The first pause after a 429, and the longest (it doubles while 429s repeat). */
export const LIMIT_PAUSE_MS = PACE_PAUSE_MS;
export const LIMIT_PAUSE_MAX_MS = PACE_PAUSE_MAX_MS;
/** The most one MR read costs: the MR, approvals, discussions, the pipeline's jobs and the project's default branch. */
const FULL_COST = 5;
/** What a known MR says during a 429 pause; not a failed read (it never forces a full read once the pause ends). */
const LIMITED = GITLAB_LIMITED;
const limitedLine = (observedAt: string) => `${LIMITED} ${observedAt.slice(11, 16)} UTC`;
const realError = realPrError;
const PACED = "GitLab status not read yet; Follow-up spreads its GitLab reads over the next minute";
/** A Refresh within this long of an MR's last read reuses that read (`gitlab-refresh-reuses-a-recent-read`). */
export const REFRESH_REUSE_MS = 30_000;
/** One read's glab calls, to settle what it reserved from the host's pace. */
type Spend = { calls: number };
const hostOf = (p: Pr) => gitlabParts(p.repo).host;
const finalMerged = (p: Pr) => (p.snapshot?.state === "MERGED" || p.snapshot?.state === "CLOSED") && !!p.snapshot.complete && !mergeUnread(p.snapshot);

export class Gitlab {
  private last = new Map<string, Observation>();
  private readAt = new Map<string, number>();
  private changedAt = new Map<string, number>();
  private seenAt = new Map<string, number>();
  /** Closed merge requests: when the newest read that still found one closed was asked. */
  private closedAt = new Map<string, number>();
  private prints = new Map<string, string>();
  /** The last full read of each MR: its print, when, and the parts a lone MR read can't see. */
  private full = new Map<string, { notes: string; pipe: string; at: number; approvals: Node | null; threads: Snapshot["threads"]; whole: boolean; jobs: Node[]; jobsWhole: boolean }>();
  private trunks = new Map<string, { until: number; branch: Promise<string> }>();
  /** The signed-in username per host (`user`), read once per TRUNK_TTL_MS; null when glab didn't say (invariant 381). */
  private users = new Map<string, { until: number; login: Promise<string | null> }>();
  /**
   * glab calls made, for tests and the poll-cost harness. `reused`: MRs whose lone read settled them; `held`: due MRs the
   * host's pace held back to a later tick.
   */
  readonly stats = { calls: 0, skipped: 0, reused: 0, limited: 0, held: 0, coalesced: 0, spared: 0 };
  /** `budgets`: the read budgets keyed per forge host, shared with Github's (one governor); each host's pace is `paceKey(host)`. */
  constructor(private api: GlabApi = glabApi(), private now = Date.now, private budgets = new Map<string, Budget>(), private run: GlabRun = glabRun(), private bytes: GlabBytes = glabBytes(), private unread = new ReadBackoff(() => this.now(), { firstMs: UNREAD_FIRST_MS, maxMs: UNREAD_MAX_MS })) {}

  /**
   * The review's foreground reads and writes (server/gitlab-review.ts, invariant 410): counted against the host's pace
   * like every call, never held back by it (the developer's Submit), and a 429 pauses the host's reads like any write's.
   */
  readNow(repo: string, path: string): Promise<unknown> { return this.call(repo, path); }
  /** A file's raw bytes at `host` (an upload: a description image), at most `max`. */
  async bytesNow(host: string, path: string, max: number): Promise<Buffer> {
    this.stats.calls++; this.spend(host, 1);
    try { return await this.bytes(host, path, max); }
    catch (error) { if (rateLimited(error)) this.limit(host, error instanceof GlabError ? error.retryAfterMs : null); throw error; }
  }
  writeOn(repo: string, args: string[], uncertain: string, nothing?: string): Promise<string> { return this.write(repo, args, uncertain, nothing); }

  private async write(repo: string, args: string[], uncertain: string, nothing?: string): Promise<string> {
    try { return await this.run(args, gitlabParts(repo).host); } catch (error) { throw this.writeFailed(repo, error, uncertain, nothing); }
  }
  /** writeError, and a 429 on a write starts the host's read pause too (the same budget), at least glab's "retry after". */
  private writeFailed(repo: string, error: unknown, uncertain: string, nothing?: string): GithubWriteError {
    if (!(error as { killed?: boolean }).killed && rateLimited(error)) {
      this.limit(gitlabParts(repo).host, error instanceof GlabError ? error.retryAfterMs : glabRetryAfterMs(String((error as { stderr?: string }).stderr ?? "")));
    }
    return writeError(error, uncertain, nothing, gitlabParts(repo).host);
  }
  /** Merge one MR now, at the head the developer saw. */
  async merge(pr: Pick<Pr, "repo" | "number">, o: { method?: Method | null; head: string }): Promise<void> {
    await this.write(pr.repo, glabMergeArgs(pr.repo, pr.number, { ...o, auto: false }), "GitLab did not confirm the merge. Check state before trying again.", "nothing was merged");
  }
  /**
   * When ready: GitLab's auto-merge (merge when the pipeline succeeds) on, pinned to the head, or off. `{ merged: true }`
   * when GitLab merged it at once instead (nothing left to wait for): a merge, never a failure, so a stack's next MR still
   * gets When ready (gitlab-merged-at-once-is-a-merge).
   */
  async autoMerge(pr: Pick<Pr, "repo" | "number">, o: { enable: true; method?: Method | null; head: string } | { enable: false }): Promise<void | { merged: true }> {
    const fallback = "GitLab did not confirm the auto-merge change. Check state before trying again.";
    if (o.enable) {
      // GitLab merges at once when nothing is left to wait for, so When ready needs a pipeline running on the head: read
      // it fresh first. Under the host's reserve, a read REFRESH_REUSE_MS old or newer stands (gitlab-actions-spare-the-
      // reserve). A pipeline on an older commit counts as none (gitlab-when-ready-needs-the-head-pipeline).
      const key = prKeyOf(pr.repo, pr.number), last = this.last.get(key)?.snapshot, host = gitlabParts(pr.repo).host;
      // During a pause the last status stands too: no read into a paused host (gitlab-pause-spares-actions).
      if (this.paused(host) && !last) throw new GithubWriteError(gitlabRateLimited("When ready wasn't turned on"), false);
      if (last && (this.paused(host) || this.underReserve(host) && this.recent({ key }))) {
        this.stats.spared++;
        if (!gitlabPipelineOnHead(last) || last.head !== o.head) throw new GithubWriteError(GITLAB_NO_PIPELINE, false);
      } else {
        const mr = await this.call(pr.repo, gitlabMrApi(pr.repo, pr.number)).catch(error => {
          if (rateLimited(error)) throw this.writeFailed(pr.repo, error, fallback, "When ready wasn't turned on");
          return null;
        }) as Node | null;
        if (!mr) throw new GithubWriteError("Couldn't read the merge request from GitLab, so When ready wasn't turned on. Try again.", false);
        if (!pipelineRunning(mr) || (typeof mr.head_pipeline.sha === "string" && mr.head_pipeline.sha !== mr.sha)) throw new GithubWriteError(GITLAB_NO_PIPELINE, false);
      }
    }
    if (o.enable) {
      const out = await this.write(pr.repo, glabMergeArgs(pr.repo, pr.number, { method: o.method, head: o.head, auto: true }), fallback, "When ready wasn't turned on");
      let state: unknown; try { state = (JSON.parse(out) as Node)?.state; } catch { /* not JSON: nothing to tell */ }
      return state === "merged" ? { merged: true } : undefined;
    }
    // glab has no flag to cancel it: the REST call GitLab's own button makes.
    const call = glabArgs(gitlabParts(pr.repo).host, gitlabMrApi(pr.repo, pr.number, "/cancel_merge_when_pipeline_succeeds"), {});
    await this.write(pr.repo, ["api", "--method", "POST", ...call.args.slice(1)], fallback);
  }
  /**
   * Rerun failed checks on GitLab (invariant 476): one read of the MR, then GitLab's retry of its head pipeline, which
   * runs that pipeline's failed and canceled jobs again (`POST .../pipelines/:id/retry`). Pinned to the head the
   * developer saw: a push since, or a head pipeline on another commit, is refused with nothing retried. During the
   * host's pause no call goes out (gitlab-pause-spares-actions). `failedNames`: the jobs the snapshot read as failed,
   * for the result's words.
   */
  async retryPipeline(pr: Pick<Pr, "repo" | "number">, head: string, failedNames: readonly string[] = []): Promise<{ reran: string[]; external: string[]; statuses: string[]; refused: string[] }> {
    const host = gitlabParts(pr.repo).host;
    const uncertain = "GitLab did not confirm the pipeline retry. Check its pipeline before trying again.";
    if (this.paused(host)) throw new GithubWriteError(gitlabRateLimited("nothing was retried"), false);
    const mr = await this.call(pr.repo, gitlabMrApi(pr.repo, pr.number)).catch(error => {
      if (rateLimited(error)) throw this.writeFailed(pr.repo, error, uncertain, "nothing was retried");
      return null;
    }) as Node | null;
    if (!mr) throw new GithubWriteError("Couldn't read the merge request from GitLab, so nothing was retried. Try again.", false);
    if (typeof mr.sha === "string" && mr.sha !== head) throw new GithubWriteError(GITLAB_RETRY_PUSHED_SINCE, false);
    const pipeline = mr.head_pipeline;
    if (!pipeline?.id || (typeof pipeline.sha === "string" && pipeline.sha !== head)) throw new GithubWriteError(GITLAB_NO_PIPELINE_TO_RETRY, false);
    const call = glabArgs(host, gitlabProjectApi(pr.repo, `/pipelines/${Number(pipeline.id)}/retry`), {});
    await this.write(pr.repo, ["api", "--method", "POST", ...call.args.slice(1)], uncertain, "nothing was retried");
    return { reran: [...failedNames], external: [], statuses: [], refused: [] };
  }
  /** Point a stacked MR at a new target branch after its parent merged, when GitLab didn't already. */
  async retarget(pr: Pick<Pr, "repo" | "number">, base: string): Promise<void> {
    await this.write(pr.repo, glabRetargetArgs(pr.repo, pr.number, base), "GitLab did not confirm the new target branch. Check state before trying again.");
  }
  /** Add reviewers by GitLab username. */
  async requestReviewers(pr: Pick<Pr, "repo" | "number">, logins: string[]): Promise<void> {
    if (!logins.length || logins.some(l => !GITLAB_USER.test(l))) throw new ReviewRequestError("GitLab asks people by username; it has no team reviewers. Pick GitLab usernames.", false);
    try { await this.run(glabReviewerArgs(pr.repo, pr.number, logins), gitlabParts(pr.repo).host); }
    catch (error) {
      const e = this.writeFailed(pr.repo, error, "GitLab did not confirm the review request. Check state before retrying.", "no one was asked");
      throw new ReviewRequestError(e.uncertain ? e.message : `${e.message.replace(/^GitLab refused it: /, "GitLab refused the review request: ")}`, e.uncertain);
    }
  }
  /** Approve at the head the developer saw (invariant 409); a push since is GitLab's 409, a certain refusal. */
  async approve(pr: Pick<Pr, "repo" | "number">, head: string): Promise<void> {
    if (!head) throw new GithubWriteError("Follow-up doesn't know which commit you looked at; refresh and try again.", false);
    try { await this.run(glabApproveArgs(pr.repo, pr.number, head), gitlabParts(pr.repo).host); }
    catch (error) {
      if (statusOf(error) === 409) throw new GithubWriteError(GITLAB_PUSHED_SINCE, false);
      throw this.writeFailed(pr.repo, error, "GitLab did not confirm the approval. Check state before trying again.", "nothing was approved");
    }
  }
  /** Take the developer's approval back (the page's Undo of Approve on GitLab, invariant 409). */
  async unapprove(pr: Pick<Pr, "repo" | "number">): Promise<void> {
    await this.write(pr.repo, glabApproveArgs(pr.repo, pr.number, null), "GitLab did not confirm taking the approval back. Check state before trying again.", "the approval stands");
  }
  /** Take review requests back by GitLab username (the Pull requests page's Undo of Add reviewers). */
  async removeReviewers(pr: Pick<Pr, "repo" | "number">, logins: string[]): Promise<void> {
    if (!logins.length || logins.some(l => !GITLAB_USER.test(l))) throw new ReviewRequestError("GitLab takes reviewers back by username. Name GitLab usernames.", false);
    try { await this.run(glabRemoveReviewerArgs(pr.repo, pr.number, logins), gitlabParts(pr.repo).host); }
    catch (error) {
      const e = this.writeFailed(pr.repo, error, "GitLab did not confirm taking the review request back. Check state before retrying.", "no request was taken back");
      throw new ReviewRequestError(e.message, e.uncertain);
    }
  }

  private call(repo: string, path: string, spend?: Spend): Promise<unknown> {
    this.stats.calls++;
    if (spend) spend.calls++;
    else this.spend(gitlabParts(repo).host, 1);
    const host = gitlabParts(repo).host;
    return this.api(host, path).then(
      got => { const r = got && typeof got === "object" ? glabRates.get(got) : undefined; if (r) this.rate(host, r); return got; },
      error => { if (error instanceof GlabError && error.rate) this.rate(host, error.rate); throw error; });
  }
  /** The host's own RateLimit numbers from its latest answer (shared/poll.ts `ServerRate`). */
  private rate(host: string, r: ServerRate): void { this.pace(host).pace.server = r; }
  /** The host's pace now (shared/poll.ts `paceNow`), stored. */
  private pace(host: string) { const b = paceNow(this.budgets.get(paceKey(host)), this.now()); this.budgets.set(paceKey(host), b); return b; }
  /** Counts `calls` against the host's pace (a negative count gives back what a read reserved and didn't use). */
  private spend(host: string, calls: number): void { const b = this.pace(host); b.remaining -= calls; }
  /** The host's pace, for tests and the poll-cost harness. */
  paceOf(host: string): Budget { return this.pace(host); }
  /**
   * What reading this MR likely costs: the MR and its approvals, its jobs while the pipeline runs, its discussions while
   * a thread is open; a first or fresh read, or one due for the backstop, all five.
   */
  private likelyCost(p: Pr, fresh: boolean): number {
    const before = this.full.get(p.key), last = this.last.get(p.key);
    if (!before || !last?.snapshot || realError(last.error) || cacheAge(this.now(), before.at) >= FULL_READ_MS) return FULL_COST;
    return 2 + (last.snapshot.checksRunning ? 1 : 0) + (before.threads.length || fresh ? 1 : 0);
  }
  /** A Refresh this soon after an MR's last read reuses it: mashing Refresh can't spend the host's pace (or 429 a write). */
  private recent(p: Pick<Pr, "key"> & { error?: string | null }): boolean {
    const last = this.last.get(p.key), at = this.readAt.get(p.key);
    return at !== undefined && cacheAge(this.now(), at) < REFRESH_REUSE_MS && !!last?.snapshot && !last.error && !realError(p.error);
  }
  /**
   * Whether the host's last-seen RateLimit-Remaining is under GITLAB_RESERVE (until Reset): then an action (Merge, When
   * ready, retarget, reviewers: prepare and confirm) reuses an MR read REFRESH_REUSE_MS old or newer, leaving the reserve
   * for the write (`gitlab-actions-spare-the-reserve`). Safe: the merge is pinned to the reviewed head (`sha`).
   */
  private underReserve(host: string): boolean {
    const s = this.pace(host).pace.server;
    return !!s && this.now() < s.resetAt && s.remaining < GITLAB_RESERVE;
  }
  private async pages(repo: string, path: string, spend?: Spend): Promise<{ items: Node[]; whole: boolean }> {
    const items: Node[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = await this.call(repo, `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`, spend);
      if (!Array.isArray(got)) throw new GlabError("GitLab returned an unexpected list", null);
      items.push(...got);
      if (got.length < PAGE) return { items, whole: true };
    }
    return { items, whole: false };
  }
  /**
   * Who is signed in at the merge request's host: one `user` read per host per TRUNK_TTL_MS, a failure included (unknown
   * until then, which reads as before: shared/pr-ownership.ts), so a host that refuses it never costs a call per read.
   */
  private me(repo: string): Promise<string | null> {
    const host = gitlabParts(repo).host;
    const hit = this.users.get(host);
    if (hit && hit.until > this.now()) return hit.login;
    // Counted as a call, but outside the MR reads' pace: once an hour per host is not what a pace is for.
    this.stats.calls++;
    const login = this.api(host, "user").then(u => typeof (u as Node)?.username === "string" ? (u as Node).username as string : null, () => null);
    this.users.set(host, { until: this.now() + TRUNK_TTL_MS, login });
    return login;
  }
  private trunk(repo: string, spend?: Spend): Promise<string> {
    const hit = this.trunks.get(repo);
    if (hit && hit.until > this.now()) return hit.branch;
    const branch = this.call(repo, gitlabProjectApi(repo), spend).then(p => { const b = (p as Node)?.default_branch; if (typeof b !== "string" || !b) throw new GlabError("Project unavailable", null); return b; });
    this.trunks.set(repo, { until: this.now() + TRUNK_TTL_MS, branch });
    void branch.catch(() => this.trunks.delete(repo));
    return branch;
  }

  /** Whether a PR must be read every tick (shared/poll.ts cadence), from this reader's last observation. */
  hot(p: Pr): boolean {
    const last = this.last.get(p.key);
    return cadence(last?.snapshot, realError(p.error) || realError(last?.error), this.changedAt.get(p.key) ?? null, this.now()) !== "idle";
  }

  /** Drops what is remembered of every merge request no longer tracked (`Github.keepTracked`, which never calls it during a read). */
  keep(tracked: () => ReadonlySet<string>): void {
    for (const key of this.last.keys()) if (!tracked().has(key)) {
      this.last.delete(key); this.prints.delete(key); this.changedAt.delete(key); this.seenAt.delete(key); this.closedAt.delete(key);
      this.readAt.delete(key); this.full.delete(key);
    }
  }
  /** How many merge requests are remembered, for tests. */
  held(): number { return this.last.size; }

  /** The same contract as `Github.observe`: every PR gets an observation; a failed read never blanks a known one. */
  async observe(prs: Pr[], o: { background?: boolean; fresh?: Set<string>; hot?: Set<string>; watched?: ReadonlyMap<string, number>; action?: boolean } = {}): Promise<Map<string, Observation>> {
    const result = new Map<string, Observation>();
    const targets = [...new Map(prs.map(p => [p.key, p])).values()];
    const due: Pr[] = [];
    for (const repo of new Set(targets.map(p => p.repo))) {
      const inRepo = targets.filter(p => p.repo === repo);
      const repoUrgent = inRepo.some(p => o.hot?.has(p.key) || o.fresh?.has(p.key) || this.hot(p));
      for (const p of inRepo) {
        const unread = o.background && this.last.has(p.key) && !o.fresh?.has(p.key) ? unreadPace(this.unread.failing(p.key), o.watched?.get(p.key), this.now()) : null;
        // Final, except a closed one an agent began to wait on since its last read: it may have been reopened.
        const closedAsked = p.snapshot?.state === "CLOSED" ? Math.max(Date.parse(p.snapshot.observedAt), this.closedAt.get(p.key) ?? 0) : Infinity;
        const isDue = finalMerged(p) ? !!o.fresh?.has(p.key) || closedAsked < (o.watched?.get(p.key) ?? 0) && unread !== "rest"
          : unread ? unread === "read"
          : !o.background || !this.last.has(p.key) || !!o.fresh?.has(p.key) || !!o.hot?.has(p.key)
            || dueForRead({ snapshot: this.last.get(p.key)!.snapshot, error: realError(p.error) || realError(this.last.get(p.key)!.error), changedAt: this.changedAt.get(p.key) ?? null, readAt: this.readAt.get(p.key) ?? 0, now: this.now(), tier: "normal", repoUrgent, since: this.changedAt.get(p.key) ?? this.seenAt.get(p.key) ?? null, watchedSince: o.watched?.get(p.key) ?? null });
        if (isDue) due.push(p);
        else { this.stats.skipped++; result.set(p.key, finalMerged(p) ? { snapshot: { ...p.snapshot! }, error: null } : this.standIn(p)); }
      }
    }
    // Who goes first (gitlab-reads-are-paced-per-host): the developer's Refresh and foreground reads, then hot MRs (never
    // read, moving, busy or watched), then settled ones; longest unread first within each.
    const exempt = (p: Pr) => !o.background || !!o.fresh?.has(p.key);
    const rank = (p: Pr) => exempt(p) ? 0 : !this.last.has(p.key) || o.hot?.has(p.key) || o.watched?.has(p.key) || this.hot(p) ? 1 : 2;
    due.sort((a, b) => rank(a) - rank(b) || (this.readAt.get(a.key) ?? 0) - (this.readAt.get(b.key) ?? 0));
    for (let i = 0; i < due.length; i += PARALLEL) {
      // A host that answered 429 is read no more until its pause ends, even within this pass (no tight loop). Otherwise
      // a background read goes only while the host's window has its likely cost left; exempt reads always go.
      const read = await Promise.all(due.slice(i, i + PARALLEL).map(async p => {
        const host = hostOf(p);
        // During a pause every read, an action's too, is the last status with the pause's line: Home keeps the line and
        // the print doesn't move, and the line is never a blocker (realPrError; gitlab-pause-keeps-the-limited-line).
        if (this.paused(host)) return [p, this.waiting(p)] as const;
        // The developer's Refresh (a background pass that names it fresh) right after a read: that read stands.
        if (o.background && o.fresh?.has(p.key) && this.recent(p)) { this.stats.coalesced++; return [p, this.standIn(p)] as const; }
        // An action's readiness read under the host's reserve: a recent read stands, the reserve is for the write.
        if (o.action && !o.background && this.underReserve(host) && this.recent(p)) { this.stats.spared++; return [p, this.standIn(p)] as const; }
        const fresh = exempt(p);
        const cost = this.likelyCost(p, fresh);
        const pace = this.pace(host);
        if (!fresh && paceRoom(pace, this.now()) < cost) { pace.pace.held = true; this.stats.held++; return [p, this.standIn(p, this.last.has(p.key) || p.snapshot?.complete ? undefined : PACED)] as const; }
        paceTake(pace, cost, this.now());
        const spend: Spend = { calls: 0 };
        try {
          const value = await this.read(p, fresh, spend);
          // The host's pause is not this read's failure: it ends by itself.
          if (!this.paused(host)) { if (value.error || !value.snapshot?.complete) this.unread.failed(p.key, value.error); else this.unread.succeeded(p.key); }
          return [p, value] as const;
        }
        finally { if (!this.paused(host)) this.spend(host, spend.calls - cost); }
      }));
      for (const [p, value] of read) result.set(p.key, value);
    }
    for (const [key, value] of result) this.remember(key, value);
    return result;
  }

  private async read(p: Pr, fresh: boolean, spend?: Spend): Promise<Observation> {
    // A read counts from when it was asked, never answered (checks-belong-to-the-current-head).
    const askedAt = new Date(this.now()).toISOString();
    try {
      const mr = await this.call(p.repo, gitlabMrApi(p.repo, p.number), spend) as Node;
      if (!mr || typeof mr !== "object" || typeof mr.sha !== "string") throw new GlabError("Merge request unavailable", 404);
      this.readAt.set(p.key, this.now());
      this.pace(hostOf(p)).pace.pauseMs = 0; // the host answers again: a later 429 starts from the first pause
      // Hot, settled or fresh, a read costs the MR and its approvals, plus the head pipeline's jobs only while it runs or
      // it moved (head, id, status), and discussions while one is open, when what tells of a new one moved (`notesPrint`),
      // or on a fresh read (Refresh: an unresolve moves nothing either). Everything is read again when the last full read
      // is FULL_READ_MS old (gitlab-hot-reads-cost-two-calls, gitlab-refresh-reuses-a-recent-read).
      const before = this.full.get(p.key);
      const last = this.last.get(p.key);
      const notes = notesPrint(mr), pipe = pipelinePrint(mr);
      const settledOk = !!before && cacheAge(this.now(), before.at) < FULL_READ_MS && !!last?.snapshot && !realError(last.error);
      const keep = settledOk && before!.notes === notes;
      const pipelineId = mr.head_pipeline?.sha === mr.sha ? mr.head_pipeline?.id : null;
      const jobsMoved = !settledOk || before!.pipe !== pipe || pipelineRunning(mr);
      const jobs = !jobsMoved ? { items: before!.jobs, whole: before!.jobsWhole }
        : pipelineId ? await this.pages(p.repo, gitlabProjectApi(p.repo, `/pipelines/${pipelineId}/jobs`), spend) : { items: [], whole: true };
      // gitlab.com moves no MR field on an approval or a resolved thread (checked live, 12-08): approvals are read every
      // time, discussions whenever the last read had an unresolved one (only then can a resolve change anything; a new
      // thread moves user_notes_count).
      const approvalsRead = this.call(p.repo, gitlabMrApi(p.repo, p.number, "/approvals"), spend) as Promise<Node>;
      if (keep) {
        const reread = before!.threads.length > 0 || fresh;
        const [approvals, discussions] = await Promise.all([approvalsRead, reread ? this.pages(p.repo, gitlabMrApi(p.repo, p.number, "/discussions"), spend) : Promise.resolve(null)]);
        const me = await this.me(p.repo);
        const threads = discussions ? threadsOf(discussions.items, askedAt, me) : before!.threads;
        const whole = discussions ? discussions.whole : before!.whole;
        if (!jobsMoved && !reread) this.stats.reused++;
        this.full.set(p.key, { ...before!, pipe, approvals, threads, whole, jobs: jobs.items, jobsWhole: jobs.whole });
        return { snapshot: parseMr(mr, { trunk: last!.snapshot!.trunk, approvals, threads, jobs: jobs.items, whole: whole && jobs.whole, observedAt: askedAt, me }), error: null };
      }
      const [trunk, approvals, discussions, me] = await Promise.all([
        this.trunk(p.repo, spend), approvalsRead, this.pages(p.repo, gitlabMrApi(p.repo, p.number, "/discussions"), spend), this.me(p.repo),
      ]);
      const threads = threadsOf(discussions.items, askedAt, me);
      // Notes moved but the pipeline didn't: its jobs stand, and so does the full read's age (the backstop still comes).
      this.full.set(p.key, { notes, pipe, at: jobsMoved ? this.now() : before!.at, approvals, threads, whole: discussions.whole, jobs: jobs.items, jobsWhole: jobs.whole });
      return { snapshot: parseMr(mr, { trunk, approvals, threads, jobs: jobs.items, whole: discussions.whole && jobs.whole, observedAt: askedAt, me }), error: null };
    } catch (error) {
      const e = error as GlabError;
      if (e?.status === 429) { this.limit(hostOf(p), e.retryAfterMs); return this.waiting(p); }
      if (e?.missing) return this.standIn(p, MISSING);
      if (e?.status === 404) return { snapshot: null, error: GONE };
      return this.standIn(p, UNAVAILABLE);
    }
  }

  /** What is known without a read: the last observation, else the stored snapshot, else `why`. */
  private standIn(p: Pr, why?: string): Observation {
    const last = this.last.get(p.key);
    if (last?.snapshot) return { snapshot: { ...last.snapshot }, error: why ?? last.error };
    if (p.snapshot?.complete) return { snapshot: { ...p.snapshot }, error: why ?? null };
    return { snapshot: null, error: why ?? last?.error ?? UNAVAILABLE };
  }
  private paused(host: string): boolean { return this.pace(host).pace.pausedUntil > this.now(); }
  /** A 429 from the host: its pace halves and it pauses (shared/poll.ts `paceLimited`). */
  private limit(host: string, retryAfterMs?: number | null): void { this.budgets.set(paceKey(host), paceLimited(this.budgets.get(paceKey(host)), this.now(), retryAfterMs)); }
  /** During a pause: the last observation with how old it is (or its own real error), else when reads resume. */
  private waiting(p: Pr): Observation {
    this.stats.limited++;
    const last = this.last.get(p.key);
    // The known status stays, with a plain line saying how old it is (stable through the pause: it names the read's
    // time). A Refresh during a pause answers at once with this: no call is made.
    if (last?.snapshot) return { snapshot: { ...last.snapshot }, error: realError(last.error) ?? limitedLine(last.snapshot.observedAt) };
    if (p.snapshot?.complete) return { snapshot: { ...p.snapshot }, error: limitedLine(p.snapshot.observedAt) };
    const until = this.pace(hostOf(p)).pace.pausedUntil || this.now();
    return { snapshot: null, error: `GitLab's API limit for this account is reached; Follow-up reads again after ${new Date(until).toISOString().slice(11, 16)} UTC` };
  }
  private remember(key: string, value: Observation): void {
    const { observedAt: _, ...content } = value.snapshot ?? ({} as Partial<Snapshot>);
    const print = JSON.stringify([value.error, value.snapshot ? content : null]);
    const previous = this.prints.get(key);
    if (previous !== print) { if (previous !== undefined) this.changedAt.set(key, this.now()); this.prints.set(key, print); }
    this.last.set(key, value);
    if (value.snapshot?.state !== "CLOSED") this.closedAt.delete(key);
    else this.closedAt.set(key, Math.max(this.closedAt.get(key) ?? 0, Date.parse(value.snapshot.observedAt)));
    if (!this.seenAt.has(key)) this.seenAt.set(key, this.now());
  }
}

/**
 * The Pull requests page's GitLab rows (invariant 347, `gitlab-mrs-on-the-pr-page`): the merge requests the developer
 * is on at one host, in a few list reads (`mineQueries`: authored, asked to review, assigned, merged since `since`, and
 * the open ones they approved), never one read per merge request. GitLab's list says nothing about pipelines, threads
 * or line counts, so a row leaves them out (no glyph) rather than guess; its description rides along for the pane.
 * Loaded only when the page lists a GitLab host (index.server.ts imports this module on demand, invariant 335).
 */
export function mineQueries(me: string, since: number) {
  const u = encodeURIComponent(me); const open = `merge_requests?scope=all&state=opened&${NOT_ARCHIVED.gitlab}`;
  return {
    author: `${open}&author_username=${u}&per_page=100`,
    reviewer: `${open}&reviewer_username=${u}&per_page=100`,
    assignee: `${open}&assignee_username=${u}&per_page=100`,
    // The day, as GitHub's merged search reads it: the page shows the last 24 hours of it (RECENT_MS).
    merged: `merge_requests?scope=all&state=merged&author_username=${u}&updated_after=${new Date(since).toISOString().slice(0, 10)}&per_page=100`,
    approved: `${open}&approved_by_usernames%5B%5D=${u}&per_page=100`,
  };
}
const BLOCKED_BY: Record<string, string> = {
  not_approved: "Needs review", requested_changes: "Changes requested", discussions_not_resolved: "Unresolved threads",
  ci_must_pass: "Pipeline must pass", blocked_status: "Blocked by another merge request", jira_association_missing: "Required checks or rules",
  ci_still_running: "Pipeline running", merge_request_blocked: "Blocked by another merge request", status_checks_must_pass: "Status checks must pass", external_status_checks: "Status checks must pass",
  security_policy_violations: "Security policy violations", policies_denied: "Security policy violations", security_policy_pipeline_check: "Security policy pipeline must pass", commits_status: "Source branch is missing or has no commits",
  merge_time: "Scheduled to merge later", locked_paths: "Locked paths", locked_lfs_files: "Locked LFS files", title_regex: "Title doesn't match the required format",
};
const msOf = (s: unknown) => typeof s === "string" ? Date.parse(s) || 0 : 0;
/** One GitLab list item as the page's row. `approved`: keys the developer approved; `canMerge`: by repository, unknown is no. */
export function parseMrRow(mr: Node, host: string, me: string, approved: ReadonlySet<string>, canMerge: ReadonlyMap<string, boolean>): InboxPr | null {
  const iid = Number(mr?.iid); if (!Number.isInteger(iid) || iid <= 0) return null;
  // A closed merge request has no row (closed-prs-are-settled), never an open one.
  if (mr.state === "closed") return null;
  const full = typeof mr.references?.full === "string" ? mr.references.full : "";
  const repo = prOfUrl(String(mr.web_url ?? ""))?.repo ?? (full.includes("!") ? `${host}/${full.slice(0, full.lastIndexOf("!"))}` : null);
  if (!repo) return null;
  const key = prKeyOf(repo, iid);
  const same = (a: unknown) => typeof a === "string" && a.toLowerCase() === me.toLowerCase();
  const author = String(mr.author?.username ?? "ghost");
  const status = String(mr.detailed_merge_status ?? "");
  const updatedAt = msOf(mr.updated_at);
  const reviewers: InboxPr["reviewers"] = (mr.reviewers ?? []).filter((r: Node) => r?.username && r.username !== author)
    .map((r: Node) => ({ login: String(r.username), ...(r.name ? { name: String(r.name) } : {}), state: same(r.username) && approved.has(key) ? "approved" as const : "waiting" as const }));
  const mine = same(author);
  const merge = mergeState(mr);
  // Clean only by detailed_merge_status: before it, GitLab's "can be merged" speaks of conflicts alone.
  const mergeable: InboxPr["mergeable"] = mr.has_conflicts || merge === "DIRTY" ? "conflicts" : merge === "BEHIND" ? "behind" : status && merge === "CLEAN" ? "clean" : "blocked";
  // A row GitLab blocks always carries a reason, a status with no words here included: without one the page reads "Merge status unknown" (`mergeUnknown`).
  const blockedBy = mergeable !== "blocked" ? undefined : mr.blocking_discussions_resolved === false ? "Unresolved threads" : BLOCKED_BY[status] ?? (merge === "BLOCKED" ? "A GitLab merge check" : undefined);
  return {
    repo, number: iid, title: String(mr.title ?? ""), url: String(mr.web_url || "") || prUrl(repo, iid),
    author: { login: author, name: String(mr.author?.name || author) },
    state: mr.state === "merged" ? "MERGED" : "OPEN", draft: !!(mr.draft ?? mr.work_in_progress),
    baseRef: String(mr.target_branch ?? ""), headRef: String(mr.source_branch ?? ""), headSha: String(mr.sha ?? ""),
    // GitLab's list has no push time: its update time stands in for both.
    pushedAt: updatedAt, updatedAt, ...(mr.merged_at ? { mergedAt: msOf(mr.merged_at) } : {}),
    additions: 0, deletions: 0, files: 0,
    threads: { resolved: 0, total: 0, fromOthers: false },
    reviewers,
    requested: !mine && (mr.reviewers ?? []).some((r: Node) => same(r?.username)) ? "you" : null,
    yourReview: !mine && approved.has(key) ? { state: "approved", at: updatedAt } : null,
    decision: status === "not_approved" ? "required" : status === "requested_changes" ? "changes" : "none",
    checks: { state: status === "ci_still_running" ? "running" : "none", passed: 0, failed: 0, running: 0, failedNames: [] },
    mergeable, ...(blockedBy ? { blockedBy } : {}),
    canMerge: canMerge.get(repo) === true,
    autoMerge: !!(mr.merge_when_pipeline_succeeds || mr.auto_merge_enabled), inQueue: false,
    labels: (mr.labels ?? []).map((l: unknown) => typeof l === "string" ? l : String((l as Node)?.name ?? "")).filter(Boolean),
    ...(Array.isArray(mr.assignees) && mr.assignees.length ? { assignees: mr.assignees.map((a: Node) => String(a?.username ?? "")).filter(Boolean) } : {}),
  };
}
/**
 * What the list needs from a project, kept an hour per repository: whether the developer can merge there (Developer
 * access or more) and whether it is archived (invariant 1058: read-only, so its open merge requests aren't listed).
 */
const ACCESS_MS = 3_600_000;
const access = new Map<string, { can: boolean; archived: boolean; at: number }>();
export type GitlabList = { login: string | null; prs: InboxPr[]; bodies: Record<string, string> };
/**
 * One merge request's description (invariant 377): the workspace PR sheet's detail for a tracked merge request the
 * Pull requests page's list never read (after a restart, or one the developer isn't on). One call, only on that miss.
 */
export async function mrDescription(api: GlabApi, key: string): Promise<string> {
  const ref = parsePrKey(key);
  if (!ref) return "";
  const mr = await api(gitlabParts(ref.repo).host, gitlabMrApi(ref.repo, ref.number)) as Node;
  return typeof mr?.description === "string" ? mr.description : "";
}

export async function listMine(api: GlabApi, host: string, since: number, now = Date.now()): Promise<GitlabList> {
  const user = await api(host, "user") as Node;
  const me = typeof user?.username === "string" ? user.username : null;
  if (!me) throw new Error("GitLab didn't say who is signed in; check glab auth status.");
  const q = mineQueries(me, since);
  const lists = await Promise.all([q.author, q.reviewer, q.assignee, q.merged, q.approved].map(path => api(host, path).then(r => Array.isArray(r) ? r as Node[] : [])));
  const approvedList = lists.pop()!;
  const repoOf = (mr: Node) => prOfUrl(String(mr?.web_url ?? ""))?.repo ?? null;
  const approved = new Set(approvedList.map(mr => { const r = repoOf(mr); return r ? prKeyOf(r, Number(mr.iid)) : ""; }).filter(Boolean));
  const repos = [...new Set(lists.flat().map(repoOf).filter((r): r is string => !!r))];
  const can = new Map<string, boolean>(); const archived = new Set<string>();
  await Promise.all(repos.map(async repo => {
    let kept = access.get(repo);
    if (!kept || cacheAge(now, kept.at) >= ACCESS_MS) {
      const project = await api(host, gitlabProjectApi(repo)).catch(() => null) as Node | null;
      // A project that can't be read is unknown: no Merge button, and never taken for archived.
      if (!project) return;
      const level = Math.max(Number(project.permissions?.project_access?.access_level) || 0, Number(project.permissions?.group_access?.access_level) || 0);
      kept = { can: level >= 30, archived: project.archived === true, at: now }; access.set(repo, kept);
    }
    can.set(repo, kept.can); if (kept.archived) archived.add(repo);
  }));
  const byKey = new Map<string, InboxPr>(); const bodies: Record<string, string> = {};
  for (const mr of lists.flat()) {
    const p = parseMrRow(mr, host, me, approved, can); if (!p) continue;
    // GitLab may ignore `non_archived` (NOT_ARCHIVED): the project read decides. A merged one stays, as on GitHub.
    if (p.state === "OPEN" && archived.has(p.repo)) continue;
    const key = prKeyOf(p.repo, p.number); if (byKey.has(key)) continue;
    byKey.set(key, p); if (typeof mr.description === "string") bodies[key] = mr.description;
  }
  return { login: me, prs: [...byKey.values()], bodies };
}
