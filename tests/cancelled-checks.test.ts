import test from "node:test";
import assert from "node:assert/strict";
import { checkVerdict } from "../shared/latest-checks";
import { RERUN_CONCLUSIONS } from "../shared/rerun-checks";
import { PrInbox, pageRerunTarget } from "../server/pr-inbox";
import { checksGlyph } from "../shared/pr-inbox";
import { rerunBlock } from "../shared/rerun-checks";
import { parsePr } from "../server/github";
import { factsOf, parsePrNode } from "../server/pr-inbox";
import { checksOf } from "../server/gitlab";
import { watchVerdict, WATCH_CANCELLED_SETTLE_MS, WATCH_SETTLE_MS, type CheckWatch, type WatchedPr } from "../shared/check-watch";
import { checksState } from "../shared/pr-status";
import { refuseWhy, mergeState, type Row } from "../shared/pr-inbox";

// Invariant 855 (`a-cancelled-check-never-failed`): a cancelled run is not a failure. A PR opened with a label gets two
// workflow runs on one head; the newer one cancels the older (CI's `concurrency`), whose jobs all end CANCELLED,
// including a job only the older event runs. Before the newer run's jobs exist, every check reads CANCELLED, and the
// checks notice said "3 checks failed: build, smoke, nightly" while build and smoke were about to queue again.
// A required check whose newest run was cancelled with nothing newer (a timeout-minutes limit or a hand-cancel) is its
// own final state: not failed, not awaited; "1 check cancelled", Rerun offered, and wait_for_checks ends on it.
// Every repository, check name and number here is invented.

const HEAD = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c";
type Run = { name: string; status: string; conclusion: string | null; databaseId?: number; startedAt?: string | null };
const old = (name: string, id: number): Run => ({ name, status: "COMPLETED", conclusion: "CANCELLED", databaseId: id, startedAt: "2026-04-07T08:00:02Z" });
const fresh = (name: string, id: number): Run => ({ name, status: "QUEUED", conclusion: null, databaseId: id, startedAt: null });
const cancelledOnly = [old("build", 7201), old("smoke", 7202), old("nightly", 7203)];
const withNewer = [...cancelledOnly, fresh("build", 7290), fresh("smoke", 7291)];

function prNode(runs: Run[]) {
  return {
    number: 62, title: "Speed up the importer", url: "https://github.com/acme/app/pull/62", state: "OPEN", updatedAt: "2026-04-07T08:05:00Z",
    headRefOid: HEAD, headRefName: "importer", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "",
    isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
    reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    repository: { nameWithOwner: "acme/app" },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-04-07T08:00:00Z", statusCheckRollup: { contexts: {
      totalCount: runs.length, pageInfo: { hasNextPage: false }, nodes: runs.map(r => ({ __typename: "CheckRun", ...r })),
    } } } }] },
  };
}
const snap = (runs: Run[]) => parsePr(prNode(runs), "main", "2026-04-07T08:05:00Z", ["build"]);

test("checkVerdict: one rule for every reader; cancelled, skipped and stale are never failed", () => {
  const run = (status: string, conclusion: string | null) => ({ __typename: "CheckRun", name: "x", status, conclusion });
  assert.equal(checkVerdict(run("COMPLETED", "FAILURE")), "failed");
  assert.equal(checkVerdict(run("COMPLETED", "TIMED_OUT")), "failed");
  assert.equal(checkVerdict(run("COMPLETED", "CANCELLED")), "cancelled");
  assert.equal(checkVerdict(run("COMPLETED", "STALE")), "cancelled");
  assert.equal(checkVerdict(run("COMPLETED", "SKIPPED")), "skipped");
  assert.equal(checkVerdict(run("COMPLETED", "NEUTRAL")), "skipped");
  assert.equal(checkVerdict(run("QUEUED", null)), "running");
  assert.equal(checkVerdict(run("COMPLETED", "SUCCESS")), "passed");
  assert.equal(checkVerdict({ __typename: "StatusContext", context: "ci/deploy", state: "PENDING" }), "running");
  assert.equal(checkVerdict({ __typename: "StatusContext", context: "ci/deploy", state: "ERROR" }), "failed");
});

