import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as b from "../scripts/scale-budget.mjs";
import { fileTempDir } from "./support/store-temp-dir";

// Fictional readings throughout: a reading every `everyMin` minutes, oldest first.
const P50 = b.CI_PEAK_P50_MB;
const series = (peaks: number[], everyMin = 40, startMs = Date.UTC(2026, 0, 5, 6)) =>
  peaks.map((peakMb, i) => ({ at: new Date(startMs + i * everyMin * 60_000).toISOString(), sha: `c0ffee${String(i).padStart(2, "0")}`, idleMb: b.CI_IDLE_P50_MB, peakMb }));
const wobble = (n: number, level = P50) => Array.from({ length: n }, (_, i) => level + [0, 1, -1, 2, -2, 1, 0][i % 7]);
/** The verdict main's scale-drift job gives after each push: the readings up to and including that push's. */
const verdicts = (rs: ReturnType<typeof series>) => rs.map((_, i) => b.peakDriftVerdict(rs.slice(0, i + 1)));

/**
 * drift-window-clears-after-a-fix (2026-12-15): main's scale-drift judged the last 15 judged peaks, so a fixed step held
 * it red for 15 more main pushes. Since main's push runs share one concurrency group (#845) that was ~10 hours, and the
 * red blocked releases. The window is now the last DRIFT_HOURS, at least DRIFT_MIN_READINGS, at most DRIFT_WINDOW.
 */
test("drift window: a fixed step clears within a few pushes, at today's pace and on a busy day", () => {
  for (const everyMin of [40, 15]) {
    const before = wobble(20); const step = wobble(15, P50 + 8); const fixed = wobble(15);
    const vs = verdicts(series([...before, ...step, ...fixed], everyMin));
    assert.equal(vs[19].over, false, `steady main is green (${everyMin} min apart)`);
    assert.equal(vs[34].over, true, `the step is red while it lasts (${everyMin} min apart)`);
    const clearedAfter = vs.slice(35).findIndex(v => !v.over) + 1;
    assert.ok(clearedAfter > 0, "it clears");
    assert.ok(clearedAfter <= Math.ceil(b.DRIFT_MIN_READINGS / 2) + (everyMin < 30 ? 3 : 0), `cleared after ${clearedAfter} pushes ${everyMin} min apart`);
    assert.ok(clearedAfter * everyMin <= 3 * 60, `cleared within 3 h (${clearedAfter * everyMin} min)`);
    assert.ok(vs.slice(35 + clearedAfter - 1).every(v => !v.over), "and stays green");
    // The count-only window it replaces needed more than half of DRIFT_WINDOW fixed readings.
    const old = [...before, ...step, ...fixed].map((_, i, all) => b.idleDriftVerdict(all.slice(0, i + 1), { p50Mb: P50, limitMb: b.PEAK_DRIFT_LIMIT_MB }));
    assert.equal(old.slice(35).findIndex(v => !v.over) + 1, Math.ceil(b.DRIFT_WINDOW / 2));
  }
});

test("drift window: a slow creep across many small commits still fails, and stays red", () => {
  // 0.25 MB a merge for 48 merges, each under any one run's noise: 12 MB in all.
  const creep = series(Array.from({ length: 48 }, (_, i) => Math.round(P50 - 2 + i * 0.25 + [0, 1, -1][i % 3])));
  const vs = verdicts(creep);
  const first = vs.findIndex(v => v.over);
  assert.ok(first > 0, "the creep goes red");
  assert.ok(creep[first].peakMb - P50 <= b.PEAK_DRIFT_LIMIT_MB + 3, `red by the time main sits ${creep[first].peakMb - P50} MB over`);
  assert.ok(vs.slice(first + 2).every(v => v.over), "and stays red while main keeps creeping");
  assert.ok(vs.at(-1)!.over && vs.at(-1)!.shiftMb > b.PEAK_DRIFT_LIMIT_MB);
});

