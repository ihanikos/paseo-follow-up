import { realPrError } from "./pr-error";
import { z } from "zod";
import { SCALE } from "./scale";
import { forgeOf, numberOfKey, parsePrRef as forgePrRef, repoOfKey, fullRefOf } from "./forge";
import { lazySchema } from "./lazy-schema";

/**
 * Wait for checks (docs/wait-for-checks.md): an agent asks Follow-up to tell it when a PR's checks finish, ends its
 * turn, and gets one message afterwards. Follow-up answers from the reads it already makes of every tracked PR (a
 * watched PR reads at the running-checks cadence, inside the backoff and the reserve), so waiting adds no GitHub
 * read of its own (waiting-for-checks-adds-no-github-read). Pure: the server keeps the watches (server/check-watches.ts).
 */

/** How long a watch lasts when the agent doesn't say (like Wait's job limit). */
export const WATCH_DEFAULT_MS = 3 * 60 * 60_000;
/**
 * "All passed" needs the head to have been quiet this long, or checks seen running on it: right after a push GitHub
 * can list a head with no check suites yet, which reads as "nothing running" for a few seconds.
 */
export const WATCH_SETTLE_MS = 60_000;
/**
 * A head has been quiet only up to the last read that showed it (`quiet-is-what-a-read-showed`), and a read counts from when
 * it was asked while quiet starts when an answer landed: the seconds between them don't make a wait sit out one more read.
 */
export const WATCH_READ_SLACK_MS = 5_000;
/**
 * A head with no check that counts (`checksSeen` 0; a skipped review bot doesn't count) is "nothing ran" only after it
 * has been quiet this long (checks-belong-to-the-current-head). 2026-11-28, example/app#375: the Actions run was
 * created 88 s after the push, past WATCH_SETTLE_MS, so the empty head read "all checks passed". Actions can queue a run
 * for minutes under load or a concurrency group; 10 min is far past that, and the only cost is a repository with no CI
 * hearing "no checks ran" 10 min after its push, from reads the watch already makes (a probe ~ 1/33 point).
 */
export const WATCH_NO_CHECKS_MS = 10 * 60_000;
/**
 * A required check whose newest run was cancelled, with nothing running, ends a wait only after the head has been quiet
 * this long (invariant 855): a newer run that cancels an older one lists its own jobs a few seconds later, and until then
 * every check reads cancelled (2026-12-15, the "3 checks failed" notice). A timeout or a hand-cancel stays cancelled.
 */
export const WATCH_CANCELLED_SETTLE_MS = 3 * 60_000;
/**
 * When every read of the PR has failed or come back incomplete for this long, the wait ends and says so
 * (`an-unread-pr-never-spins`): about six tries (`UNREAD_MAX_MS`, shared/poll.ts). A forge's rate limit isn't one: it ends by itself.
 */
export const WATCH_UNREAD_MS = 10 * 60_000;
/** At most this many open watches per agent: a watch per PR of the biggest stack fits (pr-scale-lists-batch-not-throw); this only stops a runaway loop. */
export const WATCHES_PER_AGENT = SCALE.perWorkspace;

export const checkWatchSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(200),
  agentId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(200),
  /** owner/repo#number */
  prKey: z.string().min(1).max(300),
  url: z.string().max(2000),
  createdAt: z.string(),
  until: z.string(),
  /** Set while the tool call that made it is still answering: that call reports the verdict itself, never a message too. */
  answering: z.boolean().default(false),
  /** A head on which checks were seen running: they finished on that head, so "all passed" needs no settle wait. */
  runningHead: z.string().nullable().default(null),
}));
export type CheckWatch = z.infer<typeof checkWatchSchema>;
export const checkWatchFileSchema = lazySchema(() => z.object({ version: z.literal(1), watches: z.array(checkWatchSchema).default([]) }));

export type WatchedPr = {
  key: string; repo: string; number: number; error: string | null;
  snapshot: {
    url: string; state: "OPEN" | "MERGED" | "CLOSED"; head: string; conflict: boolean; complete: boolean; observedAt: string;
    failedChecks: string[]; otherFailedChecks?: string[]; cancelledChecks?: string[]; missingChecks?: string[]; checksPending: boolean; checksRunning?: boolean; checksHead?: string | null; checksSeen?: number;
  } | null;
};
export type VerdictKind = "passed" | "failed" | "cancelled" | "unreported" | "merged" | "closed" | "conflict" | "unread" | "expired" | "gone";
export type Verdict = { kind: VerdictKind; prKey: string; head: string | null; failed: string[]; text: string };

const short = (sha: string | null | undefined) => sha ? sha.slice(0, 7) : "unknown";
const checksUrl = (pr: WatchedPr) => pr.snapshot?.url ? `${pr.snapshot.url.replace(/\/$/, "")}/checks` : null;
export const WATCH_HEADER = "Follow-up checks";

