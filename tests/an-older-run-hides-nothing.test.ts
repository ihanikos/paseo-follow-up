import test from "node:test";
import assert from "node:assert/strict";
import { checkVerdict, latestChecks, type CheckLike } from "../shared/latest-checks";
import { parsePr, Github } from "../server/github";
import { factsOf, parsePrNode } from "../server/pr-inbox";
import { watchVerdict, type CheckWatch } from "../shared/check-watch";
import { checkedApi } from "./support/checked-graphql";

// Invariant 497 (`superseded-runs-never-decide`): which of a check's entries counts when a head has several runs of one
// workflow. GitHub gives job ids out as jobs are created, not run by run: two runs created together mix theirs, and a job
// that waits for another gets its id late. So between two runs the run's own id decides. Everything here is invented.

const HEAD = "b7c1d2e3f405162738495a6b7c8d9e0f12345678", AT = "2026-05-04T09:10:00Z", REPO = "acme/shop";
type Job = CheckLike & { name: string; status: string; conclusion: string | null; databaseId: number };
/** A job of one workflow: its run, its own id, and how it ended (null: queued, with no start time yet). */
const job = (run: number | null, databaseId: number, conclusion: string | null, startedAt: string | null = conclusion ? "2026-05-04T09:01:00Z" : null, name = "types"): Job =>
  ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "QUEUED", conclusion, databaseId, startedAt, checkSuite: { app: { databaseId: 11 }, workflowRun: { databaseId: run, workflow: { databaseId: 63 } } } } as Job);
const mixes = <T>(all: readonly T[]): T[][] => all.length < 2 ? [[...all]] : all.flatMap((x, i) => mixes([...all.slice(0, i), ...all.slice(i + 1)]).map(rest => [x, ...rest]));
/** The one that counts, the same whatever order GitHub lists them in. */
const counts = (...jobs: Job[]) => {
  const said = new Set(mixes(jobs).map(list => { const kept = latestChecks(list); assert.equal(kept.length, 1); return `${kept[0]!.databaseId} ${checkVerdict(kept[0]!)}`; }));
  assert.equal(said.size, 1, `the order of the list decided: ${[...said].join(", ")}`);
  return [...said][0];
};
const node = (runs: Job[]) => {
  const page = { pageInfo: { hasNextPage: false }, nodes: [] };
  return {
    number: 63, title: "Add the gift cards", url: `https://github.com/${REPO}/pull/63`, state: "OPEN", updatedAt: AT, headRefOid: HEAD, headRefName: "gifts", baseRefName: "main",
    isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
    reviewRequests: page, latestReviews: page, reviewThreads: page, repository: { nameWithOwner: REPO },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-05-04T09:00:00Z", statusCheckRollup: { contexts: { totalCount: runs.length, pageInfo: { hasNextPage: false }, nodes: runs } } } }] },
  };
};

test("a job the older run skipped never hides that the newer run failed it: the wait, the rows and the page", () => {
  const older = job(610, 9340, "SKIPPED", "2026-05-04T09:00:02Z"), newer = job(611, 9320, "FAILURE", "2026-05-04T09:00:06Z");
  assert.equal(counts(older, newer), "9320 failed");
  for (const runs of [[older, newer], [newer, older]]) {
    const snapshot = parsePr(node(runs), "main", AT, []);
    assert.deepEqual(snapshot.otherFailedChecks, ["types"]);
    const watch = { id: "w1", agentId: "agent-1", workspaceId: "ws-1", prKey: `${REPO}#63`, url: "", createdAt: AT, until: "2026-05-04T10:00:00Z", answering: false, runningHead: HEAD } as CheckWatch;
    const fire = watchVerdict(watch, { key: `${REPO}#63`, repo: REPO, number: 63, error: null, snapshot }, Date.parse(AT) + 600_000, 0).fire;
    assert.match(fire!.text, /1 check failed on b7c1d2e: types/);
    assert.deepEqual(parsePrNode(node(runs), ["alice"], new Set())!.checks.failedNames, ["types"]);
    assert.deepEqual(factsOf(node(runs)).checks.map(c => [c.name, c.state]), [["types", "failed"]]);
  }
});

test("a newer run's result replaces the older run's, whichever job got its id first", () => {
  assert.equal(counts(job(610, 9320, "FAILURE"), job(611, 9340, "SUCCESS")), "9340 passed");
  assert.equal(counts(job(610, 9340, "FAILURE"), job(611, 9320, "SUCCESS")), "9320 passed", "the older run's late failure is as stale");
  assert.equal(counts(job(610, 9340, "SUCCESS"), job(611, 9320, "FAILURE")), "9320 failed", "and so is its late pass");
  assert.equal(counts(job(610, 9340, "CANCELLED"), job(611, 9320, "FAILURE")), "9320 failed", "a run cancelled by the newer one lists some jobs late");
});

