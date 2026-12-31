# Architecture: the worker, RPCs and the daemon

## The worker (`index.server.ts`)

`contribute(server)` runs once per plugin load, in one worker process for the whole daemon. In order, it:

1. Registers host settings: `displayPreferences` (`shared/display.ts`) and `questionPreferences`
   (`shared/questions.ts`).
2. Picks its instance id. `tools-instance.json` gets it only once the worker holds the lock (start-up below waits for
   it, and so does every session it opens), so the agent hook can tell when native tools were detached (see
   [native-agent-tools.md](native-agent-tools.md)).
3. Builds the stores and services:
   - `Store`: `state.json` in memory, with batched writes and the worker lock.
   - `PaseoGateway`: `server/daemon.ts`, Follow-up's view of the daemon.
   - `Engine`, `Github`, `Graphite`, `PrActions`, `BrowserBridge`.
   - The reviewer, PR workflow and agent settings stores.
   - `Inbox`, `Overseer`, `Ranker`, `AboutService`, `AiJobs`.
   - `Governor`, `Wait`, `TrustBypass`, `OnboardingStore`, `VersionsStore`.
4. Wraps `server.handle` in a local `handle()` that also records each handler in a `handlers` map. Native agent tools
   call that map in-process, so the stdio bridge and native tools run identical code. Calls in `MAIN_WORK` (sync,
   register-pr, obligation, done…) by a successor main agent also make a pending handover stick.
5. Starts `ready`. It takes the worker lock, decides fresh vs existing install for onboarding, writes the bridge
   (`plugin-data/follow-up/mcp.mjs`), and removes old global MCP registrations. Then it starts the governor,
   recovers interrupted sends (`engine.recover()`), runs the one-time migrations (each backs `state.json` up to a
   `*.bak` first), seeds reviewers and the PR workflow, and installs provider hooks with a 30 s lease heartbeat.
6. Starts two loops:
   - `engine.tick()` every 15 s: discovery, PR observation, batches, auto-send, the Done label.
   - `inboxLoop` every 15 s: inbox tick, permission reconcile, Session Guard, the Assistant digest, the ranker's
     scheduled run.
   - Both skip work the governor holds back.
7. Subscribes to lifecycle events. `server.on` handles the `agent.*` and `workspace.*` events that patch the
   directory and feed the inbox. `agent.permission_requested` also feeds trust bypass. `server.before`
   handles `agent.session_open`, which attaches tools (`withTools`, wrapped by `withWait`).
8. Returns a teardown that stops timers, Wait, the governor and AI jobs, removes hooks, and flushes the store.
   Work and saving share a deadline, but lock release must complete before teardown returns and the orphan worker
   exits (`stop-completes-lock-release`). The lock's token check and removal are synchronous local operations, so
   an expired save deadline cannot abandon queued filesystem cleanup.
   Teardown asks the store for the release (`Store.releaseLock`), which knows its claim from before it is written,
   so a stop that lands between the claim reaching disk and start-up getting `lock()`'s answer still frees it
   (`a-written-claim-is-released`, invariant 380).

## RPCs

Every call is a `defineRpc` contract in `shared/contracts.ts`, named `follow.<name>`. The client calls them with
`client.rpc(contract, input)`. Agents reach them through:

- `follow.agent-act`: one entry for every action tool. It dispatches to `AgentActions` (`server/agent-actions.ts`)
  or `RPC_TOOLS` (`server/agent-parity.ts`).
- `follow.overseer-act`: the Assistant's routing tools.
- Each core tool's own RPC, e.g. `follow.register-pr`.

The full list, with the client surface and agent tool for each, is in [rpcs-and-tools.md](rpcs-and-tools.md).

To add an RPC:

1. Add the contract to `shared/contracts.ts`.
2. Add the handler with `handle(rpc.xRpc, …)` in `index.server.ts`.
3. If the client calls it, add a `PARITY` entry in `server/agent-parity.ts` (a tool, or an exemption with a reason).
4. Add a line in [rpcs-and-tools.md](rpcs-and-tools.md). `tests/docs.test.ts` checks it.

