import { realPrError } from "./pr-error";
import { inQueue, labelQueue, landing, prQueueState, queueStuck, type QueueState } from "./merge-queue";
import type { Snapshot } from "./model";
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
/** Out of its merge queue this long, still open: it left without merging (the queue takes its label off seconds before a landing shows). */
export const WATCH_OUT_MS = 60_000;
/** A PR its queue already couldn't merge when the wait began gets this long to be tried again: the agent may have just pushed the fix. */
export const WATCH_RETRY_MS = 10 * 60_000;
/** At most this many open watches per agent: a watch per PR of the biggest stack fits (pr-scale-lists-batch-not-throw); this only stops a runaway loop. */
export const WATCHES_PER_AGENT = SCALE.perWorkspace;

/**
 * a-result-is-told-once-and-a-merge-always (invariant 876.4): a result an agent heard, for one head. While that head
 * stands and its checks don't run again, a new wait on the PR doesn't say a green one again. A failure (`checks`: what
 * failed) isn't said again while the rest runs (invariant 876.5).
 */
const heardSchema = lazySchema(() => z.object({ kind: z.enum(["passed", "queue-waits", "stack-waits", "failed"]), head: z.string().max(200), text: z.string().max(2000), checks: z.array(z.string()).optional(), /** With `checks`: nothing else ran any more. */ finished: z.boolean().optional() }));
export type HeardResult = z.infer<typeof heardSchema>;
/** How long, and how many, heard results are kept. */
export const HEARD_KEEP = { ms: 3 * 24 * 60 * 60_000, max: 300 } as const;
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
  /** The PR was seen in its merge queue (invariant 1239.2): leaving it without merging ends the wait. */
  queued: z.enum(["in", "stuck"]).optional(),
  /** When it was first seen out of that queue again: a landing takes the label off before GitHub says merged. */
  outAt: z.string().optional(),
  /** The green result this agent already heard when the wait began: the wait is for what comes after it. */
  heard: heardSchema.optional(),
  /** The same for the kinds 2.12.0 added (`heardKey`): an older version refuses the whole file for a kind it doesn't know in `heard`. */
  told: heardSchema.optional(),
}));
export type CheckWatch = z.infer<typeof checkWatchSchema>;
/** What the agent had heard when the wait began, and where a wait keeps it. */
export const heardBy = (w: Pick<CheckWatch, "heard" | "told">): HeardResult | undefined => w.told ?? w.heard;
export const heardKey = (r: HeardResult): "heard" | "told" => r.kind === "passed" || r.kind === "queue-waits" ? "heard" : "told";
export const forgetHeard = (w: CheckWatch): CheckWatch => { const { heard: _, told: __, ...rest } = w; return rest; };
const toldSchema = lazySchema(() => z.object({ agentId: z.string(), prKey: z.string(), at: z.string(), result: heardSchema }));
export type ToldResult = z.infer<typeof toldSchema>;
export const checkWatchFileSchema = lazySchema(() => z.object({ version: z.literal(1), watches: z.array(checkWatchSchema).default([]), told: z.array(toldSchema).catch([]).default([]) }));

export type WatchedPr = {
  key: string; repo: string; number: number; error: string | null;
  snapshot: {
    url: string; state: "OPEN" | "MERGED" | "CLOSED"; head: string; conflict: boolean; complete: boolean; observedAt: string;
    failedChecks: string[]; otherFailedChecks?: string[]; cancelledChecks?: string[]; missingChecks?: string[]; checksPending: boolean; checksRunning?: boolean; runningChecks?: string[]; stackChecks?: string[]; checksHead?: string | null; checksSeen?: number; queueMovedAt?: string;
  } & Partial<Pick<Snapshot, "queue" | "labels" | "queueCheck" | "queueAbove" | "queueNext" | "queueEvents" | "reviewDecision">> | null;
};
export type VerdictKind = "passed" | "failed" | "cancelled" | "unreported" | "merged" | "closed" | "conflict" | "unread" | "expired" | "gone" | "stack-waits" | "queue-waits" | "queue-out" | "queue-stuck";
export type Verdict = { kind: VerdictKind; prKey: string; head: string | null; failed: string[]; text: string; /** Failed, and other checks still ran. */ running?: true; /** The wait ends and nothing is said: its limit passed with no news since the result the agent already had. */ quiet?: true };

