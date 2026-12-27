# Resources: never wake agents, stay within budgets

This host runs many agents inside one memory-limited Paseo cgroup. Follow-up must cost almost nothing when idle.

## Never wake a dormant agent

Reading an unloaded agent's timeline (`fetch_agent_timeline`) or its provider subagents goes through the daemon's
`ensureAgentLoaded`. That resumes the agent (the provider CLI plus every MCP server, about 650 MB) and keeps it
loaded for an hour.

- **Check first.** `isLoaded()` in `shared/agent-load.ts` is the check. A snapshot without `activeTurn` is a stored
  projection, so treat it as unloaded. When in doubt, don't wake it. `isLive()` is "running for Follow-up": mid-turn,
  starting, or waiting on work it started: Paseo 0.16 background work, or 0.21's `waitingOn`, which adds the agents it
  awaits (`waitingCount`; absent, zero or malformed counts read as none). `isLoaded()` never reads `waitingOn`: waiting
  on another agent says nothing about this one's runtime (invariant 416).
- **Read from disk instead.** `server/transcript.ts` reads an unloaded agent's Chat section from the provider
  transcript on disk, read-only: the last 512 KB, never credentials.
- **The active window.** `server/agent-load.ts` defines it (`workspaceActive`, `activeWindowMs`; default
  `DEFAULT_ACTIVE_WINDOW_DAYS` = 3 days, Settings → Agents, in its fold) and `conversationGone`. Dormant workspaces
  get no observation, and Auto-send never targets a main agent not in use within the window. In use
  (`recentlyUsed`) is the developer's last message or the main agent's own work, `Workspace.mainUseAt` (invariant 1,
  `a-working-agent-is-in-use`): its own Follow-up calls (`OWN_USE_CALLS`), turns another agent or its schedule started
  (`ownTurn`, from the turn read already kept) and messages it asked for (`OWN_USE_KINDS`, from the queue's `onSent`).
  Follow-up's repair and recovery turns, and calls made in them, never count. `markInUse` writes at most once an hour
  (`USE_MARK_MS`), and nothing reads an agent to decide it. Loaded or not doesn't decide a send (Q177): a send resumes
  an unloaded agent, which is the point of sending.
- **A few Auto-send turns at a time.** At most `maxAutoSends` (default 2, Settings → Agents, in its fold) turns
  Auto-send started run at once, machine-wide, so resuming many agents never floods Paseo (invariant 133). The rest
  wait, oldest first.
- **Requested messages arrive.** A time trigger or `wait_for_checks` verdict resumes the agent even when its runtime
  was unloaded (`closed`), including after an hour idle, outside the window and the limit. A running turn waits; an
  archived workspace, archived agent or gone agent cancels. See invariants 1, 71, 121 and 133.
- **A lost job reopens its agent.** With the stopped-task wakes live, an agent whose background job a restart ended gets
  one message, which resumes it: it was waiting to go on. At most five a minute (`LOST_JOBS_PER_PASS`).
- **Ask only when needed.** Provider subagents are asked about only when a send is due or awaiting
  acknowledgment, or completion is being checked.
- **Finding what woke an agent.** Every wake goes through a timeline or subagent read: `paseo.agents.ref(id).timeline`
  or the `PaseoGateway` methods in `server/daemon.ts`. Grep those call sites for a missing `isLoaded()` or active
  window check. Reproduce with `npm run test:scale`, which reports loaded agents before and after, then pin the fix
  with a counting fake in `tests/never-wake.test.ts`.
- **Tests:**
  - `tests/never-wake.test.ts` counts the reads a daemon would turn into wake-ups.
  - `tests/daemon-load.test.ts` covers the directory and polling.
  - `npm run test:scale` (`scripts/scale-check.mjs`) runs an isolated daemon on the realistic seed (140 workspaces,
    ~280 agents, 5 awake, a live-shaped state and a fake GitHub) and fails if the loaded-agent count grows. Budgets
    (reasoning in AGENTS.md, invariant 2): peak RSS from the worker's start and idle RSS each derived from CI's own readings (`scripts/scale-budget.mjs`), 3 % CPU, 2 idle
    daemon requests a minute. `scripts/daemon-counter.mjs` counts the requests, and `--cpu-prof` / `--alloc-prof` attribute CPU and garbage
    ([docs/testing.md](testing.md)).

## Polling

- **Daemon lists.** The directory (`server/directory.ts`) is the only reader of Paseo's lists. Events patch it; a
  dirty directory re-reads at most once a minute, and a clean one every 10 minutes.
- **The client.** The live store (`client/live.tsx`, `client/inbox-store.ts`) polls every 15 s as a backstop, with a
  push `nudge` when Paseo's agent stream reports a change. The client never polls while the app is hidden
  (`client/visibility.ts`).
- **Diffed answers.** List and inbox answers are diffed or etagged ([architecture.md](architecture.md)).
- **No polling by default.** Reviewer suggestions, provider catalogs, onboarding checks and release notes are read
  on demand and cached.

## Worker memory

- **No-op mutations are skipped.** `Store.mutate` and `Store.mutateWorkspace` (`server/store.ts`) compare the draft
  with `sameJson`. An unchanged draft writes, re-validates and derives nothing.
- **Mutate one workspace when you can.** `mutateWorkspace(id, work)` copies only that workspace, not the whole
  state. Use it in per-workspace loops like the engine's tick.
- **One GC after the first tick.** `compactHeap()` (`server/memory.ts`) runs one memory-reducing GC after startup
  and the first engine tick, so the worker doesn't idle at its startup peak. Guarded by `tests/store-idle.test.ts` and
  `test:scale`'s RSS budget.
- **Memory returns after a burst** (`memory-returns-after-a-burst`). A busy period (agent turns, an open app, PR and
  check updates) grows V8's young generation to its 128 MB cap, and V8 keeps those pages after it shrinks. Only a
  memory-reducing collection (`gc({ type: "major", flavor: "last-resort" })`) returns them; a plain `gc()` doesn't.
  `watchMemory()` starts after the first tick: its `HeapSettler` runs one when RSS is 48 MB over where the last one
  left it, the worker has had a quiet minute (the median of the minute's event-loop utilization samples and the latest
  sample under 1 %; burst samples run 2-14 %, gap samples 0.1-0.3 % with the worker's own ticks spiking to 6-12 % once
  or twice a minute, so a quiet minute's mean reads 1.2-1.6 % and the gate never reads the mean) and 2 minutes have
  passed. Busy for 10 minutes past the threshold, it runs anyway; one that gives back under
  8 MB doubles the wait (a runtime that ignores the flavor, as Node 20 does, or growth outside V8).
  - Cost: 57–96 ms with the event loop blocked and about 0.2–0.3 s of CPU per collection on a live-sized heap, about
    one per busy period.
  - Harness, live-sized, 3-minute bursts: 320–369 MB after each burst without it, 195–208 MB with it.
  - The young generation's cap is V8's default; `--max-semi-space-size` would lower it, but only as a flag on the
    process that starts the worker (Paseo does), not from inside the plugin.
- **The worker's code is one byte a character** (invariant 1024, `server-bundle-is-latin1`). Paseo compiles `index.server.ts` and
  everything it imports into one bundle, and the worker holds it as one V8 string: ~5 MB when every character is
  U+007F or below, twice that if a single one isn't (Node decodes a UTF-8 text over ~1 MB that way). esbuild escapes
  non-ASCII in strings and untagged templates, but it keeps many comments as written and copies regex literals and
  tagged templates, so in the sources the server bundles, comments are ASCII (`->`, `...`, `-`) and a regex spells
  other characters as `\u` escapes (`/[\u2018\u2019]/`). UI text in strings stays as written. A runtime dependency is
  imported as the ASCII copy `scripts/vendor-ascii.mjs` builds (`server/vendored/`). Guarded by
  `tests/server-bundle-latin1.test.ts`, which compiles the packed files the way Paseo does and names the file of any
  such character.
- **The worker's memory in heartbeat.json.** Every minute `heartbeat.json` gets `memory`: `rssMb`, `heapUsedMb`,
  `heapTotalMb`, `externalMb`, `arrayBuffersMb`, `youngMb`, the last minute's median event-loop `utilization` and its
  `samples`,
  `quietSettles` and `forcedSettles` (settles a quiet minute allowed, and ones the 10-minute fallback forced), and the
  last five settles (`beforeMb`, `afterMb`, `ms`, `cpuMs`, `forced`). `version`, `at` and `error` stay as the
  installer's probation reads them. The 1 % quiet gate comes from the harness: on a host whose worker never idles under
  it, settles show up as forced, and `utilization` says by how much.

## The resource governor

`server/governor.ts` (`Governor`) and `shared/resources.ts`:

- **Samples.** It reads Paseo's cgroup working set (`memory.current` minus `inactive_file` and `slab_reclaimable`)
  against `memory.high`, plus PSI memory and CPU pressure.
- **Levels** (`governorLevel`):
  - `constrained`: memory ≥ 75 %, or pressure (memory ≥ 10, CPU ≥ 60). Background work waits: engine ticks,
    auto-sends, AI jobs, the Assistant digest. A due reminder goes to a loaded agent, one at a time (invariant 121). A read the developer starts still goes (invariant 106): a workspace's
    Refresh reads its PRs (no discovery, agent reads or sends), and PR stats' estimate and Refresh skip the governor
    step of the stats gate. `tests/developer-reads.test.ts` lists every `governor.allowsBackground()` in the worker
    with why no click goes through it.
  - `critical`: memory ≥ 85 %. Extras stop too: the inbox's background reads and usage meters.
- **Home's meter.** `follow.usage` returns `resources` for Home's meter.

## Usage meters

`server/usage.ts` (`UsageReader`) and `shared/usage.ts`:

- It reads provider limits from Smart Session's `smart-session.subscriptions` and `smart-session.budget` RPCs at most
  once a minute, or the newest rows of its accounts file.
- A read answers from the last reading at once and refreshes after (one refresh in flight, 20 s deadline); the
  client's next poll carries it. Only a read with nothing cached waits, at most 300 ms, then shows no meters.
- It never asks ZeroSub to refresh or switch.
- When Smart Session isn't installed, the meters are hidden.

Tests: `tests/governor.test.ts`, `tests/incremental.test.ts`, `tests/list-cache.test.ts`, `tests/closed-sessions.test.ts`.

## Model use: the usage record and the hourly budget

Follow-up spends model tokens in two ways: its own jobs (`server/ai-jobs.ts`: Summaries, AI priority and its plan
reader, Compass, Ask, Rename, stack names, a job agent on another provider) and the turns it starts in agents (an Auto-send repair,
the Assistant, a recovery agent). Invariant 203 (`follow-up-model-use-is-bounded`) keeps both bounded and visible.

- **One record.** Every such call is one row of `usage.jsonl` (`shared/usage-record.ts` `usageRowSchema`; written by
  `UsageRecord`, `server/usage-record.ts`; rolled to `usage.jsonl.1` past 2 MB). Fields: `v`, `at` (the call's start),
  `kind` (`job` or `agent-turn`), `name` (`about`, `rank`, `rank-reasons`, `rank-plan`, `compass-extract`, `ask-plan`,
  `ask-items`, `rename`, `stack-names`; `auto-send`, `overseer`, `recovery`, `stop-hook`), `trigger` (`background`, `schedule`, `open`,
  `developer`, `agent`), `provider`, `model`, `workspaceId`, `ok`, `reason` (`ceiling`, `usage`, `timeout`…),
  `inputTokens` (cache reads and writes included), `cachedInputTokens`, `outputTokens`, `costUsd`, `durationMs`, and for
  jobs `promptChars`, `validationReason` and `refused`. Never a prompt, a reply, a name or a title. `readUsage(directory,
  sinceMs)` reads it for a stats page. It replaced `ai-jobs.jsonl`, which earlier versions wrote and which stays on disk.
- **Stop-hook continuations.** When the Stop hook blocks an agent's stop to ask for sidebar bookkeeping, a due task or
  a `needs_you` call, that continuation is a model call Follow-up causes, in the developer's own turns too. The hook
  appends a `stop-hook` row itself (`server/hook-source.ts`, `promptChars` is the ask's size; its tokens are part of
  the agent's turn, so they stay null). On a harness run each repair turn drew one, about as large as the turn itself (a 5.8k-char ask that repeated the
  workspace context). Now a settled `acknowledge_batch` counts as the turn's sync, so a repair that acknowledged its
  batch draws none (no sync reminder and no `needs_you` nudge), and the ask is one short line naming `sync_workspace`.
- **Agent turns.** At a turn's end, `turnCause` (`server/turn-usage.ts`) says whether Follow-up started it: the Assistant's
  agent, or a batch Follow-up sent to that agent since the turn began (`automatic`: Auto-send; inventory tasks:
  recovery). Only then does the worker read the agent's snapshot once (`lastUsage`, while the agent is still live) and
  write a row. The developer's own turns, and repairs they sent with Send, are theirs.
- **The hourly ceiling.** A job nobody clicked (`trigger` `background` or `schedule`, the default) runs only while the
  rolling hour's jobs stay under `MODEL_CEILING` (120 k tokens, 30 calls) and the account the job would run on is not above
  `USAGE_CEILING_PCT` (85 %, Smart Session's meters; [which account](#which-account-a-background-job-waits-for)). Otherwise `AiJobs.run` returns `ceiling` or `usage` without
  calling the model, and the caller tries again on its next pass: Summaries stop their backlog for the hour, AI priority
  records `skipped: "ceiling"` (not a run, so it doesn't count toward its daily cap). The hour is read back from the
  record, so a reload or an update never resets it. A click (`open`, `developer`) and an agent's call (`agent`) are
  never held, but count. A token count the provider doesn't report is estimated at four characters a token.
- **Pacing a backlog.** Summaries ahead of time: at most `SUMMARIES_PER_HOUR` (6), only for non-dormant workspaces in
  Needs you, under the daily cap. Auto-send: at most `autoTurnsPerHour(maxAutoSends)` (3 per turn at once, 6 by
  default) turns started in a rolling hour across every workspace; the rest wait as `sendWait` `paced` with
  `PACED_REASON`, and the developer's Send still goes at once. A restack is never paced: it counts, but the
  developer's merge started it (invariant 463). A fresh install with dozens of workspaces in Needs you
  fills in over hours, never in its first minutes.
- **Auto-send's baseline.** Auto-send acts only on problems that appear after it is on. Turning it on (a new workspace
  followed with Auto-send, so an install; the switch in Settings; `set_auto_send`) goes through `turnAutoSendOn`, which
  stores `autoSendsBaseline` with no keys; the engine's first complete PR read for that workspace (`reconcile`, no PR
  error or partial snapshot) fills the keys with the repair conditions it finds. A PR first read within
  `AUTO_BASELINE_SETTLE_MS` (30 min) of turning on adds its own conditions (`prs` lists the PRs taken): an install
  follows its workspaces before their PRs are found or registered, and without this the baseline closed empty. A queued batch whose repairs are all in
  the baseline (`backlogOnly`) waits on the developer with `BASELINE_REASON`, as the workspace's Needs-you send item
  with its Send button; one with any later condition goes as usual, the old ones riding along. Turning Auto-send off
  drops the baseline. Dormant, archived and stale workspaces were never auto-sent (invariant 1); a stale one's item keeps its own
  line (`STALE_REASON`, "this agent hasn't been in use lately") ahead of the baseline's. There is no "send every
  backlog" button: it would start every one of those turns at once, the burst this exists to stop.
- **What a user can switch off.** Settings → Agents → Send fixes to agents (and each workspace's own switch),
  Settings → Agents → AI priority, and the Summaries daily cap. The Assistant runs only after its Start click.

### Which account a background job waits for

`accountHold` (`server/account-room.ts`) decides it for every job, with the reason and the time in one answer.

- A job runs through its provider's CLI, so on that CLI's own login: a Claude job on Claude's, a Codex job on Codex's.
  Only that account counts. Another account near its limit doesn't hold the job, and one with room doesn't take it over.
  A provider with no meter (Pi, OpenCode…) is never held by usage.
- The 5-hour and the weekly limit count. A per-model limit counts only when the job surely runs that model. A limit
  whose reset has passed doesn't count.
- The login is Smart Session's `main` account, one set aside in ZeroSub included, or its one account without ZeroSub.
- When the account can't be known (a custom provider with its own home, key, endpoint or command; settings that send the
  CLI elsewhere; no reading for the login while others have one), the job waits only while every account of that provider
  is above the ceiling. With no reading at all it runs.
- `heldUntil` is the reset of the limit that ends last (for an unknown account, when the first one has room). With no
  reset known the job asks again after `USAGE_AGAIN_MS` (30 min), and `heldRetry` says so: its line reads "No reset time
  is known; Follow-up checks again at about …" instead of "It continues at about …" (`heldLine`, `shared/held.ts`).
- That time is what the app shows, not the only time to ask: held work asks for room again at the latest an hour after
  it last did (`askAgainAt`, `a-hold-is-asked-again-within-the-hour`, invariant 1381.2). It asks `AiJobs.hold` before
  it reads anything, so while the hold stands an hour costs no read and no model call.