**Every client RPC replies fast.** Paseo gives a plugin RPC 30 s, then shows the developer "Plugin RPC timed out"
whatever the handler does next. A handler records the developer's action and returns; anything that waits on Paseo
(sending to an agent, which may first resume a dormant one), GitHub or the daemon runs after the reply, or is
queued durably and retried. `tests/rpc-ack.test.ts` runs every client RPC against the real worker with Paseo, the
daemon socket and gh hanging, and fails on one that doesn't reply within 500 ms; the ones that still wait are in its
`EXEMPT` list with a reason, and that list only shrinks. The answer paths (`follow.brief-action`,
`follow.answer-question`) are the model: see [needs-you.md](needs-you.md#answering-a-brief). Reads the client polls
answer from what the worker already holds and refresh after, so the next poll carries the refresh: Needs you's list
serves the last directory snapshot (only a first list, with none yet, waits up to 300 ms, then says it's still
loading), the usage meters serve their last reading, and a Summary's open waits up to 300 ms for its inputs, then says
pending and the client asks again after 500 ms, backing off to 3 s. Both caches are primed when the worker starts. `tests/rpc-cached.test.ts` hangs each slow side.

**A developer write never waits on a tick** (`a-developer-write-never-waits-on-a-tick`). A client RPC (the developer's
click, `asked` in `index.server.ts`) runs its store writes in the developer lane (`developerWrite`, `server/store.ts`).
Such a write commits even while an engine tick's `batch` holds its changes, so `onChanged` (scopes.json and the feeds
every surface draws from) runs for it at once, not when the tick ends (up to `MAX_HOLD_MS`, 10 s). And its caller gets
the value as soon as the write is applied: the reply doesn't wait for the fan-out, which still runs next in the queue,
before any later write. A tick a handler starts (`engine.nudge`) leaves the lane (`batch` runs outside it), so its own
writes still commit once; agents' calls and the engine keep the old order (the reply after `onChanged`). 2026-12-21
audit: a click's write during a slow GitHub read showed on Home only once the tick ended.
`tests/store-developer-lane.test.ts`.

**An agent's write never waits on a tick** (`an-agent-write-never-waits-on-a-tick`). An agent's own call (a task's
status, a question, a brief) takes a lane of its own (`agentWrite`): the bridge's RPCs in `asked` and the native tools
in `invoke`. It commits during a tick like a click's, so the lists on screen show it at once, but its reply still comes
after `onChanged`, because the agent's next step may read `scopes.json`. Only the tick's own writes and the worker's
background ones are held. `tests/store-agent-lane.test.ts`.

**Nothing from before the lock is kept** (`nothing-from-before-the-lock-is-kept`). A new worker waits for the previous
one's lock, and that one saves once more as it stops. Until the lock is held, reads are answered from the files, a
change is refused ("Follow-up is waiting for its previous worker to exit; nothing was saved."), and nothing is written.
A file in an older form is answered in the new one, and written by the first read after the lock (`WriteBehind.waiting`).
Once it is held, everything read before is dropped and read anew; what is read at once (`forget` returns that read) is
there before `ready` goes on. Settings sync starts no round before it (`held`), as a value read earlier would be stamped as
a change made now. `Store` does this for `state.json`; every other store
that keeps what it read joins through `server/write-behind.ts`: a `WriteBehind` by itself (its `forget` says what to
drop), any other with `untilLock`. What only a session says once (its capabilities, the card about missing tools, helper
agents seen) isn't refused but joins the previous worker's last save. `tests/files-before-the-lock-worker.test.ts` runs two
workers over one folder; `tests/reads-before-the-lock.test.ts` calls every RPC during the wait and fails on a file read
by a store that hasn't joined.

**An ack never waits on the disk** (`an-ack-never-waits-on-the-disk`). No client RPC's reply waits on an fsync, and no
read queues behind a write in flight. The settings files the developer saves (`reviewers.json`, `agents.json`,
`pr-workflow.json`), `client-time-zone.json`, `hosts-seen.json` and `inbox.json` keep their value in memory, validated and authoritative (a validation error still
rejects before the reply), and save through `WriteBehind` (`server/write-behind.ts`): outside the store's mutation
queue, as `Store.flush` writes `state.json`, one write at a time of the newest value, temp file, fsync, rename. A
failed write keeps the value, logs, and retries with backoff (1 s doubling to 30 s); from the third failed attempt
`WriteHealth` puts it on the worker's error line (`follow.list`, `follow.get`, the workspaces feed) until it lands.
The worker's stop flushes them before the lock goes (`stopWorker`'s `files`). `state.json`'s own batched write (`Store.flush`) reports the same way: a failed write keeps the state in memory, logs, retries with the same backoff, and from `SURFACE_AFTER` (3) attempts shows on the same line until it lands; it used to wait silently for the next change. A crash before a write lands loses that
save, as it does for `state.json` and `inbox.json`. 2026-11-13/14 CI: `follow.inbox-list` waited 664 ms behind an
`inbox.json` write and `follow.save-reviewers` 1458 ms on `reviewers.json`'s fsync, with the event loop idle; a local
disk answers in 3–4 ms, which hid both. `tests/rpc-ack.test.ts` runs with every fsync 2 s slow (main fails with
exactly those two), and `tests/ack-disk.test.ts` covers the stores, the retry and the stop.

**Slow RPCs name themselves.** `server/rpc-timing.ts` wraps every handler: one slower than the 500 ms ack budget (`RPC_SLOW_MS`) logs
`[follow-up] slow rpc <method> <ms> ms (event loop since last: p99 …, max …)` to the plugin's output (daemon.log).
A long call with a small event-loop delay awaited something; a large delay means synchronous work blocked the worker.
An RPC that dispatches by a `tool` or `action` field adds it in brackets (`rpcLabel`), so the bridge's one action RPC
reads `follow.agent-act(link_item)` instead of the same name for every tool.

Answers that the client polls are kept small:

