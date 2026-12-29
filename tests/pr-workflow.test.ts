import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fsProbe, gitCommonDir, PrWorkflowStore, type Probe } from "../server/pr-workflow";
import { autoMergeArgs, chooseMethod, Github, mergeArgs, retargetArgs } from "../server/github";
import { PrActions } from "../server/pr-actions";
import { BrowserBridge } from "../server/browser-bridge";
import { Store } from "../server/store";
import { inferBaseChains } from "../server/engine";
import { tasksFor } from "../server/tasks";
import { scopes, workflowSummary } from "../server/scopes";
import { needsYou } from "../shared/attention";
import { mergeBlockers } from "../shared/pr-actions";
import { detect, PR_WORKFLOW_LABELS } from "../shared/pr-workflow";
import { applyChange } from "../shared/workflows";
import type { Pr, Snapshot } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";
import * as agentText from "../shared/agent-text.mjs";

process.env.FOLLOW_UP_HOOK_IMPORT = "1";
const hook = agentText;
const mcp = await import("../server/mcp.mjs");
const main = createRequire(import.meta.url)("./graphite-main-text.json") as { hookBatch: string; mcpBatch: string; tools: Record<string, string> };

const GRAPHITE_WORDS = /graphite|\bgt\b|\/fix-pr/i;
const githubFlow = { mode: "github", reviewFix: null };
const repoMerge = { methods: ["squash", "merge"] as ("squash" | "merge" | "rebase")[], preferred: "squash" as const, autoMerge: true, mergeQueue: false };
const ghSnapshot = (patch: Partial<Snapshot> = {}) => snapshot({ prWorkflow: "github", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", repoMerge, ...patch });

// ── Auto-detection ───────────────────────────────────────────────────────────

const probe = (o: { gt: boolean; auth: boolean; init: boolean }): Probe => ({ gtInstalled: async () => o.gt, signedIn: async () => o.auth, initialised: async () => o.init });
async function storeWith(p: Probe, paths: Record<string, string> = { "example/app": "/src/app" }) {
  const dir = fileTempDir("follow-workflow-");
  const store = testStore(PrWorkflowStore, dir, p);
  store.paths = async () => new Map(Object.entries(paths).map(([k, v]) => [k, [v]]));
  return { store, dir, close: () => rm(dir, { recursive: true, force: true }) };
}

for (const location of [".config/graphite/user_config", ".config/graphite/auth", ".graphite_user_config"]) {
  test(`Graphite sign-in: ${location} alone is recognised`, async () => {
    const root = fileTempDir("follow-signin-");
    try {
      await mkdir(join(root, ".config", "graphite"), { recursive: true });
      await writeFile(join(root, location), JSON.stringify({ authToken: "synthetic" }));
      assert.equal(await fsProbe({ HOME: root }).signedIn(), true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("Graphite sign-in: no saved token is absent", async () => {
  const root = fileTempDir("follow-signin-");
  try { assert.equal(await fsProbe({ HOME: root }).signedIn(), false); }
  finally { await rm(root, { recursive: true, force: true }); }
});

for (const [index, invalid] of ["{", "null", "{}", '{"authToken":""}', '{"authToken":42}'].entries()) {
  test(`Graphite sign-in: invalid config case ${index} is absent and allows fallback`, async () => {
    const root = fileTempDir("follow-signin-");
    try {
      await mkdir(join(root, ".config", "graphite"), { recursive: true });
      for (const location of [".config/graphite/user_config", ".config/graphite/auth", ".graphite_user_config"]) {
        await writeFile(join(root, location), invalid);
      }
      const probe = fsProbe({ HOME: root });
      assert.equal(await probe.signedIn(), false);
      await writeFile(join(root, ".graphite_user_config"), JSON.stringify({ authToken: "synthetic" }));
      assert.equal(await probe.signedIn(), true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("Graphite sign-in: XDG_CONFIG_HOME replaces the default config directory", async () => {
  const root = fileTempDir("follow-signin-");
  try {
    await mkdir(join(root, ".config", "graphite"), { recursive: true });
    await writeFile(join(root, ".config", "graphite", "user_config"), JSON.stringify({ authToken: "synthetic" }));
    const probe = fsProbe({ HOME: root, XDG_CONFIG_HOME: join(root, "custom") });
    assert.equal(await probe.signedIn(), false);
    await mkdir(join(root, "custom", "graphite"), { recursive: true });
    for (const location of ["user_config", "auth"]) {
      await writeFile(join(root, "custom", "graphite", location), JSON.stringify({ authToken: "synthetic" }));
      assert.equal(await probe.signedIn(), true);
      await rm(join(root, "custom", "graphite", location));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("auto: gt missing, sign-in missing or repo not initialised all resolve to GitHub; all present resolves to Graphite", async () => {
  const cases: [Parameters<typeof probe>[0], "graphite" | "github"][] = [
    [{ gt: false, auth: true, init: true }, "github"],
    [{ gt: true, auth: false, init: true }, "github"],
    [{ gt: true, auth: true, init: false }, "github"],
    [{ gt: true, auth: true, init: true }, "graphite"],
  ];
  for (const [o, expected] of cases) {
    const f = await storeWith(probe(o));
    try {
      assert.equal(await f.store.workflow("example/app"), expected, JSON.stringify(o));
      const view = await f.store.view(["example/app"]);
      assert.equal(view.repos[0].detected, expected);
      assert.equal(view.repos[0].effective, expected);
      assert.equal(view.gt.installed, o.gt);
      // GitHub rows lead with GitHub; Graphite is named at most once, as what isn't set up.
      if (expected === "github") { assert.match(view.repos[0].reason, /^(Using GitHub\. Graphite isn’t set up on this machine\.|Using GitHub\. This repository isn’t set up for Graphite\.)$/); assert.doesNotMatch(view.repos[0].reason, /\bgt\b|\/fix-pr/); }
    } finally { await f.close(); }
  }
  // No local checkout to look at: GitHub, not an error.
  const f = await storeWith(probe({ gt: true, auth: true, init: true }), {});
  try { assert.equal(await f.store.workflow("example/app"), "github"); } finally { await f.close(); }
});

test("detection runs gt never and caches: one probe per repository until Check again", async () => {
  let calls = 0;
  const counting: Probe = { gtInstalled: async () => { calls++; return true; }, signedIn: async () => true, initialised: async () => { calls++; return true; } };
  const f = await storeWith(counting);
  try {
    for (let i = 0; i < 5; i++) await f.store.workflow("example/app");
    assert.equal(calls, 2);
    await f.store.view(["example/app"], true);
    assert.equal(calls, 4);
  } finally { await f.close(); }
});

test("a Graphite setup (fakes): gt on PATH, Graphite sign-in, a gt-initialised repo opened from a worktree resolves to Graphite", async () => {
  const root = fileTempDir("follow-tom-");
  try {
    const bin = join(root, "bin"); await mkdir(bin);
    await writeFile(join(bin, "gt"), "#!/bin/sh\nexit 99\n"); await chmod(join(bin, "gt"), 0o755);
    await mkdir(join(root, "config", "graphite"), { recursive: true });
    await writeFile(join(root, "config", "graphite", "user_config"), JSON.stringify({ authToken: "synthetic" }));
    // The main checkout has gt's repo config; Paseo's project may point at a worktree whose .git is a file.
    const repo = join(root, "parcel-tracker"); await mkdir(join(repo, ".git", "worktrees", "wt"), { recursive: true });
    await writeFile(join(repo, ".git", ".graphite_repo_config"), JSON.stringify({ trunk: "main" }));
    await writeFile(join(repo, ".git", "worktrees", "wt", "commondir"), "../..\n");
    const worktree = join(root, "wt"); await mkdir(worktree);
    await writeFile(join(worktree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "wt")}\n`);
    assert.equal(await gitCommonDir(worktree), join(repo, ".git"));
    const plain = join(root, "plain"); await mkdir(join(plain, ".git"), { recursive: true });

    const environment = { PATH: `/nonexistent:${bin}`, XDG_CONFIG_HOME: join(root, "config"), HOME: root };
    const store = testStore(PrWorkflowStore, join(root, "data"), fsProbe(environment));
    store.paths = async () => new Map([["acme/parcel-tracker", [worktree]], ["tomgrin10/plain", [plain]]]);
    assert.equal(await store.workflow("acme/parcel-tracker"), "graphite");
    assert.equal((await store.view(["acme/parcel-tracker"], true)).gt.signedIn, true);
    assert.equal(await store.workflow("tomgrin10/plain"), "github");
    // Same machine without gt on PATH: everything is GitHub.
    const bare = testStore(PrWorkflowStore, join(root, "data2"), fsProbe({ ...environment, PATH: "/nonexistent" }));
    bare.paths = store.paths;
    assert.equal(await bare.workflow("acme/parcel-tracker"), "github");
    // No checkout registered as a Paseo project: a tracked workspace's working directory for that repository is
    // looked at next. The project's plain checkout comes first, the workspace's gt-initialised worktree still wins.
    const fallback = testStore(PrWorkflowStore, join(root, "data3"), fsProbe(environment));
    fallback.paths = async () => new Map([["tomgrin10/transcripts", [plain, worktree]], ["tomgrin10/none", []]]);
    assert.equal(await fallback.workflow("tomgrin10/transcripts"), "graphite");
    const view = await fallback.view(["tomgrin10/transcripts", "tomgrin10/none"]);
    assert.equal(view.repos.find(r => r.repo === "tomgrin10/transcripts")?.path, worktree);
    assert.match(view.repos.find(r => r.repo === "tomgrin10/none")!.reason, /No local checkout/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("overrides win over auto, and an unreadable file means the defaults", async () => {
  const f = await storeWith(probe({ gt: false, auth: false, init: false }));
  try {
    await f.store.mutate(c => applyChange(c, { repo: "example/app", setting: "graphite" }));
    assert.equal(await f.store.workflow("Example/App"), "graphite");
    await f.store.mutate(c => { applyChange(c, { default: "graphite" }); applyChange(c, { repo: "example/app", workflow: null }); });
    assert.equal(await f.store.workflow("example/app"), "graphite");
    await f.store.flush(); // Land the queued save before deliberately corrupting its file.
    await writeFile(join(f.dir, "pr-workflow.json"), "{not json");
    const fresh = testStore(PrWorkflowStore, f.dir, probe({ gt: false, auth: false, init: false }));
    assert.equal((await fresh.read()).workflows[0].ship, "auto");
  } finally { await f.close(); }
});

test("review-fix seed: an install with a /fix-pr command keeps it, a fresh one gets the built-in steps, once", async () => {
  const seeded = await storeWith(probe({ gt: true, auth: true, init: true }));
  const fresh = await storeWith(probe({ gt: false, auth: false, init: false }));
  try {
    // Every workflow on the built-in steps takes the command.
    assert.deepEqual((await seeded.store.migrate(async () => true)).workflows.map(w => w.reviewFix), [{ kind: "command", command: "/fix-pr" }, { kind: "command", command: "/fix-pr" }]);
    assert.deepEqual((await fresh.store.migrate(async () => false)).workflows[0].reviewFix, { kind: "builtin" });
    // Runs once: the developer's later choice is never overwritten.
    await seeded.store.mutate(c => { c.workflows[0].reviewFix = { kind: "builtin" }; });
    assert.deepEqual((await seeded.store.migrate(async () => true)).workflows[0].reviewFix, { kind: "builtin" });
    await seeded.store.flush(); assert.equal(JSON.parse(await readFile(join(seeded.dir, "pr-workflow.json"), "utf8")).workflows[0].reviewFix.kind, "builtin");
  } finally { await seeded.close(); await fresh.close(); }
});

test("labels: the GitHub option never mentions Graphite", () => {
  assert.doesNotMatch(PR_WORKFLOW_LABELS.github.hint + PR_WORKFLOW_LABELS.github.label, GRAPHITE_WORDS);
  assert.equal(detect({ gtInstalled: false, signedIn: false, path: null, initialised: false }).workflow, "github");
});

// ── Readiness ─────────────────────────────────────────────────────────────────

test("GitHub mode: Merge is offered when GitHub says it's mergeable, with no Graphite blocker", () => {
  const ready = pr({ snapshot: ghSnapshot({ graphiteMergeStatus: null }) });
  assert.deepEqual(mergeBlockers(ready), []);
  const w = workspace({ prs: [ready] });
  assert.ok(needsYou(w).some(i => i.kind === "merge"));
  // No required review: GitHub reports no decision, and that's mergeable too.
  assert.deepEqual(mergeBlockers(pr({ snapshot: ghSnapshot({ reviewDecision: "" }) })), []);
  // Graphite mode, same PR: still waits for Graphite, as before.
  const graphite = pr({ snapshot: snapshot({ reviewDecision: "APPROVED", graphiteMergeStatus: null }) });
  assert.ok(mergeBlockers(graphite).some(b => /Graphite/.test(b)));
  assert.ok(!needsYou(workspace({ prs: [graphite] })).some(i => i.kind === "merge"));
});

test("GitHub mode: blockers name GitHub's cause and fix, never Graphite", () => {
  const cases: [Partial<Snapshot>, RegExp][] = [
    [{ mergeStateStatus: "BEHIND" }, /out-of-date branch \(update it from its base\)/],
    [{ mergeStateStatus: "BLOCKED", threads: [{ id: "t", updatedAt: "x" }] }, /1 unresolved review thread/],
    [{ mergeStateStatus: "BLOCKED" }, /branch protection rule or ruleset/],
    [{ mergeStateStatus: "UNKNOWN" }, /mergeability check/],
    [{ reviewDecision: "CHANGES_REQUESTED", mergeStateStatus: "BLOCKED" }, /Requested changes/],
    [{ inMergeQueue: true }, /merge queue/],
  ];
  for (const [patch, expected] of cases) {
    const blockers = mergeBlockers(pr({ snapshot: ghSnapshot(patch) }));
    assert.match(blockers.join(" · "), expected, JSON.stringify(patch));
    assert.doesNotMatch(blockers.join(" "), GRAPHITE_WORDS);
  }
  assert.deepEqual(mergeBlockers(pr({ snapshot: ghSnapshot({ mergeStateStatus: "UNSTABLE" }) })), [], "optional checks failing still merges");
});

test("GitHub mode: the sheet's Merge and Needs you agree; a draft, conflicted or red PR is never offered Merge", async () => {
  const { mergeReady } = await import("../shared/attention");
  for (const patch of [{ draft: true, mergeStateStatus: "DRAFT" }, { conflict: true, mergeStateStatus: "DIRTY" }, { failedChecks: ["ci"], mergeStateStatus: "BLOCKED" }, { checksPending: true, mergeStateStatus: "BLOCKED" }, { mergeStateStatus: "BEHIND" }] as Partial<Snapshot>[]) {
    const p = pr({ snapshot: ghSnapshot(patch) });
    const w = workspace({ prs: [p] });
    assert.equal(mergeReady(p, w), false, JSON.stringify(patch));
    assert.ok(!needsYou(w).some(i => i.kind === "merge"), JSON.stringify(patch));
  }
  const ready = pr({ snapshot: ghSnapshot() });
  assert.equal(mergeReady(ready, workspace({ prs: [ready] })), true);
});

test("GitHub mode: the timeline says Auto-merge, not Merge when ready", async () => {
  const { activity } = await import("../shared/activity");
  const action = (key: string) => ({ id: `a-${key}`, kind: "enable_mwr" as const, prs: [key], heads: {}, createdAt: "2026-01-01T00:00:00Z", state: "submitted" as const, result: "" });
  const gh = pr({ snapshot: ghSnapshot() });
  const rows = activity(workspace({ prs: [gh], prActions: [action(gh.key)] })).map(r => r.text).join(" ");
  assert.match(rows, /Auto-merge on for/);
  assert.doesNotMatch(rows, GRAPHITE_WORDS);
  assert.doesNotMatch(rows, /Merge when ready/);
  const graphite = pr({ snapshot: snapshot() });
  assert.match(activity(workspace({ prs: [graphite], prActions: [action(graphite.key)] })).map(r => r.text).join(" "), /Merge when ready on for/);
});

// ── gh arguments ──────────────────────────────────────────────────────────────

test("gh pr merge arguments per merge method, plus --auto and --disable-auto", () => {
  for (const method of ["squash", "merge", "rebase"] as const) assert.deepEqual(mergeArgs(7, { method, head: "abc" }), ["pr", "merge", "7", `--${method}`, "--match-head-commit", "abc"]);
  assert.deepEqual(mergeArgs(7, { method: "squash", head: "abc", mergeQueue: true }), ["pr", "merge", "7", "--match-head-commit", "abc"]);
  assert.deepEqual(autoMergeArgs(7, { enable: true, method: "rebase", head: "abc" }), ["pr", "merge", "7", "--auto", "--rebase", "--match-head-commit", "abc"]);
  assert.deepEqual(autoMergeArgs(7, { enable: false }), ["pr", "merge", "7", "--disable-auto"]);
  assert.deepEqual(retargetArgs(8, "main"), ["pr", "edit", "8", "--base", "main"]);
  // The saved method only when GitHub still allows it; otherwise GitHub's preferred.
  assert.equal(chooseMethod(repoMerge, "merge"), "merge");
  assert.equal(chooseMethod(repoMerge, "rebase"), "squash");
  assert.equal(chooseMethod({ methods: ["rebase"], preferred: null }, null), "rebase");
});

// ── Stacks, merge and auto-merge through GitHub ───────────────────────────────

test("stacks come from base-branch chains, never overriding a registered parent", () => {
  const bottom = pr({ snapshot: ghSnapshot({ headBranch: "feat-a", base: "main" }) });
  const top = pr({ key: "example/app#2", number: 2, snapshot: ghSnapshot({ headBranch: "feat-b", base: "feat-a" }) });
  const unrelated = pr({ key: "example/app#3", number: 3, snapshot: ghSnapshot({ headBranch: "feat-c", base: "release" }) });
  const w = workspace({ prs: [bottom, top, unrelated] });
  inferBaseChains(w);
  assert.equal(w.prs[1].parent, bottom.key);
  assert.equal(w.prs[2].parent, null);
  // Graphite PRs keep what the agent registered.
  const g = workspace({ prs: [pr({ snapshot: snapshot({ headBranch: "a" }) }), pr({ key: "example/app#2", number: 2, snapshot: snapshot({ headBranch: "b", base: "a" }) })] });
  inferBaseChains(g); assert.equal(g.prs[1].parent, null);
});

async function githubFixture(o: { refuseFirstChildMerge?: boolean; land?: { base: string; baseIsPr?: boolean }; topRepo?: string } = {}) {
  const root = fileTempDir("follow-gh-actions-"); const store = testStore(Store, root);
  const bottom = pr({ snapshot: ghSnapshot({ headBranch: "feat-a", head: "a1", ...(o.land ? { base: o.land.base, ...(o.land.baseIsPr !== undefined ? { baseIsPr: o.land.baseIsPr } : {}) } : {}) }) });
  const topRepo = o.topRepo ?? "example/app";
  const top = pr({ key: `${topRepo}#2`, repo: topRepo, number: 2, parent: bottom.key, snapshot: ghSnapshot({ headBranch: "feat-b", base: "feat-a", head: "b1" }) });
  await store.mutate(s => s.workspaces.push(workspace({ prs: [top, bottom] })));
  let observed: Pr[] = [top, bottom];
  // Reads in order, one list per observe call, the last one repeating (then `observed`).
  let reads: Pr[][] = [];
  const calls: string[] = []; const graphiteCalls: string[] = [];
  let refuseFirstChildMerge = o.refuseFirstChildMerge ?? true;
  const github = {
    observe: async () => { const now = reads.length > 1 ? reads.shift()! : reads[0] ?? observed; return new Map(now.map(p => [p.key, { snapshot: p.snapshot, error: p.error }])); },
    merge: async (p: Pick<Pr, "number">, o: { method: string | null; head: string }) => {
      if (p.number === 2 && refuseFirstChildMerge) { refuseFirstChildMerge = false; const { GithubWriteError } = await import("../server/github"); throw new GithubWriteError("GitHub refused it: not mergeable yet", false); }
      calls.push(`merge #${p.number} ${o.method} ${o.head}`);
    },
    autoMerge: async (p: Pick<Pr, "number">, o: { enable: boolean }) => { calls.push(`auto ${o.enable ? "on" : "off"} #${p.number}`); },
    retarget: async (p: Pick<Pr, "number">, base: string) => { calls.push(`retarget #${p.number} ${base}`); },
  };
  const actions = new PrActions(store, github, { invalidate() {}, merge: async () => { graphiteCalls.push("merge"); } }, new BrowserBridge());
  actions.settle = async () => undefined;
  actions.savedMethod = () => "merge";
  return { store, actions, calls, graphiteCalls, bottom, top, observe: (prs: Pr[]) => { observed = prs; }, reads: (list: Pr[][]) => { reads = list; }, close: async () => { await actions.close(); await rm(root, { recursive: true, force: true }); } };
}

// Invariant 419 a-stack-lands-on-its-base: the default branch is one landing branch, not the only one. A stack into a
// long-lived branch no open PR owns (an integration branch such as `stage`) merges, and its child moves to that branch.
test("419: a stack into an integration branch merges, and the child is retargeted to that branch, not the default one", async () => {
  const f = await githubFixture({ land: { base: "stage", baseIsPr: false } }); try {
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    assert.ok(plan.prs.every(p => !p.blockers.length), JSON.stringify(plan.prs));
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(f.calls, ["merge #1 merge a1", "retarget #2 stage", "merge #2 merge b1"]);
    assert.match(reply.result, /Retargeted #2 to stage/);
  } finally { await f.close(); }
});

test("419: a bottom PR on another PR's branch, or on a base not read yet, still asks for a refresh", async () => {
  for (const land of [{ base: "feat-0", baseIsPr: true }, { base: "stage" }]) {
    const f = await githubFixture({ land }); try {
      const plan = await f.actions.prepare("workspace", f.top.key, "merge");
      assert.deepEqual(plan.prs[0].blockers, ["Refresh the stack's parent relationships"], JSON.stringify(land));
    } finally { await f.close(); }
  }
});

const mergedCopy = (p: Pr, patch: Partial<Snapshot> = {}): Pr => ({ ...p, snapshot: { ...p.snapshot!, state: "MERGED", mergedAt: "2026-01-01T00:00:00.000Z", ...patch } });
const onBase = (p: Pr, base: string, patch: Partial<Snapshot> = {}): Pr => ({ ...p, snapshot: { ...p.snapshot!, base, ...patch } });

test("419: after a parent merged, its child lands where the parent landed, never on the parent's old branch", async () => {
  // #1 (feat-a into main or stage) merged; retargeting #2 failed, so #2 still targets feat-a. feat-a stays, and no open
  // PR owns it now, so a read says baseIsPr false. Merging #2 must not land it on feat-a.
  for (const land of [{ base: "main" }, { base: "stage", baseIsPr: false }]) {
    const f = await githubFixture({ land }); try {
      const stale = [onBase(f.top, "feat-a", { baseIsPr: false }), mergedCopy(f.bottom)];
      f.observe(stale); await f.store.mutate(s => { s.workspaces[0].prs = stale; });
      const plan = await f.actions.prepare("workspace", f.top.key, "merge");
      assert.deepEqual(plan.prs.map(p => [p.number, p.blockers]), [[2, ["Refresh the stack's parent relationships"]]], JSON.stringify(land));
      // Retargeted to where #1 landed, #2 merges there.
      const moved = [onBase(f.top, land.base, land.baseIsPr === false ? { baseIsPr: false } : {}), mergedCopy(f.bottom)];
      f.observe(moved); await f.store.mutate(s => { s.workspaces[0].prs = moved; });
      const ok = await f.actions.prepare("workspace", f.top.key, "merge");
      assert.deepEqual(ok.prs.map(p => [p.number, p.blockers]), [[2, []]], JSON.stringify(land));
    } finally { await f.close(); }
  }
});

test("419: a confirm acts on the landing branch readiness checked; a landing branch that changed between reads refuses", async () => {
  // Planned while the base wasn't known; by the readiness read GitHub said `stage` belongs to no PR. The confirm's
  // first read still had it unknown, which once sent the child to main, a branch nobody checked.
  const f = await githubFixture({ land: { base: "stage" }, refuseFirstChildMerge: false }); try {
    const known = [f.top, onBase(f.bottom, "stage", { baseIsPr: false })];
    f.reads([[f.top, f.bottom], [f.top, f.bottom], known]);
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    await assert.rejects(f.actions.confirm(plan.id, "downstack"), /changed/);
    assert.deepEqual(f.calls, [], "nothing merged or retargeted");
  } finally { await f.close(); }
});

test("419: the restack after a stack merge names the branch the stack landed on, not a merged parent's branch", () => {
  for (const landing of ["main", "stage"]) {
    const a = pr({ key: "example/app#1", number: 1, snapshot: ghSnapshot({ state: "MERGED", headBranch: "feat-a", base: landing, ...(landing === "stage" ? { baseIsPr: false } : {}) }) });
    // #2 was retargeted to the landing branch and merged, but its merged copy keeps base feat-a (merged PRs aren't re-read).
    const b = pr({ key: "example/app#2", number: 2, parent: a.key, snapshot: ghSnapshot({ state: "MERGED", headBranch: "feat-b", base: "feat-a", baseIsPr: false }) });
    const c = pr({ key: "example/app#3", number: 3, parent: b.key, snapshot: ghSnapshot({ headBranch: "feat-c", base: "feat-b", head: "c1" }) });
    const restack = tasksFor(workspace({ prs: [a, b, c] }), Date.now(), { reviewFix: () => null }).find(t => t.kind === "restack");
    assert.match(restack!.title, new RegExp(`^Restack example/app#3 onto ${landing} after example/app#2 merged.*, and use pr_batch retarget if GitHub didn't retarget it$`), restack!.title);
  }
});

// Invariant 418 one-pr-whatever-the-case: a child registered as Example/App#2 on parent example/app#1 is one stack.
test("418: a stack whose PRs write their repository in two cases merges as one stack", async () => {
  const f = await githubFixture({ topRepo: "Example/App", refuseFirstChildMerge: false }); try {
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    assert.deepEqual(plan.prs.map(p => [p.number, p.blockers]), [[1, []], [2, []]]);
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(f.calls, ["merge #1 merge a1", "retarget #2 main", "merge #2 merge b1"]);
    const { downstackScan } = await import("../shared/pr-actions");
    assert.equal(downstackScan([f.top, f.bottom], () => true)(f.top.key), null, "the scan reads the same stack");
  } finally { await f.close(); }
});

test("GitHub mode: downstack merge goes in order, retargets the child after its parent merges, and never calls Graphite", async () => {
  const f = await githubFixture(); try {
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    assert.deepEqual(plan.prs.map(p => p.number), [1, 2]);
    assert.ok(plan.prs.every(p => !p.blockers.length), JSON.stringify(plan.prs));
    const before = (await f.store.snapshot()).workspaces[0];
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "submitted", reply.result);
    assert.equal(reply.merge, "merged", "gh merged both: the button and toast may say Merged (mergeWords)");
    // a-merge-outcome-reads-the-same-everywhere: every surface agrees with "Merged" before the next PR read.
    const { headline, needsYou } = await import("../shared/attention");
    const { activity } = await import("../shared/activity");
    const { stackBar } = await import("../shared/attention");
    const after = (await f.store.snapshot()).workspaces[0];
    assert.ok(Date.parse(after.updatedAt) > Date.parse(before.updatedAt), "the workspace is newer, so a client's fresh read wins over its live copy (useWorkspace)");
    assert.deepEqual(after.prs.map(p => p.snapshot?.state), ["MERGED", "MERGED"], "the rows say merged");
    assert.deepEqual([stackBar(after).merged, stackBar(after).total], [2, 2], "the progress bar is full");
    assert.ok(headline(after).some(h => h.text === "All 2 PRs merged"), JSON.stringify(headline(after)));
    assert.ok(!needsYou(after).some(i => i.kind === "merge"), "no Merge row left");
    assert.deepEqual(activity(after).filter(r => /merged|Merge/.test(r.text)).map(r => r.text).sort(), ["#1 merged", "#2 merged"], "Activity says it once per PR, never 'requested'");
    assert.deepEqual(f.calls, ["merge #1 merge a1", "retarget #2 main", "merge #2 merge b1"]);
    assert.deepEqual(f.graphiteCalls, []);
    assert.doesNotMatch(reply.result, GRAPHITE_WORDS);
  } finally { await f.close(); }
});

test("GitHub mode: a merge click drops the queued repair for the PR it merged in the same write (Tasks and Needs you agree)", async () => {
  const f = await githubFixture({ refuseFirstChildMerge: false }); try {
    const { Engine } = await import("../server/engine");
    const engine = new Engine(f.store, { observe: async () => new Map() }, {} as never);
    f.actions.settleTasks = w => engine.settleTasks(w);
    // #1 merged and GitHub retargeted #2 onto main, but a read in between queued "Restack #2 after #1 merged" (the
    // stack's merges land seconds apart). Then the developer merges #2.
    const merged = { ...f.bottom, snapshot: { ...f.bottom.snapshot!, state: "MERGED" as const, mergedAt: "2026-01-01T00:00:00.000Z" } };
    const top = { ...f.top, snapshot: { ...f.top.snapshot!, base: "main" } };
    f.observe([top, merged]);
    await f.store.mutate(s => { const w = s.workspaces[0]; w.prs = [top, merged]; engine.settleTasks(w); });
    const queued = (await f.store.snapshot()).workspaces[0].batches.filter(b => b.state === "pending");
    assert.deepEqual(queued.flatMap(b => b.tasks.map(t => t.kind)), ["restack"], "precondition: the restack is queued");
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    const reply = await f.actions.confirm(plan.id, "target");
    assert.equal(reply.merge, "merged", reply.result);
    const after = (await f.store.snapshot()).workspaces[0];
    assert.deepEqual(after.prs.map(p => p.snapshot?.state), ["MERGED", "MERGED"]);
    // Only the Done check is left: every PR merged, so no repair is queued (Tasks, Needs you "task ready").
    assert.deepEqual(after.batches.filter(b => b.state === "pending").flatMap(b => b.tasks.map(t => t.kind)), ["completion"]);
    assert.doesNotMatch(after.nextMessage ?? "", /Restack/);
  } finally { await f.close(); }
});

test("GitHub mode: after a merge click Home and the pill read the merged copy too (the shared live store), Needs you 0", { timeout: 60_000 }, async () => {
  const { bundleStores, fakeHost, settle } = await import("./client-stores");
  const stores = await bundleStores();
  const host = fakeHost(true);
  const live = stores.createLiveStore(host.client as never);
  const f = await githubFixture({ refuseFirstChildMerge: false }); try {
    await settle();
    // Home and the pill read the live store, fed by the workspaces feed: the copy from before the click.
    const before = (await f.store.snapshot()).workspaces[0];
    host.push("follow.workspaces-feed", { revision: 1, full: true, workspaces: [before], removed: [], error: null });
    await settle();
    const held = () => live.get(before.id) as typeof before;
    assert.ok(needsYou(held()).some(i => i.kind === "merge"), "precondition: Home lists the merge");
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    assert.equal((await f.actions.confirm(plan.id, "downstack")).merge, "merged");
    // The merge button's fresh read (readWorkspace, before its toast) reaches every live store.
    const after = (await f.store.snapshot()).workspaces[0];
    stores.acceptWorkspace(after);
    assert.deepEqual(held().prs.map(p => p.snapshot?.state), ["MERGED", "MERGED"], "Home's rows say merged");
    assert.equal(needsYou(held()).length, 0, `Home's and the pill's Needs you is empty: ${JSON.stringify(needsYou(held()))}`);
    // A late diff carrying the older copy never undoes it.
    host.push("follow.workspaces-feed", { revision: 2, full: false, workspaces: [before], removed: [], error: null });
    await settle();
    assert.equal(needsYou(held()).length, 0, "an older copy from a late diff is ignored");
    const button = await readFile(new URL("../client/merge-button.tsx", import.meta.url), "utf8");
    assert.match(button, /queryFn: \(\) => readWorkspace\(read, w\.id\)/, "the merge's read goes through readWorkspace");
    assert.match(button, /await refresh\(\);\n\s*const said = mergeWords/, "and finishes before the toast");
  } finally { live.stop(); await f.close(); }
});

test("the server wires the merge write to the engine's task settle", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(source, /actions\.settleTasks = w => engine\.settleTasks\(w\);/);
});

test("GitHub mode: When ready is GitHub auto-merge, hidden with a reason when the repository doesn't allow it", async () => {
  const f = await githubFixture(); try {
    const status = await f.actions.status("workspace", f.bottom.key);
    assert.equal(status.browser.ready, true);
    assert.equal(status.pr?.mergeWhenReady, false);
    const on = await f.actions.prepare("workspace", f.bottom.key, "enable_mwr");
    assert.equal((await f.actions.confirm(on.id, "target")).state, "submitted");
    const off = await f.actions.prepare("workspace", f.top.key, "disable_mwr");
    await f.actions.confirm(off.id, "downstack");
    assert.deepEqual(f.calls, ["auto on #1", "auto off #1", "auto off #2"]);
    // A repository without auto-merge: no switch, and the reason says why.
    f.observe([f.top, { ...f.bottom, snapshot: { ...f.bottom.snapshot!, repoMerge: { ...repoMerge, autoMerge: false } } }]);
    await f.actions.prepare("workspace", f.bottom.key, "merge"); // refresh the stored snapshot
    const hidden = await f.actions.status("workspace", f.bottom.key);
    assert.equal(hidden.browser.ready, false);
    assert.match(hidden.browser.reason ?? "", /auto-merge/i);
    assert.deepEqual(f.graphiteCalls, []);
  } finally { await f.close(); }
});

test("GitHub mode: observation never asks Graphite, and stamps the workflow and repository merge settings", async () => {
  const graphiteAsked: number[] = [];
  const graphite = { observe: async (prs: Pr[]) => { graphiteAsked.push(...prs.map(p => p.number)); return new Map(); }, status: () => null };
  const repository = { defaultBranchRef: { name: "main" }, squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerDefaultMergeMethod: "REBASE", mergeQueue: null,
    p0: { number: 1, title: "t", url: "u", state: "OPEN", headRefName: "a", headRefOid: "h", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", autoMergeRequest: { enabledAt: "x" }, isInMergeQueue: false, baseRef: null, reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } }, commits: { nodes: [] } } };
  const run = async (args: string[]) => args[1] === "graphql" ? JSON.stringify({ data: { repository } }) : "[]";
  const github = new Github(run, graphite);
  github.workflow = async () => "github";
  const observed = (await github.observe([pr()])).get("example/app#1")!.snapshot!;
  assert.deepEqual(graphiteAsked, []);
  assert.equal(observed.prWorkflow, "github");
  assert.equal(observed.mergeWhenReady, "on");
  assert.deepEqual(observed.repoMerge, { methods: ["squash", "rebase"], preferred: "rebase", autoMerge: true, mergeQueue: false });
  // The same repository in Graphite mode still asks Graphite.
  github.workflow = async () => "graphite";
  await github.observe([pr()]);
  assert.deepEqual(graphiteAsked, [1]);
});

// ── Agent text ────────────────────────────────────────────────────────────────

test("agent and hook text in GitHub mode contain no Graphite, gt or /fix-pr", () => {
  const texts = [
    hook.batchParagraph(githubFlow), agentText.batchInstructions(githubFlow as never),
    ...Object.entries(main.tools).map(([name, d]) => mcp.describeAction(name, d, "github")),
  ];
  for (const text of texts) assert.doesNotMatch(text, GRAPHITE_WORDS, text);
  assert.match(hook.batchParagraph(githubFlow), /gh pr create/);
  assert.match(hook.batchParagraph(githubFlow), /--force-with-lease/);
  assert.match(mcp.describeAction("merge", main.tools.merge, "github"), /gh pr merge/);
  // Repair tasks: review comments and restacks.
  const w = workspace({ prs: [pr({ snapshot: ghSnapshot({ threads: [{ id: "t", updatedAt: "x" }], reviewDecision: "CHANGES_REQUESTED" }) }),
    pr({ key: "example/app#2", number: 2, parent: "example/app#1", snapshot: ghSnapshot({ base: "feat-a" }) })] });
  w.prs[0].snapshot!.state = "MERGED";
  w.prs[0].snapshot!.threads = [];
  const open = workspace({ prs: [pr({ snapshot: ghSnapshot({ threads: [{ id: "t", updatedAt: "x" }] }) })] });
  for (const t of [...tasksFor(w, Date.now(), { reviewFix: () => null }), ...tasksFor(open, Date.now(), { reviewFix: () => null })]) assert.doesNotMatch(t.title, GRAPHITE_WORDS, t.title);
  assert.match(tasksFor(w, Date.now(), { reviewFix: () => null }).find(t => t.kind === "restack")!.title, /pr_batch retarget/);
});

test("Graphite-mode agent text is the kept one, word for word (snapshot)", () => {
  const rest = main.hookBatch.slice(hook.batchParagraph(undefined).length);
  for (const wf of [undefined, null, { mode: "graphite", reviewFix: "/fix-pr" }]) {
    assert.equal(hook.batchParagraph(wf) + rest, main.hookBatch);
    assert.equal(agentText.batchInstructions(wf as never), main.mcpBatch);
  }
  assert.ok(main.hookBatch.startsWith(hook.batchParagraph(undefined)));
  for (const [name, d] of Object.entries(main.tools)) for (const wf of [null, "graphite"]) assert.equal(mcp.describeAction(name, d, wf as never), d);
  const reviewing = workspace({ prs: [pr({ snapshot: snapshot({ threads: [{ id: "t", updatedAt: "x" }] }) })] });
  assert.equal(tasksFor(reviewing)[0].title, "Use /fix-pr for example/app#1 (1 open thread)");
  assert.equal(tasksFor(reviewing, Date.now(), { reviewFix: () => "/fix-pr" })[0].title, "Use /fix-pr for example/app#1 (1 open thread)");
});

test("scopes.json carries each agent's workflow; the summary picks the action tools' wording", () => {
  const w = workspace({ id: "w", mainAgentId: "main", contributorAgentIds: ["helper"] });
  assert.deepEqual(scopes({ version: 1, workspaces: [w] }, () => ({ mode: "github", reviewFix: null })).main, { role: "main", workspaceId: "w", workflow: { mode: "github", reviewFix: null } });
  assert.deepEqual(scopes({ version: 1, workspaces: [w] }).main, { role: "main", workspaceId: "w" }, "without a resolver the file is as before");
  assert.equal(workflowSummary(["github", "github"]), "github");
  assert.equal(workflowSummary(["github", "graphite"]), "mixed");
  assert.equal(workflowSummary([]), null);
});

test("Settings summaries: the glance lines count what each repository ships with and what's picked by hand", async () => {
  const { repoWorkflowLine, workflowLine, workflowSummary: folded } = await import("../shared/workflows");
  const row = (repo: string, effective: "github" | "graphite", own: Partial<{ workflowFrom: "repo" | "own" | "other" }> = {}) =>
    ({ repo, workflow: "team-review", workflowFrom: "other" as const, setting: "auto" as const, detected: effective, effective, reason: "", path: null, inherits: true, mergeMethod: null, reviewFix: null, reviewComments: null, review: "team" as const, deploy: null, github: null, canMerge: null, queue: null, queueSetting: null, ...own });
  const repos = [row("a/one", "github"), row("a/two", "github", { workflowFrom: "own" }), row("a/three", "graphite"), row("a/four", "github", { workflowFrom: "repo" })];
  assert.equal(repoWorkflowLine(repos[0]), "By the rule · ships with GitHub");
  assert.equal(repoWorkflowLine(repos[1]), "Your own repo, by the rule · ships with GitHub");
  assert.equal(repoWorkflowLine(repos[3]), "Picked here · ships with GitHub");
  const w = { id: "team-review", name: "Team review", ship: "auto" as const, mergeMethod: null, review: "team" as const, reviewComments: "reply" as const, reviewFix: { kind: "builtin" as const }, repos: 3 };
  assert.equal(workflowLine(w), "Auto · Team review", "the rule's rows say what their workflow does");
  assert.equal(folded(w), "Auto · Team review · 3 repositories");
  assert.equal(folded({ ...w, mergeMethod: "rebase", review: "none", reviewComments: "fix", repos: 1 }), "Auto · Rebase · No review · Fix only · 1 repository");
  // A GitHub-only machine never reads the word Graphite in these lines.
  assert.doesNotMatch([repoWorkflowLine(repos[0]), folded(w)].join(" "), GRAPHITE_WORDS);
});

test("setup's Auto means inherit, like Settings' Default, so trying Graphite then Auto leaves nothing pinned", async () => {
  const { setupWrite, setupValue } = await import("../shared/workflows");
  const auto = { default: "auto" as const };
  assert.deepEqual(setupWrite(auto, "acme/api", "graphite"), { repo: "acme/api", setting: "graphite" });
  assert.deepEqual(setupWrite(auto, "acme/api", "auto"), { repo: "acme/api", setting: null });
  // A GitHub default: choosing Auto is a real override for this repository.
  assert.deepEqual(setupWrite({ default: "github" }, "acme/api", "auto"), { repo: "acme/api", setting: "auto" });
  assert.equal(setupValue(auto, { inherits: true, setting: "auto" }), "auto");
  assert.equal(setupValue(auto, { inherits: false, setting: "graphite" }), "graphite");
  // Through the store: graphite, then back to Auto, inherits again.
  const f = await storeWith(probe({ gt: false, auth: false, init: false }));
  try {
    await f.store.mutate(c => applyChange(c, { repo: "example/app", setting: "graphite" }));
    await f.store.mutate(c => applyChange(c, setupWrite(auto, "example/app", "auto")));
    assert.equal((await f.store.view(["example/app"])).repos[0].inherits, true);
  } finally { await f.close(); }
});


test("workflow cleanup waits for a write already in fsync", async () => {
  const f = await storeWith(probe({ gt: false, auth: false, init: false }));
  const handle = await open(join(f.dir, "probe"), "w");
  const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void> };
  await handle.close();
  const real = proto.sync;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; });
  const gate = new Promise<void>(r => { release = r; });
  proto.sync = async function () { entered(); await gate; return real.call(this); };
  let closing: Promise<void> | undefined;
  try {
    await f.store.mutate(c => applyChange(c, { default: "github" }));
    // Explicit flush starts the pending write without depending on timer scheduling.
    const writing = f.store.flush(); void writing.catch(() => undefined);
    await started;
    closing = f.close();
    let removed = false;
    void closing.then(() => { removed = true; });
    // Let directory removal finish if cleanup forgot the writer.
    await new Promise(r => setTimeout(r, 50));
    assert.equal(removed, false, "cleanup removed the directory while its writer was held in fsync");
    release();
    await writing;
    await closing;
    assert.equal(f.store.persist.dirty, false);
  } finally {
    release(); proto.sync = real;
    await closing?.catch(() => undefined);
    await f.store.flush();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("a-pr-you-cant-merge-never-asks-you: pr_workflow reports canMerge per repository (agent parity), null until read", async () => {
  const f = await storeWith(probe({ gt: false, auth: false, init: false }), { "example/app": "/src/app", "acme/registry": "/src/registry" });
  try {
    const view = await f.store.view(["example/app", "acme/registry", "acme/unread"], false, () => null, repo => repo === "acme/registry" ? false : repo === "example/app" ? true : null);
    assert.deepEqual(view.repos.map(r => [r.repo, r.canMerge]), [["acme/registry", false], ["acme/unread", null], ["example/app", true]]);
  } finally { await f.close(); }
});