test("parsePr: superseded cancels and non-required cancels stay silent; a required one with nothing newer is cancelled", () => {
  const before = snap(cancelledOnly);
  assert.deepEqual(before.failedChecks, []);
  assert.deepEqual(before.otherFailedChecks, []);
  assert.deepEqual(before.cancelledChecks, ["build"], "required, nothing newer listed: cancelled (smoke, nightly not required: silent)");
  assert.equal(before.checksPending, false, "cancelled is not awaited");
  const after = snap(withNewer);
  assert.deepEqual(after.failedChecks, []);
  assert.equal(after.cancelledChecks, undefined, "a newer run of build exists: its cancel is superseded and silent");
  assert.equal(after.checksRunning, true);
  assert.equal(checksState(before), "cancelled");
  assert.equal(checksState(after), "running");
});

const watch = { id: "w2", agentId: "agent-2", workspaceId: "ws-2", prKey: "acme/app#62", url: "", createdAt: "2026-04-07T08:00:00Z", until: "2026-04-07T09:00:00Z", answering: false, runningHead: null } as CheckWatch;
const watched = (runs: Run[]): WatchedPr => ({ key: "acme/app#62", repo: "acme/app", number: 62, error: null, snapshot: snap(runs) });
const now = Date.parse("2026-04-07T08:05:00Z");

test("wait_for_checks: never 'failed' on cancelled runs; waits while a newer run may still list its jobs", () => {
  assert.equal(watchVerdict(watch, watched(cancelledOnly), now, now - 30_000).fire, null, "every run cancelled seconds ago: the newer run may not be listed yet");
  assert.equal(watchVerdict(watch, watched(withNewer), now, now - WATCH_CANCELLED_SETTLE_MS).fire, null, "the newer run queued");
  const done = [...cancelledOnly, { ...fresh("build", 7290), status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-04-07T08:00:40Z" }, { ...fresh("smoke", 7291), status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-04-07T08:00:41Z" }];
  const fire = watchVerdict({ ...watch, runningHead: HEAD }, watched(done), now).fire;
  assert.equal(fire?.kind, "passed", "the older event's own cancelled job (nightly) never fails the newer run");
});

test("wait_for_checks ends on a required check cancelled with nothing newer (a timeout or a hand-cancel)", () => {
  const timedOut = [{ ...old("build", 7301), startedAt: "2026-04-07T07:15:00Z" }, { name: "lint", status: "COMPLETED", conclusion: "SUCCESS", databaseId: 7302, startedAt: "2026-04-07T07:15:01Z" }];
  const fire = watchVerdict({ ...watch, runningHead: HEAD }, watched(timedOut), now, now - WATCH_CANCELLED_SETTLE_MS).fire;
  assert.equal(fire?.kind, "cancelled");
  assert.match(fire!.text, /1 check cancelled on 0f1e2d3: build/);
  assert.doesNotMatch(fire!.text, /failed/);
  assert.match(fire!.text, /rerun_checks/);
  assert.equal(fire!.head, HEAD);
});

test("the Pull requests page: never failed; a tracked PR's cancelled required check offers Rerun", () => {
  const pr = parsePrNode(prNode(cancelledOnly), ["alice"], new Set())!;
  assert.equal(pr.checks.failed, 0);
  assert.notEqual(pr.checks.state, "failed");
  assert.deepEqual(pr.checks.failedNames, []);
  assert.deepEqual(factsOf(prNode(cancelledOnly)).checks.map(c => c.state), ["skipped", "skipped", "skipped"]);
  const row = (checks: typeof pr.checks) => ({ pr: { ...pr, checks, canMerge: true }, mine: true, section: "waiting" }) as unknown as Row;
  assert.equal(refuseWhy("rerun_checks", row(pr.checks)), "no failed checks", "the search alone knows no required checks: nothing to offer");
  const tracked = row({ ...pr.checks, cancelledNames: ["build"] });
  assert.equal(refuseWhy("rerun_checks", tracked), null, "the workspace's read named it: Rerun is offered");
  assert.deepEqual(mergeState(tracked), { text: "1 check cancelled", tone: "warning" });
});

test("GitLab: a canceled job is not a failed one; a required one is cancelled, an allowed-to-fail one silent", () => {
  const out = checksOf({ sha: HEAD, head_pipeline: { id: 11, sha: HEAD, status: "canceled" } }, [{ id: 601, name: "build", status: "canceled", allow_failure: false }, { id: 602, name: "perf", status: "canceled", allow_failure: true }]);
  assert.deepEqual(out.failedChecks, []);
  assert.deepEqual(out.otherFailedChecks, []);
  assert.deepEqual(out.cancelledChecks, ["build"]);
  assert.equal(out.checksPending, false);
});

