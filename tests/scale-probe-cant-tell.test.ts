import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as b from "../scripts/scale-budget.mjs";
import { INPUTS, fingerprintId } from "../scripts/server-fingerprint.mjs";
import { fileTempDir } from "./support/store-temp-dir";

// a-probe-says-when-it-cant-tell (2026-12-23): two probes of one worker's code answered "lower" and "stepped up", since the
// idle medians compared a late reading with an early one, and the second stopped v2.10.1. Real probe readings are
// tests/fixtures/ci-scale-probes.txt and ci-one-tree-readings.txt; shas, run ids and every other number here are invented.
const text = await readFile("tests/fixtures/ci-scale-probes.txt", "utf8");
const real = (run: string) => text.split(/^# RUN /m).find(r => r.startsWith(run))!.split(/^# JOB .*$/m).slice(1).map(b.probePair);

type Read = { floor: number; peak: number; idle?: number; waitS?: number };
const read = (r: Read): b.ProbeReading => ({ forcedFloorMb: r.floor, peakMb: r.peak, idleMb: r.idle ?? r.floor + 25, waitS: r.waitS ?? 0, inPhase: true });
const pair = (floor: number, peak: number, server: string | null = null): b.ProbePair => ({ base: read({ floor: 200, peak: 230 }), head: read({ floor: 200 + floor, peak: 230 + peak }), server });
const pairs = (n: number, floor: number, peak: number) => Array.from({ length: n }, () => pair(floor, peak));

test("replay: neither probe of one worker's code confirms, alone or together; a real step still does", () => {
  const [first, second] = [b.probeVerdict(real("51199086927")), b.probeVerdict(real("51218052546"))];
  assert.equal(first.state, "lower", b.probeNumbers(first));
  assert.equal(second.state, "cleared", b.probeNumbers(second));
  assert.ok(second.idleStepMb! > b.DRIFT_LIMIT_MB, "its idle median is the step that stopped v2.10.1");
  assert.deepEqual(second.idleLate, { base: 1, head: 3 }, "three pairs set a late head reading against an early base one");
  assert.equal(b.probeVerdict([...real("51199086927"), ...real("51218052546")]).state, "lower");
  const step = b.probeVerdict(real("51174117732"));
  assert.equal(step.state, "confirmed", b.probeNumbers(step));
});

test("the known noise of a pair decides: +5 MB on either side of it, on either leg", () => {
  // The same +5 MB: over the noise with enough pairs, inside it with four.
  assert.equal(b.probeVerdict(pairs(4, 5, 0)).state, "inconclusive");
  assert.equal(b.probeVerdict(pairs(8, 5, 0)).state, "confirmed");
  assert.equal(b.probeVerdict(pairs(4, 0, 5)).state, "confirmed", "the peak's noise is half the floor's");
  // Four pairs that agree exactly say nothing about their own noise: the verdict never reads their spread.
  assert.equal(b.probeVerdict(pairs(4, 3.7, 0)).state, "inconclusive");
  assert.equal(b.probeVerdict(pairs(12, 0, 0)).state, "cleared");
  assert.equal(b.probeVerdict(pairs(12, 3, 0)).state, "inconclusive", "under the limit, yet +5 isn't ruled out: not cleared");
  // One leg down never hides that the other can't be told.
  assert.equal(b.probeVerdict(pairs(4, 1, -20)).state, "inconclusive");
  assert.equal(b.probeVerdict(pairs(4, -12, 0)).state, "lower");
});

test("on one tree's real readings the rule blocks far less for nothing and catches +5 MB more often than the medians did", async () => {
  const tree = (await readFile("tests/fixtures/ci-one-tree-readings.txt", "utf8")).split("\n").filter(l => l && !l.startsWith("#")).map(l => { const [floor, peak, idle, waitS] = l.split(" ").map(Number); return { floor: floor!, peak: peak!, idle: idle!, waitS: waitS! }; });
  const sd = (xs: number[]) => { const m = xs.reduce((a, x) => a + x, 0) / xs.length; return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); };
  assert.ok(Math.abs(sd(tree.map(r => r.floor)) * Math.SQRT2 - b.PROBE_FLOOR_SD_MB) < 0.1);
  assert.ok(Math.abs(sd(tree.map(r => r.peak)) * Math.SQRT2 - b.PROBE_PEAK_SD_MB) < 0.1);
  let s = 7; const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const pick = () => tree[Math.floor(rnd() * tree.length)]!;
  const medians = (ps: b.ProbePair[]) => b.median(ps.map(p => p.head.peakMb! - p.base.peakMb!)) > 4 || b.median(ps.map(p => p.head.idleMb - p.base.idleMb)) > 3.8;
  const rates = (floor: number, peak: number, n = 3000) => {
    let before = 0, now = 0;
    for (let i = 0; i < n; i++) {
      const ps = Array.from({ length: b.PROBE_MAX_PAIRS }, () => { const h = pick(); return { base: read(pick()), head: read({ floor: h.floor + floor, idle: h.idle + floor, peak: h.peak + peak, waitS: h.waitS }) }; });
      if (medians(ps.slice(0, 4))) before++;
      for (let k = b.PROBE_PAIRS; k <= b.PROBE_MAX_PAIRS; k += b.PROBE_PAIRS) { const v = b.probeVerdict(ps.slice(0, k)); if (v.state === "inconclusive") continue; if (v.state === "confirmed") now++; break; }
    }
    return { before: before / n, now: now / n };
  };
  const nothing = rates(0, 0); assert.ok(nothing.before > 0.2 && nothing.now < 0.06, JSON.stringify(nothing));
  // Undecided counts as not caught: a release goes on then.
  for (const [what, f, p] of [["everywhere", 5, 5], ["idle and floor only", 5, 0], ["peak only", 0, 5]] as const) { const r = rates(f, p); assert.ok(r.now > r.before, `${what}: ${JSON.stringify(r)}`); }
});

