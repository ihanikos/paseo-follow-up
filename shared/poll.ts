import type { ListSnapshot as Snapshot } from "./list";

/**
 * PR polling cadence. The engine ticks every TICK_MS. A repository whose PRs are all settled is read at most every
 * POLL_IDLE_MS (server/github.ts); everything else is read every tick.
 *
 * The backoff covers every field a snapshot feeds: a PR is settled only when nothing on it can move without also
 * changing what the last read saw. Finishing CI checks do NOT bump a PR's updatedAt, so any running check (required or not: a non-required one can
 * still fail and show), a merge
 * queue, merge-when-ready (GitHub auto-merge or Graphite) and unknown mergeability all keep the every-tick cadence.
 * A settled PR's next change is seen at most POLL_IDLE_MS + TICK_MS late, inside the completion gate's freshness
 * (OBSERVATION_FRESH_MS, shared/model.ts), so backoff never turns a settled PR into "Refresh status".
 */
export const TICK_MS = 15_000;
export const POLL_IDLE_MS = 60_000;
/** A PR whose observed content changed this recently keeps the every-tick cadence. */
export const RECENT_CHANGE_MS = 5 * 60_000;
/** How old an open PR's snapshot may be before the completion gate asks for a refresh (shared/model.ts). */
export const OBSERVATION_FRESH_MS = 120_000;
const GRAPHITE_IN_FLIGHT = /QUEUED_TO_MERGE|WAITING_TO_MERGE|REBASING|HANDED_OFF_TO_EXTERNAL_MERGE_QUEUE/;

export type Cadence = "tick" | "checks" | "idle";
/** A PR whose only movement is running checks is read this often. */
export const RUNNING_POLL_MS = 30_000;
/**
 * Checks still running LONG_CHECKS_MS after the PR's last change (or since Follow-up first saw it) are read every
 * LONG_RUNNING_POLL_MS: a result 2 minutes late beats spending the shared budget on checks that run for hours.
 * 2026-11-12 live: 25 stacked PRs in one workspace had checks running for hours, ~3000 GraphQL points an hour at 30 s.
 */
export const LONG_CHECKS_MS = 10 * 60_000;
export const LONG_RUNNING_POLL_MS = 120_000;
/** Why a PR must be read every tick, or null when it may back off. */
export function movingReason(s: Snapshot | null | undefined, error: string | null | undefined): string | null {
  return movingReasons(s, error)[0] ?? null;
}
const CHECKS = "checks running";
function movingReasons(s: Snapshot | null | undefined, error: string | null | undefined): string[] {
  if (!s) return ["not observed yet"];
  if (error) return ["last read failed"];
  if (!s.complete) return ["incomplete read"];
  if (s.state !== "OPEN") return [];
  const out: string[] = [];
  if (s.inMergeQueue) out.push("in the merge queue");
  if (s.mergeWhenReady === "on") out.push("merge when ready is on");
  if (s.graphiteMergeStatus && GRAPHITE_IN_FLIGHT.test(s.graphiteMergeStatus)) out.push("Graphite is merging it");
  if (s.mergeStateStatus === "UNKNOWN") out.push("mergeability unknown");
  // checksRunning: a context actually in progress. A required check that never reported isn't running, so it
  // alone doesn't keep a PR hot forever (a push that would start it changes the head, which is a recent change).
  if (s.checksRunning ?? s.checksPending) out.push(CHECKS);
  return out;
}
/**
 * `tick`: read every tick. `checks`: only checks are running, read every RUNNING_POLL_MS (a result showing 15 s later
 * costs nothing that matters; the budget is shared by every agent). `idle`: settled.
 */
export function cadence(s: Snapshot | null | undefined, error: string | null | undefined, changedAt: number | null, now: number): Cadence {
  const reasons = movingReasons(s, error);
  if (reasons.some(r => r !== CHECKS) || (changedAt !== null && now - changedAt < RECENT_CHANGE_MS)) return "tick";
  return reasons.length ? "checks" : "idle";
}

