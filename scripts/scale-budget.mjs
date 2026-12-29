// The scale check's verdicts, kept pure so tests can feed them synthetic runs (tests/scale-budget.test.ts).
//
// Budgets judge the typical cost; one sample decides nothing, the peak included (the median of several cold starts). The idle window's RSS is a GC
// sawtooth (main alone swung 17 MB between runs, and CI once peaked at 279 MB on an idle median near 215), so the idle
// budget reads the window's median. Growth that lasts moves the median and still fails. The idle peak is reported.

/** The middle of a sample series (the mean of the middle two for an even count). */
export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The allocator env test:scale runs the daemon with: the live host's (Paseo's env file, ~/.config/paseo/env, which every
 * plugin process inherits since 2026-11-15). Without it glibc gives each allocating thread its own arena (up to 8 per
 * core), and how many the worker's ~2 s cold-start tick opens is a race: 2026-11-23, ten CI runners each ran test:scale
 * both ways, back to back. Plain: 9-12 arenas, peak 312-335 MB (8 of 10 over the budget), idle median 234-253. With
 * these: 1-6 arenas, peak 299-312, idle 213-227, on the same runners (AMD EPYC 7763 and 9V74, Intel 8573C alike). The
 * heap was the same both ways; the difference was anonymous native memory. Local runs always had it (agent shells
 * inherit Paseo's env) and CI never did, so the two disagreed. scale-runner-facts: scale-check prints the runner, the
 * worker's arenas and the peak's anonymous/file split on its scale-diag line.
 */
export const LIVE_MALLOC_ENV = Object.freeze({ MALLOC_ARENA_MAX: "2", MALLOC_MMAP_THRESHOLD_: "131072", MALLOC_TRIM_THRESHOLD_: "131072" });

/**
 * ci-measures-a-capped-young-generation (2026-12-16): test:scale runs the harness daemon, and so the worker, with V8's
 * semi-space capped at CI_YOUNG_CAP_MB (scale-check --young-cap). Uncapped, V8 sizes the worker's young generation on
 * its own, 1 to 64 MB within one idle phase, and RSS steps up with each growth and comes down only at a HeapSettler
 * settle, so the idle median read how many growths happened since the last settle: one commit read 244-261 on one
 * runner, and 242-262 across four (A/A probes 49724402596, 49728825536). Capped, RSS is flat through the idle phase
 * (range under 6 MB, no settles) and the same commit read 227-237 on eight runs over four runners (49732898330).
 * Users run uncapped until Paseo can cap a plugin worker (upstream); test:scale:live (scale-live.yml, every PR and
 * main push) still runs uncapped, so a regression only the uncapped path shows is read there. Every reading carries
 * its cap (scale-diag youngCapMb), and the budgets and main's drift read only readings under this cap.
 */
export const CI_YOUNG_CAP_MB = 8;
/** A reading taken under the measure the budgets describe: test:scale's young-generation cap. */
export const underCap = r => r.youngCapMb === CI_YOUNG_CAP_MB;
/**
 * test:scale's idle budget (realistic seed), derived from CI's own distribution: test:scale runs on CI's runner, so its
 * budget comes from what that runner reads, not from harness terms. 2026-12-19 (Tom Q336 12-19: re-measure on today's
 * code): 45 readings of main and PRs, every attempt, probe/* excluded, 2026-12-19 00:00 to 17:36 UTC (scale-readings
 * --branch all --write, tests/fixtures/ci-idle-rss.txt): median 231, spread above it 6.3, derived budget 243.6 at
 * IDLE_SPREAD_SDS 2; 40 on v24.24.0 7.0.0-1024-azure (median 230, robust SD 3.7), 5 on 7.0.0-1021-aws.
 *   Why re-derived: main's scale-drift went red at +6 (c020ef4c: the last 15 read 232 against 226). The tree, not the
 *   runner: beta.10 and main read the same locally (median 234 and 238 in idle-600 pairs), and every train since read
 *   over 231. Today's code is the baseline now; DRIFT_LIMIT_MB stays 3.8, so a step of +5 MB over it still turns
 *   scale-drift red (tests/scale-budget.test.ts). The per-run gate is Tom's 250 (IDLE_BUDGET_RULING_MB): a single
 *   run no longer catches +10 MB (9 % at 250); main's drift and the paired round do.
 *   2026-12-16 later (planted-steps-are-caught): 36
 * plain capped runs of #919's head 761939803 (main merged to v2.9.0-beta.8; scale-probe runs 49784023576, 49791560944,
 * 49799880158, tests/fixtures/ci-capped-runs.txt): median 226, spread above it 2.5, budget 231 at IDLE_SPREAD_SDS 2.
 *   Why re-derived: #919's planted run on that head (49773917931) caught +10 MB on 2 of 4 runners. The tree read lower
 *   than 0ee65638 (plain 224-233 against a 230 median), so 236.4 sat ~4 MB loose. Re-derived from the current tree, the
 *   fixture's 12 planted +10 MB runs are all over budget and over the paired limit.
 *   2026-12-16 (ci-measures-a-capped-young-generation,
 * over-budget-is-paired): the first readings under CI_YOUNG_CAP_MB, 36 plain test:scale runs of main 0ee65638 on 12
 * runners (tests/fixtures/ci-capped-runs.txt, scale-probe runs 49736660810, 49743178842, 49749805888; ci-idle-rss.txt
 * holds their idle readings, all in phase): median 230, spread above it 3.2, budget 236.4 at IDLE_SPREAD_SDS 2.
 *   Why re-derived: uncapped, the reading followed V8's young generation, not the code (above), so PRs that changed
 *   nothing read 255-263 (#888, #889, #890) and a +10 MB step was under one run's noise. Capped, the readings sit
 *   tight (223-237), and IDLE_SPREAD_SDS drops 3 to 2 so a planted +10 MB (scale-check --retain-mb 10, 12 runs: 236-248)
 *   fails 92 % of runs shifted through the fixture. The price: ~3 % of plain runs read over (1 of 36, 237). Those are
 *   the paired round's: a reading over budget is judged once against the PR's base on the same runner
 *   (PAIRED_IDLE_LIMIT_MB, scripts/scale-paired.mjs), and noise passes there; publish's gate has no round, so a release
 *   that reads over reruns.
 *   2026-12-15 later (idle-reading-waits-out-a-settle):
 * the in-phase readings only, 77 of the 147 from 2026-12-13 00:00 UTC (main and PRs, every attempt, probe/* excluded):
 * median 242, spread above it 4.1, budget 254.3. Out of phase, a settle in or just before the window read 221-236 and
 * made a fifth of runs blind to a +20 MB step; in phase the readings sit tight (robust SD 3.0 pooled, 4.5 on the usual
 * image), so the gate catches +20 MB in 97 % of runs and +25 in every one, and the drift checks' ±6 MB steps trip again.
 *   The re-derivation before it, the same day (#800): 141 readings of main and PRs, every
 * attempt, probe/* excluded, 2026-12-13 00:00 to 2026-12-15 06:37 UTC (tests/fixtures/ci-idle-rss.txt): median 240,
 * spread above it 4.7, budget 254.1.
 *   Why re-derived: from 2026-12-13 main read 240 on its usual image against 236.5, and PRs that changed nothing failed
 *   the gate by chance (#790 249, #768 250; both passed on a re-run). Not the code: paired probes (12 test:scale jobs
 *   per tree, started together) read 84ed8ee9's tree (main before #756, the only merge across the step) 240, the
 *   middle of #756 239.5 and #756's merge 238. The heap was the same on every tree (191 MB) and so were the idle
 *   requests and state writes; only CI's runners read higher. An earlier, unpaired round had shown a 5.5 MB gap
 *   between the same two trees: one round's noise, which is why only probes started together count. The pool also
 *   drew no v24.23.0 runner in these two days (0 of 141; it read ~7 MB under), but it has before and can again, so
 *   CI_IDLE_IMAGE_GAP_MB keeps the 12-10 gap (7) rather than the window's 1: a window drawn from that image still
 *   mustn't trip the pooled limit on its own.
 * Before: 2026-12-10 evening (idle-is-judged-per-runner-image):
 * 102 readings of main and PRs, every attempt, probe/* excluded, 2026-12-10 08:33 to 18:45 UTC (tests/fixtures/
 * ci-idle-rss.txt, each with its runner image): median 235, spread above it 4.6, budget 248.8 (unchanged). Main alone had
 * 29 since the step, under MIN_READINGS, and the probes below show the tree doesn't move these readings, so PR runs count.
 *   Why re-derived: scale-drift failed at -10 (main's last 15 read 228 against 238). Not the code: CI's pool runs a
 *   second image (v24.23.0 on 7.0.0-1024-azure and -1021-aws, v24.22.3 on 7.0.0-1018-aws) that reads ~10 MB under
 *   v24.22.3 on 7.0.0-1020-azure at idle, at the same settle positions, ~20 % of runs every hour with no trend; main
 *   drew them 7 times in 15. Paired probes that evening (six test:scale jobs per tree) read the same on every tree.
 *   So the drift check now judges each known image on its own (CI_IDLE_IMAGES) and the mix at DRIFT_LIMIT_MB.
 * Before: 2026-12-10 morning, main's 43 CI readings of test:scale's
 * idle median under LIVE_MALLOC_ENV from 2026-12-09 10:18 to 2026-12-10 08:40 UTC (tests/fixtures/ci-idle-rss.txt, in
 * CI's order, every attempt), read with `node scripts/scale-readings.mjs --since <date> --write`. Main only: PR runs
 * carry other code (an older base read 228 for 15 readings in a row) and scale-drift judges main.
 *   Why re-derived (idle-budget-follows-main): main crept 230.5 (12-01 to 12-04, SD 4.3) to 234 (to 12-09) to 238, and
 *   scale-drift failed at +6. Not the code: paired probes on the same day's runners read the 12-04 tree (where 231 was
 *   derived) the same as main, 233 vs 233.5 with test:scale alone and 236 vs 236 after the suite as in verify (12
 *   readings each), while the peak followed the code (321, 330.5, 335). Node, glibc and the kernels didn't change.
 *   What did move is the low tail: a HeapSettler settle in or just before the window drops a reading 40-60 MB
 *   (idleSettles), and those runs read 204-224, so the plain SD grew 5.7 to 7.6 while the half above the median
 *   tightened (4.6 to 3.6). The plain-SD rule would have made the budget 261: a +20 MB step would fail 1 run in 10.
 *   Earlier: 2026-12-04, 179 readings of main and PRs, median 231, SD 5.7, budget 248.1; 2026-12-02, 75 readings,
 *   median 230, SD 5.0, budget 245.
 *   History, from CI's 784 readings 2026-11-23 to 12-01 (idle-budget-follows-main): main read 217 to 2026-11-28, 222
 *   after #395 (the scale seed's Progress runs: 70 seeded run files the worker reads and holds, an intended test load)
 *   and 230 after #366 (agent cards; its own PR runs read 226 while main read 219), on the same Node, glibc and runners.
 *   The worker's live heap grew (local, idle: old space +5 MB, code +2 MB), no state retained twice. Neither step was
 *   noticed: each was under one run's noise. The fixture before (2026-11-25, 36 of main, median 217, SD 4.6) no longer
 *   described main, which sat 1 SD under its 235.4 budget, so PRs that changed nothing failed by chance (236-238).
 *   CI_IDLE_P50_MB: the median of those readings. CI_IDLE_UPPER_SD_MB: their spread above the median
 *   (`upperSpreadMb`, the RMS distance of the readings at or over it). The gate fails only high readings and a settle
 *   only pulls one down, so the budget measures the side it guards (idle-budget-measures-the-side-it-guards); the low
 *   tail can't loosen it.
 *   IDLE_SPREAD_SDS: how many of those the budget absorbs (2 × 2.5 = 5 MB since the cap; 3 before, and SPREAD_SDS (4)
 *   until idleDriftVerdict kept its median honest: its margin no longer has to absorb drift).
 * What it catches (stepFailRate over today's fixture): at the gate (250) one run catches +10 MB 9 % of the time, +20 51 %,
 * +25 89 %; no plain reading is over it. Main's scale-drift catches +5 MB and up (the fixture shifted, DRIFT_LIMIT_MB
 * 3.8). Before (12-16, the capped beta.8-era fixture at 231): +10 MB failed nearly every run, +15 and +20 every run.
 * tests/scale-budget.test.ts checks these constants against the fixture.
 */
export const CI_IDLE_P50_MB = 231;
export const CI_IDLE_UPPER_SD_MB = 6.3;
export const SPREAD_SDS = 4;
export const IDLE_SPREAD_SDS = 2;
/** The fewest CI readings a budget is derived from: a standard deviation from a couple of dozen understates the tail. */
export const MIN_READINGS = 30;
/** The RMS distance from the median of the readings at or above it: the spread on the side a one-sided gate guards. */
export function upperSpreadMb(xs) {
  const m = median(xs); const up = xs.filter(x => x >= m);
  return up.length ? Math.sqrt(up.reduce((n, x) => n + (x - m) ** 2, 0) / up.length) : 0;
}
/** 1.4826 × the median absolute deviation: a standard deviation's estimate that a tail doesn't move. */
export function robustSdMb(xs) {
  const m = median(xs);
  return 1.4826 * median(xs.map(x => Math.abs(x - m)));
}
/** The budget the CI readings above derive: their median plus IDLE_SPREAD_SDS spreads above it (243.6). */
export const DERIVED_IDLE_BUDGET_MB = CI_IDLE_P50_MB + IDLE_SPREAD_SDS * CI_IDLE_UPPER_SD_MB;
/**
 * Tom Q336 12-19: 250 MB ("even increase to 250MB limit"; "241MB sounds perfectly fine lol, just have common sense").
 * The derived 231 came from the beta.8-era tree's 36 runs (median 226); re-derived on today's readings it is 243.6. Today's tree reads 231-238 at the median when idle: 21 CI
 * test:scale reads from 2026-12-19 10:00Z (scale-readings --branch all) had median 231, SD 5.6, and 217-243; today's
 * trains read 234-243 (#1080 243, #1082 234, #1083 236, #1084 236), #1082's same-runner legs 231-242; local idle-600
 * runs, beta.10 and main alike, read 230-244 (median beta.10 234, main 238). Same formula on that (236 + 2 x 2.5) is
 * 241; Tom set 250. Every reading of today's tree fits under it. A step is still caught by the paired round once a reading
 * is over it (PAIRED_IDLE_LIMIT_MB, unchanged) and by scale-drift against CI_IDLE_P50_MB.
 */
export const IDLE_BUDGET_RULING_MB = 250;
export const REALISTIC_IDLE_BUDGET_MB = Math.max(IDLE_BUDGET_RULING_MB, DERIVED_IDLE_BUDGET_MB);
/**
 * idle-budget-follows-main: main's latest DRIFT_WINDOW test:scale readings, their median against the budget's. Over the
 * limit either way, the budget no longer describes main: a step up (find what grew, or re-derive when it is an intended
 * cost) or down (a loose budget hides the next regression).
 * Since 2026-12-23 scale-drift judges the forced floor for this (drift-reads-the-forced-floor, floorDriftVerdict) and only
 * prints these idle verdicts. Printed per runner image (idleDriftVerdicts, below): each
 * known image at 3 standard errors of its own 15-reading median, and the pooled window at DRIFT_LIMIT_MB.
 * CI's scale-drift job runs it on every push to main (scripts/scale-readings.mjs --drift).
 */
export const DRIFT_WINDOW = 15;
/**
 * The pooled window's limit, from the two-image spread (idle-is-judged-per-runner-image). CI_IDLE_IMAGE_GAP_MB: how far
 * a window drawn wholly from one image group sits from the pooled median, the larger of |known image's median - pooled|
 * and |every other image's median - pooled| (2026-12-10: 236.5 and 228 against 235, so 7). CI_IDLE_MIX_WINDOW_SD_MB:
 * the pooled readings' DRIFT_WINDOW-median spread (medianSpreadMb; 2.1 then, 1.2 after the 12-15 re-derivation). Their sum (now 9.5 + 1.2 = 10.7 MB): which image main draws
 * never trips it alone (the fixture's own windows read 228-239), and a step on every image, or on one too new for its
 * own entry, still does. Steps on a known image are its own verdict's, at its own limit floored at this one (imageLimitMb).
 */
// 2026-12-16 later: 3. The 36 readings of 761939803: 7.0.0-1020-azure 226 (33), 7.0.0-1018-aws 229 (3), pooled 226;
// v24.23.0 still unmeasured under the cap. Window spread: medianSpreadMb(capped, 15) = 0.79.
// 2026-12-16 (ci-measures-a-capped-young-generation): 2. Under the cap the two images drawn read 230 (v24.22.3
// 7.0.0-1020-azure, 27 readings) and 232 (7.0.0-1018-aws, 9) against the pooled 230; the v24.23.0 image drew no runner
// in the capped readings, so its gap under the cap is unmeasured. The uncapped gap (9.5, below) was the young generation's
// too: it can't be kept, or main could sit over the per-run budget (6.4 MB above the median) without drifting. If that
// image comes back reading low, scale-drift reads it as a step down and the release's paired probe (both trees capped)
// clears it; re-derive the gap from its readings then. Window spread: medianSpreadMb(capped, 15) = 1.07.
// 2026-12-15 (idle-reading-waits-out-a-settle): 9.5. The pool is nearly all the usual image now, 1 MB under the pooled
// median; the v24.23.0 image read 8.5 under the usual one on 12-10 and drew no runner since, so a window wholly from it
// would sit about 9.5 from the median. (The 12-10 value, 7, measured it against a pooled median that image pulled down.)
export const CI_IDLE_IMAGE_GAP_MB = 3;
export const CI_IDLE_MIX_WINDOW_SD_MB = 0.8;
export const DRIFT_LIMIT_MB = Math.round((CI_IDLE_IMAGE_GAP_MB + CI_IDLE_MIX_WINDOW_SD_MB) * 10) / 10;
/**
 * Runner images with at least MIN_READINGS readings in the fixture (its second column), each with its own idle median
 * and robust spread (1.4826 × MAD, `robustSdMb`), judged at imageDriftLimitMb (3.6 MB for 3.7). 2026-12-10: 76 of the
 * fixture's 102 readings ran on v24.22.3 7.0.0-1020-azure; the other 26 (v24.23.0 on 7.0.0-1024-azure and -1021-aws,
 * v24.22.3 on 7.0.0-1018-aws) read 228 and have no entry: they count in the pooled window only.
 * 2026-12-16 (capped): no image has MIN_READINGS of the 36 capped readings (7.0.0-1020-azure 27, -1018-aws 9) and the
 * images read 2 MB apart, so only the pooled window judges, at DRIFT_LIMIT_MB (3.1, tighter than the per-image 3.6 it
 * had). An image gets its entry back once it has MIN_READINGS capped readings.
 * 2026-12-16 later: 7.0.0-1020-azure has 33 of the 36 capped readings of 761939803: median 226, robust SD 1.5 (1.4826 ×
 * a MAD of 1 MB: integer readings make it coarse). Its own limit would be 1.5 MB, which measures the rounding, so it is
 * judged at the pooled limit (imageLimitMb's floor, DRIFT_LIMIT_MB 3.8).
 * 2026-12-19 (Tom Q336, re-measured on today's code): the pool moved to v24.24.0; 40 of the 45 readings ran on
 * 7.0.0-1024-azure (median 230, robust SD 3.7, its limit 3.8 at the floor); 7.0.0-1021-aws has 5 (pooled only).
 */
export const CI_IDLE_IMAGES = Object.freeze({
  "v24.24.0 7.0.0-1024-azure": Object.freeze({ p50Mb: 230, robustSdMb: 3.7 }),
});
export function idleDriftVerdict(readingsMb, { p50Mb = CI_IDLE_P50_MB, window = DRIFT_WINDOW, limitMb = DRIFT_LIMIT_MB } = {}) {
  const last = readingsMb.slice(-window);
  const medianMb = median(last); const shiftMb = medianMb - p50Mb;
  return { readings: last.length, medianMb, p50Mb, shiftMb, limitMb, over: last.length >= window && Math.abs(shiftMb) > limitMb };
}
/**
 * idle-is-judged-per-runner-image (2026-12-10): the runner a reading came from, as scale-diag records it: Node and kernel.
 * CI's pool runs two images that read ~10 MB apart at idle (v24.22.3 on 7.0.0-1020-azure ~237; v24.23.0 and the aws
 * kernels ~226), on the same trees. A 15-reading median of the mix moves ~7 MB on which image main happened to draw.
 */
export const runnerImage = runner => (runner?.node && runner?.kernel ? `${runner.node} ${runner.kernel}` : null);
/** The drift limit for one image: 3 standard errors of a DRIFT_WINDOW median, 1.25 × its robust SD / √window each. */
export const imageDriftLimitMb = robustSd => Math.round(3 * 1.25 * robustSd / Math.sqrt(DRIFT_WINDOW) * 10) / 10;
/**
 * The limit an image is judged at: its own (imageDriftLimitMb), never under the pooled window's (`pooledMb`). 2026-12-16
 * (#929 review): under the cap the readings are whole MB and sit tight, so an image's MAD is 1 MB, its robust SD 1.5
 * and its own limit 1.5 MB: that measures the readings' rounding, not the runner, and a window median moves 1 MB on
 * rounding alone. The floor keeps an image from going red on less than the pooled window would; a +5 MB step on the
 * image still goes red (tests/scale-budget.test.ts replays it through scale-readings --drift).
 */
export const imageLimitMb = (robustSd, pooledMb = DRIFT_LIMIT_MB) => Math.max(imageDriftLimitMb(robustSd), pooledMb);
/**
 * Main's idle level, judged per runner image: each image in CI_IDLE_IMAGES (one with at least MIN_READINGS readings in
 * the fixture) against its own median and limit, plus the pooled window, every image together, against CI_IDLE_P50_MB
 * with DRIFT_LIMIT_MB (sized from the mix's own window spread). An image with too few readings has no verdict of its
 * own: it counts only in the pooled window, so a new image rolling out starts quiet instead of red.
 * `readings`: { idleMb, image } in CI's order. Returns the pooled verdict first (image null), then one per known image.
 */
export function idleDriftVerdicts(readings, { images = CI_IDLE_IMAGES, p50Mb = CI_IDLE_P50_MB, limitMb = DRIFT_LIMIT_MB, window = DRIFT_WINDOW } = {}) {
  const out = [{ image: null, ...idleDriftVerdict(readings.map(r => r.idleMb), { p50Mb, limitMb, window }) }];
  for (const [image, c] of Object.entries(images))
    out.push({ image, ...idleDriftVerdict(readings.filter(r => r.image === image).map(r => r.idleMb), { p50Mb: c.p50Mb, limitMb: imageLimitMb(c.robustSdMb, limitMb), window }) });
  return out;
}
/**
 * drift-reads-the-forced-floor (2026-12-23): the level scale-drift judges is the memory a forced full collection leaves,
 * each reading against the median of its OWN KIND: early (idleWaitS 0) or late (the idle window waited). On one tree a
 * late idle median reads about 10 MB over an early one, and the share of late readings moves by itself, so with nothing
 * changed the idle median against one number flagged 2 % of windows at 30 % late, 16 % at 45 %, 61 % at 64 % and 91 % at
 * 80 % (redrawn from main's 13 readings). Late floors sit higher too, so one median for both kinds would still follow the share.
 * CI_FLOOR_MB: main's own `tests` jobs after #1244 (e29d360d to a3f988b2; tests/fixtures/ci-floor-readings.txt), `readings`
 * of each kind. Main's only, never a probe's: probe jobs read early floors about 6 MB lower on the same code (median 200.4
 * against 206.7), and this judges main. Both counts are thin: re-derive at FLOOR_REDERIVE_READINGS of each kind.
 * FLOOR_DRIFT_LIMIT_MB: tighter than DRIFT_LIMIT_MB, since the share no longer adds to the spread.
 * What it can't see: growth that a full collection frees (more garbage, nothing retained) starts no probe. Only
 * test:scale's own idle budget (REALISTIC_IDLE_BUDGET_MB) reads that.
 */
export const CI_FLOOR_MB = Object.freeze({
  early: Object.freeze({ p50Mb: 206.7, readings: 7 }),
  late: Object.freeze({ p50Mb: 210, readings: 6 }),
});
export const FLOOR_REDERIVE_READINGS = 15;
export const FLOOR_DRIFT_LIMIT_MB = 3;
/** "early" or "late" (lateShare's rule); null for a reading that doesn't say. */
export const floorKind = r => (typeof r.waitS !== "number" ? null : r.waitS > 0 ? "late" : "early");
/**
 * Main's forced floors, oldest first: the median, over the last DRIFT_WINDOW readings that have one, of each floor minus
 * its own kind's level. Flags both ways: up is growth, down means the levels are stale and would hide the next step.
 * A reading without a floor (or that can't say its kind) is left out, and `missing` counts those newer than the window's
 * first. Fewer than DRIFT_WINDOW floors: `over` is false and `enough` says why. The idle window's phase doesn't matter.
 */
export function floorDriftVerdict(readings, { levels = CI_FLOOR_MB, window = DRIFT_WINDOW, limitMb = FLOOR_DRIFT_LIMIT_MB } = {}) {
  const usable = r => typeof r.forcedFloorMb === "number" && floorKind(r) !== null;
  const judged = readings.filter(usable).slice(-window); const from = judged.length ? readings.indexOf(judged[0]) : 0;
  const shiftMb = judged.length ? Math.round(median(judged.map(r => r.forcedFloorMb - levels[floorKind(r)].p50Mb)) * 10) / 10 : null;
  const enough = judged.length >= window;
  return { judged, readings: judged.length, late: judged.filter(r => floorKind(r) === "late").length, missing: readings.slice(from).filter(r => !usable(r)).length, shiftMb, limitMb, enough, over: enough && Math.abs(shiftMb) > limitMb };
}
/**
 * idleYoungMb (scale-diag, printed only, in no verdict): the largest young generation (`youngMb`) of the heartbeats
 * (`beats`: { at, youngMb }) written inside the judged idle window; null when none fell in it.
 */
export function windowYoungMb(beats, from, to) {
  const xs = beats.filter(b => b.at >= from && b.at <= to && typeof b.youngMb === "number").map(b => b.youngMb);
  return xs.length ? Math.max(...xs) : null;
}
/**
 * round-peak-is-the-cold-start-mean: the peak the same-runner round compares (pairedVerdict), from one reading's
 * scale-diag: the mean of its cold-start peaks, to 0.1 MB, else its judged peak. The judged peak (the median of the cold
 * starts) stays every budget's measure. 2026-12-17: a plain tree's cold starts read in two groups on one runner
 * (#1010's base: 232, 248, 238, 248, 253; the planted run's plain reads 227-237 against 243-249), as a collection lands
 * before or after the peak, so the median jumps the whole gap with one start. Planted rounds (scale-planted 49859120441):
 * plain-vs-plain pairs read 1, -7, 0, 4, 0, 5, -2, -9 on the median, +10 pairs as low as 6; on the mean, plain stays
 * within 5.2 and +10 reads 12.6 or more (a held +10 MB keeps every start in the upper group).
 */
export function roundPeakMb(d) {
  const cold = Array.isArray(d?.coldPeaksMb) ? d.coldPeaksMb.filter(x => typeof x === "number") : [];
  if (cold.length) return Math.round(cold.reduce((n, x) => n + x, 0) / cold.length * 10) / 10;
  return d?.judgedPeakMb ?? null;
}
/** The readings in a CI log: one per `scale-diag` line (scale-check prints it once per run), in log order. */
export function scaleDiagReadings(logText) {
  const out = [];
  for (const line of logText.split("\n")) {
    const i = line.indexOf("scale-diag {"); if (i < 0) continue;
    let d; try { d = JSON.parse(line.slice(i + "scale-diag ".length)); } catch { continue; }
    if (typeof d.idleMedianMb !== "number") continue;
    // inPhase: scale-check's own verdict, else the settles' (lines from before it judged the phase); null: unknown.
    const inPhase = typeof d.idleInPhase === "boolean" ? d.idleInPhase : idleInPhase(d.idleSettles, d.idleWindowS ?? IDLE_WINDOW_S);
    out.push({ idleMb: d.idleMedianMb, peakMb: d.judgedPeakMb ?? null, roundPeakMb: roundPeakMb(d), cpu: d.runner?.model ?? null, image: runnerImage(d.runner), youngCapMb: typeof d.youngCapMb === "number" ? d.youngCapMb : null, ...(typeof d.cpuPct === "number" ? { cpuPct: d.cpuPct } : {}), ...(inPhase === null ? {} : { inPhase }), ...("idleFloorMb" in d ? { floorMb: typeof d.idleFloorMb === "number" ? d.idleFloorMb : null } : {}),
      ...("forcedFloorMb" in d ? { forcedFloorMb: typeof d.forcedFloorMb === "number" ? d.forcedFloorMb : null, forcedFloorWhy: d.forcedFloorWhy ?? null } : {}),
      ...(typeof d.forcedFloorAgeS === "number" ? { floorAgeS: d.forcedFloorAgeS } : {}),
      ...(typeof d.idleWaitS === "number" ? { waitS: d.idleWaitS } : {}) });
  }
  return out;
}
/**
 * Every attempt of a CI run (readings-count-every-attempt): a re-run replaces the attempt GitHub shows, so reading only
 * the latest drops exactly the attempts that failed the gate. 2026-12-04: #492's first attempt read 248 and failed, its
 * re-run read 236, and the derived fixture held only the 236, so the spread a budget took never saw its own failures.
 */
export function runAttempts(run) {
  const n = Math.max(1, Number(run?.run_attempt) || 1);
  return Array.from({ length: n }, (_, i) => i + 1);
}
/** Branches whose readings describe the gate's level: every run except probes (probe/*: deliberate regressions, such as --retain-mb). */
export const isProbeBranch = branch => /^probe\//.test(branch ?? "");
/**
 * A finished CI run whose readings count (superseded-runs-carry-no-readings): never a probe, never a cancelled run. Main's
 * push runs share one concurrency group, so a newer push replaces the one still queued (.github/workflows/ci.yml); that
 * run ends cancelled with no jobs. Counted, each would take a slot of --drift's run window and thin the readings it judges.
 */
export const runCountsForReadings = run => run?.status === "completed" && run?.conclusion !== "cancelled" && !isProbeBranch(run?.head_branch);
/**
 * The worker's settles around the idle window (idle-reading-names-its-settles), each { s: seconds from the window's
 * start (negative: before it), dropMb }, oldest first. A settle drops RSS ~40 MB (harness 2026-12-04: 233 → 193 MB, 180 s
 * into a 240 s window), so a reading with one before or inside its window sits lower than one without.
 */
export function settlesAround(settles, window) {
  if (!window) return [];
  return (settles ?? []).filter(x => Number.isFinite(x?.at) && x.at <= window.to)
    .map(x => ({ s: Math.round((x.at - window.from) / 1000), dropMb: Math.round((x.beforeMb ?? 0) - (x.afterMb ?? 0)) }))
    .sort((a, b) => a.s - b.s);
}
/**
 * The idle window's phase (idle-reading-waits-out-a-settle, 2026-12-15): a HeapSettler settle drops the worker's RSS
 * 37-67 MB, so where the window sits against one moved the reading more than anything else. Across CI's 146 readings
 * from 2026-12-13 to 12-15: a settle inside the window read 221 (SD 10.8), one 0-150 s before it 236 (7.2), one longer
 * before or none 240 (4.9, 6.6). The low readings were a fifth of runs and set the spread, so a +20 MB step slipped
 * past the gate in 3 runs of 10. scale-check now starts the window SETTLE_CLEAR_MS after the last settle and starts it
 * again past one that lands inside, at most IDLE_EXTRA_WINDOWS more times; a reading is in phase when no settle falls
 * from SETTLE_CLEAR_MS before its window to its end. The budget is derived from in-phase readings only.
 */
export const SETTLE_CLEAR_MS = 150_000;
/** test:scale's idle window (`--idle 90`), for lines that don't say theirs. */
export const IDLE_WINDOW_S = 90;
export const IDLE_EXTRA_WINDOWS = 2;
/** A drop this large within SETTLE_DROP_SAMPLES samples (500 ms apart) is a settle: the smallest seen was 37 MB. */
export const SETTLE_DROP_MB = 20;
export const SETTLE_DROP_SAMPLES = 6;
/**
 * The idle window reads a settled worker (`idle-reads-after-a-settle`, 2026-12-18): #1027's eight test:scale readings
 * had no HeapSettler settle anywhere, the worker short of its 48 MB growth trigger, so each idle median sat wherever V8's
 * own collections left RSS in that band and the base alone read 213-230 MB on one runner. The worker now settles on its
 * first quiet minute 8 MB over its floor (start-up counts as busy, server/memory.ts), and scale-check holds the window
 * until heartbeat.json reports a settle, at most IDLE_SETTLE_WAIT_MS: "settled" once one is reported, "clear" when none
 * is owed (RSS under the floor plus IDLE_SETTLE_OWED_MB), "owed" otherwise. A reading still owed one is out of phase.
 */
export const IDLE_SETTLE_OWED_MB = 8;
export const IDLE_SETTLE_WAIT_MS = 180_000;
export function idleSettleState(memory) {
  if (!memory) return "owed";
  if ((memory.settles ?? []).length) return "settled";
  return Number.isFinite(memory.floorMb) && Number.isFinite(memory.rssMb) && memory.rssMb < memory.floorMb + IDLE_SETTLE_OWED_MB ? "clear" : "owed";
}
/** In phase: no settle (`s`, seconds from the window's start) from SETTLE_CLEAR_MS before it to its end; null unknown. */
export function idleInPhase(settles, windowS) {
  if (!Array.isArray(settles)) return null;
  return !settles.some(x => Number.isFinite(x?.s) && x.s > -SETTLE_CLEAR_MS / 1000 && x.s <= windowS);
}
/** Where the idle window starts: SETTLE_CLEAR_MS after the latest settle, never before `startMs`. */
export function phasedWindowStart(startMs, settleAts) {
  const last = settleAts.filter(Number.isFinite).reduce((m, at) => Math.max(m, at), -Infinity);
  return Math.max(startMs, last + SETTLE_CLEAR_MS);
}
/** The settles a run of timed samples ({ at, mb }) shows: a sample SETTLE_DROP_MB under the highest of the ones before it. */
export function settleDrops(timed, { samples = SETTLE_DROP_SAMPLES, apartMs = SETTLE_DROP_SAMPLES * 1e3 } = {}) {
  const out = [];
  for (let i = 1; i < timed.length; i++) {
    const before = timed.slice(Math.max(0, i - samples), i).map(t => t.mb);
    if (Math.max(...before) - timed[i].mb >= SETTLE_DROP_MB && !out.some(at => timed[i].at - at < apartMs)) out.push(timed[i].at);
  }
  return out;
}
/** Settles closer than 5 s are one (the heartbeat's time and the drop scale-check saw). */
export function distinctSettles(ats) {
  return [...ats].filter(Number.isFinite).sort((a, b) => a - b).filter((at, i, all) => i === 0 || at - all[i - 1] >= 5_000);
}

/**
 * idle-floor-after-a-full-gc (report-only, 2026-12-21): the worker's idle RSS is a sawtooth, not a level. V8's memory
 * reducer runs a pair of full GCs (flag ALL_EXTERNAL_MEMORY, ~600 ms apart) that drop heapTotal and RssAnon 18-20 MB
 * together (RssFile and external flat: not a malloc trim), then the heap grows back over 2-3 minutes to 233-248 MB
 * (diag/idle-drops, scale-probe run 50725155134). A median over any window samples one phase of that, so the floor
 * after a memory-reducing full GC is read beside it: for each one in the idle phase (floorGcAts: a drop in the
 * samples or a heartbeat settle), the median of FLOOR_SAMPLES samples from FLOOR_SETTLE_MS after it
 * (regrowth starts 2.5-6 s after the drop). A GC too close to the phase's end for those samples gives none. No full GC
 * in the idle phase: no floor (null), never another quantity; scale-readings counts how often that happens.
 */
export const FLOOR_SETTLE_MS = 1_000;
export const FLOOR_SAMPLES = 4;
/**
 * The floor's full GCs, from the samples: a sample SETTLE_DROP_MB under the highest of the FLOOR_DROP_SAMPLES (10 s)
 * before it, one per FLOOR_DROP_SAMPLES. settleDrops' 3 s look misses a reducer pair whose second GC comes late: job
 * 156537833148 dropped 14.5 MB, then 5.8 MB 8.7 s later, and read no floor. Over 10 s the pair is one drop, found at
 * its second step, so the floor is read after both. Plus the heartbeat's settles, merged by distinctSettles.
 */
export const FLOOR_DROP_SAMPLES = 20;
export function floorGcAts(timed, beatSettleAts) {
  return distinctSettles([...settleDrops(timed, { samples: FLOOR_DROP_SAMPLES, apartMs: FLOOR_DROP_SAMPLES * 500 }), ...beatSettleAts]);
}
/** The floor after each full GC (`gcAts`) in `timed` ({ at, mb }, 500 ms apart): [{ at, mb }], in time order. */
export function idleGcFloors(timed, gcAts) {
  const out = [];
  for (const at of distinctSettles(gcAts)) {
    const after = timed.filter(t => t.at >= at + FLOOR_SETTLE_MS).slice(0, FLOOR_SAMPLES);
    if (after.length === FLOOR_SAMPLES) out.push({ at, mb: Math.round(median(after.map(t => t.mb)) * 10) / 10 });
  }
  return out;
}
/** The reading's floor: the median of its full GCs' floors, or null when none landed in the idle phase. */
export function idleFloorMb(floors) {
  return floors.length ? Math.round(median(floors.map(f => f.mb)) * 10) / 10 : null;
}
/**
 * idle-floor-is-forced-once (report-only): over half of the readings have no full GC in their idle phase, so no natural
 * floor (12-21: 76 of 128). So once every other number of the run's first worker is read, scale-check asks it for one
 * full collection (scripts/scale-forced-gc.cjs) and reads the floor the same way: FLOOR_SAMPLES samples from
 * FLOOR_SETTLE_MS after it. `answer` is the worker's reply (null: none came), `timed` the samples since. A reading is
 * { mb, why: null }, or { mb: null, why } with the reason: never a natural floor, the median or an older answer instead.
 * Too few samples also gives `samples`: each one's ms after the collection and its MB (null: it couldn't be read).
 */
export const FORCED_GC_WAIT_MS = FLOOR_SETTLE_MS * 10;
/** Between two of the forced floor's samples, and the most it takes: a worker that never gives enough still ends. */
export const FLOOR_SAMPLE_MS = 500;
export const FLOOR_MAX_TRIES = FLOOR_SAMPLES * 2;
/**
 * The samples forcedFloor reads: one every FLOOR_SAMPLE_MS from FLOOR_SETTLE_MS after the collection (`at`), until
 * FLOOR_SAMPLES of them lie past that mark. A timer can fire a millisecond early by the wall clock (286 of 4000 such
 * waits, 2026-12-23); a sample taken then doesn't count, and taking exactly FLOOR_SAMPLES lost the whole reading. It
 * stops at FLOOR_MAX_TRIES, or at the first sample that can't be read (the worker is gone).
 */
export async function floorSamples({ at, readMb, now, sleep }) {
  const timed = []; const from = at + FLOOR_SETTLE_MS;
  await sleep(Math.max(0, from - now()));
  while (timed.length < FLOOR_MAX_TRIES && timed.filter(t => t.at >= from).length < FLOOR_SAMPLES) {
    if (timed.length) await sleep(FLOOR_SAMPLE_MS);
    const mb = await readMb().catch(() => NaN);
    timed.push({ at: now(), mb });
    if (!Number.isFinite(mb)) break;
  }
  return timed;
}
/** How long scale-check still waits before it asks for the floor: until the worker is `minAgeS` old, 0 when it is. */
export const floorWaitMs = ({ workerAt, now, minAgeS }) => Math.max(0, workerAt + minAgeS * 1e3 - now);
export function forcedFloor({ answer, askedAt, pid, timed }) {
  const none = why => ({ mb: null, why });
  if (!answer) return none("no answer from the worker");
  if (answer.pid !== pid) return none("another process answered");
  if (!(answer.at >= askedAt)) return none("the answer is older than the request");
  if (!answer.ok) return none(`the collection failed: ${answer.error ?? "no reason given"}`);
  const [floor] = idleGcFloors(timed, [answer.at]);
  return floor && timed.every(t => Number.isFinite(t.mb)) ? { mb: floor.mb, why: null } : {
    ...none("too few samples after the collection"), samples: timed.map(t => ({ ms: t.at - answer.at, mb: Number.isFinite(t.mb) ? Math.round(t.mb * 10) / 10 : null })),
  };
}
/**
 * The share of readings whose window was held or restarted (idleWaitS over 0), so read later in V8's sawtooth: late
 * readings sit higher on the same tree. Reported beside the median, since a change that only moves runs from early to
 * late raises the median with no growth. Readings that don't say count in neither number; null when none says.
 */
export function lateShare(readings) {
  const said = readings.filter(r => typeof r.waitS === "number");
  return said.length ? { late: said.filter(r => r.waitS > 0).length, of: said.length } : null;
}

/**
 * A named budget for scale-check's --idle-rss-budget: `realistic` (test:scale) or a number of MB. Names keep the
 * derived values in this file, so package.json never carries a typed-in total.
 */
/**
 * live-scale-enforces-its-memory (invariant 1099, 2026-12-20, after 2.9.0 stable; Tom Q336: re-measure on today's code,
 * "just have common sense"): test:scale:live's own memory budgets. Until now it judged idle against 240 and peak against
 * 300, numbers from before the live-sized seed, report-only, so every main run printed "over" (idle ~268, peak ~355)
 * and stayed green: the path users run had no memory gate at all.
 * Derived from main's 74 finished scale-live runs, 2026-12-16 12:20 to 12-20 08:09 UTC (tests/fixtures/
 * ci-live-readings.txt): uncapped (the users' path, CI_YOUNG_CAP_MB's note), one cold start each. Idle (every reading,
 * in phase or not: live judges the window it reads): median 266, spread above it 6.0, highest 282. Peak: median 355.5,
 * spread above it 9.2, highest 388 (one start's allocator luck: 5c2c2540 388, c020ef4c 386, the rest 339-369).
 * The spread is the side the gate guards (upperSpreadMb, as REALISTIC_IDLE_BUDGET_MB), held so no reading of main's
 * own fails its gate (gates-never-fail-their-own-readings), plus LIVE_FLAKE_MARGIN_MB over the highest: scale-live is
 * required on every train PR, so a reading at main's own edge would stall the train (orchestrator, 12-20). Idle
 * 266 + 2 x 10.5 = 287 (highest 282), peak 355.5 + 2 x 18.8 = 393.1 (highest 388).
 * What one live run catches (the fixture shifted): idle +10 MB 3 %, +30 86 %, +50 every run; peak +40 66 %, +50 99 %. Uncapped, one run can't catch +10 MB on either leg: V8's young generation moves the reading as
 * far (the 12-15 A/A probes: one commit 242-262). A +10 MB step is test:scale's: capped, judged on five starts, it
 * runs on the same code in every PR's verify and fails a planted +10 MB (tests/scale-paired.test.ts), and main's
 * scale-drift reads its level. The live gate is for what only the live-sized busy path grows, at the size it grew
 * before: 2026-11-13, 315 -> 405 MB under agent turns while an idle check passed.
 */
export const LIVE_FLAKE_MARGIN_MB = 5;
export const LIVE_IDLE_P50_MB = 266;
export const LIVE_IDLE_UPPER_SD_MB = 10.5;
export const LIVE_IDLE_BUDGET_MB = LIVE_IDLE_P50_MB + IDLE_SPREAD_SDS * LIVE_IDLE_UPPER_SD_MB;
export const IDLE_BUDGETS = { realistic: REALISTIC_IDLE_BUDGET_MB, live: LIVE_IDLE_BUDGET_MB };
export function idleBudgetMb(value) {
  if (value === undefined || value === null || value === "" || value === "0") return 0;
  if (Object.hasOwn(IDLE_BUDGETS, value)) return IDLE_BUDGETS[value];
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Unknown idle budget "${value}": a number of MB or one of ${Object.keys(IDLE_BUDGETS).join(", ")}`);
  return n;
}

/**
 * test:scale's worker peak budget (realistic seed), derived from CI's own distribution the same way. 2026-12-20
 * (start-up-collects-before-the-first-tick, #1022 merged over #1090): the constants below describe the one-path tree,
 * 34 capped plain readings of #1022's tree on 10 runners (scale-probe 50126031806 and 50126036931, three plain reads a
 * job; scale-planted 50093868377's plain reads; tests/fixtures/ci-judged-peak.txt and ci-peak-rss.txt): judged median
 * 232 (SD 2.2, range 228-236), starts median 232 (SD 3.6, highest 239); CI_PEAK_MEDIAN_SD_MB is the judged medians'
 * 2.21, rounded up to 2.3, so DERIVED_PEAK_BUDGET_MB is 236.6. The per-run gate stays Tom's 250 (PEAK_BUDGET_RULING_MB).
 *   2026-12-19 (Tom
 * Q336 12-19: re-measure a stale budget on today's code, "just have common sense"), before the one path: 55 capped runs of main and PRs,
 * every attempt, probe/* excluded, 2026-12-19 00:54 to 12-20 00:13 UTC (tests/fixtures/ci-judged-peak-1219.txt,
 * ci-peak-rss-1219.txt): judged median 246 (SD 5.7, range 230-250), starts median 246 (SD 8.1, highest 258).
 *   Why re-derived: v2.9.0-beta.12's publish (f44a0b6c, main) failed only on peak, 249 against 247.6, and 9 of these
 *   55 runs read over 247.6. The level moved +2 (244 to 246, under PEAK_DRIFT_LIMIT_MB); the spread moved more: starts
 *   now land in two groups in most runs (about 230 and 248; one run's five read 224-249), so a judged median falls to
 *   230-239 when three starts land low (18 of 55) and sits at 244-250 otherwise. The low group only pulls a reading
 *   down, like a settle in the idle window, so the budget takes the spread on the side it guards
 *   (idle-budget-measures-the-side-it-guards): the judged medians' spread above their median, 1.5, held at 2.0 so no
 *   judged peak CI read fails its own gate (gates-never-fail-their-own-readings: the highest two read 250). The
 *   plain SD (5.7) would have made it 257.4, where a +10 MB step fails 1 run in 5. Budget 250: a +10 MB step fails
 *   every run whose starts land high (judged 244-250 → 254-260) and 67 % of all runs (the fixture shifted; 75 % at
 *   247.6, whose plain runs failed 16 %); the low group hides a step from one run at any budget, and main's
 *   peakDriftVerdict reads the level. The 12-16 planted fixture's +10 MB runs (judged 251-256) are all still over it.
 *   2026-12-16 later
 * (planted-steps-are-caught): the same 36 capped runs of 761939803 as the idle fixture: judged median 244 (SD 1.3, range
 * 241-247), starts median 244 (SD 5.2, highest 250). CI_PEAK_MEDIAN_SD_MB is 1.8, the median of five independent starts'
 * spread (medianSpreadMb), not the judged medians' own 1.3: here starts in one run don't share a level (the same-runner
 * spread, 1.4, is as wide as the runners'), and at 1.3 the budget (246.6) would have sent 2 of the planted run's 8 plain
 * peaks (247) to the paired round. Budget 247.6; the fixture's 12 planted +10 MB runs judged 251-256, all over it and
 * over the paired limit (4.3).
 *   2026-12-16
 * (ci-measures-a-capped-young-generation, over-budget-is-paired): the same 36 capped runs as the idle fixture (main
 * 0ee65638, tests/fixtures/ci-judged-peak.txt and ci-peak-rss.txt): judged median 248 (SD 2.5, range 241-253), starts
 * median 248 (SD 4.5, highest 257), budget 253 at PEAK_SPREAD_SDS 2.
 *   Why re-derived: from v2.9.0-beta.7 main failed the peak gate (350-351 against 348) with no code step: 7bbbf8a8's
 *   interleaved local bisect read f9e8acb39 344.5 and 9e8492da2 340 (n=4 and 5), with ~20 MB between starts of one
 *   commit. Uncapped, the cold-start peak too carried however far V8 had grown the young generation; capped it reads
 *   ~100 MB lower and tight, so the uncapped 348 would never fire. PEAK_SPREAD_SDS is 2, not SPREAD_SDS, so a +10 MB
 *   step (the size of the beta.7 drift that turned main red) fails 94 % of runs shifted through the judged fixture and
 *   every planted +10 MB run (12 of 12 judged 254-261); no plain run is over (the highest, 253, equals it). A reading
 *   over budget is judged once against the PR's base on the same runner (PAIRED_PEAK_LIMIT_MB).
 *   2026-12-10: the
 * judged peaks and their cold starts of the same 101 runs as the idle fixture, 2026-12-10 08:33 to 18:29 UTC
 * (tests/fixtures/ci-judged-peak.txt, ci-peak-rss.txt): judged median 336 (SD 2.9), starts median 335 (SD 4.2), the
 * same on both runner images. CI moved, not the code: main read 328 on e5639b59 and 337 from 647fd93b (#686) on, and
 * paired probes on the same evening's runners (each tree with a workflow that runs only test:scale, six jobs) read
 * e5639b59's tree 333.5, #686's 332.5 and main's 333, so no merge stepped it. CI_PEAK_SD_MB (4.7) and
 * CI_PEAK_MEDIAN_SD_MB (3.0) still describe these readings within the fixture tests' tolerances and stay. One first
 * start read 355, 0.2 MB over ONE_START_PEAK_MB (354.8); that limit judges only scale-check --title-index's one start.
 * Before: 2026-12-06: 210
 * one-start readings at main's level (tests/fixtures/ci-peak-rss.txt): every cold start of the 42 verify runs of main
 * and PRs from 2026-12-05 20:25 UTC (2.7.0-beta.11) to 2026-12-06 03:05, every attempt, probe/* runs excluded. This is
 * 2.7.0's intended code cost, not CI moving: paired probes on the same day's runners (each old tree committed on top of
 * main, test:scale four times) read the 11-30 tree 313, beta.0 316.5, beta.4 321, beta.8 321.5, beta.11 329.5, main
 * 324.5, so the old code still reads its own fixture's level. What grew is code: the worker bundle 2.41 → 2.73 MB
 * (+13 %) and the retained heap +5 MB, all code (source string, compiled code, native), no single merge.
 * Earlier: 2026-11-30 (34 readings, median 318.5, SD 4.9, budget 330.5, after CI moved without the code), 2026-11-25
 * (median 304, SD 4.7, 322.8), 2026-11-23 (median 302.5, SD 3.7, 317.3) and 2026-11-16 (median 278, SD 10.8, 321.2,
 * before the allocator env). The peak is the ~2 s cold-start tick.
 *   CI_PEAK_P50_MB: the median of those readings. CI_PEAK_SD_MB: one start's standard deviation. SPREAD_SDS as above.
 * #283's pre-fix head (f76a3d2d), the last large regression, read 412-413; 2026-11-28's #386 (+13 MB) is the small one.
 * tests/scale-budget.test.ts checks these constants against the fixture (drift over 1 MB fails).
 */
export const CI_PEAK_P50_MB = 232;
export const CI_PEAK_SD_MB = 3.6;
/**
 * CI_PEAK_MEDIAN_SD_MB: the spread of the judged peak, the median of PEAK_COLD_STARTS starts, read from CI's judged
 * medians (2026-12-09: 3.0; below). The budget is SPREAD_SDS of it over the median (341), so noise never fails. What one
 * run catches (the judged fixture shifted by a step): +10 MB fails 15 % of runs, +12 41 %, +15 80 %, +18 94 %. The
 * 2026-12-06 budget (336.4) claimed +12 → 94 % from independent starts, and paid for it with ~1 run in 150 failing on
 * noise. A step smaller than one run's noise is peakDriftVerdict's: main's level, judged after every push to main.
 * 2026-11-28's real regression (+13 MB, one git spawn per project) failed 7 of 58 runs on one start.
 */
/*
 * 2026-12-09 re-derivation (gates-never-fail-their-own-readings): the judged median's spread is read from CI's judged
 * medians themselves, not from one start's (tests/fixtures/ci-judged-peak.txt: 151 runs of main and PRs, every attempt,
 * 2026-12-08 00:42 to 12-09 01:46 UTC; ci-peak-rss.txt: their 755 starts, median 329, SD 4.7). Starts in one run share
 * their runner: within a run they spread 3.7, and the runs' own levels spread 2.3 on top, which more starts can't
 * average away. So the judged medians spread 3.0, not medianSpreadMb's 2.4 (which takes starts as independent), and
 * 336.4 sat 2.5 SD over main: #636's verify read 337 and then 326 on the same commit (10b00ae3). Not a regression: main
 * read 322-331 those days, under the 2026-12-06 median. Main did step 328 → 333 on 2026-12-06 and back by 12-08,
 * unnoticed until runs failed at 339: peakDriftVerdict now watches main's level, as idleDriftVerdict does.
 * Earlier (2026-12-06): 210 starts, median 328, SD 4.1, judged spread 2.1 (medianSpreadMb), budget 336.4.
 */
export const CI_PEAK_MEDIAN_SD_MB = 2.3;
/** How many judged-median SDs the peak budget absorbs since the cap (2; SPREAD_SDS, 4, before): see the 2026-12-16 note above. */
export const PEAK_SPREAD_SDS = 2;
/** What the one-path readings derive (236.6): CI_PEAK_P50_MB + PEAK_SPREAD_SDS × CI_PEAK_MEDIAN_SD_MB. */
export const DERIVED_PEAK_BUDGET_MB = Math.round((CI_PEAK_P50_MB + PEAK_SPREAD_SDS * CI_PEAK_MEDIAN_SD_MB) * 10) / 10;
/**
 * The per-run peak gate is a ruling, like idle's (IDLE_BUDGET_RULING_MB): Tom Q336 12-19, budgets re-measured on today's
 * code with common sense, peak 250 (#1090, from main's two-group readings of 12-19: tests/fixtures/ci-judged-peak-1219.txt,
 * ci-peak-rss-1219.txt). It sits over DERIVED_PEAK_BUDGET_MB, so on the one-path tree a +10 MB step reads under it on a
 * PR (#1022's planted run: 236-244) and no same-runner round runs there. main's peakDriftVerdict catches it instead:
 * CI_PEAK_P50_MB, its baseline, is the one-path level (232), so +10 reads +8.5 against a limit of 4. Left at main's
 * two-group 246, drift would have alerted "down 13.5" on every plain run and read a +15 step as back to normal.
 * Re-check 232 against main's readings after 2.9.0 stable.
 */
export const PEAK_BUDGET_RULING_MB = 250;
export const REALISTIC_PEAK_BUDGET_MB = Math.max(PEAK_BUDGET_RULING_MB, DERIVED_PEAK_BUDGET_MB);
/** One start's limit, for a probe that can read only one (scale-check --title-index): 4 sd of one start, 246.4. */
export const ONE_START_PEAK_MB = CI_PEAK_P50_MB + SPREAD_SDS * CI_PEAK_SD_MB;
/**
 * The peak is judged on several cold starts (peak-is-judged-on-several-cold-starts): test:scale starts the worker
 * PEAK_COLD_STARTS times on the same seed and judges the median of their peaks, each read COLD_START_WINDOW_MS after the
 * worker appears (the cold-start tick peaks 1-3 s in). One start's peak is allocator luck: 2026-11-30, one CI run's five
 * starts read 314-324 MB, as wide as the spread between runs, so the noise is per start and a median of five halves it.
 */
export const PEAK_COLD_STARTS = 5;
export const COLD_START_WINDOW_MS = 30_000;
/** The peak verdict: the cold starts' peaks and their median, judged against `budgetMb` (0: report only). */
export function peakVerdict(peaksMb, budgetMb) {
  const medianMb = Math.round(median(peaksMb));
  return { peaksMb: [...peaksMb], medianMb, over: !!budgetMb && peaksMb.length > 0 && medianMb > budgetMb };
}
/**
 * The standard deviation of the median of `k` (odd) independent cold starts, each drawn from `readings` (one start per
 * reading): exact, from the readings' own distribution (P(median <= x) = P(at least (k+1)/2 of k draws <= x)).
 */
export function medianSpreadMb(readings, k) {
  const xs = [...readings].sort((a, b) => a - b); const n = xs.length; const need = (k + 1) / 2;
  const choose = (a, b) => { let r = 1; for (let i = 1; i <= b; i++) r = r * (a - b + i) / i; return r; };
  const atMost = f => { let p = 0; for (let j = need; j <= k; j++) p += choose(k, j) * f ** j * (1 - f) ** (k - j); return p; };
  const values = [...new Set(xs)]; let prev = 0; const mass = values.map(v => { const c = atMost(xs.filter(x => x <= v).length / n); const m = c - prev; prev = c; return m; });
  const mean = values.reduce((t, v, i) => t + v * mass[i], 0);
  return Math.sqrt(values.reduce((t, v, i) => t + mass[i] * (v - mean) ** 2, 0));
}
/** How often a step of `stepMb` fails the gate: P(the median of `k` starts, each a reading plus the step, > `budgetMb`). */
export function stepFailRate(readings, stepMb, k, budgetMb) {
  const f = readings.filter(x => x + stepMb <= budgetMb).length / readings.length; const need = (k + 1) / 2;
  const choose = (a, b) => { let r = 1; for (let i = 1; i <= b; i++) r = r * (a - b + i) / i; return r; };
  let pass = 0; for (let j = need; j <= k; j++) pass += choose(k, j) * f ** j * (1 - f) ** (k - j);
  return 1 - pass;
}
/** peak-follows-main: main's recent judged peaks (peakDriftWindow) against CI_PEAK_P50_MB (SE of a 7-reading median ~1.2 MB since the cap: 1.25 × 2.5 / √7; kept at 4, the capped fixture's 7-run windows read 246-250). */
export const PEAK_DRIFT_LIMIT_MB = 4;
/**
 * drift-window-clears-after-a-fix: which of main's judged peaks the drift verdict reads. The readings of the last
 * DRIFT_HOURS (by the newest reading's time, so a recorded file judges the same as CI), at least DRIFT_MIN_READINGS
 * (the last DRIFT_MIN_READINGS when fewer are that recent) and at most DRIFT_WINDOW. Fewer than DRIFT_MIN_READINGS in
 * all judge nothing.
 * Why: a count-only window of 15 stayed red for 15 main pushes after a step was fixed. Since #845 (2026-12-15) main's
 * push runs share one concurrency group, so main reads ~1.5 readings an hour instead of ~4 (12-15 16:30Z to 23:30Z: 11
 * readings in 7 h, 33 runs cancelled while queued), and a fixed step held scale-drift red, and releases with it, for
 * ~10 h (13 of 15 readings predated #851's fix). With 3 h and 7, a fixed step clears after 4 post-fix pushes at today's
 * pace (~2.7 h) and after ~7 on a busy day (4 an hour, still ~1.75 h); the time bound keeps the clear time near
 * 2-3 h whatever the pace. 7 is the smallest count whose median keeps one odd run from deciding (3 of 7 can be
 * anything), at a median SE of ~1.4 MB, so the ±4 limit sits ~2.9 SE out. A slow creep still fails: the window reads
 * main's latest level against a constant budget (budgets-are-constants), and a shorter window reaches a creep's
 * level sooner, not later. A red verdict from cross-runner level alone is confirmed by a same-runner paired probe
 * before a release refuses (scripts/scale-probe.mjs, confirm-drift-with-a-paired-probe).
 */
export const DRIFT_HOURS = 3;
export const DRIFT_MIN_READINGS = 7;
/** `readings`: { at, ... } oldest first. Returns the slice the drift verdict judges (see DRIFT_HOURS). */
export function driftWindow(readings, { hours = DRIFT_HOURS, min = DRIFT_MIN_READINGS, max = DRIFT_WINDOW } = {}) {
  if (!readings.length) return [];
  const newest = Date.parse(readings.at(-1).at);
  const recent = readings.filter(r => newest - Date.parse(r.at) <= hours * 3_600_000).length;
  return readings.slice(-Math.min(max, Math.max(min, recent)));
}
/** `readings`: { at, peakMb } oldest first (a reading without a peak is left out). The window's median against CI_PEAK_P50_MB. */
export function peakDriftVerdict(readings, { p50Mb = CI_PEAK_P50_MB, limitMb = PEAK_DRIFT_LIMIT_MB, hours = DRIFT_HOURS, min = DRIFT_MIN_READINGS, max = DRIFT_WINDOW } = {}) {
  const judged = driftWindow(readings.filter(r => typeof r.peakMb === "number"), { hours, min, max });
  const v = idleDriftVerdict(judged.map(r => r.peakMb), { p50Mb, limitMb, window: judged.length });
  return { ...v, from: judged[0]?.at ?? null, over: judged.length >= min && v.over };
}
/**
 * confirm-drift-with-a-paired-probe: a red scale-drift is "suspect" until a same-runner paired probe confirms it.
 * CI's pool reads the same tree ±5 MB apart by runner (2026-12-15: main read 342 against 336 while #875's same-runner
 * pairs read #851's tree and main's within +1.25 MB), so a release never refuses on cross-runner level alone. The probe
 * (.github/workflows/scale-probe.yml, started by scripts/scale-probe.mjs) runs test:scale on SCALE_PROBE_BASE's tree and
 * main's on one runner, PROBE_PAIRS jobs, alternating which goes first, and judges the median head - base difference:
 * the peak's against PEAK_DRIFT_LIMIT_MB, idle's against DRIFT_LIMIT_MB (same-runner idle pairs still read -9 to 0 on
 * trees at one level in #875, so the tighter per-image limit would refuse on noise). Only a step up refuses.
 * SCALE_PROBE_BASE is the newest release whose tree both budgets describe (CI_PEAK_P50_MB's 12-10 readings and the
 * 12-15 idle re-derivation, #800): v2.9.0-beta.0 read peaks 334-335 and in-phase idle at main's 241-242 level. Base is
 * the budget's tree, not the last release, so a creep under the limit per release still adds up and fails: the probe
 * measures how far main moved from the tree the budget describes, which is what scale-drift judges, minus the runner.
 * Re-deriving a budget moves SCALE_PROBE_BASE to a release cut from the readings' level.
 * 2026-12-16 (capped): v2.9.0-beta.7, the first release holding 0ee65638, the tree the capped budgets were read on
 * (7bbbf8a8's bisect read no step between them). Its test:scale has no --young-cap, so scale-probe.yml caps both trees
 * through NODE_OPTIONS (the harness passes it to the daemon, so the worker inherits it), and the pair compares capped
 * with capped.
 */
// 2026-12-16 later: v2.9.0-beta.8, the release whose tree the re-derived budgets were read on (#919 changed scripts only).
// 2026-12-17 (#1022, start-up-collects-before-the-first-tick): main's cold starts take one path from #1022 on, so a probe
// against beta.8 may read main lower (a `lower` verdict: green, with the re-derive note; only a step up refuses). Move
// this to the first release cut after #1022.
// 2026-12-20 (interim, until the first release cut at or after #1022's merge 5fe48553): v2.9.0. The idle budget was
// re-derived on 12-19 code (Tom Q336), which v2.9.0 holds; beta.8's tree reads main's idle about +6 MB, over
// DRIFT_LIMIT_MB, so a probe against it would confirm a step that is only the re-derived level and refuse a 2.9.x
// release. The peak budget describes #1022's one-path tree, which v2.9.0 lacks: main reads about 12 MB lower there, a
// `lower` verdict (allowed, with the down alert), so a real peak step up to that size stays hidden, as it already was
// against beta.8 (no worse). The first release cut at or after 5fe48553 holds both budgets' trees and closes that gap.
// 2026-12-20 later: v2.10.0-beta.0, the first release cut holding #1022's merge (5fe48553) and the 12-19 idle code, so
// one tree describes both budgets: main's peak and idle read at the base's level, and a peak step reads as a step
// again (the interim's hidden-peak gap is closed).
// 2026-12-23: v2.10.1, the first release holding #1244. Main's forced floor fell about 7 MB with it, so against
// v2.10.0-beta.0 a real +5 MB step read as an improvement: 98 % of such probes said cleared (redrawn from CI's readings).
export const SCALE_PROBE_BASE = "v2.10.1";
export const PROBE_PAIRS = 4;
/**
 * a-probe-says-when-it-cant-tell (invariant 1259): the most rounds of PROBE_PAIRS pairs one commit's probe takes, the
 * first included. THE one place that bounds the wait: a round is about PROBE_ROUND_MIN minutes in the two probe slots.
 */
export const PROBE_ROUNDS = 3;
export const PROBE_MAX_PAIRS = PROBE_ROUNDS * PROBE_PAIRS;
/**
 * Runs one commit gets by itself: its rounds and one top-up, for when a lost pair (a runner that died, a run without a
 * reading) left the rounds under PROBE_MAX_PAIRS. Without it 11 readable pairs would refuse a stable for good.
 */
export const PROBE_MAX_RUNS = PROBE_ROUNDS + 1;
/** One round's usual time once it starts (4-pair probes of 2026-12-22 and 12-23 took 55 to 75 min, plus PROBE_FLOOR_AGE_S's wait). */
export const PROBE_ROUND_MIN = 70;
/**
 * a-probe-reads-both-trees-at-one-age (2026-12-25): the youngest worker a probe asks for its forced floor. Before, the
 * reading came whenever the idle window ended, 6 to 17 min after the worker's start, so one side of a pair was read
 * minutes younger than the other, and a worker still doing its start-up work was compared with one that had finished.
 * At 12 min that work is done on both. scale-probe.yml passes it (--floor-min-age) for both trees; no other run waits.
 */
export const PROBE_FLOOR_AGE_S = 720;
/** Both sides' floors were read from a worker at least PROBE_FLOOR_AGE_S old. */
export const readAtAge = pair => [pair.base, pair.head].every(r => r.floorAgeS >= PROBE_FLOOR_AGE_S);
/**
 * How far apart one pair reads two copies of ONE tree (the SD of head - base): one reading's SD within a tree, times
 * sqrt(2), as if a pair's two readings were independent (they are, within noise, for the floor: base and head on one
 * runner correlate 0.13). Floor: 35 readings of 14 trees after #1244 (tests/fixtures/ci-floor-readings.txt), SD 5.0 within
 * a tree, 7.1 to 7.2 a pair (it moves with each new reading; the higher is kept). Peak: the same readings give 2.8, too
 * few to tighten on, so it stays at 3.1, from 57 readings of v2.10.0-beta.0's tree (ci-one-tree-readings.txt). The verdict uses these, never the spread of the few pairs at hand: four pairs
 * say almost nothing about their own noise. Re-derive them with SCALE_PROBE_BASE and the budgets.
 */
export const PROBE_FLOOR_SD_MB = 7.2;
export const PROBE_PEAK_SD_MB = 3.1;
/** The step a probe must rule out before it says cleared. */
export const PROBE_CLEAR_STEP_MB = 5;
/** One-sided 95 %. */
const Z95 = 1.645;
/**
 * How sure a step up (or down) must be at each look (4, 8, 12 pairs): stricter early, since every look is one more chance
 * for noise to pass. One per round of PROBE_ROUNDS, and the last is the plain 95 %.
 */
export const PROBE_LOOK_Z = Object.freeze([2.33, 2.0, Z95]);
/**
 * How long a release waits for the probe (scale-probe.mjs --release-check --wait-min, default this) before refusing.
 * A release runs under a 5300 s timeout, so it can't wait out a whole probe (two test:scale runs per job, ~45-60 min).
 * On a timeout the probe keeps running and the release refuses naming SKIP_DRIFT_OK; rerunning the release reuses that
 * same probe (found by its title) and reads it once it finishes, instead of starting another.
 */
export const PROBE_WAIT_MIN = 45;
/**
 * One probe job's log as its pair: the scale-diag readings after each `PROBE-TREE base|head` marker. A tree whose run
 * printed no line (it failed before judging) is missing, and the job is no pair. `server`: the head tree's server
 * fingerprint (scripts/server-fingerprint.mjs --print, the job's `PROBE-FINGERPRINT` line), null when it printed none.
 */
export function probePair(logText) {
  const out = {}; let tree = null, server = null;
  for (const line of logText.split("\n")) {
    const print = /(?:^|Z )PROBE-FINGERPRINT ([0-9a-f]{64})\s*$/.exec(line);
    if (print) { server ??= print[1]; continue; }
    const m = /PROBE-TREE (base|head)\b/.exec(line);
    if (m) { tree = m[1]; continue; }
    if (!tree || out[tree]) continue;
    const [r] = scaleDiagReadings(line);
    if (r) out[tree] = r;
  }
  return out.base && out.head ? { base: out.base, head: out.head, server } : null;
}
const round1 = x => Math.round(x * 10) / 10;
const mean = xs => xs.reduce((a, x) => a + x, 0) / xs.length;
/** One leg over the judged pairs: the mean step, its one-sided 95 % bounds, and whether it is a step up or down at `z`. */
function probeLeg(steps, sdMb, limitMb, z) {
  const step = mean(steps), se = sdMb / Math.sqrt(steps.length);
  return {
    stepMb: round1(step), lowMb: round1(step - Z95 * se), highMb: round1(step + Z95 * se), limitMb,
    up: step > limitMb && step - z * se > 0, down: step < -limitMb && step + z * se < 0, ruledOut: step + Z95 * se < PROBE_CLEAR_STEP_MB,
  };
}
/**
 * The probe's verdict over its pairs, oldest first (nulls: jobs without one). It judges two legs, head - base:
 *   floor: the RSS a forced full collection leaves (forcedFloor), against DRIFT_LIMIT_MB;
 *   peak: the judged cold-start peak, against PEAK_DRIFT_LIMIT_MB.
 * and answers one of:
 *   confirmed: a leg's mean is over its limit AND surely above zero (PROBE_LOOK_Z);
 *   lower: no leg can hide a PROBE_CLEAR_STEP_MB step up, and one is surely down, past its limit;
 *   cleared: a step up of PROBE_CLEAR_STEP_MB is ruled out on both legs (their 95 % upper bounds are under it);
 *   inconclusive: it can't tell. Never cleared: more pairs decide, up to PROBE_MAX_PAIRS.
 * Looks come only at whole rounds: `pairs` is the largest multiple of PROBE_PAIRS at hand, taken oldest first, and the
 * rest (`read` counts them too) wait for the next look, so pairs pooled from other probes never buy an extra one.
 *
 * What the idle median no longer decides here (2026-12-23): V8 runs a full collection of its own about 40 s into the
 * idle phase in some runs, on its own timing; scale-check then restarts its window 150 s later, on a refilled heap. On
 * one tree such late readings are ~10 MB higher than early ones (242.5 against 232.9, 133 readings), about half are
 * late, and the runner doesn't decide which, so half the pairs compared a late reading with an early one. The median of
 * four such pairs confirmed a step on unchanged code in a quarter of probes (it stopped v2.10.1). The forced floor reads
 * both trees in one state. `idleStepMb` and `idleLate` are printed, not judged.
 * So growth that a full collection frees (more garbage, nothing retained) shows here only if the peak moves. What still
 * reads idle: test:scale's own idle budget (REALISTIC_IDLE_BUDGET_MB, 250) on every PR and main run, and, only for a run
 * over that budget, the same-runner round's PAIRED_IDLE_LIMIT_MB. scale-drift, which starts this probe, reads the forced
 * floor too (drift-reads-the-forced-floor). Such growth can therefore reach the 250 budget before any gate fails.
 */
export function probeVerdict(pairs, { peakLimitMb = PEAK_DRIFT_LIMIT_MB, floorLimitMb = DRIFT_LIMIT_MB } = {}) {
  const got = pairs.filter(p => p && [p.base, p.head].every(r => typeof r.peakMb === "number" && typeof r.forcedFloorMb === "number"));
  const looks = Math.floor(got.length / PROBE_PAIRS); const judged = got.slice(0, looks * PROBE_PAIRS);
  const idle = got.map(p => p.head.idleMb - p.base.idleMb);
  const out = {
    pairs: judged.length, read: got.length, floor: null, peak: null,
    idleStepMb: idle.length ? round1(median(idle)) : null,
    floorAges: { base: ageRange(got.map(p => p.base)), head: ageRange(got.map(p => p.head)) },
    idleLate: { base: got.filter(p => p.base.waitS > 0).length, head: got.filter(p => p.head.waitS > 0).length },
  };
  if (!looks) return { state: "inconclusive", ...out };
  const z = PROBE_LOOK_Z[Math.min(looks, PROBE_LOOK_Z.length) - 1];
  const floor = probeLeg(judged.map(p => p.head.forcedFloorMb - p.base.forcedFloorMb), PROBE_FLOOR_SD_MB, floorLimitMb, z);
  const peak = probeLeg(judged.map(p => p.head.peakMb - p.base.peakMb), PROBE_PEAK_SD_MB, peakLimitMb, z);
  const legs = [floor, peak];
  const state = legs.some(l => l.up) ? "confirmed" : !legs.every(l => l.ruledOut) ? "inconclusive" : legs.some(l => l.down) ? "lower" : "cleared";
  return { state, ...out, floor, peak };
}
/** The youngest and oldest worker age (s) the floors were read at; null when a reading doesn't say. */
function ageRange(readings) {
  const ages = readings.map(r => r.floorAgeS);
  return ages.length && ages.every(a => typeof a === "number") ? [Math.min(...ages), Math.max(...ages)] : null;
}
const ageLine = a => (a ? `${a[0]}-${a[1]} s` : "unknown");
const legLine = (name, l) => `${name} ${fmt(l.stepMb)} (${signedMb(l.lowMb)} to ${fmt(l.highMb)}, limit ${l.limitMb})`;
const signedMb = x => `${x >= 0 ? "+" : ""}${x}`;
/** The verdict's numbers in one line: both judged legs, the pairs, and the idle median beside them (not judged). */
export function probeNumbers(v) {
  const extra = v.read > v.pairs ? ` (${v.read - v.pairs} more read, judged with the next round)` : "";
  if (!v.floor) return `${v.read} pairs read so far, too few to judge (a look needs ${PROBE_PAIRS})`;
  return `${legLine("memory after a forced collection", v.floor)}, ${legLine("peak", v.peak)} over ${v.pairs} pairs${extra}; not judged: idle ${fmt(v.idleStepMb)}, read late in ${v.idleLate.base} base and ${v.idleLate.head} head runs of ${v.read}${v.floorAges.base || v.floorAges.head ? `; forced collection at worker age ${ageLine(v.floorAges.base)} (base), ${ageLine(v.floorAges.head)} (head)` : ""}`;
}
/**
 * pool-only-the-same-server (invariant 1259): which pairs of other probes count beside `own` (one commit's). Only pairs
 * against the same base commit whose head printed the same server fingerprint as this commit's own pairs did: the bytes the
 * worker runs, never a commit message or a guess. All of them, whatever they read, oldest first. Own pairs that printed
 * none, or more than one, pool nothing: one commit is only ever proven the same as itself.
 * Two ways of reading never mix (a-probe-reads-both-trees-at-one-age): another probe's pair counts only when both its
 * floors were read at age, and once one own pair was, the commit's own younger ones don't count either.
 */
export function pooledPairs(own, others) {
  const prints = new Set(own.map(o => o.pair?.server ?? null));
  const [server] = prints; const proven = prints.size === 1 && !!server;
  const aged = own.some(o => o.pair && readAtAge(o.pair));
  const all = [...own.filter(o => o.pair && (!aged || readAtAge(o.pair))), ...(proven && aged ? others.filter(o => o.pair && o.pair.server === server && readAtAge(o.pair)) : [])];
  return all.sort((a, b) => a.at - b.at || a.id - b.id).map(o => o.pair);
}
/** The kind of version a release check is for: only an `-beta.N` is a beta; an rc, a stable or no version waits. */
export const releaseKind = version => (/-beta\.\d+$/.test(version ?? "") ? "beta" : "stable");
/**
 * drift-is-judged-by-its-probe: the one verdict on a probe of main against SCALE_PROBE_BASE, read by both the
 * judge (scale-drift-judge.yml, scale-probe.mjs --judge) and a release (releaseDriftDecision), so the two
 * never disagree. `allow`: a release of `kind` may go ahead. `alert`: the drift alert issue opens or updates ("up": main
 * stepped up, fix it; "down": re-derive the budget; "undecided": PROBE_MAX_PAIRS pairs and it still can't tell).
 *   cleared: cross-runner level, not a step: allow, no alert.
 *   lower: a confirmed step down: allow (an improvement never blocks a release), alert "down".
 *   confirmed: a confirmed step up: refuse, alert "up".
 *   undecided: it can't tell, and says so in those words, never cleared. A beta goes on (the rounds keep running, and a
 *     step they confirm later still opens the alert). An rc or a stable is refused while pairs are still to come; at
 *     PROBE_MAX_PAIRS it goes on, with the numbers in its log and on the alert (the ruling of 2026-12-23).
 *   unconfirmed: no verdict at all: refuse, whatever the kind. Its line leads with why (`probe.why`: never started,
 *     cancelled or could not be read) and says that no step is confirmed, so nobody reads it as a real one.
 * `probe.next`: what was started or still runs, in words (which run, how many pairs, about how long). `probe.byHand`:
 * no round is left and the pairs are still short, so a rerun reads the same pairs: the command that adds some.
 */
export function driftJudgement(probe, { kind = "stable" } = {}) {
  if (probe.state === "unavailable") return { state: "unconfirmed", allow: false, alert: null, line: `${probe.why ?? "the probe never started"}, so nothing was judged (no step is confirmed)` };
  const steps = probeNumbers(probe);
  if (probe.state === "cleared") return { state: "cleared", allow: true, alert: null, line: `cross-runner level, not a step: the paired probe rules out +${PROBE_CLEAR_STEP_MB} MB on main against ${SCALE_PROBE_BASE}: ${steps}` };
  if (probe.state === "lower") return { state: "lower", allow: true, alert: "down", line: `the paired probe confirms main stepped down from ${SCALE_PROBE_BASE}: ${steps}. Re-derive the budget from readings after the step.` };
  if (probe.state === "confirmed") return { state: "confirmed", allow: false, alert: "up", line: `the paired probe confirms main stepped up from ${SCALE_PROBE_BASE}: ${steps}. Find what grew and fix it.` };
  const final = probe.pairs >= PROBE_MAX_PAIRS;
  const next = final ? `${PROBE_MAX_PAIRS} pairs are the most a probe takes` : probe.next ?? "No more pairs were started";
  return { state: "undecided", allow: kind === "beta" || final, alert: final ? "undecided" : null, line: `${final ? "can't tell" : "can't tell yet"} if main stepped up from ${SCALE_PROBE_BASE} (not cleared): ${steps}. ${next}.` };
}
/**
 * What a release does with main's scale-drift and, when it saw a step, the probe. `drift`: the newest finished
 * scale-drift's conclusion on main ("success", "failure", or null for none). `step`: that commit's scale-drift saw a
 * step and its scale-drift-probe job ran (scale-drift itself stays green then, drift-is-judged-by-its-probe). `probe`:
 * probeVerdict's result, or { state: "unavailable", why } when none could be had. `kind`: releaseKind's. A step, or a red
 * scale-drift, is decided by driftJudgement, the judge's own verdict; a release that goes on without a cleared probe says
 * so in its line. The stated override stays SKIP_DRIFT_OK.
 */
export function releaseDriftDecision({ drift, step = false, probe, kind = "stable" }) {
  if (drift !== "failure" && !step) return { allow: true, line: `scale-drift on main: ${drift ?? "no finished run"}` };
  const what = step ? "scale-drift saw a step on main" : "scale-drift is red on main";
  if (!probe) return { allow: false, probe: true, line: `${what}: suspect until a same-runner paired probe confirms it` };
  const j = driftJudgement(probe, { kind });
  if (j.state === "cleared") return { allow: true, line: `${what}, and it is ${j.line}` };
  if (j.state === "lower") return { allow: true, line: `${what}: ${j.line}` };
  if (j.state === "confirmed") return { allow: false, line: `refused: ${j.line}` };
  if (j.state === "undecided" && j.allow) return { allow: true, line: `going on WITHOUT a cleared probe (${kind === "beta" ? "a beta stops only at a confirmed step" : `${PROBE_MAX_PAIRS} pairs read`}): ${what}, and the probe ${j.line}` };
  if (j.state === "undecided" && probe.byHand) return { allow: false, line: `refused: ${what}, and the probe ${j.line} Releasing again reads the same pairs and stops here again. Start ${PROBE_PAIRS} more by hand first (${probe.byHand}, about ${PROBE_ROUND_MIN} min once it runs), or release anyway with SKIP_DRIFT_OK="<why>".` };
  if (j.state === "undecided" && !probe.read) return { allow: false, line: `refused for now: the probe has read no pair yet, so nothing was judged (no step is confirmed). ${probe.next ?? "No pairs were started"}. A probe has to read it because ${what}. Rerun the release when it's done, or release anyway with SKIP_DRIFT_OK="<why>".` };
  if (j.state === "undecided") return { allow: false, line: `refused for now: ${what}, and the probe ${j.line} Rerun the release when it's done (the rerun reads every pair), or release anyway with SKIP_DRIFT_OK="<why>".` };
  return { allow: false, line: `refused: ${j.line}. A probe has to read it because ${what}. ${probe.byHand ? `Start ${PROBE_PAIRS} pairs by hand first (${probe.byHand}, about ${PROBE_ROUND_MIN} min once it runs)` : "Rerun"}, or release anyway with SKIP_DRIFT_OK="<why>".` };
}
const fmt = x => (x === null || x === undefined ? "-" : `${x >= 0 ? "+" : ""}${x} MB`);
/**
 * over-budget-is-paired (invariant 919): a run over the idle or the peak budget is judged once more on its own runner
 * before it fails. Under the young-generation cap (CI_YOUNG_CAP_MB) one runner reads a tree within a few MB, but runners
 * differ by more (2026-12-16: same-runner SD 2.4 MB idle against 3.2 across runners), so budgets tight enough to catch a
 * +10 MB step (p50 + 2 SD) leave about one run in thirty over on runner level alone. For those runs only, the job checks
 * out the PR's base (the merge ref's first parent), builds it, and reads both trees on this runner, base, head, base,
 * head, all fresh (pairOrder: verify's own reading is left out), so it has PAIRS base/head pairs. Only a leg that
 * was over is judged, and only once (no retries): over when the mean head - base step is over its PAIRED_*_LIMIT_MB,
 * or when the round couldn't read PAIRS pairs (an over-budget reading never passes unconfirmed).
 *
 * The limits, from same-runner readings of one tree (tests/fixtures/ci-capped-runs.txt: 3 plain runs per job, 12 jobs,
 * 3 probes): the pooled within-runner SD (CI_SAME_RUNNER_*_SD_MB). The mean of PAIRS head - base differences has that SD,
 * so a limit PAIR_SDS of them over zero passes a tree that only reads its runner. Creep under the limits, PR after PR,
 * is scale-drift's: main's readings against the absolute CI_IDLE_P50_MB and CI_PEAK_P50_MB, never a PR's base.
 */
export const PAIRS = 2;
export const PAIR_SDS = 3;
// 2026-12-16 later, 761939803's fixture: idle 2.31, peak 1.43 (limits 6.9 and 4.3; 0ee65638's read 2.37 and 2.56).
// 2026-12-17, peak re-derived from real same-runner reads (tests/fixtures/ci-round-peaks.txt): the round's peak is each
// read's cold-start mean (roundPeakMb), whose same-runner SD is 2.56 over CI's own rounds (2.73) and the planted plain
// reads (2.49), df 28. The 1.43 came from runs whose cold starts read in one group; main's now read in two
// (round-peak-is-the-cold-start-mean), and the median of five then had a same-runner SD of 3.66: 4.3 failed about one
// over-budget round in eight on a tree that changed nothing (#965 twice, #1010).
// 2026-12-17 later (start-up-collects-before-the-first-tick): the two groups were V8's start-up marking landing or not;
// with one collection before the first tick every start takes one path, and the same-runner SD of the cold-start mean
// is 2.02 (df 24, the fixture's fix-* rows: #1022's tree, 8 probe runners and 2 planted ones), limit 6.1.
//   Idle is not that cause: its same-runner SD reads 4.63 (df 24) on the same reads with the fix as without it, against
//   the 2.31 here. Not widened.
// 2026-12-21, idle's cause (idle-floor-after-a-full-gc, above): the idle median samples a sawtooth. V8's memory reducer
//   drops the heap 18-20 MB and it regrows over 2-3 minutes to 233-248; settleDrops restarts the window on that drop,
//   so a reading lands early on the regrowth (first window, ~285 s after the settle: 227-237, n 11) or late (after a
//   restart: 239-251, n 12; one read 251 on unchanged main). Same-tree probes of main (scale-probe runs 50694339487,
//   50694342253, 50716300757; 12 jobs, 24 reads) put only 2 same-runner pairs at one phase (deltas 6 and 0). Held at
//   2.31: the fix is a measure that doesn't depend on the phase (the floor, reported beside the median), not a wider SD.
export const CI_SAME_RUNNER_IDLE_SD_MB = 2.31;
export const CI_SAME_RUNNER_PEAK_SD_MB = 2.02;
export const PAIRED_IDLE_LIMIT_MB = Math.round(PAIR_SDS * CI_SAME_RUNNER_IDLE_SD_MB * 10) / 10;
export const PAIRED_PEAK_LIMIT_MB = Math.round(PAIR_SDS * CI_SAME_RUNNER_PEAK_SD_MB * 10) / 10;
/**
 * pairs-that-disagree-read-more (2026-12-17, #965 job 154155207775, #1010 job 154206874973): the round's two peak pairs
 * read +11 and +0, and +11 and +1, and their means failed wording-only PRs on one pair. The first PAIRS pairs decide alone
 * only when they are clear: the round reads more pairs, up to SPLIT_PAIRS in all, when they split (further apart than
 * PAIR_SPLIT_*_MB: PAIR_SDS SDs of a difference of two pair differences, 2 × CI_SAME_RUNNER_*_SD_MB) or when their mean
 * sits within CLOSE_SDS of its SDs under the limit (close). With more pairs the
 * limit shrinks with the mean's SD (limit × √(PAIRS / n)), and the round fails when their mean or their median is over
 * it: one wild read never decides, the pairs never have to agree, and a step on only half the runs still fails. The extra
 * pairs cost four more test:scale reads (~12.5 min each on #965's runner), paid only by a round that needs them.
 */
export const SPLIT_PAIRS = 4;
/**
 * How far under the limit two pairs still read more: CLOSE_SDS SDs of their mean (2.6 MB of peak, 2.3 of idle). Two
 * keeps a step on half the runs failing (+12 MB of peak on two of four pairs reads a two-pair mean of about 4.5); a
 * +10 MB step passes on two pairs about one round in 500. Noise reads more about one over-budget round in six.
 */
export const CLOSE_SDS = 2;
export const PAIR_SPLIT_IDLE_MB = Math.round(PAIR_SDS * 2 * CI_SAME_RUNNER_IDLE_SD_MB * 10) / 10;
export const PAIR_SPLIT_PEAK_MB = Math.round(PAIR_SDS * 2 * CI_SAME_RUNNER_PEAK_SD_MB * 10) / 10;
/**
 * The order the round reads the trees in: base, head, base, head, every one read fresh on this runner. Verify's own head
 * reading started the round because it was over budget, so it was picked for reading high; kept in the mean it would
 * bias the step toward a failure (#929's planted run: a plain run read 233 against 231 and its job's other plain run
 * 224, 9 MB apart on one tree). It is never one of the pairs, whatever its phase.
 */
export function pairOrder() {
  return ["base", "head", "base", "head"];
}
/** The readings the round judges, given verify's over-budget reading (`first`) and the round's reads: only the reads (pairOrder says why). */
export function roundReadings(first, reads) {
  return [...reads];
}
/**
 * One leg's paired verdict over the round's readings in the order they ran ({ tree, idleMb, peakMb, inPhase }).
 * Pairs are consecutive head/base readings; for idle, an out-of-phase reading is dropped before pairing (a settle moves
 * it ~40 MB). Fewer than PAIRS pairs: incomplete. While the round has read fewer than 2 × SPLIT_PAIRS times, an
 * incomplete leg sets `more` and the round reads another base/head batch, as a split one does (incomplete-reads-more);
 * only a round out of reads stays incomplete, which fails. The first PAIRS pairs judge by their mean, unless they
 * split (further apart than PAIR_SPLIT_*_MB, pairs-that-disagree-read-more): then the median of up to SPLIT_PAIRS pairs
 * judges, or, before the round has read more, the mean stands with `more` set (the round reads more pairs and judges
 * again; a round that can't read more keeps the mean, as before).
 */
export function pairedVerdict(readings, { leg, limitMb = leg === "peak" ? PAIRED_PEAK_LIMIT_MB : PAIRED_IDLE_LIMIT_MB, splitMb = leg === "peak" ? PAIR_SPLIT_PEAK_MB : PAIR_SPLIT_IDLE_MB, pairs: want = PAIRS }) {
  // The peak leg compares each read's cold-start mean (roundPeakMb, round-peak-is-the-cold-start-mean) when it has one.
  const value = r => (leg === "peak" ? r.roundPeakMb ?? r.peakMb : r.idleMb);
  const pairs = []; let open = null;
  for (const r of readings) {
    if ((leg === "idle" && r.inPhase === false) || typeof value(r) !== "number") { open = null; continue; }
    if (open && open.tree !== r.tree) { pairs.push(open.tree === "head" ? { head: value(open), base: value(r) } : { head: value(r), base: value(open) }); open = null; }
    else open = r;
  }
  const all = pairs.map(p => p.head - p.base);
  const firstDiffs = all.slice(0, want);
  if (firstDiffs.length < want) {
    // incomplete-reads-more (2026-12-18): one base read out of phase left a round 1 pair of 2 and failed the PR on its
    // own over-budget reading, though both pairs it could read put the head under its base. Read more first.
    const more = readings.length < 2 * SPLIT_PAIRS;
    return { leg, state: "incomplete", pairs: firstDiffs.length, diffsMb: firstDiffs, stepMb: null, meanMb: null, limitMb, over: true, split: false, more, reason: more ? "incomplete" : null, by: null, spreadMb: null, splitMb };
  }
  const avg = xs => Math.round(xs.reduce((n, d) => n + d, 0) / xs.length * 10) / 10;
  const spreadMb = Math.max(...firstDiffs) - Math.min(...firstDiffs);
  const firstMean = avg(firstDiffs);
  const split = spreadMb > splitMb;
  // Close: within CLOSE_SDS SDs of the two-pair mean (limit / PAIR_SDS each) under the limit.
  const close = !split && firstMean <= limitMb && firstMean > limitMb - CLOSE_SDS * limitMb / PAIR_SDS;
  const reason = split ? "split" : close ? "close" : null;
  if (reason && all.length > want) {
    const judged = all.slice(0, SPLIT_PAIRS);
    const nLimitMb = Math.round(limitMb * Math.sqrt(want / judged.length) * 10) / 10;
    const meanMb = avg(judged); const stepMb = Math.round(median(judged) * 10) / 10;
    // The median alone would pass a step on only half the runs whenever the runner's noise splits the middle two pairs
    // (fixture job 153374316064: +12 on two of four pairs read 18, -1, 7, 0, median 3.5, mean 6); the mean of the pairs,
    // where one wild pair counts a quarter, keeps it failing. Either over the limit is a step, but the mean only with a
    // second pair over the limit too: one wild read sits in one pair, and a 22 MB pair alone carries a mean of four over
    // 5.4 (#1013 review), so one pair never decides.
    const pairsOver = judged.filter(d => d > nLimitMb).length;
    const over = stepMb > nLimitMb || (meanMb > nLimitMb && pairsOver >= 2);
    return { leg, state: over ? "step" : "noise", pairs: judged.length, diffsMb: judged, stepMb, meanMb, limitMb: nLimitMb, over, split, more: false, reason, by: "median", spreadMb, splitMb };
  }
  const over = firstMean > limitMb;
  return { leg, state: over ? "step" : "noise", pairs: firstDiffs.length, diffsMb: firstDiffs, stepMb: firstMean, meanMb: firstMean, limitMb, over, split, more: !!reason, reason, by: "mean", spreadMb, splitMb };
}
/**
 * planted-steps-are-caught (scripts/scale-planted.mjs, .github/workflows/scale-planted.yml): each job reads test:scale on
 * one runner the way verify would, plain and with PLANTED_MB held by every plugin process (scale-check --retain-mb),
 * then runs the same-runner round as CI does (pairOrder: base, head, base, head, all fresh) for +ROUND_MB against plain
 * and for plain against plain. A reading is caught on a leg when it is over that leg's budget AND the round confirms the
 * step (pairedVerdict over the job's round reads); plain caught is a false alarm. A size the job ran no round for (+15,
 * +20) is judged by the stand-in, its step over the job's verify-style plain reading. Rerun it whenever a budget is
 * re-derived; the PR that moves a budget carries its table.
 *   2026-12-16 (#929 review): the table judged every size by that stand-in, which reuses the over-budget reading itself,
 * the bias the round no longer has; +10 and plain now go through the round itself.
 */
export const PLANTED_MB = Object.freeze([10, 15, 20]);
/** The planted size the job runs the full round for (plain runs it too). */
export const ROUND_MB = 10;
/**
 * One planted job's log as its runs: the scale-diag reading after each `PLANTED-RUN <mb>` marker (a verify-style
 * reading, 0 = plain; role "verify") or `PLANTED-ROUND <base|head> <mb>` marker (a round read; role "base" or "head").
 */
export function plantedRuns(logText) {
  const out = []; let at = null;
  for (const line of logText.split("\n")) {
    const v = /PLANTED-RUN (\d+)\s*$/.exec(line);
    if (v) { at = { mb: Number(v[1]), role: "verify" }; continue; }
    const r = /PLANTED-ROUND (base|head) (\d+)\s*$/.exec(line);
    if (r) { at = { mb: Number(r[2]), role: r[1] }; continue; }
    if (at === null) continue;
    const [d] = scaleDiagReadings(line);
    if (d) { out.push({ ...at, ...d }); at = null; }
  }
  return out;
}
/**
 * The catch rates over every planted job's runs: per size (0 = plain, whose catches are false alarms) and leg, the share
 * of verify-style readings over budget, the share whose step is confirmed, and both. A size the job ran its round for
 * (ROUND_MB and plain) is confirmed only by that round's verdict being a step (`by: "round"`); a round that couldn't read
 * its pairs (missing or out-of-phase reads), or that asked for more pairs than the job reads (`more`), is counted as
 * `unavailable`, never as confirmed and never judged by the
 * stand-in, because the stand-in reuses the verify reading the round exists to leave out. Other sizes, and jobs from
 * before the round (no round reads at all), are judged by the stand-in (`by: "plain runs"`).
 */
export function plantedTable(jobs, { idleBudgetMb, peakBudgetMb, idleLimitMb = PAIRED_IDLE_LIMIT_MB, peakLimitMb = PAIRED_PEAK_LIMIT_MB } = {}) {
  const rows = [];
  const role = r => r.role ?? "verify";
  for (const mb of [0, ...PLANTED_MB]) for (const [leg, key, budgetMb, limitMb] of [["idle", "idleMb", idleBudgetMb, idleLimitMb], ["peak", "peakMb", peakBudgetMb, peakLimitMb]]) {
    let runs = 0, over = 0, confirmed = 0, caught = 0, unavailable = 0; const by = new Set();
    for (const job of jobs) {
      const usable = r => typeof r[key] === "number" && !(leg === "idle" && r.inPhase === false);
      const ranRound = job.some(r => role(r) !== "verify");
      const roundSize = ranRound && (mb === 0 || mb === ROUND_MB);
      if (!ranRound && mb === 0) continue;
      const round = roundSize ? job.filter(r => role(r) === "base" || (role(r) === "head" && r.mb === mb)) : [];
      const verdict = roundSize ? pairedVerdict(round.map(r => ({ tree: r.role, idleMb: r.idleMb, peakMb: r.peakMb, roundPeakMb: r.roundPeakMb, inPhase: r.inPhase })), { leg, limitMb }) : null;
      const plain = job.filter(r => role(r) === "verify" && r.mb === 0 && usable(r)).map(r => r[key]);
      for (const r of job.filter(r => role(r) === "verify" && r.mb === mb && usable(r))) {
        runs++;
        const isOver = r[key] > budgetMb;
        let isConfirmed;
        // A round that asked for more pairs (split or close) has no verdict yet: the planted job reads two pairs only, so
        // its provisional mean is counted as unavailable, never as a catch or a false alarm (#1013 review).
        if (verdict) { by.add("round"); if (verdict.state === "incomplete" || verdict.more) { unavailable++; isConfirmed = false; } else isConfirmed = verdict.state === "step"; }
        else { const step = plain.length ? r[key] - plain.reduce((n, x) => n + x, 0) / plain.length : null; isConfirmed = step !== null && step > limitMb; by.add("plain runs"); }
        if (isOver) over++; if (isConfirmed) confirmed++; if (isOver && isConfirmed) caught++;
      }
    }
    if (mb === 0 && runs === 0) continue;
    rows.push({ mb, leg, runs, unavailable, by: [...by].join(", ") || null, overRate: runs ? over / runs : null, confirmedRate: runs ? confirmed / runs : null, caughtRate: runs ? caught / runs : null });
  }
  return rows;
}
/**
 * over-budget-is-paired: which tree the same-runner round compares this commit with. Never the commit itself: a base
 * equal to the head reads ~0 and would pass an over-budget reading unconfirmed, so the round fails instead.
 *   pull_request: CI checks out the merge ref (main + the PR), whose first parent is main as the merge saw it.
 *   push (main, release/**): ci.yml's push runs are squash merges or cherry-picks, one parent each, where a merge base
 *   with origin/main is HEAD itself (2026-12-16 review of #919). The base is the branch's tip before this push
 *   (github.event.before) when it is an ancestor, so a push of several commits is judged whole; else, for a new
 *   release/** branch, the stable tag it was cut from (docs/releasing.md "Stable hotfix"), so every cherry-pick on it
 *   is judged; else HEAD^.
 *   anything else (a local run): the merge base with origin/main.
 */
export function pairedBase({ event, ref = "", head, parents = [], before = null, beforeIsAncestor = false, releaseTag = null, mergeBase = null }) {
  let base = null, from;
  if (event === "push") {
    if (before && !/^0+$/.test(before) && beforeIsAncestor) { base = before; from = "the branch's tip before this push"; }
    else if (/^refs\/heads\/release\//.test(ref) && releaseTag) { base = releaseTag; from = "the stable tag this release branch was cut from"; }
    else { base = parents[0] ?? null; from = "the previous commit on this branch (HEAD^)"; }
  } else if (parents.length > 1) { base = parents[0]; from = "the PR's base (the merge ref's first parent)"; }
  else { base = mergeBase; from = "the merge base with origin/main"; }
  if (!base || base === head) return { base: null, from, error: `Same-runner check: there is no base to compare with (${from} is ${base ? "this commit itself" : "missing"}), so the over-budget reading stands.` };
  return { base, from, error: null };
}
const signed = x => `${x >= 0 ? "+" : ""}${x} MB`;
/** What the check says, in plain words: the budget, the measured value and, after the round, the paired step. */
export function budgetLine({ leg, mb, budgetMb }) {
  const what = leg === "peak" ? "Worker peak memory (median of cold starts)" : "Worker idle memory (median of the idle window)";
  return `${what}: ${mb} MB, budget ${budgetMb} MB: ${mb > budgetMb ? `over by ${Math.round((mb - budgetMb) * 10) / 10} MB` : "within"}.`;
}
/**
 * a-base-that-does-not-build-is-judged-by-the-cap (invariant 1068): when the PR's base doesn't build, the round has no
 * base to pair with, so it reads the head alone and judges each leg by the median of those reads against the same
 * absolute budget (idle drops reads out of phase; the peak takes each read's cold-start mean). No reading never passes,
 * and neither does a head read that exited nonzero or by a signal (`exit` null): with no base to pair it with, its failure is the round's.
 */
export function headOnlyVerdict(reads, { leg, budgetMb }) {
  const value = r => (leg === "peak" ? r.roundPeakMb ?? r.peakMb : r.idleMb);
  const heads = reads.filter(r => r.tree === "head");
  // exit null: the read ended by a signal, a failure too; a reading with no exit at all (a test's) isn't one.
  const failedReads = heads.filter(r => r.exit === null || (typeof r.exit === "number" && r.exit !== 0)).length;
  const xs = heads.filter(r => !(leg === "idle" && r.inPhase === false) && typeof value(r) === "number").map(value);
  const medianMb = xs.length ? Math.round(median(xs) * 10) / 10 : null;
  return { leg, reads: xs.length, readingsMb: xs, medianMb, budgetMb, failedReads, over: failedReads > 0 || medianMb === null || medianMb > budgetMb };
}
/** The one line a round prints when it pairs against the nearest buildable ancestor of a base that doesn't build. */
export function ancestorLine(base, error, { commit, back }) {
  return `The base ${base.slice(0, 8)} does not build (${error}); paired against its nearest buildable ancestor ${commit.slice(0, 8)}, ${back} commit${back === 1 ? "" : "s"} back.`;
}
/** The one line a round over a base that doesn't build prints: why, and what the head was judged on. */
export function baseBrokenLine(error, verdicts, walked = 0) {
  const legs = verdicts.map(v => v.medianMb === null
    ? `${v.leg}: no reading, budget ${v.budgetMb} MB: over`
    : `${v.leg} ${v.medianMb} MB (${v.reads} reads), budget ${v.budgetMb} MB${v.failedReads ? `, but ${v.failedReads} head read${v.failedReads === 1 ? "" : "s"} failed` : ""}: ${v.over ? "over" : "within"}`);
  return `The base does not build (${error})${walked ? `, nor do its ${walked} nearest ancestors` : ""}; judged this commit by the median of its own reads against the absolute budget: ${legs.join("; ")}.`;
}
export function pairedLine(v) {
  const what = v.leg === "peak" ? "peak" : "idle";
  if (v.state === "incomplete") return v.more
    ? `Same-runner check (${what}): only ${v.pairs} of ${PAIRS} base/head pairs could be read so far (a reading out of phase or missing), so the round reads more pairs.`
    : `Same-runner check (${what}): only ${v.pairs} of ${PAIRS} base/head pairs could be read, so the over-budget ${what} reading stands.`;
  const why = v.reason === "split" ? `the first ${PAIRS} disagree by ${v.spreadMb} MB (same-runner noise allows ${v.splitMb})` : v.reason === "close" ? `the first ${PAIRS} read close under the limit` : "";
  const how = v.by === "median" ? `the median of ${v.pairs} pairs (mean ${signed(v.meanMb)}), read because ${why}` : v.more ? `${why}, so the round reads more pairs` : null;
  return `Same-runner check (${what}): this PR reads ${signed(v.stepMb)} against its base on this runner (pairs ${v.diffsMb.map(signed).join(", ")}${how ? `; ${how}` : ""}), limit ${v.limitMb} MB: ${v.over ? "a real step, the change grew memory" : "within, so the over-budget reading was this runner's level, not the change"}.`;
}
/**
 * test:scale's idle CPU budget (realistic seed), derived from CI's own distribution like the RSS budgets. It was a
 * typed-in 3 %. 2026-12-09: 608 CI readings of the idle window's CPU, 2026-12-04 00:25 to 12-09 01:46 UTC
 * (tests/fixtures/ci-idle-cpu.txt): every verify and publish run of main and PRs, every attempt. Median 2.0 %, SD 0.36,
 * flat by day (daily medians 1.8-2.0) and by runner (1.8-2.1): no creep. 3 % sat 2.8 SD over it, so the v2.7.4
 * publish failed on 3.2, the only reading over 3 of the 608. A settle inside the window is not the cause (runs with one:
 * mean 2.01 %, without: 1.92). SPREAD_SDS over the median: 3.44 %. What it catches (the fixture shifted): +1 point (half
 * again the idle work) fails 11 % of runs, +1.5 57 %, +2 (double) 94 %; 3 % caught +1 in half, bought by failing ~1 run
 * in 600 that changed nothing. A per-run CPU gate is coarse at either level: the readings follow main in CI's log.
 */
export const CI_CPU_P50_PCT = 2.0;
export const CI_CPU_SD_PCT = 0.36;
export const REALISTIC_CPU_BUDGET_PCT = CI_CPU_P50_PCT + SPREAD_SDS * CI_CPU_SD_PCT;
export const CPU_BUDGETS = { realistic: REALISTIC_CPU_BUDGET_PCT };
export function cpuBudgetPct(value) {
  if (value === undefined || value === null || value === "" || value === "0") return 0;
  if (Object.hasOwn(CPU_BUDGETS, value)) return CPU_BUDGETS[value];
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Unknown CPU budget "${value}": a percent or one of ${Object.keys(CPU_BUDGETS).join(", ")}`);
  return n;
}
/** A named budget for scale-check's --rss-budget: `realistic` (test:scale) or a number of MB. */
/** test:scale:live's peak budget (one uncapped cold start): see LIVE_IDLE_P50_MB's note. */
export const LIVE_PEAK_P50_MB = 355.5;
export const LIVE_PEAK_UPPER_SD_MB = 18.8;
export const LIVE_PEAK_BUDGET_MB = Math.round((LIVE_PEAK_P50_MB + PEAK_SPREAD_SDS * LIVE_PEAK_UPPER_SD_MB) * 10) / 10;
export const PEAK_BUDGETS = { realistic: REALISTIC_PEAK_BUDGET_MB, live: LIVE_PEAK_BUDGET_MB };
export function peakBudgetMb(value) {
  if (value === undefined || value === null || value === "" || value === "0") return 0;
  if (Object.hasOwn(PEAK_BUDGETS, value)) return PEAK_BUDGETS[value];
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Unknown peak budget "${value}": a number of MB or one of ${Object.keys(PEAK_BUDGETS).join(", ")}`);
  return n;
}

/**
 * The busy window (test:scale --busy <s>): live's load while agents work, before the idle window. 2026-11-13 live
 * (2.0.1-beta.4, 153-PR workspace): RSS stepped 315 → 405 MB while agents were busy and never came back, with an idle
 * check passing. Each awake agent ends BUSY_TURNS_PER_MIN turns a minute between them, each with BUSY_TURN_ITEMS
 * timeline items of BUSY_ITEM_BYTES (a real turn's tool output), so the worker's turn hooks, inbox mutations and tail
 * reads run at live's rate.
 */
export const BUSY_TURNS_PER_MIN = 20;
export const BUSY_TURN_ITEMS = 30;
export const BUSY_ITEM_BYTES = 8000;
/**
 * How far the busy window's RSS may climb, last fifth's median over first fifth's. Not derived yet: test:scale:live
 * reports it (--report-only-budgets busy). Measured 2026-11-13 on the harness: beta.4 39, main 51, the memory fix 28–42 MB.
 * The budget PR sets it to the final build's observed growth plus the run-to-run spread, named here.
 */
export const BUSY_GROWTH_BUDGET_MB = 25;
/** The busy verdict: growth across the window (medians of its first and last fifths, so one GC spike decides nothing). */
export function busyVerdict(samplesMb, budgetMb) {
  const n = Math.max(1, Math.floor(samplesMb.length / 5));
  const firstMb = Math.round(median(samplesMb.slice(0, n))); const lastMb = Math.round(median(samplesMb.slice(-n)));
  const growthMb = lastMb - firstMb; const peakMb = Math.round(samplesMb.length ? Math.max(...samplesMb) : 0);
  return { firstMb, lastMb, growthMb, peakMb, over: !!budgetMb && growthMb > budgetMb };
}

/**
 * Memory returns after a burst (memory-returns-after-a-burst, server/memory.ts): test:scale:live's --cycles end each
 * burst (agent turns, an open app's reads, PR and check updates, an ask) with a gap, and the last gap must come back
 * to where this run's worker stood before the bursts. Enforced even with --budgets-report-only: derived, not pending.
 *
 * Judged relative to the run's own baseline, never an absolute level (`burst-return-is-judged-against-the-run`): the
 * baseline is the worker's settled RSS before the first burst (the last settle `after` its heartbeat reports, the
 * HeapSettler's own floor), and the gap is read at its lower quartile (`floorMb`), the level it settles to: about a
 * third of a gap is the minute before the settle, so its median moved with when the settle landed. 74 CI runs of
 * scale-live (2026-11-23 to 27, every runner CPU): the last gap's median read
 * 219-271 MB on the same server code and failed a client-only PR at 270 against the old absolute 260; the floor over
 * the baseline read 26-58 MB (mean 37.7, sd 5.9). Harness 2026-11-16: 2.1.0-beta.2 without the settler held its gaps
 * at 320-369 MB over a ~190 MB settled floor, +130 or more. 2026-12-15 the after side became the settler's own floor
 * too (below).
 *
 * The baseline is always the run's own (`burst-return-has-a-baseline`): with no settle before the bursts it is the
 * settler's floor the heartbeat reports (`floorMb`: the lowest RSS since start-up's compaction, which is where the
 * settler measures growth from), and a run with neither fails as unmeasured, never against a fixed level. Until
 * 2026-12-18 such a run was judged against an absolute 260 MB at the gap's lower quartile: the settler settles only 48 MB
 * over its floor, so whether a settle landed before the bursts was chance, and #978 failed at 263 while its base, run
 * back to back on the same host, read gap medians of 265 and 276 (the PR's own 238 and 255).
 */
/**
 * The settler's floor after the bursts is judged against its floor before them (`burst-return-is-settle-to-settle`):
 * the lowest `after` of the settles from the last gap on (`burstSettleMb`) over the baseline settle's `after`, the same
 * measure on both sides. The gap's lower quartile (`floorMb`, still reported) is a sawtooth sample: after the gap's
 * settle the worker's quiet periodic work regrows RSS 60-90 MB within ~2 minutes until the next settle, so the quartile
 * moved with when the settle landed, against a baseline that is a post-compaction minimum. 2026-12-15: main read 31-79
 * MB floor over baseline (45 runs, 11-28 to 12-15) and #827 (docs and scripts only) failed at 81 against 75; the two
 * worst main runs read 8 and 22 MB settle to settle. Derived from CI_BURST_SETTLE (tests/fixtures/ci-burst-settle.txt,
 * main's scale-live runs 2026-11-28 to 12-15): its median plus BURST_SETTLE_SDS standard deviations, rounded up.
 * --leak-mb-per-min and memory kept after the bursts still fail.
 *
 * A last gap with no settle is judged at its trough (`burst-return-reads-a-return-without-a-settle`): the gap's lowest
 * sample over the baseline, against the same budget. Since 2026-12-18 the settler settles the first quiet minute after a
 * burst whenever RSS is 8 MB over its floor (`settle-after-a-burst`, server/memory.ts), so a gap without a settle is one
 * the burst left within 8 MB of the floor; one whose trough is over the budget means the settler missed that settle, and
 * fails as such, never as a reading of the burst's return (#978, run 50214581935: a 255 MB trough no collection touched). The settler runs only once RSS is 48 MB over its last settle
 * (server/memory.ts, HeapSettler.observe), and V8 sometimes gives a burst back on its own at the gap's start, before the
 * settler's quiet minute opens: 2026-12-16/17 three runs (main 49931034112 among them) dropped 473 -> 230 MB ~20 s into
 * the last gap and never again reached the trigger, so no settle was due and "no settle" failed a daemon whose memory
 * came back (troughs 13-16 MB over the baseline). A trough is RSS itself, never below what a compaction leaves, so it
 * can't hide memory kept: the 2.1.0-beta.2 bug (no settler, gaps 130+ MB over) and a leak still fail on it.
 */
export const CI_BURST_SETTLE_P50_MB = 13;
export const CI_BURST_SETTLE_SD_MB = 4.43;
export const BURST_SETTLE_SDS = 4;
export const BURST_RETURN_GROWTH_MB = Math.ceil(CI_BURST_SETTLE_P50_MB + BURST_SETTLE_SDS * CI_BURST_SETTLE_SD_MB);
const quantile = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.floor(p * (a.length - 1))] : 0; };
/**
 * The pre-burst baseline: the last settle's `after` before the first burst, or without one the settler's floor in the
 * last heartbeat beat before it (`floor`, heartbeat.json's `floorMb`); null with neither. Before is `pre` (scale-check
 * compares exact times; `s` is rounded to the second, so one under half a second before reads 0), else `s` < 0.
 */