test("looks come at 4, 8 and 12 pairs only: pairs read in between wait, and never buy an extra look", () => {
  assert.equal(b.PROBE_MAX_PAIRS, b.PROBE_ROUNDS * b.PROBE_PAIRS);
  assert.equal(b.PROBE_LOOK_Z.length, b.PROBE_ROUNDS, "one threshold per look");
  assert.deepEqual([...b.PROBE_LOOK_Z].sort((x, y) => y - x), [...b.PROBE_LOOK_Z], "stricter early");
  const seven = b.probeVerdict([...pairs(4, 3, 0), ...pairs(3, 40, 40)]);
  assert.deepEqual([seven.state, seven.pairs, seven.read], ["inconclusive", 4, 7]);
  assert.match(b.probeNumbers(seven), /over 4 pairs \(3 more read, judged with the next round\)/);
  assert.equal(b.probeVerdict([...pairs(4, 3, 0), ...pairs(4, 40, 40)]).state, "confirmed");
  assert.equal(b.probeVerdict(pairs(3, 0, 0)).state, "inconclusive");
  const noFloor = pairs(4, 0, 0).map(p => ({ ...p, head: { ...p.head, forcedFloorMb: null } }));
  assert.deepEqual([b.probeVerdict(noFloor).state, b.probeVerdict(noFloor).read], ["inconclusive", 0], "a pair without a forced floor is no pair");
});

test("pool-only-the-same-server: every pair with the same fingerprint counts, whatever it read, oldest first; nothing else does", () => {
  const [X, Y] = ["a".repeat(64), "b".repeat(64)];
  const leg = (id: number, at: number, floor: number, server: string | null) => ({ id, at, pair: pair(floor, 0, server) });
  const steps = (ps: b.ProbePair[]) => ps.map(p => p.head.forcedFloorMb! - p.base.forcedFloorMb!);
  const own = [leg(3, 30, 1, X), leg(4, 40, 2, X)];
  assert.deepEqual(steps(b.pooledPairs(own, [leg(1, 10, 50, X), leg(2, 20, -50, X), leg(5, 50, 9, Y), leg(6, 60, 9, null)])), [50, -50, 1, 2]);
  assert.deepEqual(steps(b.pooledPairs([leg(3, 30, 1, null), leg(4, 40, 2, null)], [leg(1, 10, 50, null)])), [1, 2], "no fingerprint proves nothing");
  assert.deepEqual(steps(b.pooledPairs([leg(3, 30, 1, X), leg(4, 40, 2, null)], [leg(1, 10, 50, X)])), [1, 2], "one own pair unproven: its commit's pairs only");
  assert.deepEqual(b.pooledPairs([], [leg(1, 10, 50, X)]), [], "never a verdict from other commits' pairs alone");
  assert.equal(b.probePair(`2026-01-05T06:00:00.0000000Z PROBE-FINGERPRINT ${X}\nPROBE-TREE base\nx\nPROBE-TREE head\nx`), null);
  // The id is equal exactly when every input is.
  const inputs = Object.fromEntries(INPUTS.map(([n]) => [n, `hash of ${n}`]));
  for (const [n] of INPUTS) assert.notEqual(fingerprintId(inputs), fingerprintId({ ...inputs, [n]: "other" }), n);
  assert.throws(() => fingerprintId({ ...inputs, [INPUTS[0]![0]]: "" }), /no hash for/);
});