- `follow.list` takes `since` (a revision) and returns only changed workspaces (`server/list-cache.ts`). It
  serialises only a workspace whose object changed (`a-list-answer-serializes-only-what-changed`): the store keeps an
  unchanged workspace's frozen object, so the same object is skipped. A changed workspace becomes the store's own
  parsed, frozen copy at the commit (`committed-workspaces-are-owned`), so it is built once, not on every call until
  the next save.
- **A change sends only what changed** (invariant 253, `a-change-sends-only-what-changed`): a client that passes
  `patch: true` to `follow.list` or `follow.workspaces-feed` gets a change inside a workspace it holds as a patch
  (`shared/list.ts` `diffEntry`): changed top-level fields, and for each list whose items have an id (`key` for PRs,
  `id` for the rest) the changed or new items, the ids that left and the order when it isn't the old order plus new
  items. With `maps: true` too, a record by id (`taskAgents`) goes as the keys that changed or left. `ListCache` keeps each workspace's previous entry and the revision it became current at, makes a patch once
  per change, and sends the whole entry instead when the client's copy isn't that version or the patch is over
  `PATCH_MAX_SHARE` of it. The patch names its base (`from`..`to`); `client/live.tsx` applies it (`applyEntryPatch`,
  then the contract's schema) only to the copy it got from the worker at a revision in that range, and otherwise reads
  the list whole once. A patched entry's read stamps go only when they moved. An older client (no `patch`) gets whole
  entries as before.
- **The trust path** (invariant 908, `list-trust-needs-shape-and-fingerprint`). Every list answer carries
  `fingerprint`, a hash of the list schemas' definitions computed at build time (`scripts/list-fingerprint.ts` writes
  `shared/list-fingerprint.ts`, which is built, never committed: `node scripts/build.mjs` builds it, as npm install,
  typecheck, every test run and npm pack do, and `tests/list-trust.test.ts` fails while it is stale). The client reads follow.list, the feed and the kept list through `client/list-read.ts`: a payload that passes
  the shape check and carries this build's fingerprint is used as is, with no zod parse; anything else (another host's
  Follow-up, an older kept record, a bad shape) is parsed in full. Tests and dev builds also run the full parse beside
  every trusted payload and throw on a difference; only the packed client (`scripts/build-client.mjs`) turns that off.
  Change a list schema and commit only the schema: the fingerprint is ignored and stays untracked (invariant 1073,
  `tests/generated-files.test.ts`); the next build, test run or pack computes the new one.
- `follow.list` and `follow.workspaces-feed` carry each workspace's **list form** (`shared/list.ts`, invariant
  `a-list-carries-only-what-lists-draw`): what Home, the pill, the sidebar, header dots and search draw. It is the
  stored schema minus named detail fields: deployment evidence and commits; a snapshot's base, trunk and head branch;
  a merged PR's checks, threads and reviewers; task evidence except while the task is blocked; an answered or closed
  question's background and links; the inventory, excluded stacks and the next message. An archived workspace is only
  a search hit: its name and its PRs' numbers, titles and stacks. Detail surfaces (the workspace view, the PR
  sheet and question sheet from Home, the pill and briefs) read the full workspace with `follow.get` (`useWorkspace`,
  `client/workspace-data.ts`). Home's open row and the pill's popover paint from the list form at once and then draw
  the newer of the two copies (`openRowCopy`); a sheet waiting on the read shows the error toast if it fails
  (`useDetailGate`). A read's copy reaches every live store as its list form (`acceptWorkspace`), and a
  list change newer than a surface's read makes it read again. Agent tools read the stored workspace on the worker.
- The list form carries **live work, not settled history** (`shared/lite-list.ts`, invariant `a-list-carries-live-work`).
  Every live PR, task, question, batch and PR action goes out, plus the settled items a list surface still reads: a
  live PR's ancestors and the last PR in stack order (stack order and the PR chip), a settled PR a live item names,
  a merged PR whose deploy is pending or partial, a settled PR with no complete read, an uncertain PR action, a blocked
  batch nobody moved on from, a live task's question, a done task whose sent reply isn't recorded, in-progress
  messages that may still hold their tasks, the newest completed messages behind the workspace view's 20 done
  repairs, and a submitted merge on an open PR's current head (Merge stays hidden after a click, at any clock). Every
  rule is time-independent, so ListCache's per-object projection and the feed's patches hold, and no reader that
  compares against a clock or window (`recentlySubmitted`, finished-this-week counts) draws differently. The rest
  leaves only counts (`settled`) and three link forms: settled PRs (`settledPrs`: number, title, stack, parent,
  state), settled tasks (`settledTasks`: id, title, status, finish time, move) and settled questions
  (`settledQuestions`: title, chosen option, who answered, the answer's first line, why it closed). Search, a brief's
  "#N" links, the chip's "+N", chat question cards, brief resolution and the view's first frame (`provisionalWorkspace`
  rebuilds settled PRs and tasks) read them. A lite entry always carries `settled`, zeros included: on it a question
  missing from both lists hasn't arrived yet (a new brief's inbox row can land before the list patch) and stays open;
  only an entry without link forms (an older worker) counts a missing one as settled (`askEnded`, `shared/ask-ended.ts`). The
  view's first frame keeps `settled` and `settledQuestions` for that reason (`liteMarks`). Settled history is one
  read away: `follow.get` (the workspace view), `follow.activity` (its Activity card), `follow.log` (the Activity
  page's What it did rows, each host's own, filtered by `workspaceIds` before its line cap, 10 s per host, one slow
  host never blocks the rest), and agent tools on the worker. 2026-12-16, on the live store: ~3.0 MB became ~1.6 MB.
  Version skew: a newer client reads an older worker's whole list as before, and its Activity log falls back to its
  own copy only when the worker answers `Unknown RPC method` (`isMissingMethod`). An older client strips the new
  fields and draws every row (its chip counts only the PRs it got), but on a lite worker it loses what it read from
  settled history: its Activity page shows little beyond live batches, a chat card for an answered question that left the list
  loses its "Answered · A" status, and Home search finds no merged PR. Guarded by `tests/list-lite.test.ts` (every list
  surface, inbox briefs and the view's first frame draw the same from the lite list as from the whole one, at short
  and long clocks, on the live-sized seed and a fixture per rule), `tests/list-lite-client.test.ts` (the log's
  fallback, filter and per-host timeout, two hosts with a lite and an older worker).
