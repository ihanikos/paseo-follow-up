import test from "node:test";
import assert from "node:assert/strict";
import { parsePr } from "../server/github";
import { watchVerdict, type CheckWatch, type WatchedPr } from "../shared/check-watch";

// A check is its workflow and its job name: two independent GitHub Actions workflows may each have a job named `Test`
// on one commit, and a pass in one says nothing about a failure in the other. A newer run of the same workflow's job
// still replaces the older one (invariant 497). Every repository, check name, id and time here is invented.

const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344";
const ADAPTER = 7001, APP = 7002; // two workflows
type Node = Record<string, unknown>;
const check = (name: string, databaseId: number, conclusion: "SUCCESS" | "FAILURE", workflow: number, run: number, startedAt: string): Node => ({
  __typename: "CheckRun", name, status: "COMPLETED", conclusion, databaseId, startedAt,
  checkSuite: { workflowRun: { databaseId: run, workflow: { databaseId: workflow } } },
});
const failed = check("Test", 101, "FAILURE", ADAPTER, 9001, "2026-05-02T10:00:05Z");
const otherWorkflowPassed = check("Test", 102, "SUCCESS", APP, 9002, "2026-05-02T10:00:10Z");
const sameWorkflowRerunPassed = check("Test", 103, "SUCCESS", ADAPTER, 9003, "2026-05-02T10:05:00Z");
const otherNamePassed = check("Lint", 102, "SUCCESS", APP, 9002, "2026-05-02T10:00:10Z");

function read(nodes: Node[], required: string[]) {
  const snapshot = parsePr({
    number: 314, title: "Tidy the exporter", url: "https://github.com/acme/app/pull/314", state: "OPEN", updatedAt: "2026-05-02T10:06:00Z",
    headRefOid: HEAD, headRefName: "exporter", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "",
    isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
    reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-05-02T10:00:00Z", statusCheckRollup: { contexts: {
      totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes,
    } } } }] },
  }, "main", "2026-05-02T10:10:00Z", required);
  const watch = { id: "w1", agentId: "agent-1", workspaceId: "ws-1", prKey: "acme/app#314", url: "", createdAt: "2026-05-02T10:00:00Z", until: "2026-05-02T11:00:00Z", answering: false, runningHead: HEAD } as CheckWatch;
  const pr: WatchedPr = { key: "acme/app#314", repo: "acme/app", number: 314, error: null, snapshot };
  const fire = watchVerdict(watch, pr, Date.parse("2026-05-02T10:10:00Z")).fire;
  return { failures: [...snapshot.failedChecks, ...snapshot.otherFailedChecks ?? []], verdict: fire?.kind, text: fire?.text };
}

for (const required of [["Test"], []]) for (const [order, flip] of [["failure listed first", false], ["pass listed first", true]] as const) {
  const label = `${required.length ? "required" : "optional"}, ${order}`;
  const both = (a: Node, b: Node) => read(flip ? [b, a] : [a, b], required);

  test(`a failed job stays failed when another workflow's job of the same name passes (${label})`, () => {
    const r = both(failed, otherWorkflowPassed);
    assert.deepEqual({ verdict: r.verdict, failures: r.failures.length }, { verdict: "failed", failures: 1 }, `wait_for_checks said: ${r.text}`);
  });

  test(`control: a newer passing run of the same workflow's job replaces its failure (${label})`, () => {
    const r = both(failed, sameWorkflowRerunPassed);
    assert.deepEqual({ verdict: r.verdict, failures: r.failures.length }, { verdict: "passed", failures: 0 }, r.text);
  });

  test(`control: a failed job stays failed when a job of another name passes (${label})`, () => {
    const r = both(failed, otherNamePassed);
    assert.deepEqual({ verdict: r.verdict, failures: r.failures }, { verdict: "failed", failures: ["Test"] }, r.text);
  });
}
