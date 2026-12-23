# Testing

## Before every PR

| Command | What it runs |
| --- | --- |
| `npm run verify` | `typecheck`, `check:notes` (release-note fragments), `npm test` (every `tests/*.test.ts` through tsx), `button-visibility.test.mjs`, `test:scale`, `test:native`, `test:trust`. PR CI (`.github/workflows/ci.yml`) runs it with the Paseo pinned in `scripts/agent-pins.json`. |
| `npm run test:install` | `scripts/check-pinned-tree.mjs` (the packed tarball pins its runtime tree, runtime-deps-ship-a-pinned-tree), then `scripts/check-install.mjs` (packs the plugin and installs it into an isolated daemon with fixture providers: activation, recovery, ownership, hooks, tasks, Session Guard coordination, project defaults), then `scripts/check-job-tools.mjs` (an AI job on the pinned Claude Code and Codex is offered no tools) and `scripts/check-agent-tools.mjs` (a real claude agent on the pinned CLIs, its model calls answered by a local fake Anthropic API, must list every tool Follow-up attached as `mcp__paseo__<name>`; no credentials, about a minute), then `scripts/check-wait.mjs` ([wait.md](wait.md)), then `scripts/check-archived-lookup.mjs`, then `scripts/check-voice-install.mjs`. PR CI doesn't run it. The publish workflow runs it with the CLIs pinned in `scripts/agent-pins.json` and no model credentials. |
| `npm pack --dry-run` | Checks the package contents: runtime entries, generated sources, `server/wait-runner.sh`, screenshots, and no state, logs or credentials. Its `prepack` writes `npm-shrinkwrap.json` (`scripts/shrinkwrap.mjs`: the runtime tree from package-lock.json, nothing dev) and `index.client.ts` (`scripts/build-client.mjs`: the client bundled with Paseo's externals and block scoping lowered for the phone's Hermes, names minified and each external read once, invariant 299; translator notes cut from every text leaf, invariant 1027; text keys shortened to short ids, invariant 1092) and `postpack` removes it; `tests/hermes-sees-what-v8-sees.test.ts` checks that entry, `tests/client-bundle-size.test.ts` its compiled size (`CLIENT_BUDGET`), `tests/catch-up-phone.test.ts` walks Catch up's deck on the native stand-in. |

Write the failing test first. Bugs get a root cause, a failing test, a fix for the whole class, and an invariant,
not a patch for one instance.

## Unit tests (`tests/`)

- **Shared code.** Most logic is pure and lives in `shared/`, so tests target it directly.
- **Fixtures.** `tests/fixtures.ts` builds workspaces, PRs, snapshots and a clock.
- **A clean environment.** `npm test` preloads `tests/hermetic-env.mjs`, which clears the Follow-up and Paseo session
  variables (`FOLLOW_UP_*`, `PASEO_AGENT_ID`, `PASEO_HOME`…). A run from inside a live agent session then
  matches CI.
- **A run leaves the tree clean** (invariant 498). Tests write only under temp dirs: `tempDir(t, prefix)`, or
  `fileTempDir(prefix)` for a whole file's sync fixture builders (`tests/support/store-temp-dir.ts`), never `""` or a
  relative dir, which join to the checkout. CI fails when a run leaves anything changed or untracked.
- **A run leaves no temp dirs behind** (invariant 1065). Only `tests/support/store-temp-dir.ts` calls `mkdtemp` or
  `tmpdir()`: tests use `tempDir(t, prefix)`, `fileTempDir(prefix)` (removed when the test or file that made it ends) or
  `tempPath(...)` for a path nothing creates. `tests/store-temp-dir.test.ts` scans every file under `tests/`.
- **A run ends when its tests end.** `tests/hermetic-env.mjs` ends a test file that is still running 2 min after its
  last test (a view left mounted keeps its timers), failed, with a line saying why; `npm test` gives every test
  `--test-timeout=180000`. So a test that fails before its cleanup or never settles fails, it doesn't hang CI.
  (`--test-force-exit` cancels `markdown.test.ts`'s async tests, so it isn't used.) Unmount in a `finally`. A render
  test names the workspace view it means (Display `enable_workspace_view_beta`), never the default. Guarded by `tests/test-run-ends.test.ts`.
- **The client's bytes: a PR pays for its own growth** (invariant 1031). `tests/client-bundle-size.test.ts` builds the
  compiled client twice on a PR run, the PR's merge ref and its first parent (the base as it is now), with
  `scripts/client-size.mjs`, and fails only when the PR grows it more than `GROWTH_ALLOWANCE` (4 KB raw, 1.25 KB gzip).
  A PR that needs more adds its own file, `tests/client-growth/<change>.md` (`raw: <bytes>`, `gzip: <bytes>`, then why),
  so no two PRs edit the same line. Main's cap (`CLIENT_BUDGET`) is judged on a push to main or `release/**`, at
  publish, before a release tags (`npm run check:client-cap`, `scripts/check-client-cap.mjs`: exit 0 within, 1 over), and on a PR's merged tree: a PR whose merge with main is
  over the cap fails though its growth fits, unless it raises the cap itself (to at most main + `CAP_HEADROOM`). `CLIENT_SIZE_BASE=origin/main npm test`
  runs the PR check locally.
- **Dispatches run on the real clock** (`dispatches-run-on-the-real-clock`). The harness daemon's clock crawls (1 ms a
  real second); `screenshots.mjs --only new` runs each dispatch inside `realSpeed`, the clock at rate 1 from the click
  until the record settles, then crawling again. Under the crawl Paseo 0.15.4 took 3-6 real minutes per worktree and the
  agent waited for the next clock move, so every created and failure shot timed out (2026-12-01). Guarded by
  `tests/screenshots-real-clock.test.ts` (every `DISPATCH_WAIT` wait inside `realSpeed`; no "Started" wait the list's
  "Started from here" header satisfies).
- **Client tests render through one setup.** A test that renders a component imports `create`, `act` (and, as it
  needs them, `createElement`, `colors`, `theme`) from `tests/support/render.ts`, which registers the phone's native
  rules (`tests/support/native`) before any client module loads and turns act's environment on. Import it before the
  client modules the test loads with `await import(...)`.
- **A test file exits when its tests end** (`a-test-file-exits-when-its-tests-end`). Every test builds its
  QueryClient with `testQueryClient()` (`tests/support/query-client.ts`), which forces `gcTime: Infinity` on every
  query and mutation, over a call's own option. A plain client's gc timer (`useWorkspace` sets 30 minutes) held a
  file's process open after a late unsubscribe: an unmount outside `act` lands after `test.after` cleared the
  client. 2026-12-01: `source-line-says-something` and `disclosure-beside-itself` passed, then hung when run alone;
  the full suite hid the tail. TanStack Query 5.108.4 fixed that removed-entry race (upstream #12683,
  `89bb082`); cached queries and mutations still schedule timers, so the helper stays. Guarded by
  `tests/query-client-timers.test.ts` (the race, cached-entry timers, and a scan for `new QueryClient(` in tests).
- **Development dependency overrides.** React Native stays pinned to the app's version, 0.81.5. The glob override
  fixes GHSA-c6wh-w8c3-cv3g; test-exclude 8 uses glob's modern API, and chromium-edge-launcher 2 removes the old
  rimraf/glob chain. Scoped minimatch overrides keep both glob and test-exclude on the patched release.
  `tests/glob-override.test.ts` checks literal ignore paths, Babel coverage instrumentation, codegen and the
  debugger launcher's imports. These packages are development tools: the published plugin ships no node_modules,
  and its client bundle leaves React Native external for the host to supply; glob does not enter that bundle.
