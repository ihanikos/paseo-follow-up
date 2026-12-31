import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { PrWorkflowStore, type Probe } from "../server/pr-workflow";
import { setNoReviewRepos, setReviewRules, setHandedBackPrs } from "../shared/pr-workflow";
import { applyChange } from "../shared/workflows";
import * as agentText from "../shared/agent-text.mjs";

/**
 * #796, invariant 818 (a-workspace-keeps-each-repos-own-rule): a workspace with PRs in several repositories keeps each
 * repository's own rule in the agent's text. One rule across them: the text is today's. Mixed: the text names the rule
 * per repository, and which repository the workspace's newest or first PR lives in never changes another's rule.
 */
const probe: Probe = { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false };
function fresh(t: { after: (fn: () => void) => void }) {
  const team = { own: "team", other: "team", logins: [], repos: {}, assigned: {} } as const;
  setReviewRules(team); setNoReviewRepos([]); setHandedBackPrs([]);
  t.after(() => { setReviewRules(team); setNoReviewRepos([]); setHandedBackPrs([]); });
}
const texts = (wf: unknown) => [agentText.mergeLine(wf as never), agentText.batchInstructions(wf as never), agentText.workspaceText({ workflow: wf as never, clientEntry: "/x/client.mjs", bridge: "/x/mcp.mjs" })];

test("a-workspace-keeps-each-repos-own-rule: mixed review rules name each repository's merge rule, whichever PR came last", async t => {
  fresh(t);
  const store = testStore(PrWorkflowStore, await tempDir(t, "per-repo-"), probe);
  await store.mutate(c => applyChange(c, { repo: "example/app-a", review: "none" }));
  const repos = ["example/app-a", "example/app-b"];
  const fromA = store.agentWorkflow("example/app-a", repos), fromB = store.agentWorkflow("example/app-b", repos);
  assert.deepEqual(fromA, fromB, "the workspace's rule doesn't depend on which repository's PR was registered last");
  for (const text of [...texts(fromA)]) {
    assert.match(text, /example\/app-a/, "the No review repository is named");
    assert.match(text, /mark your own PRs there ready and merge each unasked once all required checks /);
    assert.doesNotMatch(text, /No review is set here|This repository has no review/, "never the one-repository wording for a mixed workspace");
    assert.doesNotMatch(text, /(?<!Elsewhere: )Marking a PR ready, its reviewers/, "never the all-team wording either");
  }
  // One rule across the repositories: today's text, byte for byte.
  await store.mutate(c => applyChange(c, { repo: "example/app-b", review: "none" }));
  assert.deepEqual(store.agentWorkflow("example/app-b", repos), { mode: "github", reviewFix: null, noReview: true });
  await store.mutate(c => { applyChange(c, { repo: "example/app-a", review: "team" }); applyChange(c, { repo: "example/app-b", review: "team" }); });
  assert.deepEqual(store.agentWorkflow("example/app-b", repos), { mode: "github", reviewFix: null });
});

test("a-workspace-keeps-each-repos-own-rule: a repository with another workflow or review command is named with its own", async t => {
  fresh(t);
  const store = testStore(PrWorkflowStore, await tempDir(t, "per-repo-"), probe);
  await store.mutate(c => { applyChange(c, { repo: "example/app-c", setting: "graphite", reviewFix: { kind: "command", command: "/tidy-review" } }); applyChange(c, { repo: "example/app-d", setting: "github" }); });
  const repos = ["example/app-c", "example/app-d"];
  for (const primary of repos) {
    const wf = store.agentWorkflow(primary, repos);
    for (const text of texts(wf).slice(1)) {
      assert.match(text, /Graphite/, `${primary} first: app-c's Graphite submit is still said`);
      assert.match(text, /gh pr create|base branches/, `${primary} first: app-d's GitHub submit is still said`);
      assert.match(text, /\/tidy-review/, `${primary} first: app-c's review command is still said`);
      assert.match(text, new RegExp(`In ${(primary === repos[0] ? repos[1] : repos[0]).replace("/", "\\/")}`), "the other repository is named");
    }
  }
});

test("a-workspace-keeps-each-repos-own-rule: the checks line follows every forge the workspace's repositories are on", () => {
  assert.equal(agentText.checksLineFor({ mode: "github", reviewFix: null }), agentText.checksLine);
  assert.equal(agentText.checksLineFor({ mode: "gitlab", reviewFix: null }), agentText.checksLineGitlab);
  for (const [mode, other] of [["github", "gitlab"], ["gitlab", "graphite"]]) {
    const line = agentText.checksLineFor({ mode, reviewFix: null, elsewhere: [{ repo: "example/app-e", mode: other, reviewFix: null }] });
    assert.match(line, /GitHub or GitLab/, `${mode} with a ${other} repository names both`);
  }
});

test("a-workspace-keeps-each-repos-own-rule: registering a PR in a repository with no workflow entry keeps Agent merges where it was set", async t => {
  // The live case: a workspace on a repository set to Agent merges registers one PR in someone else's repository that
  // pr-workflow.json never named (the rule's Team review applies there). The merge line followed one workspace-wide
  // flag, so the whole workspace flipped to "the developer merges", the Agent merges repository included.
  fresh(t);
  const store = testStore(PrWorkflowStore, await tempDir(t, "per-repo-"), probe);
  await store.mutate(c => applyChange(c, { repo: "example/app", workflow: "agent-merges" }));
  assert.equal(store.agentWorkflow("example/app", ["example/app"]).noReview, true, "alone, the agent merges its own PRs");
  const repos = ["example/app", "example/parcel-sdk"];
  for (const primary of repos) {
    const wf = store.agentWorkflow(primary, repos);
    for (const text of texts(wf)) {
      assert.match(text, /No review in example\/app: mark your own PRs there ready and merge each unasked once all required checks /, `${primary} first: example/app keeps Agent merges`);
      assert.doesNotMatch(text, /No review in [^:]*example\/parcel-sdk/, `${primary} first: the unnamed repository isn't Agent merges`);
      assert.doesNotMatch(text, /(?<!Elsewhere: )Marking a PR ready, its reviewers/, `${primary} first: never "the developer merges" for the whole workspace`);
    }
  }
});
