import { test } from "node:test";
import { emptyReviewerConfig, reviewerConfig, setReviewerConfig } from "../shared/reviewers";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { BATCH_ACTIONS, FORGE_ACTIONS, buildInbox, refuseWhy, type InboxPr } from "../shared/pr-inbox";
import { UNDO_MS, UNDO_OF, afterWrite, undoToast } from "../shared/pr-undo";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { PrActions } from "../server/pr-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { glabRemoveReviewerArgs } from "../server/gitlab";
import type { Pr, Snapshot } from "../shared/model";
import { NOW, pr } from "./support/inbox-pr";

// Invented data only: people, repositories, numbers and titles are made up.
const ME = ["kai-dev"];

const rowOf = (p: InboxPr) => buildInbox({ prs: [p], logins: ME, now: NOW }).rows.get(`${p.repo}#${p.number}`)!;

test("prs-undo-takes-it-back: every action the page can take back has its inverse; Merge has none, Approve only on GitLab", () => {
  assert.deepEqual(UNDO_OF, { auto_merge: "auto_merge_off", auto_merge_off: "auto_merge", ready: "draft", draft: "ready", add_reviewers: "remove_reviewers", approve: "unapprove", retarget: "unretarget", add_labels: "remove_labels", add_assignees: "remove_assignees" });
  assert.equal(UNDO_OF.merge, undefined);
  // GitHub can't take an approval back: its Approve offers no Undo (invariant 409, tests/pr-review-gitlab.test.ts).
  assert.equal(undoToast("approve", [{ key: "example/app#4101", state: "submitted", result: "ok" }]), null);
  for (const inverse of Object.values(UNDO_OF)) assert.ok(BATCH_ACTIONS.includes(inverse!), `${inverse} is a pr_batch action (agent parity)`);
  assert.equal(UNDO_MS, 8_000);
  // GitLab takes back what it can do; draft and ready aren't built there, so neither is their Undo.
  assert.ok(FORGE_ACTIONS.gitlab.includes("remove_reviewers"));
  for (const [a, inv] of Object.entries(UNDO_OF)) if (FORGE_ACTIONS.gitlab.includes(a as never)) assert.ok(FORGE_ACTIONS.gitlab.includes(inv!), `GitLab's ${a} has its Undo`);
});

test("prs-undo-takes-it-back: one toast per batch, over what changed, naming the PR or the count", () => {
  const ok = (n: number, o: object = {}) => ({ key: `example/app#${n}`, state: "submitted", result: "ok", ...o });
  assert.equal(undoToast("auto_merge", [ok(4101)])!.message, "Auto-merge on for #4101");
  const batch = undoToast("auto_merge", [ok(4101), ok(4102), { key: "example/app#4103", state: "failed", result: "Draft" }])!;
  assert.equal(batch.message, "Auto-merge on for 2 PRs", "a failed one has nothing to take back");
  assert.deepEqual(batch.runs, [{ action: "auto_merge_off", keys: ["example/app#4101", "example/app#4102"] }]);
  assert.equal(undoToast("ready", [ok(4104)])!.message, "#4104 is ready for review");
  assert.deepEqual(undoToast("draft", [ok(4104)])!.runs, [{ action: "ready", keys: ["example/app#4104"] }]);
  assert.equal(undoToast("merge", [ok(4105)]), null, "a merge is final");
  assert.equal(undoToast("approve", [ok(4105)]), null, "an approval can't be taken back");
  assert.equal(undoToast("auto_merge", [{ key: "example/app#4106", state: "uncertain", result: "?" }]), null);
  assert.equal(undoToast("auto_merge", [{ key: "gitlab.example.com/group/app#77", state: "submitted", result: "ok" }])!.message, "Auto-merge on for !77", "GitLab's own sigil");
  assert.equal(undoToast("auto_merge", [{ key: "gitlab.example.com/group/app#77", state: "submitted", result: "ok" }, { key: "gitlab.example.com/group/app#78", state: "submitted", result: "ok" }])!.message, "Auto-merge on for 2 MRs");
});