- Read stamps never count (invariant 140, `read-stamps-never-count`): a list entry is diffed and sent without its
  read-time stamps (a PR snapshot's and its deployment's `observedAt`, `splitReadStamps` in `shared/list.ts`), which
  every GitHub probe moves. They travel in the answer's `reads` (workspace id → PR key → `[observed, deployment?]`):
  a full answer carries all of them, a diff those that moved since and those of every workspace it sends, and the
  workspaces feed holds a stamps-only push until `READS_PUSH_MS` (60 s) after the subscriber's last stamps, keeping
  its revision so the next push carries them. A read the developer asked for (`follow.refresh`, which opening a
  workspace sends) passes `readsNow` when its tick lands, so its stamps go out at once. The client's live store fills
  them back in (`withReadStamps`), and an open workspace view takes the newer ones over its full copy
  (`newerReadStamps`, invariant 150).
  `tests/list-reply-budget.test.ts` keeps a full reply on the live-sized seed under `LIST_REPLY_BUDGET_KB` (1904 KB
  of whole workspaces, 1168 KB of list forms, 2026-11-13).
- `follow.inbox-list` takes an `etag` and returns `{ unchanged: true }` when nothing changed (`server/etag.ts`).

## The daemon, seen from the worker

`server/daemon-url.mjs` (`daemonUrl`, types in `server/daemon-url.d.mts`) is the worker and bridge's one
config-to-URL resolver. It lives in `server/` because the kit module imports `node:` built-ins, which Paseo's plugin
compiler refuses in `shared/` (a shared file can't import a server one either). It builds on `server/daemon-endpoint/` (`index.mjs`, types in `index.d.mts`), paseo-plugin-kit's
`daemon-endpoint` module vendored at the kit tag its headers name: never edit the copy, change the kit, release it,
and run `paseo-kit vendor daemon-endpoint server/daemon-endpoint` from the new tag. CI checks the copy against that tag
(`vendored-kit-matches-its-tag`; the kit is checked out, not installed, since `.npmrc` allows no git dependencies). The
bridge imports `daemon-url.mjs` in `server/mcp.mjs`; the build inlines it and the kit module into
`server/mcp-source.ts` (and the watchdog's `server/update-watchdog-source.ts`), dropping a `node:` import the file
already makes (`scripts/inline.mjs`). `PASEO_DAEMON_URL` wins. Like Paseo's `getMainListenAddress`, TCP lists use the
trimmed first entry; socket and pipe paths keep literal commas and use the client's `ws+unix` transport URL.
`tests/daemon-url.test.ts` exercises the worker and generated bridge and guards against another direct config reader.

The same module's `daemonSocketFactory` is how every client opens that URL (`daemon-clients-reach-every-listener`):
the worker (`workerClientOptions`, `socketModule` in `server/daemon.ts`), the bridge and the update watchdog each
resolve the `ws` package beside Paseo's client (`socketBesideClient`, the kit's `findWebSocket` given that client's
path: inside a plugin process the kit's own lookup doesn't find the host's client) and hand DaemonClient a
`webSocketFactory` (the kit's, from the address's endpoint) that passes the socket path for a `ws+unix` address. Node's built-in WebSocket, DaemonClient's default, refuses `ws+unix://`. A failed open throws
`DaemonConnectError` ("can't connect to Paseo at <address>: <reason>"), and `sharedDaemon` logs it once per cause;
callers such as `deliverTo` still turn it into the queue's "Paseo unreachable". `tests/daemon-clients.test.ts` runs
the real client against a server on every listener form.

Each client also authenticates the way Paseo's CLI does (`daemon-clients-use-the-local-credential`), through
`daemonAccess`. When the home's `paseo.pid` names the listener being dialled, is live (its pid running, stamped
during this boot) and records an `ownerEndpoint` (Paseo 0.22+), the client dials that owner socket instead and sends
no credential: Paseo admits the user's own connection there, and over TCP it now takes only a password. A lock
written by a supervisor up to 0.21.6 that survived an in-place upgrade has no `ownerEndpoint`; its 0.22 worker
publishes one in `worker-owner-endpoint.json`, used only while it names that supervisor and server and its own pid
runs (Paseo's `withWorkerOwnerEndpoint`). The socket
or pipe is dialled by its literal path (`ws://localhost/ws` over `net.connect`), as Paseo's own client does, since
`ws` would re-parse a `ws+unix` URL. Passwords (`daemonPasswords`) are read only when the owner socket doesn't apply. Without one, `daemonAuth` sends an explicit password when one is
set, else a `localCredential` that reads `$PASEO_HOME/local-credential` at each connect (Paseo before 0.22 accepts
the token in place of the password), with the legacy password file behind it. `localCredentialFor` and
`ownerEndpointFor` share the rule that the lock must name the listener being dialled (`lockFor`). `daemonOptions`
carries no auth; the worker adds it in `workerClientOptions`, and the watchdog rebuilds it in `jobClientOptions` from
its job's home and the environment it inherits, so the job carries no password field (a `PASEO_DAEMON_URL` travels
as set, userinfo included).


Timeline reads parse every entry they fetch, and live entries carry tool output (8 KB is common), so each entry is
read once (`a-rescan-reads-only-new-entries`, `a-turn-end-reads-the-turn-once`). Discovery rescans a running agent
every 15 s by reading forward from the cursor it cached (`readSince`, `direction: "after"`, plus a 25-entry overlap),
not the newest 100 entries. A turn end reads its own turn back to the item that started it, in pages of `TURN_PAGE`
and at most `TURN_READ_CAP` entries, and the engine's and the inbox's handlers share that one read (`turnItems`,
`server/inbox-directory.ts`).

- `server/daemon.ts` (`PaseoGateway`):
  - lists agents, workspaces and projects;
  - observes a workspace's main agent (busy, loaded, recent, gone);
  - sends repair prompts;
  - labels Done;
  - reads bounded timeline tails, only for loaded agents.

  It also holds `withDaemon`, `paseoHome` and `clientEntry` (the daemon client the bridge uses), and the main-agent
  choice helpers (`chooseMainAgent`, `successorMainAgent`, `handBackMainAgent`).
- `server/directory.ts` (`DaemonDirectory`) is the one in-memory copy of Paseo's agent, workspace and project lists.
  Discovery, runtime checks, the inbox, the Assistant and every client RPC share it.
  - Lifecycle events patch it. `cached(id)` is a map read (indexed once per agent list), so a list that serves an
    agent's status reads it here, never from a copy of its own (invariant 276).
  - A dirty directory re-reads at most once a minute; a clean one, every 10 minutes.
  - Background work that reads it many times in one pass (Summaries) uses `recent()`: the rows in memory, never the
    re-read a dirty mark owes, which the engine tick does within 15 s. A pass about to confirm more agents than the
    agent list has pages takes that list alone, once (`listAgentsNow`).
  - An agent list counts from the moment it started: `confirmLoaded` trusts it within that tick, for 15 s at most, and
    never for an agent that closed since. An older answer never replaces a close or a newer list, and a list asked for
    before a session open made an agent a contributor never takes it off (`contributorsBy`, invariant 1380).
  - Before anything that could load an agent, re-read that one agent.
- `server/plugin-list.ts` (`PluginList`) is the one read of Paseo's plugin list (`plugin.list`): the Progress owner
  check, Send to Paseo's setup card and Follow-up's own install row share it, joined while in flight and cached for
  `PLUGIN_LIST_TTL_MS` (5 min); Check again and an install's read-back read fresh. Invariant 501
  (`idle-daemon-reads-are-shared`): every idle-time daemon read has one owner per kind (this, or `DaemonDirectory`),
  so the idle worker stays well under `test:scale`'s 2 requests a minute.
- **Per-tick I/O** (2026-11-12: a live worker read ~49 MB/min, ~38 MB of it two other plugins' files re-read per
  workspace per tick, and opened a daemon WebSocket per workspace per tick, 96/min):
  - `server/shared-file.ts` (`readSharedJson`): Session Guard's `state.json` and Smart Session's `compactions.json` are
    read and parsed again only when their inode, size or mtime changes; the parsed value is shared and read-only
    (`observe-reads-shared-files-once-per-tick`).
  - `sharedDaemon` (`server/daemon.ts`): `PaseoGateway` (and its directory) share one daemon connection, so a tick
    opens at most one whatever the workspace count (`one-daemon-connection-per-tick`). It sits in the same client set
    as `withDaemon`'s, so `closeConnections` closes it within `stopWorker`'s deadline and nothing opens after stop.
  - **A running worker holds one daemon connection** (`a-running-worker-holds-one-daemon-connection`). Nothing closes
    the shared connection for being unused: it closes on stop, a dropped one closes at once with its calls (`a-dropped-connection-ends-its-calls`), and
    `SHARED_CLIENT_MAX_MS` (30 min) replaces a long-lived one. No idle bound is safe: the engine's loop waits `TICK_MS`
    after a tick ends, a tick's daemon calls come before its GitHub reads, and a paused tick (the governor) calls the
    daemon not at all. 2026-11-13 live: a 5 s idle close opened one per tick (39 hellos in 12 min); 2.0.1-beta.7's
    `TICK_MS` + 10 s still closed and reopened it every 80-130 s (22 hellos in 30 min, "Client closed" each time).
    Guarded by `tests/daemon-connection.test.ts` (the real loop with 12 s of reads and paused ticks opens one
    connection; only stop, a drop or the max age replace it; `sharedDaemon` has no timer).
  - **An RPC's client ends with it** (`an-rpc-s-client-ends-with-it`). Paseo 0.23 closes a handler's `context.paseo` when
    the handler returns, or after 30 s while it still runs. So `handle()` never passes it on: every handler gets
    `lastingApi()` (`server/lasting-api.ts`), Paseo's API over the shared connection above, as do timers, dispatches, the
    message lines and the jobs. A held plan runs on the confirming call's. Paseo takes a chat row only from a plugin's own
    client, so those go through `follow.plugin-call`, an RPC the worker calls on itself (`server/plugin-call.ts`).
    Hooks and native tools keep the client they were given, which lasts on every Paseo.
    Guarded by `tests/rpc-client-ends.test.ts`.
  - `InboxStore` keeps what `inbox.json` holds after the first read; it's the file's only writer. Its mutations copy
    only the entries they touch (`a-mutation-copies-only-what-it-changes`, below), and the worker writes the file at
    most once per `INBOX_WRITE_MS` (2 s, `the-inbox-writes-at-most-once-per-window`, below), outside its mutation
    queue (`an-ack-never-waits-on-the-disk`, above).
  - Guarded by `tests/observe-io.test.ts`.
- `server/store.ts`: `state.json` stays in memory once loaded. `mutate()` serializes changes. Writes are batched (at
  most one a second) and skipped when nothing changed. `onChanged` writes `scopes.json` for the hooks and the
  bridge.
- **Only real changes are written** (`store-writes-only-real-changes`). PR read timestamps (`snapshot.observedAt`,
  `deployment.observedAt`) and discovery's history scan time (`inventory.scannedMessageAt`, which nothing reads back;
  4 of 7 live writes moved only it) are volatile: a mutation that changes nothing else stays in memory and reaches
  `state.json` with the next real change, after `VOLATILE_WRITE_MS` (5 min), or on close. `InboxStore` writes compact
  JSON, skips unchanged states, and holds a lastSeen-only change for up to `LAST_SEEN_WRITE_MS` (5 min); the worker's
  stop flushes it (`stopWorker`). 2026-11-12, live: 17 of 19 `state.json` writes (1.3 MB each) only moved read
  timestamps, and 14 of 14 sampled `inbox.json` writes were lastSeen-only or identical. Guarded by
  `tests/store-writes.test.ts`.
