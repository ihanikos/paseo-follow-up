import test from "node:test";
import { SourceDirectory } from "../server/source-tools";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Gitlab, GITLAB_NO_PIPELINE_TO_RETRY, GITLAB_RETRY_PUSHED_SINCE, type GlabApi, glabRates, gitlabRateLimited, glabApi, glabMergeArgs, glabRetargetArgs, glabReviewerArgs, glabRun, reviewersOf } from "../server/gitlab";
import { Github, GithubWriteError, ReviewRequestError } from "../server/github";
import { PrActions } from "../server/pr-actions";
import { BrowserBridge } from "../server/browser-bridge";
import { Store } from "../server/store";
import { submittedPrs } from "../server/submissions";
import { tasksFor } from "../server/tasks";
import { autoMergeAllowed, GITLAB_LIMITED, GITLAB_NO_PIPELINE, forgeMerges, forgeName, mergeBlockers, realPrError } from "../shared/pr-actions";
import { noReviewers } from "../shared/reviewers";
import { mergeReady, needsYou } from "../shared/attention";
import { batchInstructions, batchParagraph, checksLineFor, checksLine, checksLineGitlab } from "../shared/agent-text.mjs";
import { registerPrRpc } from "../shared/contracts";
import { reviewerLoginFits } from "../shared/reviewers";
import { repoWorkflowLine } from "../shared/workflows";
import { stackRows } from "../shared/view-r";
import type { Pr, Snapshot } from "../shared/model";
import { testStore, rm, tempDir, fileTempDir } from "./support/store-temp-dir";
import { pr, snapshot, workspace } from "./fixtures";