test("prs-undo-takes-it-back: Add reviewers' Undo takes back exactly who each PR was asked", () => {
  const t = undoToast("add_reviewers", [
    { key: "example/app#4110", state: "submitted", result: "ok", reviewers: ["rin-q", "sol-v"] },
    { key: "example/app#4111", state: "submitted", result: "ok", reviewers: ["sol-v", "rin-q"] },
    { key: "example/web#4112", state: "submitted", result: "ok", reviewers: ["@example/web"] },
    { key: "example/app#4113", state: "submitted", result: "Reviewers already assigned." },
  ])!;
  assert.equal(t.message, "Reviewers asked on 3 PRs", "a PR that asked no one has nothing to take back");
  assert.deepEqual(t.runs, [
    { action: "remove_reviewers", keys: ["example/app#4110", "example/app#4111"], reviewers: ["rin-q", "sol-v"] },
    { action: "remove_reviewers", keys: ["example/web#4112"], reviewers: ["@example/web"] },
  ]);
});

test("prs-undo-takes-it-back: a plan reads the page's own write, so its Undo isn't refused by a read from before", () => {
  const before = pr({ number: 4120, reviewers: [{ login: "ada-r", state: "approved" }] });
  assert.equal(refuseWhy("auto_merge_off", rowOf(before)), "auto-merge is off");
  assert.equal(refuseWhy("auto_merge_off", rowOf(afterWrite(before, "auto_merge"))), null);
  assert.equal(refuseWhy("draft", rowOf(afterWrite(pr({ number: 4121, draft: true }), "ready"))), null);
  const asked = afterWrite(before, "add_reviewers", ["rin-q", "@example/web"]);
  assert.deepEqual(asked.reviewers.map(r => [r.login, r.state]), [["ada-r", "approved"], ["rin-q", "waiting"], ["@example/web", "waiting"]]);
  assert.equal(refuseWhy("remove_reviewers", rowOf(asked)), null);
  const back = afterWrite(asked, "remove_reviewers", ["rin-q", "@example/web", "ada-r"]);
  assert.deepEqual(back.reviewers.map(r => r.login), ["ada-r"], "a review already given is never taken back");
  assert.equal(refuseWhy("remove_reviewers", rowOf(back)), "no review requests");
  assert.equal(refuseWhy("remove_reviewers", rowOf(pr({ number: 4122, author: { login: "rin-q", name: "Rin Quill" }, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }] }))), "someone else's PR");
});

const node = (o: Record<string, unknown> = {}) => ({
  number: 4130, title: "Cache the price list", url: "https://github.com/example/app/pull/4130", state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 8, deletions: 1, changedFiles: 2, baseRefName: "main", headRefName: "feat/cache", headRefOid: "def5678",
  author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
  ...o,
});
function deps(dir: string, acts: unknown[][], asked?: string[]): PrInboxDeps {
  return {
    dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
    // GitHub's search lags: every read still shows the PR as it was before any write.
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node()] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async (...args) => { acts.push(args); return { state: "submitted", result: "ok", ...(args[0] === "add_reviewers" && asked ? { asked } : {}) }; },
  };
}

test("prs-undo-takes-it-back: through follow.pr-batch, Auto-merge then its Undo runs, though GitHub's search still reads it off", async t => {
  const dir = await tempDir(t, "pr-undo-");
  const acts: unknown[][] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps(dir, acts)));
  assert.equal((await inbox.batch("auto_merge", ["example/app#4130"])).results[0]!.state, "submitted");
  assert.equal((await inbox.read({ wait: true, fresh: true })).prs[0]!.autoMerge, false, "the rows stay as read: a row never jumps section under the developer");
  assert.deepEqual((await inbox.plan("auto_merge_off", ["example/app#4130"])).refused, [], "the plan reads the page's own write");
  const undo = await inbox.batch("auto_merge_off", ["example/app#4130"]);
  assert.deepEqual(undo.refused, [], "never refused as 'auto-merge is off'");
  assert.deepEqual(acts.map(a => a[0]), ["auto_merge", "auto_merge_off"]);
  assert.deepEqual((await inbox.plan("auto_merge_off", ["example/app#4130"])).refused, [{ key: "example/app#4130", why: "auto-merge is off" }], "the Undo replaces the write it took back");
  await inbox.close();
});