test("Re-run failed jobs keeps the run: its newest try counts", () => {
  assert.equal(counts(job(611, 9320, "FAILURE"), job(611, 9350, "SUCCESS")), "9350 passed");
  assert.equal(counts(job(611, 9320, "FAILURE"), job(611, 9350, null)), "9350 running");
  assert.equal(counts(job(610, 9340, "SKIPPED"), job(611, 9320, "FAILURE"), job(611, 9350, "SUCCESS")), "9350 passed");
});

test("an older run started again after the newer one: the newer run still counts", () => {
  // It replays the older event (its labels, its draft state), so it says nothing about the newer one.
  const again = "2026-05-04T09:08:00Z";
  assert.equal(counts(job(610, 9320, "FAILURE"), job(611, 9330, "SUCCESS"), job(610, 9360, "FAILURE", again)), "9330 passed");
  assert.equal(counts(job(610, 9320, "SUCCESS"), job(611, 9330, "FAILURE"), job(610, 9360, "SUCCESS", again)), "9330 failed");
  assert.equal(counts(job(611, 9330, "SUCCESS"), job(610, 9360, null)), "9330 passed");
});

test("a job the newer run still has queued wins over the older run's finished one", () => {
  assert.equal(counts(job(610, 9320, "FAILURE"), job(611, 9340, null)), "9340 running");
  assert.equal(counts(job(610, 9340, "SUCCESS"), job(611, 9320, null)), "9320 running");
});

test("a newer run that skipped the job, or was cancelled, replaces only what was there before it", () => {
  for (const nothing of ["SKIPPED", "NEUTRAL", "CANCELLED"]) {
    assert.match(counts(job(610, 9320, "FAILURE"), job(611, 9340, nothing))!, /^9340 /, nothing);
    // A label's run skips the job within seconds; the first run's job comes later and fails: that is a real failure.
    assert.equal(counts(job(610, 9340, "FAILURE"), job(611, 9320, nothing)), "9340 failed", nothing);
    assert.equal(counts(job(610, 9340, null), job(611, 9320, nothing)), "9340 running", nothing);
  }
  assert.equal(counts(job(610, 9340, "SKIPPED"), job(611, 9320, "CANCELLED")), "9320 cancelled", "neither says anything: the newer run");
  // Three runs in a ring: each would beat the next when compared in pairs.
  assert.equal(counts(job(610, 9350, "SUCCESS"), job(611, 9330, "FAILURE"), job(612, 9340, "SKIPPED")), "9340 skipped");
});

test("without a run's id everything stays as it was: the entry's own id, then its start, then the list", () => {
  assert.equal(counts(job(null, 9320, "FAILURE"), job(null, 9340, "SKIPPED")), "9340 skipped");
  assert.equal(counts(job(610, 9340, "SKIPPED"), job(null, 9320, "FAILURE")), "9340 skipped", "known for one of them only");
  const status = (state: string, createdAt: string) => ({ __typename: "StatusContext", context: "deploy", state, createdAt });
  assert.deepEqual(latestChecks([status("SUCCESS", "2026-05-04T09:05:00Z"), status("FAILURE", "2026-05-04T09:01:00Z")]).map(s => s.state), ["SUCCESS"]);
  assert.deepEqual(latestChecks([{ id: 9340, name: "types", status: "skipped" }, { id: 9320, name: "types", status: "failed" }]).map(j => j.id), [9340], "GitLab's jobs");
});

test("Rerun failed checks reruns the failure an older run's skipped job had hidden, and reads nothing more for it", async () => {
  const rest = (run: number, id: number, conclusion: string) => ({ id, name: "types", status: "completed", conclusion, started_at: "2026-05-04T09:01:00Z", app: { id: 11, slug: "github-actions" }, details_url: `https://github.com/${REPO}/actions/runs/${run}/job/${id}`, check_suite: { id: run + 7000 } });
  for (const check_runs of mixes([rest(610, 9340, "skipped"), rest(611, 9320, "failure")])) {
    const writes: string[] = [], reads: string[] = [];
    const api = checkedApi({ graphql: async () => ({}), rest: async (_repo: string, path: string) => { reads.push(path); return path.includes("/actions/runs") ? { workflow_runs: [610, 611].map(id => ({ id, check_suite_id: id + 7000, workflow_id: 63 })) } : { check_runs }; } });
    const out = await new Github(async args => { writes.push(args.at(-1)!); return ""; }, undefined, undefined, api as never).rerunFailed({ repo: REPO, number: 63 }, HEAD);
    assert.deepEqual([out.reran, writes, reads.length], [["types"], [`repos/${REPO}/actions/runs/611/rerun-failed-jobs`], 2]);
  }
});
