# Needs you: the inbox, the brief and Home

## Needs you and Updates (invariants 281, 282)

Home's list keeps two groups for what's new: **Needs you** holds what only the developer can move (a decision, an
action, a permission, an error, a merge to make), and it is the only count: the sidebar item's badge, Home's brief
line, the panel header's "N need you". **Updates**, right under it, holds news: a turn the developer started that
ended, a PR that merged or closed, an unread answer to the developer's own question (`updateRow` and the answer row in
`shared/home.ts`). It is a status group like the others (its strip chip and sidebar badge with a muted number, its
one-group filter, keyboard walk, Display's filters, search, phones), but its number never counts toward a badge.

- **One move: Read.** An update's chip is Read (the agent's sign-off; an answer's `question_action` done). Read is
  held for the same 6 s Undo as any chip. On a wide Home row the update is one line with a small Read at its right
  end (`ReadPill`); the header's **Read all** runs every row's own Read, counted from the group's rows, not only the
  shown ones. The question row's old Read chip, which opened the card, is now **Open**, so Read only ever means mark
  read.
- **3 shown, then "N more"** (`UPDATES_SHOWN`, `shared/list-entries.ts`); the Updates filter and a search list them all.
- **One per workspace, newest wins** (invariant 282): two agents' news in one workspace is one row, and a workspace that
  needs the developer shows its ask, never also its news. Updates read like a feed (`compareUpdates`): answers first,
  then a merge or a declared Done, then a turn that ended; newest first in each.
- **A declared Done is news for the asker** (invariant 281). A turn ending in `needs_you kind=done` used to flag
  nothing, and Paseo keeps no inbox record for it, so it showed nowhere. The worker remembers which turns the
  developer's own message started (`Inbox.turnStarted`, `asked`), and such a turn's Done flags `finished` (the
  `turn_end` event's `asked`); the row reads "Done · <the agent's words>". An agent's own follow-up turns, Follow-up's,
  a schedule's and a turn whose start the worker missed (a reload) stay quiet. A failed turn stays an error in Needs
  you; one that only reports an earlier message as stopped is no failure (`a-stopped-prompt-is-not-a-failed-turn`).
- **The workspace view** (`updateEntry`, `shared/view-r.ts`) draws the workspace's update as a quiet row with Read
  under Needs you, never counted; none while something there needs the developer.
- **Agents** clear other agents' updates with `read` (`sign_off` stays as its alias for one release, same plan,
  audit and undo).

## The inbox (beta; on by default, Settings → Display `enable_inbox`)

- **One flag per root agent.** It clears only when the developer marks it read (Read, the inbox's sign-off) or writes to
  the agent, or when another agent marks it read on the developer's behalf (`read`, with `sign_off` its alias for one
  release; it counts as a sign-off, not as writing). Opening a
  workspace, reading it, or Paseo's unread dot never clears it, and an agent can't clear its own flag.
- **Run state is the last turn's, not an outside fact.** `error` and `paused` (`RUN_STATE_REASONS`) describe the
  agent's last turn, so a newer turn start from anyone (the developer, another agent, the host resuming it) drops
  them, along with an open card that only reported them (`briefStep` `turn_start`, unless it has open questions). A
  new failure flags again. Permission by request, pr_closed, pr_merged and a finish with its ask stay until handled. Rows apply `liveFlag` with the turn start the worker saw (`turnStartedAt`), so a running
  agent never headlines an Error or Paused from before its current turn (`rowViolations`, invariant
  `running-is-not-stale`). Status alone isn't enough: Paseo can still read "running" right after a turn fails, and that
  failure is real news. And `Inbox.start` drops such flags for agents already running
  after a restart (a 0.16 host resumes them; on 0.15 the agent stopped, and the flag stays).
- **PR facts last as long as the fact.** `ci`, `review` and `reviewers` (`FACT_REASONS`) mirror a PR fact Follow-up
  observes. After each PR pass, `liveFacts` (`server/inbox.ts`) lists the facts still live per agent, and a
  `facts_live` event withdraws the rest, with Follow-up's own PR card of that kind (`briefStep` `fact_ended`). An agent
  with a PR Follow-up couldn't read keeps everything (unknown is not off). A flag is one line for all of its agent's PRs
  and names one. Once that PR's fact ends, or its agent is on it, the flag moves to another PR that still asks, or goes
  (`standingFlag`, `a-flag-names-a-pr-that-still-asks`). One the developer was done with is left out until its fact ends
  or changes (`:done` in `notified`). An agent whose PRs all went to another agent has none left, so its flag goes too. One predicate, `asksForReviewers`
  (`shared/attention.ts`), decides "Add reviewers" for both the flag and the Needs-you item: an open, non-draft PR with
  no reviewers, in a repository someone is set up to review, that the developer merges (`developerMerges`: not the
  agent, and not the repository's maintainers). Invariants `outside-fact-is-live` (`factFlagViolations`),
  `agent-merges-asks-nothing` and `a-pr-you-cant-merge-never-asks-you`.
- **PR-linked asks expire** (`pr-linked-asks-expire`, invariant 210). An agent's Review or Action whose `needs_you`
  links PRs (`pr` links) stops asking once every one of them is known merged or closed, one of them after the agent
  asked (GitHub's close time). Its card reads "No longer needed · the PR moved on" and the finish it flagged leaves
  Needs you. An ask about PRs that had already ended stays. An unread or open PR keeps the ask. Decisions
  and asks with questions follow their own lifecycle.
- **In-flight work reads as waiting.** A PR registered with `agentMerges`, or any PR in a No review repository
  (`agentMerges(pr)`, [review mode](prs.md#review-mode)), is the agent's own merge, so it asks the developer for
  neither reviewers nor a merge. A PR in a repository where the developer's GitHub access is below write waits on that
  repository's maintainers ([who merges](prs.md#who-merges)): no merge or reviewers ask, and its merge is quiet. A working or waiting task puts the workspace in Waiting (never Quiet),
  and a waiting task is the agent's declared wait: its live line is the task's title, with the waiting icon. Invariant
  `in-flight-reads-waiting`; `tests/in-flight-status.test.ts` enumerates every in-flight signal.
- **Background work is running (Paseo 0.16).** An agent that started a shell or task and ended its turn reports
  `backgroundWork.count > 0`. The inbox's directory reads it as running (`liveStatus` in `shared/agent-load.ts`), so a
  plain finish doesn't flag (F7's settle sees "running"), its row sits in Working with `backgroundWork`, and
  `liveFlag` hides an older "finished" until the work ends (shown again after, not erased). Invariant
  `background-work-is-running` in `rowViolations`. On 0.15 the field is absent and nothing changes.
  Paseo 0.21 also counts the agents an agent awaits (`waitingOn`, shown as Waiting); the directory folds that into
  the same count (`waitingCount`, invariant 416).
- **An archived row reopens on live activity** (invariant 111, `shared/reopen.ts`). Archiving an agent or its
  workspace sets the row's `goneAt`, which hides it and every later flag. Paseo unarchives an agent when it is prompted
  and sends no event, so the agent's own activity reopens the row (the `reopen` event, whatever the archive's age; a
  flag from before a 7-day keep that ran out goes): a turn start, a turn end once Paseo shows the agent unarchived (a
  turn the archive itself ended leaves it archived), a `needs_you` call, and the engine reopening the workspace. A
  turn that ends while its agent is archived takes no open ask off the row, a subagent's or a delegated child's
  included: the ask is there when the agent comes back. A subagent's alert on its parent (a failure, a pause, a crash,
  a permission) reopens the parent's row too, unless Paseo has the parent archived.
  `needs_you` from a workspace Paseo still has archived records the ask, reopens the row so the brief reaches Needs
  you, and says so in its `note` (`ARCHIVED_NEEDS_YOU_NOTE`).
- **Briefs from closed agents** (`flagFate`, invariant `briefs-from-closed-agents`). Home decides at render, from facts
  it already holds, what a flag nobody may be waiting on does; nothing is stored or deleted, so `inbox_list` still lists
  it, among its quiet rows. A flag **drops** when its workspace is archived (tracked `archived`) or gone from Paseo's workspace list (the row's
  `workspaceTitle` is null) and the agent isn't running, or when a closed agent's flag asks nothing: no brief that
  asks (no open brief, or kind `unknown`/`done`, or source `none`) and no question, and only `finished`, `pr_merged` or
  `pr_closed` reasons. A closed agent's real ask (action, decision, review, an error) with nothing new for 3 days
  (`OLDER_AFTER_MS`) moves to Home's **Older** group, right under Needs you and folded until opened, out of the Needs-you
  count, the sidebar badge and the brief's headline. It comes back the moment the agent runs or idles again, or a new
  flag comes. A running or idle agent's ask always shows, and an Older row whose workspace has a live item (an open
  question, a blocked task) stays in Needs you; a dropped row never hides a workspace item, which the workspace's own
  row then carries. Live on 2026-11-22: 49 flagged rows; 19 drop (16 closed agents that asked nothing, 3 in archived
  or gone workspaces), 13 fold into Older, 17 stay. "Next" follows the same rule: Sign off & next, `/ok next` and the
  Command Center's Next needs-you (`nextAfter`) open only a row Home shows, never a dropped or Older one.
- **Agents read Home's own list** (`agents-read-homes-own-list`, invariant 281.2). `inbox_list` builds Home and says where it
  puts each flag: `flagged` is Needs you only, `group: "updates"` is news and `group: "older"` a closed agent's old ask, both also
  counted (`updates`, `older`). `flagged_only` returns Needs you alone. Reading it marks nothing as read.
- **Pure logic** is in `shared/inbox.ts`: the reducer, `REASONS` in urgency order (permission, error, paused, ci,
  review, reviewers, finished, pr_closed, pr_merged), snoozes (`next-event`, an ISO time, or `pr:<repo#n>`), finish flags, and
  undo. A registered PR that leaves OPEN (`prEndEvent`, shared by the worker and the invariants) flags `pr_merged`
  ("Merged") when it merged and `pr_closed` ("PR closed") only when it closed unmerged; a flag stored before
  `pr_merged` existed ("#37 merged" under pr_closed) still reads Merged. A merge the agent made itself (register_pr
  `agentMerges`) flags nobody but still wakes a "until this PR merges" snooze. Invariants
  `a-merge-the-agent-made-never-flags-the-developer` and `pr-label-matches-state`. A merged or closed PR, like a finish
  without an ask, is news: an open question, decision or unsent answer in the workspace, or the agent's asking brief,
  headlines over it (`an-ask-outranks-a-pr-flag`, `FYI_KEYS` in `shared/headline.ts`), and the pill's popover then leads
  with that ask, Read below it as a secondary button. Undo covers the last sign-off or Later: a Later's undo puts back the snooze it replaced, unless a flag broke
  that snooze since. The Undo bar and the pill say which one it was ("Marked read", "Later · until 09:00").
- **A PR flag fires once per transition** (`a-pr-flag-fires-once-per-transition`). Each entry keeps, per tracked
  PR, the state every PR flag kind last notified (`notified`: `end` MERGED/CLOSED, `checks` and `conflict` the head,
  `threads` the thread ids, `reviewers`), read and written through `prNotice`, `notifiedBefore` and `markNotified` in
  `shared/inbox.ts`. A record lives while some workspace tracks the PR and goes with it (`pruneNotified`, only when
  something goes, so a quiet tick copies nothing). The old 200-key ring (`seenKeys`) now holds only Session Guard
  pause keys: in a 153-PR workspace it evicted old merges and re-flagged "#92 merged" two days later (2026-11-13).
  On the first tick after the upgrade (`notifiedAt` unset) the worker records every ended or flagged PR without
  flagging, the same way first-run priming does. `factFlagViolations` flags a merge flag raised more than a day
  after the merge. Guarded by `tests/pr-flags-once.test.ts`.
- **Storage and loop.** `server/inbox.ts` stores `inbox.json` (`InboxStore`). `Inbox` turns lifecycle events into
  reducer events (`turnStarted`, `turnEnded`, `permissionRequested`…). `tick()` runs every 15 s from `inboxLoop`
  in `index.server.ts`.
- **Delegated agents.** A child launched into another workspace, on this host or from another one, reports routine
  finishes to its parent. Its own ask (`needs_you` or an open question of that turn), permission or failure still
  shows in Needs you on the child's host, before the developer ever wrote to it. Turn events get the parent host from
  the local agent snapshot; `inboxParent` in `shared/inbox.ts` is the one rule for turns, startup and the list.
  A local parent decides by workspace, even with a stale host label. The launch counts as remote only when the local
  daemon confirms the parent is absent and the two known host IDs differ. An ask the child made in a turn that ended
  while the worker was down still shows at startup, the first run included, on a card linked to its questions, unless
  all of them were settled since. The flag and its card are one write.
  - **Looking the parent up** (`agent(id, "parent")`, `server/inbox-directory.ts`): a parent the agent list lacks (a
    helper, an archived one, one on another host) is asked for once, eight at a time, and its answer is kept 10 minutes
    (an archived one is asked for again once it runs; a helper's archive and its next turn are written on the kept
    answer from their events, `onArchiveMoved`, since no list or memo holds a helper without a row). One refresh of the list starts
    lookups for `PARENTS_MS` (5 s) at most: the rest keep what the last refresh knew, or stand on their own, and the next refresh asks about them.
    Each lookup takes `PARENT_LOOKUP_MS` (2 s) at most, its wait for the agent list included, counted from the request,
    so children of one hung parent wait together (`parentMs` in `server/inbox.ts`, 5 s, bounds any other directory). A
    parent the last list had answers from that list once time is up. `root` reads the child itself with the same limit.
    A turn event first reads its agent, and that read has no limit. The list looks parents up the same way, so it and
    the turns agree.
    While the whole list hangs, a failed turn's alert can wait for that read and is recorded only after it. A
    permission request and a crash wait for the bounded lookup only.
    With no answer about the parent the child stands on its own: a finish may show for a while, and an alert goes to the
    child. An alert it raised that way (a permission, a failure, a pause or its own open ask) stays the child's (`delegatedFrom`
    its parent) when the parent turns out to share its workspace: until it is handled, the child is its own root for
    turns, permissions and pauses (`holdsOwnAlert`, `shared/inbox.ts`), so what ends the alert reaches it: its next turn
    for a failure or a pause, the answer for a permission, and for an ask the answer or a later turn as below. Then its
    parent reports for it again. An answered permission leaves the entry it was recorded on, and a pause is
    flagged once whichever entry it was on. The start of such a child's turn, or of one under an archived parent, clears only
    what was there before, so one that fails before its start is done keeps its failure. Reconciliation follows one table (above `reconcilePermissions`,
    `server/inbox.ts`). A row whose agent is archived or not listed is left alone. When the worker saw who asked, the
    row holds until Paseo shows their prompt no longer, wherever they moved since. An archived or deleted
    asker is over; unknown prompts or no answer hold. One the list lacks (a helper) is itself asked about, at most once
    per 30 seconds. The same decides how long a prompt is remembered once its flag was cleared another way (no Stop-hook
    nudge meanwhile). The worker remembers who asked only until it restarts. For a prompt from before that ("import", or
    a request the last worker recorded), the row holds while a live agent of its workspace that may report to the row's
    agent shows it or has unknown prompts, and only Paseo's answer about each parent rules one out (`mayReportTo`). So
    after a restart a helper's own prompt leaves its parent's row at the next check, also while the helper still shows
    it. Two agents' prompts with one request id are one flag on a shared row, with the words of the last one asked. The
    event of one answer clears it, unless the worker saw the other one asked too. So when the other was asked before a
    restart, it clears while that prompt is still open. A check (no event arrived) leaves it while either prompt shows,
    a helper's from before a restart excepted; beside an asker the worker saw, another agent's unknown prompts don't
    count. A check clears only the flag it read, never one raised since.
  - **A subagent has a row only for an alert it holds** (`holdsOwnAlert`), and the row shows that alert alone
    (`ownAlert`). A flag about its PR (red CI, threads, reviewers, merged or closed) draws no row, and never moves its
    turns: its parent still reports its failures, permissions and pauses. A finish left on the subagent's entry draws
    nothing either. On Home the row stands for its workspace like any other agent's own alert.
  - **A helper parent** (`background`, or a `<plugin>.helper` label) has no row, so its child reports to the first
    agent above the helper that can have one in this workspace (`lookupParent`, `server/inbox.ts`). The exception is
    the main agent of a followed background workspace: the lists carry it (`isRowless`), so it takes its child's
    failures, crashes, pauses and permissions as any parent, and its own turns count and clear them, also when it is a
    background agent itself. An alert the child raised before the workspace was followed stays on the child's own row
    until it is handled. With none, the child's asks, failures and permissions show on the child, and its routine
    finishes stay quiet: they are the helper's to read.
  - **An old ask gives way** as a plain agent's does: the child's next turn that changed something and called no
    `needs_you` ends it ("The agent kept going"), an ask put off with Later too. Such a turn never ends a
    card that links a stored question (`brief-follows-questions`), also after the developer has written to the child:
    it stays until that question is answered or closed, the developer closes the card, or a newer card of the child
    replaces it. A card whose command starts or runs, or is still to run in a terminal that was opened for it, stays the
    same way until its end is told or that terminal closes (`Inbox.commandPending`), so the child hears the result. A Run
    whose shell reports no start within 5 seconds (`STARTED_WITHIN_MS`) holds it no longer, though its terminal is open. A
    command asked again after its failure was told is not held by the terminal from before until it runs there again.
    No finish is flagged in its place: the parent reads that one.
    Without such a card, a child the developer has written to gets a finish flag: Home leaves it out of Needs you
    (`quietFinish`) but shows it in Later when it is put off, and the child's pill and its workspace's update show it. A
    turn that changed nothing, or one that ends in `done`, keeps an ask the developer hasn't answered (F7). What Paseo
    itself writes in a turn (a background job's end, another agent's message, a schedule) changes nothing
    (`paseoWrote`, `server/turn-end.ts`), for a plain agent too. All this is with finish flags on, the default. With
    them off ("Don't flag finishes"), a new ask raises no flag, on start either, and a turn without `needs_you` ends no
    ask. A turn that ends in `done` can then replace an ask.
  - **A turn that ended while the worker was down** shows a delegated child's ask on start, never its routine finish.
    It never closes an older ask without a new one to replace it: the older ask stays until the child's next live turn
    that changes something, or until the developer acts.
  - **An archived parent on this host** reports for nobody (`inboxParent`). Paseo archives an agent's children with it,
    but a prompt brings back only the child it is sent to. That child then stands on its own, like an agent the developer
    started, even with a live agent above the archived one.
  - **What it can't know:** the inbox never contacts the parent's host. A parent archived or deleted there, or a host
    that is off, looks the same as a working one: the child's routine finishes stay quiet although nobody reads them.
    Asks, permissions and failures still show. A message from the developer to the child doesn't change that: a
    delegated finish with no ask is never a Needs-you row (`quietFinish`, invariant 249), so read it in the child's
    own workspace, where the Agents section shows it idle.