test("drift window: the last DRIFT_HOURS, at least DRIFT_MIN_READINGS, at most DRIFT_WINDOW; fewer judge nothing", () => {
  const hourly = series(wobble(30), 60);
  assert.equal(b.driftWindow(hourly).length, b.DRIFT_MIN_READINGS, "a slow day reads the last DRIFT_MIN_READINGS");
  const busy = series(wobble(60), 5);
  assert.equal(b.driftWindow(busy).length, b.DRIFT_WINDOW, "a busy day is capped at DRIFT_WINDOW");
  const mid = series(wobble(30), 20);
  assert.equal(b.driftWindow(mid).length, b.DRIFT_HOURS * 3 + 1, "otherwise every reading of the last DRIFT_HOURS");
  const few = series(wobble(b.DRIFT_MIN_READINGS - 1, P50 + 20));
  assert.equal(b.peakDriftVerdict(few).over, false, "fewer than DRIFT_MIN_READINGS in all judge nothing");
  assert.equal(b.peakDriftVerdict([...series(wobble(10)).map(r => ({ ...r, peakMb: null })), ...few]).over, false, "readings without a peak don't count");
});

// A probe job's log: each tree's marker, then its run's scale-diag line, in the job's order.
const diag = (peakMb: number, idleMb: number, inPhase = true) => `2026-01-05T06:00:00.000Z scale-diag ${JSON.stringify({ judgedPeakMb: peakMb, idleMedianMb: idleMb, idleInPhase: inPhase, forcedFloorMb: idleMb - 25, runner: { node: "v24.0.0", kernel: "6.0.0-1-acme" } })}`;
const jobLog = (n: number, base: [number, number, boolean?], head: [number, number, boolean?]) => {
  const parts = { base: `PROBE-TREE base\n> acme-probe@1.0.0 test:scale\n${diag(...base)}`, head: `PROBE-TREE head\n${diag(...head)}` };
  return (n % 2 ? [parts.base, parts.head] : [parts.head, parts.base]).join("\nnoise line\n");
};
// Four runners at different levels (cross-runner ±5 MB): each pair shares its runner's level.
const RUNNERS = [-4, 3, 0, 5];
const noiseOnly = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl + [1, -1, 2, 0][i], 240 + lvl + [1, -3, 0, 0][i]]));
const realStep = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl + 9 + [1, -1, 0, 0][i], 240 + lvl]));

/**
 * confirm-drift-with-a-paired-probe (2026-12-15): main read 342 against 336 across runners while #875's same-runner
 * pairs read no growth. A red scale-drift is suspect until a same-runner paired probe confirms a step.
 */
test("paired probe: cross-runner noise clears, a real step confirms, too few pairs decide nothing", () => {
  const pairs = noiseOnly.map(b.probePair);
  assert.deepEqual(pairs.map(p => p && p.head.peakMb! - p.base.peakMb!), [1, -1, 2, 0], "each job's head and base, either order");
  const cleared = b.probeVerdict(pairs);
  assert.equal(cleared.state, "cleared", JSON.stringify(cleared));
  const confirmed = b.probeVerdict(realStep.map(b.probePair));
  assert.equal(confirmed.state, "confirmed", JSON.stringify(confirmed));
  assert.ok(confirmed.peak!.stepMb > b.PEAK_DRIFT_LIMIT_MB);
  // A job whose tree printed no scale-diag line (it failed before judging) is no pair.
  assert.equal(b.probePair("PROBE-TREE base\nnpm ERR! boom\nPROBE-TREE head\n" + diag(P50, 240)), null);
  assert.equal(b.probeVerdict([...noiseOnly.slice(0, 2).map(b.probePair), null, null]).state, "inconclusive");
  // A step only in the memory a forced collection leaves confirms too, whatever the idle windows' phase.
  const held = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl, false], [P50 + lvl, 255 + lvl, false]));
  assert.equal(b.probeVerdict(held.map(b.probePair)).state, "confirmed");
});

test("release drift check: green releases; red is suspect; the probe clears noise, refuses a real step, and refuses when it can't run", () => {
  assert.equal(b.releaseDriftDecision({ drift: "success" }).allow, true);
  assert.equal(b.releaseDriftDecision({ drift: null }).allow, true, "no finished scale-drift yet decides nothing");
  const suspect = b.releaseDriftDecision({ drift: "failure" });
  assert.equal(suspect.allow, false); assert.equal(suspect.probe, true, "red alone asks for the probe");
  const cleared = b.releaseDriftDecision({ drift: "failure", probe: b.probeVerdict(noiseOnly.map(b.probePair)) });
  assert.equal(cleared.allow, true, cleared.line); assert.match(cleared.line, /cross-runner/);
  const refused = b.releaseDriftDecision({ drift: "failure", probe: b.probeVerdict(realStep.map(b.probePair)) });
  assert.equal(refused.allow, false); assert.match(refused.line, /^refused: the paired probe confirms/);
  for (const probe of [{ state: "unavailable" as const, why: "the probe didn't finish within 90 min" }, b.probeVerdict([null, null, null, null])]) {
    const d = b.releaseDriftDecision({ drift: "failure", probe });
    assert.equal(d.allow, false, "a probe that can't decide never lets a red through"); assert.match(d.line, /SKIP_DRIFT_OK/);
  }
});

