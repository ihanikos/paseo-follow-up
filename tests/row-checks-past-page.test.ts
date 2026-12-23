import test from "node:test";
import assert from "node:assert/strict";
import { detailsQuery, parsePrNode } from "../server/pr-inbox";
import { sectionOf } from "../shared/pr-inbox";

// Invariant 1215 `a-row-sees-every-check`: a Pull requests row reads 50 checks by name; GitHub's own counts say whether one
// past them failed or still runs. Every repository, name and number here is invented.

type Node = Record<string, unknown>;
const run = (n: number, conclusion: string | null = "SUCCESS", name = `job ${n}`): Node => ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, databaseId: n, startedAt: "2026-03-02T10:00:00Z" });
const page = Array.from({ length: 50 }, (_, i) => run(i + 1));
/** The row of a PR whose rollup holds `nodes` on its first page and `counts` over all its checks. */
const row = (nodes: Node[], runs?: Record<string, number>, statuses: Record<string, number> = {}) => {
  const list = (c: Record<string, number>) => Object.entries(c).map(([state, count]) => ({ state, count }));
  return parsePrNode({
    number: 41, title: "Add the export button", url: "https://github.com/acme/app/pull/41", state: "OPEN", updatedAt: "2026-03-02T10:01:00Z",
    headRefOid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", headRefName: "export", baseRefName: "main", mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", author: { login: "alice" },
    repository: { nameWithOwner: "acme/app", viewerPermission: "WRITE" },
    commits: { nodes: [{ commit: { committedDate: "2026-03-02T10:00:00Z", statusCheckRollup: { contexts: { nodes, ...(runs ? { checkRunCountsByState: list(runs), statusContextCountsByState: list(statuses) } : {}) } } } }] },
  }, ["alice"], new Set())!;
};

test("a check that failed past the first 50 shows on the row, and the PR never reads as ready", () => {
  const r = row(page, { SUCCESS: 60, FAILURE: 2 }, { ERROR: 1 });
  assert.equal(r.checks.state, "failed");
  assert.equal(r.checks.failed, 3);
  assert.deepEqual(r.checks.failedNames, [], "its name isn't in this read");
  assert.notEqual(sectionOf(r, ["alice"], Date.now()), "ready");
  const both = row([...page.slice(1), run(99, "FAILURE", "lint")], { SUCCESS: 60, FAILURE: 2 });
  assert.deepEqual([both.checks.failed, both.checks.failedNames], [2, ["lint"]], "one on the page is counted once");
});

test("a check still running past the first 50 is running, never passed", () => {
  const r = row(page, { SUCCESS: 60, IN_PROGRESS: 1 }, { PENDING: 1 });
  assert.deepEqual([r.checks.state, r.checks.running], ["running", 2]);
  assert.notEqual(sectionOf(r, ["alice"], Date.now()), "ready");
});

test("counts add nothing for what the page holds, for cancelled or skipped checks, or when absent", () => {
  assert.equal(row(page, { SUCCESS: 60, CANCELLED: 3, STALE: 1, SKIPPED: 4, NEUTRAL: 1, FAILURE: 0 }).checks.state, "passed");
  // Invariant 497: a failed run a newer one replaced is on the page, so its count is spoken for.
  assert.equal(row([run(1, "FAILURE", "verify"), run(2, "SUCCESS", "verify")], { SUCCESS: 1, FAILURE: 1 }).checks.state, "passed");
  assert.equal(row(page).checks.state, "passed", "no counts: the page alone decides");
});

test("the counts ride the row's own query", () => {
  assert.match(detailsQuery, /contexts\(first: 50\) \{ checkRunCountsByState\{state count\} statusContextCountsByState\{state count\} nodes/);
});