export function burstBaselineMb(settles, beats = []) {
  const isPre = x => x.pre === true || x.s < 0;
  const last = xs => xs.length ? xs.sort((a, b) => a.s - b.s)[xs.length - 1] : null;
  const settle = last((settles ?? []).filter(x => isPre(x) && Number.isFinite(x.after)));
  if (settle) return settle.after;
  return last((beats ?? []).filter(x => isPre(x) && Number.isFinite(x.floor)))?.floor ?? null;
}
/**
 * The settler's floor after the bursts: the lowest `after` of the settles from the last gap's start on, or null with
 * none. On exact offsets (`ms`, `lastGapMs`) when both are there: a forced settle (the 10-minute fallback needs no quiet
 * minute) can land in a burst's last half second, which the rounded `s` would put in the gap.
 */
export function burstSettleMb(settles, lastGapS, lastGapMs) {
  const inGap = x => Number.isFinite(x.ms) && Number.isFinite(lastGapMs) ? x.ms >= lastGapMs : x.s >= lastGapS;
  const after = (settles ?? []).filter(x => inGap(x) && Number.isFinite(x.after)).map(x => x.after);
  return after.length ? Math.min(...after) : null;
}
/**
 * The burst-return verdict: each gap's median and the last gap's floor (its lower quartile) are reported. It judges
 * `settleMb` (the settler's floor after the last burst, burstSettleMb) over the baseline against `growthBudgetMb`; a
 * last gap with no settle (`noSettle`) is judged at its lowest sample (`troughMb`) instead (`returnFrom` says which).
 * Without a baseline it is over and `noBaseline` (burst-return-has-a-baseline): unmeasured is not a pass.
 */
