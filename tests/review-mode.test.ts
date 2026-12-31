import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { followUpEvents } from "../server/inbox";
import { PrWorkflowStore, type Probe } from "../server/pr-workflow";
import { needsYou } from "../shared/attention";
import { newEntry, prEndEvent, reduce, reviewersBriefWithdrawn, withoutWithdrawnAsks, type InboxRow } from "../shared/inbox";
import { briefAsks, liveBrief, pickBrief } from "../shared/brief";
import { flagHeadline } from "../shared/headline";
import { agentMerges, agentMergesKey, handsMergeBack, setHandedBackPrs, reviewersMissing, noReviewRepoList, REVIEW_MODE_LABELS, repoReview, setNoReviewRepos, setReviewRules } from "../shared/pr-workflow";
import { applyChange, setPrWorkflowInputSchema, workflowSummary } from "../shared/workflows";
import { emptyReviewerConfig, setReviewerConfig } from "../shared/reviewers";
import { INVARIANTS as STATUS_INVARIANTS } from "../shared/status-invariants";
import { clock, pr, snapshot, workspace } from "./fixtures";
import * as agentText from "../shared/agent-text.mjs";

process.env.FOLLOW_UP_HOOK_IMPORT = "1";
const hook = agentText;
const mcp = await import("../server/mcp.mjs");

/**
 * 2026-11-12 (task d1d8ad04, Q33=A): Tom's repositories come in two kinds. Team repositories (a company repo) are
 * reviewed by people: Follow-up asks the developer to add reviewers and to merge. In a repository nobody else reviews
 * (his own plugins) the agent opens, reviews and merges its PRs itself, yet every PR there asked "#N has no reviewers"
 * and "#N is ready to merge" unless the agent remembered register_pr agentMerges on each one.
 * Invariant a-no-review-repo-never-asks-for-review-or-merge: in a repository set to No review, Follow-up never asks
 * the developer to add reviewers or merge, and its merges flag nobody, unless the PR's own register_pr says false.
 */
const reviewers = () => ({ author: "agent-author", requested: [] as string[], teams: [] as string[], reviewed: [] as string[], complete: true });
const greenUnreviewed = (patch: Partial<Parameters<typeof pr>[0]> = {}) => pr({ snapshot: snapshot({ reviewers: reviewers(), prWorkflow: "github", mergeStateStatus: "CLEAN" }), registeredAgentId: "main-agent", ...patch });
const merged = (patch: Partial<Parameters<typeof pr>[0]> = {}) => pr({ snapshot: snapshot({ state: "MERGED" }), ...patch });
const asks = (w: ReturnType<typeof workspace>) => [...needsYou(w, clock).map(i => i.kind), ...followUpEvents({ version: 1, workspaces: [w] } as never, true).map(e => e.event.type)];
/** The process-wide set is module state: every test that sets it puts it back, so no test leaks a No review repository. */
function fresh(t: { after: (fn: () => void) => void }, noReview: string[] = []) {
  const team = { own: "team", other: "team", logins: [], repos: {}, assigned: {} } as const;
  setReviewRules(team); setNoReviewRepos(noReview); setHandedBackPrs([]);
  setReviewerConfig({ ...emptyReviewerConfig(), repos: { "example/app": [{ login: "reviewer", name: "Reviewer" }] } });
  t.after(() => { setReviewRules(team); setHandedBackPrs([]); setReviewerConfig(emptyReviewerConfig()); });
}

test("a-no-review-repo-never-asks-for-review-or-merge: a No review repository asks for neither reviewers nor a merge, in Needs you or the inbox", t => {
  fresh(t);
  const w = workspace({ mainAgentId: "main-agent", prs: [greenUnreviewed()] });
  assert.deepEqual(asks(w), ["merge", "reviewers"], "a team repository asks (the default)");
  setNoReviewRepos(["Example/App"]);
  assert.equal(repoReview("example/app"), "none", "repository names match case-insensitively");
  assert.deepEqual(asks(w), [], "the same PR in a No review repository asks nothing");
  const noReviewers = workspace({ mainAgentId: "main-agent", prs: [pr({ snapshot: snapshot({ reviewers: reviewers(), checksPending: true }), registeredAgentId: "main-agent" })] });
  assert.deepEqual(asks(noReviewers), [], "no Add reviewers while checks run either");
  for (const inv of STATUS_INVARIANTS.filter(i => i.id === "agent-merges-asks-nothing")) assert.equal(inv.check(w, clock), null);
});