// gitlab-writes-go-through-glab (invariant 336): the developer's Merge, When ready, a stacked MR's retarget and Add
// reviewers act on a GitLab merge request through glab, routed by Github's one write funnel (the GitLab module still
// loads on demand, invariant 335), with GitHub's readiness rules read from GitLab's own merge status. A fake glab only.
const ROOT = join(import.meta.dirname, "..");
const FAKE = join(ROOT, "tests/fixtures/fake-glab.mjs");
const FIXTURE = join(ROOT, "tests/fixtures/glab/acme-mrs.json");
const REPO = "gitlab.acme.dev/platform/web/app";
const URL = `https://${REPO}`;
const env = (log: string) => ({ ...process.env, FOLLOW_UP_GLAB_BIN: FAKE, FAKE_GLAB_FIXTURE: FIXTURE, FAKE_GLAB_LOG: log });
const labSnapshot = (patch: Partial<Snapshot> = {}) => snapshot({ prWorkflow: "gitlab", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", url: `${URL}/-/merge_requests/18`, ...patch });
const mr = (number: number, patch: Partial<Pr> = {}) => pr({ key: `${REPO}#${number}`, repo: REPO, number, snapshot: labSnapshot(), ...patch });

test("glab write commands: argument arrays, merge through the API pinned to the head, squash only when chosen", () => {
  const merge = "--hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18/merge".split(" ");
  assert.deepEqual(glabMergeArgs(REPO, 18, { head: "abc", auto: false }), ["api", "--method", "PUT", "-f", "sha=abc", ...merge]);
  assert.deepEqual(glabMergeArgs(REPO, 18, { method: "squash", head: "abc", auto: true }), ["api", "--method", "PUT", "-f", "sha=abc", "-F", "auto_merge=true", "-F", "merge_when_pipeline_succeeds=true", "-F", "squash=true", ...merge]);
  for (const method of ["merge", "rebase"] as const) assert.ok(!glabMergeArgs(REPO, 18, { method, head: "abc", auto: false }).some(a => a.startsWith("squash")), `${method}: the project's own setting`);
  const ported = glabMergeArgs("gitlab.acme.dev:8443/platform/app", 4, { head: "abc", auto: false });
  assert.ok(!ported.includes("--hostname") && ported.at(-1) === "projects/platform%2Fapp/merge_requests/4/merge", "a host with a port goes in GITLAB_HOST");
  assert.deepEqual(glabRetargetArgs(REPO, 19, "main"), ["mr", "update", "19", "--repo", URL, "--yes", "--target-branch", "main"]);
  assert.deepEqual(glabReviewerArgs(REPO, 18, ["jane.doe", "dev_ops"]), ["mr", "update", "18", "--repo", URL, "--yes", "--reviewer", "+jane.doe", "--reviewer", "+dev_ops"]);
});

test("Gitlab writes run the fake glab; a refusal is certain and says GitLab's words", async t => {
  const dir = await tempDir(t, "follow-glab-writes-");
  const log = join(dir, "calls.log");
  const lab = new Gitlab(glabApi(env(join(dir, "reads.log"))), Date.now, undefined, glabRun(env(log)));
  await lab.merge(mr(18), { method: "squash", head: "sha-18" });
  // GitLab merges at once when no pipeline runs, so When ready reads the MR fresh and refuses (!18's failed).
  await assert.rejects(lab.autoMerge(mr(18), { enable: true, method: null, head: "sha-18" }), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === GITLAB_NO_PIPELINE);
  await lab.autoMerge(mr(20), { enable: true, method: null, head: "sha-20" });
  await lab.autoMerge(mr(18), { enable: false });
  await lab.retarget(mr(18), "main");
  await lab.requestReviewers(mr(18), ["jane.doe"]);
  const lines = (await readFile(log, "utf8")).trim().split("\n");
  assert.deepEqual(lines, [
    "api --method PUT -f sha=sha-18 -F squash=true --hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18/merge",
    // !20 is the gitlab.com shape: `pipeline` null, only head_pipeline running. glab 1.132.0's mr merge --auto-merge read
    // the null and merged at once; the API call asks for auto-merge outright.
    "api --method PUT -f sha=sha-20 -F auto_merge=true -F merge_when_pipeline_succeeds=true --hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/20/merge",
    "api --method POST --hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18/cancel_merge_when_pipeline_succeeds",
    `mr update 18 --repo ${URL} --yes --target-branch main`,
    `mr update 18 --repo ${URL} --yes --reviewer +jane.doe`,
  ]);
  await assert.rejects(lab.merge(mr(19), { head: "sha-19" }), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && /^GitLab refused it: 405 Method Not Allowed: merge request is not mergeable/.test(e.message));
  await assert.rejects(lab.requestReviewers(mr(18), ["example/backend"]), (e: unknown) => e instanceof ReviewRequestError && !e.uncertain && /no team reviewers/.test(e.message));
  // Should GitLab merge anyway, When ready says so instead of reporting auto-merge on.
  const eager = new Gitlab(glabApi(env(join(dir, "reads.log"))), Date.now, undefined, async () => JSON.stringify({ state: "merged" }));
  assert.deepEqual(await eager.autoMerge(mr(20), { enable: true, head: "sha-20" }), { merged: true }, "GitLab merged it at once: a merge, never a failure");
  const missing = new Gitlab(glabApi(env(log)), Date.now, undefined, glabRun({ ...env(log), FOLLOW_UP_GLAB_BIN: join(dir, "no-glab") }));
  await assert.rejects(missing.merge(mr(18), { head: "x" }), /glab isn't installed/);
});

// Rerun failed checks on GitLab (invariant 476): one read of the MR, then the head pipeline's retry, pinned to the head
// the developer saw. A fake glab only: no live GitLab call.
test("Gitlab.retryPipeline: one MR read, then POST …/pipelines/:id/retry; a push since, no head pipeline, a refusal and a rate limit retry nothing", async t => {
  const dir = await tempDir(t, "follow-glab-retry-");
  const log = join(dir, "calls.log");
  const lab = new Gitlab(glabApi(env(log)), Date.now, undefined, glabRun(env(log)));
  // !18: head a1b2c3d4, its head pipeline 701 failed (unit, and flaky-e2e, which may fail).
  assert.deepEqual(await lab.retryPipeline(mr(18), "a1b2c3d4", ["unit", "flaky-e2e"]), { reran: ["unit", "flaky-e2e"], external: [], statuses: [], refused: [] });
  assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), [
    "api -i --hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18",
    "api --method POST --hostname gitlab.acme.dev projects/platform%2Fweb%2Fapp/pipelines/701/retry",
  ], "one read, one retry");
  // A push since the developer looked: nothing retried.
  await writeFile(log, "");
  await assert.rejects(lab.retryPipeline(mr(18), "0000000", ["unit"]), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === GITLAB_RETRY_PUSHED_SINCE);
  assert.ok(!(await readFile(log, "utf8")).includes("--method"), "a push since: no retry");
  // No pipeline on the head (none at all, or one on an older commit): nothing retried.
  const base = JSON.parse(await readFile(FIXTURE, "utf8")) as Record<string, Record<string, unknown>>;
  const mrPath = "gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18";
  for (const head_pipeline of [null, { id: 650, sha: "9999999", status: "failed" }]) {
    const fixture = join(dir, "no-pipeline.json");
    await writeFile(fixture, JSON.stringify({ ...base, [mrPath]: { ...base[mrPath], head_pipeline } }));
    const bare = new Gitlab(glabApi({ ...env(log), FAKE_GLAB_FIXTURE: fixture }), Date.now, undefined, glabRun({ ...env(log), FAKE_GLAB_FIXTURE: fixture }));
    await writeFile(log, "");
    await assert.rejects(bare.retryPipeline(mr(18), "a1b2c3d4", ["unit"]), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === GITLAB_NO_PIPELINE_TO_RETRY);
    assert.ok(!(await readFile(log, "utf8")).includes("--method"), `${head_pipeline ? "an older commit's pipeline" : "no pipeline"}: no retry`);
  }
  // GitLab refuses the retry (a Reporter can't run pipelines): a certain refusal in GitLab's words.
  const fixture = join(dir, "refused.json");
  await writeFile(fixture, JSON.stringify({ ...base, "gitlab.acme.dev POST projects/platform%2Fweb%2Fapp/pipelines/701/retry": { $status: 403, message: "403 Forbidden" } }));
  const refusing = new Gitlab(glabApi({ ...env(log), FAKE_GLAB_FIXTURE: fixture }), Date.now, undefined, glabRun({ ...env(log), FAKE_GLAB_FIXTURE: fixture }));
  await assert.rejects(refusing.retryPipeline(mr(18), "a1b2c3d4", ["unit"]), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && /^GitLab refused it: 403 Forbidden/.test(e.message));
  // A 429 on the read: a certain refusal that pauses the host, and during the pause no call goes out at all.
  const limit = join(dir, "limited"); await writeFile(limit, "");
  const limited = { ...env(log), FAKE_GLAB_RATE_LIMIT: limit };
  const busy = new Gitlab(glabApi(limited), Date.now, undefined, glabRun(limited));
  const rateRefused = (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === gitlabRateLimited("nothing was retried");
  await assert.rejects(busy.retryPipeline(mr(18), "a1b2c3d4", ["unit"]), rateRefused);
  const calls = (await readFile(log, "utf8")).trim().split("\n").length;
  await assert.rejects(busy.retryPipeline(mr(18), "a1b2c3d4", ["unit"]), rateRefused);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, calls, "no call during the pause");
});

test("a 429 on any GitLab write is a certain refusal that pauses the host's reads; a timeout stays uncertain", async t => {
  const dir = await tempDir(t, "follow-glab-limit-");
  const log = join(dir, "calls.log"), limit = join(dir, "limited");
  const limited = { ...env(log), FAKE_GLAB_RATE_LIMIT: limit };
  const lab = new Gitlab(glabApi(limited), Date.now, undefined, glabRun(limited));
  await writeFile(limit, "");
  const refused = (nothing: string) => (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === gitlabRateLimited(nothing);
  await assert.rejects(lab.merge(mr(18), { head: "sha-18" }), refused("nothing was merged"));
  await assert.rejects(lab.autoMerge(mr(20), { enable: true, head: "sha-20" }), refused("When ready wasn't turned on"), "its fresh read gets the 429");
  await assert.rejects(lab.autoMerge(mr(18), { enable: false }), refused("nothing changed"));
  await assert.rejects(lab.retarget(mr(18), "main"), refused("nothing changed"));
  await assert.rejects(lab.requestReviewers(mr(18), ["jane.doe"]), (e: unknown) => e instanceof ReviewRequestError && !e.uncertain && e.message === gitlabRateLimited("no one was asked"));
  assert.equal(gitlabRateLimited("nothing was merged"), "GitLab is rate-limiting requests right now; nothing was merged. Try again in a minute.");
  // The write's 429 started the host's read pause: no read goes out, and the MR says when reads resume.
  const calls = (await readFile(log, "utf8")).trim().split("\n").length;
  const read = await lab.observe([mr(21, { snapshot: null })], { fresh: new Set([`${REPO}#21`]) });
  assert.match(read.get(`${REPO}#21`)!.error!, /reads again after/);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, calls, "no read during the pause");
  // A timeout: glab killed mid-call (even after printing a 429) may still have merged, so it stays uncertain.
  const slow = new Gitlab(glabApi(env(log)), Date.now, undefined, glabRun({ ...env(log), FAKE_GLAB_HANG: "5000" }, 300));
  await assert.rejects(slow.merge(mr(18), { head: "sha-18" }), (e: unknown) => e instanceof GithubWriteError && e.uncertain && /did not confirm the merge/.test(e.message));
  // glab's "retry after Ns" on a write sets the pause's floor, as on a read.
  const at = Date.parse("2026-01-01T10:00:00Z");
  const told = new Gitlab(async () => ({}), () => at, undefined, async () => { throw Object.assign(new Error("exit 1"), { stderr: "glab: 429 Too Many Requests, retry after 300s (HTTP 429)\n" }); });
  await assert.rejects(told.retarget(mr(18), "main"), refused("nothing changed"));
  assert.ok(told.paceOf("gitlab.acme.dev").pace!.pausedUntil >= at + 300_000, "paused at least as long as GitLab asked");
  const killed = new Gitlab(glabApi(env(log)), Date.now, undefined, async () => { throw Object.assign(new Error("killed"), { killed: true, stderr: "glab: HTTP 429\n" }); });
  await assert.rejects(killed.retarget(mr(18), "main"), (e: unknown) => e instanceof GithubWriteError && e.uncertain);
});

test("a merge is never queued behind ticks: over a host pace the background reads spent, Merge and When ready go at once", async () => {
  // 20 hot MRs (running pipelines) on one host: two background ticks spend its window.
  let now = Date.parse("2026-01-01T10:00:00Z");
  const reads: string[] = [], ran: string[] = [];
  const api: GlabApi = async (_host, path) => {
    reads.push(path);
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    if (/pipelines\/\d+\/jobs/.test(path)) return [{ name: "unit", status: "running" }];
    if (!m) return { default_branch: "main" };
    if (m[2] === "/approvals") return { approved: false, approvals_left: 1, approved_by: [] };
    if (m[2] === "/discussions") return [];
    const n = Number(m[1]);
    return { iid: n, title: `Change ${n}`, state: "opened", sha: `head${n}`, target_branch: "main", source_branch: `topic-${n}`, detailed_merge_status: "ci_still_running", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", pipeline: null, head_pipeline: { id: 900 + n, status: "running", sha: `head${n}` } };
  };
  const lab = new Gitlab(api, () => now, new Map(), async args => { ran.push(args.join(" ")); return JSON.stringify({ state: "opened", merge_when_pipeline_succeeds: args.includes("auto_merge=true") }); });
  const mrs = Array.from({ length: 20 }, (_, i) => mr(100 + i, { snapshot: null }));
  await lab.observe(mrs, { background: true });
  await lab.observe(mrs, { background: true });
  assert.ok(lab.paceOf("gitlab.acme.dev").remaining <= 2 && lab.stats.held > 0, "the window is spent and ticks are holding reads back");
  const before = reads.length;
  await lab.merge(mr(100), { head: "head100" });
  await lab.autoMerge(mr(101), { enable: true, head: "head101" });
  await lab.autoMerge(mr(101), { enable: false });
  assert.deepEqual(ran.map(r => r.split(" ").slice(0, 3).join(" ")), ["api --method PUT", "api --method PUT", "api --method POST"], "every write ran, none waited for a tick");
  assert.deepEqual(reads.slice(before), ["projects/platform%2Fweb%2Fapp/merge_requests/101"], "When ready's fresh read goes over the spent pace too");
});

test("gitlab-actions-spare-the-reserve: under the reserve an action reuses a read 30 s old or newer and the write is still sent", async () => {
  let now = Date.parse("2026-01-01T10:00:00Z"), remaining = 12;
  const reads: string[] = [], ran: string[] = [];
  const api: GlabApi = async (_host, path) => {
    reads.push(path);
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    const body: object = /pipelines\/\d+\/jobs/.test(path) ? [{ name: "unit", status: "running" }]
      : !m ? { default_branch: "main" } : m[2] === "/approvals" ? { approved: true, approvals_left: 0, approved_by: [] } : m[2] === "/discussions" ? []
      : { iid: Number(m[1]), title: `Change ${m[1]}`, state: "opened", sha: `head${m[1]}`, target_branch: "main", source_branch: `topic-${m[1]}`, detailed_merge_status: "ci_still_running", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", pipeline: null, head_pipeline: { id: 900 + Number(m[1]), status: "running", sha: `head${m[1]}` } };
    glabRates.set(body, { limit: 100, remaining, resetAt: now + 50_000 });
    return body;
  };
  const lab = new Gitlab(api, () => now, new Map(), async args => { ran.push(args.slice(0, 3).join(" ")); return JSON.stringify({ state: "opened" }); });
  const target = mr(30, { snapshot: null });
  await lab.observe([target]); // read at 10:00:00, Remaining 12
  now += 20_000;
  let before = reads.length;
  const seen = await lab.observe([target], { action: true });
  assert.equal(reads.length - before, 0, "a 20 s old read is reused: no read call");
  assert.equal(seen.get(target.key)!.snapshot!.head, "head30");
  await lab.merge(target, { head: "head30" });
  await lab.autoMerge(target, { enable: true, head: "head30" });
  assert.equal(reads.length - before, 0, "When ready's own check reuses it too");
  assert.deepEqual(ran, ["api --method PUT", "api --method PUT"], "the writes are sent");
  // Above the reserve, or with an older read, an action reads as before.
  now += 15_000; before = reads.length;
  await lab.observe([target], { action: true });
  assert.ok(reads.length > before, "a 35 s old read is read again");
  remaining = 50; now += 5_000; await lab.observe([target]); now += 10_000; before = reads.length;
  await lab.observe([target], { action: true });
  assert.ok(reads.length > before, "above the reserve: unchanged, the action reads");
});

test("the write funnel: Github hands a GitLab merge request's writes to the on-demand GitLab module, a GitHub PR never", async () => {
  const handed: string[] = []; const ran: string[][] = [];
  const github = new Github(async args => { ran.push(args); return ""; });
  github.gitlabWriter = async () => ({
    merge: async (p, o) => { handed.push(`merge ${p.number} ${o.method} ${o.head}`); },
    autoMerge: async (p, o) => { handed.push(`auto ${p.number} ${o.enable}`); },
    retarget: async (p, base) => { handed.push(`retarget ${p.number} ${base}`); },
    requestReviewers: async (p, logins) => { handed.push(`reviewers ${p.number} ${logins.join(",")}`); },
    removeReviewers: async (p, logins) => { handed.push(`unreview ${p.number} ${logins.join(",")}`); },
    approve: async (p, head) => { handed.push(`approve ${p.number} ${head}`); },
    unapprove: async p => { handed.push(`unapprove ${p.number}`); },
    retryPipeline: async (p, head, names) => { handed.push(`retry ${p.number} ${head} ${(names ?? []).join(",")}`); return { reran: [...names ?? []], external: [], statuses: [], refused: [] }; },
    readNow: async () => ({}), bytesNow: async () => Buffer.alloc(0), writeOn: async () => "",
  });
  await github.merge(mr(18), { method: null, head: "h" });
  await github.autoMerge(mr(18), { enable: false });
  await github.retarget(mr(18), "main");
  await github.requestReviewers(mr(18), ["jane.doe"]);
  await github.removeReviewers(mr(18), ["jane.doe"]);
  await github.approve(mr(18), "h");
  await github.unapprove(mr(18));
  await github.rerunFailed(mr(18), "a1b2c3d4", ["unit"]);
  await github.merge(pr(), { method: null, head: "h" });
  assert.deepEqual(handed, ["merge 18 null h", "auto 18 false", "retarget 18 main", "reviewers 18 jane.doe", "unreview 18 jane.doe", "approve 18 h", "unapprove 18", "retry 18 a1b2c3d4 unit"]);
  await assert.rejects(github.unapprove(pr()), /GitHub can't take an approval back/);
  assert.deepEqual(ran, [["pr", "merge", "1", "--squash", "--match-head-commit", "h"]], "GitHub keeps gh, its squash default when nothing is saved");
});

test("GitLab merge readiness is the forge's own verdict, in GitLab's name", () => {
  const ready = mr(18);
  assert.ok(forgeMerges(ready.snapshot) && autoMergeAllowed(ready.snapshot), "GitLab merges directly; auto-merge needs no repository switch");
  assert.equal(forgeName(ready.snapshot), "GitLab");
  assert.deepEqual(mergeBlockers(ready), []);
  assert.ok(mergeReady(ready, workspace({ prs: [ready] })));
  assert.ok(needsYou(workspace({ prs: [ready] })).some(i => i.kind === "merge"), "an approved, mergeable MR asks for Merge");
  const checks = mr(18, { snapshot: labSnapshot({ mergeStateStatus: "BLOCKED" }) });
  assert.deepEqual(mergeBlockers(checks), ["A GitLab merge check"]);
  const unknown = mr(18, { snapshot: labSnapshot({ mergeStateStatus: "UNKNOWN" }) });
  assert.deepEqual(mergeBlockers(unknown), ["GitLab’s mergeability check"]);
  assert.ok(!mergeBlockers(checks).some(b => /Graphite|GitHub/.test(b)));
});

async function gitlabActions() {
  const root = fileTempDir("follow-gl-actions-");
  const store = testStore(Store, root);
  const bottom = mr(18, { snapshot: labSnapshot({ head: "a1", headBranch: "feat-a" }) });
  const top = mr(19, { parent: bottom.key, snapshot: labSnapshot({ head: "b1", headBranch: "feat-b", base: "feat-a" }) });
  await store.mutate(s => s.workspaces.push(workspace({ prs: [top, bottom] })));
  const calls: string[] = [], reads: unknown[] = [];
  const github = {
    observe: async (prs: Pr[], o?: unknown) => { reads.push(o); return new Map(prs.map(p => [p.key, { snapshot: p.snapshot, error: p.error }])); },
    merge: async (p: Pick<Pr, "number">, o: { method: string | null; head: string }) => { calls.push(`merge !${p.number} ${o.method} ${o.head}`); },
    autoMerge: async (p: Pick<Pr, "number">, o: { enable: boolean }): Promise<void | { merged: true }> => { calls.push(`auto ${o.enable ? "on" : "off"} !${p.number}`); },
    retarget: async (p: Pick<Pr, "number">, base: string) => { calls.push(`retarget !${p.number} ${base}`); },
    // GitHub is off on this host: a GitLab action never waits on it.
    offNow: () => "missing" as const, writeOffNow: () => "missing" as const,
  };
  const actions = new PrActions(store, github, { invalidate() {}, merge: async () => { calls.push("graphite"); } }, new BrowserBridge());
  actions.settle = async () => undefined;
  return { store, actions, github, calls, reads, top, bottom, close: async () => { await actions.close(); await rm(root, { recursive: true, force: true }); } };
}

test("Merge on a GitLab stack: bottom to top through glab, the child retargeted, no method named, GitHub off doesn't matter", async () => {
  const f = await gitlabActions(); try {
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    assert.equal(plan.via, "gitlab"); assert.equal(plan.method, undefined, "no saved method: the project's own setting");
    assert.ok(plan.prs.every(p => !p.blockers.length), JSON.stringify(plan.prs));
    assert.equal(f.actions.planRepo(plan.id), REPO);
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "submitted", reply.result);
    assert.equal(reply.merge, "merged");
    assert.deepEqual(f.calls, ["merge !18 null a1", "retarget !19 main", "merge !19 null b1"]);
    assert.ok(f.reads.length && f.reads.every(o => (o as { action?: boolean })?.action === true), "prepare and confirm read as an action (gitlab-actions-spare-the-reserve)");
    const after = (await f.store.snapshot()).workspaces[0];
    assert.deepEqual(after.prs.map(p => p.snapshot?.state), ["MERGED", "MERGED"]);
  } finally { await f.close(); }
});

test("When ready on a GitLab MR is GitLab's auto-merge, with no repository switch and no browser companion", async () => {
  const f = await gitlabActions(); try {
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { snapshot: labSnapshot({ head: "a1", checksPending: true, mergeStateStatus: "BLOCKED", mergeWhenReady: "off" }) })]; });
    const status = await f.actions.status("workspace", `${REPO}#18`);
    assert.deepEqual(status.browser, { ready: true, reason: null });
    assert.equal(status.pr?.mergeWhenReady, false);
    const plan = await f.actions.prepare("workspace", `${REPO}#18`, "enable_mwr");
    assert.deepEqual(plan.prs[0].blockers, []);
    f.actions.savedMethod = () => "squash";
    const reply = await f.actions.confirm(plan.id, "target");
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(f.calls, ["auto on !18"]);
    assert.match(reply.result, /Auto-merge on for !18/, "forge-refs: a GitLab MR reads !18");
  } finally { await f.close(); }
});

