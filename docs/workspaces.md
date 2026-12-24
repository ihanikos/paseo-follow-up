# Workspaces: discovery, ownership, repairs and Done

## Discovery and following

- **Follow every workspace (default since 1.3.0-beta.2).** Every Paseo workspace with an agent is followed, except
  opt-outs. Settings → Agents holds the switches and the per-project and per-workspace exceptions
  (`shared/settings.ts`: `followsByDefault`, `optedOut`, `migrateFollowEvery`).
- **A workspace needs no project** (invariant `a-workspace-needs-no-project`). Paseo 0.22 makes workspaces with no
  project (`projectId: null`, a folder Paseo manages). They are followed, enrolled and tracked like any other.
  - Paseo hides them and their agents from a client that doesn't declare `projectless_workspaces`: lists skip them and
    a read by id answers null. The worker's client declares it (`WORKER_CAPABILITIES`, `server/daemon.ts`). The API
    Paseo hands a plugin's handlers can't, since Paseo opens that connection itself, so every handler gets it through
    `wholeServer` (`server/whole-paseo.ts`): a null from an agent's or workspace's `refresh()` is asked again on the
    worker's client, only on a host with the feature. If that second look fails, the read throws: no answer is
    never "none", which would make a parent look like it runs on another host. Register handlers on that server, never on Paseo's own.
  - Whether a workspace is followed by default reads its own project id (`projectFollowed`, `shared/settings.ts`), never
    the project list, so a project missing from that list doesn't stop it either.
  - They share one switch, the **No project** row last in Settings → Agents (`NO_PROJECT_ID`), shown while there is
    such a workspace or the switch was set.
  - Rows, groups, filters and tools say "No project" (`projectLabel`, `shared/project-label.ts`), Paseo's own words.
  - Their repository, when their folder has one, comes from the checkout.
  - Paseo deletes such a workspace's folder when it's archived, and holds back the archive while the folder has files.
    Follow-up never forces it (invariant 1148.3) and shows Paseo's reason.
- **Discovery** (`server/discovery.ts`, called by `engine.tick()` through `PaseoGateway.discover`):
  - Builds `DiscoveredWorkspace` rows from the directory's root agents. `applyDiscovery` adds or updates
    workspaces, and `applyHistory` fills goal and PR candidates from the distilled history
    (`server/history-cache.ts`).
  - Track and interactive session startup must not scan transcripts or wait for a daemon-wide refresh. Persist
    activation before returning, and leave history and external status to background work.
  - A regression test blocks the global refresh to keep successful activation from timing out again.
- **Archived is Paseo's state, never a latch** (invariant 111, `an-ask-from-a-live-agent-reaches-the-developer`,
  `shared/reopen.ts`). `workspace.archived` marks a workspace archived; it is followed again as soon as Paseo shows it
  live (`paseoShowsLive`): listed and not mid-archive, or, with its record still archived, its main agent unarchived in
  it. Paseo unarchives an agent when anyone prompts it, leaves the workspace record archived and sends no event for
  either, so every path that can see it reopens: the main agent's turn start (`turnStarted` in
  `server/turn-events.ts`, which also ends a Done, so new scope makes the workspace working again), any of its tool
  calls (`reopenForCaller` in `index.server.ts`, before `callerWorkspaceId` and `needs_you`), and the engine's pass over
  archived workspaces each tick (`Engine.reopenArchived` through `PaseoGateway.reopenable`, from the directory's rows
  only). `observe` reads such a workspace as live, so it isn't archived again. A workspace another plugin made with
  `background: true` is missing from Paseo's plain lists with its agents, which doesn't make it archived. After each full
  read the directory asks for the followed ones the plain list left out (`follows`, `askAsides`; `withFollowed` for one
  followed since), only when Paseo's `features.backgroundWorkspaces` says it knows `includeBackground`. Up to three are
  asked by id, two requests each; more are found in one list of the background workspaces, and only when more than three
  are there do their agents come from one list of every agent. Nobody pays for one that isn't followed. One Paseo has no
  workspace for (often a record whose main agent was never archived) isn't asked about again on full reads: only when
  its agent's turn, its tool call or an event names it (`heardOf`), or a look at it ten minutes later. The answers stay apart in `DirectoryRows.background` and `backgroundAgents`: `followedRow` and
  `allAgents` read them for that workspace's own look, its Needs you row and an agent named by its id; no list, count,
  search or discovery does, so Follow-up finds no PRs in such a workspace's chats by itself (`register_pr` works). A
  request that fails keeps what was known and is asked again: it never reads as archived. Tests:
  `tests/followed-background-workspace.test.ts`, `tests/background-agent-gets-its-message.test.ts` and, on a real Paseo, `scripts/check-followed-background.mjs`. Reopening also clears the main agent's
  Needs-you row (`Inbox.reopen`). While Paseo still has the workspace archived, every write tool (`agentWorkspace`
  with `write`: `ask_question`, `update_obligation`, `register_pr`, ...) refuses with why and what to call
  (`archivedAskError`: `needs_you` kind=decision, and ask the developer to unarchive it), never an ok that records an
  ask nobody sees; `enroll_workspace` still reopens it with a new goal. Tests: `tests/archived-asks.test.ts`.
