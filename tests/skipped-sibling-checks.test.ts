import test from "node:test";
import assert from "node:assert/strict";
import { parsePr } from "../server/github";
import { CheckWatches } from "../server/check-watches";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { testQueue } from "./support/queue";

// The checks notice names every failed job on a head, also when another run of the same workflow skipped a job of the
// same name. Two runs created in the same second hand out job ids in no useful order: the older run's skipped job can
// have the higher id, and finish minutes before the newer run's job fails. That skip is not the newer result.
// The real path, offline: GitHub's check nodes -> parsePr -> CheckWatches -> MessageQueue -> the text the agent gets.
// Every repository, check name, id and time here is invented.

const HEAD = "c0ffee1234567890abcdef1234567890abcdef12";
const KEY = "acme/app#77";
const NOW = Date.parse("2026-04-01T12:10:00Z");
type Job = { name: string; databaseId: number; startedAt: string; completedAt: string; conclusion: string; run: number; workflow: number };
const job = (name: string, databaseId: number, run: number, conclusion: string, startedAt: string, completedAt: string, workflow = 41): Job =>
  ({ name, databaseId, run, conclusion, startedAt: `2026-04-01T${startedAt}Z`, completedAt: `2026-04-01T${completedAt}Z`, workflow });

// Runs 5001 and 5002 of workflow 41, both created at 12:00:00.
const skipped = job("style", 9003, 5001, "SKIPPED", "12:00:01", "12:00:01");
const failed = job("style", 9001, 5002, "FAILURE", "12:00:05", "12:05:58");
const others = [job("unit", 9101, 5101, "FAILURE", "12:00:05", "12:02:00", 42), job("docs", 9201, 5201, "FAILURE", "12:00:05", "12:03:00", 43)];

/** The messages the waiting agent gets for these jobs, in the order GitHub listed them. */
async function notices(t: Parameters<typeof tempDir>[0], jobs: Job[]): Promise<string[]> {
  const page = { pageInfo: { hasNextPage: false }, nodes: [] };
  const snapshot = parsePr({
    number: 77, title: "Add the export button", url: "https://github.com/acme/app/pull/77", state: "OPEN", updatedAt: "2026-04-01T12:06:00Z",
    headRefOid: HEAD, headRefName: "export", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "",
    isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
    reviewRequests: page, latestReviews: page, reviewThreads: page, repository: { nameWithOwner: "acme/app" },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-04-01T12:00:00Z", statusCheckRollup: { contexts: {
      totalCount: jobs.length, pageInfo: { hasNextPage: false },
      nodes: jobs.map(({ run, workflow, ...j }) => ({ __typename: "CheckRun", status: "COMPLETED", ...j, checkSuite: { app: { databaseId: 11 }, workflowRun: { databaseId: run, workflow: { databaseId: workflow } } } })),
    } } } }] },
  }, "main", new Date(NOW).toISOString(), []);
  const workspace = { id: "ws1", mainAgentId: "a1", contributorAgentIds: [], enable_tracking: true, archived: false, enable_auto_sends: false, batches: [],
    prs: [{ key: KEY, repo: "acme/app", number: 77, error: null, snapshot }] };
  const directory = await tempDir(t, "skipped-sibling-");
  const store = trackPersistence(directory, new CheckWatches(directory, {
    snapshot: async () => ({ workspaces: [workspace] }) as never, agent: async () => ({ status: "idle", archived: false, workspaceId: "ws1" }),
    quietSince: () => Date.parse("2026-04-01T11:50:00Z"), now: () => NOW,
  }));
  const { queue, delivered } = await testQueue(directory);
  store.attachQueue(queue); queue.start();
  t.after(() => queue.stop());
  const watch = await store.add({ agentId: "a1", workspaceId: "ws1", prKey: KEY, url: snapshot.url, ms: 3600_000 });
  await store.answered(watch.id, false);
  await store.evaluate();
  await queue.idle();
  return delivered.map(d => d.text);
}
const says = (...names: string[]) => [`Follow-up checks ${KEY}: ${names.length} check${names.length === 1 ? "" : "s"} failed on c0ffee1: ${names.join(", ")}. Details: https://github.com/acme/app/pull/77/checks`];
const PASSED = [`Follow-up checks ${KEY}: all checks passed on c0ffee1.`];
const orders = (a: Job, b: Job) => [["older run listed first", [a, b]], ["newer run listed first", [b, a]]] as const;

for (const [order, pair] of orders(skipped, failed)) {
  test(`a failed job is reported beside a skipped job of the same name and two other failures (${order})`, async t => {
    assert.deepEqual(await notices(t, [...pair, ...others]), says("style", "unit", "docs"));
  });
  test(`a failed job is reported when a skipped job of the same name is the only other check (${order})`, async t => {
    assert.deepEqual(await notices(t, [...pair]), says("style"));
  });
}

// Controls: the same path and the same jobs, one thing changed each time.
test("control: without the skipped job, all three failures are reported", async t => {
  assert.deepEqual(await notices(t, [failed, ...others]), says("style", "unit", "docs"));
  assert.deepEqual(await notices(t, [failed]), says("style"));
});

for (const [order, pair] of orders({ ...skipped, databaseId: failed.databaseId }, { ...failed, databaseId: skipped.databaseId })) {
  test(`control: with the two job ids swapped, the failure is reported (${order})`, async t => {
    assert.deepEqual(await notices(t, [...pair, ...others]), says("style", "unit", "docs"));
    assert.deepEqual(await notices(t, [...pair]), says("style"));
  });
}

for (const [how, run] of [["a re-run of the same workflow run", failed.run], ["a newer run of the same workflow", failed.run + 1]] as const)
  for (const [order, pair] of orders(failed, job("style", 9301, run, "SUCCESS", "12:07:00", "12:08:00"))) {
    test(`control: a later success in ${how} replaces the failure (${order})`, async t => {
      assert.deepEqual(await notices(t, [...pair]), PASSED);
      assert.deepEqual(await notices(t, [...pair, ...others]), says("unit", "docs"));
    });
  }
