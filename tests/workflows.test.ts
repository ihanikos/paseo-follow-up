import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PrWorkflowStore, type Probe } from "../server/pr-workflow";
import { needsYou } from "../shared/attention";
import { agentMerges, agentMergesKey, anyNoReview, BUILTIN_REVIEW_FIX, isOwnRepo, reviewOf, reviewRules, setHandedBackPrs, setReviewRules, type ReviewRules } from "../shared/pr-workflow";
import {
  AGENT_MERGES, applyChange, configReviewRules, emptyPrWorkflowConfig, fromV1, parseConfig, prWorkflowConfigSchema, ruleHint, setPrWorkflowInputSchema, TEAM_REVIEW,
  v1ConfigSchema, workflowFor, type V1Config, type WorkflowSettings,
} from "../shared/workflows";
import { emptyReviewerConfig, setReviewerConfig } from "../shared/reviewers";
import { clock, pr, snapshot, workspace } from "./fixtures";

/**
 * 2026-12-05, the developer: two ways of working, "team review, merge by hand" for work and "agent does everything" for
 * their own public repositories. Setting it took one set_pr_workflow per repository field (16 identical No review
 * entries), and new repositories always started on Team review. Workflows: a named bundle of every shipping setting
 * (ship, merge method, review, review comments, fix command); each repository uses exactly one, the one picked for it or
 * the rule's (your own repositories, the rest). Invariant a-no-review-repo-never-asks-for-review-or-merge
 * (own-repos-are-opt-in, a-repository-keeps-its-settings-across-the-move).
 */
const probe: Probe = { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false };
const TEAM: ReviewRules = { own: "team", other: "team", logins: [], repos: {}, assigned: {} };
function fresh(t: { after: (fn: () => void) => void }, rules: Partial<ReviewRules> = {}) {
  setReviewRules({ ...TEAM, ...rules }); setHandedBackPrs([]);
  setReviewerConfig({ ...emptyReviewerConfig(), repos: { "example/app": [{ login: "reviewer", name: "Reviewer" }], "dana-dev/notes": [{ login: "reviewer", name: "Reviewer" }] } });
  t.after(() => { setReviewRules(TEAM); setHandedBackPrs([]); setReviewerConfig(emptyReviewerConfig()); });
}
const greenUnreviewed = (repo: string) => pr({ repo, snapshot: snapshot({ reviewers: { author: "agent-author", requested: [], teams: [], reviewed: [], complete: true }, prWorkflow: "github", mergeStateStatus: "CLEAN" }), registeredAgentId: "main-agent" });
const settings = (w: WorkflowSettings): WorkflowSettings => ({ ship: w.ship, mergeMethod: w.mergeMethod, review: w.review, reviewComments: w.reviewComments, reviewFix: w.reviewFix });

/** What a repository shipped with under version 1: its own fields, else the default's (the reference for the move). */
function v1Effective(old: V1Config, repo: string, logins: readonly string[]): WorkflowSettings {
  const r = old.repos[repo] ?? {};
  const review = r.review ?? (old.review === "none" ? "none" : old.review === "own" && logins.length && isOwnRepo(repo, logins) ? "none" : "team");
  return { ship: r.workflow ?? old.default, mergeMethod: r.mergeMethod ?? null, review, reviewComments: r.reviewComments ?? old.reviewComments, reviewFix: r.reviewFix ?? old.reviewFix };
}
/** A varied invented version 1 config: every field set, unset and mixed, across owners. Deterministic. */
function variedV1(seed: number, review: V1Config["review"]): V1Config {
  let x = seed; const next = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; };
  const owners = ["dana-dev", "acme", "example", "dana-work"];
  const repos: V1Config["repos"] = {};
  for (let i = 0; i < 60; i++) {
    const entry: V1Config["repos"][string] = {};
    if (next(3) === 0) entry.workflow = (["auto", "graphite", "github"] as const)[next(3)];
    if (next(4) === 0) entry.mergeMethod = (["squash", "merge", "rebase"] as const)[next(3)];
    if (next(3) === 0) entry.review = (["team", "none"] as const)[next(2)];
    if (next(5) === 0) entry.reviewComments = (["reply", "fix", "off"] as const)[next(3)];
    if (next(6) === 0) entry.reviewFix = next(2) ? BUILTIN_REVIEW_FIX : { kind: "command", command: next(2) ? "/fix-pr" : "/team-fix" };
    if (next(8) === 0) entry.deploy = { gcpProject: "acme-prod", serviceLabel: "app=api", servicePrefix: "api-", roles: ["web"], registry: "us-docker.pkg.dev", imagePath: "acme-prod/images", images: ["api"] };
    repos[`${owners[next(owners.length)]}/service-${i}`] = entry;
  }
  // 16 repositories set to No review and nothing else, as the developer had.
  for (let i = 0; i < 16; i++) repos[`dana-dev/tool-${i}`] = { review: "none" };
  return v1ConfigSchema.parse({ version: 1, default: (["auto", "github", "graphite"] as const)[seed % 3], reviewFix: seed % 2 ? BUILTIN_REVIEW_FIX : { kind: "command", command: "/fix-pr" }, reviewComments: (["reply", "fix", "off"] as const)[seed % 3], review, repos });
}