test("a-no-review-repo-never-asks-for-review-or-merge: its merges flag nobody, a team repository's still do", t => {
  fresh(t, ["example/app"]);
  assert.equal(prEndEvent(merged())?.quiet, true);
  assert.equal(prEndEvent(merged({ repo: "example/web", key: "example/web#1" }))?.quiet, undefined, "a team repository's merge still flags");
  const flag = STATUS_INVARIANTS.find(i => i.id === "a-merge-the-agent-made-never-flags-the-developer")!;
  assert.equal(flag.check(workspace({ prs: [merged()] }), clock), null);
});

test("a-no-review-repo-never-asks-for-review-or-merge: the PR's own register_pr answer wins over the repository", t => {
  fresh(t, ["example/app"]);
  assert.equal(agentMerges({ repo: "example/app" }), true);
  assert.equal(agentMerges({ repo: "example/app", agentMerges: false }), false, "false hands one merge back in a No review repository");
  assert.equal(agentMerges({ repo: "example/web", agentMerges: true }), true, "true still works in a team repository");
  assert.deepEqual(asks(workspace({ mainAgentId: "main-agent", prs: [greenUnreviewed({ agentMerges: false })] })), ["merge", "reviewers"]);
});

test("a-no-review-repo-never-asks-for-review-or-merge: every consumer reads agentMerges(pr), never pr.agentMerges", async () => {
  // The one rule lives in shared/pr-workflow.ts. A surface that reads the field directly misses No review repositories.
  const files = [join("index.server.ts")];
  for (const dir of ["shared", "server", "client"]) for (const f of await readdir(dir)) if (/\.(ts|tsx|mjs)$/.test(f) && !/-source\.ts$/.test(f)) files.push(join(dir, f));
  const offenders: string[] = [];
  for (const file of files) {
    if (file === join("shared", "pr-workflow.ts")) continue;
    (await readFile(file, "utf8")).split("\n").forEach((line, i) => {
      if (!/\.agentMerges\b/.test(line)) return;
      // register_pr's own write path stores the answer; it decides nothing.
      if ((file === "index.server.ts" || file === join("server", "register-pr.ts")) && /existing\.agentMerges/.test(line) && /registerPrRpc|altered|existing\.agentMerges = agentMerges/.test(line)) return;
      offenders.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], "read agentMerges(pr) from shared/pr-workflow.ts instead");
});

const probe: Probe = { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false };

test("a-no-review-repo-never-asks-for-review-or-merge: after a restart the set is filled from pr-workflow.json before the first tick", async t => {
  fresh(t);
  const dir = await tempDir(t, "review-mode-");
  await writeFile(join(dir, "pr-workflow.json"), JSON.stringify({ version: 1, repos: { "example/app": { review: "none" } }, migratedAt: "2026-11-12T00:00:00Z" }));
  setNoReviewRepos([]); // a fresh worker process
  const store = testStore(PrWorkflowStore, dir, probe);
  await store.read();
  assert.deepEqual(noReviewRepoList(), ["example/app"]);
  assert.deepEqual(asks(workspace({ mainAgentId: "main-agent", prs: [greenUnreviewed()] })), [], "the first tick is already quiet");
  // The worker reads it inside `ready`, which the tick loop and the inbox wait for, before anything ticks.
  const server = await readFile("index.server.ts", "utf8");
  const ready = server.indexOf("const ready = (async () => {");
  const read = server.indexOf("await prWorkflow.read();", ready);
  assert.ok(ready > 0 && read > ready && read < server.indexOf("await engine.recover();", ready), "prWorkflow.read() runs first thing in ready");
  assert.match(server, /const loop = async \(\) => \{\n\s+await ready;/, "the tick loop waits for ready");
});

test("set_pr_workflow review: none and team move the repository to a workflow with that review, null puts it back on the rule, and every save updates the rules", async t => {
  fresh(t);
  const dir = await tempDir(t, "review-mode-");
  const store = testStore(PrWorkflowStore, dir, probe);
  await store.mutate(c => applyChange(c, { repo: "example/app", review: "none" }));
  assert.equal(repoReview("example/app"), "none");
  assert.equal(store.current().repos["example/app"].workflow, "agent-merges", "the one-field change picks the workflow that matches: Agent merges");
  assert.equal(store.agentWorkflow("example/app").noReview, true);
  assert.equal(store.agentWorkflow("example/web").noReview, undefined, "team repositories' agent text is unchanged");
  // "No review is set here" only when every repository the workspace touches is No review; mixed names each (#796).
  assert.equal(store.agentWorkflow("example/app", ["example/app", "example/web"]).noReview, undefined, "one team repository keeps the team wording");
  assert.equal(store.agentWorkflow("example/web", ["example/app"]).noReview, true);
  const view = await store.view(["example/app", "example/web"]);
  assert.deepEqual(view.repos.map(r => [r.repo, r.review]), [["example/app", "none"], ["example/web", "team"]]);
  assert.match(workflowSummary(view.workflows.find(w => w.id === "agent-merges")!), /No review · 1 repository/);
  // Team review here is the rule's workflow, so the repository goes back to the rule and nothing is stored.
  await store.mutate(c => applyChange(c, { repo: "example/app", review: "team" }));
  assert.equal(repoReview("example/app"), "team");
  await store.flush(); assert.deepEqual(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).repos, {}, "equal to the rule's workflow: back on the rule");
  // An explicit Team review pick is kept, and wins over a rule that gives your own repositories Agent merges.
  await store.mutate(c => { applyChange(c, { rule: { other: "agent-merges" } }); applyChange(c, { repo: "example/app", workflow: "Team review" }); });
  assert.equal(repoReview("example/app"), "team"); assert.equal(repoReview("example/web"), "none");
  await store.flush(); assert.deepEqual(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).repos, { "example/app": { workflow: "team-review" } });
  await store.mutate(c => applyChange(c, { repo: "example/app", review: null }));
  assert.equal(repoReview("example/app"), "none", "null: the rule's value for that field");
  assert.ok(setPrWorkflowInputSchema.safeParse({ repo: "example/app", review: "none" }).success);
  assert.ok(setPrWorkflowInputSchema.safeParse({ repo: "example/app", review: null }).success);
  assert.ok(!setPrWorkflowInputSchema.safeParse({ repo: "example/app", review: "solo" }).success);
});

