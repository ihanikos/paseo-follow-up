#!/usr/bin/env node
// confirm-drift-with-a-paired-probe, drift-is-judged-by-its-probe: start, find and judge the same-runner paired probe
// (.github/workflows/scale-probe.yml). Plain node and gh, no npm install. The decisions are pure, in
// scripts/scale-budget.mjs (probePair, probeVerdict, driftJudgement, releaseDriftDecision); this file only talks to GitHub.
//
//   node scripts/scale-probe.mjs --ensure --head <sha>
//     what main's scale-drift-probe job runs when scale-drift saw a step: reuse a probe for that head (or one still
//     running for an earlier commit of main), or start one; exit 0 with a "suspect, probe <url>" warning. Exit 1 only
//     when no probe could be had.
//   node scripts/scale-probe.mjs --judge --run <id>
//     what scale-drift-judge.yml runs when a probe finishes: driftJudgement on every pair that counts for its head (this
//     commit's, and other probes' of the same server, pool-only-the-same-server). Red on a confirmed step or a probe that
//     gave no verdict; green otherwise, with a warning that says "can't tell" when it can't. Opens or updates the drift
//     alert issue on a confirmed step either way and on PROBE_MAX_PAIRS undecided pairs, and closes it when a later commit of main
//     clears. While it can't tell and pairs are left, it writes `head` and `round` to GITHUB_OUTPUT for the next job.
//     Probes of another base or off main: exit 0.
//   node scripts/scale-probe.mjs --next-round --head <sha> --round <n>
//     what that next job runs: start the head's round n (PROBE_PAIRS more pairs; up to PROBE_MAX_RUNS, the last
//     a top-up for lost pairs), unless one runs already.
//   node scripts/scale-probe.mjs --release-check [--version <x.y.z>]
//     what a release runs. main's newest finished scale-drift green with no step: exit 0. A step (its scale-drift-probe
//     ran) or a red one: reuse a probe of main's head itself (never an earlier commit's) or start one, wait up to --wait-min (default PROBE_WAIT_MIN,
//     45), and decide with the judge's verdict on every pair that counts. Cleared or lower: exit 0. Confirmed, or no
//     verdict: exit 3. Can't tell: the next round starts, and a beta (--version x.y.z-beta.N) goes on (exit 0) while an
//     rc or a stable (or no --version) exits 3 to be rerun, until PROBE_MAX_PAIRS pairs still can't tell: then it goes on
//     too. Still short after the top-up, it is refused and told how to add pairs by hand. Its line always says that no probe cleared it.
//   node scripts/scale-probe.mjs --start [--base <ref>] [--head <sha>]    start one (head defaults to main's head)
//   node scripts/scale-probe.mjs --verdict --run <id>                     judge a finished one (exit 0 cleared, 1 confirmed, 2 otherwise)
//
// Starting a probe needs a token that may start workflows (actions: write: the releaser's, or scale-drift-probe's
// job token); the judge's needs issues: write; the probe itself runs on a read-only token.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFileSync } from "node:fs";
import { PROBE_MAX_PAIRS, PROBE_MAX_RUNS, PROBE_PAIRS, PROBE_ROUND_MIN, PROBE_ROUNDS, PROBE_WAIT_MIN, SCALE_PROBE_BASE, driftJudgement, pooledPairs, probeNumbers, probePair, probeVerdict, releaseDriftDecision, releaseKind } from "./scale-budget.mjs";

const exec = promisify(execFile);
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const has = name => process.argv.includes(`--${name}`);
// SCALE_PROBE_GH: another gh (tests point it at a fake); SCALE_PROBE_POLL_MS: how often a wait re-reads the run.
const GH = process.env.SCALE_PROBE_GH || "gh";
const POLL_MS = Number(process.env.SCALE_PROBE_POLL_MS || 60_000);
// SCALE_PROBE_MINUTE_MS: how long one --wait-min minute is (tests shorten it).
const WAIT_MIN = Number(arg("wait-min", String(PROBE_WAIT_MIN)));
const WAIT_MS = WAIT_MIN * Number(process.env.SCALE_PROBE_MINUTE_MS || 60_000);
/**
 * a-release-probe-goes-first: a release that will wait at least this long for its probe moves the queue ahead of it.
 * A shorter wait is the SKIP_DRIFT_OK call (release-fu passes --wait-min 1 then: the release goes ahead whatever the
 * probe says), so it never cancels or re-queues anyone's runs; it still reuses or starts the probe.
 */
const GO_FIRST_MIN_WAIT = 5;
const WORKFLOW = "scale-probe.yml";