test("beta, rc and stable on every answer: only a confirmed step stops a beta; nothing but cleared is called cleared", () => {
  assert.deepEqual(["2.11.0-beta.3", "2.11.0-rc.0", "2.11.0", null, "2.11.0-beta"].map(b.releaseKind), ["beta", "stable", "stable", "stable", "stable"]);
  const answers = {
    cleared: b.probeVerdict(pairs(12, 0, 0)), lower: b.probeVerdict(pairs(4, -12, -12)), confirmed: b.probeVerdict(pairs(4, 12, 12)),
    "4 undecided": { ...b.probeVerdict(pairs(4, 3, 0)), next: "Started 4 more pairs: https://github.com/acme/app/actions/runs/9" },
    "8 undecided": b.probeVerdict(pairs(8, 3, 0)), "12 undecided": b.probeVerdict(pairs(12, 3, 0)),
    "never ran": { state: "unavailable" as const, why: "the probe never started" },
    "no pair yet": { ...b.probeVerdict([]), next: "Started 4 more pairs" },
  };
  const goesOn = { cleared: [true, true, true], lower: [true, true, true], confirmed: [false, false, false], "4 undecided": [true, false, false], "8 undecided": [true, false, false], "12 undecided": [true, true, true], "never ran": [false, false, false], "no pair yet": [true, false, false] };
  for (const [name, probe] of Object.entries(answers)) {
    const got = ["2.11.0-beta.3", "2.11.0-rc.0", "2.11.0"].map(v => b.releaseDriftDecision({ drift: "success", step: true, probe, kind: b.releaseKind(v) }));
    assert.deepEqual(got.map(d => d.allow), goesOn[name as keyof typeof goesOn], name);
    // No verdict says so before anything else, and never opens with the step nobody confirmed.
    if (name === "never ran") for (const d of got) assert.match(d.line, /^refused: the probe never started, so nothing was judged \(no step is confirmed\)\./);
    if (name === "no pair yet") for (const d of got.slice(1)) assert.match(d.line, /^refused for now: the probe has read no pair yet, so nothing was judged \(no step is confirmed\)\. Started 4 more pairs/);
    if (!name.includes("undecided")) continue;
    for (const d of got) {
      assert.match(d.line, /can't tell.*not cleared/); assert.match(d.line, /after a forced collection \+3 MB \([+-][\d.]+ to \+[\d.]+ MB, limit 3\.8\), peak .* over \d+ pairs/);
      assert.match(d.line, d.allow ? /^going on WITHOUT a cleared probe/ : /^refused for now[\s\S]*Rerun the release[\s\S]*SKIP_DRIFT_OK/);
      if (name === "4 undecided") assert.match(d.line, /Started 4 more pairs: .*runs\/9/);
    }
  }
  assert.equal(b.driftJudgement(answers["12 undecided"]).alert, "undecided");
  assert.equal(b.driftJudgement(answers["8 undecided"]).alert, null);
});

const [OLD, HEAD, NEXT] = [1, 2, 3].map(n => `c0ffee${"0".repeat(33)}${n}`) as [string, string, string];
const FP = "f".repeat(64);
const log = (floor: number, server: string | null = FP) => {
  const line = (f: number) => `scale-diag ${JSON.stringify({ judgedPeakMb: 230, idleMedianMb: f + 25, idleInPhase: true, forcedFloorMb: f, idleWaitS: 0 })}`;
  return `${server ? `PROBE-FINGERPRINT ${server}\n` : ""}PROBE-TREE base\n${line(200)}\nPROBE-TREE head\n${line(200 + floor)}`;
};
type Run = { id: number; head: string; by?: string; base?: string; status?: string; conclusion?: string | null; logs: string[] };
/** A fake gh over a list of probe runs. A dispatched run is added as queued; every write is logged. */
async function fakeGh(runs: Run[], o: { dispatchFails?: boolean; jobsFail?: boolean; cancelsOnWait?: boolean; main?: string; files?: string[]; alert?: { number: number; body: string } } = {}) {
  const dir = fileTempDir("probe-rounds-"); const state = join(dir, "state.json"), writes = join(dir, "writes"), path = join(dir, "gh"), output = join(dir, "output");
  await writeFile(state, JSON.stringify({ runs, main: o.main ?? HEAD, files: o.files ?? [], alert: o.alert ?? null, dispatchFails: !!o.dispatchFails, jobsFail: !!o.jobsFail, cancelsOnWait: !!o.cancelsOnWait, order: [OLD, HEAD, NEXT] })); await writeFile(writes, ""); await writeFile(output, "");
  await writeFile(path, `#!/usr/bin/env node
const fs = require("fs"); const a = process.argv.slice(2); const out = x => process.stdout.write(typeof x === "string" ? x : JSON.stringify(x));
const S = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8")); const log = l => fs.appendFileSync(${JSON.stringify(writes)}, l + "\\n");
const view = r => ({ id: r.id, status: r.status ?? "completed", conclusion: r.conclusion === undefined ? "success" : r.conclusion, created_at: new Date(Date.UTC(2026, 0, 5) + r.id * 6e4).toISOString(), html_url: "https://github.com/acme/app/actions/runs/" + r.id, display_title: "scale probe " + (r.base ?? ${JSON.stringify(b.SCALE_PROBE_BASE)}) + " vs " + r.head + (r.by ? " [" + r.by + "]" : "") });
if (a[0] === "workflow" && S.dispatchFails) { process.stderr.write("dispatch refused"); process.exit(1); }
if (a[0] === "workflow") { const f = {}; a.forEach((x, i) => { if (x === "-f") { const [k, v] = a[i + 1].split("="); f[k] = v; } }); const id = Math.max(...S.runs.map(r => r.id)) + 1; S.runs.push({ id, ...f, status: "queued", conclusion: null, logs: [] }); fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(S)); log("dispatch " + f.head + " " + f.by); process.exit(0); }
if (a.includes("-X")) { log(a.slice(1).join(" ")); out("{}"); process.exit(0); }
const p = a[a.length - 1]; let m;
if (/commits\\?sha=main/.test(p)) out([{ sha: S.main }]);
else if (/check_name=scale-drift-probe$/.test(p)) out({ check_runs: [{ status: "completed", conclusion: "success", completed_at: "2026-01-05T00:00:00Z" }] });
else if (/check_name=scale-drift$/.test(p)) out({ check_runs: [{ status: "completed", conclusion: "success" }] });
else if (/commits\\/main$/.test(p)) out({ sha: S.main });
else if (m = /compare\\/(\\w+)\\.\\.\\.(\\w+)$/.exec(p)) out({ status: S.order.indexOf(m[1]) <= S.order.indexOf(m[2]) ? "ahead" : "behind", files: S.files.map(filename => ({ filename })) });
else if (m = /workflows\\/([\\w.-]+)\\/runs/.exec(p)) out({ workflow_runs: m[1] === "scale-probe.yml" ? S.runs.map(view).sort((x, y) => y.id - x.id) : [] });
else if (S.jobsFail && /runs\\/\\d+\\/jobs/.test(p)) { process.stderr.write("jobs refused"); process.exit(1); }
else if (m = /runs\\/(\\d+)\\/jobs/.exec(p)) { const r = S.runs.find(r => r.id === +m[1]); out({ jobs: r.logs.map((_, i) => ({ id: r.id * 10 + i, name: "pair (" + (i + 1) + ")", status: "completed", started_at: view(r).created_at })) }); }
else if (S.cancelsOnWait && (m = /runs\\/(\\d+)$/.exec(p))) out({ ...view(S.runs.find(r => r.id === +m[1])), status: "completed", conclusion: "cancelled" });
else if (m = /runs\\/(\\d+)$/.exec(p)) out(view(S.runs.find(r => r.id === +m[1])));
else if (m = /jobs\\/(\\d+)\\/logs$/.exec(p)) out(S.runs.find(r => r.id === Math.floor(+m[1] / 10)).logs[+m[1] % 10]);
else if (/issues\\?labels=/.test(p)) out(S.alert ? [S.alert] : []);
else { process.stderr.write("fake gh: unexpected " + a.join(" ")); process.exit(1); }
`);
  await chmod(path, 0o755);
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/scale-probe.mjs", ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", GITHUB_OUTPUT: output, SCALE_PROBE_GH: path, SCALE_PROBE_POLL_MS: "5", SCALE_PROBE_MINUTE_MS: "1" } });
  const lines = async (f: string) => (await readFile(f, "utf8")).trim().split("\n").filter(Boolean);
  return { run, written: () => lines(writes), output: () => lines(output) };
}
const four = (floor: number, server: string | null = FP) => Array.from({ length: 4 }, () => log(floor, server));