test("agent text: a No review repository tells the agent to merge its own PR once its checks passed; elsewhere the steps are the developer's", () => {
  const asks = agentText.STEPS_ASK;
  assert.equal(hook.mergeLine({ mode: "github", reviewFix: null }), asks);
  assert.equal(hook.mergeLine(undefined), asks);
  assert.match(hook.mergeLine({ mode: "github", reviewFix: null, noReview: true }), /mark your own PR ready and merge it unasked once all required checks /);
  // The setting's own name, never a claim about the repository: its rules or its merge queue can still wait for a person.
  for (const text of [hook.mergeLine({ mode: "github", reviewFix: null, noReview: true }), agentText.batchInstructions({ mode: "github", reviewFix: null, noReview: true } as never)]) { assert.match(text, /No review is set here: /); assert.doesNotMatch(text, /has no review/); }
  for (const wf of [{ mode: "github", reviewFix: null }, { mode: "graphite", reviewFix: "/fix-pr" }]) {
    assert.match(agentText.batchInstructions(wf as never), /Marking a PR ready, its reviewers, [^]*which asks them\.$/);
    const own = agentText.batchInstructions({ ...wf, noReview: true } as never);
    assert.match(own, /mark your own PR ready and merge it unasked once all required checks /);
    assert.doesNotMatch(own, /Marking a PR ready, its reviewers/);
  }
});