/** A watched PR (an agent waits for its checks) is read at least at the running-checks cadence. */
export const watchedCadence = (c: Cadence, watched: boolean): Cadence => watched && c === "idle" ? "checks" : c;

/** A merged PR is final: nothing on it feeds repairs, and its deploy state is probed separately every tick. */
export const MERGED_POLL_MS = 30 * 60_000;
/**
 * Change-first reads (server/github.ts). A due PR that was read in full before is first *probed*: one cheap query per
 * account for every due PR (scalars, unresolved thread ids, check counts by state; ~1 point per 33 PRs). The full
 * read (~1 point per PR) runs only when the probe saw something the full read decides on (`probeVerdict`), or
 * SAFETY_READ_MS after the last one, for what a probe can't see (a reviewer request, branch protection, a parent).
 * 2026-11-19 live: re-reading every due PR in full cost 4300-6400 points an hour, ~2000 more per pushed 60-PR stack.
 */
export const SAFETY_READ_MS = 30 * 60_000;
/**
 * A full read never bursts (invariant 961, `a-full-read-never-bursts`): a merged PR is never read in full again, not on
 * a Refresh either, and a closed one only when the probe sees it reopened. Hot, watched and open PRs are read at once;
 * every other full read (never-read PRs above all) spends at most FULL_READ_SHARE of the account's limit, less what the
 * open ones spent, in any FULL_READ_WINDOW_MS; the rest keep their last answer and are read on the next ticks
 * (`Github.owed`). 2026-12-16 live: opening one workspace with hundreds of merged PRs read all of them at once, close
 * to half a counter in two minutes, several times a day.
 */
export const FULL_READ_WINDOW_MS = 5 * 60_000;
export const FULL_READ_SHARE = 0.05;
/** A full read's assumed cost per PR until an answer on that account says what it costs. */
export const FULL_READ_POINTS_PER_PR = 2;
/** A PR a capped read left for later is still read this long after it was asked for; past that it's dropped. */
export const OWED_MAX_MS = 2 * 3600_000;
/** Checks still running whose counts moved (one more finished, none failed) are read in full at most this often. */
export const RUNNING_FULL_MS = 5 * 60_000;
/** What a probe sees of a PR: `core` is everything but checks, as one string; checks are counts by state. */
export type Fingerprint = { core: string; checks: string; running: number; failed: number;
  /** More review threads than a probe reads: one resolved past its page shows only in a full read, so those come every RUNNING_FULL_MS. */
  partial?: true };
/**
 * Whether a probe's fingerprint calls for a full read, given the fingerprint of the last full read and its age.
 * Anything outside checks (head, updatedAt, state, base, draft, mergeability, review decision, merge queue, auto-merge,
 * unresolved threads) reads at once; so does a change in failures, checks starting or all finishing. Running checks
 * whose counts moved otherwise wait RUNNING_FULL_MS: a required check that passes changes mergeStateStatus, which is core.
 */
export function probeVerdict(before: Fingerprint, now: Fingerprint, fullAge: number): "same" | "read" {
  if (fullAge >= (now.partial ? RUNNING_FULL_MS : SAFETY_READ_MS)) return "read";
  if (before.core !== now.core || before.failed !== now.failed || (before.running === 0) !== (now.running === 0)) return "read";
  if (before.checks !== now.checks && fullAge >= RUNNING_FULL_MS) return "read";
  return "same";
}
/**
 * GitHub's GraphQL budget (5000 points an hour per account, shared with every agent, gt and other plugins). A full
 * read costs about one point per PR; a probe (below) about one point per 33 PRs.
 * - `low` (under LOW_SHARE of the limit): settled PRs wait LOW_IDLE_MS, and only in repositories with something moving.
 * - `reserve` (under RESERVE_SHARE): Follow-up's background reads stop until the reset, leaving the rest to agents.
 *   The developer's Refresh and agent tools (a fresh or foreground read of their own workspace) still read.
 * - `critical` (under CRITICAL_BUDGET points): nothing is read until the reset.
 * 2026-11-19 live: background reads ran the account down to 100 points left, so agents' gh calls failed first.
 */