const short = (sha: string | null | undefined) => sha ? sha.slice(0, 7) : "unknown";
const checksUrl = (pr: WatchedPr) => pr.snapshot?.url ? `${pr.snapshot.url.replace(/\/$/, "")}/checks` : null;
export const WATCH_HEADER = "Follow-up checks";

type Checks = Pick<NonNullable<WatchedPr["snapshot"]>, "checksRunning" | "checksPending" | "runningChecks" | "stackChecks" | "missingChecks" | "failedChecks" | "otherFailedChecks">;
/** Only checks that wait for the PR below are left (invariant 876.5): for a wait, everything that runs has finished. */
const onlyStackLeft = (s: Checks) => !!s.stackChecks?.length && !s.runningChecks?.length;
const stillRuns = (s: Checks) => (s.checksRunning ?? s.checksPending) && !onlyStackLeft(s);
/** Every failed check, required or not. */
export const failedOf = (s: Pick<Checks, "failedChecks" | "otherFailedChecks">): string[] => [...s.failedChecks, ...(s.otherFailedChecks ?? [])];
const NAMED = 5;
const named = (names: readonly string[]) => names.length > NAMED + 1 ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more` : names.join(", ");
/** "all checks passed on X", or what is true while the stack's own check waits. */
const passedOn = (head: string, stack?: readonly string[]) => stack?.length ? `no check failed on ${head} and all but ${stack.join(", ")} have finished; that one waits until the PR below it merges` : `all checks passed on ${head}`;

/** The queue's own words, for a sentence that names the queue: `, which says "Testing in batch 12"`. */
export const queueSays = (s: QueueState | null): string => s?.state === "queued" && s.line ? `, which says "${s.line}"${s.next ? ` and "${s.next}"` : ""}` : "";
/** The message (or the tool's immediate answer) for a verdict: one header line, then what happened and what to do. */
export function verdictText(kind: VerdictKind, pr: WatchedPr, extra: { failed?: string[]; cancelled?: string[]; missing?: string; seen?: number; running?: readonly string[] | true; /** The agent knew of these failures while the rest ran. */ rest?: boolean; stack?: string[]; none?: boolean; queue?: string; repairer?: string | null } = {}): string {
  const name = fullRefOf(pr.repo, pr.number);
  const head = short(pr.snapshot?.head);
  const link = checksUrl(pr);
  switch (kind) {
    case "passed": if (extra.none) return `${WATCH_HEADER} ${name}: no checks ran on ${head} in ${WATCH_NO_CHECKS_MS / 60_000} minutes, so there is nothing to wait for.`;
      return `${WATCH_HEADER} ${name}: ${passedOn(head)}.`;
    case "stack-waits": return `${WATCH_HEADER} ${name}: ${passedOn(head, extra.stack)}, so there is nothing else to wait for.`;
    case "unreported": return `${WATCH_HEADER} ${name}: ${extra.seen ? `${extra.seen} check${extra.seen === 1 ? "" : "s"} passed on ${head}` : `no check has reported on ${head}`}. ${extra.missing} and nothing is running, so GitHub still blocks the merge.${link ? ` Details: ${link}` : ""}`;
    case "failed": {
      const failed = extra.failed ?? [];
      const cancelled = extra.cancelled?.length ? ` Cancelled: ${extra.cancelled.join(", ")}.` : "";
      return `${WATCH_HEADER} ${name}: ${failed.length} check${failed.length === 1 ? "" : "s"} failed on ${head}: ${failed.join(", ")}.${cancelled}${extra.running === true ? " Others are still running." : extra.running?.length ? ` Still running: ${named(extra.running)}. Wait again to hear how the rest ends.` : extra.rest ? " The others have finished." : ""}${link ? ` Details: ${link}` : ""}`;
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
    case "expired": return `${WATCH_HEADER} ${name}: stopped waiting after the time limit; ${extra.queue ? `it is still in the merge queue${extra.queue}` : pr.snapshot?.complete && (pr.snapshot.checksRunning ?? pr.snapshot.checksPending) ? `the last read showed ${named(pr.snapshot.runningChecks ?? pr.snapshot.stackChecks ?? []) || "checks"} still running on ${head}${failedOf(pr.snapshot).length ? `, with ${named(failedOf(pr.snapshot))} failed` : ""}` : "no read gave a final result yet"}. Call it again if you still need the result.`;
    case "queue-waits": return `${WATCH_HEADER} ${name}: ${passedOn(head, extra.stack)}. It is in the merge queue${extra.queue ?? ""} and still needs an approval, then it merges by itself.`;
    case "queue-out": return `${WATCH_HEADER} ${name}: it left the merge queue without merging${extra.queue ?? ""}. Its label is off; only add it again if the developer asks.${link ? ` Details: ${link}` : ""}`;
    case "queue-stuck": return `${WATCH_HEADER} ${name}: the merge queue can't merge it${extra.queue ?? ""}. ${extra.repairer ? `${extra.repairer} gets this repair, so don't start on it, and leave its labels alone.` : "Fix what it says and push; it tries again by itself, so leave its labels alone."}${link ? ` Details: ${link}` : ""}`;
    case "gone": return `${WATCH_HEADER} ${name}: Follow-up no longer follows this PR, so it stopped waiting.`;
  }
}