test("wherever an agent is told to merge its own PR, it hears what passed means and that the repository's stricter rules win", () => {
  const all = { mode: "github", reviewFix: null, noReview: true }, some = { mode: "github", reviewFix: null, noReviewRepos: ["example/app"] };
  for (const wf of [all, some, { ...all, mode: "gitlab" }, { ...all, mode: "graphite", reviewFix: "/fix-pr" }])
    for (const text of [hook.mergeLine(wf), agentText.batchInstructions(wf as never), agentText.workspaceText({ workflow: wf as never, clientEntry: "/x/client.mjs", bridge: "/x/mcp.mjs" })]) {
      assert.match(text, /once all required checks \(if none, all\) passed or skipped on its newest commit, not missing, pending or cancelled, or the repository has no checks\./);
      assert.match(text, /Its stricter rules win: say so instead\./);
      assert.doesNotMatch(text, /CI is green/, "a word each agent reads its own way");
    }
  for (const wf of [undefined, { mode: "github", reviewFix: null }]) assert.doesNotMatch(agentText.batchInstructions(wf as never), /all required checks/, "where the developer merges nothing is added");
});

test("one sentence per mode, said the same way everywhere", () => {
  assert.equal(REVIEW_MODE_LABELS.none.hint, "The agent merges its own PRs once checks pass.");
  assert.equal(REVIEW_MODE_LABELS.team.hint, "Follow-up asks you to add reviewers and to merge.");
});

test("Undo brings Add reviewers back: a withdrawn reviewers flag forgets its key, so the same PR can ask again", () => {
  const at = new Date(clock).toISOString();
  const ask = { type: "reviewers" as const, dedupeKey: "example/app#1:reviewers", detail: "#1", prKey: "example/app#1", url: null, names: [] };
  let e = reduce(newEntry("main-agent"), ask, at);
  assert.ok(e.needs?.reasons.some(r => r.reason === "reviewers"));
  e = reduce(e, { type: "facts_live", live: [] }, at); // the repository went No review
  assert.equal(e.needs, null);
  e = reduce(e, ask, at); // Undo: Team review again
  assert.ok(e.needs?.reasons.some(r => r.reason === "reviewers"), "the ask is back");
  // A flag the developer signed off stays handled: it isn't withdrawn, so its key is kept.
  let off = reduce(reduce(newEntry("main-agent"), ask, at), { type: "sign_off" }, at);
  off = reduce(reduce(off, { type: "facts_live", live: [] }, at), ask, at);
  assert.equal(off.needs, null);
});