- **A tick copies the state at most once** (`a-tick-copies-the-state-at-most-once`). The engine's per-workspace writes
  use `mutateWorkspace` (one workspace copied), never a whole-state `mutate`, and a tick runs inside `Store.batch`:
  its mutations apply in order in memory, and `state.json` is saved (or scheduled) and `onChanged` runs once, at its
  end (`MAX_HOLD_MS`, 10 s, commits a stuck tick's changes anyway). An untouched workspace (same state object, same
  runtime, no new PR read, full pass under `OBSERVE_FULL_MS`) isn't copied at all, and `statusCheck` skips it until
  its inputs change or the 5-minute sweep. A save validates only the workspaces that aren't the objects it last
  validated (`Store.validate`), so unchanged workspaces keep their identity; tests also parse every write whole
  (`FOLLOW_UP_STORE_FULL_VALIDATION`). The directory's agents are indexed once per snapshot (`agentIndex`), and
  `InboxStore.snapshot` is shared and deep-frozen; a quiet `Inbox.tick` records lastSeen without copying the inbox
  (`touchLastSeen`). 2026-11-12, live 2.0.1-beta.2: a cold-start tick copied the 1.7 MB state ~150 times, and the
  worker sat at ~450 MB RSS (85 MB live heap). Whether a moved read time counts is asked once per workspace, never per
  PR (`sameReads`), and a `store.mutate` never returns its draft: the return value is copied for the caller
  (`tests/quiet-worker-work.test.ts`). Guarded by `tests/tick-copies.test.ts`, the agent-index test in
  `tests/never-wake.test.ts`, the quiet-tick test in `tests/inbox.test.ts` and `test:scale`.