export function burstReturnVerdict(gapsMb, opts = {}) {
  const { baselineMb = null, settleMb = null, growthBudgetMb = BURST_RETURN_GROWTH_MB } = opts;
  const medians = gapsMb.map(g => Math.round(median(g)));
  const last = gapsMb.length ? gapsMb[gapsMb.length - 1] : [];
  const lastMb = medians.length ? medians[medians.length - 1] : 0;
  const floorMb = Math.round(quantile(last, 0.25));
  const troughMb = last.length ? Math.round(Math.min(...last)) : null;
  const judged = last.length > 0 && !!growthBudgetMb;
  const noBaseline = judged && baselineMb === null;
  const noSettle = judged && !noBaseline && settleMb === null;
  const returnFrom = !judged || noBaseline ? null : noSettle ? "trough" : "settle";
  const afterMb = returnFrom === "settle" ? settleMb : returnFrom === "trough" ? troughMb : null;
  const returnMb = afterMb !== null ? Math.round(afterMb - baselineMb) : null;
  const over = judged && (noBaseline || returnMb > growthBudgetMb);
  return { gapMediansMb: medians, lastMb, floorMb, troughMb, baselineMb, settleMb, returnMb, returnFrom, noSettle, noBaseline, growthBudgetMb, over };
}

/** The idle verdict: the window's median against the budget. The peak is reported, never judged. */
export function idleVerdict(samplesMb, budgetMb) {
  const medianMb = Math.round(median(samplesMb)); const peakMb = Math.round(samplesMb.length ? Math.max(...samplesMb) : 0);
  return { medianMb, peakMb, over: !!budgetMb && medianMb > budgetMb };
}