/** A fake gh for --release-check: answers the calls scale-probe.mjs makes, from a scenario, and records a started probe. */
async function fakeGh(dir: string, logs: string[], status = "completed") {
  const state = join(dir, "started");
  const path = join(dir, "gh");
  await writeFile(join(dir, "logs.json"), JSON.stringify(logs));
  await writeFile(path, `#!/usr/bin/env node
const fs = require("fs"); const a = process.argv.slice(2); const out = x => process.stdout.write(typeof x === "string" ? x : JSON.stringify(x));
const started = fs.existsSync(${JSON.stringify(state)}); const logs = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "logs.json"))}, "utf8"));
const run = { id: 77, status: ${JSON.stringify(status)}, conclusion: ${status === "completed" ? "\"success\"" : "null"}, display_title: "scale probe ${b.SCALE_PROBE_BASE} vs c0ffee0000000000000000000000000000000001 [release]", html_url: "https://github.com/acme/app/actions/runs/77" };
if (a[0] === "workflow" && a[1] === "run") { fs.appendFileSync(${JSON.stringify(state)}, a.join(" ") + "\\n"); process.exit(0); }
const p = a[a.length - 1];
if (/commits\\?sha=main/.test(p)) out([{ sha: "c0ffee0000000000000000000000000000000001" }]);
else if (/check-runs\\?check_name=scale-drift/.test(p)) out({ check_runs: [{ status: "completed", conclusion: "failure" }] });
else if (/commits\\/main$/.test(p)) out({ sha: "c0ffee0000000000000000000000000000000001" });
else if (/workflows\\/scale-probe.yml\\/runs/.test(p)) out({ workflow_runs: started ? [run] : [] });
else if (/workflows\\/scale-planted.yml\\/runs/.test(p)) out({ workflow_runs: [] });
else if (/runs\\/77\\/jobs/.test(p)) out({ jobs: logs.map((_, i) => ({ id: 100 + i, name: "pair (" + (i + 1) + ")", status: run.status })) });
else if (/runs\\/77$/.test(p)) out(run);
else if (/jobs\\/(\\d+)\\/logs$/.test(p)) out(logs[Number(/jobs\\/(\\d+)/.exec(p)[1]) - 100]);
else { process.stderr.write("fake gh: unexpected " + a.join(" ")); process.exit(1); }
`);
  await chmod(path, 0o755);
  return { path, state };
}