test("the judge: can't tell is green, says so and asks for the next round; the last round puts the numbers on the alert", async () => {
  const g = await fakeGh([{ id: 1, head: HEAD, by: "ensure", logs: four(3) }]);
  const r = g.run("--judge", "--run", "1");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /::warning title=scale-drift can't tell::.*can't tell yet.*not cleared.*Now starting round 2 of 3, 4 more pairs/);
  assert.deepEqual(await g.output(), [`head=${HEAD}`, "round=2"]); assert.deepEqual(await g.written(), [], "no alert yet, and its own token starts nothing");

  const last = [{ id: 1, head: HEAD, by: "ensure", logs: four(3) }, { id: 2, head: HEAD, by: "round2", logs: four(3) }, { id: 3, head: HEAD, by: "round3", logs: four(3) }];
  const end = await fakeGh(last);
  const e = end.run("--judge", "--run", "3");
  assert.equal(e.status, 0, e.stdout + e.stderr);
  assert.match((await end.written()).join("\n"), /-X POST repos\/acme\/app\/issues -f title=Scale drift: 12 pairs can't tell if main stepped up[\s\S]*over 12 pairs/);
  assert.deepEqual(await end.output(), [], "never a fourth round");
  const open = await fakeGh(last, { alert: { number: 5, body: `<!-- scale-drift-head: ${OLD} -->` } });
  open.run("--judge", "--run", "3");
  assert.match((await open.written()).join("\n"), /^-X POST repos\/acme\/app\/issues\/5\/comments /, "an alert already open keeps its words and gets the numbers");

  // A step a later round confirms reaches the alert, whatever a beta did meanwhile.
  const step = await fakeGh([{ id: 1, head: HEAD, by: "ensure", logs: four(3) }, { id: 2, head: HEAD, by: "round2", logs: four(9) }]);
  const s = step.run("--judge", "--run", "2");
  assert.equal(s.status, 1); assert.match((await step.written()).join("\n"), /title=Scale drift: main stepped up/);
});