// The send phase's schedule, from the worker's own constants (tests/scale-budget.test.ts checks these copies against
// shared/send-decision.ts and shared/poll.ts, which this plain-node script can't import).
/** SETTLE_MS: a new message waits this long before it goes out on its own. */
export const SEND_SETTLE_MS = 60_000;
/** POLL_IDLE_MS: the worker reads an open PR at least once in this long. */
export const PR_READ_MS = 60_000;
/** NO_PROGRESS_CAP: a condition goes out at most this many times unchanged, then caps. */
export const SEND_ROUNDS = 2;
/** The check waits this long after an acknowledgment for the PR read that decides a resend: two read intervals. */
export const ACK_READ_MS = 2 * PR_READ_MS;
/** Slack over the worst-case schedule, for a loaded CI box. */
export const SETTLE_MARGIN_MS = 60_000;
/** Consecutive quiet polls (5 s apart) that count as settled. */
export const QUIET_POLLS = 2;

/**
 * The longest the realistic seed's sends can take, from the worker loading the seed: each round waits for a read that
 * sees the condition (≤ ACK_READ_MS), then the settle window, then goes out and the fixture acknowledges it at once;
 * after the last round, one more read finds nothing new. 2 × (120 + 60) + 120 = 480 s, plus the margin: 540 s.
 * The old bound was a literal 300 s from install, the length of a normal send phase, so a run passed or failed on
 * whether its second quiet poll landed before 300 s (2026-11-13: 4 of 4 local runs ended at 301 s).
 */