test("When ready on a GitLab MR with no running pipeline says why up front: glab would merge it at once", async () => {
  const f = await gitlabActions(); try {
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { snapshot: labSnapshot({ head: "a1", checksPending: false, mergeStateStatus: "CLEAN", mergeWhenReady: "off" }) })]; });
    const plan = await f.actions.prepare("workspace", `${REPO}#18`, "enable_mwr");
    assert.deepEqual(plan.prs[0].blockers, [GITLAB_NO_PIPELINE]);
    assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});

test("Add reviewers on a GitLab MR asks by username and confirms from the MR's reviewers", async () => {
  const f = await gitlabActions(); try {
    const reviewers = { author: "alice", requested: [], teams: [], reviewed: [], complete: true };
    let asked: string[] = [];
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { snapshot: labSnapshot({ reviewDecision: "REVIEW_REQUIRED", reviewers }) })]; });
    const github = {
      observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot!, reviewers: { ...reviewers, requested: asked } }, error: null }])),
      requestReviewers: async (_p: Pr, logins: string[]) => { asked = logins; },
      offNow: () => "missing" as const, writeOffNow: () => "missing" as const,
    };
    const actions = new PrActions(f.store, github, { invalidate() {}, merge: async () => undefined }, new BrowserBridge());
    const reply = await actions.requestReviewers("workspace", `${REPO}#18`, ["jane.doe"]);
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(asked, ["jane.doe"]);
    await actions.close();
  } finally { await f.close(); }
});