/** The message (or the tool's immediate answer) for a verdict: one header line, then what happened and what to do. */
export function verdictText(kind: VerdictKind, pr: WatchedPr, extra: { failed?: string[]; cancelled?: string[]; missing?: string; seen?: number; running?: boolean; none?: boolean } = {}): string {
  const name = fullRefOf(pr.repo, pr.number);
  const head = short(pr.snapshot?.head);
  const link = checksUrl(pr);
  switch (kind) {
    case "passed": if (extra.none) return `${WATCH_HEADER} ${name}: no checks ran on ${head} in ${WATCH_NO_CHECKS_MS / 60_000} minutes, so there is nothing to wait for.`;
      return `${WATCH_HEADER} ${name}: all checks passed on ${head}.`;
    case "unreported": return `${WATCH_HEADER} ${name}: ${extra.seen ? `${extra.seen} check${extra.seen === 1 ? "" : "s"} passed on ${head}` : `no check has reported on ${head}`}. ${extra.missing} and nothing is running, so GitHub still blocks the merge.${link ? ` Details: ${link}` : ""}`;
    case "failed": {
      const failed = extra.failed ?? [];
      const cancelled = extra.cancelled?.length ? ` Cancelled: ${extra.cancelled.join(", ")}.` : "";
      return `${WATCH_HEADER} ${name}: ${failed.length} check${failed.length === 1 ? "" : "s"} failed on ${head}: ${failed.join(", ")}.${cancelled}${extra.running ? " Others are still running." : ""}${link ? ` Details: ${link}` : ""}`;
    }
    case "cancelled": {
      const cancelled = extra.cancelled ?? [];
      const one = cancelled.length === 1;
      return `${WATCH_HEADER} ${name}: ${cancelled.length} check${one ? "" : "s"} cancelled on ${head}: ${cancelled.join(", ")}, and no newer run of ${one ? "it" : "them"} is running (a time limit or a manual cancel). It isn't a failure; rerun ${one ? "it" : "them"} with rerun_checks if ${one ? "it" : "they"} should pass.${extra.missing ? ` ${extra.missing}, so GitHub still blocks the merge.` : ""}${link ? ` Details: ${link}` : ""}`;
    }
    case "merged": return `${WATCH_HEADER} ${name}: merged.`;
    case "closed": return `${WATCH_HEADER} ${name}: closed without merging.`;
    case "conflict": return `${WATCH_HEADER} ${name}: it has a merge conflict with its base on ${head}; checks may not run until it's resolved.`;
    case "unread": return `${WATCH_HEADER} ${name}: Follow-up hasn't been able to read this PR's full status for ${WATCH_UNREAD_MS / 60_000} minutes, so it stopped waiting and can't say whether the checks finished. Look once yourself (${forgeOf(pr.repo) === "gitlab" ? "a single glab mr view" : "a single gh pr checks"}), never in a loop.${link ? ` Details: ${link}` : ""}`;
    case "expired": return `${WATCH_HEADER} ${name}: stopped waiting after the time limit; ${pr.snapshot?.complete && (pr.snapshot.checksRunning ?? pr.snapshot.checksPending) ? `the last read showed checks still running on ${head}` : "no read gave a final result yet"}. Call wait_for_checks again if you still need the result.`;
    case "gone": return `${WATCH_HEADER} ${name}: Follow-up no longer follows this PR, so it stopped waiting.`;
  }
}

/**
 * One watch against the PR as Follow-up last read it. `fire`: the watch ends with this verdict. `next`: the watch,
 * possibly updated (runningHead), when it keeps waiting. Only a read made after the watch began decides anything:
 * an older read may predate the agent's push. Never throws.
 *
 * - merged: at once, whatever else the read is missing and whenever it was made (a merged PR can't change).
 * - closed: at once from a read made after the watch began (a closed PR can be reopened; the wait gets it one check).
 * - no read has worked for WATCH_UNREAD_MS (`unreadSince`: when the first of them failed): "unread", never silence.
 * - a merge conflict: at once.
 * - check results read for a commit other than the head (`checksHead`): nothing yet, keep waiting.
 * - a required check failed: at once (the agent has to fix it whatever else runs); other failures once nothing runs.
 * - a required check cancelled with no newer run, no failure and nothing running: "cancelled", once the head has been
 *   quiet WATCH_CANCELLED_SETTLE_MS (a newer run lists its own jobs within seconds of cancelling the older one).
 * - a required check that hasn't reported, nothing running: never "passed" (passed-needs-every-required-check). The gap
 *   between a job and the one that needs it looks the same, so "unreported" waits WATCH_SETTLE_MS of quiet when checks
 *   were seen running on this head, WATCH_CANCELLED_SETTLE_MS when none were, WATCH_NO_CHECKS_MS when none is listed.
 * - no check that counts on the head: "no checks ran", only after WATCH_NO_CHECKS_MS quiet.
 * - all finished, every required one reported and none failed: "passed", once checks were seen running on this head or the head has been quiet
 *   WATCH_SETTLE_MS (`quietSince`: when the PR's content last changed, or null when unknown), up to the last read that
 *   worked: time in which reads failed or were held back shows nothing.
 * `readAt`: when the newest read that worked was asked, if the stored snapshot doesn't say yet (a quiet workspace stores
 * a read that changed nothing at most once a minute).
 */
