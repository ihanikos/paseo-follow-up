import test from "node:test";
import assert from "node:assert/strict";
import { parsePr } from "../server/github";
import { factsOf, parsePrNode } from "../server/pr-inbox";
import { checksOf } from "../server/gitlab";
import { watchVerdict, WATCH_CANCELLED_SETTLE_MS, type CheckWatch, type WatchedPr } from "../shared/check-watch";
import { checksState } from "../shared/pr-status";
import { checksGlyph } from "../shared/pr-inbox";

// Invariants 497 and 855 across every surface that says checks failed, in the shape of the 2026-12-15 report: the
// notice said "3 checks failed: build, smoke, nightly" while build and smoke were QUEUED in a newer workflow run and
// nightly (a job only the push event runs) was CANCELLED in the older run the label event's run superseded. Each case
// goes through the same fixtures into: parsePr (the checks notice, wait_for_checks, row chips, repairs), checksState
// (the row's words), parsePrNode and checksGlyph (the Pull requests page's rows and chips), factsOf (its pane) and
// GitLab's checksOf. Every repository, check name, id and time here is invented.

const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344";
const REQUIRED = ["build", "smoke"];
type Node = Record<string, unknown>;
const run = (name: string, id: number | undefined, status: string, conclusion: string | null, startedAt: string | null): Node =>
  ({ __typename: "CheckRun", name, status, conclusion, ...(id === undefined ? {} : { databaseId: id }), startedAt });
const done = (name: string, id: number | undefined, conclusion: string, at = "2026-05-02T10:00:05Z") => run(name, id, "COMPLETED", conclusion, at);
const queued = (name: string, id: number | undefined) => run(name, id, "QUEUED", null, null);
const inProgress = (name: string, id: number | undefined) => run(name, id, "IN_PROGRESS", null, "2026-05-02T10:01:10Z");

function prNode(nodes: Node[]) {
  return {
    number: 314, title: "Tidy the exporter", url: "https://github.com/acme/app/pull/314", state: "OPEN", updatedAt: "2026-05-02T10:02:00Z",
    headRefOid: HEAD, headRefName: "exporter", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "",
    isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
    reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    repository: { nameWithOwner: "acme/app" },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-05-02T10:00:00Z", statusCheckRollup: { contexts: {
      totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes,
    } } } }] },
  };
}
const snap = (nodes: Node[]) => parsePr(prNode(nodes), "main", "2026-05-02T10:10:00Z", REQUIRED);
const watch = { id: "w9", agentId: "agent-9", workspaceId: "ws-9", prKey: "acme/app#314", url: "", createdAt: "2026-05-02T10:00:00Z", until: "2026-05-02T11:00:00Z", answering: false, runningHead: HEAD } as CheckWatch;
const watched = (nodes: Node[]): WatchedPr => ({ key: "acme/app#314", repo: "acme/app", number: 314, error: null, snapshot: snap(nodes) });
const now = Date.parse("2026-05-02T10:10:00Z");
const quiet = now - WATCH_CANCELLED_SETTLE_MS - 1;

/** Every surface on one rollup: none may say failed; the watch keeps waiting (`fire` null) or passes. */
function neverFailed(nodes: Node[], label: string, expect: { running: boolean }) {
  const s = snap(nodes);
  assert.deepEqual(s.failedChecks, [], `${label}: notice / wait_for_checks failed`);
  assert.deepEqual(s.otherFailedChecks, [], `${label}: optional failed`);
  assert.equal(s.cancelledChecks, undefined, `${label}: a superseded cancel says nothing`);
  assert.equal(checksState(s), expect.running ? "running" : "passed", `${label}: row words`);
  const fire = watchVerdict(watch, watched(nodes), now, quiet).fire;
  if (expect.running) assert.equal(fire, null, `${label}: wait_for_checks keeps waiting`);
  else assert.equal(fire?.kind, "passed", `${label}: wait_for_checks passes`);
  const page = parsePrNode(prNode(nodes), ["alice"], new Set())!;
  assert.equal(page.checks.failed, 0, `${label}: page row count`);
  assert.deepEqual(page.checks.failedNames, [], `${label}: page row names`);
  assert.notEqual(checksGlyph(page).kind, "failed", `${label}: page chip`);
  assert.ok(factsOf(prNode(nodes)).checks.every(c => c.state !== "failed"), `${label}: page pane facts`);
}