test("reviewers in a GitLab snapshot: asked minus approved, approvers reviewed, the author", () => {
  const r = reviewersOf({ author: { username: "alice" }, reviewers: [{ username: "jane.doe" }, { username: "bob" }] }, { approved_by: [{ user: { username: "bob" } }] });
  assert.deepEqual(r, { author: "alice", requested: ["jane.doe"], teams: [], reviewed: ["bob"], complete: true });
  assert.equal(reviewersOf({ author: { username: "alice" } }, null)!.complete, false);
  assert.ok(reviewerLoginFits("jane.doe", true) && !reviewerLoginFits("example/backend", true) && reviewerLoginFits("example/backend", false));
});

test("register_pr takes a merge request URL in place of repo and number", () => {
  const input = registerPrRpc.input.parse({ agentId: "agent", url: `${URL}/-/merge_requests/18`, stack: "export" });
  assert.equal(input.url, `${URL}/-/merge_requests/18`);
  assert.equal(input.repo, undefined);
  assert.ok(registerPrRpc.input.parse({ agentId: "agent", repo: REPO, number: 18, stack: "export" }));
});

test("submissions: glab mr create's URL line is ownership evidence, in this workspace's project only", () => {
  const item = (command: string, output: string) => ({ type: "tool_call", status: "completed", detail: { type: "shell", command, output } });
  const output = `Creating merge request for feat-a into main in platform/web/app\n\n!18 Retry exports (feat-a)\n ${URL}/-/merge_requests/18\n`;
  assert.deepEqual(submittedPrs([item("glab mr create --fill --yes", output)], "agent", REPO), [{ repo: REPO, number: 18, agentId: "agent", branch: null }]);
  assert.deepEqual(submittedPrs([item("glab mr create --fill --yes", output.replace("platform/web/app/-", "platform/web/other/-"))], "agent", REPO), [], "another project's MR isn't ours");
  assert.deepEqual(submittedPrs([item("glab mr view 18", output)], "agent", REPO), [], "a view isn't a submission");
  assert.deepEqual(submittedPrs([item("echo 'glab mr create'", output)], "agent", REPO), [], "quoted text isn't a command");
});