export const LOW_SHARE = 0.4;
export const RESERVE_SHARE = 0.2;
export const CRITICAL_BUDGET = 100;
/** The limit GitHub reports for a user token; used when a response doesn't say. */
export const DEFAULT_LIMIT = 5000;
export const LOW_IDLE_MS = 5 * 60_000;
/**
 * A PR whose read failed or came back incomplete is tried again on the next tick, then after twice as long each time, up
 * to UNREAD_MAX_MS (invariant `an-unread-pr-never-spins`): most gaps close in seconds (GitHub still working out
 * mergeability), and one that never closes must not cost a full read every tick.
 */
export const UNREAD_FIRST_MS = TICK_MS - 1_000; // a second of slack: a tick a little early still counts
export const UNREAD_MAX_MS = 5 * 60_000;
/**
 * What a run of unread reads says about a background pass: `rest` (not now), `read` (its wait is over), or null when
 * the last read worked and the usual cadence decides. An agent's new wait gets one read at once.
 */
export function unreadPace(failing: { at: number; until: number } | null, watchedSince: number | null | undefined, now: number): "rest" | "read" | null {
  if (!failing) return null;
  return failing.until > now && !(watchedSince != null && watchedSince > failing.at) ? "rest" : "read";
}
/** A read budget, keyed per forge host: a GitHub account's (by owner) or a GitLab host's pace (`paceKey`, with `pace`). */
export type Budget = { remaining: number; resetAt: number; limit?: number; pace?: Pace };
/**
 * One GitHub bucket can run on more than one counter at once (invariant 955, `a-bucket-is-its-lowest-counter`): each
 * counter has its own reset, a request is charged to one of them, and its reply reports only that one. So counters are
 * kept by their reset (a counter's `remaining` only falls until then, so a reply that lands late never raises it),
 * dropped once their reset passes, and the bucket is its lowest counter still running. Resets within
 * `COUNTER_SAME_RESET_MS` are one counter (GitHub reports a counter's reset to the second and never moves it; a server
 * that answers "an hour from now" moves it with every reply), and a bucket keeps at most `MAX_COUNTERS` (`capCounters`).
 */
export const COUNTER_SAME_RESET_MS = 60_000;
export function noteCounter<T extends { remaining: number; resetAt: number }>(counters: readonly T[] | undefined, next: T, now: number): T[] {
  const near = (c: T) => Math.abs(c.resetAt - next.resetAt) <= COUNTER_SAME_RESET_MS;
  const same = (counters ?? []).find(near);
  const kept = (counters ?? []).filter(c => c.resetAt > now && !near(c));
  return capCounters([...kept, same && same.remaining < next.remaining ? { ...next, remaining: same.remaining } : next]);
}
/**
 * The most counters one bucket keeps (invariant 955). GitHub runs a few at once; a reply with no reset gets a guessed
 * one (now + 1 h, or 10 min after a refusal), so without a cap every such reply would add a counter that runs for an
 * hour (2026-12-16: #955's scale-live, one per fake-GitHub reply).
 */