test("scale-probe --release-check: a noise-only red starts the probe, which clears it (exit 0); a real step is refused (exit 3)", async () => {
  for (const [logs, status, line] of [[noiseOnly, 0, /cross-runner level, not a step/], [realStep, 3, /refused: the paired probe confirms/]] as const) {
    const dir = fileTempDir("scale-probe-");
    const gh = await fakeGh(dir, [...logs]);
    const r = spawnSync(process.execPath, ["scripts/scale-probe.mjs", "--release-check"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", SCALE_PROBE_GH: gh.path, SCALE_PROBE_POLL_MS: "10" } });
    assert.equal(r.status, status, r.stdout + r.stderr);
    assert.match(r.stdout, line);
    assert.match(await readFile(gh.state, "utf8"), new RegExp(`workflow run scale-probe.yml .*base=${b.SCALE_PROBE_BASE.replace(/\./g, "\\.")} -f head=c0ffee0{33}1`), "it started the probe for the budget's tree against main's head");
  }
});

test("scale-probe --release-check: a probe still running at --wait-min refuses naming SKIP_DRIFT_OK; a rerun reuses that probe", async () => {
  assert.equal(b.PROBE_WAIT_MIN, 45, "a release runs under a 5300 s timeout, so it waits 45 min at most");
  const dir = fileTempDir("scale-probe-wait-");
  const gh = await fakeGh(dir, [...noiseOnly], "in_progress");
  const release = () => spawnSync(process.execPath, ["scripts/scale-probe.mjs", "--release-check", "--wait-min", "0.002"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", SCALE_PROBE_GH: gh.path, SCALE_PROBE_POLL_MS: "10" } });
  const first = release();
  assert.equal(first.status, 3, first.stdout + first.stderr);
  assert.match(first.stdout, /started the probe .*waiting up to 0\.002 min/);
  assert.match(first.stdout, /didn't finish within .*is still running.*Rerun the release when it's done.*SKIP_DRIFT_OK/s);
  const second = release();
  assert.equal(second.status, 3, second.stdout + second.stderr);
  assert.match(second.stdout, /reusing the probe https:\/\/github\.com\/acme\/app\/actions\/runs\/77/);
  assert.equal((await readFile(gh.state, "utf8")).trim().split("\n").length, 1, "the rerun started no second probe");
});

test("scale-probe.yml: started by hand or by a release only, read-only, pinned, two runners at most, time-bounded", async () => {
  const wf = await readFile(".github/workflows/scale-probe.yml", "utf8");
  const on = wf.split(/^on:$/m)[1]!.split(/^\S/m)[0]!;
  assert.match(on, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(on, /pull_request|push|schedule/, "never part of a PR's or main's checks");
  assert.match(wf, /^permissions:\n\s{2}contents: read\n/m, "a read-only token");
  assert.doesNotMatch(wf, /permissions:[\s\S]*?(write)/, "nothing writes");
  assert.doesNotMatch(wf, /secrets\./, "no secrets");
  for (const [, ref] of wf.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref!, /^[0-9a-f]{40}$/, "every action pinned to a commit");
  // follow-up-leaves-runner-headroom: its pairs share two runner slots with planted runs (tests/runner-headroom.test.ts).
  assert.match(wf, /max-parallel: 2\b/);
  assert.equal(/n: \[([^\]]*)\]/.exec(wf)![1]!.split(",").length, b.PROBE_PAIRS);
  assert.match(wf, /timeout-minutes: \d+/);
  assert.match(wf, /^run-name: scale probe \$\{\{ inputs\.base \}\} vs \$\{\{ inputs\.head \}\}\$\{\{ inputs\.by && format\(' \[\{0\}\]', inputs\.by\) \|\| '' \}\}$/m, "the title scale-probe.mjs finds a probe by, and who started it");
  assert.match(wf, /echo "PROBE-TREE \$t"/, "each tree's marker, which probePair reads");
  // Its runs are scale-probe.yml's, never ci.yml's, so scale-readings never counts them as gate readings.
  assert.match(await readFile("scripts/scale-readings.mjs", "utf8"), /actions\/workflows\/ci\.yml\/runs/);
  assert.match(b.SCALE_PROBE_BASE, /^v\d+\.\d+\.\d+(-[a-z]+\.\d+)?$/, "the base is a release tag");
});

// A real step down (main got smaller): confirmed the other way, so the budget sits loose.
const stepDown = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl - 9 + [1, -1, 0, 0][i], 230 + lvl]));

/**
 * probe-base-holds-both-budgets (2026-12-20): SCALE_PROBE_BASE is v2.10.0-beta.0, the first release cut holding #1022's
 * one-path peak (merge 5fe48553) and the 12-19 idle re-derivation. The interim base v2.9.0 held only the idle tree: there
 * main's one-path peak read about 12 MB lower, so a peak step up to that size read `lower` (allowed). Against one tree
 * for both, main at the budgets' level clears and a real peak step confirms.
 */
test("probe base v2.10.0-beta.0: one tree for both budgets; level clears, a peak step confirms", () => {
  assert.equal(b.SCALE_PROBE_BASE, "v2.10.0-beta.0", "the first release holding #1022's merge (5fe48553) and the 12-19 idle code");
  const atLevel = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl + [1, -1, 0, 0][i], 240 + lvl + [1, -1, 0, -2][i]]));
  const level = b.driftJudgement(b.probeVerdict(atLevel.map(b.probePair)));
  assert.equal(level.state, "cleared", level.line); assert.equal(level.allow, true, level.line);
  // A +9 peak step: against v2.9.0's tree it netted about -3 (lower, allowed); against one tree it confirms.
  const step = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl + 9 + [1, -1, 0, 0][i], 240 + lvl]));
  const stepped = b.driftJudgement(b.probeVerdict(step.map(b.probePair)));
  assert.equal(stepped.state, "confirmed", stepped.line); assert.equal(stepped.allow, false, stepped.line);
  const interim = RUNNERS.map((lvl, i) => jobLog(i + 1, [P50 + lvl, 240 + lvl], [P50 + lvl - 12 + 9 + [1, -1, 0, 0][i], 240 + lvl]));
  assert.notEqual(b.driftJudgement(b.probeVerdict(interim.map(b.probePair))).state, "confirmed", "the interim base hid the same step");
});