test("agent text in mode gitlab names glab, never gh or Graphite", () => {
  const gitlab = { mode: "gitlab", reviewFix: null } as const;
  for (const text of [batchParagraph(gitlab), batchParagraph({ ...gitlab, reviewComments: "fix" }), batchInstructions(gitlab), checksLineFor(gitlab)]) {
    assert.match(text, /glab/);
    assert.doesNotMatch(text, /\bgh\b|Graphite|GitHub/, text);
  }
  assert.match(batchParagraph(gitlab), /glab mr create --draft --fill --yes/);
  assert.match(batchInstructions(gitlab), /tell the developer when GitLab didn't retarget its child/);
  assert.equal(checksLineFor({ mode: "github", reviewFix: null }), checksLine, "other modes keep their words");
  assert.equal(checksLineFor(gitlab), checksLineGitlab);
});

test("the polling nudge knows glab's pipeline watches; one look never nudges", async () => {
  process.env.FOLLOW_UP_HOOK_IMPORT = "1";
  // @ts-expect-error plain JS hook, generated into hook-source.ts
  const { pollsGitlab, pollsGithub } = await import("../server/agent-hook.mjs") as { pollsGitlab: (tool: string, input: unknown) => boolean; pollsGithub: (tool: string, input: unknown) => boolean };
  assert.ok(pollsGitlab("Bash", { command: "glab ci status --live" }));
  assert.ok(pollsGitlab("Bash", { command: "while true; do glab ci status; sleep 30; done" }));
  assert.ok(!pollsGitlab("Bash", { command: "glab ci status" }));
  assert.ok(!pollsGithub("Bash", { command: "glab ci status --live" }));
});

test("a GitLab stack's restack repair and Settings' rows say GitLab, and what isn't on GitLab yet", () => {
  const parent = mr(18, { snapshot: labSnapshot({ state: "MERGED", head: "a1", headBranch: "feat-a" }) });
  const child = mr(19, { parent: parent.key, snapshot: labSnapshot({ head: "b1", base: "feat-a" }) });
  const restack = tasksFor(workspace({ prs: [parent, child] })).find(t => t.kind === "restack");
  assert.match(restack!.title, /tell the developer if GitLab didn't retarget it/);
  const row = { repo: REPO, workflow: "default", workflowFrom: "rule", effective: "github", detected: null } as never;
  assert.match(repoWorkflowLine(row), /ships with GitLab · Graphite, merge queues and deploy checks aren't on GitLab yet/);
});

test("the Summary reads a linked GitLab MR through glab, never GitHub REST", async t => {
  const dir = await tempDir(t, "follow-glab-about-");
  const log = join(dir, "calls.log");
  const { liveSources } = await import("../server/about");
  const rest: string[] = [];
  const sources = liveSources(new SourceDirectory(async () => { throw new Error("mcpproxy not needed"); }), { rest: async (_repo: string, path: string) => { rest.push(path); return null; } }, async () => glabApi(env(log)));
  const open = await sources.pr(REPO, 18);
  assert.equal(open?.title, "Add retry to the export job");
  assert.equal(open?.state, "OPEN");
  assert.equal((await sources.pr(REPO, 19))?.state, "MERGED");
  assert.deepEqual(rest, [], "no GitHub read for a GitLab MR");
  assert.ok((await readFile(log, "utf8")).includes("projects/platform%2Fweb%2Fapp/merge_requests/18"));
});

test("a refusal's words skip glab's own notices: a deprecation warning first, \"!\" warning lines", async () => {
  const stderr = "DEPRECATION WARNING: an invented env variable is deprecated\n! an invented glab notice\nglab: 405 Method Not Allowed: merge request is not mergeable (HTTP 405)\n";
  const lab = new Gitlab(async () => ({}), Date.now, undefined, async () => { throw Object.assign(new Error("exit 1"), { stderr }); });
  await assert.rejects(lab.merge(mr(19), { head: "sha-19" }), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === "GitLab refused it: 405 Method Not Allowed: merge request is not mergeable (HTTP 405)");
});

test("a GitLab stack's row in the new view spells its noun out; a GitHub stack keeps \"PRs\"", () => {
  const lab = [mr(57, { stack: "Payload signatures" }), mr(58, { stack: "Payload signatures", parent: `${REPO}#57` })];
  const row = stackRows(lab, () => "pending").find(r => r.kind === "stack");
  assert.equal(row?.kind === "stack" ? row.words : null, "2 merge requests");
  const hub = [pr({ key: "example/app#1", number: 1, stack: "s" }), pr({ key: "example/app#2", number: 2, stack: "s", parent: "example/app#1" })];
  const hubRow = stackRows(hub, () => "pending").find(r => r.kind === "stack");
  assert.equal(hubRow?.kind === "stack" ? hubRow.words : null, "2 PRs");
});

// Review fixes on the GitLab writes (#621). A fake glab or a stub runner only; every host, path and number is invented.
const pipelineMr = (n: number, o: { pipelineSha?: string; running?: boolean } = {}) => ({ iid: n, title: `Change ${n}`, state: "opened", sha: `head${n}`, target_branch: "main", source_branch: `topic-${n}`, detailed_merge_status: "ci_still_running", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", pipeline: null, head_pipeline: o.running === false ? null : { id: 900 + n, status: "running", sha: o.pipelineSha ?? `head${n}` } });
const stubApi = (mrOf: (n: number) => object, reads: string[], rate?: () => { limit: number; remaining: number; resetAt: number }): GlabApi => async (_host, path) => {
  reads.push(path);
  const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
  const body: object = /pipelines\/\d+\/jobs/.test(path) ? [] : !m ? { default_branch: "main" } : m[2] === "/approvals" ? { approved: true, approvals_left: 0, approved_by: [] } : m[2] === "/discussions" ? [] : mrOf(Number(m[1]));
  const r = rate?.(); if (r) glabRates.set(body, r);
  return body;
};
const failing = (stderr: string, extra: object = {}) => async () => { throw Object.assign(new Error("exit 1"), { stderr, ...extra }); };

test("gitlab-merged-at-once-is-a-merge: When ready that GitLab merged at once counts as merged, and the stack's next MR still gets When ready", async () => {
  const f = await gitlabActions(); try {
    const running = { checksPending: true, checksRunning: true, mergeStateStatus: "BLOCKED", mergeWhenReady: "off" as const };
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { snapshot: labSnapshot({ head: "a1", headBranch: "feat-a", ...running }) }), mr(19, { parent: `${REPO}#18`, snapshot: labSnapshot({ head: "b1", headBranch: "feat-b", base: "feat-a", ...running }) })]; });
    f.github.autoMerge = async (p, o) => { f.calls.push(`auto ${o.enable ? "on" : "off"} !${p.number}`); return p.number === 18 ? { merged: true } : undefined; };
    const plan = await f.actions.prepare("workspace", `${REPO}#19`, "enable_mwr");
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(f.calls, ["auto on !18", "auto on !19"], "the next MR is still toggled");
    assert.match(reply.result, /Merged !18\./); assert.match(reply.result, /Auto-merge on for !19\./);
  } finally { await f.close(); }
});

test("gitlab-pause-spares-actions: during a rate-limit pause Merge and When ready read the last status, never 'An unread PR status'", async () => {
  const now = Date.parse("2026-01-01T10:00:00Z"), reads: string[] = [], ran: string[] = [];
  let limited = false;
  const lab = new Gitlab(stubApi(n => pipelineMr(n), reads), () => now, new Map(), async args => {
    if (limited) { limited = false; throw Object.assign(new Error("exit 1"), { stderr: "glab: 429 Too Many Requests (HTTP 429)\n" }); }
    ran.push(args.slice(0, 3).join(" ")); return JSON.stringify({ state: "opened" });
  });
  const target = mr(31, { snapshot: null });
  await lab.observe([target]);
  limited = true;
  await assert.rejects(lab.retarget(target, "main"), (e: unknown) => e instanceof GithubWriteError && !e.uncertain);
  assert.ok(lab.paceOf("gitlab.acme.dev").pace!.pausedUntil > now, "the 429 paused the host");
  const before = reads.length;
  const seen = (await lab.observe([target], { action: true })).get(target.key)!;
  // gitlab-pause-keeps-the-limited-line: the rate-limit line stays (Home keeps it, the print doesn't move), and it is
  // never a blocker.
  assert.match(seen.error ?? "", /^GitLab is rate-limiting requests; status as of/, "the pause's line stays on an action's read");
  assert.deepEqual(mergeBlockers({ ...target, snapshot: { ...seen.snapshot!, mergeStateStatus: "CLEAN", checksPending: false, checksRunning: false }, error: seen.error }), [], "the pause is never a blocker");
  await lab.autoMerge(target, { enable: true, head: "head31" });
  assert.equal(reads.length, before, "no read during the pause, When ready's check included");
  assert.deepEqual(ran, ["api --method PUT"], "the write is sent");
  assert.match((await lab.observe([target], { background: true, fresh: new Set([target.key]) })).get(target.key)!.error!, /rate-limiting/, "a Refresh still says the status is old");
});

test("gitlab-write-network-error-never-pauses: a status number inside the URL of a network error neither pauses the host nor reads as a 429", async () => {
  const now = Date.parse("2026-01-01T10:00:00Z");
  const stderr = 'glab: Put "https://gitlab.acme.dev/api/v4/projects/svc-429%2Fapp/merge_requests/429/merge": dial tcp 10.0.0.9:443: connect: connection reset by peer\n';
  const lab = new Gitlab(async () => ({}), () => now, new Map(), failing(stderr));
  await assert.rejects(lab.merge(mr(429), { head: "h" }), (e: unknown) => e instanceof GithubWriteError && e.uncertain && !/rate-limiting/.test(e.message));
  assert.ok(!(lab.paceOf("gitlab.acme.dev").pace!.pausedUntil > now), "a network error never pauses the host");
});

test("gitlab-when-ready-needs-the-head-pipeline: a pipeline on an old head counts as none, so When ready refuses and sends no PUT", async () => {
  let now = Date.parse("2026-01-01T10:00:00Z"), remaining = 12;
  const reads: string[] = [], ran: string[] = [];
  const lab = new Gitlab(stubApi(n => pipelineMr(n, { pipelineSha: "old-head" }), reads, () => ({ limit: 100, remaining, resetAt: now + 50_000 })), () => now, new Map(), async args => { ran.push(args.join(" ")); return "{}"; });
  const target = mr(32, { snapshot: null });
  await lab.observe([target]);
  now += 20_000;
  const refused = (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === GITLAB_NO_PIPELINE;
  await assert.rejects(lab.autoMerge(target, { enable: true, head: "head32" }), refused, "under the reserve, from the recent read");
  remaining = 60;
  await assert.rejects(lab.autoMerge(target, { enable: true, head: "head32" }), refused, "from a fresh read");
  assert.deepEqual(ran, [], "no PUT");
  const f = await gitlabActions(); try {
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { snapshot: labSnapshot({ head: "a1", checksPending: true, checksRunning: true, checksHead: "old-head", mergeStateStatus: "BLOCKED", mergeWhenReady: "off" }) })]; });
    const plan = await f.actions.prepare("workspace", `${REPO}#18`, "enable_mwr");
    assert.deepEqual(plan.prs[0].blockers, [GITLAB_NO_PIPELINE], "the confirm says so up front");
  } finally { await f.close(); }
});