test("a passing status context of the same name never hides a cancelled check run, in either order", () => {
  const status = { __typename: "StatusContext", context: "build", state: "SUCCESS" };
  const run = { __typename: "CheckRun", ...old("build", 7401) };
  for (const nodes of [[status, run], [run, status]]) {
    const node = prNode([]); (node.commits.nodes[0]!.commit.statusCheckRollup.contexts as { nodes: unknown[] }).nodes = nodes;
    assert.deepEqual(parsePr(node, "main", "2026-04-07T08:05:00Z", ["build"]).cancelledChecks, ["build"]);
  }
});

test("Rerun reruns every run checkVerdict calls cancelled, stale included", () => {
  for (const conclusion of ["CANCELLED", "STALE"]) {
    assert.equal(checkVerdict({ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion }), "cancelled");
    assert.ok(RERUN_CONCLUSIONS.has(conclusion.toLowerCase()), conclusion);
  }
});

test("the page keeps a workspace's cancellation only while this read's newest run is still cancelled", async () => {
  const inbox = Object.create(PrInbox.prototype) as { d: unknown; withTrackedChecks: (p: unknown, w: string, k: string) => Promise<{ checks: { cancelledNames?: string[] } }> };
  inbox.d = { trackedChecks: () => ({ head: HEAD, failed: [], cancelled: ["build"] }) };
  const still = parsePrNode(prNode([old("build", 7501), { name: "lint", status: "COMPLETED", conclusion: "SUCCESS", databaseId: 7502 }]), ["alice"], new Set())!;
  assert.deepEqual((await inbox.withTrackedChecks(still, "ws-2", "acme/app#62")).checks.cancelledNames, ["build"]);
  const rerun = parsePrNode(prNode([old("build", 7501), { name: "build", status: "COMPLETED", conclusion: "SUCCESS", databaseId: 7590, startedAt: "2026-04-07T08:10:00Z" }]), ["alice"], new Set())!;
  assert.equal((await inbox.withTrackedChecks(rerun, "ws-2", "acme/app#62")).checks.cancelledNames, undefined, "a rerun that passed since wins over the workspace's older read");
});

test("the page's Rerun sends the cancelled checks it offered, and its indicators say cancelled", () => {
  const pr = parsePrNode(prNode(cancelledOnly), ["alice"], new Set())!;
  const tracked = { ...pr, canMerge: true, checks: { ...pr.checks, cancelledNames: ["build"] } };
  const target = pageRerunTarget("acme/app#62", HEAD, tracked);
  assert.deepEqual([target.failed, target.failedNames], [1, ["build"]]);
  assert.equal(rerunBlock(target), null, "the executor accepts what the row offered");
  assert.deepEqual([checksGlyph(tracked).kind, checksGlyph(tracked).words], ["cancelled", "Check cancelled: build"]);
  assert.equal(checksGlyph(pr).kind, "none", "untracked: the search alone names no required check");
});

// Invariant 1170 (`passed-needs-every-required-check`). A run was cancelled on purpose while the job before the required
// one ran. GitHub then never lists the required check under its name (the gate job reports under its unexpanded
// expression, or not at all), nothing runs, and the wait said "all checks passed" on a head that can't merge.
const gated = (runs: Run[], required = ["gate"]) => parsePr(prNode(runs), "main", "2026-04-07T08:05:00Z", required);
const ok = (name: string, id: number): Run => ({ name, status: "COMPLETED", conclusion: "SUCCESS", databaseId: id, startedAt: "2026-04-07T08:00:05Z" });
const at = (runs: Run[], required?: string[]): WatchedPr => ({ key: "acme/app#62", repo: "acme/app", number: 62, error: null, snapshot: gated(runs, required) });