const gh = async (...args) => (await exec(GH, args, { maxBuffer: 256 * 1024 * 1024 })).stdout;
const api = async path => JSON.parse(await gh("api", path));
const repo = process.env.GITHUB_REPOSITORY || JSON.parse(await gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The run's title (run-name in the workflow): how a probe for one (base, head) is found again. */
const titleOf = (base, head, by = null) => `scale probe ${base} vs ${head}${by ? ` [${by}]` : ""}`;
const TITLE = /^scale probe (\S+) vs (\S+)(?: \[(\w+)\])?$/;
const headOf = run => TITLE.exec(run.display_title ?? "")?.slice(1, 3) ?? [null, null];
/** Who started a probe: "ensure" (main's push), "release", "round2" and up (more pairs), or null (by hand, or a run from before the tag existed). */
const byOf = run => TITLE.exec(run.display_title ?? "")?.[3] ?? null;
/** Which round of its commit an automatic run is: 1 for ensure and release, N for roundN; null for a run started by hand. */
const roundOf = by => (by === "ensure" || by === "release" ? 1 : Number(/^round(\d+)$/.exec(by ?? "")?.[1]) || null);
/** The drift alert: one open issue with this label, updated in place (drift-is-judged-by-its-probe). */
const ALERT_LABEL = "scale-drift";

/**
 * main's newest commit with a finished (not skipped) scale-drift: that run's conclusion, and whether it saw a step
 * (its scale-drift-probe job ran: scale-drift stays green on a step, drift-is-judged-by-its-probe).
 */
async function mainDrift() {
  for (const c of await api(`repos/${repo}/commits?sha=main&per_page=10`)) {
    const runs = (await api(`repos/${repo}/commits/${c.sha}/check-runs?check_name=scale-drift`)).check_runs ?? [];
    const done = runs.find(r => r.status === "completed" && r.conclusion !== "skipped");
    if (!done) continue;
    const probes = (await api(`repos/${repo}/commits/${c.sha}/check-runs?check_name=scale-drift-probe`)).check_runs ?? [];
    return { sha: c.sha, conclusion: done.conclusion, step: probes.some(r => r.conclusion !== "skipped") };
  }
  return { sha: null, conclusion: null, step: false };
}

/** `ancestor` is `head` or an earlier commit of it. */
async function isAncestor(ancestor, head) {
  if (ancestor === head) return true;
  const { status } = await api(`repos/${repo}/compare/${ancestor}...${head}`);
  return status === "ahead" || status === "identical";
}

/**
 * The probe that decides for main's scale-drift at `head` (--ensure): one for this very head (running or
 * finished, not cancelled), or one of SCALE_PROBE_BASE still running for an earlier commit of `head` (its verdict comes
 * within the hour, a push to main while it runs never starts another, and main's next push checks again). A finished
 * probe of an earlier commit is never reused: a step since it would pass unprobed. A release never uses this: it
 * takes only a probe of its exact head (--release-check), since no later push re-checks it.
 */
async function probeFor(head) {
  const exact = await findRun(SCALE_PROBE_BASE, head);
  if (exact) return exact;
  const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
  for (const run of runs.filter(r => r.status !== "completed")) {
    const [base, h] = headOf(run);
    if (base === SCALE_PROBE_BASE && h && await isAncestor(h, head).catch(() => false)) return run;
  }
  return null;
}

/** A run that may still decide: unfinished, or finished with success (cancelled, failed, timed out, stale... decided nothing). */
const mayDecide = run => run.status !== "completed" || run.conclusion === "success";
const FULL_SHA = /^[0-9a-f]{40}$/;
const resolved = new Map();
/** A ref (tag, branch, short or full sha) as its full commit sha; null when it can't be read. */
async function shaOf(ref) {
  if (FULL_SHA.test(ref)) return ref;
  if (!resolved.has(ref)) resolved.set(ref, await api(`repos/${repo}/commits/${encodeURIComponent(ref)}`).then(c => c.sha ?? null, () => null));
  return resolved.get(ref);
}
/** Two refs name one commit: equal, one sha a prefix of the other, or (a tag, a short sha) resolving to the same sha. */
async function sameRef(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^[0-9a-f]{7,40}$/.test(a) && /^[0-9a-f]{7,40}$/.test(b) && (a.startsWith(b) || b.startsWith(a))) return true;
  const [x, y] = [await shaOf(a), await shaOf(b)];
  return !!x && x === y;
}
async function samePair(run, base, head) {
  const [b, h] = headOf(run);
  return !!b && await sameRef(h, head) && await sameRef(b, base);
}
/** The newest probe run for this pair that may still decide: unfinished, or finished with success. */
async function findRun(base, head) {
  const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
  for (const r of runs) if (mayDecide(r) && await samePair(r, base, head)) return r;
  return null;
}
/**
 * One probe per pair between the automatic paths: main's push (--ensure) and a release (--release-check) can each
 * dispatch one for the same head seconds apart, before either shows in the list, and neither can tell which new run is
 * its own. Their runs carry who started them in the title (`[ensure]`, `[release]`, the workflow's `by` input). After a
 * dispatch both keep the oldest live automatic run of the pair and cancel the other automatic ones dispatched since
 * `before` whose legs haven't started, so both end on one run. A run started by hand (no tag) is never cancelled and
 * never kept over: someone asked for it on purpose. Each round is its own: the judge and a release that both start
 * round 2 end on one run, and round 2 never gives way to round 1.
 */