test("gitlab-merge-gateway-is-uncertain: a 502 or 504 on the merge PUT is uncertain, and a stack's child never retries a 429", async () => {
  for (const status of ["502 Bad Gateway", "504 Gateway Timeout"]) {
    const lab = new Gitlab(async () => ({}), Date.now, new Map(), failing(`glab: ${status} (HTTP ${status.slice(0, 3)})\n`));
    await assert.rejects(lab.merge(mr(18), { head: "h" }), (e: unknown) => e instanceof GithubWriteError && e.uncertain && /did not confirm the merge/.test(e.message), status);
  }
  const limited = await new Gitlab(async () => ({}), Date.now, new Map(), failing("glab: 429 Too Many Requests (HTTP 429)\n")).merge(mr(19), { head: "b1" }).catch(e => e);
  const f = await gitlabActions(); try {
    f.github.merge = async (p, o) => { f.calls.push(`merge !${p.number} ${o.method} ${o.head}`); if (p.number === 19) throw limited; };
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "failed", reply.result);
    assert.deepEqual(f.calls, ["merge !18 null a1", "retarget !19 main", "merge !19 null b1"], "one try at the child: the host is paused");
    assert.match(reply.result, /rate-limiting/);
  } finally { await f.close(); }
});

test("gitlab-write-error-words: 'context deadline exceeded' is uncertain; 'no such host' is certain and says GitLab wasn't reached", async () => {
  const deadline = new Gitlab(async () => ({}), Date.now, new Map(), failing('glab: Put "https://gitlab.acme.dev/api/v4/projects/platform%2Fweb%2Fapp/merge_requests/18/merge": context deadline exceeded\n'));
  await assert.rejects(deadline.merge(mr(18), { head: "h" }), (e: unknown) => e instanceof GithubWriteError && e.uncertain && /did not confirm the merge/.test(e.message));
  const nohost = new Gitlab(async () => ({}), Date.now, new Map(), failing('glab: Put "https://gitlab.acme.dev/api/v4/projects/platform%2Fweb%2Fapp/merge_requests/18/merge": dial tcp: lookup gitlab.acme.dev: no such host\n'));
  await assert.rejects(nohost.merge(mr(18), { head: "h" }), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === "Couldn't reach gitlab.acme.dev (no such host), so nothing was merged. Check the host name and the network.");
});

