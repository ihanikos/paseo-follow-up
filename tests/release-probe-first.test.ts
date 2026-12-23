import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import * as b from "../scripts/scale-budget.mjs";
import { fileTempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

// a-release-probe-goes-first (invariant 1176, 2026-12-21): a release's probe sat 40 min behind two others in the shared
// probe runner slots (follow-up-leaves-runner-headroom), never finished inside the release's wait, and the beta went out
// on SKIP_DRIFT_OK. A release's --release-check now cancels every run ahead of its probe that has no leg started, drops
// the ones a newer probe covers, starts the rest again behind it, and shares one probe per head with main's push
// (--ensure). Fictional shas, tags and run ids throughout.
const BASE = b.SCALE_PROBE_BASE;
const BASE_SHA = "ba5e000000000000000000000000000000000000"; // the commit BASE tags
const OLD = "c0ffee0000000000000000000000000000000001"; // an earlier commit of main
const MID = "c0ffee0000000000000000000000000000000002"; // a later earlier commit of main
const HEAD = "c0ffee0000000000000000000000000000000003"; // main's head, the release's
const OFF = "decaf00000000000000000000000000000000004"; // a commit off main (someone's branch)
// What `a...b` compares say: OLD < MID < HEAD on main, OFF elsewhere.
const ORDER = [OLD, MID, HEAD];

const diag = (peakMb: number, idleMb: number) => `scale-diag ${JSON.stringify({ judgedPeakMb: peakMb, idleMedianMb: idleMb, idleInPhase: true, forcedFloorMb: idleMb - 25 })}`;
const noise = [-4, 3, 0, 5].map((l, i) => `PROBE-TREE base\n${diag(b.CI_PEAK_P50_MB + l, 240 + l)}\nPROBE-TREE head\n${diag(b.CI_PEAK_P50_MB + l + [1, -1, 2, 0][i]!, 239 + l)}`);

type Leg = "queued" | "in_progress" | "completed";
type Run = {
  id: number; wf: string; title: string; status: string; conclusion?: string | null; legs: Leg[]; head_branch?: string;
  /** what a re-read right before the cancel finds (a leg started meanwhile) */ reread?: { status: string; legs: Leg[] };
  /** listed only from this many run-list reads on (dispatched, not listed yet) */ hiddenFor?: number;
};
const QUEUED: Leg[] = ["queued", "queued", "queued", "queued"];
const DONE: Leg[] = ["completed", "completed", "completed", "completed"];
const probe = (id: number, base: string, head: string, legs: Leg[] = QUEUED, extra: Partial<Run> = {}): Run =>
  ({ id, wf: "scale-probe.yml", title: `scale probe ${base} vs ${head}`, status: legs.every(l => l === "completed") ? "completed" : legs.some(l => l !== "queued") ? "in_progress" : "queued", conclusion: legs.every(l => l === "completed") ? "success" : null, legs, ...extra });
const planted = (id: number, sha: string): Run => ({ id, wf: "scale-planted.yml", title: `scale planted ${sha}`, status: "queued", legs: QUEUED });

type Opts = {
  cancelFails?: boolean;
  /** this run's cancel hangs until the test lets it go (it logs "cancel-start <id>" when it begins) */ cancelHangs?: number;
  /** the release's own dispatch fails (after the queue ahead was cancelled) */ releaseDispatchFails?: boolean;
  /** main's push job for HEAD (scale-drift-probe): status and when it finished */ ensureCheck?: { status: string; conclusion?: string; ageMin?: number };
  /** a probe of HEAD someone else dispatched just before ours, listed only after ours */ raceRun?: Partial<Run>;
  /** a dispatch of HEAD's probe leaves it running (the wait times out) instead of finished */ dispatchedRuns?: "running";
};

/**
 * A stateful fake gh: scale-probe.yml and scale-planted.yml runs with per-leg states. A cancel finishes a run as
 * cancelled; a dispatch adds a run (a probe of HEAD finishes at once with `noise` logs unless dispatchedRuns says
 * otherwise); every write is logged in order.
 */
async function slotsGh(runs: Run[], o: Opts = {}) {
  const dir = fileTempDir("probe-first-");
  const state = join(dir, "state.json"), writes = join(dir, "writes"), path = join(dir, "gh");
  await writeFile(state, JSON.stringify({ runs, logs: noise, head: HEAD, order: ORDER, base: BASE, refs: { [BASE]: BASE_SHA, [HEAD.slice(0, 7)]: HEAD, [HEAD.slice(0, 12)]: HEAD }, lists: 0, o, now: Date.now() }));
  await writeFile(writes, "");
  await writeFile(path, `#!/usr/bin/env node
const fs = require("fs"); const a = process.argv.slice(2); const out = x => process.stdout.write(typeof x === "string" ? x : JSON.stringify(x));
const S = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8")); const save = () => fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(S));
const log = l => fs.appendFileSync(${JSON.stringify(writes)}, l + "\\n");
const at = id => new Date(Date.UTC(2026, 0, 5, 6) + id * 60_000).toISOString();
const view = r => ({ id: r.id, status: r.status, conclusion: r.conclusion ?? null, display_title: r.title, created_at: at(r.id), head_branch: r.head_branch ?? "main", html_url: "https://github.com/acme/app/actions/runs/" + r.id });
const sha = ref => S.refs[ref] ?? (/^[0-9a-f]{40}$/.test(ref) ? ref : null);
if (a[0] === "workflow" && a[1] === "run") {
  const wf = a[2]; const f = {}; for (let i = 0; i < a.length; i++) if (a[i] === "-f") { const [k, v] = a[i + 1].split("="); f[k] = v; }
  const ref = a[a.indexOf("--ref") + 1]; const title = wf === "scale-probe.yml" ? "scale probe " + f.base + " vs " + f.head + (f.by ? " [" + f.by + "]" : "") : "scale planted " + f.sha;
  const mine = wf === "scale-probe.yml" && f.head === S.head && f.base === S.base;
  if (mine && S.o.releaseDispatchFails) { process.stderr.write("HTTP 500: dispatch failed"); process.exit(1); }
  let id = Math.max(...S.runs.map(r => r.id), 0) + 1;
  if (mine && S.o.raceRun) { S.runs.push({ id, wf, title, status: "completed", conclusion: "success", legs: Array(4).fill("completed"), head_branch: "main", ...S.o.raceRun }); id++; }
  const running = mine && S.o.dispatchedRuns === "running";
  S.runs.push({ id, wf, title, status: mine && !running ? "completed" : "queued", conclusion: mine && !running ? "success" : null, legs: Array(4).fill(mine && !running ? "completed" : "queued"), head_branch: ref });
  save(); log("dispatch " + id + " " + title + " --ref " + ref); process.exit(0);
}
const p = a[a.length - 1];
let m;
if (a.includes("-X") && (m = /actions\\/runs\\/(\\d+)\\/cancel$/.exec(p))) {
  if (S.o.cancelHangs === Number(m[1])) {
    log("cancel-start " + m[1]); const go = ${JSON.stringify(join(dir, "go"))};
    const tick = new Int32Array(new SharedArrayBuffer(4)); while (!fs.existsSync(go)) Atomics.wait(tick, 0, 0, 20);
  }
  if (S.o.cancelFails) { process.stderr.write("HTTP 403: Resource not accessible by personal access token"); process.exit(1); }
  const r = S.runs.find(r => r.id === Number(m[1])); r.status = "completed"; r.conclusion = "cancelled"; save(); log("cancel " + r.id); out("{}"); process.exit(0);
}
if (/commits\\?sha=main/.test(p)) out([{ sha: S.head }]);
else if ((m = /commits\\/(\\w+)\\/check-runs\\?check_name=scale-drift-probe$/.exec(p))) {
  const c = S.o.ensureCheck; out({ check_runs: c && m[1] === S.head ? [{ status: c.status, conclusion: c.conclusion ?? null, completed_at: c.status === "completed" ? new Date(S.now - (c.ageMin ?? 1) * 60_000).toISOString() : null }] : [] });
}
else if (/check-runs\\?check_name=scale-drift$/.test(p)) out({ check_runs: [{ status: "completed", conclusion: "failure" }] });
else if (/commits\\/main$/.test(p)) out({ sha: S.head });
else if ((m = /compare\\/(\\w+)\\.\\.\\.(\\w+)$/.exec(p))) { const [x, y] = [S.order.indexOf(m[1]), S.order.indexOf(m[2])]; out({ status: m[1] === m[2] ? "identical" : x >= 0 && y >= 0 && x < y ? "ahead" : "diverged" }); }
else if ((m = /repos\\/acme\\/app\\/commits\\/([^/?]+)$/.exec(p))) { const s = sha(decodeURIComponent(m[1])); if (!s) { process.stderr.write("HTTP 404: No commit found"); process.exit(1); } out({ sha: s }); }
else if ((m = /workflows\\/([\\w.-]+)\\/runs/.exec(p))) {
  S.lists++; save();
  out({ workflow_runs: S.runs.filter(r => r.wf === m[1] && !(r.hiddenFor && S.lists <= r.hiddenFor)).sort((x, y) => y.id - x.id).map(view) });
}
else if ((m = /actions\\/runs\\/(\\d+)\\/jobs/.exec(p))) {
  const r = S.runs.find(r => r.id === Number(m[1]));
  out({ jobs: r.legs.map((st, i) => ({ id: r.id * 10 + i, name: (r.wf === "scale-probe.yml" ? "pair (" : "planted (") + (i + 1) + ")", status: st })) });
}
else if ((m = /actions\\/runs\\/(\\d+)$/.exec(p))) {
  const r = S.runs.find(r => r.id === Number(m[1]));
  if (r.reread) { r.status = r.reread.status; r.legs = r.reread.legs; delete r.reread; save(); }
  out(view(r));
}
else if ((m = /actions\\/jobs\\/(\\d+)\\/logs$/.exec(p))) out(S.logs[Number(m[1]) % 10]);
else { process.stderr.write("fake gh: unexpected " + a.join(" ")); process.exit(1); }
`);
  await chmod(path, 0o755);
  // One --wait-min minute is a millisecond here, so --wait-min 5 (release-fu's) runs the whole flow in moments.
  const env = { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", SCALE_PROBE_GH: path, SCALE_PROBE_POLL_MS: "5", SCALE_PROBE_MINUTE_MS: "1" };
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/scale-probe.mjs", ...(args.length ? args : ["--release-check", "--wait-min", "5"])], { encoding: "utf8", timeout: 60_000, env });
  const written = async () => (await readFile(writes, "utf8")).trim().split("\n").filter(Boolean);
  const dispatched = async () => (await written()).filter(l => l.startsWith("dispatch ")).map(l => l.replace(/^dispatch \d+ /, ""));
  const cancelled = async () => (await written()).filter(l => l.startsWith("cancel ")).map(l => Number(l.split(" ")[1])).sort((x, y) => x - y);
  /** Started in the background, for a test that signals it mid-run. */
  const launch = () => spawn(process.execPath, ["scripts/scale-probe.mjs", "--release-check", "--wait-min", "5"], { env });
  return { run, launch, dir, written, dispatched, cancelled };
}
const OURS = `scale probe ${BASE} vs ${HEAD} [release] --ref main`;

test("a-release-probe-goes-first: unstarted runs ahead are cancelled; covered ones dropped, the rest started again behind it", async () => {
  const g = await slotsGh([
    probe(10, BASE, OLD, ["in_progress", "in_progress", "queued", "queued"]), // a leg runs: never touched
    probe(11, BASE, MID), // main's earlier commit: the release's probe of HEAD covers it
    probe(12, "v0.0.1", MID), // another base: still decides something
    planted(13, OLD), // planted runs share the slots and always decide something
    probe(14, BASE, OFF, undefined, { head_branch: "probe-tools" }), // a commit off main: not covered
    probe(15, "v0.0.2", OLD, undefined, { reread: { status: "in_progress", legs: ["in_progress", "queued", "queued", "queued"] } }), // a leg starts just before the cancel
  ]);
  const r = g.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const w = await g.written();
  assert.deepEqual(await g.cancelled(), [11, 12, 13, 14], "only runs with no leg started, re-read right before each cancel");
  const d = await g.dispatched();
  assert.equal(d[0], OURS, "the release's probe is started first");
  assert.ok(w.findIndex(l => l.startsWith("dispatch ")) > Math.max(...w.map((l, i) => (l.startsWith("cancel ") ? i : -1))), "after the queue ahead is cleared");
  assert.deepEqual(d.slice(1), [`scale probe v0.0.1 vs ${MID} --ref main`, `scale planted ${OLD} --ref main`, `scale probe ${BASE} vs ${OFF} --ref probe-tools`], "the rest start again behind it, same inputs and ref, oldest first");
  assert.match(r.stdout, /dropped .*runs\/11 .* covers it/);
  // Each cancel says how to start the run again at that moment, so a hard kill still leaves the way back in the log.
  assert.match(r.stdout, new RegExp(`cancelling .*runs/14 .*: gh workflow run scale-probe\\.yml --repo acme/app --ref probe-tools -f base=${BASE.replace(/\./g, "\\.")} -f head=${OFF}`));
  assert.ok(r.stdout.indexOf("cancelling https://github.com/acme/app/actions/runs/14") < r.stdout.indexOf("cancelled https://github.com/acme/app/actions/runs/14"), "the way back is printed before the cancel call, its outcome after");
  for (const old of [12, 13, 14]) assert.match(r.stdout, new RegExp(`re-queued .*: run ${old} -> \\d+ \\(https://github\\.com/acme/app/actions/runs/\\d+\\)`), `run ${old}'s waiter can follow it`);
  assert.match(r.stdout, /left .*runs\/15 .*a leg has started/);
  assert.match(r.stdout, /cross-runner level, not a step/);
});

test("a-release-probe-goes-first: a TERM during a cancel starts that run again and cancels no further ones", async () => {
  // 2026-12-22 review of #1176: the handler drained the list while goFirst's cancel was still in flight, so the run it
  // cancelled next was never started again before process.exit, and goFirst went on cancelling beside the handler.
  const g = await slotsGh([probe(60, "v0.0.1", MID), planted(61, OLD), probe(62, "v0.0.2", OLD)], { cancelHangs: 60 });
  const child = g.launch();
  let stdout = "";
  child.stdout.on("data", d => { stdout += d; });
  child.stderr.on("data", d => { stdout += d; });
  const exited = new Promise<number | null>(res => child.on("exit", code => res(code)));
  await until(async () => (await g.written()).includes("cancel-start 60"), "run 60's cancel to start", 30_000);
  child.kill("SIGTERM");
  await until(() => stdout.includes("SIGTERM: cancelling nothing more; waiting for the cancel in flight"), "the handler to wait on the cancel in flight", 30_000);
  await writeFile(join(g.dir, "go"), "");
  const code = await Promise.race([exited, new Promise<"hung">(r => setTimeout(() => r("hung"), 30_000))]);
  if (code === "hung") child.kill("SIGKILL");
  assert.equal(code, 143, stdout);
  assert.match(stdout, new RegExp(`cancelling .*runs/60 .*: gh workflow run scale-probe\\.yml --repo acme/app --ref main -f base=v0\\.0\\.1 -f head=${MID}`), "the way back was printed before the cancel call");
  assert.deepEqual(await g.cancelled(), [60], "nothing cancelled after the TERM");
  assert.deepEqual(await g.dispatched(), [`scale probe v0.0.1 vs ${MID} --ref main`], "the run cancelled in flight is back in the queue; the release's probe isn't started");
  assert.match(stdout, /re-queued .*: run 60 -> \d+/);
});

test("a-release-probe-goes-first: a release's own failed start still starts the cancelled runs again", async () => {
  const g = await slotsGh([probe(30, "v0.0.1", MID), planted(31, OLD)], { releaseDispatchFails: true });
  const r = g.run();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.deepEqual(await g.cancelled(), [30, 31]);
  assert.deepEqual(await g.dispatched(), [`scale probe v0.0.1 vs ${MID} --ref main`, `scale planted ${OLD} --ref main`], "both back in the queue");
  assert.match(r.stdout, /refused: the probe never started \(.*\), so nothing was judged \(no step is confirmed\)/);
});

test("a-release-probe-goes-first: only a newer probe that may still decide covers a run (a timed-out one covers nothing)", async () => {
  for (const conclusion of ["timed_out", "cancelled", "failure", "startup_failure", "stale", "skipped", "action_required"]) {
    const g = await slotsGh([probe(40, "v0.0.1", OLD), probe(41, "v0.0.1", MID, DONE, { conclusion })]);
    const r = g.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(await g.cancelled(), [40]);
    assert.deepEqual((await g.dispatched()).slice(1), [`scale probe v0.0.1 vs ${OLD} --ref main`], `${conclusion}: started again, not dropped`);
  }
  const ok = await slotsGh([probe(40, "v0.0.1", OLD), probe(41, "v0.0.1", MID, DONE)]);
  assert.equal(ok.run().status, 0);
  assert.deepEqual((await ok.dispatched()).slice(1), [], "a successful newer probe of a later head covers it: dropped");
});

test("a-release-probe-goes-first: a cancel that fails starts nothing again, and the release still gets its probe", async () => {
  const g = await slotsGh([probe(30, "v0.0.1", MID)], { cancelFails: true });
  const r = g.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /left .*runs\/30 .*its cancel failed \(HTTP 403/);
  assert.deepEqual(await g.dispatched(), [OURS]);
});

test("a-release-probe-goes-first: SKIP_DRIFT_OK's short wait moves nobody's runs; the queue moves before the wait's clock starts", async () => {
  const skip = await slotsGh([probe(50, "v0.0.1", MID), planted(51, OLD)]);
  const s = skip.run("--release-check", "--wait-min", "1");
  assert.equal(s.status, 0, s.stdout + s.stderr);
  assert.deepEqual(await skip.cancelled(), [], "--wait-min below 5 never cancels");
  assert.deepEqual(await skip.dispatched(), [OURS], "it still starts the release's probe");
  // At release-fu's --wait-min 5 the probe can't finish in time, yet the cancelled runs are already back in the queue.
  const wait = await slotsGh([probe(52, "v0.0.1", MID)], { dispatchedRuns: "running" });
  const r = wait.run();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.deepEqual(await wait.dispatched(), [OURS, `scale probe v0.0.1 vs ${MID} --ref main`]);
  assert.match(r.stdout, /re-queued [\s\S]*didn't finish within 5 min: https:\/\/github\.com\/acme\/app\/actions\/runs\/\d+ is still running;[\s\S]*Rerun the release when it's done/);
});

test("one probe per head: a release reuses main's push probe in every state, and starts a new one only after it failed", async () => {
  // Queued: reused, and it goes first.
  const queued = await slotsGh([probe(60, "v0.0.1", MID), probe(61, BASE, HEAD)]);
  let r = queued.run();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /reusing the probe .*runs\/61/);
  assert.deepEqual(await queued.cancelled(), [60], "the run ahead of it moves behind it");
  assert.deepEqual(await queued.dispatched(), [`scale probe v0.0.1 vs ${MID} --ref main`], "no second probe of HEAD");
  assert.match(r.stdout, /runs\/61 is still running;[\s\S]*Rerun the release when it's done/);

  // Partly running, named by a short sha: reused; nothing ahead of it is moved (only runs created before it count).
  const partly = await slotsGh([probe(62, BASE, HEAD.slice(0, 7), ["in_progress", "in_progress", "queued", "queued"]), probe(63, "v0.0.1", MID)]);
  r = partly.run();
  assert.match(r.stdout, /reusing the probe .*runs\/62/, r.stdout + r.stderr);
  assert.deepEqual(await partly.written(), []);

  // Finished with a verdict, its base named by the tag's sha: read, nothing moved.
  const done = await slotsGh([probe(64, BASE_SHA, HEAD, DONE), probe(65, "v0.0.1", MID)]);
  r = done.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /reusing the probe .*runs\/64[\s\S]*cross-runner level, not a step/);
  assert.deepEqual(await done.written(), [], "a finished verdict decides without cancelling anything");

  // Cancelled or failed: a new one is right.
  for (const conclusion of ["cancelled", "failure", "timed_out"]) {
    const dead = await slotsGh([probe(66, BASE, HEAD, DONE, { conclusion })]);
    r = dead.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(await dead.dispatched(), [OURS], `${conclusion}: a new probe`);
  }
});

test("one probe per head: main's push dispatched it but it isn't listed yet, either way round", async () => {
  // The release sees main's scale-drift-probe job still going and waits for its run to show instead of dispatching.
  const early = await slotsGh([probe(70, BASE, HEAD, DONE, { hiddenFor: 3, title: `scale probe ${BASE} vs ${HEAD} [ensure]` })], { ensureCheck: { status: "in_progress" } });
  let r = early.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /reusing the probe .*runs\/70/);
  assert.deepEqual(await early.dispatched(), []);
  // The job finished long ago and its run is gone (cancelled): no wait, a new probe.
  const stale = await slotsGh([], { ensureCheck: { status: "completed", conclusion: "success", ageMin: 60 } });
  assert.equal(stale.run().status, 0);
  assert.deepEqual(await stale.dispatched(), [OURS]);

  // Both dispatched at once: the release's run is the newer one, cancels itself and reads the push's.
  const race = await slotsGh([], { raceRun: { title: `scale probe ${BASE} vs ${HEAD} [ensure]` }, dispatchedRuns: "running" });
  r = race.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /another probe of this head started first: using .*runs\/1, cancelled .*runs\/2/);
  assert.deepEqual(await race.cancelled(), [2]);

  // The other way: --ensure starts after the release's run was dispatched but before it was listed, and gives way.
  const ensure = await slotsGh([], { raceRun: { title: `scale probe ${BASE} vs ${HEAD} [release]`, status: "queued", conclusion: null, legs: QUEUED }, dispatchedRuns: "running" });
  r = ensure.run("--ensure", "--head", HEAD);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /another probe of this head started first: using .*runs\/1, cancelled .*runs\/2/);
  assert.deepEqual(await ensure.cancelled(), [2]);

  // A probe of the same head someone started by hand (no tag) at the same moment: neither is cancelled, two run.
  const manual = await slotsGh([], { raceRun: { title: `scale probe ${BASE} vs ${HEAD}`, status: "queued", conclusion: null, legs: QUEUED }, dispatchedRuns: "running" });
  r = manual.run("--release-check", "--wait-min", "5");
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.deepEqual(await manual.cancelled(), [], "a run that can't be told apart is never cancelled");
  assert.match(r.stdout, /started the probe .*runs\/2/, "the release reads its own");
});

