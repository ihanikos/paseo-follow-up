992. **Main's drift is judged by its probe, and a release reads the same verdict** (`drift-is-judged-by-its-probe`).
   CI's pool reads one tree ±5 MB apart by runner, so a step main's `scale-drift` sees (`scale-readings --drift
   --suspect`) never turns main red on its own: `scale-drift` warns and stays green, and its `scale-drift-probe` job
   (with the judge's `next-round`, the only jobs with `actions: write`) reuses this commit's paired probe, or one still running for an earlier commit of
   main (main's next push checks again), or starts one (`scale-probe.mjs --ensure`). A release (`--release-check`)
   takes only a probe of its exact head, and starts one if needed: no later push re-checks it. It fails only when it can't get a probe. A finished probe of an
   earlier commit is never reused: a step since it would pass unprobed. When a probe finishes,
   `.github/workflows/scale-drift-judge.yml` (`workflow_run` on Scale probe, the shared short runner slot, the only
   workflow besides the runner-headroom watch with `issues: write`) judges it with `driftJudgement`, the verdict
   `releaseDriftDecision` reads too, so the judge and a release never disagree:
   - cleared (cross-runner level): green;
   - confirmed step up: red, and the drift alert issue (label `scale-drift`) opens or updates;
   - confirmed step down: green, and the alert asks to re-derive the budget (a loose budget hides the next step up);
   - can't tell (a-probe-says-when-it-cant-tell): green with a warning in those words, never cleared; its `next-round` job
     starts more pairs, and the last round still undecided puts its numbers on the alert;
   - a cancelled probe: red and unconfirmed, no alert.
   A cleared probe closes an open alert only for a later commit of main than the one the alert names. Probes of
   another base or of a commit not on main are not judged. The judge never re-runs `scale-drift`. 2026-12-17: main's
   `scale-drift` went red on runner level alone (run 49946530245: judged peak 240 against 248, limit ±4); probe 49954926740 cleared it (peak +1.5,
   idle -2.5 over 4 pairs). Guarded by `tests/scale-drift-window.test.ts` (every probe outcome: judge and release
   agree; `--ensure` starts, reuses a running probe, never a finished older one, fails without one; `--judge` alerts,
   updates, closes only for a later commit, skips others' probes; `--release-check` never takes an earlier commit's probe; the jobs' permissions) and
   `tests/runner-headroom.test.ts` (the judge takes the short slot).