test("gitlab-write-certain-only-with-evidence: a write is certain only on a 4xx or when GitLab wasn't reached; every other error is uncertain", async () => {
  const fails = (stderr: string, extra: object = {}) => new Gitlab(async () => ({}), Date.now, new Map(), failing(stderr, extra)).merge(mr(18), { head: "h" }).then(() => null as unknown as GithubWriteError, e => e as GithubWriteError);
  const put = 'glab: Put "https://gitlab.acme.dev/api/v4/projects/platform%2Fweb%2Fapp/merge_requests/18/merge":';
  for (const stderr of [`${put} EOF`, `${put} unexpected EOF`, `${put} http2: server sent GOAWAY and closed the connection; LastStreamID=1`, `${put} stream error: stream ID 3; INTERNAL_ERROR`,
    `${put} write tcp 10.0.0.9:51234->10.0.0.10:443: write: broken pipe`, "glab: an invented message glab never printed before",
    "glab: 500 Internal Server Error (HTTP 500)", "glab: 502 Bad Gateway (HTTP 502)", "glab: 503 Service Unavailable (HTTP 503)", "glab: 504 Gateway Timeout (HTTP 504)"]) {
    const e = await fails(`${stderr}\n`);
    assert.ok(e instanceof GithubWriteError && e.uncertain && /did not confirm the merge/.test(e.message), `uncertain: ${stderr} -> ${e?.message}`);
  }
  for (const [stderr, words] of [["glab: 409 Conflict: SHA does not match HEAD of source branch (HTTP 409)", /^GitLab refused it: 409 Conflict/], ["glab: 405 Method Not Allowed (HTTP 405)", /^GitLab refused it: 405/], ["glab: 422 Unprocessable Entity", /^GitLab refused it: 422/]] as const) {
    const e = await fails(`${stderr}\n`);
    assert.ok(e instanceof GithubWriteError && !e.uncertain && words.test(e.message), `certain: ${stderr} -> ${e?.message}`);
  }
  const limited = await fails("glab: 429 Too Many Requests (HTTP 429)\n");
  assert.ok(limited.limited && !limited.uncertain, "429 stays limited");
  const refused = await fails(`${put} dial tcp 10.0.0.10:443: connect: connection refused\n`);
  assert.ok(!refused.uncertain && refused.message === "Couldn't reach gitlab.acme.dev (connection refused), so nothing was merged. Check the host name and the network.", refused.message);
  const nohost = await fails(`${put} dial tcp: lookup gitlab.acme.dev: no such host\n`);
  assert.ok(!nohost.uncertain && /^Couldn't reach gitlab\.acme\.dev \(no such host\)/.test(nohost.message));
  const missing = await fails("", { code: "ENOENT" });
  assert.ok(!missing.uncertain && /glab isn't installed/.test(missing.message));
});

test("gitlab-pause-keeps-the-limited-line: during a pause the rate-limit line stays in the store and never blocks Merge or When ready", async () => {
  const f = await gitlabActions(); try {
    const line = "GitLab is rate-limiting requests; status as of 10:00 UTC";
    await f.store.mutate(s => { s.workspaces[0].prs = [mr(18, { error: line, snapshot: labSnapshot({ head: "a1", checksPending: true, checksRunning: true, mergeStateStatus: "BLOCKED", mergeWhenReady: "off" }) })]; });
    const plan = await f.actions.prepare("workspace", `${REPO}#18`, "enable_mwr");
    assert.deepEqual(plan.prs[0].blockers, [], "the pause is no blocker");
    assert.equal((await f.store.snapshot()).workspaces[0].prs[0].error, line, "Home keeps the rate-limit line");
    const reply = await f.actions.confirm(plan.id, "target");
    assert.equal(reply.state, "submitted", reply.result);
    assert.deepEqual(mergeBlockers(mr(18, { error: line })), [], "Merge either");
  } finally { await f.close(); }
});

test("pause-gates-read-the-real-error: during a pause Needs you keeps Merge and Merge-ready, and Add reviewers; GitHub's errors read as before", () => {
  const line = `${GITLAB_LIMITED} 10:00 UTC`;
  const ready = mr(18, { error: line });
  assert.ok(mergeReady(ready, workspace({ prs: [ready] })), "Merge-ready stays");
  assert.ok(needsYou(workspace({ prs: [ready] })).some(i => i.kind === "merge"), "Needs you keeps Merge");
  const bare = mr(19, { error: line, snapshot: labSnapshot({ reviewDecision: "REVIEW_REQUIRED", reviewers: { author: "alice", requested: [], teams: [], reviewed: [], complete: true } }) });
  assert.ok(noReviewers(bare), "a paused MR with nobody asked still asks for reviewers");
  // With no pause the gates read exactly the raw error: GitHub's output can't move.
  for (const error of [null, "", "GitHub's API limit for this account is used up", "Merge request unavailable"]) assert.equal(realPrError(error), error || null);
  assert.ok(!noReviewers({ ...bare, error: "Merge request unavailable" }));
});

// pause-gates-read-the-real-error (invariant 335's pause clause): a PR's or an observation's raw error, read anywhere
// but display and copies, takes the pause's line as a failed read. Every `\w+.error` read in shared/ and server/ is
// flagged (assignments, strings, comments and realPrError/realError reads aside) unless an entry below says why.
// An entry: the file, the receivers, optionally the one line it covers, and why.
const RAW_ERROR_ALLOWED: [file: RegExp, receivers: string[], line: RegExp | null, why: string][] = [
  // Display and copies of a PR's error (the line is what a person or an agent reads).
  [/^shared\/presentation\.ts$/, ["pr"], /Last checked/, "display: the 'Last checked' hint"],
  [/^shared\/send-decision\.ts$/, ["prUnread"], /waits until GitHub answers/, "display: the wait's words"],
  [/^server\/engine\.ts$/, ["observed", "observation"], null, "copies an observation into the stored PR"],
  [/^shared\/list-trust\.ts$/, ["v"], /listReplyShape|v\.error === null/, "the list trust path's shape check: the worker's error line's type, not a PR error"],
  [/^server\/engine\.ts$/, ["seen", "p"], /seen\.error === p\.error/, "compares stored and observed (a copy check)"],
  [/^server\/pr-actions\.ts$/, ["observed"], /p\.error = observed\.error/, "copies an observation into the stored PR"],
  [/^server\/pr-actions\.ts$/, ["observed"], /allAssigned/, "the confirm read after a review request: a paused read is no confirmation"],
  [/^server\/pr-actions\.ts$/, ["o", "p"], /observed\.get\(p\.key\)/, "copies an observation into the Pull requests page's chain"],
  [/^shared\/pr-inbox\.ts$/, ["v"], /noun: inbox\.noun\.Many/, "display: the Pull requests page's read error, for agents (not a PR's)"],
  [/^server\/pr-inbox\.ts$/, ["prev", "github"], /waitUntil/, "the Pull requests page's own read error, carried from one read to the next (not a PR's)"],
  [/^server\/agent-actions\.ts$/, ["p"], /error: p\.error/, "copy: the agent's PR row shows the line"],
  [/^server\/mcp\.mjs$/, ["p"], /error: p\.error/, "copy: the agent's PR row shows the line"],
  [/^shared\/model\.ts$/, ["pr"], /error: null/, "the schema clears a merged PR's stored error"],
  [/^shared\/status-invariants\.ts$/, ["p"], /stores "/, "checks the stored text the schema clears"],
  [/^server\/report-issue-adapter\.ts$/, ["p"], null, "the report's refresh-error count and copies"],
  // The readers' own state: the print and stand-ins keep the line (gitlab-pause-keeps-the-limited-line).
  [/^server\/gitlab\.ts$/, ["last", "value"], null, "the reader's copies and print keep the line; a read with it isn't recent"],
  [/^server\/github\.ts$/, ["p", "last", "value", "observed"], null, "GitHub's reader: only GitHub PRs, which never carry the pause line"],
  // Not a PR or an observation.
  [/./, ["console"], null, "logging"],
  [/^shared\/optimistic-answers\.ts$/, ["p"], null, "an answer's send error"],
  [/^server\/(browser-bridge|linear-queue)\.ts$/, ["last"], null, "Graphite's browser reply; a Linear file read"],
  [/^(shared\/send-to-paseo|server\/release-notes)\.ts$|^server\/update-watchdog\.mjs$/, ["row", "plugin", "mine", "preview"], null, "a plugin's install row"],
  [/^server\/(inbox|turn-events)\.ts$/, ["o", "outcome"], null, "a message send's or a turn's outcome"],
  [/^shared\/status\.ts$/, ["outcome"], /quotaStop\(|conversationFull\(/, "a failed turn's error text, read for a provider's usage-limit stop (invariant 494) or a full conversation; not a PR's"],
  [/^shared\/full-conversation\.ts$/, ["mine"], /mine\.state/, "Smart Session's compaction record: why it failed, never a PR"],
  [/^server\/full-conversations\.ts$/, ["over"], /over\?\.kind === "failed"/, "how the agent's own /compact turn ended, never a PR"],
  [/^(shared\/(home|brief|turn|created|ask|history|linked-extract|pr-stats-page)|server\/(local-titles|spec|submissions|turn-timeline|turn-events|codex-hooks))\.ts$/, ["it", "s", "v", "item", "card", "message", "page"], null, "a turn's or tool call's error, a stats sync"],
  [/^shared\/nobody\.ts$/, ["lastRead"], null, "Compass's last read"],
  [/^server\/source-hosts\.ts$/, ["s", "res"], null, "the agent reader's stream and its round's results: a Claude turn's own error"],
  [/^server\/ask\.ts$/, ["v", "planned", "g", "s"], null, "Ask: a call's validation, its plan or a lookup of a source, never a PR"],
  [/^(server|shared)\/source-setup\.ts$/, ["p", "check", "o"], null, "setup by conversation: a source's probe, check or read, never a PR"],
  [/^(server|shared)\/connect-tools\.ts$/, ["w"], null, "the connect card: why a source's test read failed, never a PR"],
  [/^server\/secret-requests\.ts$/, ["checked", "valid"], null, "a secret's name or value check (the kit's validate), in the error naming the secret, never a PR"],
  [/^server\/secret-gives\.ts$/, ["valid"], null, "a given secret's value check (the kit's validate), in the error naming the secret, never a PR"],
  [/^server\/secret-core\/store\.ts$/, ["name", "value"], null, "the vendored secret store's name and value checks (paseo-plugin-kit), never a PR"],
  [/^server\/engine\.ts$/, ["o"], /o\.error \|\| !o\.snapshot/, "the read right before an archive (invariant 1223.2) fails closed: any error, the pause line too, means the PR was not read"],
  [/^server\/archive-review\.ts$/, ["out", "run", "r"], null, "a review job's failure, in the run's own words: never a PR"],
  [/^server\/engine\.ts$/, ["o", "p"], /^ {4}const news = |const o = news\(p\)/, "copy: a resting workspace's PR that tell_me_when waits on keeps what the reader said, the pause line too"],
  [/^server\/engine\.ts$/, ["acknowledgmentError"], null, "a batch's acknowledgment refusal, in its result text"],
  [/^server\/report-issue\/diagnostics\.ts$/, ["target"], null, "a console patch"],
  [/^server\/overseer\.ts$/, ["s", "now"], /if \(!s\.error\) return s;|now\.agentId !== s\.agentId/, "why the Assistant's last start failed, never a PR"],
  [/^server\/fleet\.ts$/, ["f"], /failed\.map/, "why another host's Dispatch refused a queued start, as the app reported it, never a PR"],
  [/^server\/held-plans\.ts$/, ["end"], null, "how a start queued for another host ended there, never a PR"],
  [/^server\/telegram-voice\.ts$/, ["recording"], null, "the dictation engine's recording result: a transcription's failure, never a PR"],
  [/./, ["r", "result", "reply", "answer", "failed", "failure", "e", "j", "c", "l", "next", "after", "cursor", "read", "gh", "asked", "a", "sub", "this", "meta", "members", "m",
    "engine", "snap", "status", "rank", "parsed", "i", "d", "shape", "view", "st", "catalog", "children", "history", "page"], null, "job, RPC, tool, fetch and history results: never a PR in this codebase"],
];
test("pause-gates-read-the-real-error: no raw .error read across shared/ and server/ outside display and copies", async () => {
  // Strings go, but a template's `${…}` stays: an expression in a template is code (status-invariants read one).
  const strip = (l: string) => l.replace(/`(?:\\.|[^`\\])*`/g, t => ` ${[...t.matchAll(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)].map(m => m[1]).join(" ")} `)
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/\breal(?:Pr)?Error\(\w+\??\.error\)/g, "");
  const files = (await Promise.all(["shared", "server"].map(d => files_(d)))).flat().filter(f => /\.(?:ts|mjs)$/.test(f));
  const found: string[] = [];
  for (const file of files) (await readFile(join(ROOT, file), "utf8")).split("\n").forEach((line, i) => {
    const code = strip(line);
    if (/^\s*(?:\/\/|\*)/.test(code)) return;
    for (const m of code.matchAll(/\b(\w+)\??\.error\b(?!\s*=(?!=))/g)) {
      if (RAW_ERROR_ALLOWED.some(([f, receivers, only]) => f.test(file) && receivers.includes(m[1]!) && (!only || only.test(line)))) continue;
      found.push(`${file}:${i + 1}: ${m[0]} in ${line.trim().slice(0, 80)}`);
    }
  });
  assert.deepEqual(found, [], "gate on realPrError(…) (shared/pr-error.ts), or add an entry saying why it is display or a copy");
});
const files_ = async (dir: string): Promise<string[]> => (await (await import("node:fs/promises")).readdir(join(ROOT, dir), { recursive: true })).map(f => join(dir, String(f)));