async function keepOldest(base, head, before, round) {
  const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
  const live = [];
  for (const r of runs) if (roundOf(byOf(r)) === round && mayDecide(r) && await samePair(r, base, head)) live.push(r);
  live.sort((x, y) => x.id - y.id);
  const [keep, ...rest] = live;
  for (const run of rest.filter(r => r.id > before)) {
    const now = await api(`repos/${repo}/actions/runs/${run.id}`);
    if (!unfinished(now) || await legStarted(now)) continue;
    try { await gh("api", "-X", "POST", `repos/${repo}/actions/runs/${run.id}/cancel`); console.log(`another probe of this head started first: using ${keep.html_url}, cancelled ${run.html_url}`); }
    catch (e) { console.log(`two probes of one head: ${keep.html_url} and ${run.html_url}; couldn't cancel the newer (${String(e?.stderr ?? e?.message ?? e).trim().split("\n")[0]})`); }
  }
  return keep ?? null;
}
/**
 * main's push starts a probe of this head when its scale-drift saw a step (ci.yml's scale-drift-probe, --ensure). While
 * that job is still going, or finished in the last few minutes, its run may not be listed yet: wait for it to show
 * (up to ~2 min) instead of dispatching a second.
 */
async function ensureRunFor(base, head) {
  const checks = (await api(`repos/${repo}/commits/${head}/check-runs?check_name=scale-drift-probe`)).check_runs ?? [];
  const fresh = checks.some(c => c.status !== "completed" || (c.conclusion === "success" && Date.now() - Date.parse(c.completed_at ?? 0) < 5 * 60_000));
  if (!fresh) return null;
  for (let i = 0; i < 12; i++) { const run = await findRun(base, head); if (run) return run; await sleep(Math.min(POLL_MS, 10_000)); }
  return null;
}