/**
 * drift-is-judged-by-its-probe (2026-12-17): main's scale-drift went red on runner level alone (probe 49954926740
 * cleared it: peak +1.5, idle -2.5 over 4 pairs). A step is now only suspect: scale-drift warns, a probe is started,
 * and the workflow_run judge and a release read one verdict (driftJudgement), so they never disagree.
 */
test("drift judgement: the judge and a release read one verdict for every probe outcome", () => {
  const outcomes = {
    cleared: b.probeVerdict(noiseOnly.map(b.probePair)),
    lower: b.probeVerdict(stepDown.map(b.probePair)),
    confirmed: b.probeVerdict(realStep.map(b.probePair)),
    inconclusive: b.probeVerdict([null, null, null, null]),
    unavailable: { state: "unavailable" as const, why: "the probe was cancelled" },
  };
  assert.equal(outcomes.lower.state, "lower", JSON.stringify(outcomes.lower));
  const expected = { cleared: [true, null], lower: [true, "down"], confirmed: [false, "up"], inconclusive: [false, null], unavailable: [false, null] } as const;
  for (const [name, probe] of Object.entries(outcomes)) {
    const j = b.driftJudgement(probe);
    assert.deepEqual([j.allow, j.alert], expected[name as keyof typeof expected], name);
    for (const input of [{ drift: "success", step: true }, { drift: "failure", step: false }, { drift: "failure", step: true }]) {
      const d = b.releaseDriftDecision({ ...input, probe });
      assert.equal(d.allow, j.allow, `${name} ${JSON.stringify(input)}: the release decides as the judge does (${d.line})`);
    }
  }
  const suspect = b.releaseDriftDecision({ drift: "success", step: true });
  assert.equal(suspect.allow, false); assert.equal(suspect.probe, true, "a green scale-drift that saw a step still asks for the probe");
  assert.match(suspect.line, /scale-drift saw a step on main: suspect/);
  assert.equal(b.releaseDriftDecision({ drift: "success", step: false }).allow, true);
});

/**
 * A fake gh for --ensure, --judge and --release-check: `runs` are scale-probe.yml's dispatch runs, `logs` the pair jobs'
 * logs of run 77; it records each write (workflow run, issue POST/PATCH) in `writes`.
 */