- **Who wrote a message** (`shared/message-sender.ts`): the one classifier for user-role text. Paseo delivers more
  than the developer's words as user messages, so nothing may treat "user role" as "the developer" without it.
  `messageSender(text)` returns:
  - `agent`: a `<paseo-system kind="agent-message">` or `kind="agent-notification"` envelope (one or several), with
    the source agent's id and title, the event (`message`, `finished`, `errored`, `permission-required`, `closed`)
    and the body unescaped and stripped (a notification's `<agent-response>` reply when it has one).
  - `follow-up`: Follow-up's batch (`Follow-up batch`, legacy `Workspace Follow-up batch`), recovery
    (`Follow-up recovery`), answer (`Follow-up answer`), notice (`Follow-up notice: `), or its provider hook's feedback (`what: "hook"`,
    `HOOK_TEXT_PREFIXES`): Claude Code records the Stop-hook bookkeeping nudge as an isMeta
    `Stop hook feedback:` line (Paseo's timeline drops it, the transcript keeps it), Codex as a
    `<hook_prompt hook_run_id="stop:…">` user message. `workItems` drops that feedback and everything the agent did in
    answer to it, up to the next prompt from anyone else; the Chat section, Summary and the Finished reason read only
    `workItems`. Because Paseo hides Claude's hook line, the Stop hook saves the reply it interrupted
    (`hook-state/bookkeeping-<agent>.json`) and the Finished reason uses it (`finishedReply`). An answer is usually the developer's click, which only
    the delivery ledger can tell (`ledgerSender`).
  - `overseer-forward`: `From the developer via the Assistant:` or a legacy spelling (`FORWARD_PREFIXES`), prefix
    stripped. It counts as the developer only through the ledger (the forwarded-message rule). The Assistant sends it
    as its own Paseo agent (`assistant-forwards-come-from-the-assistant`), so it also arrives in Paseo's agent-message
    shapes, where its line may be the shorter `From the developer:` (`SENT_FORWARD_PREFIX`, a forward only in these
    shapes; typed by the developer it stays theirs): a marked user message (still `overseer-forward`, never `agent`) and the live projection, an `agent_message`
    tool call that `forwardNote` reads back as the user message it stands for (its call id is the delivery id the
    ledger matches, `agentNoteId`). `latestPrompt`, `turnPrompt`, Home's tail and linked items ask `forwardNote` before
    `isAgentNote`.
  - `system`: Paseo's bare `<paseo-system>` (schedule fires) and unknown kinds, and the harness's wrappers (a text that
    opens and closes with a tag, AGENTS.md instructions, command caveats).
  - `developer`: everything else, including Paseo's `kind="user-message"` quoting envelope.

  Call sites: the Chat section and the Assistant's digest (`tailSteps`, `transcriptSteps`), Summary inputs (`tailLines`,
  `readTranscript`), discovery's goal (`extractHistory`), linked items (`timelineRefs`), Needs-you clearing (`classify`)
  and the Assistant's new-workspace gate (`lastDeveloperMessage`). Only `developer` shows as "You"; others show as
  "From <agent>", "<agent> finished", "Follow-up batch" or "You, via the Assistant", never with the raw envelope
  (`senderViolations` in `shared/status-invariants.ts`, `tests/message-sender.test.ts`). Follow-up's own words never
  read as work: `followUpTextViolations` (`no-follow-up-text-as-work`, `tests/follow-up-text.test.ts`).
- **Who started a turn** (`server/inbox-classifier.ts`):
  - The text's sender comes first: an agent envelope is `agent` and a Paseo system prompt is `system`, whatever the
    ledger says.
  - Then checks known senders in order: Follow-up's own sends (the delivery ledger, through `onBeforeSend`), Defer's
    queue, Smart Session compactions, Session Guard and Paseo schedules.
  - `turnPrompt` reads the prompt from the timeline tail. Paseo 0.15 projects another agent's message as an
    `agent_message` tool call and a schedule or heartbeat as a `heartbeat` tool call; only the developer's own words
    stay a user message.
  - A seen user message from no known sender counts as the developer (`tom`). A prompt that wasn't seen is `unknown`,
    never the developer.
  - Every reader is read-only and fails open.
- **Daemon view.** `server/inbox-directory.ts` gives the inbox the shared `DaemonDirectory`. The inbox never lists
  agents itself and never wakes one. The list keeps a copy of the agents for `LIST_FRESH_MS`, but each row's running or
  idle comes live from the directory (`Directory.status`, `withLiveStatus`), so a turn that just started never reads
  idle or Finished from the copy (invariant 276).
- **First run and restart checks** read only Paseo's agent list. Activity is unread time or the developer's last
  message, never `updatedAt`, and they never fetch timelines. Closed and archived agents are never imported.
- **Signing off** also clears Paseo's own unread dot.
- **Agent actions** apply to other agents only and are logged in the ledger as `agent:<id>`, so they never count
  as the developer writing. All are planned: the first call returns a plan, and the second with
  `confirm: true, planId` acts. Get agent ids from `inbox_list`.

| Tool | Input |
| --- | --- |
| `inbox_list` | `{ flagged_only? }` |
| `sign_off` | `{ agentIds }` |
| `snooze` | `{ agentIds, until }`: `next-event`, `1h`, `tonight`, `tomorrow`, `pr:<repo#n>` or an ISO time, stored as a time by `resolveUntil` |
| `set_finish_flags` | `{ agentIds, value }`: whether finished turns flag them |
| `snooze_workspace` | `{ workspace, until }` or `{ workspace, bring_back: true }`: Later on a workspace-only Needs-you row (below) |
| `inbox_act` | `{ action, agentIds, muteTurn? }`, where `action` is `undo` (the last sign-off or Later), `unsnooze` (Bring back now: ends a Later early), `mute_turn`, `unsorted_flag`, `unsorted_sign_off` or `batch_undo` |

- **Workspace Later.** A workspace-only Needs-you row (a hold, repairs to send, a question with no agent flag) has no
  inbox flag to snooze. Its Later (row menu, `snooze_workspace`, `follow.control` `snooze`) sets `Workspace.snooze`
  over the needs it covers (`needKey`). `workspaceSnoozed()` in `shared/attention.ts` keeps the row in Later until the time passes or a new need
  appears; Bring back now clears it. Every count (the header dot, the pill, Home) goes through `activeNeeds()`, so none
  counts a workspace in Later; the panel's card stays, reading "Later until …". The Undo bar undoes it like an agent's Later. Invariant `snooze-can-wake`.
- **One path for every Later** (invariant 1231, `later-goes-where-the-need-is`). The row menu, Catch up and ⌘K's Later
  all call `putOff` (`client/row-actions.ts`), which puts off what `laterTarget` (`shared/attention.ts`) names: the
  agent's flag, else the workspace's own needs. With neither, Later is off.
- **A workspace Later under an agent flag.** If the main agent raises a flag while the workspace's own items are in
  Later, the agent's row shows and the workspace Later stays: it covers the workspace's items, which the flag doesn't
  change, and the developer chose its time. The agent's pane lists it under the agent's own Later, one row each
  ("This agent · Back at 22:19", "Workspace items · Back at 23:18"), each with its own Bring back now. After the flag is signed off, the workspace row is back in Later until its time or a new item.
- **An agent's Later puts off only what it carries** (invariant 300, `eligibleNeeds`). The main agent's Later puts
  off the workspace's items with its flag, but a question asked after it was set shows on the workspace's own row
  (the parked items stay parked). Another root agent's Later puts off its own flag and the questions its brief links,
  nothing else. A Working, Later or contributor row never covers a workspace that still asks something; only the
  workspace's row or its main agent's deals the workspace's items in Catch up, and a brief that links an open question
  (put off or not) is never a card of its own, so a put-off question can't be answered through it. A question another
  root agent asked through its own live Needs-you ask (its brief links it) shows and is dealt on that agent's row,
  once; the workspace's row carries everything else.
- **A brief's links are the worker's call.** A brief resolves once no stored question it links is open; an id the
  workspace never stored doesn't hold it open. A pick on a brief decision whose question the worker's store has
  answered or removed is refused ("Q1 was already removed, so nothing was sent."), so a screen whose bounded history
  (`HISTORY_KEPT`, or the list, which carries no settled questions) no longer holds that question can't send it.
- **Times.** The row menu resolves "Tonight 18:00" and "Tomorrow 09:00" on the device that picks them. An agent tool's
  `tonight`/`tomorrow` resolves on the daemon, in the timezone the developer's Follow-up client last reported
  (`follow.client-time-zone`, kept in `client-time-zone.json` across restarts); before any client has reported, the
  host's clock. The report comes from use, never from opening the app (invariant 885.1, `the-clock-comes-from-real-use`):
  the first press or key anywhere in Paseo, then a later one once the device's zone has changed or its last accepted
  report is more than an hour old. In the phone app use is the app being in front. Of two devices in different zones
  the last report wins, so the one in use has the clock within the hour.
- **What Later looks like.** A Later row's time column says when it comes back ("in 25m", "in 2h", "18:00",
  "tomorrow 09:00", "next event"; `wakeShort`), and its accessible label adds how long it has waited. In the detail
  pane the header reads "Later until …", the body says when it's back ("Back at 22:19") next to Bring back now, and the
  attention card goes quiet like the row: no attention colour, labelled "Later", no age. Bring back now moves focus to the pane's Sign off; Undo moves it to the restored row. The Undo bar waits
  while its Undo has focus or the pointer and resumes with at least 2 s, and Escape closes it.

## The brief and `needs_you`

- **What the brief is.** The brief (`shared/brief.ts`) is one card appended to an agent's timeline when it needs
  the developer. `pickBrief` chooses its content by precedence: permission, paused, error, the agent's `needs_you`,
  Follow-up's PR state, extraction. It never invents an ask. States: open, answered, signed, superseded.