- **Dormant.** A workspace whose agents had no use (a user message, or the main agent's own work: `recentlyUsed`) within the active window (Settings → Agents, `activeWindowDays`)
  is dormant. It stays listed but gets no PR or agent observation until it's active again.
- **PR submission discovery** (`server/submissions.ts`):
  - Uses only completed shell-tool receipts from workspace root sessions. Never a repository-wide worktree scan,
    and never plain PR mentions or links in chat.
  - Receipts are constrained by the GitHub repository identity of the workspace's project.
  - Explicit registrations, exclusions (`server/exclusions.ts`) and existing owners are preserved.
  - One PR whatever the case of its repo's name (invariant 418): a receipt keeps the link's case, every "already
    tracked" check compares keys without case (`samePrKey`), `register_pr` (`server/register-pr.ts`) updates the PR it
    finds that way, and a PR saved twice before is folded into one (`foldCaseCopies`).
  - Tests cover secondary worktrees and an unavailable recorded owner.

## Root agents, subagents and roles

- **Root vs subagent** (`server/workspace-agent.ts`, `isWorkspaceRoot`). A parent-agent label alone doesn't
  identify a workspace subagent. Look for the parent on this daemon first and compare workspaces: only a parent in a
  different workspace makes the agent a root. When Paseo says the parent isn't here and `paseo.parent-server-id`
  differs from the local daemon ID, the parent is on another host and the agent can own its local workspace
  (`workspaceRootOrigin` says `remote`). Paseo writes that label on every `create_agent` launch, with the launching
  host's ID, and it can go stale (a re-import under a local parent, a new daemon ID), so the label alone never makes a
  local subagent a root. A failed lookup, an unresolved parent without a foreign label, or an unknown local ID grants
  no new scope. Follow-up keeps the parent labels and leaves Paseo's completion subscriptions intact.
  Discovery, tool access and recovery handoff use this same check.
- **Background agents** (`server/background-agents.ts`). On Paseo 0.16 another plugin can run a helper with
  `background: true` (no tab, no notifications, left out of Paseo's agent lists). Such an agent is never a root:
  - no action tools, no `needs_you` and no Stop-hook nudge at session open;
  - no Wait;
  - no inbox rows for its turns;
  - no directory row.
  Paseo sends the flag only in the agent snapshot (`fetch_agent` / `agents.ref(id).refresh()`), not in lifecycle
  events or `session_open`. On 0.16 a brand-new agent's snapshot doesn't exist yet at `session_open` (checked in the
  0.16 harness), so its first session still gets the tools. The worker learns the flag at `agent.created` and
  writes `background-agents.json`. The hook then skips the agent (no context, no Stop-hook nudge), tool calls are
  refused (`isWorkspaceRoot`), and later session opens skip tools and Wait. `BackgroundAgents` remembers only
  "yes": the flag is fixed at creation, and an early "no" must not stick. A failed read counts as not background.
  On 0.15 the field is absent and nothing changes. Guarded by `tests/background-agents.test.ts`.
- **Helper workspaces are background workspaces** (`shared/helper-workspaces.ts`, `server/helper-workspaces.ts`,
  invariant 1164). An agent with any `<plugin>.helper` label (any value; Smart Session's `smart-session.helper` is one)
  counts as a background agent too (`isBackgroundAgent`), so the directory drops it from its rows. No plugin name is
  built in. A workspace whose agents, live or remembered archived, were all helpers is a background workspace: the
  directory tells `HelperWorkspaces` about every agent it sees (`onAgentsSeen`: full lists, single fetches, creations)
  and session open's snapshot does too; it keeps per workspace whether a helper and whether a real agent was seen
  (`helper-workspaces.json`, newest 5,000). Home's feed carries `helperOnly` (a helper seen, no real agent seen or
  live, not tracked); the client's Paseo list (`client/home-data.ts` `markHelpers`) draws those rows as background
  workspaces, so they list only with Show background on, and the Assistant's lists leave them out unless it is on.
  Such a workspace is never tracked, so it is never Finished or archived by Follow-up. Guarded by
  `tests/helper-workspaces.test.ts`.
- **Roles:**
  - **Main agent:** owns goal, tasks, questions, the spec and Done.
  - **Contributors** (other root agents): get PR status, registration and sync, and the few actions their role lists ([rpcs-and-tools.md](rpcs-and-tools.md)).
  - **Recovery agents:** a separate agent that reads history for missed PRs and tasks, and never edits code.
    `server/recovery-config.ts` applies Settings → Agents' recovery role; `server/recovery-handoff.ts` proves a
    handoff without reading timelines.
    On a host that advertises `features.backgroundAgents` (Paseo 0.16) it is created `background: true`
    (`withBackground` in `server/daemon.ts`): no tab, no notification, no sidebar row; its batch shows in the panel.
    Follow-up skips background agents at `agent.session_open`, except the one its own record names as a recovery
    recipient (`recordedRecoveryAgent` in `server/tasks.ts`, never labels), so it keeps its tools on every session.
    No plugin API releases an agent by id, so "unloads" means host-collectable: a settled batch leaves nothing that
    vetoes Paseo's idle-runtime cleanup (`recoveryCollectable`). Paseo 0.15 creates it exactly as before.
- **The PR owner.** `server/pr-owner.ts` records the latest explicit registering agent on each PR. Legacy
  registrations keep their workspace main. Duplicate claims are ambiguous: never route by recency or by title.

## Changing the main agent

All changes go through `setMainAgent` (`server/discovery.ts`) and are recorded in `mainHistory`. There are four
kinds:

| Kind | When |
| --- | --- |
| `handover` | The recorded main is archived or gone, or has read "closed" for 30 minutes without a break (`MAIN_CLOSED_HANDOVER_MS`). A live root agent takes over: the one the developer wrote to last, then the newest (`successorMainAgent` in `server/daemon.ts`). One launched from another host takes over only from an archived or gone main. |
| `handBack` | The original main reads live again before the successor did any main-agent work (`handBackMainAgent`). Main-agent work is any `MAIN_WORK` call (`markMainWork`). |
| `developer` | "Make main agent" in the panel (`follow.control` with `mainAgentId`). |
| `claim` | The `make_main_agent` tool (planned: the agent confirms its own dry run). It passes `requested: developer` when the developer asked, which is refused only while the main is mid-turn, and `requested: self` otherwise. `checkMainClaim` (`server/discovery.ts`) applies the rules: refused while the main is mid-turn; a self-claim also needs the main archived, gone or closed 30 min, or every open PR registered by the claimant and the main idle 24 h; a 30 min cooldown after any change; no reclaim within 2 h. |

A demoted agent is told once, on its next turn, through the hook (`demotedNotice` in `server/agent-hook.mjs`).
Tests: `tests/main-claim.test.ts`, `tests/main-handover.test.ts`.

## Repairs: batches

`server/engine.ts` (`Engine.tick`, every 15 s, skipped while the governor holds background work) does the following:

1. Runs discovery.
2. Observes PRs (`server/github.ts`, plus `server/graphite.ts` in Graphite repositories) and each active
   workspace's main agent (`PaseoGateway.observe`).
3. `reconcile` builds tasks from PR state: conflicts, failing required checks, review threads, restacks
   (`tasksFor` in `server/tasks.ts`). It then builds a pending **batch** for the main agent, with one prompt from
   `batchPrompt`, also in `server/tasks.ts`.
4. Auto-sends a pending batch exactly when `sendDecision(w, now)` (`shared/send-decision.ts`) says `send`. It is
   the one rule: every surface's batch line shows its `reason` (status invariant 1018,
   `the-send-line-matches-the-send-decision`), and it reads only what the refresh persisted before deciding
   (`mainBusy`, `runtimeReason`, `sendWait`, PR reads, the batch's last refusal). It sends when:
   - Auto-send is on, nothing is held, and the agent isn't dormant or gone.
   - The batch has no completion check.
   - The main agent was in use within the active window (the developer's message or its own work, invariant 1;
     `activeWindowDays`, Settings → Agents, in its fold; else
     `sendWait` is `stale` and it waits for their Send). Whether Paseo has it loaded doesn't matter (Q177): the send
     resumes it.
   - Fewer than `maxAutoSends` Auto-send turns run across all workspaces (invariant 133; else `sendWait` is `limit`,
     and turns go oldest batch first). The developer's Send and messages an agent asked for skip this, and so does a
     batch with a restack (invariant 463, `paceExempt`): it counts toward this and the hourly pace but neither holds it.
   - The main agent is free: `mainBusy` (`server/daemon.ts`
     `observe`, the same read that sets `runtimeBusy`) is its own turn (`turn`), its own background job while Wait for
     background jobs is on (`jobs`), a permission prompt or question (`permission`), a Session Guard pause (`guard`) or
     a compaction (`compacting`), each said in `MAIN_WAIT`'s words. Another agent in the workspace, a subagent the main
     agent started, or the main agent's provider subagents never hold a repair (Q96 = A, invariant 1018,
     `a-repair-goes-to-a-free-main-agent`). While the main agent is busy, Send now is offered and taken: the repair
     waits in the queue and goes on the tick that sees the main agent free.
   - Setup isn't holding auto-sends (`sendWait` is `setup`).
   - No other batch is open (`sending`, `sent`, `blocked`, `uncertain`).
   - Every PR reads cleanly when the batch has PR tasks (`needsPrObservations`): "waits for a clean read of #2 (…)".
   - No refusal in the last settle window, and 60 s (`SETTLE_MS`) have passed since the batch was created.

   One pending batch per workspace is updated in place as tasks come and go, and its settle clock stays at the
   first queued task: a task that joins a batch older than 60 s goes out on the next refresh, and a flapping check
   can't keep it "in a moment". A batch is cancelled only when nothing is left to send. Past its settle minute a batch
   that still waits says since when on Home's Sending row, the PR row and Paseo's sidebar row ("Restack waiting since
   16:09", the Waiting badge; invariant 463).
   A refused automatic send (the dispatch's own re-check: the agent just started a turn, task dependencies changed)
   is stored on the batch as `refusal` and is the line's reason ("didn't send: … · tries again shortly"). It is
   retried once per settle window, and cleared by a send or a changed task list. Otherwise the batch waits for the
   developer's Send (`follow.send`).
5. Batch states: `pending` → `sending` → `sent` → acknowledged (`acknowledge_batch`), or `blocked` or `uncertain`.
   - No routine Retry (Q50). A sent batch whose agent sits idle 2 minutes (`UNACKNOWLEDGED_MS`) without an
     acknowledgment is settled from GitHub (`settleUnacknowledged`, `shared/send-decision.ts`): tasks GitHub no
     longer shows are done, and still-open ones go back in the queue (`completed` with `unacknowledged`, which
     `reconcile` doesn't count as delivered). The per-task cap below decides when an unchanged condition stops going
     out. A refused acknowledgment, and the agent's own `blocked` acknowledgment (its reason is the Needs-you text),
     still block.
   - **A stuck batch leaves once nothing it asked for applies** (`a-batch-item-leaves-once-nothing-applies`). Every
     `reconcile` re-checks a `blocked` or `uncertain` repair batch against the tasks the PRs show now, as it does a
     queued one (`stillApplies`, `shared/send-decision.ts`): once no task's condition (key and fingerprint) is still
     open, because every PR merged or closed or the review was dismissed or replaced, the checks pass or the conflict
     is gone, it leaves Needs you and the queue with the reason and its blocker's own time. An answer the agent gave
     keeps its state and words and gets `movedOn` (`why: "gone"`, "No longer needed: #142 merged."); an unconfirmed
     send settles `cancelled`. A PR GitHub didn't answer for still applies (unknown is not off). `recover()` runs the
     same pass at start-up over every tracked workspace, dormant ones included, so a batch an older release left stuck
     clears.
   - **A changed review is an update, never a cancel** (`a-changed-review-updates-never-cancels`). A stuck batch whose
     exact condition is gone but whose task key is still open (the same review with new threads or replies) changed:
     it gets `movedOn` with `why: "changed"` (`changedNotGone`), never "No longer needed", and the next message says
     what moved in counts ("since the last message: 2 new threads, 1 with new replies", `taskUpdate` over the task's
     `parts`, the review's `threadId@updatedAt`). A batch with `movedOn` never holds the queue (`holdsQueue`) or shows
     as stuck (`stuckBatch`); Activity words it as updated, sent again or no longer needed, muted. Retry on an answered
     batch marks it `movedOn` `retried` instead of rewriting it `cancelled`. `acknowledge_batch` takes
     `outcome: "in_progress"` when the agent or its own subagent is already on it: the batch settles `completed` with
     `inProgress`, and its unchanged conditions count as delivered until background work seen after the answer, or the
     agent's own `wait_for_checks` on that PR, ends (`workSeen`), or GitHub changes (`inProgressHolds`, at most `IN_PROGRESS_MAX_MS`, 2 h), so the same items are never
     sent again meanwhile. The answering turn's own end doesn't count: it often waits for checks. Other agents' work keeps a sent
     message open at most `IN_PROGRESS_MAX_MS` after it went out, and an agent in `error` or `closed` reports no
     background work (`backgroundCount`), so a busy signal that can't clear never holds auto-sends. `healBatches`
     (in `recover()`, logged in counts only) relabels a churned "No longer needed" whose task a later batch carried,
     restores an answer a Retry rewrote, and sets aside an older answer whose exact conditions went out again.
   - **A human-only outcome is a human item** (`a-human-only-outcome-is-a-human-item`). `acknowledge_batch` blocked
     with `humanOnly: true` says nothing is left for an agent: only a person can move it (a reviewer must re-review or
     dismiss a stale review, access must be granted). The batch settles `completed` with `humanOnly`, and `reconcile`
     holds each still-open condition as `person` (`personHeld`): never re-sent on its own, never "The tasks didn't
     finish", and it doesn't hold the queue. Needs you shows a PR item ("#142 waits on its reviewer", the agent's words
     as detail) with Ask for re-review (the PR sheet's reviewers; `add_reviewers`), Hand back to agent (`follow.control`
     `retryTask`, the `retry_batch` tool with `task`) and the PR link. A changed condition (a new review, a new head)
     has a new fingerprint and goes out as usual; a merged PR ends it.
   - **A person wait ends with its PR** (`a-person-wait-ends-with-its-pr`, `shared/person-wait.ts`). An answer can name the PR it
     waits for (`waitingOn`, or the `result` of a `humanOnly` answer without one): a link, `owner/repo#N`, or `#N` of a PR
     tracked here. Once one of them merges or closes, the item goes out again, once, and says why ("You left this to a
     person ("Noor approving #44"); #44 merged since, so check it again"). It holds for a human-only outcome and for a
     person part, with any outcome. Only a PR that finished after the message went out counts, so an agent that answers
     the same again is left alone. A named PR that isn't tracked here is read with the pass while an answer waits for it.
     A failed check held human-only with no open PR named goes out once more 4 hours after the answer
     (`PARKED_LOOK_MS`), unless it came back before; after that it is the developer's. The end is latched on the answer
     (`Batch.holdEnded`), which `personHeld` and `personPart` read, and allows one send past the cap.
   - **A person part is a person item** (`a-person-part-is-a-person-item`). When only part of a batch waits on a person
     (one review thread needs the reviewer's call), the agent names it in `acknowledge_batch` `waitingOn` with any
     outcome and goes on with the rest (`Batch.waitingOn`). The agent's latest answer for that task decides
     (`personPart`, keyed by the task, not its fingerprint, so a review that keeps changing keeps it): while its PR is
     open, Needs you has a person item ("Part of #270 waits on its reviewer", the agent's words as detail, with Open #270
     first and Hand back to agent), and it headlines the workspace's row like any other Needs-you item. The headline's
     label says whom it waits on and its line says what ("Waits on reviewer · Part of the review feedback on #270",
     `personLine` in `shared/headline.ts`), never the label again (`say-it-once`). Every later
     message for that task ends its item with "Leave this part for a person: "…"", and its review count leaves that part
     out ("3 open threads" where the PR row says 4). An `in_progress` answer without `waitingOn` carries the part over; a
     completed or blocked answer without it, Hand back to agent (`retryTask`) or a merged PR ends it. `waitingOn` is
     only for a person, never an agent or a report: an explicit empty `waitingOn` takes a mistaken part back, and an
     agent still in progress may restate or clear it on the same batch (only the part and the words change).
   - **A person part leaves with its task** (`a-person-part-leaves-with-its-task`). Once the task's condition is gone
     (`taskGone` in `shared/send-decision.ts`, the conditions `tasksFor` yields a task by: the conflict resolved, no open
     thread, checks passing, the PR merged, closed or a draft, the task done or removed), `personPart` drops it for
     every reader: Needs you, the Home line and counts, the next message and its review count. While GitHub's answer is
     unknown it stays. Each pass records the gone task on the answer (`Batch.partGone`, `settleGoneParts`), so a
     condition that comes back later is new work without the old part.
   - A recovery batch follows the same rule: one that ends without an acknowledgment but caught the PR list up
     (`inventory.syncedRevision`) is done.
   - A reload mid-send makes it `uncertain` (`engine.recover()`). The next refresh reads the recipient's chat for the
     batch's `messageId` (`PaseoGateway.arrived`, at most once a minute, loaded agents only so nothing wakes): found,
     it's `sent`; missing, it goes back to `pending` under the same `messageId` and sends once; unknown, it stays
     `uncertain` and asks the developer to check.
   - Never-sent cancelled batches are pruned to `archive/` (`server/batch-archive.ts`).
6. **Holds.** A failed main-agent turn, or the developer's Stop, sets `hold` (`holdOnTurnEnd` in `shared/status.ts`),
   unless Session Guard owns the interruption (`server/session-guard.ts`, `sessionGuardOwnsInterruption`).
   - Only a Stop holds. Paseo reports a Stop, a turn replaced by a newer message (the developer's or another
     agent's) and a refreshed session all as "Interrupted", so `cancelCause` reads the context: a newer turn already
     started, or Follow-up's own queue started a send to that agent within `OUR_SEND_CANCEL_MS` before the cancel
     (`replaced`, `ourSendCanceled`, invariant 247: the newer turn the send starts may not be seen yet; a turn that began after the send is
     the send's own, so a cancel of it is a Stop), the turn was a `/compact` (`compaction`: its prompt, or Smart Session's queue showing a
     `/compact` it just delivered, `compactionDelivered`), the reason names a reload or close (`reload`,
     `closed`), else `stop`. When unsure it doesn't hold: a missed pause is cheap, a stuck one silently stops repairs
     (invariant `only-a-stop-holds`, `tests/cancel-hold.test.ts`).
   - Follow-up's automatic hold is run state: a newer main-agent turn (a different turn id, from anyone) means the
     agent was resumed and lifts it, on the turn start and, as a repair, on the next refresh (`holdSuperseded`,
     invariant `automatic-hold-is-not-stale`). A hold from before the interruption was recorded lifts on any
     main-agent turn. Any other hold stays until the developer resumes; Resume and the `clear_hold` tool clear any hold.
   - A lost provider conversation sets `goneAgent` (`server/delivery.ts`, `conversationGone`), and Follow-up stops
     sending to that agent.
7. **Done label.** Paseo's Done label is set only when the label changes. On Paseo 0.17.1 and later the worker sets
   none: Done is a sidebar row badge drawn by the client, and a Done label set before the upgrade comes off once
   (invariant 113, `row-badges-replace-sidebar-labels`).

The repair wording follows the PR workflow ([prs.md](prs.md)): the review-fix command (e.g. `/fix-pr`), and GitHub
retargeting instead of Graphite restacks.

## Repairs (Q49, Q141)

A PR condition Follow-up finds (a conflict, review feedback, a failing required check, a restack) is a repair: a row in the
panel's Messages to the agent card, with the message it rides (`shared/task-rows.ts`, `client/messages.tsx`); the agent's own
tasks are a separate card (tasks-are-the-agent-s). On screen the two never share a word (Q141): every count or line
about a queued or sent message says "repairs" (`sendItems`, `shared/send-words.ts`: "2 repairs", "2 repairs and 1 task"
when an Auto task rides along), and "tasks" means the agent's list. The message the agent receives keeps its own
wording. Nothing
is stored per repair: a row comes from the message it rides (the pending or sent batch), the tasks `reconcile` held
back (`heldTasks`), or a settled message (Done). The batch is the internal delivery record and never shows.

- **Only the developer's own PRs get repairs** (invariants 381-383, `shared/pr-ownership.ts`). Every "this PR needs
  work from our agent" decision goes through `repairable` and `reviewAsks` there: a PR someone else opened
  (`Snapshot.mine` false: GitHub's `viewerDidAuthor`, GitLab's author against the signed-in user) gets no repair, and
  push rights don't count, so a branch in the repository itself is treated like a fork. It still shows, with its
  facts, and the Overview says "waiting for its author". A thread the developer started, or answered last, is never
  fix work (`threadsToFix`). A change request on the developer's PR is fix work until they answer it
  (`changeRequestAnswer`): a push past the reviewed commit (GitHub only; GitLab doesn't say which commit a review was
  on), a re-request of that reviewer (GitLab clears its own state on a re-request), or a reply last on each of that
  reviewer's threads (on GitLab, which doesn't name who asked, every open thread someone else started). Then the PR
  row says "Waiting on <reviewer>" and no fix batch goes out. A snapshot from before 2.8 (no `mine`) reads as the
  developer's until its next read.
- **One rule for every task in a message.** Repairs and Auto tasks (obligations with Auto and a due trigger) ride the
  same message and get the same states: Queued, Sent, Needs you (capped), Done. The Done check isn't a task: it stays
  "Ready to finish" in Needs you.
- **Say it once.** The strip at the top of the Messages to the agent card ("Next message to Billing fix · 4 tasks · sends at 14:32 · waits a
  minute so new changes join the same message", with Preview and Send now) carries when and why, from `sendDecision`.
  A row in the message says only Queued or Sent (invariant `message-rows-say-it-once`). Send now shows only where the
  server takes it (`canSendNow`) and the send doesn't wait on the developer (then Send lives in Needs you only). While
  sent, the strip reads "Sent to <agent> at 14:32 · N tasks · waiting for it to report back" with Open agent. While the
  agent said it's already on them (`in_progress`, `inProgressHolds`) it reads "Sent to <agent> at 14:32 · N repairs ·
  already on it" (`ALREADY_ON_IT`), and those rows say only Sent: the agent's name is on the strip, never on each row.
- **The cap is per task, and it is the only one.** A turn without an acknowledgment always settles its batch
  (completed + unacknowledged). An acknowledged `completed` whose PR condition GitHub still shows, read after the
  acknowledgment (`readSince`), goes out again too. A condition that went out `NO_PROGRESS_CAP` times unchanged,
  acknowledged or not, is held as `capped`: it stays out of the next message,
  shows its own Needs-you row ("Conflicts on #142 are still there after 2 messages", Retry and Open agent), and the
  rest of the queue keeps moving (invariant `a-capped-task-never-holds-the-queue`). Retry (`follow.control`
  `retryTask`, the `retry_batch` tool with `task`) records the sends so far in `taskRetries`, re-arming that one
  condition. 2.0 betas that blocked a batch for this are settled by `recover()`, and a message the retired "three
  batches" rule blocked before it went out is re-formed under the cap.
- **An answered change request is handled** (invariant 305). GitHub keeps CHANGES_REQUESTED until the reviewer
  reviews again, which a review bot may never do. A change request with no open thread stops being a repair once the
  head moved past the commit its review was on (`reviewAsks`, `pushedSinceReview`, from `Snapshot.changesRequested`),
  or once the agent acknowledged a message carrying it (`changeRequestOnly`: no wait for a newer GitHub read, so no
  "nothing to fix" round trips). Its fingerprint is the review (its `submittedAt`), not the head, so the agent's own push
  never makes it new work; a newer review, bot or person, is. Open threads keep the usual rule.
- **Auto per task.** The task sheet's Auto-send switch (`follow.control` `taskAuto`, the `set_auto_send` tool with
  `task`) adds the task key to `manualTasks`; `reconcile` holds it as `manual` ("Auto off · stays with you").
- **Done.** A task that went out and is gone from GitHub is Done: "Billing fix finished it" when acknowledged,
  "resolved on GitHub" when the turn ended without one. A task GitHub cleared before it was ever sent vanishes, so
  flapping checks never flood Done.
- **Preview.** `nextMessage` is the exact text the agent gets (the pending batch's task lines, no id line). The task
  sheet highlights the task's own line. `workspace_status` returns it as `nextMessage` with the recipient, the
  reason and when it goes, so an agent sees what the developer sees.
- The recipient is the main agent's Paseo title (`mainAgentTitle`, read with the runtime), else "the main agent".

## Status model

Background work is work (Paseo 0.16): any member's `backgroundWork.count > 0` sets `backgroundBusy`
(`server/daemon.ts` `observe`), so Done waits ("Wait for background agents and jobs to finish"; a declaration is kept
and accepted when it clears). Make main agent waits too (`checkMainClaim`). A repair waits only for the main agent's
own job, and only while Wait for background jobs is on (`mainBusy` `jobs`: "sends when the main agent's background job
ends").

Two scopes, one read (Q96 = A, 2026-11-18). `runtimeBusy` and `backgroundBusy` are the whole workspace: every
non-recovery member's turn and background work, and, only when Done, a sent message's turn, an `in_progress` answer that
still holds its items (`inProgressHolds`) or a Done check going out
needs it, the provider subagents of idle loaded members. They decide Done and its check (`QUIET_WAIT`), the status
lines ("Agent handling", Home's running group), a sent message's acknowledgment clock and how hot a workspace's PR
reads are, because each of those means "all work finished". `mainBusy` is the main agent's own work and decides only
repairs: the auto-send, the developer's Send, the queue's resolve and re-check, and an answer's ride-along.

`shared/status.ts` is the one place a user-facing status is computed. `batchView(w, now)` picks the batch that
describes Follow-up's work right now: its phase (`queued`, `sent`, `stuck`), who it waits on (the agent's
turn, the open batch, an idle agent Follow-up won't wake, setup, or you) and its one line. A queued batch's reason
and who it waits on come from `sendDecision`, never a copy of its rules. Home's bucket (`trackedGroup` in `shared/home.ts`), the header live line (`liveLine`) and Needs you
all read it (`agentCard` stays as a pure helper for the invariants; the panel no longer draws an agent card). Rules it encodes:

- "Main agent is on it" only while a batch is really sent; a queued one reads "Queued for the main agent".
- Home's "Sending" (it replaced "Follow-up is fixing") only for a message in flight or queued to go out without the
  developer; one that waits on the developer is in Needs you only (`sending-never-waits-on-you`).
- The Done check never auto-sends, so it waits on you: Needs you shows "Ready to finish · ask the main agent to
  declare Done" with **Ask to finish**, whether Auto is on or off. Done settles any open Done check
  (`settleDoneChecks`).
- After a sent check settles without a declaration, the same completion condition stays delivered. The workspace row
  says **Done not declared** with the agent's acknowledgment when recorded. **Ask to finish again** in the row menu sends a new
  check in that one click (`controlAndSend`); it's refused while another message is queued or awaits acknowledgment. An older acknowledgment saved without a send timestamp has no reason or Ask again
  action.
- A queued batch never claims it "sends when the agent is idle". Repairs Auto won't send because the agent is idle
  and unloaded wait on you: Needs you offers Send (`waits-on-you-means-needs-you`).
- The Done check uses one wording everywhere (`FINISH_WORD`, `FINISH_ASK`, `FINISH_LINE`) and its own icon, never
  a wrench or a green check. A stuck Done check reads "The Done check didn't go through", never "repairs"
  (`stuckLine`), and an unconfirmed one "Check whether the Done request arrived", both with Retry. Only a refused
  acknowledgment or an unconfirmed delivery leaves it stuck: the agent's own answer, `blocked` included, settles it
  as Done not declared with the reason, on the workspace row with Ask to finish again (invariant 367).
- A Done with an unconfirmed deploy says so in the header and live line, and both cards use `unconfirmedNote`.

The invariants in `shared/status-invariants.ts` check these over a grid of states
(`tests/status-invariants.test.ts`). After each refresh the worker runs `violations()` and appends changes to
`plugin-data/follow-up/status-diagnostics.jsonl` (`server/status-check.ts`, rotated at 256 KB).
A workspace's first check waits until the worker is 2 minutes old, then at most 10 first checks run per tick
(`the-first-self-check-waits-out-start-up`), so a contradiction can take a few minutes to be logged after a restart.

## What each agent is working on

The panel and Home show each agent's line: what it is working on toward the workspace's goal, then its state.
"Capping the retry gap · 2 of 4", under it "Main agent · working 6m". One pure function builds it, `nowOf` in
[shared/now.ts](../shared/now.ts), for every surface and for agents (`workspace_now`), so they never disagree. The
line never shows a tool, file, command or to-do step, and it has no name on screen: no label, no placeholder. When
nothing is known, the state is the whole line.

**The work**, the first source that has one (`NOW_SOURCES`, invariant `the-line-takes-its-first-source`):

| # | Source | Example |
| --- | --- | --- |
| 1 | Work Follow-up handed the agent and it hasn't settled (a sent repair or task batch, while it runs) | "Fixing CI on #412", "Checking the work is finished" |
| 2 | What the agent stated: `sync_workspace` `milestone {now, done?, next?}` | "Capping the retry gap", 2 of 4 |
| 3 | The task it is working on (status working, `workingAgentId`, its agent working per `taskAgents`) | "E2E for the 60 s window" |
| 4 | Its one open PR, only when it owns exactly one | "#77 · In review" |
| 5 | A contributor's Paseo title (never the main agent's: that is the workspace) | "Retry tests" |

`shared/pr-status.ts` holds `prRowStatus`, the exact shared PR wording used by the list row and agent line,
and `prReference`, their shared reference formatter. The PR fallback uses the
PR row's words (Conflicts, Checks failed, Checking, Checks not started, Changes requested, In review, Approved, Draft, thread counts,
and Queued to merge). It keeps Shipping only without a complete status. A PR in the workspace project's own
repository shows #N; another repository, or an unknown workspace repository, shows owner/repo#N. Discovery
stores the project repository in `repo`, independently of owned PRs, so Home, the panel and `workspace_now`
use the same facts. The list row uses this same reference on compact and wide layouts; Home’s compact chip
keeps #N beside its qualified agent line, and its pending-check word is also Checking. Changes requested also
appears on the PR row, matching its detail sheet.

"2 of 4" comes only from the agent's own list: `done.length + 1` of `done + 1 + next`, no index to get wrong. Work
Follow-up sent is the line with nothing added. Not sources: the to-do list's in-progress item (the micro step, and
not every provider keeps one), a model call, and `sync_workspace`'s `summary` (a receipt).

**The state**: a pending permission ("Wants your OK · …"), an open stop question ("Asking you: …"), compacting,
working (since the turn started), a background job, waiting on CI for its PR (only while a check is actually
running: `checksState`, invariant 136; a required check that never started says nothing here, and the PR row reads
"Checks not started"),
idle (since its last activity), or closed. Unknown stays unknown: no made-up "Idle".

**Where it comes from.** The stated work is stored per agent on the workspace record (`milestones`), so the lists
and the panel read it with the rest of the workspace; it is cleared at Done and when the agent leaves the workspace.
The state reads the inbox row both the worker and the clients already hold (status, turn start, a permission,
background jobs) and the record (`mainBusy` compacting, `taskAgents`). Nothing here subscribes to a stream, reads
a timeline or wakes an agent. It works the same on every provider: the field rides the `sync_workspace` call (native
tool or the CLI bridge), and everything else is Follow-up's own state.

**Prompt cost.** About 40 words in `sync_workspace`'s schema (prompt-cached with the tool list) and one sentence in
the turn-end sync instruction ("Pass milestone when the milestone you're on changed."), on the hook and on
providers without one ([hooks.md](hooks.md)).

## Tasks (obligations)

**The developer's view: Agent's tasks** (`shared/task-view.ts`, `client/tasks.tsx`, invariant `tasks-are-the-agent-s`).
Tasks are the agent's to-do list, so the panel folds them to one line by default, in every state: "Agent's tasks ·
6 open · 2 due · 1 stale". Due is the agent's normal work and stays neutral; only stale (due, nudged twice, no answer)
is amber. Opened, a row per open task: a glyph per kind of move (a dot for due, amber for stale, a PR for "After #232
merges", a calendar for a re-check, a pause for blocked, a hand or question bubble for one in Needs you), the title, and
one line saying what moves it (`taskViewRows`). Stale and due come first, oldest first, each with the agent's note under
it; a task waiting on the developer reads "In Needs you" (no question id) and opens it there, and comes last. A row
opens in place: the whole note, its agent, and "Send on a schedule…", the developer's override (`update_obligation`
`trigger` is the agent's way). Finished tasks leave the card for Activity ("Task done · …", with the evidence); the
footer says "3 finished this week · in Activity". The send queue and the repairs are the Messages to the agent card
(`client/messages.tsx`). The header's live line names the task the agent owes ("Due: …", "Stale: …") before any
waiting one, and a waiting one says what moves it ("Check alert emails in staging · after #232 deploys").

- **Who is working on a task** (invariant `a-task-only-says-working-when-its-agent-is`). `update_obligation` with
  `status: working` records the calling agent as `workingAgentId`, or the agent it names with `workingAgentId` (an
  orchestrator's subagent; refused unless Paseo knows that agent). The record keeps it after the task moves on, and
  `workspace_status` shows it. The task row and the Task sheet never read "working" off the stored status: their line
  comes from `taskStatus` (`shared/task-status.ts`), which names that agent and its live state from
  `taskAgents` on the workspace (Paseo's agent directory, metadata only, so nothing is woken): "<title> working" (spinner),
  "<title> idle", "<title> closed" ("Agent closed" when the name is unknown) or "<title> archived". With no agent recorded it reads "In
  progress"; with a recorded agent whose live state isn't known (not read yet, or Paseo doesn't list it) it reads
  "Agent unavailable": words only, no live state, no link. While the agent is open (working or idle) the row has **Open agent** and the sheet an **Open agent**
  button, which open its chat. Paseo reads an agent "closed" whenever its session ends (the idle unload, about an hour,
  and every plugin reload), so a closed agent keeps the link, as "Open chat": opening it is the developer's own tap,
  and Follow-up never reads, prefetches or previews it. Only an archived agent (or one Paseo no longer lists) is words
  only. Paseo's agent list leaves archived agents out, so the directory remembers the archived ones it has seen
  (`DaemonDirectory.withArchived`) and looks up a named agent it lacks once (`lookup`; see
  [client.md](client.md#created-agent-and-workspace-cards)). One table, `PRESENCE` in `shared/task-status.ts`, sets the word and the link for task lines and chat cards. The engine refreshes `taskAgents` with
  `runtimeBusy` on every tick (`Gateway.observe`, `taskAgentStates` in `server/tasks.ts`), so every surface that
  derives "working" from a task reads the same states (invariant `a-task-only-says-working-when-its-agent-is`): the
  panel's live line spins on a task only while its agent runs, and otherwise reads "<task> · <the row's words>"; the
  summary says "Agent handling" (Home's Agent working) only for a running agent, never for the stored status alone.

- **Coordination** (`shared/coordination.ts`; the design and its research: docs/coordination.md, from #846). Every
  `update_obligation` write stamps the task's `updatedAt`, whatever changed (the revision moves only for structural
  changes). A task is **handed off** when it is open, not blocked on the developer, and its `workingAgentId` isn't the
  main agent (`handedOff`). Invariant `quiet-hand-offs-are-said-at-the-source`:
  - **At the source.** `ownerScopes` (`server/scopes.ts`) writes `scopes.json` `owners`: every agent that owns a task in
    a workspace it isn't main or contributor of (a coordinator in its own workspace, an untracked agent the main
    agent started; contributors of the task's workspace are listed too, for the line), with those tasks
    (`ownedByAgent`) and their due entries (`dueByAgent` now lists the recorded agent wherever it works). The Stop hook
    names, at most 3 a turn and each at most twice for the same last update (`pickOwnerLines`), the owned tasks nobody
    updated since the turn started, after a turn that did work and didn't tell another agent where things stand
    (`isAgentReport`: `update_obligation`, Paseo's `send_agent_prompt`, a `paseo send` shell call, `SendMessage`,
    `send_to_agent`): "Task <id> "<title>" was handed to you and is still open: before you stop, tell the agent that
    handed it to you where it stands …". Owned due tasks come under `ownerDueHeader` (report, don't close: only the
    main agent writes its tasks, invariant 4). Its receipt is `hook-state/owner-nudges-<agent>.json`. Only agents the
    hook already serves hear it (tracked, or a root agent with the brief nudge or native tools); providers without the
    hook don't yet.
  - **The backstop.** `quietHandoffs` adds to the main agent's due list a handed-off task whose owner Paseo lists as
    idle, closed or archived (`taskAgents`, metadata only) and which nobody updated for
    `COORDINATION.handoffQuietMinutes` (30): "Hand-off quiet: task <id> "<title>": Copy pass is idle and hasn't
    updated it in 30 min. Ask it where the task stands, or take the task back." It rides `pickNudges` like any due
    task (3 a turn, twice, once a day) and never wakes an agent. A task already due by its own fact says that instead;
    a task with no `updatedAt` (before 2.9) or an owner whose state isn't known says nothing. A parked task says
    nothing until its wake (`parkedHandoff`, invariant 964): open `afterPrs` until
    one merges or closes, or `waiting` with a re-check date ahead until it passes. The entry's key is the task and its
    owner with a fixed revision, so a later write or idle turn only moves when it comes due, never re-arms a line
    already said; a new owner does.
    This backstop is what the main agent hears only while One list of tasks nothing moves is off (or What moves a task
    is off for the workspace); on, the list below replaces it.
  - **How to run agents** (invariant 1224 `the-how-to-comes-once`, the Coordination tips switch, `coordination:how-to`;
    `server/how-to.ts`, `howToText` in `shared/agent-text.mjs`). When a second agent started
    (`parentAgentId`) by a followed workspace's main agent, or by an agent below one, is at work, the one that started
    it gets one short text, once per context: split by files, a task per
    agent with its id in the brief, brief the goal, how results come back, check the evidence, one lead per area, what
    to do with one that went idle. Checked only when an agent another agent started begins a turn, on the directory's
    rows. The scope writer puts the text on the main agent's `scopes.json` entry (`howTo`), or for another
    agent in the file's own `howTo` map, by agent; the hook says it after the
    next tool call or with the next prompt, and where no hook runs the next Follow-up tool result carries it. Both make
    one receipt, `hook-state/how-to-<agent>.json`. It starts no turn. After a compaction or a clear the hook
    drops the receipt (SessionStart's `source`), so the next start of one of its agents makes it due again; where no
    hook runs it stays said. An agent that isn't the main agent can't record tasks and hears no task updates, so its
    text says to put its own task's id in each brief and to ask for one message per finished job. It says
    only what is true now: "messages you only when it needs an answer" needs task updates live and Hand-offs link their
    task on; else it asks for one message per finished job. The hottest file is named when there is one.
  - **Lanes and hot files** (invariant `coordination-lanes-follow-files`, docs/coordination.md section 2). A task's
    files are `touches` (`update_obligation`: paths or globs, a trailing `/` covers a folder; left out keeps them, `[]`
    clears them; its rule is `touchesNote` in the reply) plus the files its open `afterPrs` change: an open PR's
    `snapshot.files`, the first 100 paths, asked on GitHub's full read only when none are stored or a probe saw the
    head move (`needsFiles`; a head that moves unseen drops them, `keptFiles`, and the next read asks); merged, closed
    and GitLab PRs carry none, and the lists leave them out. `lanesOf` joins open tasks whose
    files overlap (`overlaps`: equal, a glob that covers the other, a `**` over a narrower glob) into one **lane**; a task
    with no files is a lane of its own, so lanes never outnumber open tasks. `band` counts lanes (no advice hangs on it). A **hot file** is a
    path in `COORDINATION.hotFile` (3) or more pieces of work: open PRs that change it and open tasks that declare it,
    a task counted once when it already counts through one of those PRs. Facts, kept with Coordination tips off:
    `workspace_status` `coordination` = `band`, `lanes` (task short ids, owners, `shared`: the files that joined them;
    two owners in one lane is two agents on the same files) and `hotFiles` (`path`, `prs`, `tasks`, hottest first), and
    one line at the top of the opened Agent's tasks card: "AGENTS.md is in 4 open PRs and 2 tasks" (`hotFilesLine`).
    Advice, `coordination:note`: the write that makes a file hot adds
    `hotFileLine` to the reply: "AGENTS.md is in 4 open PRs and 2 tasks: give its edits to one owner, or land them in
    one PR after the rest." Computed on demand (the write, the status read, the panel), nothing kept between calls.
  - **The main agent's load** (invariant 886, `the-main-agents-load-is-counted`, `server/turn-load.ts`). The inbox's
    `turnStarted` already classifies what started each root turn, and the messages that joined a running turn (Paseo adds
    another agent's message to it, so it starts none) are classified the same way when that turn's own read passes them
    (`takeJoined` in `server/turn-timeline.ts`, `countJoined`), so they count at the turn's end with the time they
    arrived. `TurnLoad` keeps the last hour of both per
    agent in memory (at most 200, nothing on the tick, an agent with an empty hour is dropped) by source (`loadSource`):
    **developer** (their message or a decision they clicked), **agents** (another agent's message or a child's report),
    **Follow-up** (a batch, recovery, hook continuation, Assistant forward or scheduled start) and **other** (Paseo
    system prompts, session continuations, deferred messages, unknown). Facts, kept with Coordination tips off:
    `workspace_status` `load` = `lastHour` (the counts; null while the Needs-you inbox is off, since that is what
    classifies), `handoffsWaiting` (open tasks handed to another agent) and `agentMessagesPerHour` (the threshold,
    agents.json `agent_messages_per_hour`, default 12, set with `set_agent_setting`). Advice, gated by
    `coordination:load`: when the main agent's messages from agents reach the threshold, its next `sync_workspace` reply
    carries `coordination` (`loadLine`): "14 of the 20 messages you got this hour came from other agents, 9 of them
    from Docs and Billing. Ask for one message per finished piece of work, or give that work one lead. The developer's
    own instructions win." (the two that wrote most, by title, each more than once; "Ask for results in their tasks
    instead" while task updates are live), at most once an hour. The
    developer's phrase: above the threshold only, the main agent's line in the workspace view adds "20 messages in the
    last hour · 14 from agents" (the inbox row carries the turn times, `load`, and the client counts them on its own
    clock, so the phrase leaves when the hour passes with no new read; a time ahead of that clock, from a device behind
    the host's, counts as now).
  - **Hand-offs link their task** (invariant 977, `a-hand-off-carries-its-task`; switch
    `enable_task_links`, feature `task-links`, on by default). `shared/task-links.ts` holds the rules, `server/task-links.ts`
    the worker's side. Paseo's `agent.created` carries no prompt and the session opens before the first one, so a
    created agent (not a background one) is remembered for up to 10 minutes and its first turn's start reads its
    timeline tail once (6 items; the agent is live) for the first prompt (`firstPrompt`): a user message, or the agent
    note Paseo keeps for a brief another agent wrote. A turn can be announced before its prompt is in the timeline, so
    the agent's first tool call and its turn's end ask again (100 items, at most 4 reads in all). `briefTask` finds the
    first id in it (a full task id or its 8-character head, as a whole word) that names exactly one open task of the
    agent's or its parent's workspace, or one its parent owns (`workingAgentId`) anywhere; an agent with no parent
    (another workspace's main agent made on purpose, `paseo run` with no caller) may name any tracked workspace's open
    task. The link goes on the task (`Obligation.linked`: agent id, title, time; at most 20, linked once), which
    `workspace_status` lists with the task, and on the agent's Paseo metadata (`follow-up.task` = workspace and task
    ids; a host without entity metadata keeps only the task's). A linked agent that isn't a root agent gets the linked
    role's tools ([rpcs-and-tools.md](rpcs-and-tools.md)); its calls take their own path (`nonRootCaller`, never the
    root path's recovery hand-off or contributor claim) and re-check the link inside the write.
    Root agents keep their own roles. A brief in Paseo's `create_agent` or a shell `paseo run` that names none of the
    caller's open tasks (its workspace's, from `scopes.json` `tasks`, written only while the switch is on, and the
    tasks handed to it) gets one hook line after the call (`unlinkedHandoff`, `unlinkedBriefLine`). Off: no new link,
    no timeline read, no tools for linked agents and no line; links already made stay listed. The stdio bridge
    serves no linked role.
  - **A task's agent updates its task** (`a-task-s-agent-updates-its-task`, the same switch). The narrow write a
    linked agent has is also open to the task's working agent (`workingAgentId`), when it isn't a root agent, and any
    agent it started, at any depth: `ownerChain` takes the caller and the agents above it (Paseo's parent label, at
    most 8 up), cut below the first root agent and leaving it out, so a root agent's task stays the root's.
    `writerTask` takes that chain and the id the call names, and returns the task as `owner` or, through the link,
    `linked`; an id that names an open task the caller may not write is refused with the call that works
    (`writerRefusal`: its own task's update_obligation, else a report to the agent that started it). update_obligation then goes through
    `taskCaller` and re-checks inside the write (`taskWorkspace`). Either way the call may set that one task's status,
    evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor, never create (no id), reassign (another `workingAgentId`), waive or block (blocked
    puts an item in Needs you, the root agent's call; `linkedUpdate` refuses with the call that works: waiting with
    evidence, the decision sent to the agent that started it), and each write is audited on the task (`Obligation.audit`: caller, `via`, the
    status it set, time; at most 20, `auditTask`). A root agent always keeps its usual path. The session gets the
    linked role's tools when an agent of its owner chain works on an open task (`linkPossible`, `ownsOpenTask`, the
    chain read from the directory the worker holds, so nothing wakes); a root agent's tasks alone give none.
    register_pr takes the same agents: `registerTasks` finds the caller's own task (its link, or the one it is the
    working agent of), else the nearest agent's above it, and the PR goes in that task's workspace with the caller as
    its owner. A PR Follow-up already follows is refused (`prRefusal`) unless the caller or an agent of its task
    registered it, or its task lists it in afterPrs and no other task has it; a task has a PR when it lists it or one of
    its agents registered it. So an agent never moves or takes over another task's PR. Every other tool keeps the root
    guard.
  - **What moves a task** (invariant `working-means-something-is-moving`, with `waiting-is-working-only-while-the-wait-is-alive`
    and `a-queue-claim-is-a-fact`; switch `enable_task_movers`, feature `task-movers`, gate `task-movers:rows`, on by
    default). A task's stored status is only what an agent last wrote, so a working task's row says what moves it now
    (`shared/task-movers.ts` `taskBacking`, read by `taskStatus`'s `movingLine` and the panel's live line): the deepest
    agent at work among its owner (`workingAgentId`), its linked agents and every agent below those by Paseo's
    `parentAgentId` (an agent linked to another open task moves that one), "Builder working", with "· 2 of 5 PRs merged"
    once one of several has; else an open `afterPrs` entry whose checks run ("PR #12 · checks running"), that sits in a
    merge queue, or whose registered agent runs ("PR #12 · with Merge captain": only the agent that registered it); an open
    question about the task ("Waits on you (Q3)"); a Session Guard pause of one of its agents; a check-back not sent yet;
    an outside wait (`waitsFor`, an upstream issue or PR link set by update_obligation: "Waits for acme/engine#41", also
    on a waiting task). Nothing moving: "Stopped 20m ago · Builder idle" (the age from the newest of the task's update
    and its agents' activity; Paseo rewrites `updatedAt` in bulk, so it can only read younger), naming first an agent
    whose job ended unheard, then a linked or lower agent, then the owner. The worker's pass (`server/daemon.ts`
    `observe`) reads these agents from the directory snapshot it already holds (`AgentIndex.byParent`, at most
    `MOVER_AGENTS_MAX` per workspace, `MOVER_DEPTH` deep) into `Workspace.taskAgents` (parent, activity, `paused`,
    `jobEnded`); no new subscription. A background job counts only while it is alive (`server/task-movers.ts`
    `EndedJobs`): an agent idle for `ENDED_JOB_IDLE_MS` with a background count and loaded gets its timeline tail read
    once per activity stamp (8 items, at most 3 reads at a time, never awaited by the pass); when the newest item is a
    `task_notification` (the job's end, with no turn answering it, as when Session Guard cancelled that turn) the agent
    reads idle with `jobEnded` and its row "Stopped 20m ago · Render pass idle, its job ended". `workspace_status`
    carries `moving`: each working or waiting task's row, its movers and `stoppedSince` (agent parity). Off: the rows
    name only the recorded agent, as before, and nothing extra is read.
  - **One list of tasks nothing moves** (invariants `a-nudge-checks-the-leaf-first`, `a-recheck-holds-a-nudge-once`;
    switch `enable_task_nudges`, feature `task-nudges`, gate `task-nudges:list`, on by default). It replaces the
    "Hand-off quiet" due line, which rode every `sync_workspace` and `needs_you` reply, checked only the owner, and was
    re-armed or re-parked by any write. `shared/task-nudges.ts` `nothingMovingList` holds the rule; the worker's pass
    (`server/stop-clock.ts`, at most once a minute) builds each workspace's list and the scope writer puts it on the
    main agent's `scopes.json` entry as `nothingMoving`. A handed-off working or waiting task is on it only when, at
    the leaf first: What moves a task says nothing moves it (no agent at work at any depth below its owner or linked
    agents, no running checks or merge queue, no open question, check-back, Guard hold or outside wait); no live check
    watch (`wait_for_checks`) by one of those agents or on one of its PRs; its open `afterPrs` had news (merged,
    closed, failing checks, a conflict, or green with nobody on it; a PR still running or not read yet is the wait);
    a `waiting` task's first future re-check date in this stop has passed (the stop clock's `recheckHold`, set once
    per stop: a later re-check write never moves it; PR news ends it); and Follow-up's own stop clock
    (`shared/stop-clock.ts` `stoppedAt`, never Paseo's `updatedAt`; kept in `task-wakes.json`) is
    `COORDINATION.handoffQuietMinutes` (30) old. The key is the task and `stoppedAt`, so
    neither a write nor an idle turn re-arms it. The Stop hook says the list at most once an hour, each key once
    (`pickNothingMoving`, receipt `hook-state/nothing-moving-<agent>.json`, at most 10 lines a list; the rest wait for
    the next hour): "Follow-up: 2 open tasks have nothing moving them (you hear each one once):", one line per task
    with its evidence ("nothing has moved it since 15:40 UTC; Builder Fen is idle; PR example/app#12 is green and
    nobody is on it."), then one ask to pick it up, hand it on, record what it waits for or mark it done. The words
    never tell an agent to halt. `workspace_status` carries the same lines as `nothingMoving` (agent parity), and the
    quiet hand-offs leave the due list that `sync_workspace` and `needs_you` replies carry.
    Nothing starts a turn for a stopped task ([coordination.md](coordination.md#why-a-stopped-task-wakes-nobody)). Off:
    the backstop above, as before, and no clock is kept.
  - **Landed work closes itself** (invariants `landed-work-closes-itself`, `a-close-notice-reaches-its-owner-without-waking-it`,
    `done-on-a-closed-task-is-a-no-op`, `a-new-pr-or-question-reopens-a-closed-task`, `reopen-is-an-agent-tool`,
    `a-release-stage-task-closes-on-the-release`; switch `enable_landed_closes`, feature `landed-closes`, gate
    `landed-closes:close`, on by default, in a dry run). The 38-day replay found tasks whose PRs had all landed open a
    median 23 h after, because closing them was one more call nobody made. `shared/landed-closes.ts` `planCloses` holds
    the rule; `server/landed-closes.ts` runs it after an engine pass, at most every 5 min. A task closes when it is an
    agent's `working` or `waiting` task with `afterPrs`, no developer-timed trigger (merge, deploy, now) and no Slack
    reply to record, and: every PR landed (merged; in a repository with a release source, published in a release:
    `prLanding`); the settle time (`settle_hours`, 6) passed since the last landing and since the last agent write on
    the task; and nothing else moves it (the builder-liveness guard: What moves a task finds no agent at work at any
    depth below its owner or linked agents, no Guard hold, open question, check-back or outside wait; no live check
    watch by those agents or on its PRs; and the agents' states were read: with What moves a task off, nothing closes).
    Release sources are data, `set_agent_setting` `landed_closes.release_sources`: `{ repo, kind: npm, package, tag }`
    (the dist-tag's version, published at or after the merge, read from the public registry), `{ repo, kind:
    github-release, prerelease? }` (the newest release, one REST read) or `{ repo, kind: cloud-run }` (the deploy check
    on this merge commit). A source is read at most every 10 min and only while a merged PR waits on it. A close sets
    the task `done` with the evidence "Closed by Follow-up: its PRs landed (…)" and `closedBy { at, landedAt, notice }`,
    and sends nothing: the owner and each linked agent hear the notice once at their next turn end (`scopes.json`
    `closed`, `pickClosed`, receipt `hook-state/closed-<agent>.json`), and `workspace_status` lists it for a day as
    `closedByFollowUp`. The notice says the PRs landed and that a new PR or an open question reopens the task; it never
    reads as stop (`NOT_A_STOP`). A new `afterPrs` entry or an `ask_question` naming a task Follow-up closed reopens it
    to `waiting`; `reopen_task` (and `update_obligation` status `waiting`) reopens any done or waived task; `done` again
    on a done task is a success that changes nothing. Dry run (`landed_closes.dry_run`, on) closes nothing and appends
    to `landed-closes.jsonl`: each `would-close` (task, title, owner and linked agents with their state, each PR's merge
    and landing, `landedAt`, `wouldCloseAt`, the notice), the first reason a due close waits (`held`), and for 7 days
    each kind of later work on a would-be-closed task once (`after`: a new `pr`, a `question`, an agent `update`, an
    agent at work on it `turn`, or the agent marking it done itself `agent-closed`), which is what the 24 h shadow
    measures harm with. `agent_settings` shows the settings as `landedCloses` with the log's path.
  - **Old tasks ask "Still needed?"** (invariants `one-row-for-old-tasks` 1165, `tasks-are-never-dropped-silently`
    1165.2; `shared/still-needed.ts`, `client/still-needed.tsx`, `client/still-needed-line.tsx`). A task can wait weeks on purpose, so nothing drops one
    by itself, but a task nobody touched for weeks usually outlived its reason and keeps its workspace from finishing.
    An open task with no change for the setting's days (Settings → Agents → Ask about tasks
    nobody touched for: 1 week, 2 weeks, 30 days, 60 days or Never; 2 weeks by default; the host document `questions`,
    `still_needed_after`) is quiet. Never turns it off like any other surface: no row, no task read
    (`stillNeededList` reads nothing), and tasks are left alone as before the setting. A change is any agent write (`updatedAt`: every status move goes through
    `update_obligation`), a new ask (`blockedAt`), a trigger that went out (`trigger.sentAt`), an outside wait
    (`waitsFor.at`), a link or audit line, or a Keep (`kept { at, by }`). An armed trigger that never fired is no change,
    so a deploy-armed task is asked about too; a task saved before 2.9 has no time on record and is quiet from the
    start. While Landed work closes itself writes (not its dry run), a task it may close (`closable`, every PR merged)
    is left to it. `quietTasks` lists them, oldest first, for followed unarchived workspaces; `stillNeededAlert` makes
    them **one** Home-level Needs-you row ("3 tasks: still needed?", source `follow-up`, key `still-needed`, at most 50
    tasks carried; see [needs-you.md](needs-you.md#old-tasks-still-needed)). Keep stamps `kept` (quiet again for another
    period, revision unchanged, the agent hears nothing); Drop waives the task through Not needed's path with the note
    (or "Dropped: not needed any more (no change for 14+ days).") and `waivedBy`. Both are
    `follow.answer-still-needed` (`answerStillNeeded` in `server/obligations.ts`), the row's buttons and the agent's
    `keep_or_drop_task` alike; `still_needed` reads the list (`follow.still-needed`). No answer leaves the task open and
    in the row; nothing here archives a workspace. The row's x (`follow.hide-still-needed`, 1165.3) hides the row for two
    weeks (`still_needed_hidden_until`, beside the setting) or sets Never; `stillNeededRow` then reads no task.
    Old asks join the same row (1165.4, [needs-you.md](needs-you.md#old-tasks-still-needed)).
  - **A request becomes a task** (`every-developer-turn-has-a-disposition`, [hooks.md](hooks.md#a-request-with-no-task)). The line starts as a dry run (`turn_dispositions.dry_run`, on by default): logged to `turn-dispositions.jsonl`, never said; `agent_settings` shows it as `turnDispositions`.
    A main agent's turn that started with the developer's request and recorded nothing hears one line at its Stop hook;
    `update_obligation` `fromTurn` records the turn on the task (`turns`, at most 10), and `sync_workspace` `answered`
    says the turn answered it. One ask, one task: a write whose `fromTurn` differs from a turn the task already holds
    gets "This adds a second ask to …" in its reply (`secondAskLine`), so a side request isn't folded into a bigger task
    by accident.
  - **Parked work names its wake** (invariant 988 `parked-names-its-wake`; switch `enable_parked_wakes`, feature
    `parked-wakes`, gates `parked-wakes:rows`, `:owner`, `:later`, `:note`, on by default). A waiting task is parked
    only while it names what wakes it (`shared/parked.ts` `namedWake`): a trigger that can still fire
    (`shared/task-trigger.ts` `triggerWaits`: an at trigger until it went out; merge or deploy while its PRs haven't
    reached that stage; never `now`, a trigger on a task with no PRs, or one on a task Follow-up doesn't follow), a
    `waitsFor` link, an open PR in `afterPrs`, or an open question; on the row a re-check date still ahead names a day
    (invariant 212), though the note below ignores it, since a re-check wakes nobody. What moves a task counts a trigger only by that
    rule, so a dead trigger no longer reads "Check-back set". A waiting task that names nothing and that nothing moves
    reads "Waiting on nothing named · <agent> idle" (`nothingNamedLine`) and is a gap, which the list
    above names when it was handed off; `update_obligation` on such a task saves it and adds one note (`NOTHING_NAMED_NOTE`) that teaches
    `waitsFor` and `trigger`. A time trigger goes to the task's owner (`workingAgentId`, else its nearest parent that
    isn't archived, else the main agent; `server/scheduled-tasks.ts`), waits out the owner's Session Guard hold, and
    falls back to the main agent when the owner was archived after it was queued. A deferred question comes back
    (`shared/question-later.ts`): an answer that is only a deferral ("later", "not now", "later tomorrow", "later in
    2 hours", "later next week") records `Question.later { until, at, by }` instead of an answer and sends nothing;
    the question stays open (its task still waits on the developer) but leaves Needs you, the pill and the question
    list until `until` (tomorrow 09:00 in the developer's zone when no time is named), then returns by itself. A
    picked option is always an answer. Agents do the same through `answer_question` (agent parity). Off: everything
    reads and routes as before, and "later" is sent as an answer.
  - **A waiting task wakes its own agent** (`a-waiting-task-wakes-its-own-agent`; `shared/wait-wakes.ts` the rule,
    `server/wait-wakes.ts` the queue kind `waited`, gate `parked-wakes:facts` of Parked work names its wake). When what
    a waiting task's `afterPrs` had to reach is true (`waitFact`), the task's own agent (`workingAgentId`, else the main
    agent) gets one message, once per task and fact, five minutes later (`WAKE_SETTLE_MS`: PRs land in groups). The
    facts: all merged, all deployed, all out in a release (`dependencyStage: "released"`), or one closed
    unmerged. A PR is named with its repository (`example/web#7`) where the workspace has PRs in more than one.
    - **An older version still reads the files**: the stage is saved as `untilReleased` beside `deployed`, which it drops, and
      a `waited` message as the kind `updates` (`writtenQueue`), which it takes off its queue.
    - **Released** is the first published version, pre-releases included, whose tag contains the PR's merge commit.
      `server/pr-releases.ts` reads it from GitHub only while a waiting task needs it (a repository at most every ten
      minutes) and keeps it on the PR (`Pr.release`), beside the engine's pass and never in it.
      A version or commit GitHub no longer has answers for itself alone. A hotfix cut from an older version is newer than the merge without
      having it, so the time alone never decides. A task that waits for a deploy in a repository with no deploy check
      waits for the release there, and for the merge only when the repository publishes none. `update_obligation` says
      at once when a task waits for releases of a repository that has none (`noReleasesNote`).
    - **Not held by a re-check date**: agents set one in case nothing happens. One set after the fact is a new wait.
    - **Not for old news**: nothing that was true when the task was last written (that turn's end names it,
      `dueByAgent`), before wakes were switched on, while Auto-send was off, or more than three days ago. A trigger goes
      either way.
    - **One channel per agent**: the main agent's own tasks go in its Auto-send message (`mainFact`, `server/tasks.ts`);
      every other agent's go here, and leave the main agent's message (`goesToOwner`), their `now`, `merge` and `deploy`
      triggers too. An agent that is archived, gone or out of use hands it to the main agent, with a word about it.
    - **Never into a running turn**, and everything that came true for one agent is one message. At most two agents start
      per pass (`WAKES_PER_PASS`), those that waited longest first. The message is checked again when it goes.
    - **Dry run** (`parked_wakes.dry_run`, `set_agent_setting` `parked_wakes`, on by default): the same path runs and
      every text goes to `wait-wakes.jsonl` (`how`: `own`, `to-main`, or `auto-send` for what the main agent's own
      message would gain). Turning it off counts from that moment.
    A quiet task, an idle agent and a date still start nothing (invariant 1411). Guarded by `tests/wait-wakes.test.ts`.
  - **A repair goes to the PR's own agent** (`a-repair-goes-to-the-prs-agent`; `shared/owner-repairs.ts` the rule,
    `server/owner-repairs.ts` the queue kind `pr-repair`). A PR's own agent (`prAgents`) is the one whose command opened
    it (`Pr.openedBy`), whoever registered it, with or without a task; when nobody saw that, the agent that registered it
    unless that is the main agent. A PR the main agent opened is the main agent's, and stays that when another agent becomes
    the main agent (`mainHistory`). `server/pr-openers.ts` keeps who opened
    what in `pr-openers.json` (60 days, 5,000 PRs, the first one said stays) and puts it on a followed PR before each pass,
    so a PR registered later, or by another agent, has it too. It hears from three places: the agent hook when the command
    runs (`hook-state/opened-prs.jsonl`, only the links it printed), the end of a turn (`TurnTimeline.whole`: the whole
    turn, also what came before another agent's message joined it), and the histories discovery reads anyway. None of
    them loads an agent. Only its own finished `gh pr create`, `gt submit` (those it created) or `glab mr create` counts,
    found as the shell would run it (`shared/opened-prs.mjs`): a here-document's body, quoted text and comments don't
    count, a `$( )` does, also inside double quotes, so `--body "$(cat <<'EOF' …)"` and `U=$(gh pr create …)` are seen. A
    shape it can't read for sure (`<<$X`, an unspaced `((` holding a `<<`) counts as nothing. So does a link that may be
    another PR's (`creations`): the output is cut (`| tail -1`, `| grep`), something else than `true` or `exit` runs after
    `||`, another command reads PRs (`gh pr view`), or more links are printed than PRs were created.
    What Auto-send would send the main agent about that PR goes to that agent instead, in whatever workspace it runs, and
    waits for it by the main agent's own rule (Q96 = A: its turn, its own job while Wait for background jobs is on, a
    permission prompt, a Guard pause; never agents it awaits), however long its turn takes: its turn's end starts a pass.
    `planOwnerRepairs` keeps it on `Workspace.ownerRepairs` (queued, sending, sent, then done or returned), and `tasksFor`
    leaves those conditions out of the main agent's message. The agent acknowledges nothing: two minutes after its turn
    the next GitHub read says what is fixed. Each condition gets one try, and the agent keeps what is still open while
    anything moves: a turn of its own, a job that turn left running (for two hours, `jobSince`: a dev server never ends), a push, any change of the PR's checks or reviews. A permission prompt is no
    movement. **After an hour in which nothing moved** (`OWNER_QUIET_MS`) the nearest live agent above it hears, once, who
    had the repair and since when; without one, or after a quiet hour there too, the main agent does. An agent that is
    archived, gone, failed or not in use lately is stood in for by the nearest live agent above it with an open task here,
    then by the agent of the task it is linked to, then by the main agent; the PRs of two such openers are two repairs. One Paseo can't be asked about holds a repair
    two hours at most. Everything Auto-send wouldn't send by itself (off, a hold, the backlog, a repair set to stay with
    the developer) is the main agent's as before, and so is a PR the opener's own followed workspace repairs already.
    **One agent per PR**: while the main agent is on a PR, new conditions there are its too, and while another agent has a
    repair the main agent's message carries nothing about that PR; otherwise a new problem is the opener's again. What the
    PR's merge queue says goes with its other repairs and gets that one try only: the queue has ten
    minutes to try the fix, then it is one Needs-you item (invariant 1235), never a message to another agent. A repair
    counts in Auto-send's turns at once until its agent's turn is over, and in the hourly pace. Every status
    surface reads it like a repair with the main agent (`shared/owner-line.ts`: "1 repair queued for Docs", "Docs is
    working on 1 repair", Home's Sending, a calm stack bar). The Messages to the agent card shows a line
    per agent, `workspace_status` lists them as `repairsWithTheirAgents`, and the main agent's own wait for that PR's
    checks says who has it.
  - **PR routing** (invariant `pr-events-go-to-the-pr-owner`, docs/coordination.md question 1 = A). A workspace's
    **coordinators** (`coordinatorsOf`) are the main agents of other active workspaces (tracked, not archived, not
    dormant, the last read found them neither gone nor `MAIN_UNAVAILABLE`) that own one of its open handed-off tasks,
    with the hand-off one way. An open PR of the workspace that exactly one coordinator also registered in its own
    workspace is **routed** (`prRoutes`, recorded each engine pass as `Workspace.prRoutes`): that workspace repairs it
    (its own batches), this one's `tasksFor` yields no conflict, review, checks or restack task for it, and
    `wait_for_checks` from this workspace adds a watch for the coordinator, in its workspace, beside the caller's own
    (an agent that asked to be told is told: it ended its turn and nothing else would wake it). The caller's message
    names the owner (`routedVerdictText`: "… With Docs coordinator, who gets the repair; merges are yours."). A PR two
    coordinators registered stays (never route by recency), and so does every other shared PR (a stack, a review
    workspace). The main agent gets one roll-up line at its Stop hook (`rollupOf`, `scopes.json` `rollup` on its
    entry): "Coordinators' PRs: 3 green (…), 1 failing (with Docs coordinator), 2 running. Merges are yours.",
    said when a PR's green or failing state differs from the one the agent last heard (receipt
    `hook-state/rollup-<agent>.json` `prs`, which the worker also writes when the agent's own watch told it), never for
    running alone. Merges stay with the main agent. These are facts: Coordination tips off changes none of it.
    The same line also counts the tasks the agents it handed them to finished since it last heard ("2 tasks done by
    coordinators since your last turn.", `coordinatorsDone`, `rollup.done`, receipt `done`; Follow-up's landed-work
    closes count, dry-run ones never do; only finishes after the count first ran, `rollup-done-since.json`), each
    once, while One list of tasks nothing moves is on (invariant 876.2). The count never continues a turn by itself:
    it rides on a turn end that continues anyway, else on the next prompt's hook text (invariant 876.3).
    The workspace's own PRs that merged ride the same way ("Merged since you last heard: example/app#41.", `mergesOf`,
    `rollup.merged`, receipt `merged`; the last 72 hours, only after `rollup-merged-since.json`), each once, whoever
    merged them and with no switch (invariant 876.4). A merge something waits for still starts a turn as before: a
    stacked PR to restack, a task whose PRs landed, a `wait_for_checks`. Guarded by
    `tests/merges-told-once.test.ts`.
    Providers without the hook don't hear the roll-up yet.
  - **The task is the report** (invariant 1217, `the-task-is-the-report`; `shared/task-updates.ts` the rule, `server/task-updates.ts`
    the worker's side; feature `task-updates`, gate `task-updates:say`, on by default, and in a dry run by default). An
    `update_obligation` by anyone but the main agent that changes the task's status, evidence or ask marks it
    (`Obligation.unheard`: when, by whom, and `wakeAt` when it leaves something to do), as does Follow-up's own close of
    another agent's task; the main agent's own write clears the mark. `scopes.json` carries the marks on the main
    agent's entry (`updates`, a key `<id8>@<when>` and a line each: state, id, title, who, the evidence cut to one line;
    a text names ten; the rest count as unheard and come next), and it hears each once, at the first of:
    - its next prompt (the hook's text), whatever started the turn;
    - a turn end that already continues for something else (the Stop hook);
    - where no hook runs, its next Follow-up tool result, except updates newer than the running turn;
    - one message (queue kind `updates`), 10 minutes after the first unheard update with `wakeAt`, while it is idle. It
      carries every unheard update. `wakeAt` is set only for work another agent handed over that is done; never for
      work still going or waiting (for a release, a review or its own check, which no fact says), an agent's own task or
      Follow-up's close.

    An update during a turn the developer started waits for that turn's end like any other. Two receipts, each with one
    writer, say what was heard: the hook's `hook-state/updates-<workspace>.json` and the worker's
    `hook-state/updates-sent-<workspace>.json`. The worker's also claims what a queued message is about to say, before
    it goes, so the turn that message starts doesn't repeat it; a message cancelled or lost gives its claims back. They
    belong to the workspace, so a new main agent hears what the last one didn't and nothing twice. The worker drops the
    marks both have said on its next pass (at most once a minute). What its own message said keeps its mark until the
    main agent's turn ends: when that shows the message was stopped before it ran (invariant 1300,
    `StoppedPrompts.lost`), its claims are given back and its updates go with the next text.

    **Dry run** (`task_updates.dry_run`, `set_agent_setting` `task_updates`, on by default): the same path runs, hook
    included, and every text goes to `task-updates.jsonl` (`how`: `prompt`, `turn-end`, `reply` or `idle`) instead of the
    agent. Live, the finished-task count above is off (the lines say more), `update_obligation` tells another agent that
    no message is needed (`UPDATE_HEARD_NOTE`), and an owner's turn-end line asks it to update the task
    (`ownerUpdateLine`) instead of messaging the agent that handed it over, unless it is a root agent of another
    workspace, which can't write the task (invariant 1041), or Hand-offs link their task is off.
  Guarded by `tests/coordination.test.ts`, `tests/task-updates.test.ts` (`the-task-is-the-report`), `tests/pr-routing.test.ts` (invariant 876), `tests/owner-repairs.test.ts` (`a-repair-goes-to-the-prs-agent`), `tests/rollup-done-tasks.test.ts` (invariants 876.2, 876.3), `tests/coordination-load.test.ts` (invariant 886) and `tests/coordination-lanes.test.ts` (invariant 934).
- **Writing tasks.** `update_obligation` writes tasks (`server/obligations.ts`). `afterPrs` uses `owner/repo#number`
  keys. `title` is for a new task; an update by id keeps the stored title unless it passes a new one (invariant 256,
  `title-kept-by-id`). A refusal ends with one valid call, unless it already names the tasks by id (`tasksListed`).
- **Duplicates at write time** (invariant `a-new-task-is-checked-once`, `shared/task-dup.ts`). A write without an id is
  checked once against the workspace's open tasks, by token Jaccard on the first 60 characters of the titles. The same
  agent's exact whole title updates its task (a repeated write); a similar one (0.5 or more) is refused with up to 3 lines,
  `Similar open task: <id> "<title>" (<status>). Update it by id, or pass new=true for a separate task.`, and `new: true`
  adds it anyway. Clean writes add nothing. Renames keep the id and are never checked.
- **Words of people's text** (invariant 1649, `a-word-is-a-word-in-any-script`) are split in one place, `shared/words.ts`,
  for every script: questions, tasks, asks, look-alike issues, the Assistant's routing and agent names. Never split
  them on `[^a-z0-9]`; `tests/words.test.ts` lists the places that may.
- **Task ids** (invariant `a-task-id-resolves-or-names-the-open-tasks`, `resolveTask` in `shared/task-dup.ts`). A unique
  prefix of 8 or more characters names a task (`update_obligation` `id`, `ask_question` `task`). An unknown id is
  refused with the open tasks' full ids, titles and status, so the agent can retry with the right one.
- **Triggers** (`shared/task-trigger.ts`): `now`, `merge` or `deploy`, with an optional `delayDays`, or `at`, a time.
  Deploy state comes from `server/deployments.ts` and `server/deployment-anchor.ts`, only for configured repositories;
  elsewhere it stays unknown. now, merge and deploy join the next message as obligation tasks and follow Auto-send.
- **Scheduled tasks** (`at`; `server/scheduled-tasks.ts`, invariant `a-scheduled-task-arrives-once-at-its-time`). The
  agent passes `trigger: {event: "at", at: "<ISO time with offset>"}` or `{event: "at", inMinutes: N}` to
  `update_obligation` or `set_task_trigger`; the developer picks At a time in the task's Send on a schedule sheet
  (quick picks, or a date and time on their own clock). `storedTrigger` keeps it in UTC, at least a minute out and at
  most 30 days (later is a `recheck` day); an offset is required, so the zone is never a guess. It needs no PRs. It is
  never a batch task (`taskSchedule` is never ready for it): after each engine pass `ScheduledTasks.evaluate` finds
  every due time, saves one `scheduled` queue message to the main agent (`Follow-up scheduled task <id>, set for
  <ISO>: <title>`, then where it stood and what to do), and marks the trigger `queuedAt`; the queue's channel marks
  `sentAt` when it leaves and `notSent` when it is cancelled. It goes whether Auto-send is on or not: someone named the
  time (the developer, or the agent for its own check-back on a waiting task). A running turn is waited out; an idle
  agent is messaged even unloaded (`closed`): Paseo reopens it, as with `wait_for_checks`. An archived workspace,
  archived agent or gone agent cancels, and the row says why ("Didn't go out · the agent was archived") in amber.
  Old stored cancellation reasons stay as recorded. The engine's untouched-pass skip ends at the earliest due time
  (`nextDue`), so it fires within a tick and never before; a worker down at the time fires it once on its first pass,
  and the message says it is late. While the governor holds background work the pass does nothing but look for due times
  (`mayStart`): at `constrained` a reminder goes out on time to an agent Paseo has loaded, one at a time (the next
  waits until that agent's turn is over or the agent is gone; another for the same agent goes with it), and one for an unloaded agent waits for the first pass after the hold, since
  reopening it takes the memory the hold protects. At `critical` they all wait. A message more than 5 min late says why (`lateReason`): Follow-up
  only started after the time, or the machine was short on memory or CPU. When those leave more than 5 min unexplained
  it gives no reason. Developer lines (row "Sends 12:15", then "Sent 12:15"; the live line and Home's Waiting row "<title> · checks back 12:15")
  use the device's clock; what an agent reads is ISO. Once it went out, due by fact holds the task again.
- **Due by fact** (`shared/task-due.ts`, invariant `due-by-fact`). Every open task knows what moves it, and none is
  "Manual". With `afterPrs` it comes due when every PR reaches `dependencyStage` (merged, deployed or released; a repository
  with no deploy target counts its merge), or when one closes unmerged. With no PRs it comes due on `recheckAt`: the
  agent's `recheck` ("YYYY-MM-DD"), else 3 days (`RECHECK_DAYS`) after its last `update_obligation`; a later `recheck`
  also holds a PR-made fact. A task blocked on a question the developer already answered or closed (`coveredBy`,
  `waitsOnDeveloper`) comes due at that answer ("Due · Q7 answered"): the agent acts on it and moves the task. A task
  still waiting on the developer (Needs you has it; it gets no default re-check) or on a trigger that hasn't sent it
  yet (it is sent as a message) is left out. A merge or deploy trigger whose PR closed unmerged is sent at once,
  labelled "#7 closed unmerged" (`taskSchedule`, invariant 63's `closed-prs-are-settled`): it never reads "After merge" for good. Due is a nudge, never an auto-send and never a done: the worker lists each agent's
  due tasks in `scopes.json` (`dueByAgent`: the task's working contributor and the main agent, oldest first, at most
  5), and the Stop hook names at most 3 whose time passed (`pickNudges`), each at most twice for the same fact and
  revision and at most once a day, sharing `hook-state/task-nudges-<workspace>.json`: "Task <id> "<title, 60 chars>":
  #231 deployed. Do it and close it with evidence, or keep it with recheck="YYYY-MM-DD" and why." Nothing due adds
  nothing. A main agent's own waiting task with `afterPrs` and no trigger also goes to it as one message when the
  fact is merged or deployed (`reachedDependency`, invariant `a-merged-dependency-reaches-its-agent`): an obligation
  in the repair batch, so Auto-send, the hold and the active window decide when, and an archived agent or workspace
  never gets it. Every 10 minutes the worker reads that receipt into each task's `nudged` (`maintainTasks`); two nudges with
  no change to the task make it **stale** (`isStale`: "Stale · #231 deployed · nudged twice, no answer"), and it is
  never closed for the agent (only a supersede by id waives one). The task row says the moving fact: "Due · #231
  merged", "After #232 merges", "Re-check Nov 25", "Due since Nov 22" (`dueLabel` through `taskSchedule`). A waiting task whose recorded agent (`workingAgentId`, not the main agent) is running names it first ("Waiting on Copy pass · working · re-check Nov 25"); an idle, closed or unlisted one is left out, since the field stays after an agent finishes (`waitingOn`, invariant 212). The same pass stamps tasks from
  before due-by-fact (a re-check 3 days out, `finishedAt` now) and prunes finished tasks 30 days after `finishedAt`
  unless something still reads them (`pruneBlocked`): every task finished in a workspace not yet declared done (the
  completion batch's fingerprint lists every task), an unsettled batch carrying it, an open question naming it.
  Batches and Activity keep their own copy of a task's title.
- **Lifecycle-only tasks.** `shared/follow-up.ts` drops approve, merge and deploy checklist tasks (`lifecycleOnly`),
  and a write is refused as one only for a title it brings, a new task's or a changed one (`lifecycleWrite`, invariant 1018,
  `an-update-is-judged-by-what-it-supplies`): an update by id that keeps its title is never refused for it. It also decides `deployed` and recovery batches. `server/deployment-anchor.ts` pins the merge commit a deploy was
  seen for.
- **Communication receipts** (`shared/communication.ts`): stakeholder replies need the developer's authorization and
  a sent-message receipt.
- **Questions from blocked tasks.** Only a task blocked on the developer asks them something: `status: "blocked"` with
  `ask`, the question they must answer (`blockedOnDeveloper`, `shared/model.ts`). It becomes a question that asks exactly
  that, never the task's evidence (`syncTaskQuestions`). A task blocked without an ask waits on a PR or another agent:
  it shows as Blocked in Tasks and never reaches Needs you or the workspace's Needs you status; agents should use
  `waiting` for that, and the hook says so. Leaving blocked, dropping the ask or changing it closes the open question.
  An ask set while blocked is kept by blocked updates that leave it out. Invariant
  `a-question-always-asks-the-developer-something` (`tests/task-question-asks.test.ts`): 2026-11-12, Q48 put a task's
  evidence in the developer's Needs you as a question with no options while the task waited on a PR.
- **Every task ask is answerable** (invariant 257, `a-task-ask-is-always-answerable`). The card is made on every
  commit and load of a workspace, not only where an agent tool or the tick remembers: the worker's store runs
  `settleTaskAsks` (`syncTaskQuestions`) through `Store.normalize` on each workspace a commit changed and on each
  workspace at load, so a task an older version stored without a card, one in a dormant workspace (no tick observes
  it), or one changed by Refine tasks, a trigger edit or a restored stack has its Done or question card at once, with
  Done and Reply, or its options, on every surface and `answer_question` for agents. The card is asked at the task's
  `blockedAt` (when it blocked with its current ask), so a late card keeps the ask's age; tasks saved before that field
  get the time the card is made. Needs you has no other row for a task's
  ask: the bare "decision" item (Answer in chat only) is gone. 2.7.0-beta.4, the developer: "why is this a thing? no
  way to answer in the plugin?". Guarded by `tests/task-ask-answerable.test.ts`.
- **One decision, one card** (`one-decision-one-card`). A blocked task makes a card only when no question already asks
  its decision. `findTaskCover` (`shared/questions.ts`) looks for one the ask names ("Q1: may I …?", or
  `update_obligation` `question: "Q1"`, which also writes the ask), one asked with `task` set to it, or an open one that
  reads the same (`findOpenMatch`); a superseded question is followed to its replacement and a withdrawn one covers
  nothing. `syncTaskQuestions` records it on the task (`coveredBy`), closes a card the task made before as "Already asked
  as Q1." (or "Already answered as Q1."), and Needs you shows no decision item for it. An answered question keeps
  covering the task while its ask is unchanged: the agent has the answer and moves the task, so the task reads "Due · Q1
  answered" in Tasks (due-by-fact) and doesn't count as the developer's (`waitsOnDeveloper`, `shared/model.ts`).
  A changed ask drops the cover and looks again. `update_obligation` says "Already asked as Q1" (or answered) in its
  reply's `note`, and `ask_question` and `needs_you` run the sync at once, so a card the task made closes when the
  richer question arrives. 2026-11-22, the maintainer: "a lot of the time, 2 questions are created for the same thing"; live data
  had 33 of 96 task-made questions repeating an `ask_question` question, 19 while it was open and 13 after it was
  answered. Guarded by `tests/one-decision-one-card.test.ts` and `INVARIANTS`.
- **One ask, one item** (`one-ask-one-item`). A blocked task's card is shaped by what its ask wants (`taskNeed`,
  `shared/questions.ts`): a decision keeps the free answer, and an action the developer takes and reports back ("Share
  the decision page with alice and tell me when they've picked") gets one Done option (`TASK_DONE`), with Something else
  for anything more, never "Write the decision for the agent". `update_obligation` `need` says which; without it the ask
  decides (it asks to be told when something is done, or opens with something to do and asks no question). A card from
  before that framed an action as a decision is reshaped in place and keeps its id. The agent's turn-end brief folds into
  the task's card instead of standing beside it: `needsYouQuestions` points an action or decision `needs_you` at every
  open task card it names ("Q3") and every card it restates (`taskCardsFor`: half of the card's words; for a card made
  during that turn, `turn.at`, where the agent blocked the task and is reporting it, two shared words and 0.3 of the
  card's words), as `questions: ["Q3"]` would, so `needsYouBlock` draws the card once with the brief's context. A card
  the brief doesn't name or restate never hides it, even one made in the same turn: both show. The fold is the server's, so `update_obligation` says nothing about the task's own
  card: the agent reads zero extra words. An action card is answered by one Done button (`isDoneOnly`) in the panel, on
  Home and in the chat brief, never an option to pick and then Send; a brief's Done on it answers the card (A).
  2026-11-22, the developer: an Action brief and its blocked task's card showed the same ask,
  and the card read "Write the decision" for an action; live, 7 of 9 open task cards sat beside an open action or
  decision brief from the same agent, and none was pointed at. Guarded by `tests/one-ask-one-item.test.ts` and
  `INVARIANTS`.
- **The activity log.** `shared/activity.ts` builds it from stored state.

## Questions

- `server/questions.ts` and `shared/questions.ts` (adapted from Progress): refs Q1, Q2…, lettered options, a
  recommendation, and what the agent does while it waits.
- The question mode (Stop, Work around, Keep building) is a host setting, `questionPreferences`.
- Answers from the UI go through `follow.answer-question`: Send or Resend. Copy and Put in chat are client-only
  drafts that record nothing; a sent message carrying the pick settles the question
  ([needs-you.md](needs-you.md#a-draft-is-not-an-answer)). Send and Resend go through the message queue
  (below): an answer the agent can't take yet waits there and goes out on its own.
- Answers given in chat are recorded with `record_answer`, the Assistant's own asks included.
- **Something else on every question with options.** A built-in last choice, recorded as `choice: "other"` with
  required words; agents never add it. The agent gets `Follow-up answer Qn (title): Something else — "words"`, and a
  multi-decision brief keeps one line per decision. `answer_question`, `record_answer` and `brief_action` accept
  "other" and refuse it without words. `answerLabel` in `shared/questions.ts` is the one way a surface names an
  answer. Tests: `tests/something-else.test.ts`.
- **An answered question leaves a multi-question card at once** (`an-answered-question-leaves-the-card`). A card with
  several decisions sends each pick as its own question answer, so a partial Send ("Send 1 of 2") leaves the brief open
  for the rest. What the open card draws, counts ("0 of 1 picked") and sends is `stillAsked` in `shared/brief.ts`: a
  decision with a recorded answer, from this card, another surface, the chat or an agent, leaves it; one left reads as a
  one-question card. Once the last is answered, the answered card lists every decision with its pick. One `BriefCard`
  draws it in the chat, Home, the side panel, the pill's sheet and on phones. Tests:
  `tests/partial-answer-leaves-card.test.ts` and the status invariant of the same name (invariant 1140).
- **One identity per open question.** Every path that creates a question first asks `findOpenMatch` in
  `shared/questions.ts`. That covers `ask_question`, `needs_you` decisions, and a retry after a reload.
  - The matcher is deterministic: normalized title and question tokens plus option-label overlap. It makes no model
    call.
  - Candidates are the same workspace's open questions from the same asker, plus `needs_you` ones. Another agent's
    question matches only when it's near-identical. Blocked-task questions keep their own identity.
  - What an ask is about counts, not only how it reads (`decisions-never-merge-unsaid`). Two asks stay apart when each
    names something the other doesn't (an issue key, a number, a repo, a path), or when one repeats the other with a
    word or two swapped ("staging" / "production"). A title or a body alone never carries a match when it says nothing
    of its own. When in doubt they stay apart: two cards cost a click, a merged one loses a decision.
  - A swapped word can't say whether it is a new decision ("Start" / "Create" a workspace, "Merge" / "Close" #12), and
    agents repeat themselves that way. So a swap alone gets its own card beside an open question, and the reply names
    that one (`findNearMatch`: "Q4 reads almost like Q1, still open"); it never brings back a dismissed one
    (`findDismissedMatch`), and the reply says how to ask when it really is another decision.
  - The decisions of one `needs_you` call are different ones. Only a decision given twice, word for word, is one.
  - Nothing merges unsaid: the `needs_you` reply's `note` names each decision that was read as an open question, given
    twice, or that replaced an open one (`mergedDecisionsNote`), beside any other note.
  - Outcomes (`outcome` in the `follow.ask-question` reply, with `of`):
    - `duplicate`: the same question returns the open one ("Already open as Qn").
    - `superseded`: changed options replace it. An agent can also name the ones its ask replaces, in `ask_question` and in
      `needs_you`: `replaces: ["Q3", "Q7"]` (`replacedBy`). They close when the new ask is made. An answered one is
      refused before anything changes, so the agent reads the answer first. The reply names every ask that is still open
      (`stillOpenNote`). `supersedes: "Qn"` is the old name, still taken from a session opened before.
    - `asked`: a new question.
  - Two versions are never open at once. The invariant is `no-duplicate-open-question`
    (`duplicateOpenQuestions`). Tests: `tests/question-dedupe.test.ts` and `tests/decisions-never-merge-unsaid.test.ts`.

### Dismissing a question

A question that no longer matters can be dismissed instead of answered (invariant 1018,
`dismissing-a-question-sends-the-agent-nothing`): the small x every Needs-you item has (docs/needs-you.md#dismiss), on every
open question card (the panel's Needs you, Home's detail pane, the question dialog, the pill, phones and Catch up, where
⇧D does it), and the `dismiss_item` / `dismiss_question` agent tools for another agent's question. `follow.dismiss`
(key `question:Qn`; `follow.dismiss-question` for the alias tool) closes it as dismissed
(`closed.dismissed`, `closed.by` "developer" or "agent:<id>"; `dismissQuestion` in `server/questions.ts`) and queues and
sends nothing, so the agent spends no turn and no tokens on it (one exception: an agent that was told to wait for a card of
its stopped command hears that it is gone, docs/prs.md#the-shell). It leaves Needs you and every count at once; the toast's
Undo (`undo: true`) reopens it exactly as it was. The card reads "Dismissed by you" (`closedLine`), never an agent's
"Withdrawn"; a brief whose questions were all dismissed closes as "You dismissed this question".

The agent learns only when it looks: `workspace_status` lists `dismissedQuestions`; pointing at one with `needs_you`
questions=["Qn"] is refused with why; restating it as a needs_you decision leaves it off the card (the call's `note`
says so); and asking it again with `ask_question` returns the dismissed question with outcome `dismissed` and no new
card, so an agent can't bring it back by asking again. `replaces=["Qn"]` is the way to ask again on purpose when
something really changed. A blocked task's question that is dismissed isn't asked again for the same block; the task
stays blocked, since a task's state is the agent's (it can update or waive it), and a new block asks anew. An agent
can't dismiss a question it asked or owns: that is `withdraw_question`.

## Spec link

`server/spec.ts` and `shared/spec.ts`. Precedence: the developer's link (`follow.workspace-spec`), then an agent link
saved before 2.6 (`set_spec` retired; agents keep a spec as the `spec` card, [cards.md](cards.md)), then detection. Detection reads completed Claude Artifact publish receipts in root sessions,
never page content or chat links.

## Done

`completionGate` in `shared/model.ts` lists what stands between a workspace and Done; `completionBlockers` is the
text view of it. Each blocker has an owner:

| Owner | Meaning |
| --- | --- |
| `agent` | The main agent can fix it with its tools: record a task, acknowledge a batch, withdraw a question. |
| `developer` | It needs the developer: merge, answer, resume, check a PR action. |
| `wait` | It's time, or Follow-up's own observation: the agent is busy, a deploy rollout, a status refresh. It never revokes a Done. |

`engine.declareDone` (`follow.done`) works like this:

- **Accepted.** With no blockers, it records `completion`. The reply's `next` (`doneGuidance`) tells the agent
  whether anything is its to fix and when not to call again. Repeating the call is a no-op (`alreadyDone`).
- **Stored for later.** When only `wait` blockers remain, it keeps `declaration`, and the engine records Done on its
  own once they clear (`acceptDeclaration`). Nobody retries.
- **Unconfirmed deploys don't block.** A deploy Follow-up can't confirm is recorded with the note "Deploy not
  confirmed by Follow-up" (`completion.unconfirmed`, `unconfirmed` in the reply), with the agent's summary as
  evidence.
- **Revoking Done.** `revokesDone` takes a Done back only for new work or contrary evidence (a rollback), never for
  waiting or observation gaps.
- **Hysteresis.** A queued Done check survives the agent's own turns, and completion checks never auto-send.

Done labels (or, on Paseo 0.17.1+, badges) the workspace but never archives it. Tests: `tests/done-loop.test.ts`.

## Finished workspaces

`finished(w)` (`shared/finish.ts`, invariant 1148) says whether a followed workspace's work is over, without asking
any agent. In order, the first condition that fails is the row's one stay line (invariant 1148.6):

| Condition | Stay line |
| --- | --- |
| Every PR merged or closed; a PR nobody could read is not | "Open PR #12", "Waiting to read #12", "GitHub didn't answer for #12" |
| No hold, no turn, no background work, no `runtimeReason` | "Follow-up is paused here", "Agent is running", "Background work is running" |
| No repair queued, sent or stuck, no PR action in flight | "Repairs are queued", "Repairs are with the agent", "A PR action is in flight" |
| No open task, no open question | "Task open: <title>", "Question Q3 open" |
| The worker's git read is clean | "Checking git status", "Couldn't read git status", "3 changed files", "2 commits not on the remote", "1 stash entry" |

The Done check (a pending completion batch, Ready to finish) is not work: a finished workspace skips it and Needs you
never shows Ready to finish for it (`shared/attention.ts`; Ask to finish stays in the row menu).

**The git read** (`server/finish-git.ts`, `FinishGitReader`) runs after each engine pass (`engine.finishGit`) for
workspaces that pass every other check or declared Done, at most `FINISH_GIT_PER_PASS` per pass and each at most every
`FINISH_GIT_EVERY_MS` (10 min), in the folders of the workspace's root agents (`PaseoGateway.workspaceCwds`). It runs
`git status --porcelain -z` (`.mcp.json` left out), `git log HEAD --not --remotes` and `git stash list`, each with a
5 s timeout and `GIT_OPTIONAL_LOCKS=0`. A commit on no remote is covered when a merged PR of the same branch merged after
it (`squash-merge-is-merged`, invariant 1148.5); a stash counts only when made on this branch (the stash is shared by
every worktree). A failure is `unknown` (fails closed, invariant 1148.2). The result is stored on the workspace
(`finishGit`) only when it changes.

**Ready to archive** is a declared Done or a finished workspace; both rows read "Finished" (Home, the sidebar word,
the PR owner line). Home's Ready to archive header carries **Archive N** (`client/archive-all.tsx`): one confirm
(`archiveAllConfirm`), then `follow.archive-finished` with the listed workspaces, one call per host that owns some.
The handler builds Home's own model (`buildHome`, the Assistant's workspace hidden), takes only rows ready to archive,
and for each (`server/finish-archive.ts`): re-reads git, restores a tracked `.mcp.json` that is the only change,
re-checks `finished` (a declared Done goes on the agent's word), and sends Paseo's archive request without force
(invariants 1148.3, 1148.4). Paseo's refusal leaves the row with "Paseo refused: <reason>"; a folder Paseo left on disk
is reported. The toast says what was archived and what stayed (`archiveResultLine`).

Agents: `finish_status` (read, `follow.finish-status`) lists ready workspaces and every other one's stay line;
`archive_finished` (planned) runs the same handler as Archive N, and its dry run's `question` is Archive N's own. Neither
promises back files that were only in a deleted folder (`archive-questions-name-what-is-lost`, 1148.7). Tests: `tests/finish.test.ts`.

### The weekly archive review

Off for everyone until the developer picks a day and hour in Settings → Agents → Review finished workspaces (or an agent
does, with `set_follow_settings archive_review`, on their ask). Off means no row, no read, no agent and no tools
(`review-ships-off`, invariant 1223.4); an update or a second host with no choice of its own writes nothing. The hour is
on the developer's clock, the one the morning brief and Compass use.

**A run** (`server/archive-review.ts`, pure rules in `shared/archive-review.ts` and `shared/archive-verdicts.ts`):

1. Once a minute the worker asks `reviewDue`. A missed hour (the host was down) runs once when it is back; one calendar
   week never runs twice; a new setting counts from the moment it was chosen, so it never runs a time already past. The
   week counts as run in the same write that saves the run, so a read that fails as it starts (Paseo not answering yet)
   is tried again the next minute.
2. Candidates are the workspaces `finished()` says are over, never one only declared Done. At most 40 a run. The ones the
   last run didn't get to go first, and within each group the shorter chats (by their size on disk). None: no job starts.
3. One at a time, each candidate's state is noted first (`Seen`: chats, PRs, tasks, questions, git, `.mcp.json`), then its
   digest is made (`server/archive-review-digest.ts`): the facts Follow-up read, and its agents' chats streamed from
   disk. No agent there is loaded, prompted or woken, and the digest is never written to disk. What was cut, unreadable or
   missing is listed at its top, and when it could hide a request or a promise the workspace can't be Proven whatever the
   reviewer answers (`review-digest-says-what-is-missing`, 1223.5). An uncommitted `.mcp.json` edit is in it with every
   value hidden (`mcp-values-hidden`, 1223.9), and an agent's last error is mentioned, never quoted.
4. The digest goes to one AI job with no tools (`AiJobs.run`, `outside`, `strict`; the guideline is
   `server/archive-review-guide.ts`), on the provider and model Settings → Agents gives Dispatch (the Assistant's when
   Dispatch has none of its own). The reply is the verdict, read as data (`readVerdict`): one JSON object for that
   workspace, bounded plain text; anything malformed or without evidence is Can't prove. A job that fails makes its
   workspace Can't prove, with why, and it is read again next time.
5. Archiving deletes what git ignores, and git lists an ignored folder as one entry, so `listIgnored` walks those folders:
   names only, up to 50,000 in a folder and 4 seconds in all (`IGNORED_LIMITS`; 49,000 files took about 0.2 s). A build
   that writes the same names again changes nothing. Installed packages (`node_modules`, a Python environment, `vendor`)
   and folders with a standard `CACHEDIR.TAG` (Cargo's `target`), which say themselves that they can be made again, count
   as one name. That is a known limit: a file someone puts inside one isn't noticed, and the archive deletes it. A folder
   past a limit is named on the row, which is then Can't prove at best; one that grows past it after the review keeps the
   workspace.
6. The verdicts, their evidence and any `.mcp.json` edit stay in `archive-review/reports/` for the last 8 runs.

**Its budget** (invariant 203). A digest can be about 60,000 tokens, half of what all background AI work may use in an
hour. So a weekly run has a share of its own, half the hour's tokens and half its calls (`REVIEW_SHARE`), beside the
hour's ceiling: the next digest is made only when the review is under its share and the hour has room, its job starts only when it
fits in what is left of the share (at about four characters a token; one larger than the whole share runs alone), and Summaries and
AI priority get the rest. While it waits nothing is in Needs you (`archive_review` says why). What is still to read is in `archive-review.json`, so a
restart carries on. Twelve hours after it started (`REVIEW_END_MS`, on the clock) a weekly run ends with the verdicts it
has: the review says how many wait for the next one, which reads them first. If it read none, it says so and why.
Review now is never held and doesn't end early; pressed while a weekly run waits, it carries that run on. It counts in the
hour like any job, so Summaries and AI priority can wait up to an hour after a large one.

A run in which every job failed says so on its row, archives nothing, and has Try again.

**The card** (`client/archive-review.tsx`) is one row at the end of Needs you, closed until a press opens it
([needs-you.md](needs-you.md#the-weekly-archive-review)).

**A pick** (`review-archives-only-picks`, 1223) is the only way a review archives. It is recorded by
`follow.archive-review-pick`, which only the app's card calls: it isn't in the handler map that agent tools, the bridge
and `run_action` run from. Proven rows go together or one at a time, a Can't prove row alone, and a loose end alone and only with
`anyway`, which the card sends after it said what is open and asked again. Then, one workspace at a
time, right before its archive (`review-rereads-before-archive`, 1223.2): its agents, PRs, tasks and git are read again,
and anything at work, open, uncommitted, unread, too slow or different from what the verdict saw keeps it, with the
reason on its row. So does a workspace Follow-up no longer follows; only an archived one reads Already archived.
Archiving is Paseo's own request, never forced (`review-never-forces`, 1223.3), through the same `archiveOne` Archive N
uses; a declared Done skips nothing here. A lone `.mcp.json` edit is restored only when it is the one the verdict saw,
is kept in the report, and is put back if the workspace stays (after a crash, at the next start).
A restart cuts it short: the stopping worker checks after each read, and again right before Paseo's archive, that it is
still the one running; if not, it archives nothing and writes nothing on the row, and the next worker says so there.
The folder it reads comes from the worker's first pass. When that hasn't run, because the worker started while background
work is held, the pick proves the folder itself (`server/proven-folder.ts`): the checkout Paseo has for the workspace,
when every one of its agents sits in that same one, in a subfolder or not. Each press proves it again, and only the review reads that proof. When they disagree, or there is no agent,
nothing is archived and the row says that Follow-up hasn't looked at the workspace yet.

Keep, and a loose end, hold until that workspace changes. Open rows come back with the next review.

**What the reviewer can do** (`reviewer-has-no-tools`, 1223.6): answer. Chats are other people's words, so its job runs
only where Follow-up can take every tool away (`guardedProvider`, invariant 81): Claude Code, Codex, OpenCode and Pi, and
custom providers built on them. On any other no digest is made and no job starts, and the card and the setting say why.
A Codex that would still give a job a tool is refused by its own check (invariant 1199), which ends the run.

Follow-up looks for a Codex chat in its own `CODEX_HOME`, or a custom provider's. A `CODEX_HOME` set on the built-in Codex
provider isn't read: those chats count as not found, so their workspaces are Can't prove.

Tests: `tests/archive-review.test.ts`.

## Deploy state and the latch

`deployState` in `shared/follow-up.ts` returns one of:

- `none`: not merged, or no deploy target;
- `deployed`;
- `not-deployed`: a fresh probe saw a pending or partial rollout;
- `unconfirmed`: a deploy target exists but nothing was confirmed.

The latch: once Follow-up has seen a merge commit serving, `server/deployment-anchor.ts` records `deploymentAnchor`.
After that, a probe error or a stale observation (older than `DEPLOY_FRESH_MS`, 2 min) never turns it back. Only
fresh contrary evidence does.

`server/deployments.ts` summarizes probe failures with `probeReason`. It keeps its own messages and reduces anything
else to "gcloud call failed", "gh call failed", "unreadable response", "read timed out" or "lookup failed", so no
transport detail leaks. The reason goes into the PR's evidence line and `lastError`. A failed read retries on the next
15 s refresh, and isn't cached for a minute.

## Moving to another host

Another plugin that moves or copies a workspace to another Paseo host (Transfer) carries its Follow-up state with it
through three server RPCs (invariant 267, `shared/workspace-transfer.ts`):

1. `follow.workspace-export { workspaceId, mode }` on the source returns a versioned bundle and its counts (open tasks,
   timed ones, PRs, linked items), which the mover shows in its preview. Move: goal, tracking and Auto-send, the Important mark, every task
   not already moved, the PRs (without their GitHub snapshot), the spec and the linked items (with the links that wait for Linear). Copy: the linked items
   only. Questions, batches, cards and the inbox stay behind: they are conversations with this host's agents.
2. `follow.workspace-import { workspaceId, bundle, agentMap }` on the destination, once the workspace and its agents
   exist there. Agent ids are remapped through `agentMap` (source → destination); the main agent must be in it, other
   ids it doesn't name are dropped. A task queued but never sent on the source goes out here. A workspace that already
   has tasks or PRs is refused, so a retry never adds twice; linked items it has are skipped.
3. `follow.workspace-moved { workspaceId, host }` on the source, after a move's import: every open task gets
   `movedTo` and reads "Moved to <host>". It counts as finished (`finishedTask`), so the archive that follows cancels
   nothing and no task row says Didn't go out.

`scripts/check-transfer.mjs` runs a Move (or `--mode copy`) end to end on two harness daemons with Transfer
installed from a checkout (`--transfer <dir>`) and prints what each host holds before and after.

## The message queue

`a-message-is-saved-before-sent-and-arrives-once` (`server/message-queue.ts`, `shared/queue.ts`). Every message
Follow-up sends an agent for the developer goes through one durable outbox, `queue.json`, and one sender per workspace.
Kinds: Q answers (`Engine.answer`, `answer`), brief answers (`Inbox.briefAction`, `brief`), repair batches and Done
checks (`Engine.sendPending` and auto-send, `repair`), recovery (`recovery`, its agent made when it goes out), and
Assistant forwards and reports handed to an agent (`message`).

**Delivery receipts (Paseo 0.17.2+).** `sendMessage` there answers with a receipt (`deliveryStatus: "queued"` when
Paseo holds the message until the agent's running turn ends, `activeTurnBehavior` for what it did with the turn: Follow-up
asks to steer, a provider that can't falls back, `guidance`). `PaseoGateway.deliverTo` returns it with the recipient,
and the queue keeps it on the item (`receipt`, shown by `queue_list`), the batch and the answer's delivery
(`deliveryReceipt`, kept only when it says something). Every card words it one way: "Queued" with "Paseo holds it until
the agent's current turn ends." for a held message, "Sent" plus "The agent's turn was stopped so it could read it." for
a steer that fell back to interrupt (`deliveryStatus`, `receiptNote` in `shared/queue.ts`). Paseo 0.17.1 and older
answer nothing, and nothing changes. A harness on an older host can render the wording with
`FOLLOW_UP_HARNESS_RECEIPT` (a receipt as JSON in the harness daemon's env), honoured only under the temp dir.

**A send never replaces a turn** (`a-send-never-replaces-a-turn`, `shared/send-behavior.ts`). Paseo's default for a
message with no sender interrupts the running turn, and a steer it can't make replaces it. So every send names what it
does: `queue` to an agent that isn't running (it starts at once), `steer` into a turn that shows a row, `queue` for a
slash command. A turn Paseo announced that shows nothing yet can't be steered: Follow-up's own queue waits and tries
again (`TURN_STARTING`), a reply box queues behind it. A failed read counts as running. A host before Paseo 0.18.2 can't
queue: the message steers only while nothing runs; otherwise it isn't sent (`TurnBusy`; the box keeps the words).

**A message that was stopped before it ran** (`a-stopped-prompt-is-not-a-failed-turn`, `server/stopped-prompts.ts`).
When Paseo says so ("prompt_check: the turn was stopped before its prompt was checked"), it is about an earlier message
and lands on the turn that goes on, so that turn is no failure: no flag, card, hold or stopped recovery. The message
that never ran becomes a parked item (`MessageQueue.park`, `stopped`), shown in Needs you as "Stopped before it ran" with
its words, Resend and the x; nothing sends it by itself, and Resend uses a new messageId. It is known only from the
canceled turn's prompt in the timeline with nothing after it, or from Follow-up's own send that started that turn (kept in
memory until the turn ends). It shows nothing for the developer's Stop, a `/compact`, a repair or turn-end check, a message
sent again since, or one nobody recorded.

- **One message per agent.** Everything due for one agent goes as one envelope, answers first (Q and brief answers,
  then forwards, reports and turn-end checks, then repairs; `envelopeRank`), each part with its own
  header and contract, separated by a line holding only `---` (`ENVELOPE_SEPARATOR`, `envelopeParts` in
  `shared/queue.ts`). A lone part keeps its own messageId; several share one derived from their ids. The chat splits an
  envelope back into a card per part (`client/chat.tsx`), and the hook's SessionStart text tells agents the format
  (`ENVELOPE_GUIDANCE`, `server/agent-hook.mjs`; `tests/message-envelope.test.ts` holds the two together).
  An answer always says who gave it (`by`, required by `NewQueueItem`), and one another agent gave goes in a message of
  its own, so the ledger never reads it as the developer's (a-card-answer-is-the-developers). A line inside an answer's
  note that looks like Follow-up's own (`---`, an answer's head, a byline) is sent quoted, `> ---`, and read back
  without the mark (`answerWords`, `shared/questions.ts`).
- **Priorities.** Answers and forwards (`now`) never wait behind repairs and steer into a running turn that shows a row. Repairs
  (`idle`) go only to an idle main agent: `resolveRepair` reads the agent when it goes out and defers while it is busy;
  the engine's tick retries a deferred repair as soon as it sees the agent idle. **Ride-along:** an answer going to an
  idle main agent takes the pending repair with it when `sendDecision` would send it but for its settle window (and the
  idle-agent wait, since the answer resumes the agent anyway); never the Done check, a hold, Auto off, an open message
  or unread PRs. One turn instead of two.
- **A task message rechecks its task** (`a-task-message-rechecks-its-task`, invariant 349). A repair (`resolveRepair`)
  and a scheduled task's time trigger (the `scheduled` channel) read their tasks again when they go, after their last
  wait (the Paseo read, the agent's running turn): a task marked Not needed, done, waived, moved or removed meanwhile
  cancels the message with why (`closedTaskReason`, `CLOSED_TASK` in `shared/finished.ts`), and a repair re-checks its
  tasks' eligibility on that fresh read before its text is built. A resend is checked too: an `uncertain` send whose
  arrival check confirms it never arrived asks its channel's `beforeResend` (both channels) before the stored text goes
  again, and a closed task cancels it there. An agent's confirmed `waive_task` records the agent (`waivedBy`
  `agent:<id>`), so the reason says an agent marked it.
- **No Paseo call on the reply.** Send on a message, Retry, a Q or card answer and an Assistant forward reply once the
  item is saved. (Report's Send opens a workspace of its own and doesn't use the queue: [report-issue.md](report-issue.md).) What needs fresh state (the agent idle, tasks still due, the recovery
  agent made) runs in the sender; a refusal lands on the batch (`refusal`, "didn't send: …").

- **Saved before sent.** An action records its answer, adds a queue item and replies; it never waits on Paseo. The
  sender marks the item `sending` with the envelope's messageId and waits for that one write before Paseo hears of it.
  The outcome rides the next coalesced write.
- **Quiet window.** A workspace's items go out once it has been quiet `QUEUE_QUIET_MS` (2 s), at most `QUEUE_CAP_MS`
  (8 s) after the first, so a stream of clicks can't starve one. A timer exists only while a workspace has an item due.
- **Recipient at send time.** `Channel.resolve` picks the agent when the envelope goes out (`answerRecipients` for a
  Q answer): an answer whose asker was archived or replaced reaches the workspace's main agent. A workspace archived or
  no longer followed cancels it, with the reason on the card ("Not sent").
- **Never left: never fails.** Paseo unreachable, no agent available, a permission prompt or Session Guard: nothing
  was sent, so it waits as Queued ("Queued: Paseo unreachable. Next try at 12:04.") and goes at once on worker start.
  Paseo unreachable: it goes out within about 15 s of Paseo coming back. While anything waits so, one connect-only
  probe (`PaseoGateway.probe`: the worker's one connection, no agent read, so nothing wakes) runs every `PROBE_MS`
  (15 s), every `PROBE_SLOW_MS` (60 s) once the outage passes 10 min, and stops the moment nothing waits; a probe that
  connects, or any connection the worker opens for anything (`onDaemonReconnect`), sends them at once. The other
  reasons wait on `NEVER_LEFT_MS` (15 s, 1 min, then every 5 min).
- **Left unconfirmed: read the chat first.** An error after the message went out, or the attempt's 2-minute deadline,
  makes it `uncertain` (Retrying). Paseo doesn't refuse a resend by messageId, so before any resend `arrivedMessage`
  (`server/daemon.ts`) looks for it: a loaded agent's timeline by clientMessageId, an unloaded agent's provider
  transcript on disk by its first line (a repair for a PR's own agent by its whole text, in a line written since, `messageInFile`: they all begin alike), read back from its end to the send (`markerInFile`, at most
  `MARKER_READ_MAX_BYTES`; never waking it, and "not there" only when the read reaches back past the send). Found:
  Sent. Not there: resent. Unknown: the next `AMBIGUOUS_MS` step (15 s, 1 min, 5 min, then every 15 min), never Failed
  (`a-queued-message-never-stops-short`). Every unconfirmed resend climbs the same ladder, so an agent Paseo can't
  load yet isn't sent to every 15 s. A loaded agent whose timeline read can't tell (a busy one) falls back to the same
  transcript search. A messageId Paseo refuses for good (a stuck receipt or a key conflict, `idRefused`) is replaced
  by a fresh derived id on the resend that follows a "not there", and the check looks for every id the item used
  (`sentIds`).
- **Failed means gone.** Only a send whose agent's conversation is gone (`ConversationGone`) ends Failed, with
  `GONE_REASON` and Retry, which resends without asking. A Failed item from an older version whose target isn't gone
  goes back to checking when the worker loads the queue.
- **A reload mid-send** reads `sending` back as `uncertain`, so the chat is checked before it goes again.
- **Small file.** Sent and cancelled items leave `queue.json` once their record shows it; the newest `QUEUE_RECENT`
  stay, without text.
- **One vocabulary.** `deliveryStatus` words every card: Sending…, Queued (with when), Retrying ("Next try at 12:04"), Failed with
  Retry, Not sent, Sent. Records keep a mirror of their item (`deliveryOf`): `answer.delivery` on a question,
  `brief.delivery` on a card.
- **Upgrade.** `Engine.adoptAnswers` (every start, idempotent) and `Inbox.adoptOutbox` (once) move 2.0's in-flight
  answers onto the queue: `unconfirmed` and `sending` ones as `uncertain`, so nothing is sent twice across the upgrade.