async function scenarioGh(dir: string, s: { runs?: readonly object[]; logs?: readonly string[]; mainSha?: string; ancestors?: string[]; openAlert?: object | null; drift?: string; probeCheck?: string | null; dispatchFails?: boolean; startedRun?: object }) {
  const writes = join(dir, "writes"); const path = join(dir, "gh"); const spec = join(dir, "spec.json");
  await writeFile(spec, JSON.stringify({ runs: [], logs: [], mainSha: "c0ffee0000000000000000000000000000000002", ancestors: [], openAlert: null, drift: "success", probeCheck: null, ...s }));
  await writeFile(path, `#!/usr/bin/env node
const fs = require("fs"); const a = process.argv.slice(2); const out = x => process.stdout.write(typeof x === "string" ? x : JSON.stringify(x));
const s = JSON.parse(fs.readFileSync(${JSON.stringify(spec)}, "utf8")); const started = fs.existsSync(${JSON.stringify(writes)}) && /workflow run/.test(fs.readFileSync(${JSON.stringify(writes)}, "utf8"));
// The started run's title carries who started it (the dispatch's by= input), as scale-probe.yml's run-name does.
const by = started ? (/by=(\\w+)/.exec(fs.readFileSync(${JSON.stringify(writes)}, "utf8")) || [])[1] : null;
if (by && s.startedRun && !/\\]$/.test(s.startedRun.display_title)) s.startedRun.display_title += " [" + by + "]";
const runs = started && s.startedRun ? [s.startedRun, ...s.runs] : s.runs;
if (a[0] === "workflow" && a[1] === "run") { if (s.dispatchFails) { process.stderr.write("HTTP 403: Resource not accessible by integration"); process.exit(1); } fs.appendFileSync(${JSON.stringify(writes)}, a.join(" ") + "\\n"); process.exit(0); }
if (a.includes("-X")) { fs.appendFileSync(${JSON.stringify(writes)}, a.join(" ") + "\\n"); out("{}"); process.exit(0); }
const p = a[a.length - 1];
if (/commits\\?sha=main/.test(p)) out([{ sha: s.mainSha }]);
else if (/check-runs\\?check_name=scale-drift-probe$/.test(p)) out({ check_runs: s.probeCheck ? [{ status: "completed", conclusion: s.probeCheck }] : [] });
else if (/check-runs\\?check_name=scale-drift$/.test(p)) out({ check_runs: [{ status: "completed", conclusion: s.drift }] });
else if (/commits\\/main$/.test(p)) out({ sha: s.mainSha });
else if (/compare\\/(\\w+)\\.\\.\\.(\\w+)$/.test(p)) { const [, x] = /compare\\/(\\w+)\\.\\.\\./.exec(p); out({ status: s.ancestors.includes(x) ? "ahead" : "diverged" }); }
else if (/workflows\\/scale-probe.yml\\/runs/.test(p)) out({ workflow_runs: runs });
else if (/workflows\\/scale-planted.yml\\/runs/.test(p)) out({ workflow_runs: [] });
else if (/issues\\?labels=/.test(p)) out(s.openAlert ? [s.openAlert] : []);
else if (/runs\\/(\\d+)\\/jobs/.test(p)) { const r = [...runs, s.startedRun].find(r => r && r.id === Number(/runs\\/(\\d+)\\/jobs/.exec(p)[1])); const st = !r || r.status === "queued" ? "queued" : r.status === "completed" ? "completed" : "in_progress"; out({ jobs: s.logs.map((_, i) => ({ id: 100 + i, name: "pair (" + (i + 1) + ")", status: st })) }); }
else if (/runs\\/(\\d+)$/.test(p)) { const id = Number(/runs\\/(\\d+)$/.exec(p)[1]); out([...runs, s.startedRun].find(r => r && r.id === id)); }
else if (/jobs\\/(\\d+)\\/logs$/.test(p)) out(s.logs[Number(/jobs\\/(\\d+)/.exec(p)[1]) - 100]);
else { process.stderr.write("fake gh: unexpected " + a.join(" ")); process.exit(1); }
`);
  await chmod(path, 0o755);
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/scale-probe.mjs", ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", SCALE_PROBE_GH: path, SCALE_PROBE_POLL_MS: "10" } });
  const written = async () => { try { return (await readFile(writes, "utf8")).trim().split("\n").filter(Boolean); } catch { return []; } };
  return { run, written };
}
const SHA1 = "c0ffee0000000000000000000000000000000001", SHA2 = "c0ffee0000000000000000000000000000000002";
const probeRun = (id: number, head: string, status = "completed", conclusion: string | null = "success", base = b.SCALE_PROBE_BASE) =>
  ({ id, status, conclusion, display_title: `scale probe ${base} vs ${head}`, html_url: `https://github.com/acme/app/actions/runs/${id}` });

test("scale-probe --ensure: a step starts a probe and passes as suspect; a running probe of main is reused; no probe fails", async () => {
  const fresh = await scenarioGh(fileTempDir("ensure-"), { startedRun: probeRun(77, SHA2, "queued", null) });
  const r = fresh.run("--ensure", "--head", SHA2);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /::warning title=scale-drift suspect::.*probe https:\/\/github\.com\/acme\/app\/actions\/runs\/77/);
  assert.match((await fresh.written()).join("\n"), new RegExp(`workflow run scale-probe.yml .*base=${b.SCALE_PROBE_BASE.replace(/\./g, "\\.")} -f head=${SHA2}`));

  // A probe still running for an earlier commit of main decides for this push too; a finished one doesn't.
  const running = await scenarioGh(fileTempDir("ensure-reuse-"), { runs: [probeRun(70, SHA1, "in_progress", null)], ancestors: [SHA1] });
  const reused = running.run("--ensure", "--head", SHA2);
  assert.equal(reused.status, 0, reused.stdout + reused.stderr);
  assert.match(reused.stdout, /reusing the probe .*runs\/70/);
  assert.deepEqual(await running.written(), [], "no second probe while one runs");
  const finished = await scenarioGh(fileTempDir("ensure-old-"), { runs: [probeRun(70, SHA1)], ancestors: [SHA1], startedRun: probeRun(77, SHA2, "queued", null) });
  assert.equal(finished.run("--ensure", "--head", SHA2).status, 0);
  assert.equal((await finished.written()).length, 1, "a finished probe of an earlier commit is never reused: a step since would pass unprobed");
  const otherBase = await scenarioGh(fileTempDir("ensure-base-"), { runs: [probeRun(70, SHA1, "in_progress", null, "v0.0.1")], ancestors: [SHA1], startedRun: probeRun(77, SHA2, "queued", null) });
  assert.equal(otherBase.run("--ensure", "--head", SHA2).status, 0);
  assert.equal((await otherBase.written()).length, 1, "a probe of another base decides nothing about the budget's drift");

  const denied = await scenarioGh(fileTempDir("ensure-denied-"), { dispatchFails: true });
  const fail = denied.run("--ensure", "--head", SHA2);
  assert.equal(fail.status, 1, "it fails only when it can't get a probe");
  assert.match(fail.stdout, /::error::scale-drift saw a step and couldn't get a paired probe .*403/);
});