- **Tests that guard a whole class of bug:**
  - `tests/never-wake.test.ts` and `tests/daemon-load.test.ts`: no wake-ups, bounded reads.
  - `tests/status-invariants.test.ts`: every invariant in `shared/status-invariants.ts` holds over a grid and the
    bug fixtures.
  - `tests/agent-parity.test.ts`: every client RPC has a tool or an exemption.
  - `tests/put-in-box-is-a-draft.test.ts`: Put in chat or Copy records nothing; the question settles only when a sent
    message carries the pick, and an unrelated message leaves it open (invariant 292); `tests/put-in-chat.test.ts` drives a fake composer (empty draft,
    typing during focus, repeat press, focus refused falls back to Copy); `tests/brief-card.test.ts`: no "No ask
    stated" card beside a Needs-you item; `tests/answer-status.test.ts`: every delivery state times every surface (chat
    card, dialog, Needs you, Home row, Activity) reads the same, and "Answered" only once delivered.
  - `tests/idle-rpc.test.ts`: the real client stores, bundled with React Native stubbed, run ten simulated minutes against
    a fake host: at most one RPC a minute with `client.subscribe` (0.16), and still polling without it (0.15).
  - `tests/feeds.test.ts`: the worker's feeds read once per change, push only changes, and watch Smart Session only
    while subscribed.
  - `tests/feed-recovery.test.ts`: the same stores (`tests/client-stores.ts` bundles them and fakes the host) stay
    correct on their feeds: a push lands with no RPC, a worker restart makes them poll and resubscribe within 5 s of
    its return, a feed the worker refuses polls only that store, and a host that accepts each subscription and drops
    it at once costs no more reads than one that refuses.
  - `tests/rpc-ack.test.ts`: every client RPC replies within 500 ms with Paseo, the daemon and gh hanging
    (`tests/support/hanging-host.ts` runs the real `contribute()` in a temp home), or has an `EXEMPT` reason. An
    exemption is stale only when the method replies in time with no slow wait giving up meanwhile
    (`tests/support/ack-ratchet.ts`; `tests/ack-ratchet.test.ts` reproduces the shared-wait flake the clock alone misread).
    The black hole drains incoming bytes without answering so socket closure records a give-up; `tests/hanging-host.test.ts`
    reproduces a peer disconnect hidden by an unread handshake. Otherwise a connect timeout inside the 500 ms window
    can look like a fast reply locally while the same timeout just outside the window passes on CI.
  - `tests/rpc-cached.test.ts`: the polled reads (Needs you's list, usage, the Summary) answer from what the worker
    holds while their slow side hangs, and the slow-RPC log fires at the ack budget.
    `tests/answer-ack.test.ts` covers the answer paths: the reply resolves before a gated send completes, one send per answer, retries, resume after reload.
    Retry delays and attempt deadlines run on injected `Timers` (`server/delivery.ts`); these tests pass
    `tests/support/fake-timers.ts`, fire timers in order with `await timers.fire()` and settle with `idle()`, and never
    sleep: a test that waits on the wall clock for a retry fails under CI load (2026-11-11, beta.67's publish run).
    An invariant in `answer-ack.test.ts` rejects `setTimeout`/sleeps in both files. A stopped `Inbox` writes nothing.
  - `tests/docs.test.ts`: every RPC, tool and source file is documented, and the docs reference no missing paths
    or npm scripts.
  - `tests/mcp-usage.test.ts` and `tests/mcp.test.ts`: tool schemas, the tool count, and both transports.
  - `tests/native-tools.test.ts` and `tests/hook-native.test.ts`: native attach and the hook's tool names.

## Integration scripts (isolated daemons)

| Script | npm | What it checks |
| --- | --- | --- |
| `scripts/scale-check.mjs` | `test:scale`, `test:scale:live` | No dormant agent wakes at 140 workspaces; RSS (peak from worker start, not only idle), CPU and idle request budgets. `--realistic` seeds a live-shaped state (`scripts/scale-seed.ts`: three PRs with full snapshots, tasks, batches and questions per workspace, ~1.7 MB at 140), two agents per workspace and a fake GitHub with live-sized PR bodies (`scripts/scale-github.mjs`). `--json` reports the worker's RSS steps over 10 MB from its start, heap peaks and idle CPU. `test:scale:live` adds `--live-sized` (one 153-PR workspace and a live-shaped inbox), a 180 s `--busy` window, its own derived memory budgets (`--rss-budget live --idle-rss-budget live`: `LIVE_PEAK_BUDGET_MB`, `LIVE_IDLE_BUDGET_MB`, judged, live-scale-enforces-its-memory) and `--report-only-budgets busy,cpu,requests,drain` (those verdicts print as `[report]` lines; `--budgets-report-only` reports every budget, for the paired round's reads); `--json`'s `trace.memory` splits each 5 s sample into heap, external, native, anonymous and file-backed MB. Verdicts live in `scripts/scale-budget.mjs` (typed by `scripts/scale-budget.d.mts`, tested by `tests/scale-budget.test.ts`): the idle budget judges the idle window's median RSS (the peak is reported); the plain idle window waits out a HeapSettler settle and restarts 150 s after it, at most twice (`phasedWindowStart`, idle-reading-waits-out-a-settle), and `scale-diag` says whether it was clean (`idleInPhase`), and the send phase must settle within its schedule from the worker's constants (2 rounds × (PR read + settle) + a last read) plus a 60 s margin, timed from when the worker loads the seed; `--json` carries the settle polls and each send's timing. `--cpu-prof <dir>` and `--heap-snapshot <dir>` profile every node process the daemon starts. Skips without the paseo CLI, except in CI. The seed is live-SIZED (2026-11-13 live: one workspace tracks 153 PRs, 150 merged; 86 inbox entries, ~40 flagged, ~48 briefs, a full 200-key seenKeys ring): workspace 0 carries `BIG_PRS` PRs in ~129 stacks with 39 tasks, `BIG_QUESTIONS` (300) questions and `BIG_BATCHES` (400) sent batches, and `inbox.json` is seeded too. On that seed the check reads the big workspace's panel (`follow.get`, `follow.activity` pages and a search) and fails when a reply outgrows `PAGED_REPLY_BUDGET_BYTES` (`pagedReplyVerdict`, every-list-pages), even with `--budgets-report-only`; `--json` reports `worker.pagedReplies`. `--busy <s>` (test:scale: 180) runs live's busy load before the idle window: the awake agents end `BUSY_TURNS_PER_MIN` turns a minute, each with `BUSY_TURN_ITEMS` timeline items of `BUSY_ITEM_BYTES`, and the window is judged on growth (`busyVerdict`: last fifth's median over the first fifth's, against `BUSY_GROWTH_BUDGET_MB`); the idle window after it judges the median it settles at. Between them the check drains the busy window (`drainState`: no awake agent running, no worker timeline read for `DRAIN_QUIET_MS` (a tick plus 5 s) and the directory re-read the busy window made due already done, bounded by `DRAIN_BOUND_MS`; `--json` reports `worker.drain`), so the idle request rate doesn't count the busy window's tail (2026-11-14: CI's idle rate scattered 5.3–8.7 a minute run to run). Without `--busy` it drains the send phase instead (`drainPlan`: no agent running and no timeline read or directory re-read for `SEND_DRAIN_QUIET_MS`, a dirty re-read's whole wait), so a late send's turn doesn't land in the idle window either. Both drains also wait until the worker's heartbeat (`heartbeat.json`'s `directory`, written by `DaemonDirectory.onPending` when it flips) says its directory owes no re-read, so a re-read the governor deferred by pausing ticks lands before the window, while a periodic read (the 10-minute backstop, the plugin list) still counts in it (the-idle-window-starts-with-a-clean-directory, `tests/drain-clean-directory.test.ts`); `--json`'s `worker.drain.clean` says what it last read. An idle-only check passed the 2026-11-13 bug (RSS stepped 315 → 405 MB under agent turns). `--cycles <n>,<burst s>,<gap s>` (test:scale:live: `2,120,180`) runs bursts and gaps after the drain: awake agents end turns at twice the busy rate, an open app reads 4 RPCs a second (`follow.list` with its revision), the fake gh moves PR heads, checks and review threads each burst (`SCALE_GH_EPOCH`), and one agent asks (a permission prompt answered in the gap); `--json`'s `worker.cycles` reports each burst's peak, each gap's median and the worker's CPU seconds per burst and gap. The settler's floor after the bursts (the lowest settle from the last gap on, `burstSettleMb`) must sit at most `BURST_RETURN_GROWTH_MB` over its settle before the first burst (`burstReturnVerdict`, `burstBaselineMb`, burst-return-is-judged-against-the-run, burst-return-is-settle-to-settle; derived from `tests/fixtures/ci-burst-settle.txt`), and a last gap with no settle fails; without a settle before the bursts, the gap's floor (its lower quartile) at most `BURST_RETURN_BUDGET_MB`. Enforced even with `--budgets-report-only`; `--json`'s `worker.cycles` carries `floorMb`, `gapMediansMb`, `baselineMb`, `settleMb`, `returnMb` and `noSettle`. `--leak-mb-per-min <n>` makes every plugin process keep n MB more each minute (`scripts/scale-retain.cjs`), the synthetic leak the gate must fail. `--young-cap <MB>` (test:scale: `CI_YOUNG_CAP_MB`, 8) caps V8's semi-space for every process the test daemon starts, so the worker's young generation can't move its RSS (ci-measures-a-capped-young-generation); `test:scale:live` runs uncapped, as users do. |
| `scripts/scale-data-from.mjs` | `scale-check --data-from <dir>` (local only) | Starts the harness worker on a COPY of a real `plugin-data/follow-up` directory, remapped onto the harness's workspaces and agents (workspace i → harness workspace i, its agents → that workspace's main and helper agents; every copied JSON file goes through the same id map), with the fake GitHub answering each PR in the state the copy saw (`SCALE_GH_STATES`). It reproduces a live install's memory at its exact size. The copy holds real names: keep it in a scratch directory, never in the repo, CI, a PR or a screenshot. Pair it with `--live-mix <turns/min>,<rpcs/min>` (live-like load in the idle window), `--app-burst <rpcs/s>,<seconds>` (an open app's reads; reports each method's reply size and the RSS step), `--gh-gzip` (gzip'd GitHub answers, as api.github.com sends) and `--alloc-prof` (`FOLLOW_UP_ALLOC_PROF_WINDOWS="60,300,600"` sets the profile windows). |
| `scripts/cpu-top.mjs` | manual | Where a `.cpuprofile`'s time went (self and app-frame inclusive), optionally in a time window: `node scripts/cpu-top.mjs <file> --from 0 --to 8`. |
| `scripts/alloc-prof.cjs`, `scripts/alloc-top.mjs` | `scale-check --alloc-prof <dir>` | What each process allocates, garbage included (V8's sampling heap profiler with collected objects; `--heap-prof` shows only what stays live), for 0–60 s, 60–180 s and 180–300 s of its life (`FOLLOW_UP_ALLOC_PROF_WINDOWS` sets other window ends); `alloc-top` lists bytes per function, self and inclusive. |
| `scripts/scale-readings.mjs` | CI `scale-drift` (push to main): `--drift --suspect`; by hand: `--since <date> [--write]` | CI's test:scale readings read back from each tests job's (named `verify` before 2026-12-17) `scale-diag` line (gh CLI, `scaleDiagReadings`). `--drift` judges main's latest `DRIFT_WINDOW` idle readings per runner image (`idleDriftVerdicts`, idle-budget-follows-main, idle-is-judged-per-runner-image: each image in `CI_IDLE_IMAGES` against its own median, every image together against `CI_IDLE_P50_MB`), prints each reading with its image, and fails on a step either way (with `--suspect`, CI's: warns, writes `step=true` for the `scale-drift-probe` job and stays green, drift-is-judged-by-its-probe); `--since` lists every reading since a date with its commit and the median, SD, spread above the median (`upperSpreadMb`, the budget's) and robust SD (`robustSdMb`, the drift limit's) a budget would take (`--branch all`: every branch but `probe/*`; every attempt of a run, `runAttempts`, since a re-run hides the attempt that failed), and `--write` puts them in `tests/fixtures/ci-idle-rss.txt` with each reading's runner image (at least `MIN_READINGS`; it prints each image's median and robust SD for `CI_IDLE_IMAGES`). The idle budget and its drift take in-phase readings only (`inPhase`, idle-reading-waits-out-a-settle); the peak reads every reading. The peak's drift reads the last `DRIFT_HOURS` of readings, at least `DRIFT_MIN_READINGS`, at most `DRIFT_WINDOW` (`driftWindow`, drift-window-clears-after-a-fix), so a fixed step clears in a few pushes and a creep still fails. Re-derive only from readings after a step. |
| `scripts/scale-probe.mjs`, `.github/workflows/scale-probe.yml`, `.github/workflows/scale-drift-judge.yml` | CI `scale-drift-probe` (a step on main): `--ensure --head <sha>`; `scale-drift-judge.yml` (a probe finished): `--judge --run <id>`; a release: `--release-check [--version <x.y.z>]`; by hand: `--start [--base <ref>] [--head <sha>]`, `--verdict --run <id>` | The same-runner paired probe (invariant 879.2, confirm-drift-with-a-paired-probe): `test:scale` on `SCALE_PROBE_BASE`'s tree and main's on one runner, `PROBE_PAIRS` jobs (two at a time on the probe runner slots, follow-up-leaves-runner-headroom; alternating which tree goes first), started by `workflow_dispatch` on a read-only token. `probeVerdict` judges the mean head - base pair (peak at `PEAK_DRIFT_LIMIT_MB`, the memory a forced collection leaves at `DRIFT_LIMIT_MB`) against a pair's known noise, and says when it can't tell: then `--next-round` starts more pairs (a-probe-says-when-it-cant-tell); `driftJudgement` is the one verdict on a finished probe (drift-is-judged-by-its-probe): the judge's run is green exactly when a release would go ahead (cleared, or a step down), opens or updates the `scale-drift` alert issue on a confirmed step either way, and closes it when a later commit of main clears; `releaseDriftDecision` turns main's scale-drift, its step and the probe into allow or refuse through it. `--ensure` reuses this commit's probe or one still running for an earlier commit of main, else starts one, and fails only when it gets none; a release takes only a probe of its exact head. A step, or a red scale-drift, alone is suspect: the release waits up to `PROBE_WAIT_MIN` (45 min, `--wait-min`) for the probe; on a timeout the probe keeps running and a rerun of the release reuses it. Its probe goes first (a-release-probe-goes-first, invariant 1176): `--release-check` cancels every scale-probe or scale-planted run queued ahead of it with no leg started (re-read right before each cancel, never a running leg), drops a probe a newer one covers (same base, its head that head or an earlier commit), and starts the rest again behind it (in a `finally`), printing the exact re-dispatch command before each cancel and the old and new run ids (a TERM or INT cancels nothing more, waits for the cancel in flight and starts every cancelled run again before exiting); a wait under 5 min (`SKIP_DRIFT_OK`'s `--wait-min 1`) moves nobody's runs. One head has one probe: a release reuses the one main's push started in any live or successful state (titles matched by commit: short or full sha, or a tag), waits for it to show while main's scale-drift-probe job is going, and after a dispatch both automatic paths (runs tagged `[ensure]` / `[release]` by the workflow's `by` input) keep the oldest live automatic run of the head; `--start` by hand always runs a new, untagged probe that nothing cancels. It refuses only on a confirmed step, or when the probe can't decide (override `SKIP_DRIFT_OK`). |
| `scripts/pr-slot.mjs` | ci.yml's and scale-live.yml's `slot` job (`pr slot`) on a PR: `pick`, then `confirm` | pr-runs-take-the-least-busy-slot: picks the PR runner slot (`follow-up-pr-runner-{a..d}`, follow-up-leaves-runner-headroom) with the fewest running and queued slot jobs of both workflows; a tie goes to the run number's last digit, the old pick. Each run's pick is read back from its slot job's step named `slot <x>`; a run without one counts at its digit, and a run whose slot job hasn't run yet picks after this one. Picks run one at a time in the short slot, and `confirm` holds the job until its own `slot <x>` step shows in the API, so the next pick counts it. Reads only (`actions: read`); a failed read, or the job failing, timing out or skipped, leaves the tests job on its digit, and every job after it says `!cancelled()` itself, so verify's result never depends on it. A replay over 46 h of 12-20..12-22 put the mean slot wait at about 15 min, against 25 by the digit (tests/pr-slot.test.ts). |
| `scripts/scale-paired.mjs` | CI `verify`, only when `test:scale`'s idle or peak reading is over its budget | The same-runner round (over-budget-is-paired): in PR CI, scale-check writes an over-budget leg to `SCALE_PAIRED_FALLBACK` instead of failing (`budgetLine` says the budget and the reading in plain words), and the next step builds the base in `$RUNNER_TEMP` (`pairedBase`: a PR's merge ref's first parent; on a push to main or `release/**`, the tip before the push, a new release branch's stable tag, or `HEAD^`; never the commit itself, which fails the round) and reads base, head, base, head, all fresh (`pairOrder`; verify's own reading started the round for reading high, so it never enters the mean): `PAIRS` pairs, one round, no retries, only the leg that was over. `pairedVerdict` fails on a mean head - base over `PAIRED_IDLE_LIMIT_MB` / `PAIRED_PEAK_LIMIT_MB` (3 same-runner SDs, from `tests/fixtures/ci-capped-runs.txt`) or on too few pairs; the peak compares each read's cold-start mean (`roundPeakMb`, round-peak-is-the-cold-start-mean, its SD from `tests/fixtures/ci-round-peaks.txt`); when its first two pairs split (further apart than `PAIR_SPLIT_*_MB`) or read within `CLOSE_SDS` SDs under the limit (pairs-that-disagree-read-more), the round reads two more pairs and fails on the median or the mean of the four against the limit scaled to four pairs (~50 min more, only then: the round is then npm ci and up to eight reads, up to ~100 min on a slow runner, while the job holds its PR runner slot; it stops after the third pair when the fourth can't change any verdict, `moreSettled`); `pairedLine` prints the step in MB. About 45 min (four test:scale reads), paid only by an over-budget run. Local runs and the publish gate keep the plain budget; creep under the paired limit is scale-drift's, which judges main against the absolute `CI_IDLE_P50_MB` and `CI_PEAK_P50_MB`. |
| `scripts/deadline.mjs` | `scale-check.mjs`, `scale-paired.mjs` | measurement-steps-say-where-they-stuck: a measurement ends at its own deadline with `::error::<what> timed out after N min while <phase>`, stopping what it started (`killGroup`: the child's whole process group), instead of running into the CI step's `timeout-minutes`, which cancels without saying where. scale-check: 25 min a read plus its `--busy` and `--cycles` windows (`--deadline <min>` sets another); scale-paired: 10 min for the base's npm ci, 28 a read, 105 the round. ci.yml's step timeouts (verify 45, the round 110, test:install 10) are the backstop, sized from 170 verify jobs (tests/deadline.test.ts). |
| `scripts/server-fingerprint.mjs`, `scripts/paired-base.mjs` | CI's tests job and scale-live, before the scale check: `--out <file>` (`SCALE_SAME_SERVER`) | same-server-skips-memory-gates: what the worker runs, hashed at the base (`resolvePairedBase`, the same-runner round's `pairedBase`) and here, one hash per input (`INPUTS`: the server bundle compiled as Paseo compiles it with node_modules paths normalized, package-lock.json, the package.json fields the worker, Paseo or npm pack read, paseo-plugin.json, CHANGELOG.md, the scale jobs (every workflow job that runs the scale check: its runs-on, env, steps and their env, Node setup, installs and commands, plus the workflow's env; timeouts and comments left out; and `scripts/agent-pins.json`, the Paseo and CLI versions those steps install, so a pin-only bump judges), and the scale harness: test:scale's arguments and every file under scripts/ the scale check imports or starts). The base is built from `git archive` with this checkout's node_modules linked, only when the lockfiles match. When every input is equal, scale-check's memory gates (idle, peak, the busy window's growth, burst-return) print their readings with a note instead of judging, so nothing reaches the same-runner round; any difference, or a fingerprint that can't be taken, judges as before. CPU, requests, wakes, sends, feeds and pages are judged either way; the publish gate never sets the file. A few seconds (tests/server-fingerprint.test.ts). |
| `scripts/scale-planted.mjs`, `.github/workflows/scale-planted.yml` | by hand, whenever a budget is re-derived: `--start --sha <head> [--ref <branch>]`, `--verdict --run <id>` | The planted-step check (planted-steps-are-caught): 4 jobs (two at a time on the probe runner slots it shares with scale-probe), each reading `test:scale` on one runner as verify does, plain and with `--retain-mb` 10, 15 and 20, then running the same-runner round as CI does (`pairOrder`: base, head, base, head, all fresh) for +10 against plain and plain against plain, interleaved (~150 min a job). `plantedTable` prints, per size and leg (plain too, whose catches are false alarms), the share of readings over the budget, confirmed by the round (+15 and +20: by the stand-in, the step over the job's plain reading), and both (caught). The PR that moves a budget carries the table. |
| `scripts/runner-headroom.mjs`, `.github/workflows/runner-headroom.yml` | every 15 minutes (schedule), or by hand (`workflow_dispatch`) | The runner headroom watch (invariant 963, follow-up-leaves-runner-headroom): Follow-up's CI caps itself at half the account's 20 concurrent jobs (five PR runner slots shared by verify and scale-live, two probe slots, one run per branch on main, one publish, plus one shared slot for the seconds-long release-note and this watch; `tests/runner-headroom.test.ts`), and this watch opens or updates one `runner-headroom` issue when a job in another of the owner's repositories has queued over 15 minutes, closing it once nothing waits. A draft runs `npm run verify:quick` (no `test:scale`, no `test:install`) under the check name `verify (draft, quick)`; the full verify runs on ready_for_review. PR scale-live waits for the `ready-to-merge` label. |
| `scripts/scale-retain.cjs` | `scale-check --retain-mb <n>`, `--leak-mb-per-min <n>` | A synthetic regression: each plugin process holds n MB from its start (half V8 heap, half native), to prove the scale gate still catches growth. 2026-11-23: 20 MB read 321/325 peak and 236/241 idle on CI, over both budgets. |
| `scripts/request-top.mjs` | `scale-check --request-trace <file>` | Every daemon call the worker makes (`server/request-trace.ts`, on only when `FOLLOW_UP_REQUEST_TRACE` is set), with the first frames of the worker code that made it, one JSON line each; `request-top` prints calls a minute by method and caller for one pid and window (`worker.idleWindow` bounds the idle window), so an idle request budget's miss names the code that sent it. |
| `scripts/check-native-tools.mjs` | `test:native` | Tools are served through Paseo's MCP with no per-agent process. A reload detaches them, the bridge still works, and they come back. |
| `scripts/check-tool-text.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`; live models, a few cents) | Follow-up's tool text on a real agent (`agent-text-has-one-home`, invariant 208): the same isolated daemon and Claude setup as `agent-check-harness.mjs` plus check-install's fake GitHub (example/app#1 open with a conflict). One tracked main agent (`--model`, Haiku by default) gets four plain requests that name no tool: register the PR, ask a decision, set a task that comes back two days after the merge, and Follow-up's own repair batch sent with Send. Each step passes when the expected tool was called and Follow-up accepted it; `report.json` lists every Follow-up call with its input and reply. Run it on two checkouts to compare a text change. |
| `scripts/check-progress-proof.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`; `--progress <unpacked Progress, 1.17.1 or later; proven on 1.19.2>`; live models, a few cents) | Follow-up reading a Progress run on a real agent (docs/outside-runs.md): the same isolated daemon and Claude setup as `agent-check-harness.mjs`, with Progress loaded from a copy of the given package (its npm scripts never run; its own temp HOME, `PASEO_BIN` the harness CLI). The agent asks through `progress_question_ask` and its turn ends with no Stop block; Follow-up shows "Progress Q1"; the answer sent from Follow-up arrives as "Q1 A", the agent records it in Progress, the delivery is sent and that turn ends unblocked; a ticket-only turn gets no Stop block; an edit turn still gets the sync reminder. Writes `report.json`, `hooks.jsonl`, the run file and the transcript to `--out`. Codex: pending its harness login. |
| `scripts/measure-tokens.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`; the harness-only logins; live models, a few cents) | What Follow-up costs an agent in tokens: the same synthetic three-turn task (write a function and its tests, change it, a question with no edits) with `--follow-up on` or `off`, on Claude (`--model haiku|sonnet|opus`) or Codex (`--codex --codex-only [--codex-trust]`), in the isolated daemon of `agent-check-harness.mjs`. Writes `report.json` (each turn's tool calls, hook outputs and messages, the system prompt's size) and the transcripts, whose per-request usage is the measurement. Run before and after an agent-text change. `--task goal-step` is a check: turn 1 does one step of a stated two-part goal, and the agent must not call `declare_done` in it (verdict in `report.goalStep`, exit 1 on FAIL). |
| `scripts/agent-check-harness.mjs` | imported by `measure-tokens.mjs` | The isolated real-agent harness `measure-tokens.mjs` runs in: flags, the in-process daemon with Follow-up packed and installed, the hook shim and Codex RPC log, turn and transcript readers, renders, and the run (`runChecks`) that calls each script's per-provider steps |
| `scripts/check-projectless.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`, Paseo 0.22+; older ones skip) | A workspace with no project works like any other (`a-workspace-needs-no-project`), on a real daemon, since Paseo hides these workspaces from a client that can't show them: one made before Follow-up was installed and one made after are followed, then track, enroll_workspace, register_pr, update_obligation, needs_you and make_main_agent (the panel's and the tool's). `--out <dir>` also writes renders of Home, Home by project, the sidebar view, a phone and Settings → Following, with each "No project" text's box in `projectless.json` (needs `PLAYWRIGHT_CORE` and `CHROMIUM`). |
| `scripts/check-tools-off.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`, Paseo 0.21+) | A session without Follow-up's tools shows where the developer looks (`tools-off-shows-where-you-look`): an isolated daemon with its agent MCP on and Enable tools off, and the fake ACP agent as "Acme ACP"; the agent's session opens with no plugin tools, so the worker records why (the host's Enable tools, sure) and appends one card to its chat. Home's notice and the card at 1440×900 (also with Follow-up's panel beside the chat) and 390×844, light and dark; then Read on the card closes Home's notice too, and the agent has one card. Fails on sideways scroll or a real name. Writes PNGs and `tools-off.json` (each shot's notice or card box, for the red boxes) to `--out`. Review only. |
| `scripts/check-tools-turn-on.mjs` | manual (through `harness-slot`, `HARNESS_PASEO=system`, Paseo 0.21+) | Turn on Paseo's tools, by a person only (invariant 918): the same isolated daemon as check-tools-off.mjs (Enable tools off, "Acme ACP"); Turn on on Home's notice, the chat card (also beside Follow-up's panel) and Settings → Agents at 1440×900 and 390×844, light and dark; the host-wide confirm line; the press, after which Paseo's config API and its `config.json` read Enable tools on and the line says to start a new agent. Writes PNGs and `turn-on.json` (each shot's box) to `--out`. Review only. |
| `scripts/fake-registry.mjs` | imported by `check-move.mjs`, `check-registry-updates.mjs` and `check-voice-install.mjs` | The fake npm registry and fake Paseo plugin registry these checks serve (packument with each version's `dependencies` and `_hasShrinkwrap` as npm serves them, attestations, tarballs, the reviewed pin's install document; other packuments and dependency tarballs from npm) |
| `scripts/check-trust-bypass.mjs` | `test:trust` | Trust bypass on a real daemon. |
| `scripts/shrinkwrap.mjs`, `scripts/check-pinned-tree.mjs` | prepack and postpack; `test:install` | The runtime lockfile (runtime-deps-ship-a-pinned-tree): prepack writes `npm-shrinkwrap.json` from package-lock.json with the runtime tree only (each entry's version, registry URL and sha512 integrity; it throws when package.json names a dependency the lock doesn't pin) and postpack removes it, so the repository keeps package-lock.json. `check-pinned-tree.mjs` packs as the publish job does and fails when the tarball has runtime dependencies but no shrinkwrap pinning exactly their tree. `tests/runtime-deps-pinned.test.ts` covers both on fixtures. |
| `scripts/check-install.mjs` | `test:install`, `preview` | The packed install. `--keep` (`npm run preview`) leaves the daemon running for screenshots, prints "Isolated browser app: http://127.0.0.1:<port>", and writes `.preview-isolated.json`. |
| `scripts/check-transfer.mjs` | by hand (`npx tsx`, needs a Transfer checkout) | A Transfer Move or Copy between two harness daemons carries Follow-up's tasks, links and PRs, and the source's tasks read moved; `--without-follow-up` installs Transfer alone and checks the transfer runs as before ([workspaces.md](workspaces.md#moving-to-another-host)). |
| `scripts/check-multi-host.mjs`, `scripts/multi-host.mjs`, `scripts/fake-acp-agent.mjs` (its fictional ACP agent) | by hand (through `harness-slot`, `HARNESS_PASEO=newest`; needs `PLAYWRIGHT_CORE` and `CHROMIUM`) | One Paseo web app connected to two harness daemons (host A serves the page, host B is a second host in the page's `@paseo:daemon-registry`), each with synthetic workspaces and fake ACP agents, and an open question and Needs-you item on each host with Follow-up. Renders Home on each host's route, Paseo's sidebar, the "Follow-up: Needs you" sidebar view, a host-B workspace and its side panel, answers B's question from the UI and reads it back from B's plugin-data, and renders again with B stopped and restarted. A start waits in two steps: the daemon listening (60 s), then its plugins started (`MULTI_HOST_PLUGIN_START_MS`, default 240 s), because Paseo compiles every directory plugin on each start, with no cache, before the CLI answers: Follow-up's compile alone took ~14 s at load 7 (2026-12-13) and ~95 s on a loaded run, which a single 60 s budget mistook for a slow daemon. A timeout names the plugins still starting. `--follow-up both\|a\|b` picks which hosts have Follow-up. `--repro dispatch` (with `both`) opens Dispatch from the sidebar's row, closes it, then switches host with Paseo's host picker, clicks the Assistant and restarts host B, recording after each whether Dispatch opened again (`replayed` in `both-repro-dispatch.json`, invariant 452); `--pack <tgz>` runs it on another build. `--settings` runs only step 7 (invariant 453): Follow-up's settings on each host's route, the host line and its link to the other host's settings (landing on the same tab), none with one host, then that screen at 390×844, 1024×768, 1440, 1920 and 2560, light and dark (`<mode>-7r-<size>-<scheme>.png`). With both hosts it adds step 9 (invariant 481): each host starts with its own default reviewers on disk, so the first-meeting card shows on Settings and Home; it opens See what differs, renders the card at 1440, 2560 and 390×844, light and dark, picks host B's, reads `reviewers.json` back from both hosts, and renders the one top line (`both-9r-<meeting|home|same>-<size>-<scheme>.png`). `--read-answer` (with `both`, invariant 903) gives host B an answered, unread question, clicks Read on its row in host A's Home and reads `readAt` back from B's `context.json` (and no "Couldn't mark it read" on screen), then repeats it at 1440 and 390×844, light and dark (`both-13r-<size>-<scheme>-<before|after>.png`); `--pack` runs it on another build. `--prs` (invariant 938) gives each host its own fake GitHub listing the same three PRs, tracks one in a host-B workspace, and renders the Pull requests page on host A's route (each PR once, the tracked one with B's workspace), counting which host's GitHub the PR's pane read reaches, at 1440 and 390×844, light and dark (`both-14r-*.png`). It reports (a JSON summary of what each surface lists, by host) and asserts nothing about the product. The registry entry and the listing helper are unit-tested in `tests/multi-host.test.ts` |
| `scripts/check-agent-tools.mjs` | `test:install` | A real claude agent on the pinned CLIs sees Follow-up's tools: packs the plugin into an isolated daemon (agent MCP on), answers the CLI's model calls from a local fake Anthropic API (`ANTHROPIC_BASE_URL`, a fixture key, tool search off) and fails unless a request lists every tool the daemon attached as `mcp__paseo__<name>`. First fails when the CLIs on PATH differ from `scripts/agent-pins.json`; a refused MCP protocol fails at once (`AgentMcpMismatch`). No credentials, runs on CI. |
| `scripts/check-job-tools.mjs` | `test:install`; `check:newest-agents` | An AI job is offered no tools, read from the requests the real CLIs send to a server on 127.0.0.1 (no credentials): the pinned Claude Code and Codex (every model it lists) in `test:install`, the newest Claude Code, Codex, Pi and OpenCode with `--newest`. Each is also asked without the job's settings and must then offer tools, so the check can't pass blind. |
| `scripts/pins.mjs`, `scripts/agent-pins.json` | the workflows, harness-slot, `check-agent-tools` | The one set of Paseo, claude and codex pins (`agent-pins-one-source`): `--npm` prints the specs the workflows install; `mcpMismatch` reads the pins file's MCP table, `installedDrift` compares the CLIs on PATH. |
| `scripts/check-archived-lookup.mjs` | `test:install` | An archived agent a chat card names reads "archived" through the directory's one-off `fetch_agent` lookup, and stays unloaded. Run it on the pinned newest Paseo too (`HARNESS_PASEO=newest`: `newestPaseo` in `scripts/agent-pins.json`). |
| `scripts/screenshots.mjs --only feeds` | `test:feeds` | Feeds end to end in the harness (run it through `harness-slot`, with `HARNESS_PASEO=newest` or `0.15.4`): Home, a panel and a collapsed pill open; a new flag, a sort set by an agent and a priorities write must show within 5 s, and a usage file write within `USAGE_WATCH_DEBOUNCE_MS` plus 2 s (7 s), with no poll RPC between, then again after a plugin reload, a killed worker and a daemon restart, with no page reload. On 0.15 it records the poll delays (75 s budget) and skips the usage cases (0.15 reads usage through a cache timed on the worker's clock, which the harness crawls). Writes `feeds.json`. |
| `scripts/screenshots.mjs --only dictation-boxes,<set>` | — | Every dictation box (invariant 473) recording (the live bar: clock and words) and failed (Retry, Download), phone 390x844, 1440, 1920, 2560 and the side panel where the box lives there, light and dark, through a fake paseo-dictation engine on `<PASEO_HOME>/dictation/engine.sock` (socket version 2; `finish` fails for the failed shots) and Chromium's fake mic. Each box rides on the set that seeds its surface, so run it once per set: `question-block,more-context,not-needed,pick-notes,replied-open`, `overseer-panel`, `new`, `prs-review`, `prs`, `compass-readers`; only its `db-` shots render. Writes `dictation-boxes.json` (each shot's mic and bar, in image pixels, for the red boxes). Catch up's mic renders here too (`more-context`); the older `--only dictation` scene faked the host's `usePaseoDictation` by wrapping the page's eval, and on Paseo 0.21.5 that fake no longer reaches the card (no mic shows), so it was retired; that fallback is guarded by `tests/catch-up-dictation.test.ts`. |
| `scripts/screenshots.mjs --only header-button` | — | What the header button opens (invariant 352), through `harness-slot` with `HARNESS_PASEO=newest` (Paseo 0.19, for the second press): Settings → Chats & display with Header button opens and its choices, then from a chat each choice after one press and after a second (the tab, then the chat; the side panel, then hidden), desktop light and dark. |
| `scripts/screenshots.mjs --only first-frame` | — | The workspace view's first frame (invariant 180), through `harness-slot`: `follow.get`'s reply held on the page's socket, so the panel and Home's open row show what they draw before the read (`ffw-*-reading`) and filled (`ffw-*-filled`), desktop and 390x844, light and dark; `first-frame.json` times each surface's PR row while the reply is held (null: nothing before the read). |
| `scripts/screenshots.mjs --only outside-runs` | — | Outside runs (docs/outside-runs.md) in the harness, through `harness-slot`: a Progress run file under the harness HOME for the app repository, read by the real worker until Settings → Agents reports it seen; Show Progress runs on by default at both sizes and themes with no horizontal overflow; switched off and saved; and Progress's file byte-identical afterwards (`an-outside-run-is-read-only`). `scripts/scale-progress.mjs` seeds `test:scale`'s realistic run with Progress runs in half the workspaces. |
| `scripts/screenshots.mjs --only switches` | — | One switch per big feature (invariant 242, [settings](settings.md#feature-switches)) through `harness-slot` (`HARNESS_PASEO=newest`): Settings → Dispatch and Settings → Compass with the switch on, then pressed off in the same page (the rest muted), and Settings → Agents' job rows, desktop and 390×844, light and dark; Home with Dispatch on and then off under the open page (no dispatch row, + Dispatch or sidebar row), and with Compass on and then off (no Nobody's-on-it row, no Why it matters), desktop light and phone dark, each switch flipped through `follow.set-feature` with no reload. Then counts, over a 180 s window of the worker's loop (`--switches-window <s>`; `--no-switches-measure` skips it) on a fresh workday past the sweep with Home open, every mcpproxy run (by caller), Linear read, AI job, claude run and a queued dispatch's attempts, both off and then both on; writes `switches-measure.json`. Committed to `docs/evidence/feature-switches/`. |
| `scripts/screenshots.mjs --only restack-waiting` | — | A held send says since when (invariant 463, `a-held-send-says-since-when`), through `harness-slot` (`HARNESS_PASEO=newest`, Paseo 0.17.1+ for the row badge): acme/app #41 merges while acme-search-filters' main agent works, so #42's restack waits for its turn; with Repairs at once at 1, acme-gift-cards' conflict fix waits behind acme-invoices' repair. The workspace view's ladder ("Restack waiting since …", "Conflict fix waiting since …") as a tab at 1440, the side panel and 390×844, and Paseo's sidebar rows with the Waiting badge (muted, amber) at 1440 and on a phone, light and dark. Writes `rw-boxes.json` (each changed element's box, for review marks). Not committed. |
| `scripts/screenshots.mjs --only progress --progress-pkg <unpacked Progress>` | — | The Progress UI (docs/progress.md) beside a real Progress install, through `harness-slot` with `HARNESS_PASEO=newest` (Progress needs Paseo 0.16 or later): every state on desktop and 390x844, light and dark (agent line, Needs you, Catch up, answering, Settings, off, unknown format). The package is unpacked with `npm pack` and its scripts never run. Run on 1.17.1 and 1.19.2; a desktop click (answer-sending, remove-stuck) can time out on either, so re-run a failed shot before reading it as a break. |
| `scripts/screenshots.mjs --only split-scroll` | — | A question docked under its card scrolls on its own (invariant 307) through `harness-slot`: Catch up on a phone (390×844 and 390×640, light and dark), the question's card link opens the card with the question docked under it; then the dock is scrolled to its end and the last option and Send must be fully on screen, in the dock's own scroller. `--split-scroll-before` names the shots `before-split-*` and records without failing. Writes `split-scroll.json`. |
| `scripts/screenshots.mjs --only peek` | — | The agent peek (invariant 137) in the harness, through `harness-slot` (`HARNESS_PASEO=newest`): the panel's agent line hovered (a live run, a permission with Deny and Allow, a finished turn with a failed step), Home's row hovered, the phone sheet (fails if Open chat shows twice), and Home's selected row, which must not peek. Light and dark. |
| `scripts/screenshots.mjs --only steps-md` | — | The Chat section with a Markdown agent reply and a developer message with inline code, in Home's pane, the side panel and a 390×844 phone, light and dark, through `harness-slot` (its default Paseo CLI). Fails if a backtick is still on screen or the page scrolls sideways. |
| `scripts/screenshots.mjs --only spinner-phase` | — | Spinners turn in step (invariant 207) through `harness-slot` (`HARNESS_PASEO=newest`, Paseo 0.17+ for the status badges): Home at 1440 with the sidebar view beside it; half a turn after Home's Working rows mounted, the sidebar's are filtered away and back, so they mount later. Every Follow-up spinner on the page must show one angle (within 4°) and hold its centre still at two points of its turn (0.5 px); then Home on a 390×844 phone. Light and dark, with two live frames 250 ms apart per shot (`spinner-phase-<tag>-<surface>-<scheme>-t0/t1.png`). `--before` records without failing. Writes `spinner-phase-<before\|after>.json`. |
| `scripts/screenshots.mjs --only gitlab` | — | GitLab merge requests (invariants 335 and 336) through `harness-slot`: the fake glab (`tests/fixtures/fake-glab.mjs`) answers an invented host's MRs, registered by URL: an approved one ready to merge and a two-MR stack with a failed job and an open discussion; Home's row, the MR's sheet and the new view, desktop and 390×844, light and dark. Fails on sideways scroll, a Graphite or GitHub word on a GitLab MR's sheet, a sheet not titled "Merge request #41" or a stack without "Merge requests" (the new view with its PRs tab open, its row "2 merge requests · 1 to fix" and "See all merge requests"); writes `gitlab.json`. |
| `scripts/screenshots.mjs --only who-merges` | — | Who merges (invariant 201) through `harness-slot`: the fake GitHub answers `viewerPermission: READ` for `acme/plugin-registry`, so its approved PR reads "Waits on maintainers" in the workspace's Pull requests and its sheet says who it waits on with no Merge; and an `example/app` merge row with "Let the agent merge in example/app". Desktop and 390×844, light and dark. Fails on a Merge button for the registry PR or horizontal overflow; writes `who-merges.json`. |
| `scripts/screenshots.mjs --only sidebar-setup` | — | Setup's "Use Follow-up as your sidebar" (invariant 289) through `harness-slot` (`HARNESS_PASEO=newest`, Paseo 0.16+): the picture it shows, Paseo's Settings → Sidebar with Follow-up picked, cropped at 2x light and dark (`follow-up-sidebar-setup-<theme>.png`, copied to `docs/screenshots/` for the raw URL the step loads); the step on desktop and 390×844, light and dark, with that crop served in place of the URL; and the group gone once Follow-up is the sidebar. Fails on horizontal overflow or a group shown while chosen. |
| `scripts/screenshots.mjs --only task-ask` | — | A task's ask is always answerable (invariant 257) through `harness-slot`: a blocked task with an ask and no card, as an older release saved it in a resting workspace (with its `blockedAt` two days back), is written into state.json while the daemon is down, so its agent comes back closed; Home at 1440 and 390×844, light and dark, and the side panel. Run on main and on a fix to compare: main draws it with only "Answer in chat", the fix as its Done card with the ask's age. Review only. |
| `scripts/screenshots.mjs --only md-list` | — | A question whose body is a numbered list with nested bullets (`rich-text-caller-style-is-the-outer-box`), in Home's pane and the side panel at 1440 and a 390×844 phone, light and dark, through `harness-slot`. Fails if an item's words start more than 24 px after its marker or the page scrolls sideways. Review only. |
| `scripts/screenshots.mjs --only copy-workspace` | — | Copy workspace name and Copy workspace ID in the row menu (`every-workspace-row-copies-its-name-and-id`) through `harness-slot` (`HARNESS_PASEO=newest`), light and dark, the whole Paseo window: Home at 1440 (right-click) and 390×844 (long-press) with Copy workspace ID picked and its toast, the sidebar view (right-click), and the workspace view's ⋯ in the tab, the side panel and on a phone, with the new workspace view off and on. Fails if the clipboard doesn't hold the workspace's id or a page scrolls sideways. Review only. |
| `scripts/screenshots.mjs --only i18n` | — | The Language setting (Settings → General, shown with a bracketed render-only pseudo-locale since only English ships) and the moves it translates (Home's pane with Later's times open, the pill's Sign off and Later), at 1440 and 390×844, light and dark, through `harness-slot` (`HARNESS_PASEO=newest`); fails if a page scrolls sideways. Writes `i18n-<surface>-<width>-<theme>.png` (invariant 199). |
| `scripts/screenshots.mjs --only split` | — | Home's divider (`side-panes-are-resizable`) in the harness, through `harness-slot`: renders idle, hover, mid-drag, focus, min and max, and checks a real mouse drag (down, moves, up) widens the pane by what it moved, saves its share once, survives a reload, moves with the arrow keys, resets with Enter, follows an agent's `set_display`, keeps the list's minimum on a narrow window and draws no handle on a phone. Writes `split.json`; a failed check fails the run. |
| `scripts/screenshots.mjs --only search-wrap` | — | A placeholder never wraps (invariant 153) through `harness-slot`: Home's search on a phone, 360 and 390 wide, at the normal font and a large one (Chromium as a phone browser with `text-size-adjust: 130%`, which grows text and no box, as Android's font size does), light and dark. Measures every visible placeholder against its field's text room in the drawn font and fails on a misfit or horizontal overflow; writes `search-wrap.json`. `--search-wrap-before` names the shots `before-` and only records. The web clips where Android wraps; only a phone shows the wrap itself. |
| `scripts/screenshots.mjs --only sidebar-locate` | — | Where am I (invariant 355) through `harness-slot` (`HARNESS_PASEO=system`, Paseo 0.16+): 40 invented workspaces with Follow-up as the sidebar view at 1440, the open workspace's row on screen, scrolled off below and above (the edge marker, then pressed), inside a folded Quiet, hidden by the Active filter, after a deep link to it, Home with its selected row scrolled off, and a 390×844 phone's drawer; light and dark. `--before` names the shots for the old code. Writes `sidebar-locate-<before\|after>.json` (drawn, on screen, marked, the marker's side). Review only. |
| `scripts/screenshots.mjs --only phone-sidebar` | — | The sidebar view on a phone (invariants 144 and 155) through `harness-slot` with `HARNESS_PASEO=newest`: the drawer at 390×844 light and dark, the status badges scrolled to their end, and the desktop sidebar. Measures the bar, how many rows the badges take and where the first workspace row starts; writes `phone-sidebar-<before\|after>.json`. `--before` names the shots for the old code. |
| `scripts/screenshots.mjs --only sidebar-overlap` | — | The sidebar list ends above Paseo's footer (invariant 413) through `harness-slot` with `HARNESS_PASEO=newest`: Follow-up as the default sidebar view in the 390×844 drawer and the 960 panel, light and dark; each is opened, the view made 40 px high for a moment at the window's full height (a frame under `FRAME_MIN`, the phone drawer's first layout) and restored, and the list scrolled to its end. Fails when the list's last item ends under Paseo's footer (or 0.21's floating controls) or the list ends past its frame. `--before` names the shots for the old code and only records. Writes `sidebar-overlap-<before\|after>.json`. |
| `scripts/screenshots.mjs --only strip-wrap` | — | Nothing hides past the edge (invariant 155) through `harness-slot`: Home's status strip on a phone, 360 and 390 wide, normal and large font (search-wrap's `text-size-adjust`), light and dark. Fails when a strip chip lies past the viewport, the strip has content scrolled out of sight, or the page overflows; writes `strip-wrap.json`. `--strip-wrap-before` names the shots `before-` and only records. |
| `scripts/screenshots.mjs --only overseer-pane` | — | The Assistant's pane on Home (invariant 1) through `harness-slot`: empty, running (a turn held at a fixture gate), loaded (live) and unloaded (after a daemon restart, from a saved Claude transcript on disk), desktop and 390×844, light and dark (`overseer-pane-<state>[-phone]-<theme>`). Fails if any state offers to load the conversation, the unloaded pane isn't drawn from the saved transcript ("Saved chat"), or the page scrolls sideways. |
| `scripts/screenshots.mjs --only keyboard-room` | — | The keyboard never covers a field (`the-keyboard-never-covers-a-field`) through `harness-slot`: a phone keyboard that overlays the page (the visual viewport shrinks to 508 over an unchanged 390×844 page, a block stands in for the keys), with the Assistant's reply box and an answer field in the workspace view's tab focused, light and dark (`kb-overseer-*` and `kb-view-*`). `--keyboard-before` names the shots `before-`. The web stands in for a phone here; only a phone shows iOS and Android. |
| `scripts/screenshots.mjs --only enter-send` | — | Enter in a message box behaves like Paseo's composer ([client](client.md#keyboard-send)), through `harness-slot` (`HARNESS_PASEO=newest`): on the Assistant's reply box, Enter with nothing typed stays a new line, Shift+Enter adds a line, Enter sends (both lines reach the chat), an IME composition's Enter doesn't send; with Paseo's stored `sendShortcut` set to `mod-enter` in localStorage, Enter adds a line and Ctrl+Enter sends, with no reload; `enter` and an unreadable blob send on Enter; a question's Something else answer sends on Enter; on a phone Enter adds a line. Renders the reply box with two lines, light and dark. Writes `enter-send.json`; a failed check fails the run. |
| `scripts/screenshots.mjs --only paste-images` | — | Pasted images (`every-agent-field-takes-images`) in the harness, through `harness-slot`: Dispatch with two pasted images, the Assistant's reply box with one, a question's own answer with one, and seven at once refused with the reason, desktop and 390×844, light and dark. Each paste is a real ClipboardEvent carrying fake app screenshots drawn on a canvas in the page. The fixture provider counts as taking images there (`FOLLOW_UP_HARNESS_IMAGE_PROVIDERS`, honoured only under the temp dir, like `FOLLOW_UP_QUEUE_TIME_SCALE`). Writes `paste-images.json` (thumbnail counts, no horizontal overflow); a failed check fails the run. |
| `scripts/screenshots.mjs --only attach-images` | — | The Add image button (`every-agent-field-takes-images`) through `harness-slot`, desktop light and 390×844 dark: Dispatch's task field, a question's own answer with a real pick through the browser's file chooser (Playwright answers it with a canvas-drawn screenshot), and the Assistant's reply box with Home's search asking the Assistant, then six pasted and Add image pressed at the cap. Checks the chooser takes image types only and several at once, a pick adds its thumbnail to its own field, at the cap no picker opens and the line says why, no horizontal overflow; writes `attach-images.json`. Same harness setup as `paste-images`. |
| `scripts/screenshots.mjs --only shortcut` | — | Search from anywhere in the harness, through `harness-slot`: the key from an agent chat's composer opens Home with the cursor in its search, on Home it only moves the cursor, it works with Paseo's sidebar collapsed, None does nothing, another preset works and the old one doesn't, also after a reload. Renders the Keyboard settings row, Home's search chip and the ⌘K row, light and dark. Writes `shortcut.json`; a failed check fails the run. |
| `scripts/screenshots.mjs --only search-focus` | — | Every search request lands in the visible search (invariant 116), through `harness-slot` with `HARNESS_PASEO=newest`: the search key from a chat with Home never opened, with Home in the history (once and twice), a second press, on Home with a row, a button or a text box focused, while Home loads, from Catch up, PR stats, the queue, the log and Settings, ⌘K "Follow-up: Search" and `/`, desktop and 390×844, with Home as the sidebar view, and the keys around a request as a Mac (⌘) and elsewhere (Ctrl): the key held with auto-repeat, a query typed at once (it must land in the search), focus in a workspace's Follow-up panel, and Dispatch open. Each check needs the caret in a Home search that is on screen (hit-tested), not one kept mounted behind. Writes `search-focus.json`; a failed check fails the run. |
| `scripts/screenshots.mjs --only loading` | — | Loading states (invariant 819, `loading-is-never-static-text`), through `harness-slot`: each surface's loading state held on screen by withholding the reads it waits on (the page's `plugin.rpc.invoke` frames for those RPCs never reach the daemon), past `AfterDelay`: Settings → General, Following, Pull requests, Agents and Sources, and Follow-up activity, 1440 and 390, light and dark; plus `loading-strip/`, Activity's skeleton frame by frame with motion on. Run it on the base commit too for the before shots. Marked pairs and the strip are committed to `docs/evidence/loading-states/`. |
| `scripts/screenshots.mjs --only loading-pr` | — | Loading states on the Pull requests settings (invariant 819), through `harness-slot`: PR statistics' card, the Turn on sheet while it counts and the reviewer lists (Settings → Pull requests), each held by withholding its read, 1440 and 390, light and dark. Run it on the base commit too for the before shots; marked pairs in `docs/evidence/loading-states/`. |
| `scripts/screenshots.mjs --only home-keys` | — | Home's Enter (`the-selected-workspace-opens-with-enter`), through `harness-slot`: a search pick then Enter again, Esc out of the search then Enter, a clicked row then Enter or O, Enter with nothing focused, all land in the chat; Enter on the sort button opens its menu and stays; S toggles the keys sheet and types in the search. Renders Home after a search pick and the keys sheet, light and dark. Writes `home-keys.json` (a run filtered to the renders runs no checks and leaves it alone); a failed check fails the run. |
| `scripts/screenshots.mjs --only your-questions` | — | Your questions (docs/needs-you.md#your-questions), through `harness-slot`: three questions answered with `follow.context-reply` and closed (two Done, one a task), one to read, and one still asking (the harness clock holds the queue, so the chat gets the question's message from `paseo send`). Renders the card in the panel and Home's detail pane, Reply's field, the history (in the card, a sheet on a phone), Catch up's answer card and the question's own message in the chat (its own turn, not folded into the one before), and the ask field empty, typing, with an image picked through Add image inside it, and the header's ? hint open (`yq-empty-*`, `yq-typing-*`, `yq-image-*`, `yq-hint-*`), desktop and 390×844, light and dark (`yq-*`); a page that scrolls sideways fails the shot. Review only. |
| `scripts/screenshots.mjs --only phone-answer` | — | One row never blanks the view (invariant 266), through `harness-slot` (`HARNESS_PASEO=newest`): a question with two options, a recommendation, a linked PR and a linked task, answered with A on a 390×844 phone from the workspace's Follow-up tab and from Home's view, new workspace view on and off, light and dark, then the tab after the answer. Fails when the page shows "Plugin failed" or scrolls sideways. Review only. |
| `scripts/screenshots.mjs --only own-answer` | — | The question answer form (`one-answer-flow-for-every-question`), through `harness-slot`: writing your own answer and a note on a picked option in the panel, Home's Needs you on a phone and the question dialog, plus two questions with a decision card, light and dark. `--own-answer-before` drives the old form (a note field before any pick, typed into with nothing picked) and names each shot `before-`. Committed to `docs/evidence/own-answer/`. |
| `scripts/screenshots.mjs --only question-hover` | — | A cut ask line or option shows itself whole (invariant 258) through `harness-slot` (`HARNESS_PASEO=system`, Paseo 0.16+ for the sidebar view): the sidebar view at 960 and Home at 1440, light and dark, with the long question's line hovered (the card must sit past the sidebar's edge and be on top at its centre), the short one hovered (no card), a row at the window's bottom (the card ends inside it), keyboard focus then Esc, a cut option hovered (label, Recommended, consequence), on Home too (the row's question peek closes for it); crops of a two-line chip row on the sidebar, Home and a 390×844 phone (`chip-lines-read-as-one-block`, the gap between the lines in `question-hover.json`). `--qh-before` names every shot `before-` and only records (run it on main's client). A failed check fails the run. Review only. |
| `scripts/screenshots.mjs --only rowchips` | — | Home rows at a 1024 px window (`row-chips-never-cover-the-time`), through `harness-slot`: narrows the list to 400, 360 and 320 px and checks, from CDP box models, that no row's visible chips overlap its time and every row with chips still shows one. Renders the 1024 window, the list at 320 and at its 480 px minimum (dark). Writes `rowchips.json`; a failed check fails the run. |
| `scripts/screenshots.mjs --only paged-lists` | — | Every list pages (`every-list-pages`), through `harness-slot`: a workspace whose agent asks 140 questions and answers each in chat, finishes 60 tasks and keeps 40 open. The panel's Activity folded, its first page and page 4 after Show all, the Questions tab's page 2, a search's paged hits, Agent's tasks opened on page 2, and the larger view on a phone at pages 1 and 3, light and dark. A shot fails on a missing or wrong pager line, a schema error's text or a phone page that scrolls sideways. Review only: PNGs are not committed. |
| `scripts/screenshots.mjs --only pr-scale` | — | A very big workspace (`pr-scale-lists-batch-not-throw`), through `harness-slot`: Ledger rewrite registers one 120-PR stack in example/app (#1001–#1120, `parentNumber` chained) and three short example/web stacks. Renders the panel's Pull requests card at its top, middle and end, the first "+N in review" fold closed and expanded, the stack bar cropped close, the panel's larger view on a phone, Home with the workspace selected (desktop and 390×844), the top failing PR's sheet (#1116; desktop and phone), the chat's brief card beside the panel and on a phone, and Billing retries (3 PRs) on the same surfaces, light and dark. A shot fails on a schema error's text, a phone page that scrolls sideways, "No ask stated" in the chat, or a fold on the 3-PR stack. Review only: PNGs are not committed. |
| `scripts/check-wait-for-checks.mjs` | `test:wait-checks` (`--live` fails instead of skipping) | Wait for checks with one real Haiku agent in a tracked workspace and a fake GitHub: told to wait for a PR's running check without the tool's name, it calls `wait_for_checks`, ends its turn without `gh`, and gets exactly one message when the check finishes ([wait-for-checks.md](wait-for-checks.md)). Skips without credentials or Paseo 0.15. Not in `test:install` (live model). |
| `scripts/check-wait.mjs` | `test:wait`, `test:wait-live` | Wait with real Haiku agents. Skips without credentials or Paseo 0.15; `test:wait-live` fails instead. Asserts each host's default: on by default on 0.15; on a host that advertises `agentBackgroundWork` (0.16) Wait steps aside (`reason: "host"`, `active: false`), so only that default and the standalone case run there. |
| `scripts/installed-paseo.mjs` | imported by `agent-check-harness.mjs` and the real-agent checks (`check-wait`, `check-wait-for-checks`, `check-tool-text`, `check-progress-proof`) | The installed Paseo CLI's own packages (daemon, client, Claude provider), resolved from the `paseo` on PATH; imported after a check's skip test, so a host without the CLI skips. |
| `scripts/check-move.mjs` | `test:move` | 2.0's move from 1.x on a real daemon: the last published 1.x (`LAST_1X`, pinned: never a dist-tag, invariant 502) auto-updates from a fake npm registry to a broken 2.0 (rolled back), then a good one; the move to the new plugin id fails probation once (rolled back, data intact), then succeeds on Try again. The `follow_*` tools an agent can use (listed, or through `find_action`/`run_action`) are the same under the old id and the new one, with `retry_move` among them; no 1.x tool is gone but those retired with a migration (`RETIRED_SINCE_1X`). Paseo's plugin list shows the new id only. Screenshots (`--shots <dir>`): Home before and after, Settings → General after the rollback and after the move (desktop, 390 px, dark). Passed on Paseo 0.15.4 and 0.16; `HARNESS_PASEO=newest` runs it on the pinned newest Paseo (`newestPaseo` in `scripts/agent-pins.json`). About 15 minutes. |
| `scripts/check-move.mjs --registry` | `test:move:registry` | The same move for an install from Paseo's plugin list: a fake plugin registry (`PASEO_PLUGIN_REGISTRY`) pins the live pin (1.0.1) as `tomgrin10/follow-up`, which installs under the old id. The pin moves to 2.0, `paseo plugin update` installs it under the old id, and the move reinstalls from the same registry under the new id with data and plugin settings. About 8 minutes. |
| `scripts/check-no-gh.mjs` | `test:no-gh` | Invariant 110 (`works-without-github`) on an isolated daemon whose PATH has no `gh`, then with a `gh` that answers signed out (`--signed-out`): setup's GitHub row is optional, tasks work, every GitHub surface answers in one line, and no `gh` runs or GitHub failure is logged in a 90 s window (`NO_GH_WINDOW_MS`). `--keep` leaves the daemon up for renders (`.preview-isolated.json`), `--report` prints what it saw. |
| `scripts/check-github-mode.mjs` | `test:github-mode` | Plain-GitHub mode on the running preview, with a fake `gh` (reads reach it through check-install's `fakeGithub`). |

Every script in the table above starts its own isolated daemon, except `test:github-mode`. The scripts below don't:
they need a running `npm run preview` and read `.preview-isolated.json`. Some drive a browser with Send to Paseo
(`SEND_TO_PASEO_SOURCE`, `STP_CHROMIUM`):

- `scripts/demo.mjs`: seeds the preview with demo data for screenshots (`node scripts/demo.mjs`, optionally
  `--freeze-pr-display`).

`scripts/ui-home.mjs` is the Playwright helper screenshot scripts use to reach Follow-up Home: `openHome` goes to
Home by URL and waits for the Status strip and search field, `homeRow` finds a row in Home's column (never the
sidebar entry with the same title), and both throw with a screenshot instead of shooting the wrong page.
`openCatchUp` opens Catch up from Home through `CATCH_UP_ENTRY`, which matches both of the entry's labels (a phone's
"Catch up on 3 asks that need you, …" and the daily brief's plain "Catch up on what needs you, …", desktop's only
entry), and fails within 15 s naming the Catch up buttons it found. No script opens Catch up with its own pattern
(`tests/catch-up-entry.test.ts`; 2026-12-07 every desktop Catch up shot timed out on a numbered-only copy).
`scripts/ui-question-card.mjs` is the one way scenes drive a question: `questionRow` finds a row by its reference as
the row speaks it ("<title>, Q1. …", invariant 274), never by its title or a leading `Q1,`; `openQuestion` shows a question wherever the view draws it (pressing its row only while its card is hidden, since the row toggles it); `waitCard`, `answerCard`
and `noteCard` drive the chat's one-decision card, which is the question block (pick a letter, its note opens, then
Send; invariant 206). `tests/scene-fixtures.test.ts` pins them to the app's own labels and fails a scene that drives a
question by a selector the app no longer draws (2026-12-17: seven scenes had rotted that way). Its types are in `scripts/ui-question-card.d.mts`. `scripts/ui-turns.mjs` (`openTurnsFor`) opens a finished turn that Paseo 0.17+ folds behind its summary row ("Collapse turns"), pressing each summary once, before a scene shoots a card inside it.

`scripts/seed-order.mjs` keeps the screenshot seed's clock moving forward (`seed-clock-only-moves-forward`): the seed
creates its workspaces in `minute` order (`seedOrder`) and sets the daemon clock through `seedClock`, which never moves
it back (a spec behind the clock is seeded at the clock as it stands, with a log line). The worker ages its caches on
that clock (`now - cache.at`), so a clock moved back freezes them: 2026-12-07 the Catch up set seeded minute 186, then
180, then 176, the inbox's copy of Paseo's agents never refreshed, and the seed timed out waiting for pn-one's flag.
A seed wait's timeout says what it last saw (the inbox flag wait: the agent's row and its `needs`, or no row at all).
Guarded by `tests/seed-clock.test.ts`.

`scripts/fixture-provider.ts` is the synthetic agent provider these daemons use. Its `fixture-scripts.json` mode
plays a scripted turn (timeline items, Follow-up RPCs, a permission) for a given prompt, for `scripts/screenshots.mjs`;
an item may name the previous RPC's result as `{{rpc.<key>}}` (a tool call carrying the id the server made, as
`--only question-answers` does for its chat cards, invariant 259).
`scripts/harness.mjs` gives them their slot and cleanup (below), and points the browser at
`scripts/harness-fonts.conf` (`FONTCONFIG_FILE`): the machine's fonts with `system-ui` and `sans-serif` on a font that
has a bold face. Paseo's phone layout puts `system-ui` first, and on a machine whose default sans has none every phone
render drew semibold as regular. `scripts/font-weights.mjs` (`fontWeightProblem`) checks it in the page: screenshots
refuse to render when 600 draws no heavier than 400. `scripts/daemon-counter.mjs` is a measurement
helper ([resources.md](resources.md)).

## Rules for harness daemons

- **Screenshot versions have lower bounds only.** `screenshots.mjs` checks every group and host feature through
  `paseoAtLeast`; later minors and majors remain eligible. A combined selection takes its highest minimum.
  `tests/screenshots-version.test.ts` exercises every group on future versions and rejects comparisons outside the helper.

- **Nothing outlives the run, SIGKILL included** (invariant 296). Start daemons and other long-lived children with
  `spawnDaemon` or `spawnTracked`: their groups are killed on exit and on SIGINT, SIGTERM and SIGHUP, and a reaper
  shell kills them when the script dies by a signal no handler sees. Test runs stop on their own once their launcher
  is gone (`tests/hermetic-env.mjs`).
- **Wait by deadline, scaled by load.** A harness wait polls with `waitUntil(what, check, { baseMs })` from
  `scripts/harness.mjs`, never a fixed attempt count. Its budget is `baseMs` (sized for an idle VM) times
  `loadFactor()`: the 1-minute load per core, between 1 and 6, re-read on every poll. A shared VM at load 30 on
  8 cores runs every wait about 4× slower, and a fixed count failed `test:install` three times in four runs there.
- **Pick ports with `freePort`.** A port a script hands to a daemon or server it starts later comes from `freePort()`
  in `scripts/free-port.mjs` (types for tests in `scripts/free-port.d.mts`), never from binding port 0, reading the port
  and closing it (`a-harness-port-cannot-be-taken`). Port 0 comes from the kernel's ephemeral range, which it also
  hands to every outgoing connection, so a connect() in the gap took the port and the daemon failed with
  `listen EADDRINUSE` (2026-12-05, `test:install` on CI). `freePort` picks a free port below that range, which the kernel
  never hands out by itself, and never the same one twice in a process. `tests/free-port.test.ts` fails on a script or
  test that brings the bind-close pattern back.
- **Launch browsers through `harness-browser`.** Every script that opens a browser launches it with `launchBrowser` or
  `launchPersistentContext` from `scripts/harness-browser.mjs` (types for tests in `scripts/harness-browser.d.mts`), never playwright's `chromium.launch` itself. Every
  context it makes turns on Paseo's own General → "Run plugins without asking" (`@paseo:plugin-execution-approval-bypass`
  in the page's storage) before the app loads: Paseo 0.19.0 asks once per host before it runs a plugin's client code
  (#11717), and in a harness nobody presses Allow, so every render behind that sheet timed out (invariant 214).
  `tests/harness-browser.test.ts` fails on a script that launches Chromium itself.
- **Isolate the env with `harnessEnv`.** Every script that spawns a daemon, the Paseo CLI or a plugin builds the
  child env with `harnessEnv(root, { home, set })` from `scripts/harness-env.mjs` (`applyEnv` for an in-process
  daemon). It puts `HOME`, `XDG_CONFIG_HOME`, `PASEO_HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` inside the temp
  root, refuses any of them outside it, and strips the session's `PASEO_*`, `CODEX_*`, Follow-up and Claude session
  variables. A hand-built `{ ...process.env, … }` once missed `CLAUDE_CONFIG_DIR`, and its daemon installed hooks into
  a real account. `tests/harness-env.test.ts` fails on a check script that builds its env by hand.
- **No real external tools.** `harnessEnv` also puts failing stubs (exit 127) for `mcpproxy`, `gh`, `gt`, `gcloud`,
  `claude` and `codex` on `PATH`, after any entries inside the root (a script's own fake `gh` or `mcpproxy` still
  wins) and before the host's. A realistic scale run's ranker once ran the host's real `mcpproxy` (Linear and Slack
  reads as the developer). The Paseo CLI stays real. Only the opt-in live-model checks keep the real
  `claude` (`real: REAL`, one constant for its env and its config); `tests/harness-env.test.ts` fails on any other
  opt-out or a tool that resolves outside the root.
- **One config.json, `harnessConfig`.** Every harness daemon's `config.json` comes from
  `harnessConfig({ port, mcp, webUi, real, extra })` in `scripts/harness-env.mjs`. It turns off the agent provider of
  each stubbed tool (`PROVIDER_TOOLS`), from the same `stubbedTools(real)` list as the stubs. With `codex` stubbed but
  its provider on, a browser's provider refresh wrote to the dead stub and Paseo 0.15.4's worker crashed on the EPIPE,
  so every shot after the first landed on the welcome screen. `tests/harness-env.test.ts` fails when a script writes
  its own config or a stubbed provider stays on.
- **In-process daemons use explicit provider options.** `createPaseoDaemon` does not load the provider settings
  written to `config.json`. `check-wait.mjs` and `check-wait-for-checks.mjs` pass
  `harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings })` as daemon options:
  `providerOverrides` disables every built-in except the providers the check uses, and `agentProviderSettings`
  carries only those providers' runtime settings. Read `BUILTIN_PROVIDER_IDS` from the installed CLI's protocol
  package, so a new built-in stays off too. Both checks refresh the catalog and call `assertProviderStubsUnused`
  before creating agents and before reporting success. The Codex stub (`scripts/harness-codex-stub.cjs`, copied
  into the isolated PATH) records invocations and rejects app-server JSON-RPC requests while keeping stdin open;
  a stray probe fails the check without racing a write to a closed pipe. Other Codex commands still exit 127.
  `tests/harness-env.test.ts` covers the provider allowlist, both in-process call sites, and repeated stub requests.
- **Real agents run on harness-only logins** (`harness-never-uses-a-live-login`). The real-agent checks
  (`measure-tokens`, `check-progress-proof`, `check-tool-text`, `check-wait`, `check-wait-for-checks`) take their
  login from `scripts/harness-agents.mjs`: `~/paseo-harness/logins/claude` as the Claude agent's `CLAUDE_CONFIG_DIR`
  (and its `CLAUDE_SECURESTORAGE_CONFIG_DIR`, where claude keeps the login when that is set: a seat shell sets it, so
  pinning only the config dir still read the seat's login, 2026-12-05; `harnessEnv` strips and isolates it too)
  and `~/paseo-harness/logins/codex` as the Codex agent's `CODEX_HOME`, each made once by
  `~/paseo-harness/tools/harness-<provider>-login.sh` and used in place (`HARNESS_CLAUDE_LOGIN`, `HARNESS_CODEX_LOGIN`
  move them). Never the live `~/.claude` or `~/.codex`, a copy of either or its token in env: 2026-12-05 the checks ran
  Claude on the live config dir (harness-slot unsets `CLAUDE_CONFIG_DIR`, so it fell back to `~/.claude`) and every run
  wrote its transcripts into the live `projects/`; `check-wait --codex` copied the live `auth.json`; and two config dirs
  sharing one login race on its single-use refresh token (a live session was signed out that way, 2026-11-17). Without
  the login a check stops at once with "no harness Claude login: … Run …harness-claude-login.sh once" (`check-wait`
  and `check-wait-for-checks` print it as their SKIP, and `--live` makes it a FAIL); an `ANTHROPIC_API_KEY` (CI's
  secret) needs no login dir. Transcripts move from the login's `projects/` into the run's evidence.
  `tests/harness-agents.test.ts` fails on a script that reads a live dir.
- **Timelines read through `timelineReader`** (`timeline-reads-await`). Paseo 0.19 made `AgentManager.getTimeline`
  async: a synchronous `.slice`/`.some` on the Promise threw inside every wait, so each turn timed out though the agent
  had finished in seconds (check-agent-guidance in #495, then the other four). `timelineReader` in
  `scripts/harness-agents.mjs` awaits either kind (`refresh`) and keeps the last read (`items`);
  `tests/harness-agents.test.ts` fails on a script that calls `getTimeline` itself.
- **A refused agent MCP fails fast** (`a-protocol-mismatch-fails-fast`). When the agent CLI asks the harness daemon
  for an MCP protocol it doesn't speak, the agent gets no Paseo tools. 2026-11-27 (#358): the pinned claude 2.1.300
  asked Paseo 0.15.4 for 2026-07-28 (it supports through 2025-11-25) and `check-wait` waited out 180 s at "adoption
  wait starts". Every real-agent check's waits run `agentMcpGuard` over its `daemon.log` and fail at once with
  `AgentMcpMismatch`, naming both CLIs and both protocol versions. The pair is pinned once (next rule).
- **One set of CLI pins** (`agent-pins-one-source`). `scripts/agent-pins.json` pins Paseo, claude and codex for CI
  and the harness alike: the workflows install `$(node scripts/pins.mjs --npm)` and harness-slot runs what
  `node ~/paseo-harness/tools/install-agent-clis.mjs scripts/agent-pins.json` installed (it exits 97 on drift from the
  checkout's pins). 2026-12-13..17 they differed: the harness ran Paseo 0.15.4 with claude 2.1.220 (the newest CLI that
  speaks 2025-11-25; 2.1.221 asks for 2026-07-28), CI Paseo 0.15.2 with claude 2.1.300, so a real agent on CI's pins got
  no Paseo tools and no CI check noticed. Only a 0.15 host runs Wait's job cases: 0.16+ advertises its own background
  work and Wait steps aside. `tests/agent-pins.test.ts` fails on a workflow that pins a CLI itself or a pair whose MCP
  protocols don't meet (the `mcp` table in the pins file); `scripts/check-agent-tools.mjs` (test:install) fails unless
  the CLIs on PATH are the pins and a real claude agent on them lists every Follow-up tool.
- **A crashed worker fails the run.** `screenshots.mjs` checks the daemon's log after every shot (`daemonCrashes`:
  "Uncaught exception", a worker restart) and fails at that shot with the log line, not with timeouts after it.
- **A fictional host name, `dev-box`.** Paseo labels its host with `os.hostname()` (the phone header, `server_info`)
  and has no setting for it, and renders go into this public repo. `harnessEnv` puts
  `scripts/harness-hostname.cjs` first on `NODE_OPTIONS` (after a caller's `set` and `strip`), so every harness
  process's `os.hostname()` and `HOSTNAME` read `HARNESS_HOST`. `tests/harness-env.test.ts` fails when a harness
  process can read the real name.
- **Fictional names everywhere** (`no-real-names-in-renders-or-fixtures`). Fixtures use `acme-*` names (the project
  `acme-project`, the repository `acme/acme-poc`, `linear.app/acme`, `acme.slack.com`), never the company's. Every
  render path (`screenshots.mjs`) passes its page text
  through `assertNoRealNames` (`scripts/real-names.mjs`), which fails a shot naming the real hostname, its user, the
  company, its people, customers or ticket keys; `tests/no-real-names.test.ts` fails any committed file (PNG text
  chunks included) that does. Fixtures use fictional people and ticket keys (`ACME-123`, `APP-142`). The hostname and user name are read at run time (`os.hostname()`,
  `os.userInfo()`, skipped in CI), and the denied words are stored only as sha256 hashes of word tokens (names match only capitalised; ticket keys as a hashed prefix followed by digits)
  (text is split on `[a-z0-9]+`), so the denylist puts no plain text in the repo. Tests of the checker use an injected
  fictional denylist. The product files that still carry the company's configuration, and the tests that exercise
  them, are excluded by path (`EXCLUDED`) until the Q55 host-config PR moves that configuration into host settings;
  scripts that need the default-tracked repository read it from `shared/settings.ts` at run time.
- **Fake GitHub over HTTP, not only `gh`.** Follow-up reads GitHub over in-process HTTPS (`server/github-api.ts`); a
  fake `gh` on PATH only answers writes. A script whose daemon needs PR reads starts `fakeGithub({ dir, gh })` from
  `scripts/fake-github.mjs` and passes its `env` and `strip` to `harnessEnv`. The server answers each request with the
  script's fixture `gh` (GH_REPO set), and only for the owner's own token, resolved through an account map and a fake
  `gh auth token --user` like the real host. `harnessEnv` points `FOLLOW_UP_GITHUB_API` at a closed port by default,
  so a daemon never reads the real api.github.com. 2026-11-11: check-install's fake `gh` was bypassed after reads
  moved to HTTPS and the v2.0.0-rc.3 publish failed; `tests/harness-env.test.ts` fails on a script that fakes `gh` for
  a daemon without this. On loopback the worker also fetches a PR description's signed images from that fake (`/_signed/<host>/<path>`,
  `harnessImages` in `index.server.ts`; a handle answers `{ raw, type }` for bytes), so `screenshots.mjs --only prs-review`
  draws #2210's invented delivery-log screenshot as GitHub would, and its boxes (invariant 386): drawn in the viewer at
  1440 (a drag, then B and the arrows), pending under the image, sent and read back in Conversation, and the phone's
  viewer and docked composer, light and dark.
- **A fake GitHub checks variables as GitHub does.** Every GraphQL request a fake answers is first checked against
  the operation's own declarations (`scripts/graphql-vars.mjs`: `$number: Int!` must arrive as a number, `String!` as
  a string, a required one must be there) and refused with GitHub's `errors` reply otherwise: `scripts/fake-github.mjs`,
  `tests/support/fake-stats-github.ts` and the Pull requests page's `repoApi` stub. `RepoApi.graphql` sends every
  variable as a string, so a number goes into the query text (`detailQuery`); `tests/graphql-string-vars.test.ts`
  scans `server/` for any other declaration. 2026-12-09: the page's description query sent `$number: Int!` as "631",
  every fake answered it, and real GitHub refused it. A test's own `graphql` or `graphqlAs` stub goes through
  `checkedApi` (`tests/support/checked-graphql.ts`), which checks the same way; `tests/graphql-stubs-checked.test.ts`
  fails on a test file that stubs GraphQL without it.
- **Take a slot.** Every script that starts a Paseo daemon or a browser calls `await harness()` from
  `scripts/harness.mjs` before its heavy work, and starts daemons with `spawnDaemon`. `tests/harness.test.ts` fails
  when a script skips either. `harness()`:
  - Holds a machine-wide flock on `/tmp/paseo-harness-slots/slotN`. These are the same files as the VM's
    `harness-slot` shell wrapper, so the wrapper and the scripts share slots. `HARNESS_SLOTS` sets N (default 2).
  - Waits, with a single `waiting for a harness slot` line, while every slot is taken or while Paseo's working set
    is over 75% of its cap. The working set is `memory.current` minus `inactive_file` and `slab_reclaimable` for the
    `paseo.service` cgroup.
  - Exports `HARNESS_SLOT_HELD`. A run that already has it (under the wrapper, started by a script holding a slot,
    or shooting against another agent's held daemon with `HARNESS_SLOT_HELD=1`) starts at once.
  - Checks the `paseo` CLI first on PATH: prints `paseo X at /path` once, and exits 97 with
    `wrong paseo (X at /path); need >= <floor>` when X is below `requirements.paseo` in `paseo-plugin.json`. A stale
    CLI earlier on PATH otherwise fails deep in the run, as an unknown option. Runs already inside a slot skip this.
  - Turns local speech off, so harness daemons don't download a speech model.
  
  Daemons from `spawnDaemon` run in their own process group, which is killed when the script exits, including on
  SIGINT, SIGTERM and SIGHUP. Wrap other heavy commands (`npm run verify`, Playwright) in the shell wrapper.
- **Stop what you start.** Stop a harness daemon as soon as you're done with it. `npm run preview` keeps
  running, and holds its slot, until SIGINT or SIGTERM: run it in the background, and to stop it, send SIGTERM to that npm/node process.
  It then stops its daemon (`daemonPid` in `.preview-isolated.json`) and removes nothing else. Delete
  `.preview-isolated.json` and the temp root afterwards.
- **Isolated homes only.** The scripts create a temp root with their own `HOME`, `PASEO_HOME`, `CLAUDE_CONFIG_DIR`
  and `CODEX_HOME`. The exception is `check-wait`, whose agents read real Claude credentials from your
  `CLAUDE_CONFIG_DIR`, or `~/.claude`; that's read-only. Never use the
  developer's `~/.paseo`, the live daemon, or a live plugin install. Synthetic workspaces, agents and PRs only.
- **Cap heavy scans.** Run scans or the scale check in a memory-capped scope, e.g.
  `systemd-run --user --scope -p MemoryMax=4G npm run test:scale`.
- **Live model calls** (`check-wait`) cost a few cents. Re-run single cases with
  `npm run test:wait-live -- --cases message,failure`.

## Waiting in tests

A test waits on an event, never on time (`a-test-waits-on-the-event`). Wait for what async work saves or does with
`until` (`tests/support/until.ts`: polls a condition, fails with its label after a budget sized for a loaded CI runner),
or join the work's own promise; never a fixed sleep before reading it, and never a poll that gives up after a few
hundred milliseconds. Both pass on an idle machine and fail under load (2026-12-01: agent-commands' "a slow Paseo never
holds the reply" waited 20 ms for a save and failed CI run 46320285886). `tests/fixed-waits.test.ts` counts every
file's fixed waits against a list that says why time itself is the point there (mtime resolution, a window where
nothing may happen, a fake's own duration, flushing renders inside `act`); a new one fails until it waits on the event
or is listed with its reason.

A Wait job's receipt is waited for the same way: `settled` in `tests/wait-jobs.test.ts` calls `wait_for_job` again until
the outcome isn't `still_pending`, never a fixed ceiling. A job a test stops runs its sleep as `sleep & wait`, which a
trapped signal interrupts at once: with a foreground sleep, a stop that landed while bash forked it never reached the
sleep, and bash ran its trap only once the sleep ended (2026-12-05, #527: `still_pending` after 5 s, settled at 8 s).

## Files test processes share

Every test file runs in its own `node --test` process, so a file one test writes may be read by another process at the
same moment (`a-shared-file-is-written-whole`). Client code bundled for Node (stores, panels, the pill, Home's list)
goes through `tests/support/node-bundle.ts`: `importNodeBundle` writes the React Native stub and the bundle under
`node_modules/.cache/<tag>/` named by a hash of their contents, each by temp file + rename (`writeFileAtomic`,
invariant 351), and prunes keys nobody used for an hour. Never `writeFile` a stub or set esbuild's `outfile` there: a
process that truncated a shared `stub.cjs` while another's esbuild read it bundled an empty stub (2026-12-16, "Cannot
read properties of undefined (reading 'OS')" in CI only). The generated files `tests/hermetic-env.mjs` builds while
other test files may import them (`scripts/build.mjs`'s sources, the settings index, the list fingerprint, the
invariants index) are written with `writeFileAtomicSync` (`scripts/atomic-write.mjs`, the sync twin for plain-Node
scripts). `tests/shared-cache-writes.test.ts` fails on a writer that does either in place.

## Screenshots

`npm run shots` (`scripts/screenshots.mjs`) re-shoots every README image from the current UI. Run it through the
harness slot:

```sh
PLAYWRIGHT_CORE=<playwright-core dir> CHROMIUM=<chromium binary> ~/paseo-harness/tools/harness-slot npm run shots -- --out <dir>
```

- **What it does.** Starts one isolated daemon (the packed plugin, the fixture provider, the web UI, a fake `gh`, and a
  fake `mcpproxy` that confirms a few Linear keys so Linked items render),
  seeds synthetic workspaces through Follow-up's own RPCs and scripted fixture turns, shoots with headless Playwright,
  and stops the daemon on success and on failure. It needs the Paseo CLI 0.15.x.
- **Deterministic.** Fixed seed data and fixed clocks: the daemon and worker run with a shifted `Date` (a preload),
  and the browser's clock is frozen with `page.clock`. The server id is fixed and project ids come from a counter, so
  the sidebar's project avatar keeps its colour. Two runs give the same images. It waits on UI states, not
  sleeps.
- **Report a bug… (`--only home --report-panel-review`).** Review evidence, not README images:
  the panel's ⋯ with the entry, the row menu on a phone, the sheet already about the workspace, and the dry run the
  agent shows before any yes (`scripts/report-preview.ts`: the real Reporter and Follow-up's adapter on a fictional
  workspace, offline, the environment rows fictional; nothing is filed). Desktop and phone, light and dark; every shot
  fails on horizontal overflow.
- **Synthetic only.** `example/app`, made-up people (Dana, Ravi), Linear-style keys (`APP-142`, `WEB-17`). Never real
  repos, names, channels or anything from a real Paseo home. This is a public repo.
- **Shots** (`follow-up-<shot>.png`, into `--out`, default `docs/screenshots/`): `setup`, `home`, `panel`,
  `questions`, `pill`, `pr-sheet`, `phone`, `whats-new`, `linked-items` (the Linked list open over Home's detail) and
  `sidebar` (Follow-up's sidebar view on Paseo 0.16, cropped to the sidebar; shoot it alone with
  `HARNESS_PASEO=newest`). Review shots (not in the default set): `put-in-chat` (Paseo 0.16 or later: the question's actions
  row on the dialog, phone and pill, then the chat's card right after Put in chat and after the message is sent). `--only a,b` shoots a subset. Home is reached with
  `scripts/ui-home.mjs`, which fails the shot instead of shooting the wrong page.
- **Numbered lines.** Agent text and a card's numbered questions render "3. Words" as a Markdown list item, so the
  number is drawn apart from the words and `getByText("3. Words")` never matches. Match such a line with
  `numberedLine(3, "Words")` (`scripts/numbered-line.mjs`, invariant 976); `tests/numbered-line.test.ts` fails on a scene text
  matcher that spells the number and the words as one string.
- **Theme.** Dark for desktop shots, light for the phone shot; `--scheme dark|light` overrides both.
- **Wide screens** (invariant 301). Every desktop shot (one as wide as the 1440×900 desktop) is shot again at each
  `--wide` size, default `2000x1050` (`--wide 2000x1050,2560x1440` for more, `--wide none` to skip), saved as
  `<shot>-w<width>`. The drive runs with the desktop size widened, and a drive's own 1440-wide size (a tab, a tall
  window) becomes the wide one. `--wide-themes both` adds the other theme (`-light`, `-dark` suffixes) for an audit. A wide copy's
  log lines start `[shots w2000]`. Check sideways scroll with `scrollsSideways(page)`, which reads the window the page is
  drawn in; a size constant (`TAB.width`) flags every wide copy.
- **README images and plugin media.** `npm run shots:readme` (`scripts/readme-shots.sh`) re-renders every README image,
  the plugin page's `media` slides and the [guide](guide.md)'s phone and sidebar shots, into `docs/screenshots/`:
  `home` and `phone` on Paseo 0.15, `sidebar` on the pinned newest Paseo CLI (`HARNESS_PASEO=newest`: agent-pins.json's `newestPaseo`), then the
  `frames` and `assistant-frame` sets on the same CLI. `assistant-frame` shoots the Assistant's chat beside Today. `frames` shoots 1600×900 light/dark pairs of the real app in context
  (`follow-up-frame-<name>-{light,dark}.png`, the README's `<picture>` pairs), Catch up on a phone
  (`follow-up-catch-up-phone-{light,dark}.png`), and `slide-*` crops of one element each at 8×. The cover source captures Home through
  the Sending and Working groups. `scripts/cover.mjs` then composes the 16:10 slides (1920×1200 at 2×,
  `follow-up-slide-<n>-<name>.png`): the cover carries the headline
  and the purpose line (`--headline "a|b"`, `--subline`, or `COVER_HEADLINE`/`COVER_SUBLINE`), each other slide a
  short feature headline, one plain line and its crop filling a sheet of one width (a tall one runs off the
  slide's bottom), to read on Paseo's 288×180 tiles. Every slide is dark: its screen in Follow-up's dark theme on a
  violet-black ground with a faint grid. `paseo-plugin.json`
  `media` lists the slides, cover first, so they ship in the npm package; the demo video sits right after the cover as an absolute jsDelivr URL pinned to a commit, because the npm package leaves the video out (a relative path would point into it), and the README links the video's poster; nothing at runtime reads `docs/screenshots/`, and the README, the guide and the release notes load their images from GitHub, so `package.json` `files` ships the slides (`follow-up-slide-*.png`) and nothing else from that folder. Everything goes through `harness-slot` and is
  shown as the latest stable tag. Re-run it whenever Home's rows, the panel's copy or the fixture change, then read
  every image, and each slide at 288×180, before committing.
- **Gallery.** `npm run shots:gallery` (`scripts/gallery-shots.sh`) re-shoots `docs/screenshots/gallery/`: the
  `gallery` set (Home, the decision card, the panel, the pill, the PR sheet, Catch up, Settings, Dispatch, the Assistant asked
  from Home's search, setup, and the sidebar view on 0.16+), desktop light and 390×844 dark, plus What's new, in one run
  on the global Paseo CLI. A second run, on the pinned Paseo, shoots the pull request beside the view (`pr-beside-*`, the
  `pr-in-place` scene; `-- --shot pr-in-place` runs it with nothing else). Files are named `<surface>-<desktop|phone>-<light|dark>.png`, and
  `scripts/gallery-index.mjs` rewrites `INDEX.md` (what each shows, its size and the commit it was shot at). The
  gallery stays out of the npm package (`package.json` `files` ships only the slides). AGENTS.md has the rule for keeping it current.
- **Click timing (`--only snappy`).** Times every step in `scripts/snappy/steps.mjs`, from the pointer or key event to the
  first change in the page's text or aria state, and to the step's final state (`scripts/snappy/probe.mjs`). Each pass
  delays every WebSocket frame by `SNAPPY_LATENCY` ms each way (default `0,150`: local, and a remote client over the
  relay at about 300 ms round trip). `SNAPPY_ONLY=<regex>` runs some steps. It writes `snappy.json` to `--out`. The
  `tick` steps click while a tick reads a slow GitHub (`gh-fixture.json.delay`: every fake `gh` call waits that many ms,
  marked in `gh-fixture.json.inside/` while it waits, `scripts/snappy/gh-delay.mjs`), and wait for a call to enter that
  delay before the click and for the tick to leave it, never a fixed sleep. A surface whose steps change the server
  lists the workspaces they change in `keep`, put back before every surface pass (`scripts/snappy/keep.mjs`: followed,
  title, Auto-send, Important), or says in `once` why it can't be (the Pull requests page: the worker keeps an Auto-merge outcome
  10 minutes), and is then measured in the first pass only. A final state that never shows is a FAIL with `doneError`
  on its result, never a quiet `done: null`. Each of these scripts has its types beside it (`scripts/snappy/probe.d.mts`,
  `keep.d.mts`, `gh-delay.d.mts`, `steps.d.mts`) for `tests/snappy-audit-tools.test.ts`. A review tool for now; the 2026-12-21 audit's numbers came from it.
- **Compression.** Both scripts source `scripts/shots-optimiser.sh`: with no `pngquant` or `oxipng` on PATH and uv's
  `uvx` available, a shim runs PyPI's `pngquant-cli`, so shots are taken at 2× and compressed.
- **Demo video v2.** A take recorded and edited from one shot list, in Remotion (`video/`, its own package: never in
  the plugin's dependencies or the npm package). The shot list lives in `scripts/demo-video-v2.mjs`: each beat starts
  a shot with the UI it frames (`shot`, `frame`: real element boxes), holds still while the camera settles, then acts
  inside that frame with time to read. The edit (`video/src/Demo.tsx`) plays the shots: one framing per shot, only
  ever the whole window or the Follow-up pane edge to edge (the pane when every box of the shot fits above the
  caption), eased over 1.6 s, with an eased pointer, click rings and captions that animate word by word. Two steps,
  both through `harness-slot`: `npm run video:v2:take -- --as-version <stable>` (the bare app at 2560×1600 and
  `take.json`: pointer path, presses, beats, the Follow-up pane's box and the shots, into `video/public/take/`), then
  `npm --prefix video ci && (cd video && node render.mjs)` (renders in 90-frame chunks, each a fresh browser with a timeout and retries, because one long render livelocks on a busy VM; writes `follow-up-demo-v2.mp4`, `-poster.png`, `.webp`,
  a review frame every second and `contact-sheet.png` to `video/out/`; `node stills.mjs <seconds…>` renders single
  frames, `npx remotion studio src/index.ts` previews). Needs `PLAYWRIGHT_CORE` and `CHROMIUM` (the render uses
  `CHROMIUM` too) and, for the take, `FFMPEG` (video/'s `ffmpeg-static` works). The committed copies sit in
  `docs/screenshots/` (`follow-up-demo-v2*`, kept out of the npm package: `files` ships only the slides from that folder), review frames
  and the contact sheet in `docs/evidence/demo-video-v2/`.
- **`--whats-new-review`** (review evidence, not README images): the sheet after a minor update (`2.0.1` to `2.1.0`,
  this repo's own section) on desktop and phone, and Settings → General's "Show What's new after updates" switch on
  and off (set through `set_updates`), desktop and phone, into `--out`.
- **What's new** is shot after a reinstall as the CHANGELOG's newest stable over the stable before it
  (`whatsNewStables`), opening at the newest version with its Installed pill. A `## 2.0.0` stand-in is added when the
  CHANGELOG has none; `--whats-new-changelog <file>` uses that file instead. `--whats-new-all` adds light and phone,
  an older version a scroll down (`whats-new-older*`), the end, and the Installed pill under a made-up next minor the
  updater offers (`whats-new-pending*`, from Settings' Release notes, through the `updates-demo.json` override that
  `FOLLOW_UP_UPDATES_DEMO=1` turns on for `--only whats-new` runs).
- **Size** (aim under ~300 KB each). With `pngquant` (lossy palette) or `oxipng` on PATH, shots are taken at
  deviceScaleFactor 2 and optimised. Without either, desktop shots use deviceScaleFactor 1.25 and Playwright's own PNG
  (the phone shot stays at 2). `--scale <n>` sets the desktop factor.

## UI

Render every state you touched with headless Playwright against `npm run preview`: desktop and 390×844, light and
dark, no horizontal overflow. Run `/impeccable critique` and apply its findings.

Menu visibility regression (invariant 134): run `scripts/screenshots.mjs --only menu-bounds` through `harness-slot`
with `HARNESS_PASEO=newest`. Desktop light/dark captures put the row menu near the sidebar's top and bottom and reserve
64 px for a synthetic host footer sibling. `menu-bounds.json` records hit testing of each menu item's center: the
run fails when host chrome covers an item or it is offscreen. `--menus-before` restores `client/` from
`--menus-baseline-ref` (default `origin/main`) only in the isolated packed plugin and captures the old behavior without
asserting it passes. PNGs are review artifacts and are not committed.

`node scripts/screenshots.mjs --only pr-now` renders the PR fallback on Panel and Home, own and other repositories,
in review and checks running, desktop and phone, light and dark. Its git project and PR data are fictional.

Add `--pr-now-revision` to capture the checks-running panels for both repositories and themes, Home desktop
in both themes, and Home phone dark (the gallery pair). The capture also checks the actual PR row agrees with the agent line.

`node scripts/screenshots.mjs --only question-links` renders the chat's card for a needs_you that points at three
questions with their notes and links, a card a newer one replaced opened with Show original
(`one-answer-flow-for-every-question`), and the panel for a fork PR whose required checks never ran
(`checks-say-what-they-are-doing`), desktop light and dark and phone dark. It fails when the card drops a link or the
panel calls the checks running.