test("a-repository-keeps-its-settings-across-the-move: every repository, and every new one, ships exactly as before", () => {
  const logins = ["dana-dev", "dana-work"];
  for (const review of ["team", "none", "own"] as const) for (const seed of [1, 2, 3, 7, 11, 42]) {
    const old = variedV1(seed, review);
    const moved = prWorkflowConfigSchema.parse(parseConfig(structuredClone(old), logins));
    const repos = [...Object.keys(old.repos), "dana-dev/brand-new", "acme/brand-new", "example/app"];
    for (const repo of repos) assert.deepEqual(settings(workflowFor(moved, repo, logins).workflow), v1Effective(old, repo, logins), `${review} #${seed} ${repo}`);
    for (const [repo, r] of Object.entries(old.repos)) assert.deepEqual(moved.repos[repo]?.deploy, r.deploy, `${repo}'s deploy check stays`);
    // One workflow per distinct bundle: no two workflows hold the same settings.
    const bundles = moved.workflows.map(w => JSON.stringify(settings(w)));
    assert.equal(new Set(bundles).size, bundles.length, "identical entries group into one workflow");
    assert.equal(new Set(moved.workflows.map(w => w.name.toLowerCase())).size, moved.workflows.length, "names are unique");
  }
});

test("migration groups 16 identical No review entries into one Agent merges, and both rule slots stay Team review (opt-in)", () => {
  const old = v1ConfigSchema.parse({ version: 1, repos: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`dana-dev/tool-${i}`, { review: "none" }])) });
  const moved = fromV1(old, ["dana-dev"]);
  assert.deepEqual(moved.workflows.map(w => [w.id, w.name, w.review]), [[TEAM_REVIEW, "Team review", "team"], [AGENT_MERGES, "Agent merges", "none"]]);
  assert.deepEqual(moved.rule, { own: TEAM_REVIEW, other: TEAM_REVIEW }, "nothing starts merging itself: new repositories, your own included, stay Team review");
  assert.ok(Object.values(moved.repos).every(r => r.workflow === AGENT_MERGES));
  assert.equal(workflowFor(moved, "dana-dev/brand-new", ["dana-dev"]).workflow.review, "team");
  // A fresh install is the same: both workflows ready, the rule on Team review.
  assert.deepEqual(emptyPrWorkflowConfig().rule, { own: TEAM_REVIEW, other: TEAM_REVIEW });
  // A name says what differs from Team review.
  const named = fromV1(v1ConfigSchema.parse({ repos: { "acme/api": { workflow: "graphite", mergeMethod: "rebase" }, "acme/web": { reviewComments: "off" } } }), []);
  assert.deepEqual(named.workflows.map(w => w.name), ["Team review", "Agent merges", "Graphite · Rebase", "Review comments off"]);
});