test("rounds stop when main ships other code or a later commit is being read, and go on after docs or tests", async () => {
  const runs: Run[] = [{ id: 1, head: HEAD, by: "ensure", logs: four(3) }];
  const cases: [string, Run[], string[], string[]][] = [
    ["shipped code", runs, ["docs/notes.md", "server/acme.ts"], []],
    ["docs and tests", runs, ["docs/notes.md", "tests/acme.test.ts", "CHANGELOG.md"], [`head=${HEAD}`, "round=2"]],
    ["a later commit's probe", [...runs, { id: 2, head: NEXT, by: "ensure", status: "queued", conclusion: null, logs: [] }], ["docs/notes.md"], []],
  ];
  for (const [what, list, files, output] of cases) {
    const g = await fakeGh(list, { main: NEXT, files }); const r = g.run("--judge", "--run", "1");
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.deepEqual(await g.output(), output, `${what}: ${r.stdout}`); assert.match(r.stdout, /not cleared/);
  }
});

test("--next-round starts one round, once", async () => {
  const g = await fakeGh([{ id: 1, head: HEAD, by: "ensure", logs: four(3) }]);
  assert.equal(g.run("--next-round", "--head", HEAD, "--round", "2").status, 0);
  assert.match(g.run("--next-round", "--head", HEAD, "--round", "2").stdout, /already running/);
  assert.deepEqual(await g.written(), [`dispatch ${HEAD} round2`]);
  for (const bad of [["--head", HEAD, "--round", "5"], ["--head", "main", "--round", "2"]]) assert.equal(g.run("--next-round", ...bad).status, 2);
});