- **A nudge costs its workspace** (`a-nudge-costs-its-workspace`). `Engine.nudge` (a turn end, an action, a tool that
  registered a PR) runs a tick scoped to the nudged workspaces: their PRs are read, only they are observed, and their
  discovery is `PaseoGateway.discover` with `scope`, which places only those workspaces and rescans only their dirty
  agents. A dirty agent's rescan takes the turn read still kept (`TurnTimeline.since`, no daemon request), so a PR the
  turn just opened shows at once; one without a kept read (its next turn already started, the read expired after
  `TURN_READ_KEEP_MS`, or no cursor yet) is read by the nudge itself, from its cursor, so nothing moves to the timer's
  tick or into the idle window. Each row is applied with `mutateWorkspace` (`Engine.discoverScoped`), never a
  whole-state `mutate`. The timer's tick still discovers and observes everything. A nudged workspace that needs the whole state (not yet
  saved, parked by the active-scope migration, or the migration not yet run) gets the full discovery instead.
  2026-11-13, run Y (the CI live shape, 140 workspaces): every turn end's nudge ran discovery over all 140 workspaces,
  a whole-state copy and an observation of every workspace, and the busy window grew V8's committed pages from 87 to
  165 MB. Guarded by `tests/nudge-costs-its-workspace.test.ts` (20 nudges of 1 of 140: no full discovery, no
  whole-state copy, no timeline read beyond the turn's own; after the turns end, idle ticks read no timeline).
- **A send never clones the whole state** (`a-send-never-clones-the-whole-state`). A send's claim, recipient, sent and
  acknowledgment writes, an answer's delivery writes and an agent's turn events (`server/turn-events.ts`: a superseded
  hold, the Done a turn ends, a woken dormant workspace, the history and Stop hold at turn end) each write the one
  workspace they are about with `mutateWorkspace`; no turn event walks every workspace. A whole-state `mutate` that
  remains (discovery, settings) hands back the saved object of every workspace it didn't change, so the next save
  validates only the changed ones. 2026-11-13, #139 fair-seed `test:scale`: 6 sends copied the 2 MB state for every
  write (93 MB) and made the next save re-validate all 140 workspaces (47 MB); RSS went 227 → 342 MB and stayed.
  Guarded by `tests/send-clones.test.ts` and `test:scale`.
- **A mutation copies only what it changes** (`a-mutation-copies-only-what-it-changes`; it generalises
  `a-send-never-clones-the-whole-state` to every store). Every store hands a mutation a copy-on-access draft
  (`server/cow.ts` `copyOnAccess`): a top-level field is copied when the mutation first reads it, and an item of a
  keyed collection (state workspaces, inbox entries, linked workspaces, Summary entries) when that item is first read.
  `finish()` builds the next value from the saved one, keeps every untouched or unchanged item's saved (frozen) object,
  and says what changed; the store validates and freezes only that, writes nothing when nothing changed, and
  serialises the file once per real write. `Store.mutate`, `InboxStore.mutate` and `JsonFileStore`
  (`server/json-file-store.ts`: `about.json`, `linked.json`, `rename.json`, read once and kept in memory; a stat per read
  picks up someone else's edit) use it. 2026-11-13 live (2.0.1-beta.4, 153-PR workspace, 86 inbox entries): every inbox
  mutation structuredCloned, validated and stringified the whole inbox 4–5 times, several mutations per agent turn;
  under live's turn rate that was 28% of the worker's 4.3 MB/s of allocation, and RSS stepped 315 → 405 MB with a
  harness-sized JS heap. Guarded by `tests/inbox-copies.test.ts`, `tests/store-copies.test.ts` (it walks every JSON
  writer in `server/`: a new store must use the draft or carry an exemption with its reason) and `test:scale`'s busy
  window.
- **A derived view is built when it is read** (`a-derived-view-is-built-when-read`). A view with one reader is built
  for that read, never on a timer in case it is read. The Assistant's digest (`overseer-digest.json`) is read only by
  the Assistant's UserPromptSubmit hook, and a change triggers nothing, so the worker builds it on `agent.turn_started`
  for the Assistant (and at start() and recreation). That build always writes, with `builtAt`; `at` stays the last
  content change, and other builds rewrite only when the hash moves. The hook (`freshDigest`) can't ask the worker
  for a build, so it takes the file when its `builtAt` is newer than the one it last consumed (kept in
  `hook-state/overseer-seen-<agent>.json`) and under 5 s old; otherwise it polls every 100 ms for up to 1.5 s and
  then uses what is there. A 10-min backstop (`DIGEST_BACKSTOP_MS`) bounds how old that fallback can be; a backstop
  build is fresh for a turn only inside the 5 s window. The tight-memory skip still applies. 2026-11-14 (main
  db5f455, live mix): the 15 s inbox tick rebuilt it from the whole Home model, 2.7 MB at 139 workspaces: ~55 of the
  worker's ~480 MB per 5 min, the "Home/overseer views" category.
- **A mutation costs what it changes** (`a-mutation-costs-what-it-changes`). Copying only what changes isn't enough
  when the bookkeeping walks the whole store: `finish()` reads only the ids the draft wrote, copied or deleted (the
  collection proxy records them) and copies a record once, only when one of them changed; `plain()` allocates a copy
  only from the first part that holds a view. A field that is only ever read whole and replaced whole drafts as kind
  `frozen`: the draft hands out the saved, deep-frozen value (readonly in its type, so a reader can't change it in
  place), a replacement keeps the saved items it carries, and the store validates only the items it adds plus the cap
  (`InboxState.briefOrigins`, `BRIEF_ORIGINS_MAX`). A pure reader that walks a whole draft item reads `peek()`, the
  saved value, so the walk makes no view per nested object (`Inbox.apply` hands `reduce` the saved entry; `reduce`
  copies before it changes anything). A caller that can decide from the frozen snapshot that nothing is due drafts
  nothing (`Inbox.questionsChanged`, like `Inbox.tick`). 2026-11-14 (2.0.2-beta.0, live turn mix): the inbox was the
  worker's top allocator, 160 of ~600 MB per 5 min; per turn the inbox allocated ~900 KB, 685 KB of it
  structuredCloning, shadow-walking and zod-parsing the 500-item briefOrigins log, and `questionsChanged` drafted the
  inbox on half the turns without ever changing it. Now ~94 KB a turn. Guarded by `tests/inbox-mutation-cost.test.ts`.
  The write follows the same rule: `inboxJsonParts` builds `inbox.json` from cached UTF-8 bytes per saved, frozen value
  (each entry and top-level field; a frozen object never changes, so its bytes stay right while it lives), and
  `writeParts` writes them with `writev`, looping over partial writes, into the same temp file and rename. The bytes
  are exactly `JSON.stringify(state)`'s (members in insertion order, undefined left out), so nothing reading the file
  changes. Cached strings joined into one 133 KB string per write would allocate more than `JSON.stringify` itself;
  only skipping the whole-file string saves anything. 2.0.2-beta.1 live mix: the whole-inbox stringify was 26.5 of the
  inbox's 76 MB per 5 min; a one-entry change and its write allocate 93 KB (main 181).
- **A kept buffer owns its memory** (`a-kept-buffer-owns-its-memory`). Node cuts small buffers out of a shared 64 KB
  block, and one that is kept keeps its whole block. Bytes that outlive the call that made them (an inbox entry's, a
  pull request statistics record's, what is left of a run file) go through `server/own-bytes.ts`; bytes used once stay
  with `Buffer.from`. An inbox entry's key is in front of its bytes, so no list of keys outlives the agents.
- **A send lists agents at most once per tick** (`a-send-lists-agents-at-most-once-per-tick`). The engine starts each
  tick on the gateway (`tickStarted`). A send reads its own workspace's agents once in that tick
  (`DaemonDirectory.workspaceAgents`: Paseo's workspace filter, plus by id the main agent and any agent Follow-up knows
  there that the answer lacks) and then those rows, which lifecycle events keep patched. A pull request's own agent is
  asked by id (`agentNow`). Within the tick a "loaded" row that was answered for is trusted without a `fetch_agent`, each
  agent's subagents are listed at most once, and the send reads its recipient and the recovery-labelled agents from the
  answer. The agents that tasks name only feed status lines, so they come from the rows in memory. Until 2026-12-29 a send
  re-listed every agent once a tick; Paseo 0.23 builds them all for each page of an unsorted list. 2026-11-13: each send listed every agent three
  times and fetched its recipient (46 daemon requests a minute for 6 sends). Guarded by `tests/daemon-load.test.ts`,
  `tests/send-reads-its-workspace.test.ts` and `test:scale`.

## Lifecycle of an agent session

At `agent.session_open` (`purpose: "interactive"` only), the worker decides the agent's role:

- **Assistant**: labelled `follow-up.overseer=1`.
- **Tracked main**: the workspace's `mainAgentId`.
- **Contributor**: another root agent of a tracked workspace.
- **Recovery**: the agent Follow-up launched to run a recovery batch (labelled `follow-up.recovery`, and the
  batch's `recipientAgentId`). It isn't a root agent. It gets `FOLLOW_UP_RECOVERY=1` and the reduced core set.
- **Untracked root**: a root agent in a workspace Follow-up doesn't track.
- **Subagent**: anything else. It gets no Follow-up tools.

A brand-new agent's first session gets the same treatment as any later one. Paseo runs `agent.session_open` before
it lists the agent it is creating, so when the workspace is followed by default, discovery counts the opening agent
from the request (`discover(..., opening)`) and tracks the workspace with it as the main agent in that session
(invariant 118).

Paseo starts its plugins before it answers connections, so an agent can open while the worker can't read Paseo at all.
`server/missed-opens.ts` remembers that workspace and asks again until Paseo answers, then follows it if it would have
been followed at its open and still would be (`a-missed-open-is-followed-later`). It doesn't wait for the engine's
tick, which the governor holds on a busy machine.

`withTools` then attaches the matching tool set natively, or through the per-launch stdio bridge, and sets the
`FOLLOW_UP_*` env flags that the hook reads. The full list is in [hooks.md](hooks.md#env-flags). `withWait` adds Wait's tools to every interactive Claude session on top ([wait.md](wait.md)).
