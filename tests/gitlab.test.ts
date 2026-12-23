import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { REFRESH_REUSE_MS, glabInclude, glabRates, glabRetryAfterMs, Gitlab, GlabError, LIMIT_PAUSE_MAX_MS, LIMIT_PAUSE_MS, checksOf, glabApi, glabArgs, glabStatus, mergeState, notesPrint, pipelinePrint, reviewDecision, FULL_READ_MS, threadsOf, type GlabApi } from "../server/gitlab";
import { Github } from "../server/github";
import { GITLAB_RESERVE, PACE_QUIET_MS, PACE_START, POLL_IDLE_MS, RECENT_CHANGE_MS, TICK_MS, paceKey } from "../shared/poll";
import type { GithubApi } from "../server/github-api";
import { parsePrRef } from "../shared/check-watch";
import { prLink } from "../shared/presentation";
import { viaGraphite } from "../shared/pr-actions";
import { snapshotSchema } from "../shared/model";
import { rm, tempDir } from "./support/store-temp-dir";
import { clock, pr, snapshot } from "./fixtures";
import { checkedApi } from "./support/checked-graphql";

// gitlab-reads-load-on-demand (invariant 335): GitLab merge requests are read through glab into the same Snapshot as
// GitHub's PRs, by a reader loaded only when a GitLab PR is observed. Fixtures and a fake glab only (FOLLOW_UP_GLAB_BIN).
const ROOT = join(import.meta.dirname, "..");
const FAKE = join(ROOT, "tests/fixtures/fake-glab.mjs");
const FIXTURE = join(ROOT, "tests/fixtures/glab/acme-mrs.json");
const REPO = "gitlab.acme.dev/platform/web/app";
const mr = (number: number, patch = {}) => pr({ key: `${REPO}#${number}`, repo: REPO, number, snapshot: null, ...patch });
const fake = (env: NodeJS.ProcessEnv = {}) => glabApi({ ...process.env, FOLLOW_UP_GLAB_BIN: FAKE, FAKE_GLAB_FIXTURE: FIXTURE, ...env });

test("a merge request maps onto GitHub's Snapshot through the fake glab", async () => {
  const lab = new Gitlab(fake(), () => clock);
  const seen = await lab.observe([mr(18), mr(19)]);
  const open = seen.get(`${REPO}#18`)!;
  assert.equal(open.error, null);
  const s = snapshotSchema.parse(open.snapshot);
  assert.equal(s.prWorkflow, "gitlab");
  assert.equal(s.state, "OPEN"); assert.equal(s.head, "a1b2c3d4"); assert.equal(s.base, "main"); assert.equal(s.trunk, "main");
  assert.equal(s.headBranch, "feature/export-retry"); assert.equal(s.url, "https://gitlab.acme.dev/platform/web/app/-/merge_requests/18");
  assert.equal(s.reviewDecision, "REVIEW_REQUIRED");
  assert.equal(s.mergeStateStatus, "BLOCKED");
  assert.deepEqual(s.threads, [{ id: "d-open", updatedAt: "2026-01-01T09:12:00Z" }], "only unresolved resolvable discussions are threads");
  assert.deepEqual(s.failedChecks, ["unit"]); assert.deepEqual(s.otherFailedChecks, ["flaky-e2e"], "an allow_failure job is optional");
  assert.equal(s.checksPending, false); assert.equal(s.checksSeen, 3, "a manual job counts as nothing reported");
  assert.equal(s.checksHead, "a1b2c3d4"); assert.equal(s.mergeWhenReady, "off"); assert.equal(s.complete, true);
  const merged = snapshotSchema.parse(seen.get(`${REPO}#19`)!.snapshot);
  assert.equal(merged.state, "MERGED"); assert.equal(merged.mergeCommit, "c0ffee12"); assert.equal(merged.reviewDecision, "APPROVED");
  assert.equal(merged.closedAt, "2026-01-01T08:00:00Z");
  assert.deepEqual(seen.get(`${REPO}#18`)!.snapshot!.observedAt, new Date(clock).toISOString());
});

test("glab runs with an argument array, the host and the project path encoded once", async () => {
  const calls: [string, string][] = [];
  const api: GlabApi = async (host, path) => { calls.push([host, path]); throw new GlabError("boom", 500); };
  await new Gitlab(api, () => clock).observe([mr(18)]);
  assert.deepEqual(calls[0], ["gitlab.acme.dev", "projects/platform%2Fweb%2Fapp/merge_requests/18"]);
});

test("a settled merge request is read alone; only a change reads approvals, discussions and jobs", async t => {
  let now = clock;
  const dir = await tempDir(t, "fake-glab-");
  const log = join(dir, "calls.log");
  const lab = new Gitlab(fake({ FAKE_GLAB_LOG: log }), () => now);
  await lab.observe([mr(18)]);
  const first = lab.stats.calls;
  assert.equal(first, 6, "MR, project, approvals, discussions, jobs, and who is signed in (once an hour per host)");
  now += 5 * 60_000; // inside FULL_READ_MS
  const again = await lab.observe([mr(18)], { background: true });
  assert.equal(lab.stats.calls - first, 3, "the MR, its approvals, and its discussions (it has an unresolved thread)");
  assert.equal(again.get(`${REPO}#18`)!.snapshot!.observedAt, new Date(now).toISOString());
  await lab.observe([mr(18)], { fresh: new Set([`${REPO}#18`]) });
  assert.equal(lab.stats.calls - first, 3 + 3, "a fresh read: the MR, approvals and discussions; the finished pipeline's jobs and the project's branch stand");
  assert.match(await readFile(log, "utf8"), /^api -i --hostname gitlab\.acme\.dev projects\/platform%2Fweb%2Fapp\/merge_requests\/18$/m);
});