export function watchVerdict(watch: CheckWatch, pr: WatchedPr | undefined, now: number, quietSince: number | null = null, unreadSince: number | null = null, readAt: number | null = null): { fire: Verdict | null; next: CheckWatch } {
  const keep = (next: CheckWatch = watch) => ({ fire: null, next });
  const end = (kind: VerdictKind, p: WatchedPr, extra: Parameters<typeof verdictText>[2] = {}) =>
    ({ fire: { kind, prKey: watch.prKey, head: p.snapshot?.head ?? null, failed: extra.failed ?? [], text: verdictText(kind, p, extra) }, next: watch });
  if (!pr) return { fire: { kind: "gone", prKey: watch.prKey, head: null, failed: [], text: verdictText("gone", { key: watch.prKey, repo: repoOfKey(watch.prKey), number: Number(numberOfKey(watch.prKey)) || 0, error: null, snapshot: null }) }, next: watch };
  const s = pr.snapshot;
  if (s?.state === "MERGED") return end("merged", pr);
  const read = s ? Math.max(Date.parse(s.observedAt), readAt ?? 0) : 0;
  const since = Date.parse(watch.createdAt);
  if (s?.state === "CLOSED" && read >= since) return end("closed", pr);
  if (now >= Date.parse(watch.until)) return end("expired", pr);
  if (unreadSince !== null && now - Math.max(unreadSince, since) >= WATCH_UNREAD_MS) return end("unread", pr);
  if (!s || realPrError(pr.error) || !s.complete || read < since) return keep();
  if (s.conflict) return end("conflict", pr);
  // checks-belong-to-the-current-head: results read for another commit say nothing about this head; keep waiting.
  if (s.checksHead && s.checksHead !== s.head) return keep();
  const running = s.checksRunning ?? s.checksPending;
  const cancelled = s.cancelledChecks ?? [];
  if (s.failedChecks.length) return end("failed", pr, { failed: [...s.failedChecks, ...(s.otherFailedChecks ?? [])], cancelled, running });
  if (running) return watch.runningHead === s.head ? keep() : keep({ ...watch, runningHead: s.head });
  const others = s.otherFailedChecks ?? [];
  if (others.length) return end("failed", pr, { failed: others, cancelled });
  // A cancelled required check with nothing newer is a final answer, once a newer run had time to list its jobs.
  const names = s.missingChecks ?? [];
  const missing = s.checksPending ? names.length ? `Required check${names.length === 1 ? "" : "s"} ${names.join(", ")} ${names.length === 1 ? "hasn't" : "haven't"} reported` : "A required check hasn't reported" : undefined;
  const quiet = (ms: number) => quietSince !== null && now - quietSince >= ms && read - quietSince >= ms - WATCH_READ_SLACK_MS;
  if (cancelled.length) return quiet(WATCH_CANCELLED_SETTLE_MS) ? end("cancelled", pr, { cancelled, failed: cancelled, missing }) : keep();
  // passed-needs-every-required-check: nothing runs, yet a required one is missing. Its job may be about to be listed.
  if (s.checksPending) return quiet(s.checksSeen === 0 ? WATCH_NO_CHECKS_MS : watch.runningHead === s.head ? WATCH_SETTLE_MS : WATCH_CANCELLED_SETTLE_MS) ? end("unreported", pr, { missing, seen: s.checksSeen }) : keep();
  // No check on this head yet (just pushed, CI not started): never "passed" on an empty head until the long quiet.
  if (s.checksSeen === 0) return quiet(WATCH_NO_CHECKS_MS) ? end("passed", pr, { none: true }) : keep();
  return watch.runningHead === s.head || quiet(WATCH_SETTLE_MS) ? end("passed", pr) : keep();
}
/**
 * a-waited-for-failure-is-sent-once: a failure the agent waits for that a repair message will carry anyway (the agent
 * is the workspace's main agent, Auto-send is on, and a repair batch with this PR's checks task is queued, going out or
 * out) ends the watch quietly: the repair is the one message. Anything else (Auto-send off, a contributor waiting) gets
 * the watch's message.
 */
export function coveredByRepair(w: { mainAgentId: string; enable_auto_sends: boolean; batches: readonly { state: string; tasks: readonly { kind: string; target: string }[] }[] }, agentId: string, prKey: string): boolean {
  if (w.mainAgentId !== agentId || !w.enable_auto_sends) return false;
  return w.batches.some(b => ["pending", "sending", "sent", "uncertain"].includes(b.state) && !b.tasks.every(t => t.kind === "inventory") && b.tasks.some(t => t.kind === "checks" && t.target === prKey));
}

/**
 * A PR reference from the tool: a URL, a key, or a bare number (in the agent's own workspace), read by
 * `parsePrRef` (shared/forge.ts). GitHub PRs and GitLab merge requests are followed; any other forge is `other`.
 */
export const parsePrRef = (ref: string) => forgePrRef(ref);