test("scale-probe --judge: confirmed is red and opens the alert; cleared is green; others' probes are skipped", async () => {
  const confirmed = await scenarioGh(fileTempDir("judge-up-"), { runs: [probeRun(77, SHA2)], logs: [...realStep], ancestors: [] });
  const up = confirmed.run("--judge", "--run", "77");
  assert.equal(up.status, 1, up.stdout + up.stderr);
  assert.match(up.stdout, /opened the drift alert: Scale drift: main stepped up/);
  const post = (await confirmed.written()).join("\n");
  assert.match(post, /-X POST repos\/acme\/app\/issues [\s\S]*labels\[\]=scale-drift/);
  assert.match(post, new RegExp(`scale-drift-head: ${SHA2}`));

  const update = await scenarioGh(fileTempDir("judge-update-"), { runs: [probeRun(77, SHA2)], logs: [...realStep], openAlert: { number: 5, body: `<!-- scale-drift-head: ${SHA1} -->` } });
  assert.equal(update.run("--judge", "--run", "77").status, 1);
  assert.match((await update.written()).join("\n"), /-X PATCH repos\/acme\/app\/issues\/5 /, "an open alert is updated, not doubled");

  const cleared = await scenarioGh(fileTempDir("judge-clear-"), { runs: [probeRun(77, SHA2)], logs: [...noiseOnly], openAlert: { number: 5, body: `<!-- scale-drift-head: ${SHA1} -->` }, ancestors: [SHA1] });
  const ok = cleared.run("--judge", "--run", "77");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match((await cleared.written()).join("\n"), /issues\/5\/comments[\s\S]*issues\/5 -f state=closed/, "a later commit of main that clears closes the alert");
  const late = await scenarioGh(fileTempDir("judge-late-"), { mainSha: SHA2, runs: [probeRun(77, SHA1)], logs: [...noiseOnly], openAlert: { number: 5, body: `<!-- scale-drift-head: ${SHA2} -->` }, ancestors: [SHA1] });
  assert.equal(late.run("--judge", "--run", "77").status, 0);
  assert.deepEqual(await late.written(), [], "an older probe finishing late never closes a newer alert");

  const down = await scenarioGh(fileTempDir("judge-down-"), { runs: [probeRun(77, SHA2)], logs: [...stepDown] });
  const lower = down.run("--judge", "--run", "77");
  assert.equal(lower.status, 0, "a step down never turns anything red");
  assert.match(lower.stdout, /opened the drift alert: .*stepped down .*re-derive/);

  const cancelled = await scenarioGh(fileTempDir("judge-cancel-"), { runs: [probeRun(77, SHA2, "completed", "cancelled")] });
  const c = cancelled.run("--judge", "--run", "77");
  assert.equal(c.status, 1, "a cancelled probe is unconfirmed, never cleared");
  assert.deepEqual(await cancelled.written(), [], "and raises no alert");

  for (const [what, spec] of [["another base", { runs: [probeRun(77, SHA2, "completed", "success", "v0.0.1")], logs: [...realStep] }], ["a commit not on main", { mainSha: SHA2, runs: [probeRun(77, SHA1)], logs: [...realStep] }]] as const) {
    const g = await scenarioGh(fileTempDir("judge-skip-"), spec);
    const r = g.run("--judge", "--run", "77");
    assert.equal(r.status, 0, `${what}: ${r.stdout}${r.stderr}`); assert.match(r.stdout, /not a drift probe/);
    assert.deepEqual(await g.written(), [], `${what}: no alert`);
  }
});