test("the rule: your own repositories and the rest; a repository's pick wins; no logins read means nothing is your own", () => {
  const config = emptyPrWorkflowConfig();
  applyChange(config, { rule: { own: "Agent merges" } });
  assert.deepEqual(workflowFor(config, "dana-dev/notes", ["dana-dev"]), { workflow: config.workflows[1], from: "own" });
  assert.equal(workflowFor(config, "Dana-Dev/Notes", ["dana-dev"]).from, "own", "owners match case-insensitively");
  assert.equal(workflowFor(config, "acme/app", ["dana-dev"]).from, "other", "an org's repository is never your own");
  assert.equal(workflowFor(config, "dana-devs/app", ["dana-dev"]).from, "other", "the whole owner, not a prefix");
  assert.equal(workflowFor(config, "dana-dev/notes", []).from, "other", "GitHub off: nothing is own, so nothing starts merging itself");
  applyChange(config, { repo: "dana-dev/notes", workflow: "team-review" });
  assert.deepEqual(workflowFor(config, "dana-dev/notes", ["dana-dev"]), { workflow: config.workflows[0], from: "repo" });
  applyChange(config, { repo: "dana-dev/notes", workflow: null });
  assert.equal(workflowFor(config, "dana-dev/notes", ["dana-dev"]).from, "own", "null: back on the rule");
  // The review rules the server and the client share.
  setReviewRules({ ...configReviewRules(config), logins: ["dana-dev"] });
  assert.deepEqual(reviewOf("dana-dev/anything"), { mode: "none", from: "own" });
  assert.deepEqual(reviewOf("acme/app"), { mode: "team", from: "other" });
  setReviewRules(TEAM);
  assert.match(ruleHint(["dana-dev"]), /Repositories under dana-dev\. A repository's own pick wins\./);
  assert.match(ruleHint([]), /hasn't read your GitHub login yet/);
  assert.match(ruleHint([]), /under Everyone else's for now/, "the name its row has");
  assert.doesNotMatch(ruleHint([]), /every repository/, "a repository with its own pick keeps it");
});

test("define, rename, edit, delete and assign: one change each, as Settings and set_pr_workflow make them", () => {
  const config = emptyPrWorkflowConfig();
  applyChange(config, { define: { from: "Agent merges", name: "Public repos", ship: "github", mergeMethod: "squash" } });
  const pub = config.workflows.find(w => w.name === "Public repos")!;
  assert.deepEqual(settings(pub), { ship: "github", mergeMethod: "squash", review: "none", reviewComments: "reply", reviewFix: BUILTIN_REVIEW_FIX });
  applyChange(config, { repo: "example/app", workflow: "public repos" });
  applyChange(config, { edit: { workflow: pub.id, name: "Open source", reviewComments: "fix" } });
  assert.equal(workflowFor(config, "example/app", []).workflow.name, "Open source");
  assert.equal(workflowFor(config, "example/app", []).workflow.reviewComments, "fix", "every repository on it follows an edit");
  assert.throws(() => applyChange(config, { edit: { workflow: pub.id, name: "team review" } }), /already a workflow named/);
  assert.throws(() => applyChange(config, { delete: { workflow: "team-review" } }), /The rule uses Team review.*moveTo/);
  assert.throws(() => applyChange(config, { repo: "example/app", workflow: "nightly" }), /No workflow "nightly"/);
  applyChange(config, { delete: { workflow: "Open source" } });
  assert.equal(workflowFor(config, "example/app", []).from, "other", "its repositories go back to the rule");
  assert.deepEqual(config.repos, {}, "nothing left to store");
  applyChange(config, { delete: { workflow: "team-review", moveTo: "agent-merges" } });
  assert.deepEqual(config.rule, { own: AGENT_MERGES, other: AGENT_MERGES });
  assert.throws(() => applyChange(config, { delete: { workflow: "agent-merges" } }), /last workflow stays/);
  // The old per-repository fields still work: one field moves just that repository to a workflow with the change.
  const legacy = emptyPrWorkflowConfig();
  applyChange(legacy, { repo: "acme/api", setting: "graphite" });
  applyChange(legacy, { repo: "acme/web", setting: "graphite" });
  assert.equal(legacy.workflows.length, 3, "the second repository reuses the workflow the first made");
  assert.equal(legacy.repos["acme/api"].workflow, legacy.repos["acme/web"].workflow);
  assert.throws(() => applyChange(legacy, { workflow: "team-review" }), /Name the repository/);
  assert.ok(setPrWorkflowInputSchema.safeParse({ define: { name: "Nightly", review: "none" } }).success);
  assert.ok(!setPrWorkflowInputSchema.safeParse({ define: { name: "Nightly", review: "own" } }).success, "a workflow's review is team or none");
  assert.ok(!setPrWorkflowInputSchema.safeParse({ rule: { mine: "x" } }).success);
});

test("upgrade: a version 1 file moves on read, nothing starts merging itself, and the file stays as it was until a change", async t => {
  fresh(t, { logins: ["dana-dev"] });
  const old = { version: 1, default: "auto", reviewFix: { kind: "builtin" }, reviewComments: "reply", repos: { "dana-dev/notes": { workflow: "github" } } };
  const dir = await tempDir(t, "workflows-upgrade-");
  await writeFile(join(dir, "pr-workflow.json"), JSON.stringify(old));
  const store = testStore(PrWorkflowStore, dir, probe);
  const config = await store.read();
  assert.equal(config.version, 2);
  assert.deepEqual([reviewRules().own, reviewRules().other], ["team", "team"]);
  assert.equal(agentMerges({ repo: "dana-dev/notes" }), false, "your own repository still asks, as before the update");
  assert.equal(anyNoReview(), false);
  const view = await store.view(["dana-dev/notes"]);
  assert.deepEqual(view.repos.map(r => [r.workflow, r.workflowFrom, r.setting]), [["github", "repo", "github"]]);
  assert.deepEqual(view.workflows.map(w => [w.name, w.repos]), [["Team review", 0], ["Agent merges", 0], ["GitHub", 1]]);
  assert.equal(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).version, 1, "read alone writes nothing");
  await store.mutate(c => applyChange(c, { rule: { own: "agent-merges" } }));
  await store.flush();
  assert.equal(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).version, 2);
});

test("Agent merges for your own repos: a new repository follows the rule with no entry, Needs you asks nothing there, an org repo still asks", async t => {
  fresh(t);
  const dir = await tempDir(t, "workflows-own-");
  const store = testStore(PrWorkflowStore, dir, probe);
  store.logins = async () => ["Dana-Dev"];
  await store.refreshLogins(1_000);
  await store.mutate(c => applyChange(c, { rule: { own: "Agent merges" } }));
  assert.equal(agentMerges({ repo: "dana-dev/brand-new" }), true, "a repository Follow-up has never seen is Agent merges at once");
  assert.equal(agentMergesKey("dana-dev/brand-new#7"), true, "the client's key lookup agrees");
  assert.equal(agentMerges({ repo: "dana-dev/brand-new", agentMerges: false }), false, "register_pr agentMerges false still hands a merge back");
  const own = workspace({ mainAgentId: "main-agent", prs: [greenUnreviewed("dana-dev/notes")] });
  const org = workspace({ mainAgentId: "main-agent", prs: [greenUnreviewed("example/app")] });
  assert.deepEqual(needsYou(own, clock).map(i => i.kind), [], "your own repository asks for neither reviewers nor a merge");
  assert.ok(needsYou(org, clock).some(i => i.kind === "merge"), "an org repository asks as before");
  assert.equal(store.agentWorkflow("dana-dev/notes").noReview, true, "the agent is told it merges its own PR");
  assert.equal(store.agentWorkflow("example/app").noReview, undefined);
  const view = await store.view(["dana-dev/notes", "example/app"]);
  assert.deepEqual(view.logins, ["dana-dev"]);
  assert.deepEqual(view.repos.map(r => [r.repo, r.workflow, r.workflowFrom, r.review]), [["dana-dev/notes", AGENT_MERGES, "own", "none"], ["example/app", TEAM_REVIEW, "other", "team"]]);
  // A picked Team review wins over the rule; the file says only what was picked.
  await store.mutate(c => applyChange(c, { repo: "dana-dev/notes", workflow: "Team review" }));
  assert.equal(agentMerges({ repo: "dana-dev/notes" }), false);
  await store.flush();
  const saved = JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8"));
  assert.deepEqual(saved.rule, { own: AGENT_MERGES, other: TEAM_REVIEW }); assert.deepEqual(saved.repos, { "dana-dev/notes": { workflow: TEAM_REVIEW } });
});

test("the logins never hold a reply: a hanging gh leaves the last logins and the view answers", async t => {
  fresh(t, { logins: ["dana-dev"] });
  const dir = await tempDir(t, "workflows-hang-");
  const store = testStore(PrWorkflowStore, dir, probe);
  store.logins = () => new Promise<string[]>(() => undefined);
  const started = Date.now();
  await store.refreshLogins(50);
  const view = await store.view(["dana-dev/notes"]);
  assert.ok(Date.now() - started < 1_000, "neither the bounded start-up wait nor the view waited on gh");
  assert.deepEqual(view.logins, ["dana-dev"]);
});