test("a release on can't tell: more pairs start; a beta goes on, an rc or a stable is rerun; after 12 pairs both go on", async () => {
  for (const [version, status, line] of [["2.11.0-beta.1", 0, /going on WITHOUT a cleared probe/], ["2.11.0-rc.0", 3, /refused for now/], ["2.11.0", 3, /refused for now/]] as const) {
    const g = await fakeGh([{ id: 1, head: HEAD, by: "ensure", logs: four(3) }]);
    const r = g.run("--release-check", "--wait-min", "5", "--version", version);
    assert.equal(r.status, status, version + r.stdout + r.stderr); assert.match(r.stdout, line);
    assert.match(r.stdout, /over 4 pairs[\s\S]*Started 4 more pairs, round 2 of 3: .*runs\/2; a round takes about 60 min/);
    assert.deepEqual(await g.written(), [`dispatch ${HEAD} round2`]);
    const again = g.run("--release-check", "--wait-min", "5", "--version", version);
    assert.equal(again.status, status); assert.match(again.stdout, /runs\/2 is still running/);
    assert.equal((await g.written()).length, 1, "a rerun starts no second round");
  }
  const done = await fakeGh([1, 2, 3].map(id => ({ id, head: HEAD, by: id === 1 ? "ensure" : `round${id}`, logs: four(3) })));
  const r = done.run("--release-check", "--wait-min", "5", "--version", "2.11.0");
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /going on WITHOUT a cleared probe \(12 pairs read\).*not cleared.*over 12 pairs/);
  assert.deepEqual(await done.written(), []);
});

test("a lost pair never blocks for good: used rounds under 12 pairs get one top-up, then the way out is named", async () => {
  assert.equal(b.PROBE_MAX_RUNS, b.PROBE_ROUNDS + 1);
  const rounds = (n: number, last: string[]): Run[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, head: HEAD, by: i ? `round${i + 1}` : "ensure", logs: i === n - 1 ? last : four(3) }));
  const lost = "the runner died", short = () => rounds(3, [...four(3).slice(1), lost]);
  const j = await fakeGh(short()); const judged = j.run("--judge", "--run", "3");
  assert.equal(judged.status, 0, judged.stdout + judged.stderr);
  assert.match(judged.stdout, /over 8 pairs \(3 more read[\s\S]*Now starting a top-up round/);
  assert.deepEqual(await j.output(), [`head=${HEAD}`, "round=4"]);
  // The next job takes the round the judge named.
  const n = j.run("--next-round", "--head", HEAD, "--round", "4"); assert.equal(n.status, 0, n.stdout + n.stderr);
  assert.deepEqual(await j.written(), [`dispatch ${HEAD} round4`]);
  const g = await fakeGh(short()); const release = g.run("--release-check", "--wait-min", "5", "--version", "2.11.0");
  assert.equal(release.status, 3, release.stdout + release.stderr); assert.match(release.stdout, /Started 4 more pairs, a top-up round .*runs\/4;[\s\S]*Rerun the release/);
  assert.deepEqual(await g.written(), [`dispatch ${HEAD} round4`]);
  // The top-up fills it: twelve pairs decide like any twelve.
  const full = await fakeGh([...short(), { id: 4, head: HEAD, by: "round4", logs: four(3) }]);
  const f = full.run("--release-check", "--wait-min", "5", "--version", "2.11.0"); assert.equal(f.status, 0, f.stdout + f.stderr); assert.match(f.stdout, /over 12 pairs/);
  // Pairs lost in every round and in the top-up: no fifth run, and nothing tells anyone to rerun.
  const stuck = rounds(4, [lost, lost, lost, lost]); stuck[1]!.logs = [...four(3).slice(1), lost]; stuck[2]!.logs = [...four(3).slice(1), lost];
  const s = await fakeGh(stuck);
  for (const version of ["2.11.0-rc.0", "2.11.0"]) {
    const r = s.run("--release-check", "--wait-min", "5", "--version", version);
    assert.equal(r.status, 3, r.stdout + r.stderr); assert.doesNotMatch(r.stdout, /rerun/i);
    assert.match(r.stdout, new RegExp(`2 of 12 pairs are missing[\\s\\S]*--start --head ${HEAD}[\\s\\S]*SKIP_DRIFT_OK`));
  }
  assert.equal(s.run("--release-check", "--wait-min", "5", "--version", "2.11.0-beta.1").status, 0, "a beta still goes on");
  assert.equal(s.run("--judge", "--run", "4").status, 0); assert.deepEqual(await s.output(), []); assert.deepEqual(await s.written(), []);
  // What the text names does help: a run started by hand brings the pairs, and the next release reads them.
  assert.equal(s.run("--start", "--head", HEAD).status, 0); assert.equal((await s.written()).length, 1);
  const helped = await fakeGh([...stuck, { id: 5, head: HEAD, logs: four(3) }]);
  assert.equal(helped.run("--release-check", "--wait-min", "5", "--version", "2.11.0").status, 0);
});

