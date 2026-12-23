// Invariant merged-stays-merged: a merge Follow-up recorded itself is not a read. The PR says "Merged" at the click, and
// the next read still brings its merge commit, which the deploy check and every after-deploy task wait for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { BrowserBridge } from "../server/browser-bridge";
import { recordSnapshot } from "../server/deployment-anchor";
import { Github } from "../server/github";
import type { GithubApi } from "../server/github-api";
import { PrActions } from "../server/pr-actions";
import { Store } from "../server/store";
import { taskSchedule } from "../shared/task-trigger";
import type { Obligation, Pr } from "../shared/model";
import { pr, workspace } from "./fixtures";

const T0 = Date.parse("2026-03-02T10:00:00Z"), KEY = "acme/app#7", COMMIT = "a".repeat(40);
const task: Obligation = { id: "check", title: "Check the export in production", status: "pending", afterPrs: [KEY], evidence: "", enable_follow_up: true, revision: 0, dependencyStage: "deployed", trigger: { event: "deploy", delayDays: 0 } };
const empty = { pageInfo: { hasNextPage: false }, nodes: [] };

async function shop() {
  const t = { now: T0 }; const forge = { merged: false, lagging: false, reads: 0 };
  const api: GithubApi = checkedApi({
    async graphql(_repo, query) {
      const merged = forge.merged && !forge.lagging, rateLimit = { cost: 1, remaining: 4000, resetAt: "2099-01-01T00:00:00Z", limit: 5000 };
      const state = merged ? "MERGED" : "OPEN", at = merged ? new Date(T0).toISOString() : null;
      if (!query.includes("$owner")) return { data: { rateLimit, r0: { p7: { state } } } };
      forge.reads++; const alias = /(p\d+):pullRequest\(number:7\)/.exec(query)![1]!;
      return { data: { rateLimit, repository: {
        defaultBranchRef: { name: "main", branchProtectionRule: null, rules: empty }, squashMergeAllowed: true, viewerDefaultMergeMethod: "SQUASH",
        [alias]: { number: 7, title: "Tidy the export", url: "https://github.com/acme/app/pull/7", state, updatedAt: "2026-03-01T09:00:00Z", headRefOid: "head-7", headRefName: "tidy", baseRefName: "main",
          isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", isInMergeQueue: false, autoMergeRequest: null, mergeCommit: merged ? { oid: COMMIT } : null, mergedAt: at, closedAt: at,
          author: { login: "alice" }, reviewRequests: empty, latestReviews: empty, reviewThreads: empty, baseRef: { branchProtectionRule: null, rules: empty, associatedPullRequests: { nodes: [] } },
          commits: { nodes: [{ commit: { oid: "head-7", statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: "SUCCESS", count: 1 }], statusContextCountsByState: [], ...empty, nodes: [{ name: "verify", status: "COMPLETED", conclusion: "SUCCESS" }] } } } }] } },
      } } };
    },
    async rest() { return []; },
  });
  // Production serves the merge commit as soon as it is known.
  const deployments = { observe: async (prs: Pr[]) => new Map(prs.filter(p => p.snapshot?.state === "MERGED").map(p => [p.key, { state: p.snapshot!.mergeCommit === COMMIT ? "deployed" : "unknown", environment: "production", commits: [], evidence: "serving", observedAt: new Date(t.now).toISOString() }])) };
  const github = new Github(undefined, undefined, deployments as never, api, () => t.now); github.workflow = async () => "github";
  const root = fileTempDir("follow-merge-commit-"); const store = testStore(Store, root);
  const tracked = () => pr({ key: KEY, repo: "acme/app", number: 7, snapshot: null });
  await store.mutate(s => { s.workspaces.push(...["workspace", "other"].map(id => workspace({ id, prs: [tracked()],
    obligations: [{ ...task, id: `check-${id}` }] }))); });
  /** What a tick (or a Refresh, `fresh`) does with a workspace's PRs. */
  const read = async (id: string, fresh = false) => {
    t.now += 31 * 60_000;
    const prs = (await store.snapshot()).workspaces.find(w => w.id === id)!.prs;
    const seen = await github.observe(prs, { background: true, ...(fresh ? { fresh: new Set(prs.map(p => p.key)) } : {}) });
    await store.mutate(s => { for (const p of s.workspaces.find(w => w.id === id)!.prs) { const got = seen.get(p.key)?.snapshot; if (got) recordSnapshot(p, got, t.now); } });
    return of(id);
  };
  const of = async (id: string) => { const w = (await store.snapshot()).workspaces.find(x => x.id === id)!; return { snapshot: w.prs[0]!.snapshot!, ready: taskSchedule(w.obligations[0]!, w, t.now).ready }; };
  const actions = new PrActions(store, { observe: (prs: Pr[], o?: object) => github.observe(prs, o), merge: async () => { forge.merged = true; }, autoMerge: async () => undefined, retarget: async () => undefined } as never,
    { invalidate() {}, merge: async () => undefined } as never, new BrowserBridge(), () => t.now);
  actions.settle = async () => undefined; actions.savedMethod = () => "squash";
  const merge = async () => { const plan = await actions.prepare("workspace", KEY, "merge"); const out = await actions.confirm(plan.id, "target"); assert.equal(out.state, "submitted", out.result); };
  return { forge, read, of, merge, close: async () => { await actions.close(); await rm(root, { recursive: true, force: true }); } };
}

for (const [where, id] of [["it was clicked in", "workspace"], ["that only tracks the PR", "other"]] as const) for (const fresh of [false, true]) {
  test(`merged-stays-merged: after a merge from Follow-up, ${fresh ? "a Refresh" : "the next read"} brings the merge commit to the workspace ${where}, and its after-deploy task goes`, async () => {
    const f = await shop(); try {
      await f.read("workspace"); await f.read("other");
      assert.equal((await f.of(id)).snapshot.state, "OPEN");
      await f.merge();
      const after = await f.read(id, fresh);
      assert.equal(after.snapshot.state, "MERGED");
      assert.equal(after.snapshot.mergeCommit, COMMIT);
      assert.equal(after.ready, true, "the after-deploy task");
      // Read once, it is final: no later tick or Refresh reads it again.
      const reads = f.forge.reads; await f.read(id); await f.read(id, true);
      assert.equal(f.forge.reads, reads, "final");
    } finally { await f.close(); }
  });
}

test("merged-stays-merged: a read that still says open keeps the PR merged, and the one after it brings the merge commit", async () => {
  const f = await shop(); try {
    await f.read("workspace"); await f.merge();
    f.forge.lagging = true;
    const behind = await f.read("workspace"); assert.equal(behind.snapshot.state, "MERGED"); assert.equal(behind.snapshot.mergeCommit ?? null, null);
    f.forge.lagging = false;
    assert.equal((await f.read("workspace")).snapshot.mergeCommit, COMMIT);
  } finally { await f.close(); }
});