/** The result the agent already heard still stands on the stored head: no newer run was seen and nothing failed. */
export function stillHeard(watch: CheckWatch, pr: WatchedPr | undefined): boolean {
  const s = pr?.snapshot, had = heardBy(watch);
  return !!had && had.kind !== "failed" && !!s?.complete && s.state === "OPEN" && s.head === had.head && watch.runningHead !== s.head && !stillRuns(s) && !s.failedChecks.length && !s.conflict;
}
/** What the reply says for it: the result, and what the wait goes on for. */
export const heardText = (result: HeardResult, ms: number): string => `${result.text} You already had this result and nothing has changed since. Follow-up sends you one message in the next ${ms >= 60 * 60_000 && ms % (60 * 60_000) === 0 ? `${ms / (60 * 60_000)} h` : `${Math.round(ms / 60_000)} min`} if it merges, closes or conflicts, or when checks on a new commit or a new run finish.`;

/**
 * One watch against the PR as Follow-up last read it. `fire`: the watch ends with this verdict. `next`: the watch,
 * possibly updated (runningHead), when it keeps waiting. Only a read made after the watch began decides anything:
 * an older read may predate the agent's push. Never throws.
 *
 * - merged: at once, whatever else the read is missing and whenever it was made (a merged PR can't change).
 * - closed: at once from a read made after the watch began (a closed PR can be reopened; the wait gets it one check).
 * - no read has worked for WATCH_UNREAD_MS (`unreadSince`: when the first of them failed): "unread", never silence.
 * - a merge conflict: at once.
 * - its merge queue moved its head or base (landing it): keep waiting, it merges seconds later.
 * - in a queue joined by a label (invariant 1239.2, `a-wait-in-the-queue-ends-with-the-queue`), checks passing isn't the
 *   end: the wait goes on until it merges, leaves the queue, the queue can't merge it, or only an approval is missing.
 * - check results read for a commit other than the head (`checksHead`): nothing yet, keep waiting.
 * - a check failed, required or not: at once, naming what still runs. A failure the agent already heard of on this head
 *   (`told`) isn't said again while the rest runs, only with a new one, after a rerun, or once everything has finished.
 * - only checks that wait for the PR below are left (`stackChecks`, invariant 876.5): everything that runs has finished,
 *   by the rules below, and a pass is "stack-waits", never "passed".
 * - a required check cancelled with no newer run, no failure and nothing running: "cancelled", once the head has been
 *   quiet WATCH_CANCELLED_SETTLE_MS (a newer run lists its own jobs within seconds of cancelling the older one).
 * - a required check that hasn't reported, nothing running: never "passed" (passed-needs-every-required-check). The gap
 *   between a job and the one that needs it looks the same, so "unreported" waits WATCH_SETTLE_MS of quiet when checks
 *   were seen running on this head, WATCH_CANCELLED_SETTLE_MS when none were, WATCH_NO_CHECKS_MS when none is listed.
 * - no check that counts on the head: "no checks ran", only after WATCH_NO_CHECKS_MS quiet.
 * - all finished, every required one reported and none failed: "passed", once checks were seen running on this head or the head has been quiet
 *   WATCH_SETTLE_MS (`quietSince`: when the PR's content last changed, or null when unknown), up to the last read that
 *   worked: time in which reads failed or were held back shows nothing.
 * - "passed" (or "queue-waits") for a head the agent already heard it of (`heard`), its checks not run again since: keep
 *   waiting for what comes next, and end quietly at the time limit.
 * `readAt`: when the newest read that worked was asked, if the stored snapshot doesn't say yet (a quiet workspace stores
 * a read that changed nothing at most once a minute).
 * `repairer`: who else gets the repair of a PR its queue can't merge (queueRepairer, server/tasks.ts), so this agent leaves it.
 */