test("a cancelled job that kept the required check from reporting reads cancelled, never passed", () => {
  const runs = [ok("unit", 7601), old("long round", 7602)];
  const s = gated(runs);
  assert.deepEqual(s.cancelledChecks, ["long round"], "the required gate never reported: the cancel is why");
  assert.equal(s.checksPending, true, "the merge is still blocked");
  assert.equal(checksState(s), "cancelled");
  const seenRunning = { ...watch, runningHead: HEAD };
  assert.equal(watchVerdict(seenRunning, at(runs), now, now - 5_000).fire, null, "the gate may still be listed");
  const fire = watchVerdict(seenRunning, at(runs), now, now - WATCH_CANCELLED_SETTLE_MS).fire;
  assert.equal(fire?.kind, "cancelled");
  assert.match(fire!.text, /1 check cancelled on 0f1e2d3: long round/);
  assert.match(fire!.text, /Required check gate hasn't reported, so GitHub still blocks the merge/);
  assert.equal(gated([...runs, fresh("gate", 7603)]).cancelledChecks, undefined, "the gate is queued: nothing to say yet");
  assert.equal(gated([...runs, ok("gate", 7603)]).cancelledChecks, undefined, "the gate reported: an optional cancel stays silent");
});

test("a required check that hasn't reported is never 'passed', and the gap between two jobs doesn't end the wait", () => {
  const runs = [ok("unit", 7701)];
  const seenRunning = { ...watch, runningHead: HEAD };
  assert.equal(watchVerdict(seenRunning, at(runs), now, now - 5_000).fire, null, "the job before the gate just finished");
  const fire = watchVerdict(seenRunning, at(runs), now, now - WATCH_SETTLE_MS).fire;
  assert.equal(fire?.kind, "unreported");
  assert.match(fire!.text, /: 1 check passed on 0f1e2d3\. Required check gate hasn't reported and nothing is running, so GitHub still blocks the merge\./);
  assert.doesNotMatch(fire!.text, /all checks passed|not passed|failed/);
  assert.equal(watchVerdict(watch, at(runs), now, now - WATCH_SETTLE_MS).fire, null, "nothing seen running here: CI may not have listed its jobs yet");
  assert.equal(watchVerdict(watch, at(runs), now, now - WATCH_CANCELLED_SETTLE_MS).fire?.kind, "unreported");
});

const inRun = (r: Run, run: number, workflow = 31) => ({ ...r, checkSuite: { workflowRun: { databaseId: run, workflow: { databaseId: workflow } } } });

test("a draft's run cancelled by the ready PR's is superseded: a missing label-only check never reads cancelled", () => {
  const required = ["gate", "live"];
  // The draft's jobs have their own names, so no newer check run of the same name supersedes them; the newer run does.
  const readied = [inRun(old("unit (draft)", 7651), 500), inRun(old("gate (draft)", 7652), 500), inRun(ok("unit", 7661), 501), inRun(ok("gate", 7662), 501), inRun(ok("note", 7663), 502, 32)];
  const s = gated(readied, required);
  assert.equal(s.cancelledChecks, undefined);
  assert.deepEqual(s.missingChecks, ["live"]);
  assert.equal(checksState(s), "not-started");
  const fire = watchVerdict({ ...watch, runningHead: HEAD }, at(readied, required), now, now - WATCH_CANCELLED_SETTLE_MS).fire;
  assert.equal(fire?.kind, "unreported");
  assert.match(fire!.text, /: 3 checks passed on 0f1e2d3\. Required check live hasn't reported/);
  // The run itself cancelled, and another workflow's newer run says nothing about it: still cancelled.
  const cancelled = [inRun(ok("unit", 7671), 510), inRun(old("long round", 7672), 510), inRun(old("${{ expression }} || 'gate'", 7673), 510), inRun(ok("live", 7674), 511, 33), inRun(ok("note", 7675), 512, 32)];
  assert.deepEqual(gated(cancelled, required).cancelledChecks, ["long round", "${{ expression }} || 'gate'"]);
  assert.equal(watchVerdict(watch, at(cancelled, required), now, now - WATCH_CANCELLED_SETTLE_MS).fire?.kind, "cancelled");
});

test("over every mix of results, 'passed' means every required check passed or was skipped on this head", () => {
  const RESULTS: (Pick<Run, "status" | "conclusion"> | null)[] = [null, { status: "QUEUED", conclusion: null }, ...["SUCCESS", "SKIPPED", "NEUTRAL", "FAILURE", "CANCELLED", "STALE", "TIMED_OUT"].map(conclusion => ({ status: "COMPLETED", conclusion }))];
  const good = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
  let passed = 0;
  for (const a of RESULTS) for (const b of RESULTS) for (const c of RESULTS) for (const runningHead of [null, HEAD]) {
    const runs = [a, b, c].flatMap((r, i) => r ? [{ name: ["gate", "live", "unit"][i]!, databaseId: 7800 + i, startedAt: null, ...r }] : []);
    const fire = watchVerdict({ ...watch, runningHead }, at(runs, ["gate", "live"]), now, 0).fire;
    if (fire?.kind !== "passed") { assert.doesNotMatch(fire?.text ?? "", /all checks passed/); continue; }
    // "no checks ran" answers with this kind too: it holds to the same rule.
    if (!/no checks ran/.test(fire.text)) passed++;
    for (const r of [a, b]) assert.ok(good.has(r?.conclusion ?? ""), JSON.stringify(runs));
  }
  assert.ok(passed > 0);
});