test("prs-undo-takes-it-back: Add reviewers answers who it asked, and remove_reviewers takes back that list only", async t => {
  const dir = await tempDir(t, "pr-undo-");
  const acts: unknown[][] = [];
  // The row's Add reviewers asks whom the page names (invariant 395): here the repository's saved list.
  const before = reviewerConfig(); t.after(() => setReviewerConfig(before));
  setReviewerConfig({ ...emptyReviewerConfig(), repos: { "example/app": [{ login: "rin-q", name: null }] } });
  const inbox = trackPersistence(dir, new PrInbox(deps(dir, acts, ["rin-q"])));
  const added = await inbox.batch("add_reviewers", ["example/app#4130"]);
  assert.deepEqual(added.results[0]!.reviewers, ["rin-q"]);
  const toast = undoToast("add_reviewers", added.results)!;
  const run = toast.runs[0]!;
  const removed = await inbox.batch(run.action, run.keys, run.reviewers);
  assert.deepEqual(removed.refused, []);
  assert.deepEqual(acts[1]!.slice(0, 1).concat([acts[1]![4]]), ["remove_reviewers", ["rin-q"]]);
  await assert.rejects(inbox.batch("remove_reviewers", ["example/app#4130"]), /takes reviewers/);
  await inbox.close();
});

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ state: "OPEN", draft: false, head: "h1", headBranch: "feat/x", base: "main", complete: true, ...o } as Snapshot);
test("prs-undo-takes-it-back: the write takes back on GitHub with DELETE …/requested_reviewers, and GitLab with --reviewer -login", async () => {
  const removed: string[][] = []; const asked: string[][] = [];
  const github = { observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot: snap(), error: null }])), requestReviewers: async (_p: unknown, l: string[]) => { asked.push(l); }, removeReviewers: async (_p: unknown, l: string[]) => { removed.push(l); } };
  const actions = new PrActions(null as never, github as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never, Date.now, () => [{ login: "rin-q", name: "Rin Quill" }]);
  const p: Pr = { key: "example/app#4140", repo: "example/app", number: 4140, stack: "s", parent: null, disposition: null, snapshot: null, error: null };
  assert.deepEqual((await actions.inboxAct("add_reviewers", [p], {})).asked, ["rin-q"]);
  assert.equal((await actions.inboxAct("remove_reviewers", [p], {}, ["rin-q"])).state, "submitted");
  assert.deepEqual(removed, [["rin-q"]]);
  const src = await readFile(new URL("../server/github.ts", import.meta.url), "utf8");
  assert.match(src, /"DELETE", `repos\/\$\{pr\.repo\}\/pulls\/\$\{pr\.number\}\/requested_reviewers`/);
  assert.deepEqual(glabRemoveReviewerArgs("gitlab.example.com/group/app", 77, ["rin-q"]).slice(-2), ["--reviewer", "-rin-q"]);
});

test("prs-undo-takes-it-back: pr_batch takes every inverse with the same plan → confirm, and remove_reviewers needs its list", () => {
  const tool = RPC_TOOLS.find(t => t.name === "pr_batch")!;
  assert.equal(tool.kind, "planned");
  for (const inv of Object.values(UNDO_OF)) assert.ok(tool.input.safeParse({ action: inv, keys: ["example/app#1"], ...(inv === "auto_merge_off" ? { reason: "The build is red" } : {}), ...(inv === "remove_labels" ? { labels: ["bug"] } : inv?.startsWith("remove_") ? { [inv.slice(7)]: ["rin-q"] } : {}) }).success, inv);
  assert.equal(tool.input.safeParse({ action: "remove_reviewers", keys: ["example/app#1"] }).success, false);
  assert.equal(tool.input.safeParse({ action: "auto_merge_off", keys: ["example/app#1"] }).success, false, "an agent that stops a merge says why");
});

test("prs-undo-takes-it-back: the page shows the toast and drops the pane's separate Back to draft", async () => {
  const src = await readFile(new URL("../client/prs.tsx", import.meta.url), "utf8");
  assert.match(src, /undoFlow\(/, "the toast shows at once (undoFlow over undoToast)");
  assert.match(src, /UNDO_MS/);
  assert.doesNotMatch(src, /Back to draft/);
  assert.match(src, /<ToastHost /, "Paseo's own toast carries no button, so the page mounts Follow-up's");
});