/** Dispatch a probe. `by`: "ensure", "release" or "roundN" (deduplicated within its round, keepOldest), or null by hand (always a new run). */
async function start(base, head, by = null) {
  // Runs listed before the dispatch were already there: one dispatched since is ours or a racing twin.
  const before = Math.max(0, ...((await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? []).map(r => r.id));
  await gh("workflow", "run", WORKFLOW, "--repo", repo, "--ref", "main", "-f", `base=${base}`, "-f", `head=${head}`, ...(by ? ["-f", `by=${by}`] : []));
  // workflow_dispatch returns no run id: find it by its title.
  for (let i = 0; i < 10; i++) {
    const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
    if (by) { if (runs.some(r => r.id > before && byOf(r) === by)) { const kept = await keepOldest(base, head, before, roundOf(by)); if (kept) return kept; } }
    else {
      let mine = null;
      for (const r of runs) if (r.id > before && !byOf(r) && await samePair(r, base, head)) mine = r; // newest first: the oldest new one
      if (mine) return mine;
    }
    await sleep(Math.min(POLL_MS, 6_000));
  }
  return null;
}

/**
 * a-release-probe-goes-first (invariant 1176): scale-probe.yml and scale-planted.yml legs share two FIFO runner slots
 * (follow-up-leaves-runner-headroom), so a release's probe queued behind others waited 40 min and never finished inside
 * the release's wait (v2.10.0-beta.4, 2026-12-21). Before the release's probe queues (or while it still waits), every
 * run of either workflow that is ahead of it and has not started a single leg is cancelled: a run with a leg started is
 * never touched, so no running leg is cut, and its other legs keep their place. A probe that a newer one covers (same
 * base, its head that newer probe's head or an earlier commit of it) decides nothing and is dropped. Every other run
 * (a probe of another base or of a commit off main, any planted run) still decides something: it is started again
 * behind the release's, with the same inputs, and both run ids are printed so whoever waits on it can follow. The state
 * is read again right before each cancel, and a run is started again only after its cancel went through. The release's
 * token cancels (the releaser's gh: no workflow gets actions: write).
 */
const SLOT_WORKFLOWS = [WORKFLOW, "scale-planted.yml"];
const unfinished = run => run.status !== "completed";
/** The run's workflow file and its inputs, read back from its title (run-name): null when the title isn't one of ours. */
function inputsOf(run) {
  const probe = TITLE.exec(run.display_title ?? "");
  if (probe) return { workflow: WORKFLOW, fields: { base: probe[1], head: probe[2], ...(probe[3] ? { by: probe[3] } : {}) } };
  const planted = /^scale planted (\S+)$/.exec(run.display_title ?? "");
  if (planted) return { workflow: "scale-planted.yml", fields: { sha: planted[1] } };
  return null;
}
async function legStarted(run) {
  const jobs = (await api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? [];
  return jobs.some(j => j.status === "in_progress" || j.status === "completed");
}
async function legsAllStarted(run) {
  const jobs = ((await api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? []).filter(j => /^pair\b/.test(j.name));
  return jobs.length >= PROBE_PAIRS && jobs.every(j => j.status === "in_progress" || j.status === "completed");
}
/** A newer probe (or the release's own, about to start) covers `run` (a finished one only if it succeeded: a timed-out,
 * cancelled, stale or failed probe decided nothing): same base, and run's head is its head or earlier. */
async function coveredBy(run, probes, release = null) {
  const [base, head] = headOf(run);
  if (!base) return null;
  const newer = [...probes.filter(p => p.id !== run.id && (unfinished(p) || p.conclusion === "success") && Date.parse(p.created_at) > Date.parse(run.created_at)).map(p => ({ id: p.id, pair: headOf(p) })), ...(release ? [{ id: release.id ?? "the release's probe", pair: [release.base, release.head] }] : [])];
  for (const n of newer) if (n.pair[0] === base && n.pair[1] && await isAncestor(head, n.pair[1]).catch(() => false)) return n.id;
  return null;
}
async function goFirst(release) {
  const all = [];
  for (const wf of SLOT_WORKFLOWS) all.push(...((await api(`repos/${repo}/actions/workflows/${wf}/runs?per_page=50`)).workflow_runs ?? []).map(r => ({ ...r, wf })));
  const probes = all.filter(r => r.wf === WORKFLOW);
  // Ahead of the release's probe: everything still unfinished that was created before it (all of them while it isn't started yet).
  const ahead = all.filter(r => unfinished(r) && r.id !== release.id && (!release.created_at || Date.parse(r.created_at) < Date.parse(release.created_at)));
  for (const run of ahead.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    const inputs = inputsOf(run);
    if (!inputs) { console.log(`left ${run.html_url} (${run.display_title}): not a probe or planted run this script can start again`); continue; }
    const cover = inputs.workflow === WORKFLOW ? await coveredBy(run, probes, release) : null;
    // Right before the cancel: still unfinished, and still no leg started.
    const now = await api(`repos/${repo}/actions/runs/${run.id}`);
    if (!unfinished(now) || await legStarted(now)) { console.log(`left ${run.html_url} (${run.display_title}): a leg has started`); continue; }
    // A TERM or INT has come: cancel nothing more (the handler starts the cancelled ones again and exits).
    if (stopping) break;
    // Said before the cancel call, so a kill at any point after it still leaves the way back in the log.
    if (cover !== null) console.log(`cancelling ${run.html_url} (${run.display_title}): run ${cover} covers it`);
    else console.log(`cancelling ${run.html_url} (${run.display_title}) to start it again behind the release's probe; if it doesn't start again: ${redispatchCommand(run, inputs)}`);
    cancelling = cancelRun(run, inputs, cover);
    await cancelling;
    cancelling = null;
  }
}
/** Cancel one run ahead of the release's; once the cancel went through, a run that still decides something waits in `pending`. */
async function cancelRun(run, inputs, cover) {
  try { await gh("api", "-X", "POST", `repos/${repo}/actions/runs/${run.id}/cancel`); }
  catch (e) { console.log(`left ${run.html_url} (${run.display_title}): its cancel failed (${String(e?.stderr ?? e?.message ?? e).trim().split("\n")[0]})`); return; }
  if (cover !== null) { console.log(`dropped ${run.html_url} (${run.display_title}): run ${cover} covers it`); return; }
  console.log(`cancelled ${run.html_url} (${run.display_title})`);
  pending.push({ run, inputs });
}
/** Cancelled runs that still decide something and aren't started again yet: requeue drains it, on any exit path. */
const pending = [];
const redispatchCommand = (run, inputs) => ["gh", "workflow", "run", inputs.workflow, "--repo", repo, "--ref", run.head_branch || "main", ...Object.entries(inputs.fields).flatMap(([k, v]) => ["-f", `${k}=${v}`])].join(" ");
/** Set by a TERM or INT: goFirst cancels nothing more, the release's probe isn't started. */
let stopping = false;
/** The cancel goFirst has in flight (null between cancels): the handler waits for it, so a run it cancels is started again too. */
let cancelling = null;
// The release runs under `timeout`: a TERM or INT stops the cancels, waits for the one in flight, then starts every
// cancelled run again (alongside a requeue already draining) before exiting.
for (const [sig, code] of [["SIGTERM", 143], ["SIGINT", 130]]) {
  process.once(sig, async () => {
    stopping = true;
    console.log(`${sig}: cancelling nothing more${cancelling ? "; waiting for the cancel in flight" : ""}`);
    await cancelling;
    console.log(`${sig}: starting the ${pending.length} cancelled run(s) again before exiting`);
    do await requeue(); while (pending.length);
    process.exit(code);
  });
}
/** Start each cancelled run again, behind the release's probe, and say which run took its place. One drain at a time:
 * a second caller (the signal handler beside the release's finally) waits for the same one, so no run is half started
 * when the process exits. */
let draining = null;
const requeue = () => (draining ??= drain().finally(() => { draining = null; }));
async function drain() {
  while (pending.length) {
    const { run, inputs } = pending.shift();
    try {
      const f = Object.entries(inputs.fields).flatMap(([k, v]) => ["-f", `${k}=${v}`]);
      await gh("workflow", "run", inputs.workflow, "--repo", repo, "--ref", run.head_branch || "main", ...f);
      let next = null;
      for (let i = 0; i < 10 && !next; i++) {
        const runs = (await api(`repos/${repo}/actions/workflows/${inputs.workflow}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
        next = runs.find(r => r.display_title === run.display_title && r.id > run.id && r.conclusion !== "cancelled") ?? null;
        if (!next) await sleep(Math.min(POLL_MS, 6_000));
      }
      console.log(`re-queued ${run.display_title} behind the release's probe: run ${run.id} -> ${next ? `${next.id} (${next.html_url})` : "a new run that hasn't shown yet (find it by its title)"}`);
    } catch (e) {
      console.log(`::warning::couldn't start ${run.display_title} again after cancelling run ${run.id} (${String(e?.stderr ?? e?.message ?? e).trim().split("\n")[0]}): start it by hand: ${redispatchCommand(run, inputs)}`);
    }
  }
}

/** Every finished pair job of a run, as { id, at, pair } (pair null for a job that read none). `until`: stop after the first it holds for. */
async function legsOf(runId, until = () => false) {
  const jobs = ((await api(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? []).filter(j => /^pair\b/.test(j.name) && j.status === "completed");
  const out = [];
  for (const job of jobs) {
    const log = await gh("api", "--allow-escape-sequences", `repos/${repo}/actions/jobs/${job.id}/logs`).catch(() => "");
    out.push({ id: job.id, at: Date.parse(job.started_at ?? 0) || 0, pair: probePair(log) });
    if (until(out.at(-1))) break;
  }
  return out;
}
/** The newest probe runs GitHub lists: what a pool and a commit's rounds are read from (about four days of them). */
const probeRuns = async () => (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=100`)).workflow_runs ?? [];
/**
 * Everything that counts for `head`: its verdict over its own pairs and every other probe's of the same base commit and
 * the same server fingerprint (pooledPairs), its unfinished run if one is going, and its next round (null when none is
 * left). A run's conclusion never matters for its finished pairs: a cancelled or failed run's complete ones count like any
 * other, so nothing is chosen by what it read. Another run is read whole only once its first pair shows the fingerprint: its pairs all measured one tree.
 */
async function evidence(base, head) {
  const mine = [], theirs = [];
  for (const r of await probeRuns()) { const [b, h] = headOf(r); if (!b || !await sameRef(b, base)) continue; (await sameRef(h, head) ? mine : theirs).push(r); }
  const own = (await Promise.all(mine.map(r => legsOf(r.id)))).flat();
  const server = own.find(o => o.pair?.server)?.pair.server ?? null;
  const others = [];
  if (server) for (let i = 0; i < theirs.length; i += 6) others.push(...(await Promise.all(theirs.slice(i, i + 6).map(async r => {
    const probe = await legsOf(r.id, o => !!o.pair);
    return probe.at(-1)?.pair?.server === server ? legsOf(r.id) : [];
  }))).flat());
  const pairs = pooledPairs(own, others); const verdict = probeVerdict(pairs);
  // Rounds this commit has had, whatever became of them (but a cancelled one never ran), so failing rounds end too. When
  // they are used and lost pairs left it short, one top-up is left (PROBE_MAX_RUNS).
  const used = mine.filter(r => r.conclusion !== "cancelled").length;
  return { verdict, ownPairs: own.filter(o => o.pair).length, running: mine.find(unfinished) ?? null, decided: mine.some(r => !unfinished(r) && mayDecide(r)), nextRound: verdict.state === "inconclusive" && verdict.pairs < PROBE_MAX_PAIRS && used < PROBE_MAX_RUNS ? used + 1 : null };
}
/** How long the pairs to come take, said in every line that names them. */
const ABOUT = `a round takes about ${PROBE_ROUND_MIN} min once it runs, and a probe takes at most ${PROBE_MAX_PAIRS} pairs in all`;
/** Still short after the top-up: only pairs started by hand (or SKIP_DRIFT_OK) help now, so the lines name that. */
const noRound = (probe, head) => ({ ...probe, next: `Its ${PROBE_ROUNDS} rounds and the top-up are used and ${PROBE_MAX_PAIRS - probe.read} of ${PROBE_MAX_PAIRS} pairs are missing, so no more were started`, byHand: `node scripts/scale-probe.mjs --start --head ${head}` });
const roundName = n => (n > PROBE_ROUNDS ? `a top-up round (pairs were lost in the first ${PROBE_ROUNDS})` : `round ${n} of ${PROBE_ROUNDS}`);

/**
 * Paths of the code a release ships, the list the release script itself judges a moved main by. A commit that touches
 * none of them (docs, tests, CI, a release's own version bump and changelog) starts no probe of new code, so the rounds
 * go on. Only for stopping early: whether pairs count together is decided by the server fingerprint alone.
 */
const SHIPPED = /^(assets|client|server|shared|skills)\/|^index\.(client|server)\.tsx?$|^scripts\/build\.mjs$/;
/** main moved from `head` to code that ships something else: more pairs of `head` would judge what no release takes. */
async function movedOn(head) {
  const main = (await api(`repos/${repo}/commits/main`)).sha;
  if (main === head) return false;
  const { files } = await api(`repos/${repo}/compare/${head}...${main}`);
  // GitHub lists at most 300 files: a longer list may hide one that ships.
  return !files || files.length >= 300 || files.some(f => SHIPPED.test(f.filename) || SHIPPED.test(f.previous_filename ?? ""));
}

async function waitFor(run) {
  const deadline = Date.now() + WAIT_MS;
  while (run.status !== "completed") {
    if (Date.now() >= deadline) return { run, timedOut: true };
    await sleep(POLL_MS);
    run = await api(`repos/${repo}/actions/runs/${run.id}`);
  }
  return { run, timedOut: false };
}

const report = v => console.log(`paired probe: ${v.state === "inconclusive" ? "can't tell" : v.state}; ${probeNumbers(v)}`);

if (has("start")) {
  const base = arg("base", SCALE_PROBE_BASE);
  const head = arg("head", null) ?? (await api(`repos/${repo}/commits/main`)).sha;
  const run = await start(base, head);
  console.log(run ? `started ${run.html_url} (${titleOf(base, head)})` : `started ${titleOf(base, head)}; its run hasn't shown yet`);
} else if (has("verdict")) {
  const v = probeVerdict((await legsOf(arg("run"))).map(o => o.pair));
  report(v);
  process.exitCode = v.state === "cleared" ? 0 : v.state === "confirmed" ? 1 : 2;
} else if (has("release-check")) {
  const drift = await mainDrift();
  const kind = releaseKind(arg("version", null));
  let decision = releaseDriftDecision({ drift: drift.conclusion, step: drift.step, kind });
  if (decision.probe) {
    console.log(`${decision.line} (${drift.sha?.slice(0, 8)})`);
    const head = (await api(`repos/${repo}/commits/main`)).sha;
    // a-release-probe-goes-first: clear the queue ahead of the release's run first, then start it, then start the cleared
    // runs behind it. A run with every leg going has nothing left ahead of it.
    const queueFirst = async (run, by) => {
      const waiting = WAIT_MIN >= GO_FIRST_MIN_WAIT && (!run || (run.status !== "completed" && !(await legsAllStarted(run))));
      try {
        if (waiting) await goFirst({ ...(run ?? {}), base: SCALE_PROBE_BASE, head });
        if (!run && !stopping) run = await start(SCALE_PROBE_BASE, head, by);
      } finally {
        // Whatever happened above (a cancel half-way, a failed start), every cancelled run that still decides something starts again.
        await requeue();
      }
      return run;
    };
    let probe, starting = false, found = false, cancelled = null;
    const why = e => String(e?.stderr || e?.message || e).trim().split("\n")[0];
    // Which it was: a probe that never started, or one that is there and couldn't be read.
    const startNow = async (run, by) => { starting = !run; const got = await queueFirst(run, by); starting = false; return got; };
    try {
      // Only a probe of this very head starts the answer: one of an earlier commit would pass a step that landed after it.
      // Pairs of other commits count only beside it, and only when their logs prove the same server. (--ensure may reuse
      // one still running, since main's next push checks again; a release gets no next push.)
      let run = await findRun(SCALE_PROBE_BASE, head) ?? await ensureRunFor(SCALE_PROBE_BASE, head);
      found = !!run;
      if (run) console.log(`reusing the probe ${run.html_url}`);
      // What is read already may decide without waiting for a round still going.
      let e = run ? await evidence(SCALE_PROBE_BASE, head) : null;
      if (!e?.decided || (e.verdict.state === "inconclusive" && e.running)) {
        run = await startNow(e?.running ?? run, "release");
        if (run && !found) console.log(`started the probe ${run.html_url}; waiting up to ${WAIT_MIN} min`);
        if (run) {
          const { run: done, timedOut } = await waitFor(run);
          // The wait's clock starts here, after the queue moved and the cancelled runs started again.
          found = true;
          e = await evidence(SCALE_PROBE_BASE, head);
          if (done.conclusion === "cancelled") cancelled = `the probe was cancelled (${done.html_url})`;
          if (timedOut) probe = { ...e.verdict, next: `The probe didn't finish within ${WAIT_MIN} min: ${done.html_url} is still running; ${ABOUT}` };
        } else probe = { state: "unavailable", why: "the probe never started (its run never showed after the dispatch)" };
      }
      if (!probe) {
        probe = e.verdict;
        if (probe.state === "inconclusive" && probe.pairs < PROBE_MAX_PAIRS) {
          let failed = "its run never showed after the dispatch";
          const more = e.nextRound && await startNow(null, `round${e.nextRound}`).catch(x => { failed = why(x); return null; });
          starting = false;
          probe = !e.nextRound ? noRound(probe, head) : { ...probe, next: more ? `Started ${PROBE_PAIRS} more pairs, ${roundName(e.nextRound)}: ${more.html_url}; ${ABOUT}` : `The next round never started (${failed})` };
          if (cancelled) probe.next = `${cancelled[0].toUpperCase()}${cancelled.slice(1)}. ${probe.next}`;
          // No pair read and none coming: no verdict at all, so no release goes on over it, a beta neither.
          if (!more && !probe.read) probe = { state: "unavailable", why: cancelled ?? "the probe could not be read (none of its pairs gave a reading)", ...(probe.byHand ? { byHand: probe.byHand } : {}) };
        }
      }
      if (probe.state !== "unavailable") report(probe);
    } catch (e) {
      probe = { state: "unavailable", why: `${starting ? "the probe never started" : found ? "the probe could not be read" : "GitHub could not be read, so no probe was found or started"} (${why(e)})` };
    }
    decision = releaseDriftDecision({ drift: drift.conclusion, step: drift.step, probe, kind });
  }
  console.log(decision.line);
  process.exitCode = decision.allow ? 0 : 3;
} else if (has("next-round")) {
  const head = arg("head", null), round = Number(arg("round", 0));
  if (!FULL_SHA.test(head ?? "") || !(round >= 2 && round <= PROBE_MAX_RUNS)) { console.error(`--next-round needs --head <full sha> and --round 2 to ${PROBE_MAX_RUNS}`); process.exitCode = 2; }
  else {
    const going = [];
    for (const r of await probeRuns()) if (unfinished(r) && await samePair(r, SCALE_PROBE_BASE, head)) going.push(r);
    const run = going[0] ?? await start(SCALE_PROBE_BASE, head, `round${round}`);
    if (run) console.log(`${going.length ? "already running" : `started ${roundName(round)}`}: ${run.html_url}, about ${PROBE_ROUND_MIN} min once it runs`);
    else { console.log(`::error::round ${round} for ${head} never showed after starting it`); process.exitCode = 1; }
  }
} else if (has("ensure")) {
  const head = arg("head", null);
  let run = null, why = "";
  try {
    if (!head) throw new Error("--ensure needs --head <sha>");
    run = await probeFor(head);
    if (run) console.log(`reusing the probe ${run.html_url} (${run.display_title})`);
    else run = await start(SCALE_PROBE_BASE, head, "ensure");
    if (!run) why = "its run never showed after starting it";
  } catch (e) { why = [String(e?.message ?? e).split("\n")[0], String(e?.stderr ?? "").trim().split("\n")[0]].filter(Boolean).join(": "); }
  if (run) console.log(`::warning title=scale-drift suspect::main's test:scale level moved past the drift limit. Suspect until the same-runner paired probe decides (scale-drift-judge.yml judges it when it finishes): probe ${run.html_url}`);
  else { console.log(`::error::scale-drift saw a step and couldn't get a paired probe for ${head}: ${why}`); process.exitCode = 1; }
} else if (has("judge")) {
  const run = await api(`repos/${repo}/actions/runs/${arg("run")}`);
  const [base, head] = headOf(run);
  const onMain = base === SCALE_PROBE_BASE && head && await isAncestor(head, (await api(`repos/${repo}/commits/main`)).sha).catch(() => false);
  if (!onMain) console.log(`${run.display_title}: not a drift probe (main against ${SCALE_PROBE_BASE}), nothing to judge`);
  else {
    let probe, round = null;
    if (run.conclusion === "cancelled") probe = { state: "unavailable", why: `the probe was cancelled (${run.html_url})` };
    else {
      const e = await evidence(SCALE_PROBE_BASE, head);
      probe = e.verdict;
      if (probe.state === "inconclusive" && probe.pairs < PROBE_MAX_PAIRS) {
        const cover = e.running ? null : await coveredBy(run, await probeRuns());
        if (e.running) probe = { ...probe, next: `More pairs are being read: ${e.running.html_url}; ${ABOUT}` };
        else if (!e.nextRound) probe = noRound(probe, head);
        else if (cover) probe = { ...probe, next: `Run ${cover} reads a later commit of main, so no more pairs of this one are started` };
        else if (await movedOn(head)) probe = { ...probe, next: "Main has moved to other shipped code, so no more pairs of this commit are started" };
        else { round = e.nextRound; probe = { ...probe, next: `Now starting ${roundName(round)}, ${PROBE_PAIRS} more pairs; ${ABOUT}` }; }
      }
      report(probe);
    }
    if (round && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `head=${head}\nround=${round}\n`);
    const j = driftJudgement(probe);
    const [open] = await api(`repos/${repo}/issues?labels=${ALERT_LABEL}&state=open&per_page=1`);
    if (j.alert) {
      const title = { up: `Scale drift: main stepped up from ${SCALE_PROBE_BASE}`, down: `Scale drift: main stepped down from ${SCALE_PROBE_BASE}; re-derive the budget`, undecided: `Scale drift: ${PROBE_MAX_PAIRS} pairs can't tell if main stepped up from ${SCALE_PROBE_BASE}` }[j.alert];
      const body = `${j.line}\n\nProbe: ${run.html_url} (main at ${head}).\n\n<!-- scale-drift-head: ${head} -->`;
      // An undecided probe never rewrites an alert that says more (a step confirmed earlier): it adds its numbers to it.
      if (open && j.alert === "undecided") await gh("api", "-X", "POST", `repos/${repo}/issues/${open.number}/comments`, "-f", `body=${title}.\n\n${body.split("\n\n<!--")[0]}`);
      else if (open) await gh("api", "-X", "PATCH", `repos/${repo}/issues/${open.number}`, "-f", `title=${title}`, "-f", `body=${body}`);
      else await gh("api", "-X", "POST", `repos/${repo}/issues`, "-f", `title=${title}`, "-f", `body=${body}`, "-f", `labels[]=${ALERT_LABEL}`);
      console.log(`${open ? "updated" : "opened"} the drift alert: ${title}`);
    } else if (open && j.state === "cleared") {
      // Only a later commit of main than the one the alert names clears it: an older probe finishing late never does.
      const alerted = /scale-drift-head: (\S+)/.exec(open.body ?? "")?.[1];
      if (alerted && alerted !== head && await isAncestor(alerted, head).catch(() => false)) {
        await gh("api", "-X", "POST", `repos/${repo}/issues/${open.number}/comments`, "-f", `body=Cleared: ${j.line} (${run.html_url}, main at ${head}).`);
        await gh("api", "-X", "PATCH", `repos/${repo}/issues/${open.number}`, "-f", "state=closed");
        console.log(`closed the drift alert #${open.number}`);
      }
    }
    // Red is for a step or a probe that gave no verdict. "Can't tell" is no failure of main, so it is green with a warning
    // that says so in those words; only j.state "cleared" ever says cleared.
    const red = j.state === "confirmed" || j.state === "unconfirmed";
    console.log(`${red ? "::error::" : j.state === "undecided" ? "::warning title=scale-drift can't tell::" : ""}scale-drift on ${head.slice(0, 8)}: ${j.line}`);
    process.exitCode = red ? 1 : 0;
  }
} else {
  console.error("usage: scale-probe.mjs --ensure --head <sha> | --judge --run <id> | --next-round --head <sha> --round <n> | --release-check [--version <x.y.z>] | --start [--base <ref>] [--head <sha>] | --verdict --run <id>");
  process.exitCode = 2;
}