export const settleBoundMs = ({ rounds = SEND_ROUNDS, readMs = ACK_READ_MS, settleMs = SEND_SETTLE_MS, marginMs = SETTLE_MARGIN_MS } = {}) =>
  rounds * (readMs + settleMs) + readMs + marginMs;

/**
 * Where the send phase stands, from the polls so far (`atMs` since the worker loaded the seed, `open` conditions):
 * settled after QUIET_POLLS quiet polls in a row inside the bound; expired once a poll lands past the bound unsettled.
 * `awaitOpen` (the-send-phase-ends-after-it-began): quiet counts only once a message was seen, for a seed that always
 * sends. 2026-12-19: two workers held by a busy machine did nothing for 437 s; the phase "settled" at 60 s on nothing
 * open, and the sends landed in the idle phase, read as 2.8 and 3 idle requests a minute against 0.9 in 24 other runs.
 */
export function settleState(polls, boundMs, { awaitOpen = false } = {}) {
  let quiet = 0; let begun = !awaitOpen;
  for (const p of polls) {
    if (p.atMs > boundMs) return { settled: false, expired: true };
    if (p.open) begun = true;
    quiet = p.open || !begun ? 0 : quiet + 1;
    if (quiet >= QUIET_POLLS) return { settled: true, expired: false, atMs: p.atMs };
  }
  return { settled: false, expired: false };
}