export const MAX_COUNTERS = 4;
/** Trims to `MAX_COUNTERS`, dropping the fullest first: never the newest (the last item) or the lowest. */
export function capCounters<T extends { remaining: number; resetAt: number }>(counters: T[]): T[] {
  const list = [...counters];
  while (list.length > MAX_COUNTERS) {
    const older = list.slice(0, -1);
    const fullest = older.reduce((a, b) => b.remaining > a.remaining ? b : a);
    list.splice(list.indexOf(fullest), 1);
  }
  return list;
}
/** The bucket a set of counters makes: the lowest still running; with none running, the one that reset last. */
export function lowestCounter<T extends { remaining: number; resetAt: number }>(counters: readonly T[] | undefined, now: number): T | undefined {
  const running = (counters ?? []).filter(c => c.resetAt > now);
  if (running.length) return running.reduce((a, b) => b.remaining < a.remaining ? b : a);
  return (counters ?? []).reduce<T | undefined>((a, b) => !a || b.resetAt > a.resetAt ? b : a, undefined);
}
/**
 * GitLab has no budget to read (glab prints only `HTTP 429`, and self-hosted limits vary widely), so Follow-up paces
 * each GitLab host itself (`gitlab-reads-are-paced-per-host`), in the same budgets map as GitHub's accounts: `limit` is
 * calls a minute, spent in windows of one tick (`remaining` until `resetAt`), a window's unspent calls never carry over
 * and calls spent past it (exempt reads) come off the next. It starts at PACE_START. A 429 halves it (down to PACE_MIN)
 * and pauses the host (`pausedUntil`: PACE_PAUSE_MS, doubling while 429s repeat, up to PACE_PAUSE_MAX_MS; a read that
 * succeeds ends the doubling). After PACE_QUIET_MS with no 429 in which the pace held a read back, it grows by a quarter
 * (up to PACE_MAX). The developer's Refresh, foreground reads (agent tools, actions) and writes never wait on it and go
 * first; they are still counted. Background reads go hot MRs first, then settled ones, longest unread first.
 * 2026-12-08 live: gitlab.com answered one account 429 at about 100 calls a minute.
 */
export type Pace = { pausedUntil: number; pauseMs: number; calmSince: number; held: boolean; server?: ServerRate };
/**
 * The host's own numbers, from the RateLimit-Limit/-Remaining/-Reset headers on Follow-up's last `glab api` call
 * (`gitlab-reads-follow-the-host-budget`). gitlab.com's limit is per user (100 a minute on the free plan) and shared
 * with everything else on the account (agents' own glab, a browser tab), so a host that sends them paces background
 * reads by them instead of PACE_START's guess: they stop while Remaining is under GITLAB_RESERVE, until Reset, leaving
 * the rest to the developer. A host that sends none (self-managed may not) keeps the pace and its 429 halving.
 */
export type ServerRate = { limit: number; remaining: number; resetAt: number };
export const GITLAB_RESERVE = 20;
/** What background reads may spend on the host now: the server's Remaining (its Limit after Reset) less the reserve, else the pace's window. */
export function paceRoom(b: Budget & { pace: Pace }, now: number): number {
  const s = b.pace.server;
  if (!s) return b.remaining;
  return (now < s.resetAt ? s.remaining : s.limit) - GITLAB_RESERVE;
}
/** Takes `calls` from the room: the pace's window, and the server's Remaining until the next response says. */
export function paceTake(b: Budget & { pace: Pace }, calls: number, now: number): void {
  b.remaining -= calls;
  const s = b.pace.server;
  if (s) b.pace.server = now < s.resetAt ? { ...s, remaining: s.remaining - calls } : { ...s, remaining: s.limit - calls, resetAt: now + 60_000 };
}
export const PACE_START = 60;
export const PACE_MIN = 4;
export const PACE_MAX = 2000;
export const PACE_QUIET_MS = 3 * 60_000;
export const PACE_PAUSE_MS = 60_000;
export const PACE_PAUSE_MAX_MS = 15 * 60_000;
export const paceKey = (host: string) => `gitlab:${host}`;
const perWindow = (limit: number) => Math.max(1, Math.floor(limit * TICK_MS / 60_000));
/** The host's pace now: a new window when the last one ended, grown after a quiet stretch that held reads back. */
export function paceNow(b: Budget | undefined, now: number): Budget & { limit: number; pace: Pace } {
  if (!b?.pace) return { remaining: perWindow(PACE_START), resetAt: now + TICK_MS, limit: PACE_START, pace: { pausedUntil: 0, pauseMs: 0, calmSince: now, held: false } };
  let limit = b.limit ?? PACE_START;
  let pace = b.pace;
  if (now - pace.calmSince >= PACE_QUIET_MS && now >= pace.pausedUntil) {
    if (pace.held) limit = Math.min(PACE_MAX, Math.max(limit + 1, Math.floor(limit * 1.25)));
    pace = { ...pace, calmSince: now, held: false };
  }
  if (now < b.resetAt) return { ...b, limit, pace };
  return { remaining: Math.min(b.remaining, 0) + perWindow(limit), resetAt: now + TICK_MS, limit, pace };
}
/**
 * A 429: half the pace, and the host pauses (no read at all, exempt or not) until `pausedUntil`: at least GitLab's
 * Retry-After when it sent one (up to PACE_PAUSE_MAX_MS).
 */