test("scale-probe --release-check: a green scale-drift that saw a step waits for the judge's verdict on its exact head", async () => {
  const g = await scenarioGh(fileTempDir("release-step-"), { drift: "success", probeCheck: "success", runs: [probeRun(77, SHA2)], logs: [...realStep] });
  const r = g.run("--release-check");
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /scale-drift saw a step on main: suspect[\s\S]*reusing the probe .*runs\/77[\s\S]*refused: the paired probe confirms/);
  // A release judges its exact head: a probe still running for an earlier commit (which --ensure reuses) would pass a
  // step that landed after that commit, and a release gets no next push to check again.
  const earlier = await scenarioGh(fileTempDir("release-earlier-"), { mainSha: SHA2, drift: "success", probeCheck: "success", runs: [probeRun(70, SHA1, "in_progress", null)], ancestors: [SHA1], startedRun: probeRun(77, SHA2), logs: [...realStep] });
  const e = earlier.run("--release-check");
  assert.equal(e.status, 3, e.stdout + e.stderr);
  assert.doesNotMatch(e.stdout, /reusing the probe .*runs\/70/, "never an earlier commit's probe");
  assert.match(e.stdout, /left .*runs\/70 .*a leg has started/, "a-release-probe-goes-first: a probe with a leg running keeps its place");
  assert.match(e.stdout, /started the probe .*runs\/77[\s\S]*refused: the paired probe confirms/);
  assert.match((await earlier.written()).join("\n"), new RegExp(`workflow run scale-probe.yml .*-f head=${SHA2}`), "it started a probe of the release head");
  const quiet = await scenarioGh(fileTempDir("release-quiet-"), { drift: "success", probeCheck: "skipped" });
  const q = quiet.run("--release-check");
  assert.equal(q.status, 0, q.stdout + q.stderr); assert.match(q.stdout, /scale-drift on main: success/);
});

test("drift-is-judged-by-its-probe: least privilege; scale-drift warns, scale-drift-probe starts, the judge decides", async () => {
  const ci = await readFile(".github/workflows/ci.yml", "utf8");
  const job = (id: string) => new RegExp(`^  ${id}:\\n((?: {4}.*\\n|\\n)*?)(?=^  \\S|(?![\\s\\S]))`, "m").exec(ci)![1]!;
  const drift = job("scale-drift"), probe = job("scale-drift-probe");
  assert.match(drift, /permissions:\n {6}contents: read\n {6}actions: read\n/);
  assert.match(drift, /node scripts\/scale-readings\.mjs --drift --suspect/);
  assert.match(drift, /step: \$\{\{ steps\.drift\.outputs\.step \}\}/);
  assert.match(probe, /needs: scale-drift\n {4}if: \$\{\{ !cancelled\(\) && needs\.scale-drift\.result == 'success' && needs\.scale-drift\.outputs\.step == 'true' \}\}/);
  assert.match(probe, /permissions:\n {6}contents: read\n {6}actions: write\n/);
  assert.match(probe, /scale-probe\.mjs --ensure --head "\$HEAD_SHA"/);
  assert.doesNotMatch(probe, /issues: write/);
  assert.equal(ci.match(/actions: write/g)?.length, 1, "only the dispatch may start workflows");
  assert.doesNotMatch(ci, /issues: write/);
  const judge = await readFile(".github/workflows/scale-drift-judge.yml", "utf8");
  assert.match(judge, /^on:\n {2}workflow_run:\n {4}workflows: \["Scale probe"\]\n {4}types: \[completed\]\n/m);
  assert.match(await readFile(".github/workflows/scale-probe.yml", "utf8"), /^name: Scale probe$/m, "the workflow the judge listens to");
  assert.match(judge, /^permissions:\n {2}contents: read\n {2}actions: read\n {2}issues: write\n\n/m);
  // The judge job itself starts nothing: actions: write is next-round's alone (tests/scale-probe-cant-tell.test.ts).
  assert.doesNotMatch(judge.slice(0, judge.indexOf("\n  next-round:")), /actions: write/);
  assert.doesNotMatch(judge, /contents: write|secrets\./);
  assert.match(judge, /scale-probe\.mjs --judge --run "\$RUN_ID"/);
  assert.match(judge, /RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/, "its only input is the run id, passed through env");
  assert.doesNotMatch(judge, /scale-readings|rerun/, "it never re-runs scale-drift");
  for (const f of ["ci.yml", "scale-probe.yml", "scale-live.yml", "scale-planted.yml", "publish-npm.yml", "release-note.yml"]) {
    assert.doesNotMatch(await readFile(`.github/workflows/${f}`, "utf8"), /issues: write/, `${f}: no issue writes`);
  }
});