// The busy window's tail. 2026-11-14: CI's idle requests scattered 5.3–8.7 a minute run to run (timeline 1.3–4), not
// from a change but from how much of the busy window ended inside the 90 s idle window: turns still running, their
// turn-end reads (TurnTimeline.after) and the next tick's discovery rescan. The idle window now starts drained.
/** TICK_MS (shared/poll.ts): the engine's timer tick. tests/scale-budget.test.ts checks this copy. */
export const ENGINE_TICK_MS = 15_000;
/**
 * Drained: no awake agent running, the worker read no timeline for a whole tick plus this margin, and the directory
 * re-read the busy window's events made it due (`DIRTY_REFRESH_MS`, a minute after its last read) has happened: in a
 * 90 s idle window that one re-read (6 requests on the live-sized seed) is 4 requests a minute, there or not by chance.
 */
export const DRAIN_QUIET_MS = ENGINE_TICK_MS + 5_000;
/** The longest the check waits to drain (a dirty re-read is due within a minute); past it the idle window starts anyway and the report says so. */
export const DRAIN_BOUND_MS = 120_000;

/**
 * Where the drain stands, from polls since the phase before the idle window ended (`atMs`, `running` agents, `reads`:
 * the worker's cumulative timeline reads, `lists`: its cumulative directory re-reads, `relisted`: it has listed
 * workspaces since the phase ended, `clean`: the worker's heartbeat says its directory owes no re-read, unknown when the
 * heartbeat doesn't say): settled once nothing runs and neither `reads` nor `lists` has moved for `quietMs` (and, with
 * `awaitRelist`, the directory has re-read; with `awaitClean`, it owes none); expired past the bound.
 * The-idle-window-starts-with-a-clean-directory: a dirty re-read the governor deferred (paused ticks) is the send
 * phase's work, not idle polling, so it lands before the window; a periodic read (the backstop, the plugin list) is
 * owed by no one and still counts inside it.
 */