- **An ask to run a command shows the command** (`ask-to-run-shows-the-command`, invariant 1001). An Action carries
  the command as a field: `needs_you`'s `command` (kind action), or `update_obligation`'s `command` on a task blocked
  with an action ask, which its Done card copies (`syncTaskQuestions`). One line only (`shared/terminal-command.ts`
  refuses a newline, control characters and over 500 characters); a single one-line ```` ```sh ```` block in an older
  agent's `context` becomes it (its "Run:" lead-in dropped). `CommandRow` (`client/command-row.tsx`), drawn by
  `BriefBody` and `QuestionBody` right after the reason, shows it on every surface: the command verbatim, wrapped at
  spaces and never cut, Copy, and Open in terminal, which creates a terminal tab named after the command in the
  workspace on its own host (`ownerPaseoFor`, `hostIdFor`), writes the command without a newline, and focuses the tab
  through the app (`openInTerminal`). The developer presses Enter. A second press focuses the same tab without typing
  again. Hosts that can't create or focus a terminal hide the button; phones keep it.
- **A command typed by Open in terminal reports its end** (`a-typed-command-reports-its-end`, invariant 1537). The tab
  starts the developer's own shell through a start script (`follow.terminal-run`, `server/terminal-runs.ts`,
  `server/terminal-shell.ts`; the rules in `shared/terminal-run.ts`). Worked: the ask is settled as Done, with a note
  for the agent. Failed: the ask stays, its card says so (at once on an open card: the row's `commandAt`), and the agent gets one message unless the command is run again
  within 15 seconds. Exit code and time only, never the output. Other shells get the plain terminal.
- **An ask's command runs on its card** (`run-on-the-card`, invariant 1551). Run (`follow.command-run`) has the worker
  create the terminal at the card's width, wait for its shell and type the command (`TerminalRuns.run`); the ask carries
  `running` until its end. The card's terminal (`client/run-terminal.tsx`) paints rows the worker draws
  (`server/terminal-screens.ts` with Paseo's own terminal code, `server/terminal-ghostty.ts` from 0.23, feed `follow.terminal-feed`, rows and links in `shared/terminal-screen.ts`) and writes
  keys to Paseo directly. Only while such a card is on screen; nothing it draws is saved. Command, terminal, state and
  buttons are one frame (`one-frame-for-a-command`, `client/command-row.tsx`). `shared/hard-to-undo.ts` picks the
  commands whose Run is a red outline.
- **The agent gets the output, a sign-in's never** (`the-agent-gets-the-output`, invariant 1553). The switch on the card
  goes with Run (`share`). At the end the worker reads the terminal once, keeps that command's lines
  (`shared/terminal-output.ts`) in a private file (`server/terminal-output.ts`) and names it to the agent; a failure's
  message also carries the last 20 lines. Anything that reads as a key or token is left out (`withoutSecrets`).
- **A command that asks says so** (`a-command-that-asks-says-so`, invariant 1558). While a Run runs, `AskWatch`
  (`server/terminal-asks.ts`, Linux) looks once a second whether its program waits for the developer; the rule is
  `asksNow` (`shared/terminal-asks.ts`), and `SignInWait` there for a sign-in whose page is still to be opened. `running.asks` then says so on the card and the row. A command that doesn't end is
  told to the agent once (`stillMessage`).
- **A running command needs nobody** (`a-running-command-needs-nobody`, invariant 1564). While it runs and asks nothing its ask
  is out of Needs you and every count (`runsNow`, `shared/questions.ts`); the row says "Running ..." under Working and the
  card keeps its terminal and Stop, uncounted. The worker presses Stop's Ctrl+C (`follow.command-run` with `stop`), so an
  end after it closes the ask and tells the agent (`stoppedMessage`) instead of coming back as a failure.
- **A sign-in comes back to its command** (`a-sign-in-comes-back-to-its-command`, invariant 1638). A tool that waits on
  `localhost` for its sign-in can't be reached from a browser on another computer; one on the command's own computer reaches
  it, and nothing is pasted. Else the developer pastes the failed page's address into the card's terminal, and
  `follow.sign-in-answer` asks for it on the command's computer (`server/local-answer.ts`), once, for 10 seconds at most, and
  only on the port the tool printed (`endsAt`, `addressBack` in `shared/terminal-screen.ts`). Pasted again, it isn't asked
  for twice and never typed; a sign-in printed meanwhile waits on.
- **Open in terminal lands on the tab it typed into** (`open-in-terminal-lands-on-typed-tab`). A focus call that
  returns is not proof: Paseo's plugin `focus()` returns nothing, and on 2026-12-20 it left an older terminal tab in
  front while the card said "Typed in the terminal". After focusing, `openInTerminal` reads which tab Paseo's
  workspace layout has in front (`useWorkspaceLayout`, `terminalInFront`: the focused tab is the `paseo/terminal`
  panel for this terminal id), brings the tab forward itself while another is in front (`front`: focused where it
  is, moved out of a hidden Explorer), and reads again before typing and once after. The card's line follows
  `typedClaim`: "Typed in the terminal" only for a confirmed landing; it names the tab when the layout can't tell
  (another host's workspace) and says it isn't in front after a real miss. The app's terminal list is read for the
  workspace's own host only (`useTerminals({ hosts })`): unscoped, another host's terminal error emptied it.
- **A source line only when it says something** (`a-source-line-says-something`). `sourceLine` is null unless it
  says where to act (a permission's prompt, a subagent's view) or why Follow-up couldn't act (Session Guard found no
  account, no reviewers set). With one, phones show it right after the header row (no ⓘ) and desktop as the footer;
  without one the card draws neither.
- **PR facts only for a PR the brief references** (`brief-pr-facts-referenced`, `briefFactsViolations` in
  `shared/status-invariants.ts`). A brief that links PRs shows the first linked PR's own state (`BriefSources.prs`,
  from `prStates`); a review that links none shows the agent's newest open PR; nothing else shows any. `factsPr` names
  the PR, and a PR's new state (`facts` step) lands only on a card whose `factsPr` matches. Error briefs show none: a
  failed turn is about the turn, and CI state beside an API error reads as its cause.
- **Done on Action briefs.** An Action brief's one move is Done (`follow.brief-action` `move: "done"`, agent tool
  `brief_action` with `move: done`). The server sends `Done: <ask>` as the developer (ledger `developer`, so the flag
  clears) and collapses the card to `Done · <ask>`. The card collapses at once; `runUndoable` (`client/toast-store.ts`)
  holds the send for the toast's Undo window, since a sent message can't be taken back. With no ToastHost mounted it
  sends at once. Only Action briefs take it; reviews, decisions and failed turns are refused.
  A brief that folded into a task's action card (`isDoneOnly`) answers that card instead: Done sends the card's A
  through `follow.answer-question` (Done alone, never with words or images), the brief settles when the card does, and no
  `Done: <ask>` goes out beside it. Such a card draws no option rows: Done and one Reply, for anything more
  than "done". While that Reply (or a card's own) is open, Done is off the card, since it would settle the card without
  the words on screen; Cancel beside Send closes the Reply and brings Done back (one-ask-one-item, a-quiet-link-opens-its-field).
  During the window the composer pill reads Done and its Undo cancels the same toast (`client/done-windows.ts`, one
  window per agent); Ctrl+Z (Cmd+Z on a Mac) presses the showing toast's Undo, never inside a text field.
- **`needs_you`** (`follow.needs-you`) is the agent's end-of-turn statement.
  - **A long done ask is cut, never refused** (`needs-you-done-ask-is-cut`). The ask is one line of at most 120
    characters (`ASK_MAX`, `shared/brief.ts`). The tool schema takes up to 1000, so an over-long ask never comes back
    with the schema's refusal and the whole input schema. `validateNeedsYou` cuts a kind=done ask at a word and marks
    it with "…" (`cutAsk`): a done item asks nothing of the developer. Any other kind over 120 gets one short taught
    refusal. The session text bounds the done ask too ("<what you finished, briefly>"). Measured 2026-12-16 (Q235
    remeasure): in 2 of 3 Sonnet runs the first call was a done ask of 140–160 characters, refused with ~1.8k
    characters of schema, then retried, about 6k weighted tokens a session. Guarded by
    `tests/needs-you-ask-limit.test.ts`.
  - **Point, don't restate.** To refer to questions already open, pass `questions: ["Qn"]` instead of restating
    them as decisions.
  - **Same turn.** A later call in the same turn replaces only the questions the earlier call created.
  - **The card shows what was asked last** (`a-card-shows-what-was-asked-last`). The same question with other options,
    consequences, recommendation or context replaces the open card when `replaces` names it, or when an earlier call of
    this turn made it. Otherwise the card stays, and the reply says what it still shows and which call changes it.
  - **Superseded briefs.** A superseded brief never closes a question asked with `ask_question`. Dedupe rules are in
    [workspaces.md](workspaces.md#questions). The bridge records it in
  `hook-state/needs-you-<agent>.json`.
  - **A turn's questions are its ask** (invariant 905). A turn that made no call but asked questions with
    `ask_question` that are still open at its end gets the brief `questions: [...]` would have made (`turnQuestions`
    in `shared/questions.ts`, `turnQuestionsRecord`, the worker's `turnQuestions` brief host read in
    `Inbox.sources`), so the chat draws the question card, never "Waiting on your answer to Q1" alone. The turn-end
    check doesn't nudge its own reply, so this covers the agent that answers the check with `ask_question` and stops.
  - The Stop hook (Claude Code, Codex) or the turn-end check (every other provider) nudges a root agent that ended a turn without calling it, once per turn (Settings →
    Display `enable_brief_nudge`), only after a turn that changed something (`needs-you-only-after-a-changing-turn`,
    [how](hooks.md#where-each-rule-lives)): the work, a question asked or answered (a card's answer arriving
    included), a task or batch update, or a card the developer replied to. A turn of words only isn't nudged, and its
    end keeps the agent's still-asking card instead of replacing it with "No ask stated" (`changingTurn`,
    `server/turn-end.ts`; `standing` in `Inbox.turnEnded`), so its last item stands. Q235, 2026-12-16: each nudge after
    such a turn cost one extra model request, about 5.7k weighted tokens at a 40k context.
  - `NEEDS_YOU_INSTRUCTION` in `shared/brief.ts` must match `needsYouInstruction` in `server/mcp.mjs`; a test
    checks this.
- **Only the developer answers a card.** A turn the developer didn't start leaves the card open, and only a newer
  brief supersedes it. While a linked question is open on the server, nothing but a developer reply, pick or sign-off
  closes its card. The invariant is `brief-follows-questions` (`shouldReopen` in `shared/brief.ts`,
  `shared/status-invariants.ts`).
- **Every row shows its own lines.** Home and Paseo 0.16's sidebar view render the same model, so a
  line on one agent's row never comes from another row of its workspace. The invariant is `row-lines-own-row`
  (`homeViolations`); [ai-roles.md](ai-roles.md#priority-ranker-beta) covers priority reasons.
- **Answering the brief.** The card's moves go through `follow.brief-action`: pick an option, several picks, or
  Retry. Each sends one message as the developer and is logged as such. Picks that answer stored questions become
  those questions' answers. See [Answering a brief](#answering-a-brief).
- **A note on a pick.** A letter can carry the developer's note (`words`), like Something else carries its answer. The
  decision keeps it (`words`), and the message carries it: `briefAnswer` adds "The developer added: …", and
  `briefAnswers` adds a `D1 note: …` line under that decision, which `parseAnswersMessage` reads back for the chat card.
  Both builders live in `shared/brief.ts`. Invariant `a-pick-note-reaches-the-agent` (questions in `INVARIANTS`, brief
  cards in `pickNoteViolations`).

### Answering a brief

`Inbox.briefAction` records the answer and replies; the message goes out through the message queue
([workspaces.md](workspaces.md#the-message-queue)). Recording is the ledger entry and the collapsed brief (`answerId`,
`delivery: { state: "sending" }`), then a queue item (`brief:<agent>:<answerId>`). The reply calls no Paseo: the
item's partition comes from the inbox's cached directory. The card shows the queue's state as it changes (Sending,
Queued with when it retries, Retrying, Failed with **Retry**, Not sent) and clears `delivery` once sent.

- **Why after.** Sending to a dormant agent makes Paseo resume it and wait for its run to start (up to 60 s; 86 s on
  2026-11-11), longer than the 30 s a plugin RPC gets. Awaiting it made the card say "Your answer wasn't sent" for
  answers that arrived, and Retry sent them twice.
- **Never twice.** The client makes one `answerId` per Send and the toast's Retry reuses it, so does the card's
  Retry. The same `answerId` returns the recorded brief (and retries its queue item) instead of a second answer. The
  messageId is derived from it (`stableMessageId`). Paseo does **not** refuse a repeat with the same messageId (it skips
  only the second timeline row; the provider runs the prompt again), so a send that may have left is never repeated
  blind: the queue reads the agent's chat for that messageId first. 2.0's per-answer retry resent a timed-out answer
  that had arrived, so the agent got it twice.
- **Questions too.** `follow.answer-question` records the answer as `sending` and queues it (`Engine.answer`); the
  question shows the same states.
- **A card trusts the live brief, not its row.** A chat card is a timeline row, a snapshot the server re-appends when the
  brief changes (best-effort), and only until a later turn starts: then the brief is sealed (an id the Inbox keeps
  in memory, not a brief field) and its row is never written again (invariant 392, `a-brief-row-never-spans-turns`), since Paseo keeps a re-appended row at its first
  position and the row would cover that turn in Paseo's paging. `shownBrief` (`shared/brief.ts`) decides what a card shows from `follow.inbox-brief`
  (one query per agent, `liveBriefKey`, only while a row still looks open). A card is actionable only when the live
  brief is that exact brief and open. A row whose brief moved on shows its recorded answer (from the questions it
  points at), "Replaced by a newer card" or "No longer needed · the agent moved on". A resolved card drops a status
  prefix the agent wrote into its ask (`pastAsk`: "Still open: Q35, …"). A card shows a stored question's live, full text; `decisionOf` never
  cuts it.
- **A card stays until its last item is settled** (invariant 1227, `a-card-stays-until-its-last-item-is-settled`,
  `shared/card-items.ts`). A chat's card is the agent's ask with every other open item of its workspace
  (`NeedsYouBlock`, `ChatAsk` in `client/brief.tsx`). Each settled item becomes one short line where it stood (`SettledLine`:
  "Removed · …", "Done · …", "You picked B · …"), leaves the header's count, and comes back there on Undo; the rest stay
  whole and answerable. Only when nothing on it is open does the card collapse to the ask's one line. While the ask is
  open the card holds everything in Needs you; as it closes the server records what the card held (`Brief.beside`,
  `cardItemKeys`, set in `Inbox.step`), so a reload draws the same card and an item that arrives later never re-opens an
  old one. A newer ask's card takes over what is still open. A question's and a dismissal's line are read back from the
  store. A row that leaves without a dismissal says "Done · …" only when the workspace proves it: a Merge whose PR is
  merged, until the page reloads. Any other (a new commit, a red check, a conflict, a closed PR, an alert its source
  took back, a secret's row) leaves without a line, never a false Done. A settled line shows a pasted PR URL as its short link (`shortPrLinks`).
- **A card settles only three ways** (invariant 280, `a-card-never-says-answered-while-its-question-is-open`), whatever
  its kind (question, Action, Review, decision): (1) the developer's Done (or a pick on the card); (2) the card's
  **Reply** with words, which sends them tied to the card (`briefReply`: `Reply to your card "<ask>":` then the words)
  and reads "You replied"; (3) the agent recording that the developer's chat message answered it: `record_answer` with
  the question's id, or with id `"card"` for a card without stored questions (`Inbox.recordReply`). Nothing else settles
  a card: a chat message, even a bare option letter, leaves it open (`briefStep` `message`). Every card that asks
  something and has no stored question behind it shows a quiet Reply beside its main button on every surface; a card
  about a question answers it with Something else (an action card's Reply), so the card and the question never
  disagree, and a Reply sent to such a card is refused with that way. A developer message on a failed or paused
  turn's card retires it as any new turn does; Retry has its own event. When the developer writes in chat while a card
  asks, the turn's start names the open ask ("Q7 on your card is still open. If the developer's message answers it,
  call record_answer; if not, just answer the message.", `openAskLine`, from the worker's
  `hook-state/asks-<agent>.json`, invariant 995), so the agent decides in its reply and no turn-end check hides that
  reply; a provider without hooks hears it at the turn's end instead (`stillOpenLine`, from
  `hook-state/replied-<agent>.json`). Both notes drop an id the moment its question or card settles
  (`server/replied-open.ts`). `card` means the card the developer wrote to, so it is noted and named only while that card asks
  (`cardHoldsRow`, never the fallback "It didn't say what it needs from you") and never after a turn that called
  `needs_you` (invariant 432), the one rule `record_answer` "card" also takes it by. The row goes with the card: a developer message keeps an open asking card's Needs-you row on Home, the
  side panel, the sidebar and the badge (`cardHoldsRow`), shown with its running mark while the agent works on that
  message, until Done, the card's Reply or `record_answer` settles it. A card stored as "You replied" while its question is open reads open (`shownBrief`), and the one-time
  repair `reopen-collapsed-briefs-2` reopens it on the server. 2026-12-06: an unrelated message collapsed a card to
  "Answered · You replied" while its question stayed open in Needs you; the same on Action cards.
- **One way to close an ask** (`one-close-path`): every ask closes through `closeAsk` and opens again through
  `reopenAsk` (`shared/questions.ts`): answered elsewhere, withdrawn, dismissed, replaced, its task moved on, its
  workspace archived. Only an open ask closes, so an answer and a first reason stand. What a closed ask loses, or a
  reopened one gets, is written there once. Guarded by `tests/one-close-path.test.ts`.
- **An archived workspace asks nothing** (invariant 1226, `an-archived-workspace-asks-nothing`). Archiving closes its open
  questions (`settleArchivedAsks` in `server/questions.ts`, part of `Store.normalize`, so a question an earlier version
  left open closes at load) and unarchiving opens those same ones again. No agent is woken or told. An answer that
  arrives anyway is refused with what happened ("This workspace was archived. Your pick wasn't sent."), nothing recorded.
- **A moot refusal reconciles.** "Already answered", "replaced" and "withdrawn" refusals (`isMoot` in
  `shared/errors.ts`) aren't failures: `runAction`'s `reconcile` refreshes the card instead of offering Retry
  (`tests/stale-brief.test.ts`).
- **Shared state file.** `brief.json` tells the bridge and the hook whether the inbox and the nudge are on.
- **The headline.** `shared/headline.ts` is the one precedence for "what does this agent need", shared by the pill,
  the brief card header and the Needs-you rows, so they never disagree.

## Home

- **Grouping** (`shared/home.ts`): every workstream in one list, grouped by what it needs (`HOME_GROUPS`: needs,
  sending, running, waiting, later, quiet). A tracked workspace's group comes from `trackedGroup`, which reads the
  status model ([workspaces.md](workspaces.md#status-model)).
- **A provider quota stop waits** (invariant 494, `a-quota-stop-waits`): a turn that failed with Claude's or Codex's
  own usage-limit words (`quotaStop`, `shared/quota-stop.ts`) takes Session Guard's waiting path: no flag and no error
  brief, so Needs you and Catch up skip it. Its row sits under Waiting on others, "Waiting for provider quota · resets
  15:40" when exactly one account of that provider reads 100% in Smart Session's usage read (`quotaResetsAt`), else
  "reset time unknown"; after the reset, "Provider quota reset at 15:40 · send a message to continue". The row opens
  the agent, its failed turn and manual recovery unchanged; Follow-up's automatic hold from that turn still holds
  auto-sends but waits with the row (`quotaHold`), never a "Follow-up is paused" item. A permission, a question or a
  sign-in or billing ask still shows in Needs you, in the same workspace too; a generic rate limit, an empty credit
  balance or spent extra usage stays an ordinary error. While Smart Session's Session Guard isn't protecting that
  agent (`smart-session.guard.agent`), a quiet line under the row says its Pause at the limit pauses agents before the
  window runs out and continues them after the reset (`QuotaHintLine`, `client/quota-hint.tsx`): installed, it names
  Settings → Plugins → Smart Session → Session Guard (Paseo lets a plugin open only its own settings screens); not
  installed, it links the plugin's page. A group (or a search's results) draws that line once, on its first quota row
  of each kind (`quotaHintOnce`, `shared/list-entries.ts`): the line says the same on every row. The row clears on any message to the agent or its next turn end.
- **A full conversation is compacted, never retried** (`a-full-conversation-is-compacted-never-retried`). A turn that
  failed with a provider's own words for a conversation its model can't read any more (`conversationFull`,
  `shared/full-conversation.ts`; Codex's error code counts too) gets a card that says so, with **Compact and continue**
  in place of Retry the turn. The click is saved on the inbox entry (`compacting`), then
  `server/full-conversations.ts` reads the chat, puts every refused message in the queue and sends `/compact` after
  them. A refused message is a prompt after the last thing the agent did (`refusedMessages`), from the developer, an
  agent, the Assistant or an answer; a schedule, a hook, Follow-up's own batch and an earlier Retry aren't. Each goes
  once, in its order, under a new message id and as who wrote it, after the one before it shows in the chat and never into a turn
  that shows nothing yet. With none refused, the agent is told to pick up from the last step. Only the
  chat from this press's own `/compact` on decides (`watchOwn`, found by the ids it was sent under): until it shows
  there the compaction is running, whatever an older `/compact` or another turn did. The chat is read every `LOOK_MS`,
  as Codex runs `/compact` outside any turn. A turn that ends completed while its text says compacting failed
  (`COMPACT_SAID`) is a failure, never the agent finishing, whoever sent the `/compact` (`compactionFailed`): no
  Finished beside the card and no turn-end check. So is Codex's completed one with its error right behind it; one with nothing
  behind it yet is read once more after `SURE_MS`. If it fails, or says nothing for `COMPACT_MAX_MS` (15 min), nothing
  is sent, a `/compact` still in the queue is dropped with the messages, and the card says so: start a new agent, or
  Compact again. A `/compact` that had already left and works after that still brings its messages (kept in memory
  only). A message that fails again for another reason keeps that error's card, and the ones behind it wait until a
  turn works. A provider whose command list has no `compact` gets that advice and no button. On a card
  that only advises a new agent no button is green (`adviceOnly`): Follow-up can't start one.
  - **Smart Session does it by itself** when its `compactions.json` says so for that provider (`handlesFull`,
    `handlesFullFor`): no card and no hold in Needs you, the row says "Compacting…" under Working, between
    turns too, and Smart Session resends. Its record (`origin: "full"`) must come within `SMART_GRACE_MS`; without one, or with a failed
    one, the card comes. Smart Session asks `follow.full-conversation` whether there is a card and which `/compact`
    was Follow-up's, so only one of them speaks and only one resends.
  - A subagent's full conversation stays an ordinary error on its parent's card: compacting the parent wouldn't help.
- **The same error after Retry** (`sameError`: request ids and counts aside): the card says it failed again, offers Copy
  error first and Retry anyway second. A turn that completed in between starts over.
- **A refused message is told** (`a-refused-message-is-told`): when a turn fails before it did anything, each agent
  whose message it refused gets one "Follow-up notice: …" with the reason and whether it is sent again, once ever per
  message. Never for a usage limit (the message waits with the turn), a prompt another one replaced, or an archived sender.
- **The brief counts and lists what Needs you lists** (invariant 311, `the-brief-counts-and-lists-what-needs-you-lists`):
  the one Needs-you count takes the Home-level rows (`raisedLeads`: other plugins' asks, then issues nobody's on), so
  it is never zero while Needs you lists one; the Assistant panel never says "Nothing needs you", and its Catch up says
  the deck's number.
- **One ask reads the same everywhere** (invariant 249, `one-ask-reads-the-same-everywhere`): every Home-level
  Needs-you number reads `useHomeCounts` (Display's filters applied); a running agent never hides its workspace's ask
  (an approved PR reads Merge with "· 1 running"); a finish after Ask again reads that the Done check is out
  (`finishLine`); a row keeps the "#N" in the agent's own words (`rowLine`); a fresh install's backlog (invariant 203)
  is one line, "N repairs waiting for your OK", that counts once and opens to its workspaces, each with its own Send.
- **Running beside an ask** (invariant `running-and-needs-you-are-separate`): the group says what a row needs, never
  whether its agents run. `runningIn` counts each workspace's running root agents and every row carries the count
  (`running`); a Needs-you row draws it after its line ("· 2 running", Working's spinner), and the workspace's other
  root agents' Working rows fold into it, so it shows once. The brief's "Nothing needs you. N running." counts every
  workspace with a running agent (`HomeModel.running`); group counts stay their own rows.
- **A row's age** (`one-age-per-ask`): a row headlined by a question is as old as the question (`askedAt`), so Home,
  the sidebar, Catch up's meta line and the card's "Asked 39m ago" agree; `age` and `ago` count the same floored
  minutes. Question titles start with a capital (`questionTitle`), and a narrow card (a phone, under `NARROW_ASK_PX`)
  puts the age on a meta line under the title.
- **Sending** (Q51, `shared/sending.ts`; it replaced "Follow-up is fixing"): a message out with the agent (send glyph)
  or queued to go out on its own (clock glyph), never Running's spinner. `sendingOf` gives each row its line (count,
  then when and why, never the workspace's or agent's title), and Send now only where the server would take the
  developer's Send and the send doesn't wait on them; a send that waits on the developer is a Needs-you item only
  (invariant `sending-never-waits-on-you`), said once: "Send · This agent hasn't been in use lately, so it waits for you" (in use: the developer's message or the agent's own work, invariant 1), or with
  Auto off "Send · 2 tasks ready · auto-send is off here", never the row's title. Wherever that item shows, so does
  its Send (invariant 317, `a-send-that-waits-on-you-has-its-send`): `sendAsk` picks it, a row offers it as a Send
  chip (Home, the sidebar view, phones, the new view's index) and a card or page as `SendButton`
  (`client/send-control.tsx`: NeedsYouList, the new view's page), both through `useSendBatch`. Send now is outlined: filled is only for what waits on the developer.
  A queued message after a send the agent never acknowledged says "no reply to the last message, so they go again";
  a refused send says it tries again shortly. `autoSendHold` is the one machine-wide hold line (the resource
  governor), shown once at the top of Sending and only while it has rows (`HomeModel.hold`), the same words on every
  width, with the memory % only when the reading is current; while it shows, the memory meter keeps its reading and
  drops "· paused". On phones the status strip has its row to itself (the version is a caption at the end of the list). Agents read the same rows: `sending` on
  `workspace_status`, `inbox_list` (on the main agent's row) and `workstreams`; their Send now is `send_repairs`.
- **One-click chips on Needs-you rows** (#397, `shared/row-chips.ts`, `client/row-chips.tsx`, invariant 200
  `needs-you-chips-read-before-you-pick`): one line under a Needs-you row answers its headline ask. A question's
  lettered options (the recommended one with a stronger disc and border and the card's thumb glyph, never coloured), then **Read**,
  which always ends the line; an action card's Done; Sign off on a finished, merged or closed row; Open #N on a review
  row; Send on a send that waits on you (invariant 317), held 6 s with Undo like a pick. Read opens the question card itself (`QuestionBody`: the whole text, unless it only says its title again (invariant 1160), context, links, task line, every option with
  its consequence, Something else, Add note, Send), never a copy: on desktop Home in the row's peek (`PeekHost`, the same
  one an agent row's turn uses; a question row peeks its question after a 350 ms rest or on focus, and Read pins it), on
  a phone and in the sidebar view as a sheet. One peek at a time, Esc closes it and focus goes back to the row. The card
  reads the list's own copy of the question (the list carries open questions whole), so opening it reads nothing. Options
  that don't fit the row (each shown one keeps 24 readable characters; Read's width is reserved first) are counted on
  Read ("Read all 5"). A pick, Done or Sign off is held on the client for a 6 s Undo window (`runUndoable`) and
  sent only when it ends, through the card's own path (`follow.answer-question`, `follow.sign-off`); meanwhile the row
  holds its place and reads "Sending A · CSV [Undo]", then "Sent" for 2 s. That row's Undo is the only one, on every
  surface: the window runs without a toast over the list (`inPlace`; Ctrl+Z still finds it). In the new workspace view
  (Display › New workspace overview) each index Needs-you question row carries the same line (`needChips` in
  `shared/view-r.ts`, on `needsEntries`' rows, so the count stays one), and its Read opens the row in the reader. A line
  draws nothing until it is measured, then its chips once; a line drawn later starts at the last measured width. Cost
  (Home, 20 question rows): `tests/home-cost.test.ts`.
- **Search, sort and colour:**
  - `shared/search.ts`: the client-side omnibox index. `rowHit` turns a hit into what the list Row shows (in-place
    highlights, or line 2 as "<Field> · excerpt" for a field the row hides); search results are that Row
    (`search-row-is-the-list-row`). `homeSearchResults` is the one result list: Home's search and the sidebar view's
    "Filter workspaces" both draw it, so one query shows the same rows in the same order on both, one flat list with
    archived hits last (the sidebar leaves out only the Ask row). It orders by one rank
    (`byRank`, invariant `one-ranking-for-every-workspace-search`): a title match first (a whole word or word start
    above a match inside a word), then linked items, branch and PR, then the rest of the row. A tie breaks by score.
  - `shared/sort.ts`: Priority, Recent, Oldest waiting, Name. Sorting applies within each group or project. The
    chosen order is the Display setting `home_sort` (`shared/display.ts`) for Home and `sidebar_sort` for the sidebar
    view, each on every device; `homeSortSync` reads both, and the first client to load moves its old per-device choice
    there once. The sidebar re-sorts the shared model (`resortHome`, `shared/home.ts`), never builds its own.
  - **Important leads Needs you** (invariant 319, `important-leads-needs-you`). The row menu's **Mark important** /
    **Not important** (or an agent's confirmed `mark_important`) sets `Workspace.important` (`{ at, by }`, on any
    workspace record that isn't archived, followed or not; `follow.control` `important`). In Needs you the Priority
    sort (the default) puts blocking asks first (tier 0: a permission, an error, a pause, a decision), then the rows
    of Important workspaces, then the ranker's score, then urgency; Recent, Oldest waiting and Name put Important rows
    first and keep their own order for the rest; outside Needs you the mark changes nothing. One comparator decides
    it (`compareFor`, `shared/sort.ts`: `byPriority`, `importantFirst`), so Home, the sidebar
    view's own sort and Catch up's deck (dealt in Home's order) agree. The row wears a quiet star after its title
    (`IMPORTANT_STAR`, muted, at the meta size, in every layout: Home, the sidebar view, Catch up's card meta) and its label says "Important"; the workspace view's head wears the same
    star. Marking moves no activity (`updatedAt`), so Recent doesn't reorder on it. A Transfer move carries the mark; a
    copy doesn't. It is Follow-up's own mark, apart from Paseo's pin (Pinned).
  - `shared/home-arrange.ts`: the Display field `home_view` and `arrangeHome`, which lays Home's model out for Home
    and the sidebar view: Focus (below) and the background filter, Paseo's pins lifted into Pinned (newest pin
    first; a pinned Needs-you row keeps its mark and still counts in Needs you), then Grouping by status (the groups
    above), by project (in order of each project's first row) or none.
  - `shared/attention.ts`: one colour language for the stack bar, rail nodes and overview bars.
- **Client:** `client/home.tsx`, `client/home-list.tsx`, `client/home-chrome.tsx`, `client/home-view.ts`,
  `client/home-data.ts` ([client.md](client.md)).
- **The Assistant** is pinned on Home. Its own inbox row (`overseer`) stays out of every count
  ([ai-roles.md](ai-roles.md)). Its open decision or action, flagged and not snoozed, is what its pinned row shows as
  "Asks you" on Home, the sidebar view and phones (`overseerAsk`), and the panel draws the same card
  (`overseerCard`): one list of asking kinds, `OVERSEER_ASK_KINDS` in `shared/overseer.ts`.
- **Priority sort** reads `follow.priorities` ([ai-roles.md](ai-roles.md)).

## Filters

Display's **Project**, **Host** and **Labels** are filters, each named and carried to every count
(`shared/filters.ts`). They are saved in `home_view.projects`, `home_view.hosts` and `home_view.labels` (host-scoped,
so the phone follows the desk), and nothing else filters: Display → Project, Host or Labels (All first, then each
choice; picks combine), the row menu's "Show only <project>" (`ROW_ACTIONS.only`, hidden when that already is the
filter) and `set_display` all write those lists.

- **Host** (`a-host-filter-narrows-every-list`, invariant 414): with two hosts or more (the merged lists, invariant
  356) Display shows a Host row listing them by their label in the app; with one host there is no Host row. A host is
  saved by that label, like a project by its display name. The test reads every row's `hostName` (`client/fleet.ts`
  sets it on each host's rows, the main host's too, while `host`, the label a row shows, stays the other hosts' only,
  invariant 364). Where the host isn't known (one host drawn, or a host's own tools, which list only that host's
  workspaces: `inbox_list`, `catch_up_deck`) the host part doesn't narrow (unknown keeps, invariant 7), so a host
  filter saved while two hosts were drawn hides nothing with one.
- **One test** (`filter-is-one-test`, invariant 354): `filterKeeps(view, { project, labels, hostName })`.
  `arrangeHome` keeps a row by it, the server's `catch_up_deck`, `inbox_list` and `daily_brief` ask it, and
  Follow-up's own Needs-you notifications, when they come, call it with the row's workspace and the saved `home_view`
  and send only when it says yes. Outside the filters nothing pings; the row still enters Needs you and counts in
  "elsewhere", and Clear sends nothing late.
- **Nothing hidden silently** (`filter-hides-nothing-silently`, invariant 353): `ArrangedHome.outsideFilter` counts the
  Needs-you lines the filters hid (Show background's rows aren't the filters'). Kept Needs you plus elsewhere is every
  Needs-you row Display shows. The line above Home's and the sidebar view's lists (`FilterLine`, from `narrowParts`)
  names each filter: "Project: app · Host: laptop · 2 need you elsewhere · Clear".
- **What follows them:** the lists, pins (a pin outside the filters is hidden with its row), the status strip and
  badges, Follow-up's sidebar item badge (`useHomeCounts`), Catch up's count, deck and its end ("Project: app. 2 more
  need you elsewhere."), Needs you's and Working's counts (`filteredModel`), "Sign off & next" on Home and from ⌘K or
  `/ok next` (`nextAfter`'s `keep`), and Done while you were away (`filteredWorkspaces`). Unchanged: the pill,
  Auto-send, the Morning brief's Since block and Compass, Paseo's own sidebar and notifications.
- **Peek:** a tap on "N need you elsewhere" shows everything on that screen ("Showing everything · Filter again"). It
  is that screen's own state (`useArranged(…, peek)` arranges an unfiltered copy); the saved filters, the badge, the
  phone and every other surface keep them, so it needs no tool.
- **Active shares the line:** Display → Active (per surface, invariant 294) follows the filters on the line
  ("Project: app · Active in the last week · 3 hidden"). It never hides Needs you, so the line keeps one "elsewhere"
  count, the filters'. With a filter on, the one action is Clear (the filters clear; Active stays, it is a preference
  like Sort); with only Active on, the line is the quiet one with Show all. A peek keeps the surface's Active window
  ("Filters paused · Active in the last week"). A later filter adds a part to `narrowParts` the same way.
- **Agents:** `set_display` sets, changes and clears them; `display_settings` reads them; `inbox_list` and
  `catch_up_deck` return `filter` (`hosts`, `projects`, `labels`, `name`) and `outsideFilter` (rows outside carry
  `outsideFilter: true`). The Assistant still sees every workspace; its digest opens with "Display filter: Project:
  app." and its prompt says to answer about others only when asked.

## Catch up

Catch up deals Needs you one card at a time: act, next, act, next. Design and the maintainer's picks:
[design/catch-up.md](design/catch-up.md).

- **The deck** (`deckCards`, `shared/catch-up.ts`): one card per ask, in Home's Needs-you order (the tiers, then
  `home_sort`). Inside a workstream: a pending permission, each open question, every other Needs-you item, then the
  agent's own brief ask when nothing above speaks for it; a finished turn with nothing to decide is one card. Cards of
  one workstream sit together, so its context is read once. The client deals it from Home's model (no read of its
  own); `catch_up_deck` deals the same deck for an agent.
- **The session** (`Session`, `startSession`, `settle`, `park`, `sync`, `nextPos`): pure, so the screen and the tests
  agree. A card that leaves Needs you elsewhere is `gone`, never pulled from under the developer; a new one joins at
  the end; Skip moves a card behind the rest (a second pass picks it up); done cards stay so Back can show them.
- **Skip** (view-only, no server state; `VIEW_PARITY`): the card's Skip names what it skips ("Skip question",
  "Skip permission", "Skip merge", else "Skip card"), and its tooltip and accessible name say it comes back after the
  rest. There is no Skip workspace: the deck deals one card per Needs-you row, so a workspace's group holds one card
  and skipping it is Skip (2.7.1 removed the button, ⇧J and the drag's workspace wording).
- **The phone drag**: the card follows the finger (translateX only), and the peek underneath says what the release does
  ("Skip question", "Skip card" and so on, or "Back") and names the card it lands on. A drag
  held halfway stays there. The direction locks in the first 8 px (`swipeLock`), so a vertical scroll stays
  a scroll; on release, past 35 % of the width or a fling (`swipeOutcome`), left skips the card (`applySwipe`, the
  same `settle(…, "skipped")` as Skip and J) and right goes Back, otherwise it springs back. Reduced motion: no follow, just the move. Paseo's plugin UI
  has no gesture primitive, so it is React Native's PanResponder and Animated (native driver off the web).
- **Keys** (desktop web): every move has one, from the one list `CATCH_UP_KEYS` (`shared/catch-up.ts`) that the
  handler (`catchUpKey`), the hint line and the S sheet read. A–H pick, W writes your own answer, ⌘↵ sends, J/→ skip the card,
  K/← back, M opens More context (1–4 pick an ask, ⌘↵ asks the agent), N adds a note, L Later,
  O Open chat, R goes to the queue (↑/↓ move, Enter opens, R again returns), V dictates (when Paseo has dictation),
  S shows the keys, X leaves. The sheet lists only keys that act (`every-catch-up-key-acts`, invariant 308). None is a combo
  Paseo binds (`PASEO_BOUND`): Paseo keeps ? (its shortcuts) and Esc (interrupt agent), so the sheet is S and leaving
  is X. Home's own keys are off while Catch up shows (`tests/catch-up-keys.test.ts`). The keys have one owner
  (`every-catch-up-key-works-wherever-focus-is`): a window capture-phase listener that acts when focus is inside the
  screen or on nothing while it is on screen, finds its controls inside its own root, and stops a key it acts on. Buttons name their key in their
  tooltip.
- **Dictation** (invariant `dictated-text-lands-in-the-field`): on a Paseo whose plugin client exports
  `usePaseoDictation` (proposed upstream; Paseo 0.16 has none), the answer field (Something else, a free answer, Add
  note) has a mic in its bottom-right corner (`DictationField`, `client/dictation.tsx`; states in `micView`, `shared/dictation.ts`).
  Tap to start, tap to stop; the words go into the field's own words at the caret (`insertDictated`), editable, and
  only Send sends. Unavailable (host offline, no speech-to-text) shows a muted mic that says why in one line when
  pressed; a failed start says why under the field. V presses the mic (Something else opens first when no field is
  open) and leaves focus on it, so V again stops. Without the hook there is no mic, no key in the S sheet and no space.
  `DictationField` wraps any field, so Home and the panel can take it later. Guarded by `tests/catch-up-dictation.test.ts`.
- **The move bar** (invariant `a-move-bar-action-opens-in-view`, `MOVE_OPENS`): every move opens its result in view.
  More context and Later open as a sheet above the phone's bar and as a popover on their desktop button, with focus
  on their first choice; Add a note focuses its field; Open chat leaves for the chat; R focuses the card's row in the
  queue. Once a question card has an answer to send, Send to agent joins the bar (on a phone it reads Send, and Skip
  shrinks to an icon), running the question's own Send. Other cards keep their one action in the card:
  a permission is two choices (Allow or Deny), a merge belongs next to what it merges, a brief can hold several
  questions, and a finished turn's Sign off is already beside its one line.
- **More context** (invariant `context-never-blocks-the-deck`): the developer asks the card's workspace main agent (a
  queued message, invariant 36; asking may wake it, because the developer asked). There is one Ask and no choice of
  who: the main agent is the only role with `context_reply`, so only it can answer on the card
  (`an-ask-goes-only-to-an-agent-that-can-answer-it`, `contextRecipient`); a contributor's or recovery agent's card
  asks the main agent too, and a workspace Follow-up doesn't track is refused with a way to its chat. `ask_context`
  still accepts `target` and ignores it. 2.2.0-beta.3 could ask the Assistant, which can't reply on a card: such an ask
  still open settles as `chat` on load, with Open Assistant on the card. "I don't get it" is the first suggestion. The ask is recorded (`server/context-requests.ts`,
  `context.json`) and answered at once; the deck moves on to the next workstream, and every card of the asked one
  waits. When the answer arrives (`context_reply`), or the agent ends a turn without it (`chat`: read its chat), or
  the ask fails, the workstream comes back as the very next card, right after the one on screen and never in its
  place, with the answer on the card. The answer reaches the client on `follow.home-feed` (`context`), so nothing
  polls. A finished deck still counts the cards waiting for context, and Back reaches a waiting card at any time,
  which the card and the More context panel say.
- **What was sent** (invariant 954, `catch-up-says-what-it-sent`): a card that isn't a question has a note box ("Tell the
  agent something"). The note goes straight to the card's own agent, the one that owns the item, never through the
  Assistant (`follow.catch-up-note`, `noteRecipient`): recorded in `context.json` (`notes`), then sent
  through the message queue (invariant 36), whose settle marks it sent. The card's footer (beside the moves on desktop,
  above the bar on phones) and the More context panel's top say the newest thing sent about the card, a note or a More
  context ask, in the queue's words: "Queued", "Sent · 09:41", "Failed" (`sentOnCard`, `sentWords`, `SentMarkLine`);
  the panel adds a note's first words. Notes ride the home feed beside the asks (`notes`), so nothing polls, and
  `catch_up_deck` gives each card's `sent`, so an agent reads the same mark. 2026-11-17, the developer: show a "sent
  to the agent" mark in the card's footer and its context panel, and send added context straight to the agent that
  owns the item. Guarded by `tests/catch-up-sent.test.ts`.
- **An ask always ends.** The ask records when its message left (`deliveredAt`, `leftAt` in `shared/queue.ts`), and the
  first turn that had it and finishes without a `context_reply` settles it as `chat`
  (`a-turn-answers-only-what-it-had`). Had it means the chat shows its message with the agent's work after it
  (`workedOn`). Where the ended turn's items don't show the message, `lookBack` (`server/turn-timeline.ts`) reads the chat
  back to it, only while a question is owed and never more than ten pages. A turn that only compacted, was stopped or failed,
  never had the question or can't be read leaves it open, and the next turn that finishes is looked at the same way. One
  the Assistant asked is reported after ten minutes as not answered yet. An agent that is archived, deleted or whose
  conversation is gone fails what it owes at once (`gone`; Paseo tells no delete, so `closeGone` sees it in the next agent
  list). A recovery batch's turn, and one of an agent
  whose workspace isn't followed any more, is read only when a question is owed. After a worker restart, an ask still
  open is re-derived from the queue's record, the cached agent list and the same look at an idle agent's chat (a send
  that failed for good: `failed`), never by waking anyone. The prompt carries who asked (`by`): the developer, or the agent that called
  `ask_context`.

## More context

More context is the same on every surface that answers a question (invariant `more-context-is-the-same-on-every-surface`):
Catch up's card, and everywhere `QuestionBody` draws an open question outside Catch up (the panel's Needs you card,
Home's detail pane, the question dialog, the pill, phones). Outside Catch up it is a quiet "More context" link under the
question's own context, never a new button or key; it opens Catch up's panel (`MorePanel`: "I don't get it" first, then
your own words) in Catch up's sheet (`MoveResult`), all from `client/more-context.tsx`. The ask is the same request
(`follow.context-ask`, what `ask_context` calls), to the same agent (`contextRecipient`). While it is pending the
question says so ("Asked the agent · the answer shows here when it comes"); the answer, "answered in its chat" or a
failure sits on the question (`ContextAnswer`), with "Ask more" to ask again.

One question is one card wherever it is asked from. Catch up keys its cards by workstream (`agent:<id>|Q3`), the other
surfaces by workspace (`questionCardKey`: `ws:<id>|Q3`), and every reader matches through `sameCard` / `contextFor`
(`shared/catch-up.ts`): the worker's one-open-ask-per-card rule, `catch_up_deck`'s `context`, Catch up's card and every
question card. So an ask made from the panel shows in Catch up and on Home, and the other way round. The client reads
the asks from one store, Home's extras (`setContextSource`), which `follow.home-feed` keeps current, so nothing polls.
With two hosts or more, while Home or the sidebar view draws the fleet, that store is the fleet's (`client/context-source.ts`):
every host's questions, and Read, Reply, Make a task, Ask again and More context go to the host that owns the question.

## Your questions

The developer asks an agent something, and the answer is kept where they can find it again: one **Your questions** card
(the panel and Home's detail pane, the same component), Needs you, Catch up and phones. It is the same request as More
context (`server/context-requests.ts`, `shared/your-questions.ts`, `context.json`): a More context ask is a question
about a card (`cardKey`), a free question has `cardKey: null`. Design: `DESIGN.md` of the Your questions evidence.

- **Asking** (`follow.context-ask`, what `ask_context` calls): the card's "Ask the main agent…" field (`via: "field"`, to
  the workspace's main agent), `/ask <question>` in any agent's chat (`via: "slash"`, to *that* agent), More context
  (`via: "more"`, to the card's workspace main agent) and agents (`via: "tool"`). A free question goes only to an agent
  that can answer it (`questionRecipient`): a tracked workspace's main agent or one of its contributors, the roles with
  `context_reply`; never the caller. It is a queued message (invariant 36), human-first since the developer reads it in
  that chat too (`agentQuestionPrompt`): one line, `Your question (ctx-3f9a2b1c) · answer with context_reply:`, then the
  question as typed. How to answer (plain words, short, a question is not a task) is `context_reply`'s description, in
  every session already. Ids are `ctx-` and 8 hex, unique in the file (`newQuestionId`); older long ids keep working,
  and capture matches an id only as a whole word. The chat keeps it as a plain user message, so it starts its own turn (Paseo groups a chat into turns only at real user messages: a plugin card in its place folds into the turn before and, under "Collapse turns", out of sight).
- **Asked in chat** (`via: "chat"`, `note_question`, `follow.note-question`; reverses Q172 B=a, 2026-11-28): a question
  the developer types in a tracked agent's chat lands here too, recorded by the agent itself, the way it calls
  `needs_you`: not a classifier. Before it answers, it calls `note_question {question}` with the developer's own words (filler
  dropped, never paraphrased; a leading "Also," or similar the agent keeps is dropped on save, `plainQuestion`), one call per message; not for commands, rhetorical questions, status pings or a message
  with a `ctx-` id. The tool text says when, plus one line in the workspace text (`workspaceParagraphs`, main and
  contributor, every provider), ≈194 tokens a session (tool 151, line 43; `tests/tool-budget.test.ts`). Main agents
  and contributors list it; untracked roots and recovery sessions have no board and don't. The row is delivered at
  once (it is in that chat) and owed by the caller, so the turn's end settles it. No doubles (`ContextRequests.note`):
  a question delivered to the agent and still asking in the same words, or of four words or more inside a longer one (`/ask`, the field, More context) is returned instead
  (`already: true`), and a second call in the turn returns the first, with sharper words if given. The chat shows one
  quiet moment row, "Added to Your questions" (`TOOL_PRESENTATION`, the recorded words on expand); a refusal stays
  Paseo's failed tool call. The card reads "Asking · in chat · just now", then "Answered · in chat · just now"
  (`askingLine`, `answerMeta`), and offers **Remove** instead of Withdraw: it takes the row off the board and never
  stops the turn. The answer: `note_question`'s reply tells the agent to send `context_reply` with just the answer before
  the turn ends (`noteQuestionNext`, ≈45 tokens a question and none a session; with that rule only in the tool text,
  the harness kept a status report around the answer in 3/3 mixed turns, and once a closer pointing back at it); else
  turn-end capture anchors on the developer's message before
  the `note_question` call (`capturedChatAnswer`; the turn's last developer message when the call isn't in the items).
  An answer that lands while that agent's chat is on screen counts as read at once (`landedOnScreen`,
  `client/chat-seen.tsx`, `question-action` `seen`, the client's alone): the client saw the row asking and now sees it
  answered while that chat is Paseo's focused one (the `{ focused: true }` composer is the same object as that agent's)
  and the window is visible. The watcher rides the workspace header's Follow-up icon, on screen whenever that
  workspace's chats are. On Paseo 0.15 (no composers) the client can't tell, and so can't an answer that landed while
  the app was closed. Otherwise an unread chat answer clears when the developer writes in that chat again: a later turn
  end whose items hold a developer message (`developerWrote`; Follow-up's own messages don't count) reads answers
  settled before the previous turn end (memory only; after a restart the next turn starts the count). On the card a
  chat answer shows its first 3 lines (`ANSWER_LINES`, `clampsAnswer`) and Read all opens the rest in place, Show less
  folds it; the link shows only when the text is clipped (measured, not guessed). No backstop guesses unrecorded
  questions (the harness measures recall, docs/testing.md).
- **The answer, reliably** (`your-question-always-gets-its-answer`): `context_reply {requestId, text}` first (≤4000
  chars, a corrected reply wins, and one with another text than what the question had settled with is unread again: "Answered ·
  corrected", `late`). Else **turn-end capture**: the end of the first turn that had it (`server/turn-answer.ts`: it began with
  the question, or made a tool call after the question joined it; a report that was already being written doesn't count) takes the agent's final
  message after the question's own message in that turn (`capturedAnswer`; `questionAt` finds it, an agent's question too): its last assistant message, joined with
  the Codex pieces right before it (Codex sends one reply as several messages, each after the first led by a `---`
  line Paseo adds), each without that line (`finalMessage`); a chat question's capture does the same, from the items the worker already
  read for the turn end (`a-turn-s-timeline-is-read-once`; `agent.turn_ended` on every provider, no hook), and marks it
  "from its chat". When the agent worked on it and said nothing it is "answered in its chat" with Open chat. A send that
  fails for good fails the question (Ask again); Withdraw while asking settles it as withdrawn and drops a message
  still queued.
- **After the answer** (`follow.question-action`, `question_action`): Done (read; stays in history), Reply (a follow-up
  in the same thread, `parentId`, to the same agent), Make a task (an obligation through `update_obligation`'s path,
  owned by the agent that answered, the Q&A as its `note`), Withdraw. Each records `by`; an agent's act never marks
  the answer read for the developer (`readAt` is the developer's only), and the agent a question was asked of can't
  act on it (it answers with `context_reply`).
- **Where the answer is** (invariant 259, `an-answer-is-never-hidden`): one settled rule (`questionSettled`): asking,
  or answered and not opened, waits; opened (`seen`) or Done or withdrawn is settled. The chat card shows the answer's
  first line (`answerLine`) and opens the whole answer in place, which reads it. The new workspace view has no Your
  questions card: each unread answer is a Needs-you row there (`needsEntries` `answers`, last, Home's look, counted in
  every Needs-you number), the question with the answer's first line; it opens in the reader with Read · Reply · Make a
  task · Open chat (`AnswerItem`) and is read on open. Everything else folds behind one "Your questions" row (not
  counted) that opens the whole card (ask field, asking, history) in the reader.
- **Needs you** (Q172 C=a): an unread answer (`unreadAnswer`: answered, from its chat, or failed, not yet read) puts
  its workspace's row in Needs you at the lowest tier (`ANSWER_TIER`, below finished turns) as "Answer · <question>",
  unless the row already needs the developer for something louder; Catch up deals it as an `answer` card, last in its
  workstream; one that turns up mid-session joins its workstream too (`sync`), so the rail keeps one group each. A question still asking is the row's line ("Asking · …") and never Needs you. Home builds both from the
  home feed's `context` (`buildHome` `questions`), so nothing polls.
- **Kept** (Q172 E=a): 30 days, at most 200 per workspace (`pruneContext`). History (in the card on desktop, a sheet on
  a phone) searches questions and answers (`questionHistory`), All / Open / Tasks, newest first.
- **The client** (`client/your-questions.tsx`): `YourQuestionsCard` under Needs you in the panel (`WorkspaceView`) and
  Home's detail pane; it reads the one store of questions (`useContextStore`, Home's extras kept by the home feed;
  no polling) and acts through `extras.questionAction` (`follow.question-action`). Its fields (the ask, Reply) are
  `DictationField` inside `ImageField`, marked `PRIMARY_FORM`; Add image and the ask's Send are icons inside the field,
  left of the mic, as the reply boxes draw theirs (`attach="inline"`), and where answers land (`ASK_HINT`) is the hint behind the ? beside the card's title
  (`client/hint.tsx`), never a line under the field. Only what the server takes is offered: no Done while
  asking (Withdraw), no Make a task without an answer, Ask again for a failed ask. An asking row reads "queued Nm ago"
  or "sent Nm ago" (`deliveredAt`), plus "· the agent is mid-turn" while Paseo's directory has the workspace running
  (`useWorkspaceRunning` over the store Home and the panel already keep; no read of its own). Where the pane docks a
  reply field (Home on a phone), the ask field is one "Ask the main agent…" row until tapped (`foldAsk`), so the pane
  shows one text field. Read · Reply · Make a task · ⋯ stay on one row: "Task" on a narrow row, and Reply and Task
  (and Done) drop their icons below ~340 pt (a phone's panel). Catch up's `answer` card draws
  `AnswerView` and `AnswerActions` (D Done, W Reply, T Make a task, O Open chat, J Skip: `CATCH_UP_KEYS` `when:
  "answer"`); on a phone they are the thumb bar. `/ask` is an agent slash command (`index.client.tsx`).
- **v1 → v2**: `context.json` gained `version: 2`; a v1 file is migrated on load (`migrateContext`): settled asks
  become history rows already read, an open one stays open.

## A draft is not an answer

Invariant 292 (`a-draft-is-not-an-answer`). Copy and Put in chat only move the answer's text (`answerMessage`) into
the clipboard or the agent's message box; they record nothing, so the question stays open on every surface (the
chat's card, Home, the panel, the sidebar, the badge, Catch up, `inbox_list`) until a message carrying it is sent.

- **Sent from the composer.** The developer's message settles the question as the pick it carries (`chatPick`,
  `answeredInChat`, `shared/questions.ts`), at the turn's start (`BriefHost.sentByDeveloper`, from the prompt Paseo
  hands the inbox) and at its end (`turnEnded` reading the tail it already reads, `server/turn-events.ts`), only from a message of the developer's: typed in the app or delivered for them (`isTheirs`). Any other leaves it open for the agent's `record_answer`. A line of
  the message must start with `Follow-up answer Qn (` and still name one answer: a letter alone or with that option's
  own label, "Something else" with words, or a question without options' words. The developer's note and any words
  around the answer are read as sent. Another letter with a different option's label, an unknown letter, or no
  marker leaves it open: the agent records it (`record_answer`, invariant 280). No new reads.
- **While it sits in the box** the chat's question card shows a quiet "In <agent>'s message box, not sent yet" line,
  read live from the composer (`useComposers`); deleting the text takes it away. Nothing is stored.
- **Before 2.7** Copy and Put in chat stored the answer as `copied` or `in-chat`; the one-time repair
  `drop-unsent-answers` drops those (questions and outside answers), so the question asks again.
- **Every surface tells the same story** (`answerStatus`, `shared/questions.ts`): "Answered" only once delivered.
- **Put in chat** (`put-in-chat-never-rewrites-a-draft`, `shared/put-in-chat.ts`): focus the composer at the end of
  the draft, then insert the answer, after a blank line when there's a draft. It never calls `setPrompt`, inserts
  nothing when the exact answer is already there, and falls back to Copy when the composer can't come on screen.

## Alike asks are one row

`alike-asks-are-one-row` (AGENTS.md invariant 320): Needs you counts and lists what the developer has to act on.

- **Alike items fold.** Items of one kind with the same action and target become one row where the first of them
  stood: "Add alice and bob as reviewers on 18 PRs", with **Add to 18 PRs** (each PR's own request, as its row's button
  sends) and **Show the 18 PRs**, which lists each PR as its own row with its own button and x. The rule is one table,
  `GROUPS` in `shared/needs-group.ts`; only reviewers rows that name the same people group today, and the table says
  why each other kind doesn't. A group of one is the plain row again; a dismissed member leaves the group.
- **Waiting on others is one quiet line.** A person item (a review only its reviewer can change, a part only a person
  can move) isn't the developer's to act on now. It leaves Needs you and every count, and the block ends with "3
  waiting on others" (`waitingOnOthers`), which opens to those rows with their Ask for re-review, Open #N and Hand back.
  With nothing else to do, that line stands alone and the workspace isn't in Home's Needs you.
- **One source.** `needsYou` returns the grouped list, so Home, the sidebar view, Catch up (one card per group), the
  panel, the new view, the pill and the phone count the same rows. Dismiss works on `allNeeds` (ungrouped): a group's x
  removes every member, and its Undo brings them all back.
- **Agents.** The group's one action is `add_reviewers` with the PRs as a list (`list_prs needs_reviewers` finds them).

## One request, one item (invariant 1096)

One request reaches the developer as one item, whichever source carries it (`shared/one-ask.ts` `alertCard`,
`shared/attention.ts` `alertsOnCards`, `client/card-alert.tsx`):

- **Another plugin's item about a blocked task's ask is that task's card.** When an item sent through
  `follow.attention-set` names an agent, and exactly one open card of a blocked task that agent asked (or whose task it
  made) names everything the item's title names (the server, the service: "Sign in to Skyhost" names "skyhost"), the two
  are one item. The card keeps its id, Done and age and draws the plugin's own button (`CardAlert` in `QuestionBody`, and
  the row's first button in the Needs-you list); the plugin's row leaves every list and count. Two candidate cards, no
  agent, another agent or a title that names only its action ("Sign in") keep both items: never a guess. When the plugin
  clears its item, the same card stays.
- **A blocked task asked again while its card is open rewords that card** (`syncTaskQuestions`): same id, same age,
  keyed by the task id alone. After an answer, a new ask is a new step and gets its own card.
- **The agent is told the one path.** `update_obligation` with a blocked ask answers with the card it made
  (`taskCardLine`, shared/agent-text.mjs): point at it with `needs_you questions=["Qn"]` (kind `action` points at a Done
  card, kind `decision` at a question). `needs_you` never counts the agent's own next step ("I'll send the sign-in next")
  as a second ask.

## One Needs-you item per ask (invariant 910)

`one-needs-you-item-per-ask` (`shared/one-ask.ts`): every ask is its own item with its own move, on every surface.

- **A card shows only its own fields.** A question card (the panel's block, the new view's reader, Home's pane, the
  pill, Catch up) draws the question: title, options, background, links. A `needs_you` that names it adds nothing to
  it; its ask and context are never drawn there (`needsYouBlock`'s question cards carry no brief). A decision
  `needs_you` writes itself keeps the call's `context` as that question's own background. Only Follow-up's own PR
  brief rides on the Send or reviewers row it folds into (`carriesBriefWords`): it is the same ask as that row.
- **One ask per `needs_you`.** An `ask` that strings several together ("Pick the engine; add the two app scopes",
  "A + B", "A, then B", "1) … 2) …") is refused with the fix (`joinedAsks`, `joinedAskError`): one thing in `ask`, and
  each other thing the developer must do its own task (`update_obligation status=blocked need=action`, a card with
  Done) or an open question. Tasks, not a list of asks in one call: a task already has its card, its Done, its owner
  and its place in Tasks, and the agent tracks it until it's done. `context` beside `questions` is refused
  (`QUESTIONS_CONTEXT_ERROR`); a call the server folds into cards it found itself (a pointer, a task card) drops its
  context and says so in its `note` (`FOLDED_CONTEXT_NOTE`), so nothing is hidden without the agent knowing.
- **A list of asks is a list of rows.** The pill lists the workspace's other asks under its questions as rows with
  their own moves, never as one "Also: A · B" line. A blocker card (a permission, a pause, a failed turn) shows the
  agent's own ask as a separate card under it ("From the agent"), never a paragraph inside it.
- Guarded by `tests/one-needs-you-item-per-ask.test.ts` and `INVARIANTS` (`one-needs-you-item-per-ask`).

## An ask's links reach its card (invariant 1071)

`ask-links-reach-the-card`: every link and picture an agent attaches to an ask shows on the card the developer
answers, on every surface and at phone width.

- **A decision `needs_you` writes carries the call's links.** Its decisions become questions, and a question card shows
  only its own fields, so the call's `links` go onto each question it makes (`questionLinksOf` in
  `server/questions.ts`): a url or path as it is, the first tracked PR as the question's own PR, any other PR as its
  page's link. A decision restated as an open question adds the links that question lacks.
- **Nothing is dropped without the agent knowing.** url or path links beside `questions` alone (card links too) are refused with the
  fix (`QUESTIONS_LINKS_ERROR`: put them on the question with `ask_question` and `replaces`); a call the server folds
  into cards it found itself says its links aren't shown (`FOLDED_LINKS_NOTE`).
- **A picture shows as a picture.** A path link (from `ask_question` or `needs_you`) to an image inside the asking
  agent's workspace becomes a card of that picture (`server/ask-pictures.ts`, the same copy `show_card` makes, id
  `pic-<hash of the path>`), and the question links that card. A card that is one picture draws the picture at the
  column's width, at most 240 px tall (`isPictureCard`, `pictureBox` in `shared/card-view.ts`; `CardLinkRow`), above
  its title row; a tap opens it. A picture outside the workspace stays a path and the tool's reply says why.
- **An open question keeps its picture.** The same path linked again replaces the picture's card, unless an open
  question shows an older picture there: then the new one gets a card of its own.
- Guarded by `tests/ask-links-reach-the-card.test.ts`.

## An ask carries what it points at

`an-ask-carries-what-it-points-at` (invariant 1205): the developer answers in Needs you, on a phone or in Telegram, without the agent's
chat. So an ask whose words point outside it ("the card above", "do these renders look right?", "text in chat", "the
message I wrote") and that links nothing is refused, with the way out in the same reply.

- **Where.** Every way in: `ask_question` and `needs_you` decisions (`askQuestion`), a blocked task's `ask`
  (`updateObligation`, only a new ask an agent writes), and a `needs_you` ask that makes no question (the handler).
  All use `linksFor` in `shared/points-at.ts`, before anything is recorded.
- **The reply** names the words, the exact `links` for the asker's newest card, every card shown now, and what to do
  with a long text (show_card, then link it), a file or a page.
- **`links: []`** says the words mean something else, and the same call goes through. One extra call at most.
- **No refusal at all** when the words name a shown card by its title or id (it is linked for the agent), or when the
  question replaces one that linked something (the links carry over), or when a `needs_you` folds into an open question
  or a task's card, which carries its own (`needsYouLinks`).
- **`card` links work everywhere**: `needs_you` takes them for every kind (an Action's or Review's card draws the same
  row a question's does), and `update_obligation` takes `links` for the ask, which its card shows and keeps in step.
  The Assistant can't link its own cards: they live in its chat only.
- **The card stays while it's asked about.** `show_card remove: true` and an agent's `card_action remove` are refused
  while an open question or the main agent's open ask links the card, a `needs_you` of the turn still running included
  (one rule for both, `cardHeld`). The developer can remove any card.
- **Telegram** sends a linked card's pictures; a card without pictures is named ("In Paseo: ..."). **Slack** sends no
  pictures, so there every linked card is named.
- **"Below" counts too** when it names a thing: "(links below)", "the PRs I listed below", "paste this below". Comparing
  or placing ("below 50 ms", "below the fold") doesn't, and neither does a text that goes on under the words.
- **False alarms.** Some words count only where the workspace shows a card ("on this card"). The rule runs over every
  ask in our tests and scenes (`tests/ask-carries-what-it-points-at.test.ts`), which prints its hit rate.

### An ask shows the links Follow-up has

`an-ask-shows-its-links` (invariant 1218): a PR or an issue an ask names is a link when Follow-up already holds which one
it is, whatever the agent linked. No GitHub read is made for it.

- **What a name can be** (`refsNamed`, `shared/change-refs.ts`): "#83", "acme-sandbox #83", "acme/acme-sandbox#83". A
  list says its repository once ("acme-sandbox #83, #84"), and a number the text already placed keeps its meaning.
- **Where the links come from** (`askLinksFor`, `shared/ask-links.ts`): the URLs in the task's evidence and note, its
  `afterPrs`, the workspace's PRs, and, only for a number none of those has, what the workspace's other tasks link.
- **Never a guess.** A number that fits two repositories links nowhere in the text; each one it could be stands under the ask.
- **Chips.** A link the text doesn't name is a chip with its repository's name (`ChangeChips`, `client/ask-refs.tsx`). A
  tracked PR that merged or closed is history and gets none. A link the text names has no chip, unless the text says links are below: then every one stands there, a tracked PR's too.
- **When.** A blocked task's card reads them on every `syncTaskQuestions`, which the store runs on load, so a task stored
  before this has them too. The task's own `links` stay what its agent gave; new evidence on the same ask keeps the old
  one's links. A question and a `needs_you` ask get them when asked.
- **"Links below" is then true**, so it isn't refused. With one of the named PRs nowhere, it is, and the reply names the
  missing ones and the `links` to pass.
- **Every surface**: `AskRefs` gives each question and brief its links, so the panel, the chat card, Home, Catch up and a
  phone draw the same ones; Telegram and Slack write them as links, the rest under the question.
- Guarded by `tests/ask-shows-its-links.test.ts`.

### A text the developer sends or pastes

`an-ask-carries-its-text` (invariant 1213): `needs_you`, `ask_question` and a blocked task's `update_obligation` take `text`, a message or
note the developer sends or pastes themselves (`shared/ask-text.ts`).

- **Kept whole.** Line breaks and indents stay; only blank lines around it go. Over 3,000 characters it is refused, with
  the way out: put it on a card and link the card. It is never cut.
- **One block.** `CopyText` (`client/copy-text.tsx`), drawn by `BriefBody` and `QuestionBody` where an ask's command goes,
  while the ask is open. A long text folds after 12 lines behind Show more; Copy text always takes all of it.
- **It satisfies the rule above** where the words can mean it: "send Dana the note below" with a `text` points at nothing
  missing. A card the ask names is still linked, and "do these renders look right?" is still refused.
- **It follows its task.** A status write keeps it, a new `text` replaces it, `""` clears it, and it leaves with the ask.
  Clearing one the ask points at, with nothing else there, is refused. A task another question already covers is told its
  text isn't on that question.
- **Done counts for the text shown.** An answer carries the text its surface drew (`askedText`), so one replaced since is
  refused and the card shows the new one.
- **Another text is a changed question.** The same question asked again with a different `text` replaces the open one
  (`ask_question` and `needs_you` alike), so the card, Telegram and Slack all get the new one; what the repeat leaves out
  (background, links, PR, task) stays. No `text` given leaves the card, or a replacement's text, as it was.
- **One decision.** `needs_you` with two decisions refuses it and points to `ask_question`: it belongs on one card.
- **On Telegram and Slack** it goes as its own message right before the question, so copying it takes nothing else
  ([channels](channels.md)). If it can't go, the question says it is in Paseo.
- Follow-up sends none of these: it has no address for them. A send it holds for approval has its own Send (invariant 317).
- Guarded by `tests/ask-carries-its-text.test.ts`.

## One Needs you block per surface

`an-open-question-renders-once-per-surface`: the panel and Home's detail pane each draw one "Needs you · N" block
(`NeedsYouBlock` in `client/needs-you.tsx`, laid out by `needsYouBlock` in `shared/needs-block.ts`), never a brief
card beside a question list.

- **A done brief is never an ask** (`a-done-brief-is-never-an-ask`). The panel and Home pick the brief they draw with
  `briefAsks` (`shared/brief.ts`): a flagged row and a stated ask, never kind `done` ("Nothing needed"). A done brief
  on a row flagged for something else (a merged PR) leaves the block to that reason, and the flag's headline
  (`flagHeadline`: pill, sidebar row, Home row) reads it too (`doneBriefViolations` in `shared/status-invariants.ts`).
- **A word's age is its event's time** (invariant 337, `a-word-s-age-is-its-event-s`). The pill's age and an update
  row's time are the time of the reason the word names (`flagAt`), so "Finished 5m" never sits under a card that says
  "Finished · now". Needs you's waiting order still reads `needs.since`.
- **A brief without an ask never sits beside Needs you** (`a-brief-without-an-ask-never-sits-beside-needs-you`).
  A turn that stated nothing (source none) or "Nothing needed" is drawn only while nothing in Needs you speaks for the row (`briefCardShown`,
  `shared/brief.ts`); beside a question or an answer waiting to be sent it would say there's nothing to do.
  The flag's headline (`flagHeadline`: Home row, sidebar row, pill) follows the same rule: such a brief supplies the
  line only where its card would draw and only for the finish it came with. Beside drawn items the top item is the
  line; for another flag the flag's own fact is (a merged PR's title), never "Merged" over the agent's last line.
- **An update says what the agent said.** A finish whose turn stated nothing reads the agent's own last line (the
  finish flag's detail) on its row, the sidebar, the pill and the new view's Updates ("Finished · Rebasing #7311 onto
  main."), else "See its last message" (`NO_ASK_LINE`); the chat's card under the reply reads "It didn't say what it
  needs from you. Its last message is right above." (`FALLBACK_ASK`, `shared/brief.ts`). Never Follow-up's own term
  ("No ask stated" until 2.7.3: the renders of a repair's reply showed "No ask stated · finished" with a Read chip).
  Guarded by `tests/update-row-says-what-it-said.test.ts`.
- **The newest brief decides** (`newest-brief-decides`). An agent's needs_you kind=done is its newest word: it
  resolves an older finish flag whose brief asked nothing (source none) and replaces that brief
  (`resolveStaleFinish` in `shared/inbox.ts`, the quiet guard in `server/inbox.ts` `creator`). Only an ask the
  developer hasn't answered (`briefAsks`: a decision, action or review) outlives a later done (F7). Before this, an
  agent nobody messages kept its stale "No ask stated" flag for hours (2026-11-13). `rowViolations` checks it.
- **A compaction is not a finish** (`a-compaction-is-not-a-finish`, AGENTS.md invariant 130). A turn that only
  compacted (`compactionOnly`, `server/inbox-classifier.ts`: a compaction item and no reply, reasoning, tool call, to-do
  list or error; a message that came in meanwhile isn't the agent's work, `isDelivered`) ends without a turn_end event or a brief step (`Inbox.turnEnded`), and on a provider without hooks
  without a turn-end check (`TurnEnd.turnEnded`, `server/turn-end.ts`); a developer's `/compact` starts the turn as
  automation, so it answers nothing (`isCompactCommand`, `shared/status.ts`). The open brief and its flag stay as they
  were. An earlier failed `/compact`'s words, repeated behind one that worked (`earlierCompactWords`), aren't a reply.
  An empty turn read, or a turn whose only content is a plugin's or Follow-up's message, is still handled as
  before: nothing there proves the agent did no work.
- **One reviewers ask per PR** (`one-reviewers-ask-per-pr`). The "has no reviewers" row names whom Follow-up
  suggests (`suggestedReviewers`: the repository's or default reviewers minus the author) in the brief's own words,
  "Add reviewers to #240: Ravi" (`reviewersAsk` in `shared/reviewers.ts`). Follow-up's reviewers brief folds into that
  row (`needsYouBlock`), so the PR asks once and counts 1; a reviewers brief for a PR without a row keeps its card
  (`reviewersBriefViolations` in `shared/status-invariants.ts`, `tests/fold-reviewers.test.ts`).
- **Asks first.** The agent's open brief that points at open questions (`questionIds`) becomes the first of those
  questions' cards: the question's title with its number muted after it (invariant 274) and asked age, the brief's context, the options with Send, and
  what the agent does meanwhile as the footer. A brief that points at no open question keeps its own card, drawn bare
  as the block's first section (unless every question it points at is settled: it is resolving).
  A `needs_you` that reports a blocked task points at that task's card even when the agent didn't name it: cards it
  names or restates, with a lower bar for a card made during the turn (`taskCardsFor`, `one-ask-one-item`), so the
  brief and the task never both ask. A card it doesn't name or restate never hides the brief's ask: both show.
- **Every other open question** gets the same card. The first is open, the rest are headers that open in place.
- **Rows** follow: every other decision (send, merge, retry, a check), never a question.
- **One answer path.** A question card, the pill, the question dialog and the chat's brief card all answer a stored
  question through `follow.answer-question`; the brief resolves when its questions settle (`briefQuestionsEvent`).
  Only a decision with no tracked question goes through `follow.brief-action`.
- **One ask, one title** (`one-ask-one-title`): `needs_you` pointing at one open question stores its title as the
  brief's ask (`foldedAsk`), so the Home row, the sidebar row, the pill, the chat card and the panel name it the same
  way; the agent's context stays the card's body. Over several open questions the agent's own ask stays the title
  ("Two calls on the invoice export"); the first question's title would repeat as the card's item 1.
- **A pointer ask is its question** (`a-pointer-ask-is-its-question`, invariant 302): a `needs_you` ask that only
  points at open questions ("Waiting on your answer to Q30", "Please decide Q4 and Q7") is recorded as
  `questions: [...]` would be (`pointedQuestions`, `shared/questions.ts`, run by `needsYouQuestions`), kind decision.
  Needs you then shows the question itself in the brief's place and time, on every surface, and answering it settles
  the brief. The rule for a mixed ask: only the one-line ask is read, and any word beyond pointing ("Answer Q30, then
  merge #12") keeps the brief's own card as the agent wrote it, with the question as its own item (two asks, two
  counts). Links and context never count. An id that isn't open (answered, withdrawn, dismissed, never stored) stays
  plain text and never folds. A pointer brief stored before the rule folds once on install (`POINTER_FOLD_MIGRATION`,
  `Inbox.foldPointers`, `foldPointerBrief`). Tests: `tests/needs-you-pointer.test.ts`, `tests/brief.test.ts`.
- **Say it once** (`say-it-once`): a flag's headline line (the Home and sidebar row's text, the pill sheet's ask)
  never repeats its word, its pill label or the PR chip. A merged or closed PR's flag carries the PR's title
  (`ReasonEntry.title`, from `prEndEvent`) and reads it, not "#240 merged"; a flag stored before that keeps its line.
  Check, review-thread and conflict flags already say what to fix.
  In the pill sheet, a to-do that only says the headline again (`echoedItems`: the same text, or a reviewers row for
  the headline's PR) drops its title and keeps its controls. The popover says its "N to do" once (`todoLine`): the
  section header over the items when they show, else the meta line; the pill's title (a phone sheet's title) never. `tests/say-it-once.test.ts` covers every reason and the
  sheet.
- **A headline says only what is new** (`a-headline-says-only-what-is-new`, inside `say-it-once`). Not even part of
  the line may repeat its row: `repeatsRow` (`shared/headline.ts`) fails a line that contains the row's word or label
  (case and punctuation ignored, the label's age dropped, a hyphenated word kept whole) or a PR ref the label or chip
  shows. So Add reviewers reads "Suggested: Ravi" (else the PR's title) under "Add reviewers #246", a merge row's line
  is the PR's title, a review flag reads "2 threads to fix", and Home drops the chip's ref from the line (`sayNew`:
  "Merge conflict to fix", not "… on #240" beside a #240 chip). A ref the row doesn't show stays. It covers the lines
  Follow-up writes; a question's or decision's line is the agent's own words and isn't reworded.
- **No stated-nothing line beside an open question:** the chat's fallback card says "Waiting on your answer to Q1".
- **A blocked task names what it waits on** (`blockedLine`, `shared/task-status.ts`): "Blocked · waits for Q1", or the
  evidence's first sentence.
- Home's chips and the composer pill stay pointers. Tests: `tests/question-once.test.ts`.

Tests: `tests/inbox.test.ts`, `tests/brief.test.ts`, `tests/decision-card.test.ts`, `tests/home.test.ts`,
`tests/home-beta2.test.ts`, `tests/attention.test.ts`.

## Every action shows at the click

Every action on a Needs-you ask (Done, an option, Send answers and a partial Send, Not needed on a task, the x) changes
what every surface draws in the click's own call, before its request, and a failed request takes it back with the
reason (invariant 1146, `an-ask-action-shows-at-the-click`, `tests/ask-action-at-click.test.ts`). There is one place each kind of ask
is held, and every surface reads it: an agent's ask is held in the inbox store (`holdAnswered`, the x's patch,
`client/inbox-store.ts`: Home, the sidebar count, Catch up, the pill), a question's answer in
`client/pending-answers.ts` (`withPendingAnswers`), and a removed item in `client/pending-removals.ts`
(`withPendingRemovals`). Done on an agent's Action card with no question behind it is held the moment it is pressed,
not when its Undo window ends and the next read lands (2026-12-21, harness: 13.4 s to leave Needs you before); Undo or
a failed send lets go. A refused x puts the row back as it was. Not needed on a task hides the task's open asks
through the removals store, confirmed on success and dropped on a refusal. `scripts/screenshots.mjs --only
needs-you-timing` measures click to gone for each action (card and sidebar count, in the page, every frame).

## Dismiss

Every Needs-you item has one Dismiss: a small muted x in its card's top-right corner, beside its age
(`client/dismiss.tsx`, invariant `dismissing-anything-in-needs-you-sends-the-agent-nothing`). It means "this no longer
needs me": the item leaves Needs you and every count at once (on the click, before the request: `every-remove-is-instant`,
invariant 202; the item reads dismissed through `withPendingRemovals` until the server's copy shows it, and a refusal
brings it back with the reason), and no agent is sent anything (no message, no turn, no
tokens). The toast says "Removed <what>. The agent wasn't messaged." with Undo for 6 s (only "Removed <what>." for a card that
an agent was told to wait for: it hears that the card is gone, once Undo is over, docs/prs.md#the-shell); Undo puts the item back on the
click the same way, and a refused Undo removes it again with the reason. Home's "Nobody's on it" rows (no workspace)
leave and come back on the click too, through the home store's queue (`withPendingIssues`). On a phone the x is always
there, muted, with a 44 px hit area (a real box: react-native-web ignores hitSlop); on desktop it shows while the pointer is over the card or focus is
inside it (`RevealScope`), and always on the selected card (Catch up's card, Home's detail pane, the new view's reader:
`DismissReveal`). Outside any RevealScope (the question dialog, the pill, a peek) it always shows, since nothing there
would reveal it (`every-dismiss-can-be-seen`).
It takes two clicks in place (`dismiss-takes-two-clicks-in-place`, `armed-dismiss-shows-remove-and-keep`): the first
click, tap, Enter or Space arms the x into two small buttons on the same spot, a quiet "Keep" (the card's ground, a
hairline, body ink; first in reading order) and "Remove" (a danger tint at rest, solid red under the pointer); a
140 ms fade, none under reduced motion. Screen readers hear "Remove, or Keep to cancel" (a polite live region on web,
where react-native-web's `announceForAccessibility` does nothing). Focus moves to Keep, so a second Enter keeps; Tab
reaches Remove. Remove removes; the second click of a double-click on the x lands on Remove and is ignored (DOM
`detail` 2). The pair grows leftward over what sits beside it and takes back its extra width with a negative margin,
so the card never reflows; on phones the x and both buttons are 44 px tall targets with 8 px between them. Keep, a click or tap anywhere
else, Esc (taken, so it doesn't also interrupt the agent; focus goes back to the x), focus leaving the pair, the
pointer leaving its card for 600 ms, or 4 s untouched (paused while the pointer is on the pair or keyboard focus is on it)
disarms it quietly. Only one x is armed at a time, app-wide. Catch up's ⇧D presses the card's x, whatever the card is,
so ⇧D twice removes (the second press clicks Remove). The agent tool `dismiss_item` is unchanged: a planned tool, so its own dry run and confirm are the
second step. One request, `follow.dismiss` (`{ workspaceId, key }` for an
item, `{ agentId }` for an agent's brief, `undo: true` for Undo); agents use `dismiss_item` (planned, audited, never
their own brief, question or workspace; `dismiss_question` stays as the question-only alias).

A dismissed item is pinned to what it is about (`dismissPrint`, `shared/attention.ts`): it stays hidden while that
holds and comes back by itself when it changes, so a real new problem is never hidden. The record is
`Workspace.dismissed` (key, print, title, when, by whom); a question closes as dismissed instead
(`server/questions.ts`), and an agent's brief is signed off as dismissed (`Inbox.dismiss`). Dismiss never drops work
Follow-up holds:

| Kind | What Dismiss does | What brings it back | What the agent sees |
| --- | --- | --- | --- |
| Agent's turn-end brief (decision, action, review, error) | Signs the row off as dismissed: the card reads "Removed" (stored as "Dismissed"), the ask is remembered (`dismissedAsk`) | Undo; a new, different ask; the developer's next message to the agent clears the memory | Nothing is sent. `workspace_status` shows `dismissedAsk`; a `needs_you` restating it (`sameAsk`) ends the turn quiet and its `note` says it was dismissed |
| `question` | Closes it as dismissed (invariant 59's rule) | Undo; `replaces=["Qn"]` asks again on purpose | `dismissedQuestions`; re-asking returns it as dismissed, pointing at it is refused with why |
| `merge` (approved, ready) | Hides the Merge ask; the PR sheet still offers Merge | A new head commit on the PR | `dismissedItems` |
| `reviewers` | Hides the ask and withdraws the agent row's "Add reviewers" flag (`reviewersAskStands`) | A new head commit | `dismissedItems` |
| `send` (repairs waiting on you) | Hides the ask; the batch stays queued on its Tasks rows and still goes with Send now or Auto | A new batch, or a task added or changed in it | `dismissedItems`; the batch is untouched |
| `finish` (the Done check, "Ready to finish"; its own kind, invariant 291) | Hides the ask; the check stays queued and goes only on Ask to finish | A new batch, or a task added or changed in it | `dismissedItems`; the batch is untouched |
| `retry` (a blocked or unconfirmed batch) | Hides the ask; the batch keeps its state | The batch's state, attempts or result changing (a new failure) | `dismissedItems` |
| `capped`, `person` (a held task) | Hides the ask; the task stays held, out of the queue | The task's fingerprint (what GitHub shows) or its reason changing | `dismissedItems` |
| `decision` (a blocked task not yet a question) | Hides the ask; the task stays blocked (its state is the agent's) | A new revision or ask on the task | `dismissedItems` |
| `hold` (Follow-up is paused) | Hides the ask; Follow-up stays paused and the panel still says so | A different pause reason | `dismissedItems` |
| `check` (a PR action Follow-up couldn't confirm) | Hides the ask; the action record stays | Its result changing | `dismissedItems` |
| `answer` (failed or unconfirmed) | Hides the ask; the answer and its delivery stay as they are | Its delivery state changing (sent, failed again) | `dismissedItems` |
| `message` (an undelivered forward or report, or a message stopped before it ran) | Hides the ask; the queue item keeps retrying (a stopped one stays unsent), Retry and Cancel stay in the queue | Its state changing (queued to failed) | `dismissedItems` |
| Nobody's on it: a raised Linear issue (decision Q8) or an urgent Compass ask, no workspace | Hides the row (`follow.dismiss` with `issue`: its key, or `<organization>/<key>` where two organizations' issues share it; `linear-queue.json` `dismissed` and `compass.json` `removed`) | A later raise, or a later Compass note on the issue | Nothing: no agent owns it ([morning-brief.md](morning-brief.md#in-the-brief)) |

## Reply to anything

Every Needs-you row, every old task in Still needed? and every card an agent shows has a **Reply** in the same place with
the same look (invariant `everything-in-needs-you-takes-a-reply`). It is a quiet link in the row's own button line; it
opens one field under the row, with the same dictation, pasted images, kept draft and send key as the other reply
fields. Code: `shared/item-reply.ts` (who gets the words and what they read), `server/item-reply.ts` (the send),
`client/item-reply.tsx` (`ItemReplyLink`, `ItemReplyForm`, `useSendItemReply`), `follow.reply-item` and the
`reply_item` agent tool.

- **What the agent reads.** One message, "Reply about "<title>" (<kind>; <id>). It's still open." and the words, so
  "why do you need this?" is clear without a lookup. It goes through the message queue, once per press and its retries.
  A retry with other words or images is a new send. An image alone is enough, as in every reply field: the words are then
  "The message is the attached image." (`an-image-alone-is-enough`), from `reply_item` too.
- **Its draft** keeps as much as the field takes (`REPLY_MAX`; a question's draft keeps 2,000 characters). Cancel and Send
  drop its images from the device too. A Send clears only what it sent: words typed in another copy meanwhile stay.
  A key longer than the row's own field takes (`FIELD_VALUE_MAX`) is never cut to fit: the reply says so and keeps it.
- **A reply settles only what words can answer.** Everything else stays where it is, keeps its own button and says
  "You replied · 5m" (`Workspace.replies`; Home's rows in `attention.json`). A new item under the same key starts clean:
  the mark holds the title it was about, in the app too, and a permission goes by its request, since many share a title.
- **Who gets it** is one function, `replyRecipient`. The agent that asked, when it can still take a message; else the
  workspace's main agent; for a Home row with no workspace, the Assistant. An agent Follow-up's kept list lacks is
  looked up in Paseo before anything goes out (`recipient`, server/item-reply.ts), so the words never go to another
  agent because that list was empty or left it out; when Paseo can't say, the agent counts as there and the message waits
  for it in the queue.

| Kind | Who gets the words | Does a reply settle it? |
| --- | --- | --- |
| Question | The agent that asked | Yes: Something else and Reply instead are its answer, on its own card |
| An agent's turn-end card | That agent | Yes: its own Reply ("You replied") |
| Permission | The agent that asked | Yes. The agent is blocked until Allow or Deny, so the link reads **Deny and reply** and its button **Deny and send**: the denial, then the words as a message (only some providers pass a denial's own words on) |
| Secret request | The agent that asked, else the main agent | No: it waits for the value |
| Another plugin's row | The agent it names, else the main agent (Home: the Assistant) | No: its plugin clears it |
| Install or start request | The agent that asked | No: Approve or Decline |
| Stuck item of an outside run | The run's agent | No |
| An answer that may not have arrived | The agent that asked the question | No: Send again |
| Merge, reviewers, send, finish, retry, capped, paused, check, message, waiting on others | The main agent | No: each keeps its own button |
| Alike rows in one | The main agent, about all of them; each row inside has its own | No |
| Still needed? | Per task: that workspace's main agent. An ask is answered on its own card | No: Keep or Drop |
| Nobody's on it, the sources invite | The Assistant, told which issue: its key, or `<organization>/<key>` where two organizations' issues share it (`issueRef`) | No |
| The weekly archive review | The Assistant | No: only a pick on its row archives |
| A shown card | The agent that made it, else the main agent; the Assistant's own cards, the Assistant | Nothing to settle |

- **Nobody to read it.** A Home row that names no live agent has no Reply while the Assistant is off (`canReply`):
  nobody would read it.
- **The Assistant on another host.** With several hosts there is one Assistant (invariant 478). A Home row with no agent
  of its own has a Reply only on the Assistant's host: the other hosts' workers can't put a message in its queue.
- **The Assistant's own asks.** A secret the Assistant asked for (invariant 1246) is a row on its own record, not a
  workspace's: its Reply goes to the Assistant that runs now, and "You replied" comes with the row (`assistantAlerts`).
- **A secret never goes in a reply** (invariant `a-reply-never-carries-a-secret`). On a row with a secret field the
  words are checked for the secret as they are typed and again by the worker (`shared/secret-shape.ts`). The check runs
  on those rows only, so it is strict: known key shapes, a PEM or PGP private key (to the end of the text when its END
  line is missing), a JWT, a Bearer token, a URL with a password, a value after `NAME=` or `NAME:`, a random-looking run
  among words, and a reply that is one long unbroken token. A 40-character commit hash, a UUID, a plain URL, a path, a
  variable (`NAME=$OTHER`) and ordinary words go through. A secret can't be sent; **Put it in the field** moves it to
  the row's own masked field (`client/field-handoff.ts`), all of the reply when that is all it is. That row's
  draft is held in memory only, never on the device, and the refusal never quotes what it found.
- **Agents.** `reply_item` (planned) replies for the developer to all the same things; its replies don't mark the row
  as yours. An agent answers a permission with Paseo's `respond_to_permission`.

## Opening the PR a row names

`a-row-that-names-a-pr-opens-it-in-one-click`: a row about one PR opens that PR in one click, without the PR sheet.

- Every Needs-you item about one PR (merge, reviewers, a capped repair on a PR, an uncertain action on one PR) carries
  `pr`, from `prLink` (`shared/presentation.ts`): Graphite when the PR ships through Graphite, else GitHub, the same
  rule as the PR sheet's links. `NeedsYouList` draws it as `PrLinkButton` (`client/kit.tsx`) after the row's action:
  an icon link labelled "Open pull request #N", an anchor on web. It is navigation, so it never counts as the row's
  one action (DESIGN.md).
- Every "#N" in a Needs-you row's or a brief's text that names a PR the workspace tracks links it: `NeedsYouList` and
  `BriefCard` wrap their rows in `PrLinksProvider` (`client/rich-text.tsx`), and `linkify` (`shared/links.ts`) links a
  bare number only when it maps to exactly one tracked PR. A done brief's "#240 is merged" opens #240.
- A brief about a PR (review, action or decision with a linked PR, reviewers, a PR event) has an Open PR move.
- `inbox_list` gives each row `prs`: its PR flags' and its Needs-you items' PRs with their urls (`rowPrs`,
  `server/agent-actions.ts`), so an agent can hand the developer the link.

### Brief cards while an agent is unloaded

`server/brief-timeline.ts` owns the inbox's timeline sink and the flush when a plugin session first appears.
It holds a pending card per agent until discovery's shared directory says loaded, then confirms with a fresh
metadata fetch before appending. Metadata never resumes an agent. Directory list refreshes, live metadata updates
and lifecycle patches retry pending cards; there is no extra timer or agent subscription. A failed append (including
an unload between metadata and append, or a missing plugin session) remains pending for the next signal. Before
appending, it reads the inbox's current brief: a deferred replaced card is dropped and same-id edits use the latest state.
An immediate collapsed update still replaces an older row while the agent is loaded, preserving chat history.
Successful appends leave the pending map; concurrent signals share one append per agent. Pending delivery lives in
the worker's memory, as the previous pre-session buffer did; this is not a durable timeline outbox.

The unchecked append and lossy pre-session flush existed before 2.6.0-beta.1. That beta's provider turn-end checks
can enqueue a follow-up message, but the available evidence does not establish that they caused the observed
unknown-agent failures. The fix covers the proven append lifecycle gap without changing turn-end checks.

## Outside runs' asks and stuck items

An open outside run's asks are Needs-you questions with the owner's id ("Progress Q1") and the same answer flow, and its
stuck items are `stuck` items ("Stuck · Ticket 04", "From Progress · …"). An ask answered in the owner's own UI counts
nowhere; it lives on the agent line. The brief card and the finish flag count open outside asks, so the stated-nothing line never
sits beside one. Send, the pre-send "Answered in Progress" check, the once-per-delivery comeback and Remove keyed by
`askedAt`: [outside-runs.md](outside-runs.md#answers).

## Other plugins

Invariant `another-plugin-s-ask-is-one-needs-you-row` (262). Another plugin hands Follow-up the few things only a person
can fix (a guard that couldn't resume, memory or disk nearly full, a send or a transfer that stopped) and Needs you
shows each as one row with at most one button. Follow-up stays generic: it never names a caller, and every word on the
row is the plugin's.

- **The call** (`follow.attention-set`, contract in `shared/alerts.ts` `attentionSetInput`): `{ source, ttlMs?, items }`,
  at most 20 items, each `{ key, workspaceId?, agentId?, title, detail?, severity: warning | critical, action? }`; an
  action is `{ label, plugin, rpc, input?, opens?, field?, dismissRpc? }` with `plugin` equal to `source` and `input`
  JSON of at most 4 KB (an object when there is a `field`). The reply
  is `{ accepted, expiresAt }`. A plugin calls it with the kit's `callPlugin("follow-up", "follow.attention-set", …,
  { timeoutMs: 2000 })`: on `ok` it drops its own loud surface for those items, on `absent` or `unknown` it behaves as
  if Follow-up weren't there. It sends when an item starts or ends, and while one is open again at `ttlMs / 2`.
- **Sets, keys, expiry.** Each call replaces that source's whole set (`applySet`); `[]` clears it. An item sent again
  keeps its first time (`since`, the row's age) and its button's failure while its title and severity stay the same.
  Every item expires `ttlMs` after its call (1 minute to 1 hour, default 15 minutes): readers drop expired items
  (`alertLive`), and the inbox's 15 s tick prunes them from the store (`Alerts.prune`). At most 32 sources at once.
- **A row that's already gone.** A press on a row whose item left Needs you (the plugin cleared it while the screen was
  behind) runs nothing: `follow.alert-act` answers `{ ok: false, gone: true }`, and the surface reads every list whole
  and says "That item was already gone from Needs you, so nothing ran. The list is up to date now." A Remove on an item
  already gone says "It was already gone from Needs you. The list is up to date now." (invariant 290).
- **Where a row goes.** An item whose `workspaceId` is a workspace Follow-up tracks is stored on it (`Workspace.alerts`)
  and is that workspace's Needs-you item of kind `alert` (`needsYou`): critical right after a question that stopped
  the agent, a warning after an outside run's stuck items. An item with an `agentId` and no `workspaceId` goes to the
  tracked workspace whose main agent or contributor that agent is, from Follow-up's own data (never a read from Paseo,
  which could wake a dormant agent); the resolved `workspaceId` is stored on the item. It reads as the plugin wrote it
  ("Urgent", red, for a critical one and "Action" for a warning, with the title as its line), and has the same Remove,
  count, Catch up card and headline as every item. Every other item (no workspace, a workspace Follow-up doesn't track,
  or an agent it doesn't know) is a Home-level row, kept in
  `attention.json` and pushed on `follow.home-feed` (`alerts`; on 0.15 with `follow.priorities`), drawn first in Needs
  you on Home and in the sidebar view (`AlertRows`, `client/alert-rows.tsx`) and counted in Needs you with
  "Nobody's on it" (`HomeModel.raised`). An item placed on a workspace that later stops being tracked comes back as a
  Home-level row with the source's next send.
- **The plugin's word wins over Follow-up's own guess.** While a live item names an agent (`agentId`), Follow-up's
  own `paused` inference for that agent (read from a guard's state, `server/inbox.ts` `observeGuard`) steps aside on
  every surface: the agent's row has no paused flag and the chat's paused card isn't drawn (`besideAlert`,
  `shared/inbox.ts`, applied in `Inbox.list` and `Inbox.brief`), so the hold reads once, in the item's words. Nothing
  stored changes: when the item clears or expires, the paused flag and card show again. A pause no item names stays
  as before.
- **The button** (`follow.alert-act { id }`, `<source>/<key>`): Follow-up's server calls the item's action on that
  plugin through the kit's `callPlugin` (`server/call-plugin/`, vendored from paseo-plugin-kit; 10 s). `ok` says it
  ran; the row stays until the plugin clears the item. `absent` ("isn't running" or "too old for this button") and
  `unknown` (no answer in time, or the plugin's error) are kept on the item and shown on the row in red until the
  plugin sends something new. Without an action, an item naming an agent offers Open chat.
- **A link button** (`opens: "link"`): the plugin's RPC answers `{ url }`, and the press opens it in the browser. The
  link is minted on each press, so it is never stale. Only `https` opens (`safeLink`); a reply with another scheme, or
  with no url, fails on the row like any button ("acme-sync sent a link that isn't https, so it wasn't opened"). In a
  browser tab, the row opens an empty tab in the click itself and points it at the link when the reply comes
  (`openLinkSoon`, `client/open-link.ts`), so popup blockers let it through; the desktop app and phones open it then
  through Paseo's own path (`openLink`). `alert_action` answers the url as text, for the agent to hand the developer.
- **One input** (`field: { name, label, placeholder?, secret?, submitLabel? }`): the row draws one field before the
  button (`AlertAction`, `client/alert-press.tsx`, on Home's rows and a workspace's). The button says what it does
  (`pressShape`): with the field empty it is the action (`action.label`; a link button keeps its link icon and opens
  the link); once the field has text it reads `field.submitLabel` ("Finish"; "Submit" when the plugin gave none),
  loses the link icon, opens nothing and submits the field, and Enter in the field presses it. The value goes with
  that one press, merged into the action's input under `name` (`pressInput`); a link button pressed with a value
  needs no url back (the plugin took the input instead). **Every value is a secret,
  masked (`secret`) or not**: it reaches the plugin and nothing else. It is never kept on the item or in
  `attention.json`, the inbox, history, the timeline, a push or Catch up; never logged; and never in a result, an
  error or a failure text: a plugin error that echoes it reads `[hidden]` (`withoutValue`), a link that carries it
  isn't opened, and `alert_action`'s dry run shows `value: "(hidden)"`. The row clears the field after a press that
  worked. Guarded by `tests/attention-link-field.test.ts`, which sends a sentinel through the button and the agent
  tool and finds it in none of them.
- **Remove.** A workspace's item is removed like every Needs-you item (`follow.dismiss { workspaceId, key:
  "alert:<source>/<key>" }`), pinned to its title and severity. A Home-level row is removed with `follow.dismiss
  { alert: "<source>/<key>" }`, pinned the same way (`homePrint`); both come back when the plugin says something new.
  When the action declares `dismissRpc`, Remove also calls it on the source plugin with the action's input
  (`Alerts.tellRemoved`; the same source-only rule as the button), and the toast says "acme-sync was told to drop
  it." Without one, the toast says plainly "This only hides the row; acme-sync still has it." Undo only brings the
  row back.
- **Agents.** `alert_action` (planned; its dry run lists every live item from `follow.alerts`) presses the button,
  with `value` for a row's field; `dismiss_item { alert }` or `{ workspaceId, key }` removes one (and tells the plugin
  when it asked to be told). A workspace's items are in `workspace_status` and
  `catch_up_deck` like the rest.

## Secret requests

An agent that needs a secret the developer has (an API key, a token, a password, a certificate) asks for it with
`request_secrets` (an action: `run_action request_secrets`) instead of asking in chat. Inspired by the
[Blind Secrets](https://paseo.sh/plugins/grigoreo-fox/blind-secrets) plugin. Code: `shared/secret-requests.ts`,
`server/secret-requests.ts`; the file store, the guard and the rules are the kit's secret core
(`server/secret-core/`, vendored from paseo-plugin-kit), the same as Attach Secrets uses.

- **One row per secret.** Each secret in the ask is one Follow-up row in the agent's workspace's Needs you, so it shows
  wherever Needs you does (Home, the pill above the composer, the side panel, the phone and the PR page): the name (and
  its label), why (whole on every width, never cut), who asked ("the main agent", or a contributor by title), and where the value goes: "Saved to
  ~/.paseo/secrets/…/STRIPE_SECRET_KEY on dev-box. The agent never sees the value." The folder is the store's (the same
  as Attach Secrets), `…` is the new folder Write makes for it, and the host is always named (Paseo's label, else the
  machine's name), so a fleet's rows say which host gets the file. The row is the same field another plugin's row can carry
  ([one input](#other-plugins)): masked, then **Write**. The rows ride `Alerts` under the source `follow-up`, which
  `follow.attention-set` refuses from any other plugin, and are sent again every 10 minutes.
- **In the chat too.** The agent's open ask in its chat is the same Needs you block as the panel's (`NeedsYouBlock`;
  `ChatAsk` in `client/brief.tsx`): the brief's card drawn bare inside it with the workspace's rows, so the secret's
  field and Write are in the chat card as in the sidebar. A contributor's chat shows only its own items; a past card in
  the history keeps its small card. An action ask that names an open secret ("Write STRIPE_SECRET_KEY") folds into
  that secret's row (`needsYouBlock`), so it is one item with the field, never a second card. `request_secrets`'
  description and reply tell the agent its row is the ask, and to end a turn that waits on it with
  `needs_you kind=action ask="Write <NAME>"` (invariant 1136, `an-open-secret-shows-its-field-wherever-its-agent-asks`).
- **The Assistant asks too.** Its workspace is never tracked, so its requests sit on its own record (`state.assistant`,
  beside its questions): the row, field and Write show at the top of its panel, in its chat card and as its sidebar
  row's "Asks you" line, never as a Home-level row. After a restart the open row stays, and the message with the path
  goes to the Assistant that runs now. Its record is never archived, so the lifetime "until the workspace is archived"
  is 30 days for its files. Only the Assistant that runs now may ask (`server/assistant-caller.ts`).
- **Write.** The press goes through `follow.alert-act` like any row's button, to the host that shows the row (the
  agent's). For a `follow-up` row the worker handles it itself (`withSecretWrites`), never through the daemon, so no
  other plugin or agent can reach the write. It checks the value against its kind (`pem` gets its line breaks back
  when the one-line field dropped them; `json` must parse), writes it through the store
  (`<paseo home>/secrets/<id>/<NAME>`, 0600, atomic, the same layout as Attach Secrets) and queues the agent a message
  with the path and how to use it (`"$(cat <path>)"`, a `--*-file` flag, stdin). The row leaves Needs you. A value that
  fails its check, or a write that fails, keeps the row and says why on it, naming the secret only.
- **The value goes only to its file** (invariant 930). It is in the field, the one press's input and the file:
  never in a request record (`secret-requests.json` keeps names, kinds, reasons and, after Write, the path), a row, a
  reply, a log, the message queue, a push or the timeline. Errors name the secret and never quote the value.
  `alert_action` refuses a value for a secret row: a value an agent typed would have passed through its model.
  Guarded by `tests/secret-requests.test.ts`, which sends a random canary through Write, a failed check, a failed write
  and a Remove and finds it only in its file.
- **Remove** closes the request without a file and, like every Needs-you dismissal, sends the agent nothing
  (invariant 59). An agent asking again for a removed name is told the developer removed it; an open name asked again
  is the same row; a written name asked again is a new row (a rotation).
- **Lifetime.** Settings → Agents → Keep secrets I gave agents (`questions.secret_lifetime`: 1 day, 7 days, 30 days by
  default, or until archive; agents read and set it with `question_settings` and `set_question_mode`). Every secret of
  a workspace is deleted when the workspace is archived, and its open requests close.
- **The guard** (invariant 930.2). One guard per store root, whichever plugin holds the root's lease
  (`SecretGuard`): it installs a Claude Code PreToolUse hook only while a live secret exists, answers it over a unix
  socket (a read tool or a shell read of a secret file is refused, with how to use it instead) and adds the core's
  rules to every session's system prompt. With Attach Secrets also on, only one of them does this. It stops
  accidental reads, not a determined agent: anything with a shell can read a file it can name.
- **The other way.** An agent that made a secret for the developer gives it with a `show_card` block `secret`: the
  value goes into the same store and the card shows it hidden, with an eye and Copy ([cards.md](cards.md#a-secret)).
- **Codex and Claude.** The action and the rows are the same for both; the hook is Claude Code's, so Codex agents
  rely on the rules and the path-only message.

## Old tasks: still needed?

Invariants `one-row-for-old-tasks` (1165) and `tasks-are-never-dropped-silently` (1165.2). Every follow-up task with no
change for the setting's days (Settings → Agents → Ask about tasks nobody touched for, 2 weeks by
default; Never turns the row off, reads no task and leaves tasks alone) joins one Home-level row at the head of Needs you, with the approvals and other plugins' rows: "3 tasks:
still needed?" and a line saying how long and in how many workspaces. A press opens the list under the row, and another closes it: each task's
title, its workspace and "no change for 3 weeks", with **Keep** (it stays open and asks again after another period)
and **Drop** (waived with a note, kept in Activity). An answered task leaves the list at once; the row goes with the
last one. The row counts once in every Needs-you count however many tasks it holds. A task leaves it only by an answer
or a change of its own.

The row's **x** hides the row, never a task (invariant `the-still-needed-row-can-be-hidden`, 1165.3). It opens a line
under the row with two choices: **Hide for 2 weeks**, and **Don't ask again**, which is the setting's Never. Either takes the row away
on the click, with Undo in the toast. The tasks stay open in their workspaces, and tasks that go quiet meanwhile don't
bring the row back early. While it is hidden, Settings → Agents says until when, with Show now; picking a period there
shows it again too.

**Old asks** (invariant `old-asks-join-still-needed`, 1165.4). An open question or an agent's card nobody answered for the same days, whose agent isn't
loaded, joins the row: "5 asks and 3 tasks: still needed?". Never one marked important, about something running or in Later.
While the row is hidden for its two weeks no new ask joins it, so none leaves Needs you for a row nobody sees; those in it stay
hidden with it. Once the two weeks are over the next pass moves the old ones, and the row counts them in its title. `inbox_list` leaves a moved ask out as Home does.
`OutdatedAsks` marks it `quiet` on the question or the card, and `eligibleNeeds` and `flagFate` then leave it out of Needs you
everywhere; its workspace's own view still shows it. Review draws each ask whole, with when it was asked and what is known
about it ("#12 merged, but it may ask for more than that."), and it is answered there. An ask about a listed task is under that
task. **Keep** brings it back to Needs you for another period; **Drop** is its Remove, with Undo. The narrow sidebar shows a line per ask that opens
its workspace. An agent that is loaded again has its ask back in Needs you. While `outdated_asks.dry_run` is on, none move.

Each Keep or Drop goes to the host that owns the task's workspace. What counts as a change and which tasks are left out: [workspaces.md](workspaces.md#tasks-obligations). Agents read the same
list, each ask with all it says, with `still_needed` and answer with `keep_or_drop_task` (planned), `answer_question` or `brief_action`; the setting is `set_question_mode`
`still_needed_after`, and hiding is its `still_needed_hide` (`2w`, or `show` to bring the row back).

## No outdated asks

Invariant `an-ask-closes-only-on-a-fact` (1450). Follow-up closes an open ask by itself once what it asked for happened.
`judgeAsk` (`shared/outdated-asks.ts`) decides, always with the reason: close, move to Still needed?, or keep. It closes only on a fact that
settles the whole ask: every PR it names merged or closed, one of them after it was asked; for a card about an agent's step
(`OpenAsk.step`), its pull request merged or was closed after it was asked, whatever its words; its task dropped as not needed; or the
very same question answered in another workspace. "Get Dana or Lee to approve #12" is such an ask too (a login, a name written as one or a role; "get access to approve #12" isn't), and so are words beside it
that only say how the PRs go in ("Both need one approval", "Reply here when it's done") and a PR's own title, read with its state.
A sentence with any other word may ask for more ("Paste the key here"), and so may one that asks for something but the PRs or for after
the merge ("Review the checks after merge"), so the ask stays. A second request behind "to fix …" is found by its English words, so
one with another script there stays too. In doubt it keeps: "Check production after
#12 merged", a number two repositories could mean, a PR nobody read, a question whose task was marked done. Age alone moves an
ask to Still needed?, and never one marked important or about something running.

- **What it looks at** (`openAsks`, `shared/outdated-closes.ts`): the open questions of followed workspaces and the agents'
  flagged Action, Review and decision cards. A blocked task's own question closes and moves only with its task, an archived workspace's with the
  workspace, and a card whose PRs are linked still expires first (`pr-linked-asks-expire`, 210).
- **Reads.** `OutdatedAsks` (`server/outdated-asks.ts`) runs after an engine pass, at most every 5 minutes. A PR an ask names is read
  once, in one query per GitHub account; one that was open or closed again after a day (a closed one can be opened again, so only a fresh read closes an ask over it), and none a workspace already tracks as open.
  When an account can't be read, only its PRs wait an hour; what the others answered counts. No agent is loaded or told.
- **After a done.** A finish never closes an older ask. The reply to `needs_you` kind=done names the agent's card that is still
  open, with the reason when the check is in doubt, and `withdraw_question` with id `"card"` takes it back
  (`an-ask-can-be-taken-back`). The card then reads "The agent took this back" with the agent's reason.
- **Undo.** The question or card reads "Closed by Follow-up · #12 merged". For a week the close is listed in `still_needed`
  (`closed`), and `keep_or_drop_task` with `answer: "undo"` and its id opens it again as it was. An ask brought back is never closed
  by Follow-up again: its id is kept for 90 days after it was last seen open, also while its workspace isn't followed. The same
  list, "Closed by Follow-up this week" (`client/closed-asks.tsx`), is under the open Still needed? row and in Settings → Agents; it
  never makes a Needs-you row by itself. The book is `outdated-asks.json`. Only a missing file counts as empty; one that can't be read is left alone, the
  pass is skipped, and `still_needed` (`closedError`) and Undo say so.
- **Log and dry run.** Each new verdict is one line in `outdated-asks.jsonl` (`close`, `old`, `kept`) with the ask's id, the rule and the
  reason. With `set_agent_setting` `outdated_asks.dry_run` on (off by default) that log is all: nothing closes or moves (`would-close`,
  `would-ask`), and what had moved is back in Needs you. It counts from the next pass, with no restart; what already closed keeps its Undo. `agent_settings`
  shows it as `outdatedAsks` with the log's path.

## Every row stays small until you open it

Invariant `nothing-opens-itself-in-needs-you` (1539). Whatever Needs you holds, closed it is at most two workspace rows tall, in the
sidebar view, on Home and on a phone. A list is one row that a press opens in place (`NeedsRow`, `client/needs-row.tsx`: an
icon, a title, one line, a chevron): the archive review, Still needed?, a fresh install's backlog. A single ask with no workspace
(another plugin's item, a secret, a raised issue) is `NeedsAsk` in the same file. In it a long reason is cut, and a press on the words shows
them whole. `tests/needs-you-rows-stay-small.test.ts` measures each of them with its longest words, and fails when something new is drawn
there without being measured.

## The weekly archive review

Off by default; [workspaces.md](workspaces.md#the-weekly-archive-review) has the run and the rules. It is one Home-level
row (source `follow-up`, key `archive-review`), "Archive review" with "8 can be archived, 3 have loose ends", and it comes last in
Needs you, after every question and task (`review-comes-last`, 1539.2). A press opens it in place and another closes it. Which review is open is kept on the host
(`view_choices.archive_review_open`, the review's id), so it is open again after a reload, and next week's starts closed.

Open, it has three groups: **Proven safe**, **Loose ends** and **Can't prove**, each workspace with the reviewer's one line,
**Archive** and **Keep**. A press on its title opens its chat. A group shows three workspaces and "N more"; one that stayed is never under
the fold.

- **Archive N proven** opens a confirm with every one of those in view, and archives exactly them.
- A workspace's own **Archive** archives that one. On a **loose end** it first says what is still open and asks "Archive anyway?".
  The question says that files only in the worktree's folder are gone for good (`a-loose-end-says-what-is-lost`, 1539.3).
- **Keep** takes a workspace off the review until it changes. The **x** takes the row away; the toast says when the next review
  comes and has Undo. What was still open comes back with that review.
- While a run is at work nothing is in Needs you. One that failed is the same row, "Didn't finish", with **Try again**; why is inside.
- Its **Reply**, inside, goes to the Assistant, about the whole review, and archives nothing. The row's title for a reply holds the review's
  date, so the next review starts without "You replied".
- After a pick a workspace reads Archiving…, then Archived, or why it stayed, with Archive to try again. The row leaves with the
  last open one.

It counts once in every Needs-you count while it asks something. It stays on its card (`review-stays-on-its-card`, 1223.7): the daily message, the
Assistant's brief, Telegram and Slack never carry it.

## An agent's request to install or start code

Invariant `outside-code-waits-for-the-developer` (310). When an agent asks for an action that installs, updates or
starts code from outside Follow-up (Send to Paseo's install or turn-on, installing a Follow-up version, turning on
automatic or beta updates, the plugin-id move), its confirm runs nothing: Needs you shows a Home-level row, at the head
with other plugins' rows, titled with what would run ("Install and start Send to Paseo?") and a line naming the agent
leading with where the code comes from, then who asked ("send-to-paseo from npm · asked by “Release helper”"). It has **Approve** and **Decline** instead
of a Remove. Approve runs the action once, as the asking agent; Decline drops it; a failed Approve says why on the row.
Requests live in the worker's memory for a day and a reload drops them. The full list and the gate:
[rpcs-and-tools.md](rpcs-and-tools.md#actions-that-install-or-start-outside-code).

## Read

Anything that only needs acknowledging (an answer to your question, an agent's update, a notice) has one dismiss,
Read, on every surface (invariant 318, `a-read-only-item-has-one-read`, `shared/read.ts`). It leaves every list on
the click: an answer reads as read in the client's store before the request (`withPendingReads`), an update is the
inbox store's own patch, and a row's Read is never held for an Undo window. If the worker refuses, the item comes
back with a toast. A task card's Done is not this: it tells the agent.