test("one probe per head: --start by hand always runs a new probe, never deduplicated", async () => {
  const g = await slotsGh([probe(80, BASE, HEAD, DONE), probe(81, BASE, HEAD, DONE, { title: `scale probe ${BASE} vs ${HEAD} [ensure]` })], { dispatchedRuns: "running" });
  const r = g.run("--start", "--head", HEAD);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(await g.dispatched(), [`scale probe ${BASE} vs ${HEAD} --ref main`], "no by: an untagged run");
  assert.deepEqual(await g.cancelled(), [], "a finished run of the pair never cancels a probe asked for by hand");
  assert.match(r.stdout, /started https:\/\/github\.com\/acme\/app\/actions\/runs\/82 /);
});

test("a-release-probe-goes-first: the probes' own token cancels nothing; the judge's file has one job that may start a round", async () => {
  for (const f of ["scale-probe.yml", "scale-planted.yml"]) {
    assert.doesNotMatch(await readFile(`.github/workflows/${f}`, "utf8"), /actions: write/, `${f}: its token can't cancel a run`);
  }
  const judge = await readFile(".github/workflows/scale-drift-judge.yml", "utf8");
  assert.equal(judge.match(/actions: write/g)?.length, 1);
  assert.match(judge.slice(judge.indexOf("\n  next-round:")), /actions: write[\s\S]*--next-round --head "\$HEAD_SHA" --round "\$ROUND"/, "the job that starts the next round, and only that");
  // The slots stay as invariant 963 has them: the release's probe goes first in them, it never gets more.
  const wf = await readFile(".github/workflows/scale-probe.yml", "utf8");
  assert.match(wf, /group: follow-up-probe-runner-\$\{\{ contains\(fromJSON\('\[1, 3\]'\), matrix\.n\) && 'a' \|\| 'b' \}\}\n\s+queue: max/);
});
