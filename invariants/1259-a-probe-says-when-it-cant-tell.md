1259. **A scale probe says when it can't tell, and never calls that cleared** (`a-probe-says-when-it-cant-tell`).
   `probeVerdict` (`scripts/scale-budget.mjs`) judges two legs, head − base: the memory a forced full collection leaves
   (`forcedFloorMb`, limit `DRIFT_LIMIT_MB`) and the cold-start peak (`PEAK_DRIFT_LIMIT_MB`), each against the known noise
   of a pair (`PROBE_FLOOR_SD_MB`, `PROBE_PEAK_SD_MB`), never the spread of the few pairs at hand:
   - confirmed: a mean over its limit and surely above zero (`PROBE_LOOK_Z`, stricter early);
   - cleared: a step of `PROBE_CLEAR_STEP_MB` is ruled out on both legs;
   - lower: the same, and one leg is surely down past its limit;
   - otherwise it can't tell, and more pairs decide: `PROBE_ROUNDS` rounds of `PROBE_PAIRS`, the one constant that bounds
     the wait. Looks come at whole rounds only, pooled pairs included.

   **Pooling** (`pool-only-the-same-server`, `pooledPairs`): other probes' pairs count only against the same base commit
   and with the same server fingerprint in their logs (`PROBE-FINGERPRINT`, `scripts/server-fingerprint.mjs --print`),
   never by a commit message or a guess, and then all of them, whatever they read, cancelled runs' finished pairs too.

   **Rounds**: the judge's `next-round` job starts the next one only on can't tell, unless main has moved to other shipped
   code, a later commit is being read, or a round already runs. They wait in the two probe slots, behind a release's own.
   A lost pair can leave the rounds under `PROBE_MAX_PAIRS`: the commit then gets one top-up round (`PROBE_MAX_RUNS`).
   Still short after it, an rc or a stable is refused without "rerun" (that reads the same pairs) and told what helps:
   pairs started by hand (`--start --head <sha>`), or SKIP_DRIFT_OK.

   **Releases** (`driftJudgement`, ruled 2026-12-23; `--release-check --version`): a beta stops only at a confirmed step. An rc or a stable
   exits 3 and is rerun; at `PROBE_MAX_PAIRS` undecided it goes on, with the numbers in its log and on the drift alert.
   A step a later round confirms still opens the alert. A probe that gave no verdict refuses them all, and the
   line leads with the true cause (never started, cancelled, could not be read) and says no step is confirmed.

   The idle median is printed, not judged: on one tree a late idle reading is about 10 MB over an early one, and half are
   late, so growth that a full collection frees shows only if the peak moves. test:scale's 250 MB idle budget still reads
   it, and the same-runner round's 6.9 MB only for a run over that budget. 2026-12-23: probe 51218052546 confirmed an idle
   step of +6 on code that probe 51199086927 read lower, and stopped v2.10.1. Guarded by
   `tests/scale-probe-cant-tell.test.ts` (both replayed, a real step, one tree's readings, every release kind on every answer).