export function watchVerdict(watch: CheckWatch, pr: WatchedPr | undefined, now: number, quietSince: number | null = null, unreadSince: number | null = null, readAt: number | null = null, repairer?: () => string | null): { fire: Verdict | null; next: CheckWatch; /** Failures of this head the agent knows of, while the rest runs. */ known?: string[] } {
  const keep = (next: CheckWatch = watch) => ({ fire: null, next });
  const end = (kind: VerdictKind, p: WatchedPr, extra: Parameters<typeof verdictText>[2] = {}) =>
    ({ fire: { kind, prKey: watch.prKey, head: p.snapshot?.head ?? null, failed: extra.failed ?? [], text: verdictText(kind, p, extra), ...(kind === "failed" && extra.running ? { running: true as const } : {}) }, next: watch });
  if (!pr) return { fire: { kind: "gone", prKey: watch.prKey, head: null, failed: [], text: verdictText("gone", { key: watch.prKey, repo: repoOfKey(watch.prKey), number: Number(numberOfKey(watch.prKey)) || 0, error: null, snapshot: null }) }, next: watch };
  const s = pr.snapshot;
  const queue = labelQueue(s?.queue) ? prQueueState(pr as Parameters<typeof prQueueState>[0], now) : null;
  const inside = inQueue(queue);
  if (s?.state === "MERGED") return end("merged", pr);
  const read = s ? Math.max(Date.parse(s.observedAt), readAt ?? 0) : 0;
  const since = Date.parse(watch.createdAt);
  if (s?.state === "CLOSED" && read >= since) return end("closed", pr);
  if (now >= Date.parse(watch.until) && stillHeard(watch, pr)) { const e = end("expired", pr); return { ...e, fire: { ...e.fire, quiet: true } }; }
  if (now >= Date.parse(watch.until)) return end("expired", pr, inside ? { queue: queueSays(queue) } : {});
  if (unreadSince !== null && now - Math.max(unreadSince, since) >= WATCH_UNREAD_MS) return end("unread", pr);
  if (!s || realPrError(pr.error) || !s.complete || read < since) return keep();
  // What was told of another commit says nothing about this one.
  if (watch.told && watch.told.head !== s.head) { const { told: _, ...rest } = watch; watch = rest; }
  // Its merge queue is landing it: the head is the queue's, and the next reads say merged (invariant 1234.2).
  if (landing(s, now)) return keep();
  if (s.conflict) return end("conflict", pr);
  if (inside) {
    const stuck = queueStuck(queue);
    if (stuck && (watch.queued === "in" || now - Date.parse(watch.createdAt) >= WATCH_RETRY_MS)) return end("queue-stuck", pr, { queue: queueSays(queue), repairer: repairer?.() });
    if (watch.outAt || watch.queued !== (stuck ? "stuck" : "in")) { const { outAt: _, ...rest } = watch; watch = { ...rest, queued: stuck ? "stuck" : "in" }; }
  } else if (watch.queued) {
    if (!watch.outAt) return keep({ ...watch, outAt: new Date(now).toISOString() });
    if (now - Date.parse(watch.outAt) < WATCH_OUT_MS) return keep();
    return end("queue-out", pr, { queue: s.queueCheck ? `. Its last line: "${s.queueCheck.title}"` : "" });
  }
  const heard = (...kinds: HeardResult["kind"][]) => { const had = heardBy(watch); return !!had && kinds.includes(had.kind) && had.head === s.head && watch.runningHead !== s.head; };
  const stack = onlyStackLeft(s) ? s.stackChecks : undefined;
  const passed = (extra: Parameters<typeof verdictText>[2] = {}) => heard(...(inside ? ["queue-waits"] as const : stack ? ["passed", "stack-waits"] as const : ["passed"] as const)) ? keep()
    : !inside ? end(stack ? "stack-waits" : "passed", pr, stack ? { stack } : extra) : s.reviewDecision === "REVIEW_REQUIRED" ? end("queue-waits", pr, { queue: queueSays(queue), stack }) : keep();
  // checks-belong-to-the-current-head: results read for another commit say nothing about this head; keep waiting.
  if (s.checksHead && s.checksHead !== s.head) return keep();
  const running = stillRuns(s);
  const cancelled = s.cancelledChecks ?? [];
  const failed = failedOf(s);
  const known = watch.told?.kind === "failed" ? watch.told.checks ?? [] : [];
  if (failed.length && (!running || failed.some(name => !known.includes(name)))) return end("failed", pr, { failed, cancelled, ...(running ? { running: s.runningChecks ?? true } : { rest: known.length > 0 }) });
  if (running) {
    // One of them runs again: when it fails again, that is news. An empty list stays: this wait still knew of a failure (repairTellsMore).
    const still = known.filter(name => failed.includes(name));
    if (still.length < known.length) watch = { ...watch, told: { ...watch.told!, checks: still } };
    return { ...keep(watch.runningHead === s.head ? watch : { ...watch, runningHead: s.head }), ...(still.length ? { known: still } : {}) };
  }
  // Required checks that still owe a result: the stack's own waiting check isn't one of them.
  const owed = stack ? !!s.missingChecks?.length : s.checksPending;
  // The heard result stopped being true on this head: when it passes again, that is news.
  if (heardBy(watch)?.head === s.head && watch.told?.kind !== "failed" && (owed || cancelled.length)) watch = forgetHeard(watch);
  // A cancelled required check with nothing newer is a final answer, once a newer run had time to list its jobs.
  const names = s.missingChecks ?? [];
  const missing = owed ? names.length ? `Required check${names.length === 1 ? "" : "s"} ${names.join(", ")} ${names.length === 1 ? "hasn't" : "haven't"} reported` : "A required check hasn't reported" : undefined;
  const quiet = (ms: number) => quietSince !== null && now - quietSince >= ms && read - quietSince >= ms - WATCH_READ_SLACK_MS;
  if (cancelled.length) return quiet(WATCH_CANCELLED_SETTLE_MS) ? end("cancelled", pr, { cancelled, failed: cancelled, missing }) : keep();
  // passed-needs-every-required-check: nothing runs, yet a required one is missing. Its job may be about to be listed.
  const seen = s.checksSeen === undefined ? undefined : s.checksSeen - (stack?.length ?? 0);
  if (owed) return quiet(seen === 0 ? WATCH_NO_CHECKS_MS : watch.runningHead === s.head ? WATCH_SETTLE_MS : WATCH_CANCELLED_SETTLE_MS) ? end("unreported", pr, { missing, seen }) : keep();
  // No check on this head yet (just pushed, CI not started): never "passed" on an empty head until the long quiet.
  if (seen === 0) return quiet(WATCH_NO_CHECKS_MS) ? passed({ none: true }) : keep();
  return watch.runningHead === s.head || quiet(WATCH_SETTLE_MS) ? passed() : keep();
}
/**
 * a-waited-for-failure-is-sent-once: a failure the agent waits for that a repair message will carry anyway (the agent
 * is the workspace's main agent, Auto-send is on, and a repair batch with this PR's checks task is queued, going out or
 * out) ends the watch quietly: the repair is the one message (`kinds`: a tell_me_when wait asks the same of the repairs of
 * a conflict and of requested changes). Anything else (Auto-send off, a contributor waiting) gets
 * the watch's message.
 */