// The older (push) run: ids 8101-8103. The label event's newer run: ids 8190+, its jobs QUEUED with no start time yet.
for (const older of ["CANCELLED", "FAILURE"]) {
  const oldRun = [done("build", 8101, older), done("smoke", 8102, older), done("nightly", 8103, "CANCELLED")];
  const newRun = [queued("build", 8190), queued("smoke", 8191)];

  test(`the reported shape (older run ${older}): queued newer runs and a push-only cancelled job are never failed`, () => {
    neverFailed([...oldRun, ...newRun], "old first", { running: true });
    neverFailed([...newRun, ...oldRun], "new listed first", { running: true });
  });

  test(`the reported shape (older run ${older}): the newer run passing passes, the push-only cancel stays silent`, () => {
    const passed = [done("build", 8190, "SUCCESS", "2026-05-02T10:03:00Z"), done("smoke", 8191, "SUCCESS", "2026-05-02T10:03:01Z")];
    neverFailed([...oldRun, ...passed], "newer passed", { running: false });
  });

  test(`no ids: start time decides, a queued run (no start yet) beats a finished one (older run ${older})`, () => {
    const strip = (n: Node) => { const { databaseId: _drop, ...rest } = n; return rest; };
    neverFailed([...oldRun.map(strip), ...newRun.map(strip)], "no ids", { running: true });
    neverFailed([...newRun.map(strip), ...oldRun.map(strip)], "no ids, new first", { running: true });
  });

  test(`a newer run in progress beats an older ${older}`, () => {
    neverFailed([...oldRun, inProgress("build", 8190), inProgress("smoke", 8191)], "in progress", { running: true });
  });
}

test("the newest run SKIPPED or NEUTRAL is never failed", () => {
  for (const conclusion of ["SKIPPED", "NEUTRAL"]) {
    const s = snap([done("build", 8101, "FAILURE"), done("build", 8190, conclusion), done("smoke", 8191, "SUCCESS"), done("nightly", 8192, conclusion)]);
    assert.deepEqual([s.failedChecks, s.otherFailedChecks], [[], []], conclusion);
  }
});

test("a status context never stands in for a check run: a passing context beside a superseded failed run", () => {
  const status = { __typename: "StatusContext", context: "build", state: "SUCCESS" };
  neverFailed([done("build", 8101, "FAILURE"), status, queued("build", 8190), done("smoke", 8191, "SUCCESS")], "context + runs", { running: true });
});

test("before the newer run lists its jobs, every cancel is awaited, never failed; only the settle ends it as cancelled", () => {
  const onlyOld = [done("build", 8101, "CANCELLED"), done("smoke", 8102, "CANCELLED"), done("nightly", 8103, "CANCELLED")];
  const s = snap(onlyOld);
  assert.deepEqual([s.failedChecks, s.otherFailedChecks], [[], []]);
  assert.equal(watchVerdict(watch, watched(onlyOld), now, now - 20_000).fire, null, "seconds after the cancel: wait");
  const fire = watchVerdict(watch, watched(onlyOld), now, quiet).fire;
  assert.equal(fire?.kind, "cancelled");
  assert.doesNotMatch(fire!.text, /failed/);
  assert.doesNotMatch(fire!.text, /nightly/, "a non-required cancel is never named");
});

test("a newer run that really fails is still reported, by its own result only", () => {
  const s = snap([done("build", 8101, "SUCCESS"), done("build", 8190, "FAILURE", "2026-05-02T10:03:00Z"), queued("smoke", 8191), done("nightly", 8103, "CANCELLED")]);
  assert.deepEqual(s.failedChecks, ["build"]);
  const fire = watchVerdict(watch, watched([done("build", 8190, "FAILURE"), queued("smoke", 8191), done("nightly", 8103, "CANCELLED")]), now, quiet).fire;
  assert.equal(fire?.kind, "failed");
  assert.match(fire!.text, /1 check failed on a1b2c3d: build\./);
});

test("GitLab: an older failed job beside its running retry, and a canceled push-only job, are never failed", () => {
  const out = checksOf({ sha: HEAD, head_pipeline: { id: 77, sha: HEAD, status: "running" } }, [
    { id: 901, name: "build", status: "failed", allow_failure: false }, { id: 990, name: "build", status: "running", allow_failure: false },
    { id: 902, name: "nightly", status: "canceled", allow_failure: true },
  ]);
  assert.deepEqual([out.failedChecks, out.otherFailedChecks], [[], []]);
  assert.equal(out.checksRunning, true);
});