test("merged-stays-merged: an MR marked merged at the click is read once more for its merge commit, then final", async () => {
  const lab = new Gitlab(fake(), () => clock);
  const clicked = mr(19, { snapshot: snapshot({ state: "MERGED", prWorkflow: "gitlab", complete: true, closedAt: null }) });
  const read = (await lab.observe([clicked], { background: true })).get(clicked.key)!.snapshot!;
  assert.equal(read.mergeCommit, "c0ffee12"); assert.notEqual(read.closedAt, null);
  const skipped = lab.stats.skipped; await lab.observe([{ ...clicked, snapshot: read }], { background: true });
  assert.equal(lab.stats.skipped, skipped + 1, "final");
});

test("a final merged MR isn't read again; a failure never blanks a known one; a missing MR says so", async () => {
  const lab = new Gitlab(fake(), () => clock);
  const final = mr(19, { snapshot: snapshot({ state: "MERGED", prWorkflow: "gitlab", complete: true }) });
  await lab.observe([final], { background: true });
  assert.equal(lab.stats.calls, 0);
  const gone = await lab.observe([mr(77)]);
  assert.deepEqual(gone.get(`${REPO}#77`), { snapshot: null, error: "Merge request unavailable; check access and its number" });
  const known = mr(18, { snapshot: snapshot({ prWorkflow: "gitlab", title: "Known" }) });
  const down = new Gitlab(async () => { throw new GlabError("timeout", null); }, () => clock);
  const kept = (await down.observe([known])).get(known.key)!;
  assert.equal(kept.snapshot?.title, "Known");
  assert.match(kept.error!, /GitLab status unavailable/);
  const missing = new Gitlab(fake({ FOLLOW_UP_GLAB_BIN: join(ROOT, "tests/fixtures/no-such-glab") }), () => clock);
  assert.match((await missing.observe([mr(18)])).get(`${REPO}#18`)!.error!, /glab isn't installed/);
});

test("gitlab-hot-reads-cost-two-calls: a hot MR with nothing changed costs the MR and its approvals; approvals and resolves show the next tick", async t => {
  let now = clock;
  const dir = await tempDir(t, "fake-glab-");
  const log = join(dir, "calls.log"), fixture = join(dir, "mrs.json");
  const data = JSON.parse(await readFile(FIXTURE, "utf8"));
  const MR = "gitlab.acme.dev projects/platform%2Fweb%2Fapp/merge_requests/18";
  const sha = data[MR].sha;
  // gitlab.com moves no MR field on an approval or a resolve (checked live): the fixture moves none either.
  const save = (patch: Record<string, unknown> = {}, parts: Record<string, unknown> = {}) => { Object.assign(data[MR], patch); for (const [k, v] of Object.entries(parts)) data[`${MR}/${k}`] = v; return writeFile(fixture, JSON.stringify(data)); };
  await save({ head_pipeline: { id: 701, sha, status: "running" }, updated_at: "2026-01-02T10:00:00Z", user_notes_count: 2 }, { discussions: [] });
  const lab = new Gitlab(fake({ FAKE_GLAB_LOG: log, FAKE_GLAB_FIXTURE: fixture }), () => now);
  const lines = async () => (await readFile(log, "utf8")).trim().split("\n");
  const key = `${REPO}#18`, hot = { background: true, hot: new Set([key]) };
  const tick = async () => { const n = (await lines()).length; now += 15_000; const o = (await lab.observe([mr(18)], hot)).get(key)!; return { o, read: (await lines()).slice(n) }; };
  await lab.observe([mr(18)]);
  for (let i = 0; i < 3; i++) {
    const { read } = await tick();
    assert.equal(read.length, 3, "while the pipeline runs: MR, approvals, jobs");
    assert.ok(!read.some(l => /discussions/.test(l)), "no unresolved thread: discussions are kept");
  }
  await save({ head_pipeline: { id: 701, sha, status: "failed" } });
  assert.equal((await tick()).read.length, 3, "the pipeline ended: its jobs once more");
  const settled = await tick();
  assert.equal(settled.read.length, 2, "hot, nothing changed: the MR and its approvals");
  assert.equal(settled.o.snapshot!.checksRunning, false);
  // An approval that moves no MR field shows the next tick.
  await save({}, { approvals: { approved: true, approvals_required: 1, approvals_left: 0, approved_by: [{ user: { username: "invented-reviewer" } }] } });
  assert.equal((await tick()).o.snapshot!.reviewDecision, "APPROVED");
  // A new thread moves user_notes_count: read the next tick.
  const open = [{ id: "d-new", notes: [{ resolvable: true, resolved: false, created_at: "2026-01-02T11:00:00Z", updated_at: "2026-01-02T11:00:00Z", id: 950, body: "An invented note." }] }];
  await save({ user_notes_count: 3 }, { discussions: open });
  assert.equal((await tick()).o.snapshot!.threads.length, 1);
  // While a thread is open its discussions are read each tick, so a resolve that moves no MR field shows the next one.
  assert.ok((await tick()).read.some(l => /discussions/.test(l)));
  await save({}, { discussions: [{ ...open[0], notes: [{ ...open[0].notes[0], resolved: true }] }] });
  assert.deepEqual((await tick()).o.snapshot!.threads, []);
  assert.equal((await tick()).read.length, 2, "resolved: back to two calls");
  // The backstop: a full read at least every FULL_READ_MS.
  now += FULL_READ_MS;
  assert.ok((await tick()).read.some(l => /discussions/.test(l)), "the 10-minute full read");
});

test("gitlab-rate-limit-pauses-the-host: a 429 keeps every snapshot, pauses the host and backs off", async t => {
  let now = clock;
  const dir = await tempDir(t, "fake-glab-");
  const log = join(dir, "calls.log"), limit = join(dir, "limited");
  const calls = async () => (await readFile(log, "utf8")).trim().split("\n").length;
  const lab = new Gitlab(fake({ FAKE_GLAB_LOG: log, FAKE_GLAB_RATE_LIMIT: limit }), () => now);
  const first = await lab.observe([mr(18), mr(19)]);
  const title = first.get(`${REPO}#18`)!.snapshot!.title;
  await writeFile(limit, "");
  now += 10 * 60_000;
  const before = await calls();
  const limited = await lab.observe([mr(18), mr(19), mr(20)], { fresh: new Set([`${REPO}#18`, `${REPO}#19`, `${REPO}#20`]) });
  assert.equal(limited.get(`${REPO}#18`)!.snapshot!.title, title, "nothing blanked");
  assert.match(limited.get(`${REPO}#18`)!.error!, /^GitLab is rate-limiting requests; status as of \d\d:\d\d UTC$/, "a known MR says how old its status is");
  assert.equal(limited.get(`${REPO}#18`)!.snapshot!.observedAt, first.get(`${REPO}#18`)!.snapshot!.observedAt, "and keeps it");
  assert.match(limited.get(`${REPO}#20`)!.error!, /API limit for this account is reached; Follow-up reads again after \d\d:\d\d UTC/);
  assert.ok(await calls() - before <= 3, "only the reads already in flight when the 429 came (one batch)");
  const paused = await calls();
  now += LIMIT_PAUSE_MS - 1_000;
  await lab.observe([mr(18), mr(19)], { fresh: new Set([`${REPO}#18`, `${REPO}#19`]) });
  assert.equal(await calls(), paused, "no read on the host during the pause, even a fresh one");
  now += 2_000;
  await lab.observe([mr(18)], { fresh: new Set([`${REPO}#18`]) });
  assert.equal(await calls(), paused + 1, "after the pause: one try");
  now += LIMIT_PAUSE_MS + 1_000;
  await lab.observe([mr(18)], { fresh: new Set([`${REPO}#18`]) });
  assert.equal(await calls(), paused + 1, "a repeated 429 doubles the pause");
  now += LIMIT_PAUSE_MS;
  await rm(limit);
  const back = await lab.observe([mr(18)], { fresh: new Set([`${REPO}#18`]) });
  assert.equal(back.get(`${REPO}#18`)!.error, null, "the line goes with the first read after the pause");
  assert.equal(back.get(`${REPO}#18`)!.snapshot!.title, title);
  assert.ok(LIMIT_PAUSE_MAX_MS <= 15 * 60_000);
  assert.ok(lab.stats.limited > 0);
});

test("glab's own shapes (1.132.0): a host with a port goes in GITLAB_HOST, the update check is off, errors carry HTTP status", async () => {
  assert.deepEqual(glabArgs("gitlab.acme.dev", "projects/x", {}).args, ["api", "--hostname", "gitlab.acme.dev", "projects/x"]);
  const ported = glabArgs("gitlab.acme.dev:8443", "projects/x", { GITLAB_HOST: "other.example" });
  assert.deepEqual(ported.args, ["api", "projects/x"], "glab refuses --hostname with a port");
  assert.equal(ported.env.GITLAB_HOST, "gitlab.acme.dev:8443");
  assert.equal(glabArgs("gitlab.acme.dev", "p", {}).env.GLAB_CHECK_UPDATE, "false", "glab never asks gitlab.com for updates");
  assert.equal(glabArgs("gitlab.acme.dev:8443", "p", {}).env.GLAB_SEND_TELEMETRY, "false", "glab sends no usage event per call");
  const prompt = glabArgs("gitlab.acme.dev", "p", {}).env;
  assert.equal(prompt.GLAB_NO_PROMPT, "1"); assert.equal(prompt.NO_PROMPT, undefined, "the deprecated name puts a warning ahead of every error");
  assert.equal(glabStatus("glab: 404 Project Not Found (HTTP 404)\n"), 404);
  assert.equal(glabStatus("glab: Retry later (HTTP 429)\nglab: rate limited, retry after 30s\n"), 429);
  assert.equal(glabStatus("glab: HTTP 429\n"), 429, "1.132.0's rate limit line has no message");
  assert.equal(glabStatus("error parsing --hostname: invalid hostname."), null);
  await assert.rejects(fake()("gitlab.acme.dev:8443", "projects/platform%2Fapp/merge_requests/5"), (e: GlabError) => e.status === 401 && /401 Unauthorized/.test(e.message));
  await assert.rejects(fake()("gitlab.acme.dev", "projects/platform%2Fweb%2Fapp/merge_requests/77"), (e: GlabError) => e.status === 404);
  const known = mr(5, { key: "gitlab.acme.dev:8443/platform/app#5", repo: "gitlab.acme.dev:8443/platform/app", snapshot: snapshot({ prWorkflow: "gitlab" }) });
  assert.match((await new Gitlab(fake(), () => clock).observe([known])).get(known.key)!.error!, /check glab authentication/);
});

test("glab-status-only-from-glab: a status in a network error's URL never pauses the host or blanks a known MR", async t => {
  const net = [
    'glab: Get "https://gitlab.acme.dev/api/v4/projects/svc-404%2Fapp/merge_requests/429": dial tcp: lookup gitlab.acme.dev: no such host',
    'glab: Get "https://gitlab.acme.dev:8443/api/v4/projects/platform%2Fapp/merge_requests/404/approvals": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
    "glab: read tcp 10.20.30.40:51429->10.20.30.41:443: read: connection reset by peer",
  ];
  for (const line of net) assert.equal(glabStatus(line), null, line);
  assert.equal(glabStatus("glab: 404 Project Not Found (HTTP 404)"), 404);
  assert.equal(glabStatus("404 Not Found"), 404, "a status that leads the line is glab's");
  assert.equal(glabStatus("glab: HTTP 429\n"), 429);
  const dir = await tempDir(t, "net-glab-");
  const bin = join(dir, "glab"), log = join(dir, "calls.log");
  await writeFile(bin, `#!/bin/sh\necho x >> ${JSON.stringify(log)}\necho ${JSON.stringify(net[0])} >&2\nexit 1\n`, { mode: 0o755 });
  const lab = new Gitlab(glabApi({ ...process.env, FOLLOW_UP_GLAB_BIN: bin }), () => clock);
  const known = mr(429, { snapshot: snapshot({ prWorkflow: "gitlab", title: "Known" }) });
  const first = (await lab.observe([known], { fresh: new Set([known.key]) })).get(known.key)!;
  assert.equal(first.snapshot?.title, "Known", "a network error never blanks a known MR");
  assert.match(first.error!, /GitLab status unavailable/);
  assert.equal(lab.stats.limited, 0, "nor pauses the host");
  const calls = (await readFile(log, "utf8")).trim().split("\n").length;
  await lab.observe([known], { fresh: new Set([known.key]) });
  assert.ok((await readFile(log, "utf8")).trim().split("\n").length > calls, "the next read goes out");
});

test("checks: a pipeline on another commit is nothing reported yet; a fresh pipeline with no jobs is running", () => {
  assert.deepEqual(checksOf({ sha: "new", head_pipeline: { id: 1, sha: "old", status: "success" } }, []), { failedChecks: [], otherFailedChecks: [], checksPending: true, checksRunning: true, checksSeen: 0, checksHead: "old" });
  const started = checksOf({ sha: "h", head_pipeline: { id: 2, sha: "h", status: "pending" } }, []);
  assert.equal(started.checksPending, true); assert.equal(started.checksRunning, true);
  const running = checksOf({ sha: "h", head_pipeline: { id: 3, sha: "h", status: "running" } }, [{ name: "unit", status: "running" }, { name: "lint", status: "running", allow_failure: true }]);
  assert.equal(running.checksPending, true); assert.equal(running.checksRunning, true);
  assert.deepEqual(checksOf({ sha: "h", head_pipeline: null }, []), { failedChecks: [], otherFailedChecks: [], checksPending: false, checksRunning: false, checksSeen: 0 });
  // Invariant 855: a canceled job is never a failure; a required one is its own state, cancelled.
  const canceled = checksOf({ sha: "h", head_pipeline: { id: 4, sha: "h", status: "canceled" } }, [{ name: "unit", status: "canceled" }]);
  assert.deepEqual(canceled.failedChecks, []); assert.deepEqual(canceled.cancelledChecks, ["unit"]); assert.equal(canceled.checksPending, false);
});

test("approvals, merge status and discussions in GitHub's words", () => {
  assert.equal(reviewDecision({ detailed_merge_status: "requested_changes" }, null), "CHANGES_REQUESTED");
  assert.equal(reviewDecision({}, { approved: true, approved_by: [{}] }), "APPROVED");
  assert.equal(reviewDecision({}, { approved: true, approvals_left: 0, approved_by: [] }), "", "nothing asked, nobody approved");
  assert.equal(mergeState({ detailed_merge_status: "mergeable" }), "CLEAN");
  assert.equal(mergeState({ detailed_merge_status: "need_rebase" }), "BEHIND");
  assert.equal(mergeState({ detailed_merge_status: "checking" }), "UNKNOWN");
  assert.equal(mergeState({ detailed_merge_status: "discussions_not_resolved" }), "BLOCKED");
  assert.equal(mergeState({ merge_status: "cannot_be_merged" }), "DIRTY", "older GitLab");
  assert.deepEqual(threadsOf([{ id: 7, notes: [{ resolvable: true, resolved: false }] }], "T"), [{ id: "7", updatedAt: "T" }]);
  assert.notEqual(pipelinePrint({ sha: "a", head_pipeline: { id: 1, status: "running" } }), pipelinePrint({ sha: "a", head_pipeline: { id: 1, status: "success" } }));
  // An approval or a resolved thread may move nothing but the merge status or blocking_discussions_resolved.
  assert.notEqual(notesPrint({ sha: "a", detailed_merge_status: "not_approved" }), notesPrint({ sha: "a", detailed_merge_status: "mergeable" }));
  assert.notEqual(notesPrint({ sha: "a", blocking_discussions_resolved: false }), notesPrint({ sha: "a", blocking_discussions_resolved: true }));
  assert.equal(notesPrint({ sha: "a", head_pipeline: { status: "running" } }), notesPrint({ sha: "a", head_pipeline: { status: "success" } }), "the pipeline alone never rereads approvals");
});

test("Github.observe hands GitLab PRs to the GitLab reader, loaded only when one is observed", async () => {
  let graphql = 0;
  const api: GithubApi = checkedApi({ async graphql() { graphql++; return { data: { repository: null } }; }, async rest() { return []; } } as unknown as GithubApi);
  const github = new Github(undefined, undefined, undefined, api, () => clock);
  let loads = 0;
  const handed: string[][] = [];
  github.gitlab = async () => { loads++; return { observe: async prs => { handed.push(prs.map(p => p.key)); return new Map(prs.map(p => [p.key, { snapshot: snapshot({ prWorkflow: "gitlab" }), error: null }])); } }; };
  await github.observe([pr()]);
  assert.equal(loads, 0, "a GitHub-only observe never loads the GitLab reader");
  graphql = 0;
  const seen = await github.observe([pr(), mr(18)]);
  assert.equal(loads, 1); assert.deepEqual(handed, [[`${REPO}#18`]]);
  assert.equal(graphql, 1, "GitHub reads only its own PR");
  assert.equal(seen.get(`${REPO}#18`)!.snapshot!.prWorkflow, "gitlab");
  graphql = 0;
  await github.observe([mr(18)]);
  assert.equal(graphql, 0, "only GitLab PRs: no GitHub read");
});

test("GitHub off still reads GitLab merge requests", async () => {
  const github = new Github(undefined, undefined, undefined, {} as GithubApi, () => clock);
  github.setup = { current: async () => ({ on: false, off: "missing" }), writeOff: async () => "missing" } as unknown as Github["setup"];
  github.gitlab = async () => ({ observe: async prs => new Map(prs.map(p => [p.key, { snapshot: snapshot({ prWorkflow: "gitlab" }), error: null }])) });
  const seen = await github.observe([pr(), mr(18)]);
  assert.equal(seen.get(`${REPO}#18`)!.error, null);
  assert.notEqual(seen.get("example/app#1")!.error, null);
});

test("GitLab PRs never ship through Graphite, and wait_for_checks follows them", () => {
  const read = mr(18, { snapshot: snapshot({ prWorkflow: "gitlab", url: "https://gitlab.acme.dev/platform/web/app/-/merge_requests/18" }) });
  assert.equal(viaGraphite(read), false);
  assert.equal(viaGraphite(mr(18)), false, "unread too");
  assert.equal(viaGraphite(pr()), true);
  assert.equal(prLink(read).url, "https://gitlab.acme.dev/platform/web/app/-/merge_requests/18");
  assert.equal(parsePrRef(`https://${REPO}/-/merge_requests/18`)?.forge, "gitlab");
});

/** Files that may name ./gitlab in a runtime import: only github.ts's dynamic one. */
test("gitlab-reads-load-on-demand: nothing imports server/gitlab.ts (or the GitLab review, invariant 410) statically", async () => {
  const walk = async (dir: string): Promise<string[]> => (await Promise.all((await readdir(join(ROOT, dir), { withFileTypes: true })).map(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))).flat();
  // server/gitlab-review.ts is GitLab code itself, loaded only by a dynamic import: it may import the GitLab module.
  const files = [...await walk("server"), ...await walk("shared"), "index.server.ts"].filter(f => /\.(?:ts|mjs)$/.test(f) && !f.endsWith("gitlab.ts") && !f.endsWith("gitlab-review.ts"));
  const found: string[] = [];
  for (const file of files) {
    const text = await readFile(join(ROOT, file), "utf8");
    for (const line of text.split("\n")) if (/from\s+["']\.\.?\/(?:server\/)?gitlab(?:-review)?["']/.test(line) && !/^\s*import\s+type\b/.test(line)) found.push(`${relative(ROOT, join(ROOT, file))}: ${line.trim()}`);
  }
  assert.deepEqual(found, []);
  assert.match(await readFile(join(ROOT, "index.server.ts"), "utf8"), /import\("\.\/server\/gitlab-review"\)/);
  assert.match(await readFile(join(ROOT, "server/github.ts"), "utf8"), /import\("\.\/gitlab"\)/);
});

// gitlab-reads-are-paced-per-host: an in-memory GitLab of `count` open MRs, each with a running pipeline (hot every tick).
function pacedHost(count: number) {
  const calls: { at: number; path: string }[] = [];
  let now = clock;
  let limited = false;
  const api: GlabApi = async (_host, path) => {
    calls.push({ at: now, path });
    if (limited) throw new GlabError("glab: HTTP 429", 429);
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    if (/pipelines\/\d+\/jobs/.test(path)) return [{ name: "unit", status: "running" }];
    if (!m) return { default_branch: "main" };
    if (m[2] === "/approvals") return { approved: false, approvals_left: 1, approved_by: [] };
    if (m[2] === "/discussions") return [];
    const n = Number(m[1]);
    return { iid: n, title: `Change ${n}`, state: "opened", sha: `head${n}`, target_branch: "main", source_branch: `topic-${n}`, detailed_merge_status: "ci_still_running", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", head_pipeline: { id: 900 + n, status: "running", sha: `head${n}` } };
  };
  const budgets = new Map();
  const lab = new Gitlab(api, () => now, budgets);
  const mrs = Array.from({ length: count }, (_, i) => mr(100 + i));
  return { lab, api, mrs, calls, budgets, at: () => now, advance: (ms: number) => { now += ms; }, limit: (on: boolean) => { limited = on; } };
}

test("gitlab-reads-are-paced-per-host: 20 hot MRs stay under the host's pace, each read again within a minute or so", async () => {
  const h = pacedHost(20);
  const host = "gitlab.acme.dev";
  const seen = new Map<string, string>();
  for (let tick = 0; tick < 40; tick++) {
    const from = h.calls.length;
    const pace = h.lab.paceOf(host).limit!;
    const out = await h.lab.observe(h.mrs, { background: true });
    assert.ok(h.calls.length - from <= pace * TICK_MS / 60_000, `${h.calls.length - from} calls in a tick at ${pace} a minute`);
    for (const [key, o] of out) {
      if (o.snapshot) { assert.equal(o.error, null, "a held-back MR keeps its last snapshot, no error"); seen.set(key, o.snapshot.observedAt); }
      else assert.match(o.error!, /not read yet; Follow-up spreads its GitLab reads/, "a cold start spreads its first reads");
    }
    if (tick >= 8) for (const at of seen.values()) assert.ok(h.at() - Date.parse(at) <= 90_000, "every MR read again within 90 s; its age shows meanwhile");
    h.advance(TICK_MS);
  }
  assert.equal(seen.size, 20);
  const firstMinute = h.calls.filter(c => c.at < clock + 60_000).length;
  assert.ok(firstMinute <= PACE_START, `${firstMinute} calls in the first minute, starting pace ${PACE_START}`);
  assert.ok(h.lab.stats.held > 0, "the pace held reads back");
  assert.ok(h.lab.paceOf(host).limit! > PACE_START, "with no 429 while it held reads back, the pace crept up");
});

test("gitlab-reads-are-paced-per-host: a 429 halves the host's pace and pauses it; quiet minutes creep it back up", async () => {
  const h = pacedHost(20);
  const host = "gitlab.acme.dev";
  await h.lab.observe(h.mrs, { background: true });
  assert.equal(h.lab.paceOf(host).limit, PACE_START);
  assert.ok(h.budgets.has(paceKey(host)), "the pace lives in the shared budgets map, keyed per forge host");
  h.limit(true);
  h.advance(TICK_MS);
  await h.lab.observe(h.mrs, { background: true });
  assert.equal(h.lab.paceOf(host).limit, PACE_START / 2, "halved once, however many reads were in flight");
  const paused = h.calls.length;
  h.advance(TICK_MS);
  await h.lab.observe(h.mrs, { fresh: new Set(h.mrs.map(p => p.key)) });
  assert.equal(h.calls.length, paused, "the 429 pause still holds every read, fresh too");
  h.limit(false);
  h.advance(LIMIT_PAUSE_MS);
  let grew = PACE_START / 2;
  for (let t = 0; t < PACE_QUIET_MS / TICK_MS + 2; t++) { await h.lab.observe(h.mrs, { background: true }); h.advance(TICK_MS); }
  grew = h.lab.paceOf(host).limit!;
  assert.ok(grew > PACE_START / 2, `after quiet minutes that held reads back it creeps up (${grew})`);
});

test("gitlab-reads-are-paced-per-host: the developer's Refresh and foreground reads never wait behind ticks and go first", async () => {
  const h = pacedHost(20);
  await h.lab.observe(h.mrs, { background: true });
  await h.lab.observe(h.mrs, { background: true }); // the window is spent
  assert.ok(h.lab.paceOf("gitlab.acme.dev").remaining <= 2);
  const mine = h.mrs[17];
  let before = h.calls.length;
  await h.lab.observe(h.mrs, { background: true, fresh: new Set([mine.key]) });
  assert.match(h.calls[before].path, /merge_requests\/117$/, "the Refresh is the first call of the tick");
  assert.ok(h.calls.slice(before).filter(c => /merge_requests\/117$/.test(c.path)).length === 1);
  before = h.calls.length;
  await h.lab.observe([mine]);
  assert.ok(h.calls.length > before, "a foreground read (an agent tool, an action) reads over a spent pace");
});

test("gitlab-reads-are-paced-per-host: hot MRs get the pace before settled ones", async () => {
  const h = pacedHost(6);
  const settled = h.mrs[0];
  // MR 100 settles (its pipeline passed); the others keep running.
  const api: GlabApi = async (host, path) => {
    const got = await h.api(host, path) as Record<string, any>;
    if (/merge_requests\/100$/.test(path)) return { ...got, detailed_merge_status: "mergeable", head_pipeline: { ...got.head_pipeline, status: "success" } };
    if (/pipelines\/1000\/jobs/.test(path)) return [{ name: "unit", status: "success" }];
    return got;
  };
  let now = clock;
  const lab = new Gitlab(api, () => now);
  await lab.observe(h.mrs); // a foreground first read of all six
  now += 10 * 60_000; // everything is due, the settled one too
  const from = h.calls.length;
  await lab.observe(h.mrs, { background: true });
  const order = h.calls.slice(from).map(c => /merge_requests\/(\d+)$/.exec(c.path)?.[1]).filter(Boolean);
  assert.ok(order.length > 0);
  assert.ok(!order.includes(String(settled.number)) || order.indexOf(String(settled.number)) === order.length - 1, "the settled MR comes after every hot one");
  assert.ok(lab.stats.held > 0, "the window ran out before everyone");
});

test("gitlab-reads-are-paced-per-host: GitLab paces share GitHub's budgets map, and GitHub's own budget is untouched", async () => {
  const api: GithubApi = checkedApi({ async graphql() { return { data: { repository: null } }; }, async rest() { return []; } } as unknown as GithubApi);
  const github = new Github(undefined, undefined, undefined, api, () => clock);
  const h = pacedHost(1);
  github.gitlab = async () => new Gitlab(h.api, () => clock, (github as unknown as { budgets: Map<string, never> }).budgets);
  await github.observe([mr(100)]);
  assert.equal(github.budget(paceKey("gitlab.acme.dev"))?.limit, PACE_START);
  assert.equal(github.budget("acme"), undefined, "no GitHub account budget appears from a GitLab read");
});

test("gitlab-reads-are-paced-per-host: an approval on a settled MR with pace to spare shows within POLL_IDLE_MS and a tick", async () => {
  let now = clock, approved = false;
  const api: GlabApi = async (_host, path) => {
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    if (/pipelines\/\d+\/jobs/.test(path)) return [{ name: "unit", status: "success" }];
    if (!m) return { default_branch: "main" };
    if (m[2] === "/approvals") return approved ? { approved: true, approvals_left: 0, approved_by: [{ user: { username: "reviewer" } }] } : { approved: false, approvals_left: 1, approved_by: [] };
    if (m[2] === "/discussions") return [];
    const n = Number(m[1]);
    // gitlab.com moves no MR field on an approval (checked live).
    return { iid: n, title: `Change ${n}`, state: "opened", sha: `head${n}`, target_branch: "main", source_branch: `topic-${n}`, detailed_merge_status: "mergeable", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", head_pipeline: { id: 900 + n, status: "success", sha: `head${n}` } };
  };
  const lab = new Gitlab(api, () => now);
  const mrs = [mr(30), mr(31)];
  await lab.observe(mrs);
  now += RECENT_CHANGE_MS; // long settled
  for (let t = 0; t < 8; t++) { await lab.observe(mrs, { background: true }); now += TICK_MS; }
  approved = true;
  const at = now;
  let shown: number | null = null;
  for (let t = 0; t < 12 && shown === null; t++) {
    const o = await lab.observe(mrs, { background: true });
    if (o.get(`${REPO}#31`)!.snapshot!.reviewDecision === "APPROVED") shown = now;
    now += TICK_MS;
  }
  assert.ok(shown !== null && shown - at <= POLL_IDLE_MS + TICK_MS, `shown ${shown === null ? "never" : `${(shown - at) / 1000} s`} after the approval`);
  assert.equal(lab.stats.held, 0, "nothing was held: the pace had room");
});

// gitlab-refresh-reuses-a-recent-read: settled MRs (finished pipeline, nothing open), as the live test's three.
function settledHost() {
  const calls: string[] = [];
  const api: GlabApi = async (_host, path) => {
    calls.push(path);
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    if (/pipelines\/\d+\/jobs/.test(path)) return [{ name: "unit", status: "success" }];
    if (!m) return { default_branch: "main" };
    if (m[2] === "/approvals") return { approved: false, approvals_left: 0, approved_by: [] };
    if (m[2] === "/discussions") return [];
    const n = Number(m[1]);
    return { iid: n, title: `Change ${n}`, state: "opened", sha: `head${n}`, target_branch: "main", source_branch: `topic-${n}`, detailed_merge_status: "mergeable", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", head_pipeline: { id: 900 + n, status: "success", sha: `head${n}` } };
  };
  return { api, calls };
}

test("gitlab-refresh-reuses-a-recent-read: a Refresh costs three calls an MR, and one right after a read costs none", async () => {
  const h = settledHost();
  let now = clock;
  const lab = new Gitlab(h.api, () => now);
  const mrs = [mr(30), mr(31), mr(32)];
  const keys = new Set(mrs.map(p => p.key));
  await lab.observe(mrs); // first reads (the before: 5 calls an MR, 4 once the project's branch is cached)
  now += RECENT_CHANGE_MS;
  let from = h.calls.length;
  await lab.observe(mrs, { background: true, fresh: keys });
  assert.equal(h.calls.length - from, 9, "a Refresh of three settled MRs: MR, approvals and discussions each (was 12-15)");
  assert.ok(!h.calls.slice(from).some(c => /jobs|^projects\/[^/]+$/.test(c)), "a finished pipeline's jobs and the project's branch stand");
  // A burst: five Refreshes in ten seconds read each MR once at most.
  now += REFRESH_REUSE_MS;
  from = h.calls.length;
  for (let i = 0; i < 5; i++) { const o = await lab.observe(mrs, { background: true, fresh: keys }); for (const v of o.values()) assert.equal(v.error, null); now += 2_000; }
  assert.equal(h.calls.length - from, 9, "five Refreshes in ten seconds cost one");
  assert.equal(lab.stats.coalesced, 12);
  // A foreground read (an action's own) always reads.
  from = h.calls.length;
  await lab.observe([mrs[0]]);
  assert.ok(h.calls.length > from);
});

test("gitlab-rate-limit-pauses-the-host: GitLab's Retry-After, when glab prints it, sets the pause's floor", async () => {
  assert.equal(glabRetryAfterMs("glab: 429 Too Many Requests (HTTP 429)\nglab: rate limited by throttle_authenticated_api, retry after 42s\n"), 42_000);
  assert.equal(glabRetryAfterMs("glab: HTTP 429\n"), null, "gitlab.com's edge 429 says nothing more");
  let now = clock;
  const api: GlabApi = async () => { throw new GlabError("glab: 429", 429, false, 300_000); };
  const lab = new Gitlab(api, () => now);
  await lab.observe([mr(30)]);
  const pace = lab.paceOf("gitlab.acme.dev");
  assert.equal(pace.pace!.pausedUntil, clock + 300_000, "five minutes asked: five minutes paused, not one");
  now += LIMIT_PAUSE_MS + 1_000;
  const before = lab.stats.calls;
  await lab.observe([mr(30)], { fresh: new Set([`${REPO}#30`]) });
  assert.equal(lab.stats.calls, before, "still paused after the default minute");
});

test("gitlab-rate-limit-pauses-the-host: a Refresh during a pause answers at once with the known status and how old it is", async t => {
  let now = clock;
  const dir = await tempDir(t, "fake-glab-");
  const log = join(dir, "calls.log"), limit = join(dir, "limited");
  const lab = new Gitlab(fake({ FAKE_GLAB_LOG: log, FAKE_GLAB_RATE_LIMIT: limit }), () => now);
  const keys = new Set([`${REPO}#18`, `${REPO}#19`]);
  await lab.observe([mr(18), mr(19)]);
  await writeFile(limit, "");
  now += 10 * 60_000;
  await lab.observe([mr(18), mr(19)], { background: true }); // the 429: the host pauses
  const calls = (await readFile(log, "utf8")).trim().split("\n").length;
  const started = Date.now();
  for (let i = 0; i < 5; i++) {
    const out = await lab.observe([mr(18), mr(19)], { background: true, fresh: keys });
    const o = out.get(`${REPO}#18`)!;
    assert.ok(o.snapshot, "the known status stays");
    assert.match(o.error!, /^GitLab is rate-limiting requests; status as of \d\d:\d\d UTC$/);
    now += 2_000;
  }
  assert.ok(Date.now() - started < 3_000, "five Refreshes during the pause answer within seconds");
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, calls, "and make no call");
  // After the pause a settled MR keeps its schedule: the line isn't a failed read.
  await rm(limit);
  now += LIMIT_PAUSE_MS;
  const back = await lab.observe([mr(18)], { fresh: new Set([`${REPO}#18`]) });
  assert.equal(back.get(`${REPO}#18`)!.error, null);
});

// gitlab-reads-follow-the-host-budget: the host's own RateLimit numbers (glab api -i) pace background reads.
test("glab api -i: the body after the headers, and GitLab's RateLimit numbers (Reset in Unix seconds)", () => {
  const now = Date.parse("2026-01-01T10:00:00Z");
  const out = "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nRatelimit-Limit: 100\r\nRatelimit-Name: burst_traffic_per_user\r\nRatelimit-Observed: 63\r\nRatelimit-Remaining: 37\r\nRatelimit-Reset: 1767261642\r\n\r\n{\"iid\": 7}";
  assert.deepEqual(glabInclude(out, now), { body: "{\"iid\": 7}", rate: { limit: 100, remaining: 37, resetAt: 1767261642_000 } });
  assert.deepEqual(glabInclude("HTTP/1.1 200 OK\nContent-Type: application/json\n\n[]", now), { body: "[]", rate: null }, "a host that sends none");
  assert.deepEqual(glabInclude("[1]", now), { body: "[1]", rate: null }, "no status line: all body");
  assert.equal(glabInclude("HTTP/2.0 200 OK\r\nRatelimit-Limit: 50\r\nRatelimit-Remaining: 9\r\nRatelimit-Reset: 30\r\n\r\n{}", now).rate!.resetAt, now + 30_000, "a small Reset is seconds from now");
});

/** An in-memory gitlab.com: 20 MRs with running pipelines, a per-user budget of `limit` a minute that others on the account spend too. */
function budgetHost(limit: number, headers = true) {
  let now = clock, remaining = limit, resetAt = now + 60_000;
  const calls: string[] = [];
  const api: GlabApi = async (_host, path) => {
    if (now >= resetAt) { remaining = limit; resetAt = now + 60_000; }
    remaining--;
    calls.push(path);
    const m = /merge_requests\/(\d+)(\/\w+)?/.exec(path);
    const body: unknown = /pipelines\/\d+\/jobs/.test(path) ? [{ name: "unit", status: "running" }]
      : !m ? { default_branch: "main" } : m[2] === "/approvals" ? { approved: false, approvals_left: 1, approved_by: [] } : m[2] === "/discussions" ? []
      : { iid: Number(m[1]), title: `Change ${m[1]}`, state: "opened", sha: `head${m[1]}`, target_branch: "main", source_branch: `topic-${m[1]}`, detailed_merge_status: "ci_still_running", user_notes_count: 0, updated_at: "2026-01-01T09:00:00Z", head_pipeline: { id: 900 + Number(m[1]), status: "running", sha: `head${m[1]}` } };
    if (headers) glabRates.set(body as object, { limit, remaining: Math.max(0, remaining), resetAt });
    return body;
  };
  const lab = new Gitlab(api, () => now, new Map());
  const mrs = Array.from({ length: 20 }, (_, i) => mr(100 + i));
  return { lab, mrs, calls, advance: (ms: number) => { now += ms; }, others: (n: number) => { remaining -= n; }, at: () => now, resetAt: () => resetAt };
}

test("gitlab-reads-follow-the-host-budget: background reads stop while Remaining is under the reserve, until Reset; Refresh and writes still go", async () => {
  const h = budgetHost(100);
  const host = "gitlab.acme.dev";
  await h.lab.observe(h.mrs, { background: true }); // the first read tells the host's numbers
  // Something else on the account (an agent's glab, a browser tab) spends most of the minute.
  h.others(60);
  for (let tick = 0; tick < 3; tick++) { await h.lab.observe(h.mrs, { background: true }); h.advance(TICK_MS); }
  const seen = h.lab.paceOf(host).pace!.server!;
  assert.ok(seen.remaining >= 0 && seen.remaining < GITLAB_RESERVE + 5, `background reads ran the budget down to the reserve (${seen.remaining})`);
  const before = h.calls.length;
  await h.lab.observe(h.mrs, { background: true });
  assert.equal(h.calls.length, before, "no background read while Remaining is under the reserve");
  // The developer's Refresh and a write never wait on it.
  await h.lab.observe(h.mrs, { background: true, fresh: new Set([h.mrs[3].key]) });
  assert.ok(h.calls.length > before, "a Refresh reads");
  const ran: string[] = [];
  const writer = new Gitlab(async () => ({}), h.at, undefined, async args => { ran.push(args[0]); return "{}"; });
  await writer.retarget(h.mrs[0], "main");
  assert.deepEqual(ran, ["mr"], "a write goes");
  // After Reset, background reads resume.
  while (h.at() < h.resetAt()) h.advance(TICK_MS);
  const after = h.calls.length;
  await h.lab.observe(h.mrs, { background: true });
  assert.ok(h.calls.length > after, "reads resume after Reset");
});

test("gitlab-reads-follow-the-host-budget: with the numbers, a minute may spend past PACE_START's guess; without them, the pace stands", async () => {
  const minute = async (h: ReturnType<typeof budgetHost>) => {
    await h.lab.observe(h.mrs, { background: true }); h.advance(TICK_MS);
    const from = h.calls.length;
    for (let tick = 0; tick < 4; tick++) { await h.lab.observe(h.mrs, { background: true }); h.advance(TICK_MS); }
    return h.calls.length - from;
  };
  const told = budgetHost(2000), silent = budgetHost(2000, false);
  const toldCalls = await minute(told), silentCalls = await minute(silent);
  assert.ok(toldCalls > PACE_START, `a big per-user budget isn't held to ${PACE_START} a minute (${toldCalls})`);
  assert.equal(silent.lab.paceOf("gitlab.acme.dev").pace!.server, undefined, "no headers, no server numbers");
  assert.ok(silentCalls <= PACE_START + 5, `the fixed pace holds a host that sends no headers (${silentCalls})`);
});

test("gitlab-reads-follow-the-host-budget: the fake glab's -i headers reach the pace (Remaining 10 holds background reads)", async t => {
  const dir = await tempDir(t, "fake-glab-rate-");
  const log = join(dir, "calls.log"), rate = join(dir, "rate.json");
  await writeFile(rate, JSON.stringify({ limit: 100, remaining: 10, reset: Math.floor(Date.now() / 1000) + 50 }));
  const lab = new Gitlab(fake({ FAKE_GLAB_LOG: log, FAKE_GLAB_RATE: rate }), Date.now);
  await lab.observe([mr(18)]); // a foreground read: goes, and tells Remaining 10
  assert.equal(lab.paceOf("gitlab.acme.dev").pace!.server!.remaining, 10);
  const before = (await readFile(log, "utf8")).trim().split("\n").length;
  await lab.observe([mr(19)], { background: true });
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, before, "held: under the reserve until Reset");
  await lab.observe([mr(19)], { background: true, fresh: new Set([`${REPO}#19`]) });
  assert.ok((await readFile(log, "utf8")).trim().split("\n").length > before, "a Refresh goes");
});