export function coveredByRepair(w: { mainAgentId: string; enable_auto_sends: boolean; batches: readonly { state: string; tasks: readonly { kind: string; target: string }[] }[]; ownerRepairs?: readonly { agentId: string; state: string; sentAt?: string | null; tasks: readonly { kind: string; target: string }[] }[] }, agentId: string, prKey: string, since?: string, kinds: readonly string[] = ["checks"]): boolean {
  // The PR's own agent hears the failure as its repair (shared/owner-repairs.ts). Once that is out, only a wait from before
  // it (`since`, when the watch began) is answered by it: a later one asks about a rerun, and the agent hears that result.
  if (w.ownerRepairs?.some(r => r.agentId === agentId && (["queued", "sending"].includes(r.state) || r.state === "sent" && !!since && !!r.sentAt && Date.parse(since) <= Date.parse(r.sentAt)) && r.tasks.some(t => kinds.includes(t.kind) && t.target === prKey))) return true;
  if (w.mainAgentId !== agentId || !w.enable_auto_sends) return false;
  return w.batches.some(b => ["pending", "sending", "sent", "uncertain"].includes(b.state) && !b.tasks.every(t => t.kind === "inventory") && b.tasks.some(t => kinds.includes(t.kind) && t.target === prKey));
}

/**
 * a-wait-ends-when-only-the-stack-is-left (invariant 876.5): a wait that began knowing a failure of this head (`told`) was
 * promised a message for another one and for the end of the rest. Only a repair that wasn't out when it began, and names
 * every new failure (by its task's title, server/tasks.ts), says that for it. When that can't be told, the wait does.
 */
export function repairTellsMore(watch: Pick<CheckWatch, "told" | "createdAt">, verdict: Pick<Verdict, "head" | "failed">, r: { state: string; sentAt?: string | null; tasks: readonly { kind: string; target: string; title?: string }[] }, prKey: string): boolean {
  if (watch.told?.kind !== "failed" || watch.told.head !== verdict.head) return true;
  const more = verdict.failed.filter(name => !watch.told!.checks?.includes(name));
  if (!more.length || (r.sentAt ? Date.parse(r.sentAt) < Date.parse(watch.createdAt) : ["sent", "uncertain"].includes(r.state))) return false;
  return r.tasks.some(t => {
    if (t.kind !== "checks" || t.target !== prKey || !t.title) return false;
    const names = `, ${t.title.slice(t.title.indexOf(": ") + 2).replace(/ \([^()]*added by the developer\)$/, "")}, `;
    return more.every(name => names.includes(`, ${name}, `));
  });
}

/**
 * A PR reference from the tool: a URL, a key, or a bare number (in the agent's own workspace), read by
 * `parsePrRef` (shared/forge.ts). GitHub PRs and GitLab merge requests are followed; any other forge is `other`.
 */
export const parsePrRef = (ref: string) => forgePrRef(ref);
