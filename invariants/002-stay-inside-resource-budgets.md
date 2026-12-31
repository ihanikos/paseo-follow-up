2. **Stay inside resource budgets.**
   - One worker process, and no process per agent or per job.
   - No polling while the app is hidden.
   - Background work (scans, auto-sends, AI jobs) waits while the governor reports the VM constrained
     (Paseo's cgroup working set ≥ 75 %, file cache not counted: invariant 1583; or pressure). A read the developer starts is not background work (invariant 106).
     A reminder that is due goes at constrained to an agent already loaded, one at a time, never at critical (invariant 121).
   - Extras stop at critical (≥ 85 %).
   - `test:scale` budgets (the gate in `verify`), on the realistic seed (`--realistic`: 140 workspaces, ~280 agents,
     three PRs with full snapshots per workspace, a fake GitHub with live-sized PR bodies): **`REALISTIC_PEAK_BUDGET_MB` peak RSS**
     of the worker's cold start (VmHWM 30 s after it appears, so the cold-start tick counts), judged as the median of
     `PEAK_COLD_STARTS` (5) starts on the same seed (`peak-is-judged-on-several-cold-starts`, `peakVerdict`; 341: CI's
     median 329 plus 4 standard deviations of CI's own judged medians, at least `MIN_READINGS` of them, checked
     against `tests/fixtures/ci-judged-peak.txt` and `ci-peak-rss.txt`; 2026-12-09 `gates-never-fail-their-own-readings`:
     starts in one run share their runner, so the independent-starts spread, `medianSpreadMb`, understated it and the
     gate failed ~1 run in 150 on noise. Main's level is watched by `peakDriftVerdict` in scale-drift). 2026-12-06 it was re-derived for 2.7.0's
     intended code cost, not noise: paired probes on the same runners read the 11-30 tree 313 (its fixture's level),
     beta.0 316.5, beta.4 321, beta.11 329.5 and main 324.5, and what grew is code (the worker bundle +13 %, the
     retained heap +5 MB of source, compiled code and native, no single merge). One start is allocator luck
     (2026-11-30: one run's five starts read 314-324 MB); judged on one start the gate never failed at a steady level
     but caught 2026-11-28's real +13 MB step in only 7 of 58 runs, so a regression looked like a flake. When CI's level
     moves without the code (2026-11-30: e663533b read 308, then 314-317 hours later), the budget is re-derived from
     readings at the new level, with the probe that shows the old code moved too.
     **Seed dates are ages** (`seed-dates-are-ages`): every date the harness seeds (merged PRs, review comments, due
     dates) is an age from the run's start, never a fixed day, or the measured cold start moves with the calendar.
     **`REALISTIC_IDLE_BUDGET_MB` idle RSS** (254.3: CI's in-phase median 242 plus `IDLE_SPREAD_SDS` (3) times the readings' spread above it, `scripts/scale-budget.mjs`, checked against `tests/fixtures/ci-idle-rss.txt`).
     **The idle budget measures the side it guards** (`idle-budget-measures-the-side-it-guards`): the gate fails only
     high readings, and a settle in or just before the window only pulls one down (40-60 MB), so the budget's spread is
     the readings' RMS distance above their median (`upperSpreadMb`), never the plain SD, and the drift limit's is
     1.4826 × MAD (`robustSdMb`). 2026-12-10: settled runs widened main's plain SD 5.7 → 7.6 while the high side
     tightened (4.6 → 3.6); the plain rule would have raised the budget to 261, where a +20 MB regression fails 1 run
     in 10. Guarded by `tests/scale-budget.test.ts` (10 % more settled runs move the budget under 1 MB; the plain rule
     15).
     **Readings count every attempt** (`readings-count-every-attempt`, `runAttempts`): a re-run replaces the attempt
     GitHub shows, so reading only the latest dropped the very attempts that failed (2026-12-04: #492's 248 hid behind
     its re-run's 236) and the derived spread never saw its own tail. **The idle reading names its settles**
     (`idle-reading-names-its-settles`): the worker's HeapSettler drops RSS ~40 MB when it runs (harness: 233 → 193 MB
     inside a 240 s window), so `scale-diag` carries `idleSettles` (seconds from the window's start, and the drop) and a
     low reading can be told from a settled one (`idleInPhase`); invariant 474 keeps settles out of the window.
     **The idle budget follows main** (`idle-budget-follows-main`): CI's `scale-drift` job (every push to main,
     `scripts/scale-readings.mjs --drift`) fails when main's latest `DRIFT_WINDOW` (15) forced floors
     move past `FLOOR_DRIFT_LIMIT_MB` either way, each against its own kind's level, early or late
     (`drift-reads-the-forced-floor`, invariant 404); the idle medians are printed beside it. Then find what grew,
     or, for an intended cost or a runner shift, re-derive from readings after the step (`scale-readings.mjs --since
     <date> --branch all --write`).
     2026-12-10: main crept 231 → 238 with no code step: paired probes read the 12-04 tree the same as main on the same
     day's runners (236 vs 236 in verify's context, 12 each) while the peak followed the code; re-derived from main's
     43 readings since 2026-12-09 10:18 UTC.
     2026-11-25 to 12-01: main stepped 217 → 222 (the seed's Progress runs) → 230 (agent cards), each step under one
     run's noise, and PRs that changed nothing failed the 235.4 budget by chance (236-238),
     both read with the daemon on the live host's allocator env (`LIVE_MALLOC_ENV`, the `MALLOC_*` lines of Paseo's env
     file), which `test:scale` always sets (`scale-runner-facts`): without it glibc's arena count is a race in the
     cold-start tick, and on 2026-11-23 it moved CI's plain peak 25-35 MB (312-335 vs 299-312 on the same runners), so
     the gate failed on noise and local runs, which inherit the env, never saw it. Every run prints a `scale-diag` line
     (CPU, kernel, arenas, the peak's anonymous/file split); a budget is re-derived from readings, never raised to absorb
     noise, and `--retain-mb <n>` is the synthetic regression that proves it still catches growth; and
     **`REALISTIC_CPU_BUDGET_PCT` idle CPU** (3.44 %: CI's median 2.0 % plus 4 SDs of its 608 readings,
     `tests/fixtures/ci-idle-cpu.txt`, 2026-12-09; it was a typed-in 3 %, 2.8 SDs over main, and failed the v2.7.4
     publish at 3.2 %), **2 idle daemon requests a minute**. Measured 2026-11-12 (two runs): peak 262–264 MB (a ~2 s cold-start
     tick that changes and validates every workspace once), idle 198–200 MB and flat, CPU 1.3–1.4 %, 1.3 requests a
     minute; the bare plugin process is ~120 MB. Headroom (~15 % peak, ~20 % idle) covers live's extras the seed lacks
     (archived agents, real transcripts, AI jobs) and CI noise. The old 240 MB budget was checked on an empty-workspace
     seed and only after start-up, so a 450 MB live worker passed it.
   - `test:scale:live` (PR CI, the `scale-live` check of `.github/workflows/scale-live.yml` beside `verify`, on a PR once it is ready for review and labelled `ready-to-merge`, `scale-live-waits-for-ready`, `follow-up-leaves-runner-headroom`): the same budgets on the **live-sized** seed
      (`--live-sized`: plus one 153-PR workspace and a live-shaped 120 KB inbox) after a 180 s **busy window** (awake
      agents end 20 turns a minute
     with live-sized timelines), plus **busy-window growth** under `BUSY_GROWTH_BUDGET_MB` (`scripts/scale-budget.mjs`).
     The idle window starts drained (`drainState`): no awake agent running, no worker timeline read for a tick plus a
     margin (`DRAIN_QUIET_MS`) and the directory's due re-read done (at most `DRAIN_BOUND_MS`), so the busy window's
     tail doesn't land in the idle rate. Plain `test:scale` drains after its send phase the same way (`drainPlan`): no
     agent it sent to running, and no timeline read or directory re-read for `SEND_DRAIN_QUIET_MS` (a dirty re-read's
     whole wait, `DIRTY_REFRESH_MS` plus a tick), because nothing marks when that re-read is due. 2026-11-16: a late
     send's turn and reads landed in its idle window, 5.3 requests a minute against 2.
     It judges its own derived memory budgets (live-scale-enforces-its-memory, invariant 1099: `LIVE_IDLE_BUDGET_MB`,
     `LIVE_PEAK_BUDGET_MB`, from main's own live readings) and reports busy growth, CPU, requests and drain
     (`--report-only-budgets`; dormant wakes, unsettled sends, pages, the feed and burst-return still fail). Before
     2026-12-20 it reported every budget: 2026-11-13 the busy window sat at 322–352 MB idle on beta.4, main and the
     memory fix alike, ~100 MB JS heap and ~220 MB native. Never loosen a `test:scale` budget to pass it.
   - **Budgets judge the typical cost** (`scale-budgets-judge-the-typical-cost`): an idle budget reads the idle window's
     median, because RSS there is a GC sawtooth (main swung 17 MB between runs; CI once peaked at 279 MB over a ~215 MB
     median). One sample decides nothing, the peak included (the median of several cold starts); the lifetime VmHWM and the idle peak are still reported.
     The send phase's bound comes from the worker's send schedule (`SETTLE_MS`, `POLL_IDLE_MS`, `NO_PROGRESS_CAP`) plus
     a named margin, timed from the worker loading the seed, never a literal that equals a normal run's length.
     Guarded by `tests/scale-budget.test.ts`.
   - **Text tables load on first use** (`text-tables-load-on-first-use`): every `shared/text/<area>.ts` table is
     `texts(() => ({ ... }))`, built the first time a string is looked up (`englishText()`, `textNotes()`, `english`),
     never when a module loads. The worker imports `shared/i18n.ts` for the few strings it shows on request (the tool
     policy note, the row menu, the Language check), so its start evaluates no UI text. 2026-12-15: two text-only
     merges (#798, #806) and the import that made i18n a lazy-init module in the worker (#797) moved CI's judged peak
     from ~335 to ~345 MB, and peak-follows-main failed on main. Guarded by `tests/text-tables-lazy.test.ts` and
     `test:scale`.
   - **A tick copies the state at most once** (`a-tick-copies-the-state-at-most-once`): per-workspace writes copy one
     workspace, a tick saves and runs `onChanged` once (`Store.batch`), an untouched workspace isn't copied or
     re-checked, and a save validates only changed workspaces. Per-tick work never scales with workspaces × agents.
     See [docs/architecture.md](docs/architecture.md); guarded by `tests/tick-copies.test.ts` and `test:scale`.
   - **Start-up commits once** (`start-up-commits-once`): the worker's start-up mutations (recovery, every one-time
     migration, history pruning) run inside one `Store.batch`, so state.json is scheduled and `onChanged` (scopes for
     every workspace, the inbox's questions pass, the feeds) runs once for all of them, never once per migration. A
     host that hasn't run them (an upgrade, and every cold start of `test:scale`'s seed, which records none) otherwise
     pays a whole commit per migration in the start-up peak. 2026-12-06/07: two new migrations (drop-unsent-answers,
     the pointer fold) moved CI's judged peak 328 → 333-334 MB; a seed that already recorded one read 5 MB lower on the
     same code. Guarded by `tests/start-up-commits-once.test.ts` and `test:scale`.
   - **Start-up collects before the first tick** (`start-up-collects-before-the-first-tick`): once start-up's state is
     loaded and its migrations are committed, the worker runs one full collection before the queue and the first tick
     start. Whether V8 began marking during the load was otherwise chance: under CI's capped young generation start-up's
     promotions land at V8's first old-space limit, so cold starts split into two groups ~12 MB apart (2026-12-16/17:
     231-240 against 243-255 on one runner), and the same-runner round's peak pairs disagreed (#965, #1010). With it
     every start takes one path (228-238), and the users' uncapped start peaks ~60 MB lower (325-337 to 264-274).
     Guarded by `tests/start-up-collects.test.ts` and `test:scale`.
   - **A nudge costs its workspace** (`a-nudge-costs-its-workspace`): a nudge (turn end, action, tool) reads, observes
     and discovers only its workspaces. Discovery there rescans only their dirty agents, from the turn read already kept
     (`TurnTimeline.since`, no daemon request) or, without one, with the nudge's own read of that agent, so nothing is
     left for the idle window; it writes with `mutateWorkspace`. The timer's tick still discovers everything. Run Y, 2026-11-13 (CI live shape): every nudge ran
     discovery over all 140 workspaces and a whole-state copy, and V8's committed pages grew 87 → 165 MB. Guarded by
     `tests/nudge-costs-its-workspace.test.ts` (20 nudges of 1 of 140; idle ticks after the turns read no timeline).
   - **A send never clones the whole state** (`a-send-never-clones-the-whole-state`): a send, its acknowledgment, an
     answer's delivery and every agent turn event write only the workspace they are about (`mutateWorkspace`,
     `server/turn-events.ts`), never walking all of them, and a whole-state `mutate` keeps unchanged workspaces'
     objects so a save validates only what changed. Guarded by `tests/send-clones.test.ts` and `test:scale`.
   - **A mutation copies only what it changes** (`a-mutation-copies-only-what-it-changes`, which generalises
     `a-send-never-clones-the-whole-state` to every store): a store's mutation works on a copy-on-access draft
     (`server/cow.ts`): reading copies nothing, an item is copied only on its first real write, and **a write that
     changes nothing isn't a write** (setting a field to the value it has, or deleting one that isn't there: no copy,
     no stringify, no zod, no flush). Unchanged items keep their frozen objects, only what changed is validated, and
     the store serialises once per real write. Every JSON writer in `server/` uses it or carries an exemption with a
     reason. Guarded by `tests/inbox-copies.test.ts`, `tests/store-copies.test.ts`, `tests/discovery-noop.test.ts`
     (a discovery tick that finds nothing new copies nothing) and `test:scale`'s busy window.
   - **A mutation costs what it changes** (`a-mutation-costs-what-it-changes`): a mutation allocates for the entries and
     fields it changes, never for the size of the store. `finish()` reads only the ids a draft wrote, copied or deleted
     and copies a record once, only when one changed; `plain()` copies only a part that holds a view. A field only ever
     read whole and replaced whole drafts as cow kind `frozen` (the saved, frozen value; readonly in its type), and the
     store validates only the items a replacement adds (`InboxState.briefOrigins`, capped at `BRIEF_ORIGINS_MAX`). A
     caller that can tell from the frozen snapshot that nothing is due drafts nothing (`questionsChanged`, like `tick`).
     2026-11-14 (2.0.2-beta.0, live mix): the inbox was the worker's top allocator, 160 of ~600 MB per 5 min; a turn
     allocated ~900 KB in the inbox, 685 KB of it re-copying the 500-item briefOrigins log, now ~94 KB. Guarded by
     `tests/inbox-mutation-cost.test.ts` (100 turns on a live-sized inbox ≤ 200 KB each; a no-op ≤ 50 KB).
     The write too: `InboxStore.write` writes `inbox.json` as parts (`writev`) from cached UTF-8 bytes per saved,
     frozen value (each entry and top-level field), so a write encodes only what changed, and the file is byte for byte
     `JSON.stringify(state)`. 2.0.2-beta.1 live mix: the whole-inbox stringify was 26.5 of the inbox's 76 MB per 5 min;
     a one-entry change and its write now allocate 93 KB (main 181). Guarded by the same test (byte-identical after a
     mix of changes; ≤ 130 KB a write).
   - **An alloc budget reads the same under load** (`an-alloc-budget-reads-the-same-under-load`): an allocation budget
     measured with V8's sampling heap profiler reads the least-noisy of several rounds (`tests/support/alloc-sample.ts`,
     the one helper every such test uses), never a median or a mean. The profiler counts the whole process, so a timer
     (`tests/hermetic-env.mjs`'s 1 s orphan check, ~10 KB a tick), code not yet optimized, or another test's leftovers
     add to whichever rounds they land in and never take away; a loaded machine stretches the rounds and more of them
     catch it. 2026-12-16: the 130 KB write budget read 81-102 idle and failed the captain's gate on every PR at load
     15-20 (the median of 5 moved once 3 rounds did). A failure message lists every round. Guarded by
     `tests/alloc-sample.test.ts` (foreign allocation in 6 of 7 rounds leaves a fixed call's reading at its own cost).
   - **A derived view is built when it is read** (`a-derived-view-is-built-when-read`): a view only one reader uses is
     built for that read, never on a timer in case it is read. The Overseer's digest (`Overseer.writeDigest`) is built
     when the Overseer's turn starts (`agent.turn_started`), at start() and recreation, and by a 10-min backstop
     (`DIGEST_BACKSTOP_MS`) that bounds how old the hook's fallback can be. Its prompt hook (`freshDigest`,
     `server/agent-hook.mjs`) takes a build newer than the last one it consumed and under 5 s old, else polls 100 ms
     for up to 1.5 s, then uses what is there. 2026-11-14 (main db5f455, live mix): the 15 s inbox tick rebuilt it
     from the whole Home model, 2.7 MB at 139 workspaces, ~55 of the worker's ~480 MB per 5 min, for a file nothing
     else reads. Guarded by `tests/overseer.test.ts` (`a-derived-view-is-built-when-read`).
   - **An ack never waits on the disk** (`an-ack-never-waits-on-the-disk`): no client RPC's reply waits on an fsync,
     and no read queues behind a write in flight. `reviewers.json`, `agents.json`, `pr-workflow.json`,
     `client-time-zone.json`, `hosts-seen.json` and `inbox.json` keep their value in memory (validated before the reply) and save through `WriteBehind` (`server/write-behind.ts`),
     outside the mutation queue like `Store.flush`: ordered, coalesced, temp + fsync + rename. A failed write logs and
     retries with backoff, and from the third attempt shows on the worker's error line until it lands; stop flushes
     them. `state.json`'s batched write (`Store.flush`) retries and reports the same way. A crash before a write lands loses that save, as for `state.json` and `inbox.json`. 2026-11-13/14 CI:
     `follow.inbox-list` waited 664 ms behind an `inbox.json` write, `follow.save-reviewers` 1458 ms on an fsync.
     2026-12-24: `follow.hosts-seen` took 563 ms on a busy disk; its file had no fsync, so the slow-fsync test never
     saw it wait.
     Guarded by `tests/rpc-ack.test.ts` (every fsync 2 s slow) and `tests/ack-disk.test.ts`. A test that asserts a
     save is still pending holds the store's window open (`delayMs`, `HELD`), so only `flush()` or the worker's stop
     writes it: the default 0 ms window writes on its own while the test awaits (2026-12-20 CI: "both saves are still
     pending" failed on a loaded runner).
   - **A fast failure is not an acknowledgement** (`ack-timing-observes-slow-give-ups`): RPC timing tests count
     every slow dependency that gives up before declaring an exemption stale. Black-hole sockets consume incoming
     bytes without replying, so peer disconnects reach the close counter even after a handshake was sent.
     Guarded by `tests/hanging-host.test.ts` and `tests/ack-ratchet.test.ts`.
   - **A list answer serializes only what changed** (`a-list-answer-serializes-only-what-changed`): `ListCache`
     (`server/list-cache.ts`) skips a workspace whose frozen object is the one it last serialised, so a state change
     stringifies only the workspaces it touched, never every tracked one. 2026-11-13 (run W, live copy under live
     load): every change stringified all 1.4 MB of tracked workspaces, 23 MB of garbage every 5 minutes. It keeps each
     entry's digest to see a change, never its JSON (1.0 MB of a 1.9 MB cache at 140 workspaces, 2026-12-21). Guarded by
     `tests/list-cache.test.ts` (1 of 150; no field holds a workspace's JSON).
   - **A list carries only what lists draw** (`a-list-carries-only-what-lists-draw`): `follow.list` and the
     workspaces feed send each workspace's list form (`shared/list.ts`), never its detail. A surface that draws detail
     (the workspace view, the PR sheet, the question sheet) reads the full workspace with `follow.get`
     (`useWorkspace`); the list copy only tells it when to read again. A surface holding both copies (Home's open row, the
     pill's popover) draws the newer (`openRowCopy`), and a sheet waiting on the read closes with the error toast if
     the read fails (`useDetailGate`), never a click that does nothing. Agent tools read the stored workspace. List
     views take `ListWorkspace`, so reading a dropped field there doesn't compile. A full reply on the live-sized seed
     stays under `LIST_REPLY_BUDGET_KB`; settled history leaves as counts (invariant 900, `a-list-carries-live-work`).
     Guarded by `tests/list-reply-budget.test.ts`, `tests/open-row-copy.test.ts` and the type check.
   - **The inbox writes at most once per window** (`the-inbox-writes-at-most-once-per-window`): the worker's
     `InboxStore` holds a real change in memory, where every reader in the worker reads it, and writes `inbox.json`
     once per `INBOX_WRITE_MS` (2 s) for all of the window's changes; stop flushes it, so only a crash loses at most
     the window. Nothing outside the worker reads `inbox.json` (the MCP bridge and the CLI ask over RPC, the hooks read
     `brief.json` and `scopes.json`, onboarding checks only that it exists); a new direct reader must accept being up
     to one window behind. 2026-11-13 (run W): about two whole-inbox writes (133 KB) a turn, 54 MB of garbage every 5
     minutes. Guarded by `tests/inbox-write-window.test.ts`.
   - **A timeline entry is read once** (`a-rescan-reads-only-new-entries`, `a-turn-end-reads-the-turn-once`,
     `a-turn-s-timeline-is-read-once`): every reader of a turn shares one cursor per agent (`server/turn-timeline.ts`).
     The turn start reads what's new since the agent's last read (the prompt), the turn end reads what's new since
     then (the turn, one request up to 100 entries), shared by the engine and the inbox (`turnItems`,
     `server/inbox-directory.ts`), and discovery's rescan after it takes that read instead of fetching it again. A
     running agent's rescan reads forward from its cached cursor (`direction: "after"`), never a fixed newest page.
     Without a cursor (first turn after start-up, a new epoch, a gap) a turn read goes back from the tail to the turn's
     prompt, at most `TURN_READ_CAP`. Run T, 2026-11-13 (live copy, 20 turns a minute of 31 entries of 8 KB): 3.2
     reads and ~125 entries fetched per turn before; 2 reads and its own entries after. Guarded by
     `tests/turn-read-once.test.ts`, `tests/incremental.test.ts`, `tests/turn-read.test.ts` and `test:scale`'s busy
     window.
   - **A running worker holds one daemon connection** (`a-running-worker-holds-one-daemon-connection`): nothing
     closes the shared connection for being unused; only stop, a drop or `SHARED_CLIENT_MAX_MS` replaces it. No idle
     bound is safe: the loop waits `TICK_MS` after a tick ends, GitHub reads follow a tick's daemon calls, and a paused
     tick calls the daemon not at all (2.0.1-beta.7 live: a tick-plus-10 s idle close still reconnected every 80-130 s).
     Guarded by `tests/daemon-connection.test.ts` (the real loop with slow reads and paused ticks opens one).
   - **One connection try per probe while Paseo is down** (`one-connect-per-probe-while-paseo-is-down`): a failed
     open holds every new one for `REOPEN_GAP_MS` (a little under the queue's `PROBE_MS`, scaled with it in a
     harness), so the tick, the outage probe and every RPC together try about one connection per 15 s, and a call in
     between fails at once as its own try would have. 2026-12-05 (check-message-queue): the tick and the probe each
     opened one every 15 s, offset by 6 s, 7 tries in 43 s. Before a worker's first connection Paseo is still starting,
     so the hold after a quick refusal (`QUICK_REFUSAL_MS`) begins at `FIRST_OPEN_RETRY_MS` and doubles up to the same
     gap (14 tries in two minutes). An open that hung until its timeout, and any failure after the first connection,
     holds the whole gap at once. Guarded by
     `tests/daemon-connection.test.ts`.
   - **A worker builds one daemon client** (`a-worker-builds-one-daemon-client`): every daemon call the worker makes
     (`withDaemon`: turn-end and inbox reads, usage meters, permission events, server info) runs on that shared
     connection; `openDaemon` in `server/daemon.ts` is the only place a `DaemonClient` is built. 2026-11-13 live copy
     under live load: a client per call opened 41 WebSockets a minute while native memory climbed. Guarded by
     `tests/daemon-connection.test.ts` (a sweep of the worker's `.ts` files).
   - **A send lists agents at most once per tick** (`a-send-lists-agents-at-most-once-per-tick`): a send never lists every
     agent. It reads its workspace's own agents (Paseo's workspace filter) and, by id, the main agent when it isn't among
     them, each at most once per tick and patched by events; a whole list this tick already has answers instead. No
     `fetch_agents` or `fetch_agent` per turn event, and subagents at most once per agent per tick. A part that fails, or
     stays incomplete, is no answer: nothing is sent and it is tried again. An empty answer never says that nobody works:
     agents Follow-up knows there are asked about by id. Changed 2026-12-29 (before, a send read one whole list per tick):
     Paseo 0.23 builds every agent for each page of an unsorted whole list. Guarded by `tests/daemon-load.test.ts`,
     `tests/send-reads-its-workspace.test.ts` and `test:scale` ([docs/architecture.md](docs/architecture.md)).
   - **A part read never replaces the whole list** (`a-part-read-never-replaces-the-whole-list`): a read of one workspace or
     one agent changes only the rows it brought. The other rows stay, none is dropped, and "seen in the last list" (joins,
     contributors, the histories' clean-up) goes by whole lists only. Rows are as new as when they were asked for: a whole
     list asked for earlier that lands later keeps them. An agent that closes, or whose turn starts, while a read runs keeps
     that. 2026-12-29, with the rule above. Guarded by `tests/send-reads-its-workspace.test.ts`.
   - **An archive outlives a read** (`an-archive-outlives-a-read`): an agent archived while a read of agents runs stays archived
     when the answer lands, whether it closes or its turn ends around that; only a turn that starts unarchives it. An answer
     asked for before the newest whole list adds no agent that list no longer has. Before 2026-12-29 such an agent was back as a
     live one until the next whole list. Guarded by `tests/send-reads-its-workspace.test.ts`.
   - **A whole list is asked for by date** (`a-whole-list-is-asked-for-by-date`): in Paseo's largest pages, sorted by creation,
     with no `filter` key at all, not even an empty one. Only so does Paseo 0.23 build just the page's agents; the directory puts
     the rows back in the order of their last update. Archived agents come from the history request
     (`server/agent-records.ts`), at most every ten minutes, except for a report, which needs their names now. 2026-12-29.
     Guarded by `tests/daemon-load.test.ts` and `tests/paseo-records.test.ts`.
   - **Concurrent readers share one request** (`concurrent-readers-share-one-request`): readers of the same daemon
     list join the read in flight (`DaemonDirectory`: the full read, the agent list unless `force`, the project list),
     and a list's age is its own (`projectsAt`), so a re-read of one list counts as fresh. A PR-workflow detect pass
     shares one checkout map (`PATHS_PASS_MS`, `server/pr-workflow.ts`), so it reads the project list once. 2.0.2-beta.0
     live (2026-11-14): ~19 `project.list` back to back every 10 minutes, one per repository. Guarded by
     `tests/one-project-list.test.ts`.
   - **Cloud Run reads in process** (`cloud-run-reads-in-process`): the deploy probe reads the Cloud Run services list
     and revisions, and the registry, over REST in the worker (`server/deployments.ts`); gcloud runs only for the access
     token, cached `TOKEN_MS`. A 401/403 drops the token and retries once; every read aborts after `READ_TIMEOUT_MS`.
     2026-11-13 live: ~0.8 gcloud spawns a minute at ~1 s CPU and ~97 MB each. Guarded by
     `tests/deployments.test.ts` and `tests/worker-reads-github-in-process.test.ts` (a sweep of `server/`).
   - **A check costs linear in its workspace** (`a-check-costs-linear-in-its-workspace`): one status check (and every
     surface it builds) tokenizes each question once (`featuresOf` in `shared/questions.ts`, cached per question and
     checked against its text) and orders a stack with one depth pass (`depths` in `shared/attention.ts`), never a
     pairwise re-tokenize or a parent `find` inside a sort. 2026-11-13: one check of a 153-PR, 52-question workspace
     allocated 3.9 MB in ~11 ms; now 1.55 MB in 3–6 ms. Guarded by `tests/check-linear.test.ts` (200 questions,
     300 PRs).