test("a-no-review-repo-never-asks-for-review-or-merge: a PR the agent merges itself never reads \"No reviewers\"", async t => {
  // 2026-11-12, Tom's live panel: #139 and #147 (register_pr agentMerges) read "… · No reviewers" in Pull requests.
  fresh(t);
  const open = (patch: Partial<Parameters<typeof pr>[0]> = {}) => pr({ snapshot: snapshot({ reviewers: reviewers() }), ...patch });
  assert.equal(reviewersMissing(open()), true, "a team-review PR keeps it");
  assert.equal(reviewersMissing(open({ agentMerges: true })), false, "register_pr agentMerges drops it");
  setNoReviewRepos(["example/app"]);
  assert.equal(reviewersMissing(open()), false, "a No review repository drops it");
  assert.equal(reviewersMissing(open({ agentMerges: false })), true, "a merge handed back keeps it");
  // Every surface that shows the fragment (panel PR rows, the PR sheet) goes through reviewersMissing; Home's chip
  // comes from Needs you's reviewers item, which asksForReviewers already gates.
  const offenders: string[] = [];
  for (const f of await readdir("client")) if (/\.tsx?$/.test(f)) (await readFile(join("client", f), "utf8")).split("\n").forEach((line, i) => { if (/\bnoReviewers\(/.test(line)) offenders.push(`client/${f}:${i + 1}`); });
  assert.deepEqual(offenders, [], "use reviewersMissing(pr) from shared/pr-workflow.ts");
});

test("a-no-review-repo-never-asks-for-review-or-merge: the moment the repository flips, no surface draws the add-reviewers ask; Undo brings it back", t => {
  // 2026-11-12, #147 renders: right after "example/app: no review … Undo", Needs you, the header and the Home row still
  // read "Add reviewers to #240: Ravi" until the daemon's next tick (up to 15 s), contradicting the toast just tapped.
  fresh(t);
  const at = new Date(clock).toISOString();
  const full = { ...pickBrief({ reviewers: { prKey: "example/app#240", repo: "example/app", number: 240, url: null, names: ["Ravi"] } }), state: "open" as const };
  assert.equal(full.ask, "Add reviewers to #240: Ravi");
  const row: Pick<InboxRow, "needs" | "snooze" | "brief"> = {
    needs: reduce(newEntry("main-agent"), { type: "reviewers", dedupeKey: "example/app#240:reviewers", detail: "#240", prKey: "example/app#240", url: null, names: ["Ravi"] }, at).needs, snooze: null,
    brief: { kind: "reviewers", source: "followup", state: "open", ask: full.ask, prKey: "example/app#240" },
  };
  const other = { reason: "finished" as const, at, detail: "Finished", dedupeKey: "turn:1" };
  const drawn = (r: typeof row) => { const shown = withoutWithdrawnAsks(r); return { needs: shown.needs?.reasons.map(x => x.reason) ?? [], headline: flagHeadline(shown, clock)?.line ?? null, brief: shown.brief?.ask ?? null }; };
  assert.deepEqual(drawn(row), { needs: ["reviewers"], headline: "Suggested: Ravi", brief: "Add reviewers to #240: Ravi" }, "Team review asks");
  assert.equal(reviewersBriefWithdrawn(full), false);
  setNoReviewRepos(["example/app"]); // the link's tap: the client's set flips before any daemon round trip
  assert.deepEqual(drawn(row), { needs: [], headline: null, brief: null }, "the pill, the row, Home's group and the count all lose it at once");
  assert.equal(reviewersBriefWithdrawn(full), true, "the panel's brief card and the chat's card draw nothing");
  assert.equal(liveBrief(full), null, "liveBrief, the one place the check composes, drops it");
  assert.equal(briefAsks(full, row), false, "and so does briefAsks (a-done-brief-is-never-an-ask's predicate)");
  const mixed = withoutWithdrawnAsks({ ...row, needs: { reasons: [...row.needs!.reasons, other], since: at } });
  assert.deepEqual(mixed.needs?.reasons.map(r => r.reason), ["finished"], "another flag on the same agent stays");
  assert.equal(mixed.brief, null);
  assert.deepEqual(withoutWithdrawnAsks({ ...row, needs: { reasons: [{ ...row.needs!.reasons[0], prKey: undefined }], since: at } }).needs, null, "a flag stored without its PR falls back on the brief's PR");
  setHandedBackPrs(["example/app#240"]); // register_pr agentMerges false: the merge is the developer's again
  assert.deepEqual(drawn(row).needs, ["reviewers"], "a merge handed back still asks");
  assert.equal(handsMergeBack({ repo: "example/app", agentMerges: false }), true);
  setHandedBackPrs([]);
  setNoReviewRepos([]); // Undo
  assert.deepEqual(drawn(row), { needs: ["reviewers"], headline: "Suggested: Ravi", brief: "Add reviewers to #240: Ravi" }, "Undo brings it back");
  assert.equal(agentMergesKey("example/app#240"), false);
});

test("a-no-review-repo-never-asks-for-review-or-merge: nothing on the client draws an add-reviewers ask around the helpers", async () => {
  const src = async (f: string) => readFile(join("client", f), "utf8");
  const store = await src("inbox-store.ts");
  assert.match(store, /const view = \(\) => shown \?\?= \{ rows: \(data\?\.rows \?\? \[\]\)\.map\(r => (?:\w+\()*withoutWithdrawnAsks\(r\)\)+, overseer: data\?\.overseer \? withoutWithdrawnAsks/, "every row the inbox store hands out goes through withoutWithdrawnAsks");
  // Off or unread, the store hands out one frozen empty list (invariant 299), never a row that skipped the filter.
  assert.match(store, /rows: \(\) => \(enabled && data\?\.enabled \? view\(\)\.rows : NO_ROWS\)/);
  assert.match(store, /const NO_ROWS = Object\.freeze\(\[\]\) as unknown as InboxRow\[\];/, "NO_ROWS is empty and can't be pushed to");
  assert.match(store, /overseer: \(\) => view\(\)\.overseer/);
  assert.match(store, /onNoReviewRepos\(\(\) => \{ shown = null; emit\(\); \}\)/, "a flip re-renders every inbox surface");
  assert.match(await src("brief.tsx"), /if \(b\.state === "open" && !liveBrief\(b\)\) return null;/, "the brief card draws nothing for a withdrawn ask");
  const offenders: string[] = [];
  for (const f of await readdir("client")) {
    if (!/\.tsx?$/.test(f) || f === "inbox-store.ts") continue;
    (await src(f)).split("\n").forEach((line, i) => {
      // The raw inbox answer skips the filter; an open brief read from the daemon must ask the helper on the same line.
      if (/\.data\(\)\??\.(rows|overseer)\b/.test(line)) offenders.push(`client/${f}:${i + 1} reads raw inbox rows`);
      if (/brief\.data\?\.brief\b/.test(line) && !/liveBrief\(brief\.data\?\.brief\)/.test(line)) offenders.push(`client/${f}:${i + 1} reads the daemon's brief without liveBrief`);
    });
  }
  assert.deepEqual(offenders, []);
});

test("public-code-carries-no-host-identifiers: set_pr_workflow deploy saves, clears and validates; pr_workflow returns it", async t => {
  fresh(t);
  const { ACME_DEPLOY } = await import("./fixtures");
  const { RPC_TOOLS } = await import("../server/agent-parity");
  const dir = await tempDir(t, "deploy-config-");
  const store = testStore(PrWorkflowStore, dir, probe);
  assert.equal((await store.view(["acme/parcel-tracker"])).repos[0].deploy, null, "empty install: no deploy check");
  await store.mutate(c => applyChange(c, { repo: "acme/parcel-tracker", deploy: ACME_DEPLOY }));
  assert.deepEqual((await store.view(["acme/parcel-tracker"])).repos[0].deploy, ACME_DEPLOY, "pr_workflow returns the whole config");
  await store.flush(); assert.deepEqual(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).repos["acme/parcel-tracker"].deploy, ACME_DEPLOY, "stored in host settings");
  await store.mutate(c => applyChange(c, { repo: "acme/parcel-tracker", deploy: null }));
  await store.flush(); assert.deepEqual(JSON.parse(await readFile(join(dir, "pr-workflow.json"), "utf8")).repos, {}, "cleared: nothing left");
  assert.ok(setPrWorkflowInputSchema.safeParse({ repo: "acme/parcel-tracker", deploy: ACME_DEPLOY }).success);
  assert.ok(setPrWorkflowInputSchema.safeParse({ repo: "acme/parcel-tracker", deploy: null }).success);
  for (const bad of [{ ...ACME_DEPLOY, gcpProject: "Bad Project" }, { ...ACME_DEPLOY, serviceLabel: "no-equals" }, { ...ACME_DEPLOY, roles: [] }, { ...ACME_DEPLOY, extra: 1 }])
    assert.ok(!setPrWorkflowInputSchema.safeParse({ repo: "acme/parcel-tracker", deploy: bad }).success, JSON.stringify(bad));
  // Agent parity: the same planned tool as review (plan, then confirm; audited), and the read tool returns it.
  const tool = RPC_TOOLS.find(p => p.name === "set_pr_workflow")!;
  assert.equal(tool.kind, "planned");
  assert.ok(tool.input.safeParse({ repo: "acme/parcel-tracker", deploy: ACME_DEPLOY }).success);
  assert.match(await readFile("server/mcp-source.ts", "utf8"), /set_pr_workflow[^\n]*deploy: \{ type: \[\\"object\\", \\"null\\"\] \}/);
  assert.match(await readFile("index.server.ts", "utf8"), /prWorkflow\.mutate\(config => saveWorkflow\(config, input, reviewRules\(\)\.logins, namesParts\(context\)\)\)/, "the handler applies the same change");
});