export function drainState(polls, { quietMs = DRAIN_QUIET_MS, boundMs = DRAIN_BOUND_MS, awaitRelist = true, awaitClean = true } = {}) {
  let since = 0;
  for (let i = 0; i < polls.length; i++) {
    const p = polls[i];
    if (p.running > 0 || (i > 0 && (p.reads !== polls[i - 1].reads || p.lists !== polls[i - 1].lists))) since = p.atMs;
    if (p.running === 0 && (!awaitRelist || p.relisted !== false) && (!awaitClean || p.clean !== false) && p.atMs - since >= quietMs) return { settled: true, expired: false, atMs: p.atMs };
    if (p.atMs > boundMs) return { settled: false, expired: true, atMs: p.atMs };
  }
  return { settled: false, expired: false };
}

/** DIRTY_REFRESH_MS (server/directory.ts): a dirty directory re-reads at most once a minute. tests/scale-budget.test.ts checks this copy. */
export const DIRTY_REFRESH_MS = 60_000;
/**
 * Plain test:scale's send phase ends when Follow-up's batches settle, not when the agents it sent to do: 2026-11-16
 * (#211, local) a late 7th send's turn, its turn-end reads and the directory re-read after them landed in the idle
 * window (5.3 requests a minute against 2). Nothing marks when that re-read is due, so the quiet span outlasts one: a
 * dirty directory re-reads within DIRTY_REFRESH_MS of its last read, on the next engine tick.
 */