export function paceLimited(b: Budget | undefined, now: number, retryAfterMs?: number | null): Budget & { limit: number; pace: Pace } {
  const cur = paceNow(b, now);
  if (cur.pace.pausedUntil > now) return cur; // reads already in flight when the 429 came: one pause, one halving
  const doubled = cur.pace.pauseMs ? Math.min(cur.pace.pauseMs * 2, PACE_PAUSE_MAX_MS) : PACE_PAUSE_MS;
  const pauseMs = Math.min(PACE_PAUSE_MAX_MS, Math.max(doubled, retryAfterMs ?? 0));
  return { remaining: 0, resetAt: now + pauseMs, limit: Math.max(PACE_MIN, Math.floor(cur.limit / 2)), pace: { pausedUntil: now + pauseMs, pauseMs, calmSince: now, held: false, server: cur.pace.server } };
}
export type Tier = "normal" | "low" | "reserve" | "critical";
export function budgetTier(b: Budget | null | undefined, now: number): Tier {
  if (!b || now >= b.resetAt) return "normal";
  const limit = b.limit && b.limit > 0 ? b.limit : DEFAULT_LIMIT;
  return b.remaining < CRITICAL_BUDGET ? "critical" : b.remaining < limit * RESERVE_SHARE ? "reserve" : b.remaining < limit * LOW_SHARE ? "low" : "normal";
}
/**
 * Whether a background tick reads this already-observed PR. Moving PRs: every tick, or every RUNNING_POLL_MS when
 * only checks are running (unless the budget is critical).
 * Settled open PRs: every POLL_IDLE_MS. Merged (and closed): every MERGED_POLL_MS; server/github.ts skips final ones.
 */
export function dueForRead(i: { snapshot: Snapshot | null | undefined; error: string | null | undefined; changedAt: number | null; readAt: number; now: number; tier: Tier; repoUrgent: boolean; since?: number | null; watchedSince?: number | null }): boolean {
  if (i.tier === "critical" || i.tier === "reserve") return false;
  const open = i.snapshot?.state !== "MERGED" && i.snapshot?.state !== "CLOSED";
  // An agent waits for this PR's checks (shared/check-watch.ts): one read after the wait began, then the running-checks
  // cadence, even when it looks settled. Never past the reserve (above), and a long run still slows to 2 minutes.
  if (i.watchedSince != null && open && i.readAt < i.watchedSince) return true;
  const c = watchedCadence(cadence(i.snapshot, i.error, i.changedAt, i.now), i.watchedSince != null && open);
  if (c === "tick") return true;
  const age = i.now - i.readAt;
  // Half a tick of slack: ticks drift a little, and 29.9 s must not wait for the next tick.
  if (c === "checks") {
    const long = i.since != null && i.now - i.since >= LONG_CHECKS_MS;
    return age >= (long ? LONG_RUNNING_POLL_MS : RUNNING_POLL_MS) - TICK_MS / 2;
  }
  const settled = i.snapshot?.state === "MERGED" || i.snapshot?.state === "CLOSED";
  if (i.tier === "low") return !settled && i.repoUrgent && age >= LOW_IDLE_MS;
  return age >= (settled ? MERGED_POLL_MS : POLL_IDLE_MS);
}