test("a release without a verdict names the true cause: never started, cancelled or could not be read", async () => {
  const lost = "the runner died";
  const cases: [string, Run[], { dispatchFails?: boolean; jobsFail?: boolean; cancelsOnWait?: boolean }, RegExp][] = [
    ["never started", [], { dispatchFails: true }, /the probe never started \(dispatch refused\)/],
    ["could not be read", [{ id: 1, head: HEAD, by: "ensure", logs: four(3) }], { jobsFail: true }, /the probe could not be read \(jobs refused\)/],
    ["no reading in any run", [1, 2, 3, 4].map(id => ({ id, head: HEAD, by: id === 1 ? "ensure" : `round${id}`, logs: [lost, lost, lost, lost] })), {}, /the probe could not be read \(none of its pairs gave a reading\)/],
    ["cancelled", [{ id: 1, head: HEAD, by: "ensure", status: "in_progress", conclusion: null, logs: [] }], { dispatchFails: true, cancelsOnWait: true }, /the probe was cancelled \(https:.*runs\/1\)/],
  ];
  for (const [what, runs, o, cause] of cases) {
    const g = await fakeGh(runs, o);
    for (const version of ["2.11.0-beta.1", "2.11.0"]) {
      const r = g.run("--release-check", "--wait-min", "5", "--version", version);
      assert.equal(r.status, 3, `${what}: ${r.stdout}${r.stderr}`);
      const last = r.stdout.trim().split("\n").at(-1)!;
      assert.match(last, new RegExp(`^refused: ${cause.source}, so nothing was judged \\(no step is confirmed\\)`), what);
      if (what === "no reading in any run") { assert.doesNotMatch(last, /rerun/i); assert.match(last, /--start --head/); }
    }
  }
});

test("a release pools other probes of the same server, and only those", async () => {
  const mine: Run = { id: 9, head: HEAD, by: "ensure", logs: four(3) };
  const check = async (others: Run[]) => { const g = await fakeGh([...others, mine]); return g.run("--release-check", "--wait-min", "5", "--version", "2.11.0").stdout; };
  // Four pairs can't tell; eight with an earlier commit's same-server probe can, either way it read.
  assert.match(await check([{ id: 1, head: OLD, by: "ensure", logs: four(-8) }]), /rules out \+5 MB[\s\S]*over 8 pairs/);
  assert.match(await check([{ id: 1, head: OLD, by: "ensure", logs: four(12) }]), /refused: the paired probe confirms[\s\S]*over 8 pairs/);
  // A cancelled probe's finished pairs count too: leaving them out would be choosing.
  assert.match(await check([{ id: 1, head: OLD, by: "ensure", conclusion: "cancelled", logs: four(12) }]), /confirms[\s\S]*over 8 pairs/);
  for (const other of [{ logs: four(12, "e".repeat(64)) }, { logs: four(12, null) }, { base: "v0.0.1", logs: four(12) }]) assert.match(await check([{ id: 1, head: OLD, by: "ensure", ...other }]), /not cleared[\s\S]*over 4 pairs/);
});

test("the workflows: each probe job prints its head's fingerprint; one job, with nothing else to write, starts the next round", async () => {
  const probe = await readFile(".github/workflows/scale-probe.yml", "utf8");
  assert.match(probe, /\(cd head && node scripts\/server-fingerprint\.mjs --print\) \|\| true\n\s+for t in \$order/);
  assert.match(probe, new RegExp(`n: \\[${Array.from({ length: b.PROBE_PAIRS }, (_, i) => i + 1).join(", ")}\\]`));
  const next = (await readFile(".github/workflows/scale-drift-judge.yml", "utf8")).split("\n  next-round:")[1]!;
  assert.match(next, /needs: judge\n {4}if: \$\{\{ needs\.judge\.result == 'success' && needs\.judge\.outputs\.round != '' \}\}/);
  assert.match(next, /permissions:\n {6}contents: read\n {6}actions: write\n {4}steps:/); assert.match(next, /group: follow-up-short-runner/);
});