export const SEND_DRAIN_QUIET_MS = DIRTY_REFRESH_MS + ENGINE_TICK_MS + 5_000;
/** The drain before the idle window: after a busy window, its known re-read plus a tick of quiet; after the send phase alone, a re-read's whole wait. */
export const drainPlan = ({ busyMs }) => busyMs > 0 ? { quietMs: DRAIN_QUIET_MS, awaitRelist: true, awaitClean: true } : { quietMs: SEND_DRAIN_QUIET_MS, awaitRelist: false, awaitClean: true };

/**
 * Every list pages (invariant pr-scale-lists-batch-not-throw): on the live-sized seed's big workspace (BIG_QUESTIONS
 * questions, BIG_BATCHES sent batches, BIG_PRS PRs) one read the panel makes stays under these bytes, however much
 * history it holds. follow.get carries live history plus the newest HISTORY_KEPT settled items of each kind
 * (shared/history.ts); follow.activity one PAGE.size page. Measured 2026-11-26 before paging: follow.get ~680 KB for
 * 175 questions and 400 batches. Enforced even with --budgets-report-only: a reply size isn't noise.
 */
// follow.agent-status is workspace_status: an agent tool's answer stays under TOOL_BUDGET (shared/paged.ts, 40,000).
export const PAGED_REPLY_BUDGET_BYTES = Object.freeze({ "follow.get": 400_000, "follow.activity": 60_000, "follow.agent-status": 40_000 });
export function pagedReplyVerdict(replies, budgets = PAGED_REPLY_BUDGET_BYTES) {
  const over = replies.filter(r => budgets[r.method] !== undefined && r.bytes > budgets[r.method]).map(r => `${r.method} ${r.label}: ${r.bytes} bytes, over ${budgets[r.method]}`);
  return { replies, over };
}

/**
 * Read stamps never count (invariant 140, read-stamps-never-count): while nothing a reader sees changes, the
 * workspaces feed sends an open client only read stamps, at most once per READS_PUSH_MS. Before the fix every GitHub
 * probe moved `observedAt` and the feed resent whole workspaces: 2026-11-27, live-sized seed, 342 KB every ~15 s and
 * 2 MB about once a minute (~3.4 MB a minute). A stamps-only push of the live-sized seed is ~40 KB (140 workspaces'
 * PRs), so the budget passes one a minute with room and fails at any whole-workspace churn. Enforced even with
 * --budgets-report-only: a byte count isn't noise. `events`: the feed's pushes in the idle window after its first
 * (full) answer, as { bytes, full }.
 */
export const FEED_IDLE_BUDGET_KB = 120;
/**
 * One answer of the client's follow.list poll (Paseo 0.15, no plugin subscriptions), as a feedIdleVerdict event: judged
 * on the entries it resends and the ids it removes; its stamps ride every poll by design, so they're counted apart.
 */
export function listPollEvent(out) {
  return { bytes: JSON.stringify([out?.workspaces ?? [], out?.removed ?? []]).length, readsBytes: JSON.stringify(out?.reads ?? {}).length, full: out?.full !== false };
}
/**
 * the-idle-client-opens-before-the-drain (invariant 1085): scale-check opens its idle client before the drain, so the
 * first (full) list and anything the drain pushes are answered before the idle window; the feed is judged on the
 * answers from the window's start (`at` >= `from`) only.
 */
export function idleWindowEvents(events, from) {
  return events.filter(e => e.at >= from);
}
/**
 * The idle feed's verdict (feedIdleVerdict) on the window's answers, plus `answered`: the client got a full answer at
 * all, before the window or in it (the first one now comes before it, the-idle-client-opens-before-the-drain).
 */
export function idleFeedVerdict(events, from, windowMs, budgetKb) {
  return { ...feedIdleVerdict(idleWindowEvents(events, from), windowMs, budgetKb), answered: events.some(e => e.full) };
}
/** `events`: every answer in the window, the first (full) one included; full answers count as answered, not as churn. */
export function feedIdleVerdict(events, windowMs, budgetKb = FEED_IDLE_BUDGET_KB) {
  const diffs = events.filter(e => !e.full);
  const kb = diffs.reduce((a, e) => a + e.bytes, 0) / 1024;
  const kbPerMin = Math.round(kb / Math.max(windowMs, 1) * 60_000 * 10) / 10;
  return { pushes: diffs.length, fullPushes: events.length - diffs.length, kbPerMin, maxPushKb: Math.round(Math.max(0, ...diffs.map(e => e.bytes)) / 1024), budgetKb, over: kbPerMin > budgetKb };
}
/**
 * pairs-that-disagree-read-more, stopped once settled (invariant 1038): a round reading more stops after its third pair
 * when the fourth can't change any leg's verdict. pairedVerdict only moves toward "over" as one more pair reads higher
 * (the median, the mean and the count of pairs over the limit all rise with it), so the verdict is the same for every
 * fourth pair when one read at -∞ and one at +∞ agree, and agree with the round that never forms it (judged on three).
 * Same verdict as reading all four, in every case, so neither the false-pass nor the false-fail rate moves; it only
 * saves two test:scale reads (~16 to 25 min) on the rounds it settles. Only after an exact pair boundary (every read
 * paired), so the stand-in pair is the fourth pair itself.
 * And a leg whose first PAIRS pairs are clear (no `reason`: they neither split nor read close under the limit) is settled
 * as it stands, within or over: pairedVerdict judges those two and never looks at a later one. An incomplete round
 * (incomplete-reads-more) gets there in the middle of its second batch (2026-12-28, run 52278025746: read 6 of 8).
 */
export function moreSettled(readings, legs) {
  const BIG = 1e6;
  const stand = x => [...readings, { tree: "base", idleMb: 0, peakMb: 0, roundPeakMb: 0, inPhase: true }, { tree: "head", idleMb: x, peakMb: x, roundPeakMb: x, inPhase: true }];
  return legs.every(leg => {
    const now = pairedVerdict(readings, { leg });
    if (now.state !== "incomplete" && !now.reason) return true;
    if (now.state === "incomplete" || now.more || now.pairs !== SPLIT_PAIRS - 1 || readings.length !== 2 * now.pairs) return false;
    return pairedVerdict(stand(-BIG), { leg }).over === now.over && pairedVerdict(stand(BIG), { leg }).over === now.over;
  });
}
