# Morning brief: the whole Linear queue

Someone who triages work adds issues to the developer's Linear queue over time, mostly at low priority, and raises one
when it becomes urgent, sometimes from one day to the next. They expect the developer's agent to know, each morning,
everything in the queue and at what priority. The Morning brief's queue is how Follow-up knows: it sweeps the whole
queue every workday morning, keeps a snapshot, and says what changed since the developer last looked ("ACME-142 raised
Low → High since Friday").

Files: `shared/linear-queue.ts` (pure: the snapshot's schema, the clock, the diff and "since"), `server/linear-queue.ts`
(`LinearQueue`: the sweep, the store, the views), on top of Dispatch's Linear reader (`server/linear-issues.ts`,
`shared/linear-issues.ts`; one reader, never a second one). Data: `linear-queue.json` ([data-files.md](data-files.md)).

Phases 1 and 2 of the brief's upgrade are here: the queue, and [Settings → Connections](#settings) with the weekly
plan's link. The brief's "Since" block, the queue screen and the Needs-you item for an issue raised with no workspace
build on Dispatch's dialog and actions; every source the proxy can reach and Ask for sources Follow-up doesn't know follow.

## The sweep

- **Every Linear server** (`every-linear-server-feeds-the-queue`, invariant 1228): the sweep reads every server that
  matches the Linear recipe and isn't turned off in Settings → Connections, side by side and in name order, so the order the
  host lists them in never matters. The recipe is the tools' shape, never a name: a `list_issues` that takes `assignee`
  and a `get_issue` that takes `id`, neither needing an input the sweep doesn't send (`sends`). A code host's
  `list_issues` that wants a repository isn't one. Their issues are one queue, which AI priority, Compass and the brief read as before.
  - **One issue, once:** an issue is its organization (from its link, with the address when that isn't linear.app) and key (`issueId`). Two connections to one
    organization count it once; two organizations' ENG-42 are two issues. A "Nobody's on it" row is always named
    that way (`ref`), also when no other row shares its key, so its Remove, its Undo and its Reply touch only its own issue. A "You replied" mark or a draft kept under the bare key from before still shows on its row while no other row has the key (`repliedToIssue`; the draft then moves to the `ref`, `moveDraft`, unless other words are there: it stays under the key for good). A name counts in any case (`sameRef`).
    Every reader of an issue's link goes by one form (`issueLink`, `issueOrg`, `issueUrlIn` in `shared/issue-workspace.ts`).
  - **Its own server:** each issue keeps the server that listed it (`source`). Its pages' cursors, the lookup when it
    leaves and the developer's user id are that server's. Start…, a suggestion in Dispatch and Try again send
    Dispatch the issue's link whenever it has one (`startOf`, `againSource`), which is read on the server that listed it,
    else on one that lists its organization, else on the one signed in to it (`serverOf`); a typed key still goes to the first server, and so do the
    Assistant's `linear_keys` (`start_workspace` takes keys only; its dry run shows the title, and `dispatch` takes a link). An app older than this
    gets the link as `start` (`startForOlderApp`). An answer from
    another organization than the link's or the issue's is not used (`mayBeSame`), and a pasted link stays the one
    started, never a listed issue with no link.
  - **Signed in to:** no Linear tool names a server's organization, so when a link's isn't in the queue (nothing of it
    listed, no sweep yet, Linear off) each server on, and the first whatever its switch, is asked for any one issue
    (`LinearIssues.organization`), whose link says it. The answer is kept in `orgs`, a day, or an hour where the read
    failed (what was known of that server stands), and for this run also when the file can't be written. A link whose server
    is known and fresh never waits for another server's answer. So a server is asked at most once a day while it answers and once an
    hour while it doesn't, only when a link needs it, beside the linked items' own daily budget. A server with no
    issue, or that was never read, stays unknown.
  - **Compass's asks:** a note that links its issue (its source or its quote) is about that organization's, so it shows
    on that row and only that row's Remove clears it (on a row with no link, only while its own organization has no row and no other organization's ask has the key). One that names only a key shows on each row with that key, and
    goes with the last of them. Beside asks that link their issue it is an ask on each of those issues, never an entry
    of its own. One ask stands per issue, urgent first, then the soonest, then the strongest: `suggestions`
    (`shared/nobody.ts`) settles that once for Needs you, New, Dispatch's `{why}` and the Since block. Undo brings back what that row's own Remove took (`compass.json` `removed`'s `by`). A
    tracker place's note is named by organization and key too, so it stays one note whatever else is in scope.
  - **One server fails:** the others refresh, and its issues stay as they were last read whole (or, before that, as the last cut-off read gave them), never as "left". The
    sweep says it is partial and names the server; Settings → Connections shows each server's own read. A server that stops
    being listed is one of three things (`sources[s].host`: what last served a read of it, `SourceDirectory.configured`):
    - *off*: its switch in Settings → Connections, and nothing else, says so;
    - *removed*: what served it says so. That is mcpproxy, whose own list answers without it (or has it disabled), or the
      MCP endpoint or the MCP Proxy link taken out of Settings (unless mcpproxy has the endpoint's server);
    - *no telling*: everything else. An endpoint that is down or names only what answers, a missing command, another host
      serving in its place, and `claude mcp list`, which drops every claude.ai connector when it is offline or signed out.
      It is treated as failed, for at most `QUEUE.logDays` days on which a sweep ran and no host named it (`silent`; a day nobody asked, asleep or off, doesn't count, and a host that names it starts the count again), and it
      keeps its row in Settings → Connections, so it can be turned off, also when no host can be asked at all: the sweep then goes by the servers it knew and their switches, so one turned off leaves and every one off is off, not failed; the count goes on then too. Once every server has left, the next one starts afresh, with nothing called new.

    Turned off or removed, its issues go without a line each, and so do their changes and raises (one on an
    issue another server lists stays, also when that one can't be read just now: the snapshot keeps who else lists it, `also`), in the first sweep that knows it is gone, also when the others fail or are cut off; with every server off, the queue is empty
    and AI priority reads Linear as off (`SourceOffError`), not failed. A snapshot from before servers were kept is then
    shown to nobody but stays in the file: it can't say there was no other server. The
    sweep that finds every server off names them (`last.off`), so it stays hidden after a restart, also when no host lists
    them any more: a read of the queue never waits on a host. Until a discovery or a sweep has seen them listed, it shows;
    when they were already gone before the first one, no host can name them, so it goes on showing after sweeps and
    restarts. A change logged before servers were kept names only its organization: it goes with the server a sweep has read that
    organization's issues from (`logAfter`, for a read as for a sweep). A server off since before its first sweep was never
    read, so no snapshot says which organization is its: such a change can't be told from one of a server that is only
    missing now, and stays until the log drops it (`QUEUE.logDays`). One turned off in Connections is out of every reader's
    queue at once, before that sweep (`LinearQueue.shown`), and turned on again before it, it is back as it was. A server's first whole read is where its changes start, so its issues aren't
    all "new", and until then an issue its cut-off pages stop showing isn't "left".
  - **Renamed:** the developer's user id on a server says which account it is. A server that is gone and one that is
    listed on the same account are one connection, so its issues and their history go on under the new name (the MCP
    endpoint can't say a name was removed, only which ones answer). With no user id known, a server read whole for the
    first time that lists the same organization is taken for it. Until a new name's first read says so, the old name
    counts as down, not removed, so a failed first read loses nothing (for at most `QUEUE.logDays`, or until the new one's
    first issues are another organization's). Only a server first tried when the old one was no longer listed (`away`)
    is a new name: one that never could be read beside it keeps nothing.
  - **Retry** in Settings → Connections starts a new sweep, after any that is running, and shows that server's own result
    (`LinearQueue.retry`).
  - **Finding them:** a discovery older than `MISS_REDISCOVER_MS` is asked again before a sweep (not on the agent
    reader, whose morning check does it), so a server that connected later is read.
  - **Has a workspace:** a workspace whose link names the organization has that organization's ENG-42 only, its PRs on
    that key included, so the other's raise still reaches Needs you, Dispatch, Compass's suggestions (`holderOf`) and AI
    priority's Not started. One known by the key alone (a branch, a PR title, a key Linear found, an item from before
    links were told apart: [linked-items.md](linked-items.md#rules)) counts
    for every organization with that key: nothing says whose it is, and a missed suggestion costs less than starting
    work twice. Link the issue in that workspace to say whose. Dispatch links a new workspace by the issue's link.
- **What it reads:** on each server, for each state type that counts as the queue (Triage, Backlog, Todo, In Progress by default),
  `linear:list_issues {assignee: "me", state, orderBy: "createdAt", limit: 25, fields: QUEUE_FIELDS}`, following the
  cursor until Linear says there is no next page. Pages stay at 25 because mcpproxy cuts replies near 20 k characters.
  A queue of 150 costs about 7 reads. **By creation time, never update time:** an issue updated while the sweep walks
  (raised mid-sweep, the very event the brief is for) would jump to a page already read and be missed. Creation order
  doesn't move. (Dispatch's list keeps `updatedAt`: it reads one page, not a walk.)
- **A cut-off page** (`parseIssuePage(...).whole` false: the JSON didn't parse and only whole issues were salvaged) is
  read again with 10, then 5 issues. Still cut off, the sweep is partial: its end can't be trusted.
- **Bounded:** at most `QUEUE.pagesMax` (40) pages across every state on one server. Past that the sweep is partial ("1000+ issues").
- **Issues that left:** an issue in the last complete sweep that is missing now gets one `get_issue` (the most urgent
  `QUEUE.lookupsMax`, 20, a sweep) to say why: done, canceled, reassigned (to whom), moved to a state that isn't the
  queue, or gone. The rest read "left your queue".
- **A missed read is not a leave:** a lookup that finds the issue still in a queue state and assigned to the developer
  means the walk missed it (a page that moved under it). It goes back into this sweep with the lookup's facts, and
  nothing is logged for it beyond what really changed. "Assigned to the developer" is exact, not a name match: the
  lookup asks for `assigneeId`, compared with the developer's Linear user id from `linear:get_user {query: "me"}`
  (read-only; one call a server, only in a sweep that has issues to look up, then cached in `linear-queue.json` under
  `sources`).
  With no viewer id (the read failed) the issue reads as left, as before.
- **Who opened it and when:** QUEUE_FIELDS asks for `createdAt`, `createdBy` and `createdById`; the snapshot keeps them
  as `createdAt`, `creator` and `creatorId` (null in a snapshot from before). They are display only: the diff compares
  priority, due and state as before, so the first sweep that reads them logs nothing. The queue screen says "opened by
  you" when `creatorId` is the cached viewer id on the issue's own server (a sweep reads `get_user` once when it has creators and no viewer yet),
  the creator's name otherwise, and only the age with no creator known. Ages are relative under two weeks ("today",
  "yesterday", "5 days ago"), else a date ("Oct 14", with the year when it isn't this year); the exact date and time are
  the desktop tooltip and part of the row's accessibility label. `linear_queue` returns the same fields per issue, plus
  `openedByYou` (null: can't tell).
- **Who raised it** isn't read: Linear's `get_issue` history (`stateHistory`) records workflow states, not priority
  changes, so the brief says "raised Low → High" without a name.
- One sweep at a time; a second caller joins the one in flight. Every call is one read through the source directory
  (a short `mcpproxy call tool-read`, or one agent-reader turn without mcpproxy) with a 20 s bound, as the Summary's are.

## The snapshot and the log

`linear-queue.json` keeps the last two complete sweeps and a 14-day log. Each log entry is one issue's change between
two complete sweeps: its facts (priority, due date, state) before (none: it is new) and after (none: it left), plus why
it left. The log is what answers "since Friday" on a Monday.

**`the-queue-is-whole`** (invariant 76): the sweep reads every page or says it is partial, and a partial sweep never
replaces a complete one (it is kept only while there is no complete sweep at all). A failed sweep keeps the last
complete snapshot; the status says which one is showing (`stale`), and that a server's part of it wasn't read whole
(`partial` on the sweep) until a whole sweep replaces it. A missed read is never a change: an issue the walk
missed but a lookup finds still the developer's, in a queue state, is neither "left" nor, next sweep, "new".

## What changed, and since when

`changesSince(log, since)` folds every entry after `since` per issue: its facts before its first entry against those
after its last, so Low → Medium → High reads "raised Low → High" and a raise taken back reads as nothing. Kinds: new,
raised, lowered, due (added, moved or removed), state, left. They're ordered most urgent first across kinds (priority,
then the nearest due date), issues that left last: a new Urgent issue sits above a Low → High raise.

**`a-change-is-against-what-you-last-saw`** (invariant 77): "since" is a stored point, never "the last 24 h". It is the
time the developer last read the brief before this viewing session (`seen.prior`): opening the brief (`follow.linear-queue`
with `open: true`) records `seen.at`, and an open more than `QUEUE.sessionGapMs` (4 h) after the last one starts a new
session, moving `prior` up. So the changes stay on screen while the developer reads, and the next morning shows what
moved since. With no read yet it falls back to the last workday's sweep (`workdaySince`: the newest sweep from before
today). An agent's read (`linear_queue`) never moves it.

## When it runs

**`the-brief-has-one-timer`** (invariant 78): the sweep runs only

- once each workday at the sweep time (07:00 in the developer's zone by default), from the worker's existing 15 s loop
  (`LinearQueue.tick`, no timer of its own), while the governor allows background work. A host that was off at 07:00
  sweeps at its first tick after; a tight governor makes it wait, still due;
- when the developer opens the brief and the last whole read of any server that is on is older than `QUEUE.staleMs` (6 h), or a server
  turned on since the last sweep has no read yet, in the background, so the reply doesn't wait on Linear. With a snapshot to show, at most once in `QUEUE.retryMs` (30 min)
  after any sweep, so a server that can't be read whole doesn't cost a full sweep on every open (with no snapshot yet, each open tries; with every server off and an empty queue, an open does not);
- on Sweep now (the queue screen's button, `follow.sweep-queue`), which waits up to 45 s and then answers `running`,
  and on Regenerate (`regenerate_day`), which sweeps beside its other reads;
- once, when the ranker runs with no snapshot at all (a fresh install).

Nothing reads Linear while the brief is closed except the morning sweep.

**A morning is one read** (`a-morning-is-one-read`, invariant 324). The loop starts the morning round's parts together:
the sweep, the sources check, Compass's read and the daily message's chat read. The sweep reads every queue state side by
side (each state's first page at once, then its own cursor), so on the agent reader the round's calls land inside one
gather window and run as one `source-read` turn; a usual queue (one page per state) is one wave. The day's message is
built once they are all back (`DailyMessages.tick(round)`).

## The clock

"07:00", "today" and "a workday" are in the developer's zone: Settings → Connections's zone when set, else the zone the developer's device reports (`follow.client-time-zone`), else the host's own. The workdays are the
zone's usual week (Sunday to Thursday where the weekend is Friday and Saturday, from CLDR's week data; Monday to Friday
elsewhere) unless Settings picks the days. The ranker's automatic runs use the same clock. Nothing names a fixed zone.

## Who reads it

- **The ranker** (`forRanker`, [ai-roles.md](ai-roles.md#priority-ranker-beta)): the queue's top 100 by priority plus
  every issue changed since the last workday's sweep (stable all day, so opening the brief doesn't re-rank), each with
  its change. Its "not started" list is read from the queue: Urgent, or raised to High or Urgent, with no workstream.
- **Agents:** `linear_queue` (read: the queue by priority, filtered all / no-workspace / changed, each issue's workspace
  or none and its change, the changes since, the sweep's health) and `regenerate_day` (planned; `sweep_queue` is its old name). The Assistant, untracked
  root agents and main agents get them; contributors, recovery agents and subagents don't (invariant 4).
- An issue "has a workspace" by Dispatch's one predicate (`issueWorkspaces`, `shared/issue-workspace.ts`,
  a-taken-issue-is-not-a-suggestion): an unarchived workspace links it, or tracks a PR whose branch or title names its
  key. A raised issue a tracked PR names is no Needs-you item.

## In the brief

Since 2.8.0 there is no brief pane: the queue's changes are the daily message's Since yesterday lines, which the worker
builds from the same `sinceBlock` (words from `shared/brief-since.ts`), and the Assistant panel (below) shows them.
Showing a message that read Linear is the developer's read: the panel's one `follow.linear-queue` call per mount passes
`open: true` (`a-change-is-against-what-you-last-saw`); nothing else does. The message's footer has a "Your Linear
queue" link beside Regenerate, which opens the queue screen (a link, not a Since line: it isn't something that happened). What follows describes the Since block's lines (`client/brief-since.tsx` still
draws them for the queue screen).

- **The Since block:** "Since Friday · your Linear queue" (`sinceWords`: a time today, yesterday, a weekday this week,
  else a date), at most `SINCE_LINES` (5) lines in `changesSince`'s order. New Low and No-priority issues fold into
  one "+N new, Low" line (never on another issue's line, which read as that issue's doing), and issues that left share one line
  ("2 left your queue: ACME-120 done, ACME-131 reassigned to bob"). The rest are counted, and the Changed filter has them.
  A line for an Urgent or High issue that is new or raised and has no workspace carries Dispatch's first two actions,
  bordered (Catch up stays the one filled button, decision Q9), and ⋯, which opens Dispatch on the issue. An action runs
  `follow.dispatch` for that issue, the same call Dispatch makes, and its record (with Undo) shows on Home; a source Dispatch
  can't place alone opens Dispatch on it. A line whose issue has a workspace names it and opens it. A raised issue that is in
  Needs you keeps its line here without actions: the Needs-you item carries its Start…, one set of actions per issue.
  Buttons keep their whole label and wrap to a second row rather than truncate.
- **The queue screen** (`?view=queue`, from "47 issues by priority ›"): every issue by Linear priority (Urgent, High,
  Medium, Low, No priority), with All / No workspace / Changed (decision Q10) and each count. A row is the key, title,
  then one quiet line: state, due, and who opened it and when ("Todo · due Wed · opened by Dana · 12 days ago",
  `openedLine`), the change since (`changeChip`), then the workspace (opens it) or Start…, which opens Dispatch on the
  issue (a quiet ghost button, so the column isn't a wall of bordered ones). Sweep now is `follow.sweep-queue` with `wait: false`: it replies at once and the screen
  reads the view every 3 s while the sweep runs, so a slow Linear never holds the RPC. On
  phones the row itself is the 44 px+ target: it opens the workspace (named on the meta line) or Dispatch on the issue.
- **Raised issues in Needs you** (decision Q8): an issue raised to Urgent or High that is still in the queue and has
  no workspace (`raisedNeeds`, over the log window) is a "Nobody's on it" row, first in Home's Needs you group, the same
  row kind as an urgent Compass ask (nobody-s-on-it-is-needs-you, [compass](compass.md#suggestions-issues-nobodys-on)):
  amber ↑, the key, "Nobody's on it", the title, the reason line "Linear · Raised Low → Urgent", the
  raise's age. It counts in the group's header, the strip, the brief line and the sidebar badge from one number: the
  worker's (the queue's `LinearQueue.needs` and Compass's suggestions, one row per issue), pushed on
  `follow.home-feed` (`queue`) when a sweep or a dismissal changes it, and on 0.15 carried by the priorities poll
  (`HomeModel.raised`; Catch up's deck stays workspaces). An open Home shows a morning raise without a remount, and an
  open brief pane re-reads its Since block when the feed's queue revision moves. It has Start… and the same two-click
  Remove as every Needs-you item (`follow.dismiss` with `issue`; agents: `dismiss_item {issue}`).
  Dismissing records the key and the raise's sweep time (`linear-queue.json` `dismissed`), so a later raise brings it
  back; a dismissal from before servers were kept has the key alone, and only the key alone undoes it; a workspace for it, a raise taken back, or the issue leaving ends it without one. `linear_queue` returns them
  as `raised`.

## The daily message

Today's page of the Assistant (`shared/daily-message.ts`, `server/daily-message.ts`, `client/daily-message.tsx`;
`daily-message.json`). One model for every surface that shows it (**`the-day-is-one-message`**, invariant 323): the
Assistant row's line and dot, its chat card, the message in the Assistant panel (below) and `daily_message`.

Rows lead with their source's mark in a quiet tile (a main task with its number), so the page's sources read at a
glance; a raise tints the tile amber. From 980 px wide the message is two columns: what to do (Action items, Your main
tasks) on the left, what happened (Since yesterday, The day) on the right.

The order is what to do first, then what happened: Catch up, Action items, Your main tasks, Since yesterday, The day,
on every surface. Section headers are Home's small caps (the kit's desktop `section`, Follow-up's one group-head
style), the same on desktop and phones; Home's own headers keep theirs.

| Part | What | Built by |
| --- | --- | --- |
| Title | The date and what's in it, in code: "Tue, Mar 3 · 2 asks from Slack, ACME-311 raised to Urgent"; nothing: "Nothing new since yesterday". Never a concept name | `messageHeadline` |
| What waits on you | After the title, when anything does: "Nothing new since yesterday · 3 need you", "2 PRs merged, a review asked of you · 1 needs you". The number is the pill's (`homeCounts(...).needs`: Display's arrangement, raised issues in Needs you, a backlog as one; every host's, invariants 249 and 402) and the words are the sidebar badge's (`app.live.sidebarNeed`); 0 adds nothing. Added live where the words are drawn or returned, never stored, so it never goes stale (**`the-headline-says-what-waits`**, invariant 904) | `withNeeds`, `liveDay`, `needsNow` |
| Catch up | "Catch up on 2 that need you" ("1 that needs you"; Catch up's own button, `MODE.buttonNeeds`): it counts Needs-you rows, never asks, and shows when Needs you lists anything: the workspaces there are Catch up's, not the message's | Home's deck |
| Action items | At most 5: asks to the developer from the round's chat read (one fast-model pick, each quote checked verbatim against what was read, the link the message's own: `validAsks`), then issues nobody's on. Each item's meta line says why it is one, from the rule that picked it: "Slack · Dana asked you in DM", "Linear · raised to Urgent · assigned to you, no workspace on it" (a raise of an issue a workspace already has is only its Since line), "Dana: renewal call Thu · no workspace on it" (a note says who said it, so no feature name). A quote shows only when it says more than the title (`quoteSaysMore`). Open a workspace (Dispatch's first action, the same toast and Undo; a chat ask's workspace is named by its short title, `dispatchFor`) and ⋯ (the Dispatch dialog) are quiet text buttons beside the meta line, always shown (a phone has no hover), wrapping under it where they don't fit; an item with a workspace shows it instead. Catch up is the message's one filled button | `askPrompt`, `validAsks`, `issueActions`, `issueWhy`, `askWhy` |
| Your main tasks | What Needs you doesn't list: issues nobody's on that aren't action items, reviews asked of the developer, then running or waiting workspaces in Home's order (AI priority when it's on); never a workspace with a Needs-you row, never one twice; at most 3, and no section when none is left | `mainTasks` |
| Since yesterday | The Since block's lines (the queue's changes, what Compass heard), PRs merged since the last workday ended, rows cleared | the worker's models, no read of its own |
| The day | The day line, when the morning read kept today's meetings | `dayLine` |
| Date line | "Tue, Mar 3 · updated 09:02 · from [Linear] [GitHub] [Slack] [Google Calendar]": the marks of the sources today's brief read, each in the state its read ended in (a failed read is red, a sign-in amber); a mark opens that source's detail under the panel's header row. A message from before 2.8.1, with no reads, names its sources in words | `briefReads`, `BuiltFrom` |
| Evidence | Under every item that names an outside thing: what it is based on, as links with the source's mark, the thing (ACME-431, example/api#219, "Dana in DM") and when ("3h ago", "yesterday 17:40"). One click opens it in its source; the row itself still opens in Follow-up (its workspace, Dispatch, the PR). An item with nothing to open carries none, never a dead link | `buildDailyMessage`, `EvidenceLinks` |
| Footer | Regenerate · Your Linear queue. No source on: the footer's ghost "Connect a source", only while neither the invite row nor the panel's header row shows (each has its own; `connectInFooter`); Catch up stays the panel's only filled button | `readWords` |

**When.** Once each workday after the sweep time, from the worker's one loop, after the round's reads are back; a
tight governor makes it wait, still due. And on Regenerate (the footer's button or `regenerate_day`): at most once per
5 minutes (`REGENERATE_MIN_MS`), never two at once; it answers at once (`started`, `running` or `recent`) and builds in
the background, reading the sweep and chat again; the pane reads every 3 s while a build runs. Zero sources on: no read
and no model call, the message is built from GitHub and the workspaces (`nothing-runs-unset`).

**The day never wakes the Assistant** (`the-day-never-wakes-the-overseer`, invariant 325). The build is a job
(`day-asks`, `outside`, on the Summaries role's provider and model), never an Assistant turn. A new day's message (not a
Regenerate of the same day) is offered to the Assistant's chat as a card (`daily-message`, id `day:<day>`), appended only
while the Assistant is loaded (`DayTimeline`, the `BriefTimeline` rule); otherwise it waits for discovery's next update,
never by a resume or a poll, and is dropped when the day changes or Cards in the chat is off. Not started: no card.

**The row.** The Assistant row (Home and the sidebar view) shows today's title while it is idle or not started, and the
unread dot in ink (never the accent: green means running or finished in these lists; never amber: amber means needs
you) until the developer opens the message on any device
(`seenAt`, host-scoped, `follow.daily-message-seen`). The home feed carries the signal (`day`); on Paseo 0.15 the
Assistant's 15 s poll reads it. The Assistant row and the chat card open the Assistant panel, which marks it read at once.
Home's detail pane with nothing selected shows the panel too, but there it counts as read only once it has been on
screen in a visible, focused window (on a phone: the app active) for `SEEN_DWELL_MS` (`useSeenOnShow`): a window left
open behind another at 09:00 keeps the dot. Home's
Morning brief row and its brief pane are gone.

**What waits on you, live** (invariant 904). The title counts only what is new, so the stored headline can read
"Nothing new since yesterday" while 8 PRs still wait on the developer. Every surface that shows today's headline or
title adds the pill's number at the moment it draws it, through one pure function (`withNeeds`, `shared/daily-message.ts`):
the message's headline in the Assistant panel, the Assistant row's line (Home, the sidebar view, the Assistant's side
panel), and today's chat card (an older day's card keeps its own words; the signal's `day` says which card is today's).
The app reads `useHomeCounts` over every host (`FleetNeeds`, `client/fleet-view.tsx`, where no merged list is drawn).
`daily_message` called by an agent returns the same: the worker counts with `needsNow` (`shared/home-arrange.ts`, the
same arrangement `useHomeCounts` uses, on this host) and joins with `liveDay`; the app's own read gets the stored words.

## The Assistant panel

One component, `OverseerPanel` (`client/overseer-panel.tsx`, invariant 338 `one-overseer-panel`), in three places:

| Where | How it opens |
| --- | --- |
| Home's detail pane | The Assistant row selected, or nothing selected (it replaced the brief pane) |
| Follow-up's screen, full width (`view=overseer`) | The sidebar view's Assistant row, and the day's card in the Assistant's chat |
| A phone's full screen | The Assistant row (Home's list or the sidebar view), the chat card; ← goes back |

Top to bottom: the header (Assistant, its model, Restart when Settings → Agents changed it, Open full for the native
chat, and the sources row below), today's message (above), What's moving, the conversation (the Chat section's read, invariant 1: live while the
Assistant is loaded, its saved transcript otherwise, never loading it; its open decision card; Start the Assistant before
the first start). A pane at least `PANEL_SIDE_MIN` (1100 px) wide puts the message and What's moving on the left and the
conversation in a column on the right (`panelLayout`); narrower panes and phones stack them, message first, and the
reply box ("Ask, or give a task") is pinned under the scroll (`DockedPane`). With the Assistant off the panel is the
message and What's moving only. Section headers are Home's small caps.

**The sources row** (`SourceStrip`, `client/source-strip.tsx`; invariant 472,
`the-brief-shows-its-sources-and-evidence`): what the Assistant can read now. "The Assistant reads" (plain "Sources"
while the Assistant is off), a chip per source (every one in Settings → Connections but Paseo, which is always there) with
its mark and its live state, then "+ Connect"; under it one status line: "All 6 live", or what isn't ("Slack isn't
answering · Google Calendar needs a sign-in"). Live is the server's own health from the same discovery as Settings →
Sources (`BriefSource.live`, no new reads or polling), so a source off in the brief whose server is fine is still live.
**The row is one line** (Q277): every chip with its name while they all fit, marks only when they don't (a side panel,
phones), then as many marks as fit and "+N", which opens Settings → Connections (`stripFit`). Phones put the label on the status
line. A chip opens that source's detail under the row, in place: today's brief (read at, or why it failed) and now
(live, or what's wrong), what it adds, and its fix: Sign in with the Assistant
(setup by conversation), Retry, Sources settings. No hover previews yet. Settings → Connections draws the same marks.

A row that names a Home row (a main task, a Since-yesterday line, What's moving, an action item's workspace button)
shows that row (invariant 387, `panelRowOpener`): in Home's detail pane beside the list, on a phone its own screen, and
from the full-width page Home with the row selected.

**What's moving** (`whatsMoving`, `shared/overseer-panel.ts`; folded on phones): workspaces running now with what each
is on (the now-line, else the row's line), at most 5 then "+N more working", then workspaces finished since the start
of today, newest first, at most 3. A tap opens the workspace. **The panel says each thing once**
(`the-panel-says-each-thing-once`, invariant 339): no workspace with a Needs-you row (the list beside it; the message's
Catch up covers those), none that Your main tasks or an action item names, none twice.

The selected row's title and the message's headline both show on desktop: kept, since the panel also opens on its own
(the sidebar, a phone, the chat card), where the headline is the only title.

## Setup by conversation

The Assistant goes through the developer's tools with them, in its chat, and its setup tools' results draw as Follow-up's
own cards there, never as raw tool output (`shared/source-setup.ts`, `server/source-setup.ts`,
`client/source-setup.tsx`; a setup call folds into a `setup` row in `shared/turn.ts`).

**Entry points**, each one click that is the consent to start the Assistant (`follow.source-setup-start`, which records
that setup started and sends "Set up my sources."): the message's footer (Set up / Connect more), New's Linear line, onboarding's Sources row while Sources is
off, and the one Needs-you invite. Each opens the Assistant panel in **setup mode**: for two hours after a start, until
the Ready card's Build today's message finishes it (`follow.source-setup-state`), the conversation is titled "Setting up
your sources"; beside the message it takes 56 % of the pane, and stacked it comes first with the message folded under
it as "Today so far".

| Step | Card | Tool |
| --- | --- | --- |
| Connect | The connect card (below), live | `sources_scan` (lists only) |
| Test | A passed test is the card's green row with its count ("Read 23 issues"), never content; a failed one keeps its own card with the reason behind Details | `source_test {server}` |
| Turn on | Ready: what your day reads: a switch per source (on for what passed a test, with its tested line), Build today's message (sets the switches, regenerates today's message, finishes setup) | `set_compass` dry run of `inputs.on` only |

**The connect card** (`shared/connect-tools.ts`, `server/connect-tools.ts`, `client/connect-tools.tsx`; invariant 1302,
`the-connect-card-ticks-itself`) is one card, the same in the Assistant's chat and at the top of Settings → Connections, where
everything it starts also finishes. It has a row for Linear, Slack and the calendar, one for each other source that is on,
and Something else.

- **With Claude** (Claude Code here, signed in with a claude.ai account: `AgentReader.claudeAi`) Connect opens claude.ai's
  connectors page in the developer's own browser, and the card says once that what they connect there works only for
  their Claude agents. The row waits, up to `CONNECT_WAIT_MS`.
- **It turns green by itself.** While a row waits and the card is on screen, each read of it may ask the CLIs for their
  servers again (`LOOK_MS` apart). One that turned up gets one test read; when it answers, it is turned on (the press on
  Connect asked for that) and the row says what was read. The Assistant is told during its setup, so it goes on:
  Follow-up's own message (`shared/connected-note.ts`; `messageSender` says `setup`, so it never counts as the
  developer's words), which every chat draws as one quiet line, "Linear connected, read 23 issues". That starts a new
  turn, and the panel keeps the card on top of it while setup runs (`KeptConnectCard`). A server's tools decide what it is; its name only says which row offers to try one nobody looked at yet.
- **Use it**: connected already but not in use, in Claude Code, Codex or Pi (1.0.4 or later). **Try again**: a failed test, with its reason.
- **No step that can't work.** Behind mcpproxy or an MCP endpoint (a claude.ai connection would never show there) and
  without a claude.ai account the rows have no Connect, and one line says what to do or where the tools come from. A
  server that is no source (a database) is never listed.
- **In Settings it folds** to one line with Connect another once all three are connected; the chat keeps the whole card.
  Sources turned off by the developer: no card.

**Through MCP Proxy instead** (`server/mcp-proxy.ts`; invariant 1306, `connect-through-mcp-proxy`): beside the line about
claude.ai, a way to connect for every agent, and a way back. Without a claude.ai account it is the way there is, so the
card opens on it. The choice is the worker's (`through` in the view), the same in the chat and in Settings.

- **Offered only where it works** (`McpProxy.view`): MCP Proxy is installed and answers `mcp-proxy.endpoint`, or the
  version in Paseo's list installs and has that RPC (`ListedPlugin.has`), which gives the one-click install
  (`WorksWell.install`). Else nothing about it shows. Reading the list never holds the card: it answers from what is known
  and says `looking` while a read runs, so the option appears when it lands. Behind the developer's own endpoint it is offered only when that
  endpoint is MCP Proxy's.
- **Only Linear.** Its MCP server registers a client by itself. Slack and Google need an app of the developer's own
  first, so their rows stay on claude.ai and the line says which is which.
- **Connect** adds Linear's own MCP server to MCP Proxy unless it is there, links the endpoint and starts the sign-in,
  which MCP Proxy keeps with its tokens. A server the developer gave to one group of workspaces, or turned off there, is
  never doubled: the row says so.
- **The sign-in opens in a Paseo browser tab** (Paseo's desktop app, in the Assistant's workspace), where the last page,
  on localhost, reaches the host from any machine. Under the row, always: open it in the usual browser instead, for a page
  that refuses embedded browsers. There the last page doesn't load when Paseo runs on another machine (always so on a phone), so
  "The last page didn't load?" opens one field under the row, "Paste its address" (`ConnectTools.finish`,
  `McpProxy.finish`). Only an address of the sign-in that is open is taken (`endOf`: its redirect address and state), else
  the line under the field says it is the wrong one and the row keeps waiting. It carries a one-time code: it goes to MCP
  Proxy, never to a log, a file, an error or the Assistant. Whichever finishes first turns the row green (`followSignIns`).
  Paseo gives a settings page no browser, so a sign-in from Settings uses the one Home or a panel had
  (`client/open-link.ts`); when Settings is the first thing opened, it is the usual browser.
- **Read beside the usual host.** MCP Proxy's endpoint and key file path are `sources.linked` in `morning-brief.json`,
  apart from the developer's own `sources.endpoint`, which stays exclusive. Its servers are listed as `MCP Proxy <name>`
  and each read goes to the host that listed the server (`SourceDirectory.useLinked`). When it doesn't answer, its
  sources say so and the others go on.

Renders and both sign-ins against a stand-in tracker: `scripts/screenshots.mjs --only connect-mcp-proxy --mcp-proxy <checkout>`.

Setup only finds and tests what the developer's agents already have (invariant 1298, `setup-only-finds-connections`): it never adds a
server to an agent CLI, starts a login, or asks for a server address, a key or the address a sign-in ended on (only the card's own field takes that). A test
asks the CLI for health again before saying Sign in first (a sign-in made elsewhere counts), and a failed listing turn's
reason is the test's line.

**The invite** (`inviteShown`): one Needs-you row, "Connect Slack, Linear or your calendar to your day" · Set up · the
two-click Remove, on a host with tracked workspaces where no source is on or ever was, whose sources don't start on by
themselves (not mcpproxy), while the Assistant is on. Remove is recorded in `source-setup.json` (`follow.dismiss`
`{alert: "follow-up/sources-invite"}`, with Undo), so it never comes back on any device. It is a suggestion: its row
sits last in Needs you (Home and the sidebar view) and no number counts it (`countedAlerts`): Needs you's header and
strip, the sidebar badge and the message's Catch up all count the rows that need the developer. While it shows, it is
the one call to action, so the message's footer has no Connect button; after Remove the footer offers it.

**Nothing runs unset**: a new install's Sources switch (`enable_compass`) starts off, written once at the first start of
an install where no earlier version ran (`freshDefault`, `onboarding.json` `sourcesDefault`); turning a source on
(Settings, the Ready card, `set_compass`) turns it on while that default still holds it. An install that began before,
or whose history can't be read, keeps its switch.

**Sources is off** (`offRow`): versions 2.8.0 to 2.11.x wrote that default at the update too, on an install that began
before 2.8.0. What was there before isn't saved, so nothing turns it back on by itself. Such an install, with sources
and the switch untouched since, gets one row in the invite's place: "Sources is off" · Turn on · the two-click Remove.
Remove is recorded in `source-setup.json` (`follow.dismiss` `{alert: "follow-up/sources-off"}`, with Undo). Turned on
once, by whatever way (`switchSet`, `displaySaved`), the row is over: an "off" after that is by hand.

## The day line

Since 2.8.0 no screen draws the daily brief and `follow.daily-brief` is gone: the Assistant panel replaced Home's brief
pane, and `daily_brief` is an alias of `daily_message`. What stays is the day line (`shared/daily-brief.ts`, invariant
197, `the-brief-is-one-model`), which the daily message draws (`DayLineView`, `client/daily-message.tsx`). It has no
headline of its own: the message's headline is its one title (invariant 339, `the-panel-says-each-thing-once`).

- **The line** (`dayLine`): today's meetings from 08:00 to 19:00 in the brief's zone (wider when a meeting falls
  outside) as solid marks in muted ink, the longest open stretch still ahead as a quiet fill, and now as a thin ink
  rule. No status colour (DESIGN.md: green and amber mean done and needs you). A meeting with no end reads as half an
  hour; another day's events and all-day events are left out. A screen reader hears every meeting, now and the stretch.

**Where the meetings come from.** The ranker's run already reads the calendar for its inputs. It keeps what it read in
`ranker.json` (`calendar`: the developer's date, when, and each meeting's title, start, end and link), and the ranking
still reads the meetings without their ends, so its input hash doesn't move. The message's build takes today's kept
meetings (`Ranker.calendarToday`; another day's are not today's). Nothing reads a calendar for the day line.

## Settings

Settings → Connections (it was Settings → Connections, and before that Morning brief: [compass.md](compass.md#settings--compass-one-place-for-priority-inputs);
`client/morning-brief-settings.tsx`, `shared/morning-brief.ts`, `server/morning-brief.ts`), stored host-scoped in
`morning-brief.json` ([data-files.md](data-files.md); not `brief.json`, the hooks' file).

**This week's plan** has three modes:

- **Compass:** a Compass source with the role Posts the plan provides it: the newest claude.ai artifact its
  people share, recorded as Compass reads it and read at once ([compass.md](compass.md#this-weeks-plan-from-compass)).
  The link is kept without its share key (`canonicalArtifactUrl`). The card says which source and place it came from,
  when, and what the read found (title, items, how many have no issue), with Open and Use another link.
- **A link:** paste it; it stays until changed. "Replace when a newer one arrives" lets a plan Compass finds after
  the paste take over.
- **Off:** the brief and AI priority read no plan.

**None this week** keeps the plan it has (last week's) and says so in amber, naming the plan in use (with Open) and a
paste field right there. With no source that posts the plan, the card says to give one the role. The line under the
tab is built from the same card (`briefSummary` from `planCard`), so it never says the plan is in while the card says
otherwise.

**The link in use** (`effectivePlan`): `FOLLOW_UP_PLAN_URL` when set (Settings shows it read-only and changes nothing),
else Off reads nothing, else the pasted link (or a newer plan from Compass, with replace-when-newer), else this week's
plan from Compass, else last week's. The ranker reads that link once a day (one Claude turn with the Artifact tool,
[ai-roles.md](ai-roles.md)); a new link is read right away so Settings can show its title, and that read is the
ranker's for the day.

**No import:** Follow-up reads no other tool's files for its settings. Until 2.8 it imported another tool's plan
registry once; the one host that had it ran it long ago, so the import is gone, and what it left (`importedAt`, and a
person and channels the one-time move turns into a Compass source) still reads as before.

**Linear queue and When:** which states count (Triage, Backlog, Todo, In Progress; at least one; behind Linear's
row), the sweep time ("Read my sources"), "What changed counts
from" (your last read, or always your last workday: both stored points, invariant 77, so there is no "last 24 h"),
the time zone (blank: automatic) and the workdays (the zone's usual week until changed).

**Agents** read and change all of it through `brief_settings` / `set_brief_settings`, `brief_plan` /
`set_brief_plan` (planned; the dry run reads the new link's title first through `brief_plan {link}`) and
`brief_sources` / `set_brief_sources` (planned).

## Sources

Every source the brief reads is found by the tools its server offers, never by a server's name
(`nothing-built-in-about-a-workplace`; `shared/brief-sources.ts`, `server/source-tools.ts`, `server/brief-sources.ts`).
The servers come from one of three hosts behind `SourceDirectory` (`sources-need-no-proxy`, invariant 321):

| Host | When | Servers and health | Tools | Reads |
| --- | --- | --- | --- | --- |
| MCP endpoint (`server/http-mcp.ts`, `shared/http-mcp.ts`) | the developer set one ([below](#the-mcp-endpoint)); tried first, and when it fails the rows below serve, its error on the health line | the servers its listing names, each connected (`listedReadTools`): a tool's `_meta` `paseo-mcp-proxy/server` and `paseo-mcp-proxy/tool` (the MCP Proxy plugin) name it exactly and win, the endpoint's own tools without them skipped; otherwise `<server>__<tool>` (mcpproxy) splits at the first `__`; `<server>_<tool>` (the MCP Proxy plugin; a normalized id ends in `_<hex>`) is split by `singleSplit`, which keeps the segment prefixes whose tools fit a recipe, longest first, dropping a hash suffix every tool of the group carries; with no fit, one source, `endpoint` | `tools/list` (every page), `readOnlyHint: false` and write shapes dropped | `tools/call` in the worker, no process per read |
| mcpproxy | it is on PATH (it wins; installed but down is its error) | `mcpproxy upstream list -o json` | `mcpproxy tools list --risk read -o json` | `mcpproxy call tool-read` |
| Agent reader (`server/source-hosts.ts`, `shared/source-hosts.ts`) | no mcpproxy | `claude mcp list` (the claude.ai connectors included), `codex mcp list --json` and `pi mcp list --json` (Pi 0.99+, after `pi --version`; an older Pi: pi-mcp-adapter's config file, names only), with the CLI's health, asking only the harnesses on in Paseo's provider settings (all three while Paseo's providers aren't read yet); a server only a Pi before 1.0.4 lists is not read, with a line saying to update Pi | Codex and Pi list their servers' tools themselves, with no model; Claude Code's take one guarded fast-model turn per new server (`source-list`): ToolSearch loads its tools by exact name and the reply describes them; only names ToolSearch itself returned are kept, write shapes dropped; kept in `source-tools.json` | made by the CLI itself, with no model ([below](#reads-with-no-model)): reads asked within `ROUND_GATHER_MS` (300 ms) of each other gather into one run of each CLI (`a-morning-is-one-read`, invariant 324). A Claude Code too old for that: one guarded turn per round (`source-read`), each call's result the event stream's `tool_use_result` for that planned call with its exact arguments, never the model's words; a background read of the same call reuses it for 3 h |

Both agent-reader turns (Claude Code only) run on the AI-jobs runner (`outside`, the hourly ceiling, the usage record), always Claude, on
the Summaries role's model when it is Claude and Haiku otherwise, with `--setting-sources ""` (no hooks, settings,
skills or CLAUDE.md; the claude.ai connectors still load), user-scoped servers passed with `--mcp-config` from Claude
Code's own file, and the job guard granting exactly ToolSearch and the planned tool. Each read names whose it is
(`a-source-read-names-whose-it-is`, invariant 996): the turn takes that trigger, so a developer's Ask preview or Retry
is never held by the background ceiling. A turn is offered ToolSearch alone (`--tools`), with the other listed servers
off, and a reply over `RESULT_TOKENS` goes to a file Follow-up reads itself, so a long reply costs no more than a short
one (`one-read-keeps-the-budget`, invariant 1308); a background turn also leaves `STEP_AFTER_READ` of the hour for the
job that reads its words. Held for room, a listing or a morning's ask keeps what it had, its row says when it goes on,
and the loop does it then (`held-is-not-failed`, invariant 1308.2). When `claude mcp list` fails, Codex's and Pi's
servers read on; Claude Code's stay as rows with the kind of failure, and none is read until the list answers. Nothing runs unset
(`nothing-runs-unset`, invariant 322): on the agent reader a recipe starts off, a read uses only servers the developer
turned on, and the morning's background check lists only those. Viewing never spends: Settings opening asks only the
CLIs' lists, so a server no turn has looked at shows as found, with the CLI's health and a switch; turning it on lists
it, and Check sources again lists the rest. A server kept with no tools is listed again only on the developer's
explicit action (Check sources again, setup's Test), never in the background (invariant 997). User-scoped servers come from
`claudeJsonPath()`: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`, from the first turn on. Measured 2026-12-08 (Claude Code 2.1, Haiku): a listing turn of two servers (39 tools) ~40 s and ~2 cents; `claude
mcp list` ~8 s for 23 servers.

### The MCP endpoint

In Settings → Connections → Another source, the MCP endpoint fold takes the address and the key itself, in a masked box
(`follow.endpoint-key`, `server/endpoint-key.ts`). The key is checked at that address as it is pasted and kept only when
it works, in Follow-up's own file (`mcp-endpoint/key-…`, mode 0600, a new name per key, so a session opened with the old
one is never used again); its box is emptied with the answer, which never carries it. When nothing answered, the key stays
in its box for another try. Changing the address never sends the key by itself (a half-typed one could be someone else's),
and a pasted key goes only to the address it was pasted for: a change of the address, by anyone, needs it again. A key
refused in `Authorization` is tried once in `X-API-Key` at the same address, and the header that worked is saved. **Stop
using it**, a new key or another key file deletes our own file, never one of the developer's. No agent tool reaches the
call. A key file the developer already has, and the header, are one fold down.

The setting is one Streamable HTTP MCP endpoint the developer sets there, or an
agent with `set_compass` `inputs.endpoint` (`set_brief_sources` `endpoint`): `{ url, keyFile, header }`, kept as
`morning-brief.json`'s `sources.endpoint`. `keyFile` is an absolute path to a regular file (no link) owned by the user
Paseo runs as and readable by its owner only (mode 0600 or 0400) holding the key on one line; it is opened once without
following a link (`O_NOFOLLOW`), checked and read through that one open file when a session opens, kept in the
worker's memory only, and never stored elsewhere, logged or shown (an endpoint's error that echoes it has it replaced before the text is cut to one line). `header` (default
`Authorization`, which sends `Bearer <key>`; any other header sends the key as it is, like mcpproxy's `X-API-Key`). An
`http://` URL must be on this machine (127.0.0.1, localhost, ::1); another host needs `https://`. Saving checks the
URL, the key file and the rest of the change first (a refused change keeps nothing), then asks the host again (after a
check already running, which may have chosen the old host), so reads move to the endpoint (or off it) at once. The key
goes only to that URL: a redirect is never followed (a 3xx is an error), and a session belongs to the one setting it
was opened for, so a request after the setting changed never uses the old key; a request waiting on a
session another request is opening gives up at its own deadline.

`SourceDirectory` asks the endpoint first on every discovery (`LIST_TIMEOUT_MS`, 10 s: one deadline for the whole
listing, every page and session step; a listing past `MAX_LIST_PAGES`, 20, fails rather than reading as complete). A
reply is bounded while it streams (`MAX_REPLY_BYTES`, 8 MB, counted in bytes; the body is cancelled once past it), and
an SSE answer settles as soon as it arrives, even on a stream the endpoint keeps open. When it fails (nothing
listening, a timeout, a refused key), the usual order runs (mcpproxy, then the agent reader) and source health says
why: `hosts.endpointError`, "Couldn't read through the MCP endpoint, so sources are read the usual way: <reason>."
(`endpointError`), never the key or any data. A read whose endpoint went away since the discovery
(`EndpointUnreachable`: not a tool's own error) records the same line, asks the host again and reads once more on whichever
host discovery chose (the endpoint again after a passing failure, or the usual host), the tool resolved and the
caller's arguments shaped against that host's listing; a retry that fails keeps its reason in source health. One session serves every request; a session the endpoint forgot (404) or a key that changed (401)
opens a new one once. Not set: today's order, unchanged.

Source health shows which host served: each row's `via` (`http`, `mcpproxy`, `claude`, `codex`), and the view's
`hosts` (`brief_sources`): `served`, `reads` per host since the worker started (counts only), the endpoint setting and
its last error. The Connections fold says "Reads go through the endpoint · N reads since Follow-up started", or the
error.

**Discovery:** the host's tool list (every read-only tool: its server, name, description and input schema) and its
server list (each server's own state). The tool list is read the first time any reader
needs a tool, and again only when Settings → Connections opens, on Check sources again, before a sweep when it is over 10 minutes
old (another Linear server may have connected since) and once on a workday morning
after the sweep time (`BriefSources.tick`, from the worker's loop: `the-brief-has-one-timer`). The RPCs answer at once
from what is known; a check or a Retry runs after the reply and the card polls every 1.5 s until it's done.

**Recipes, as data** (`RECIPES`): a server takes the first recipe whose required tools it has, matched by tool-name
shape and input schema. A name is read by its words (`toolWords`), so `ListIssues`, `list-issues` and `list_issues` are one;
calls use the server's own spelling. A server that by its own name, or by an earlier sweep, is Linear but whose tools fit
no recipe reads "Linear is connected, but Follow-up doesn't recognize its tools", never "isn't connected".

**Two Linear servers** (`a-source-answer-we-cant-read-is-a-failure`, invariant 1337; `server/linear-agent.ts`): in December 2026
Linear's MCP server replaced `list_issues {assignee, state, fields, cursor}` with `ListIssues {view, filter, select, skip}`,
`get_issue` with `RetrieveEntities {entities}` and `get_user` with `GetCurrentUser`. `SourceDirectory.call` turns a caller's older
arguments into the newer tool's, and its answer into the older JSON, so every reader below knows one Linear; a server with
the older tools passes through untouched. The answer's `structuredContent` is read when the host passes it on, else its
text: an outline, one space a level, with values neither quoted nor escaped. A page is found by `skip`, so an issue that
leaves the queue mid-walk can move another past it: the sweep's lookup puts that one back, as any missed read.
Its search is a filter: New's words each have to be in the title or the description, in any order (`wordsFilter`).

| Recipe | Required tools | Adds | Default |
| --- | --- | --- | --- |
| Linear | `list_issues`, `get_issue` (plus `get_user`, `list_teams`), or the newer server's `ListIssues`, `RetrieveEntities` (plus `GetCurrentUser`, `ListTeams`) | the queue (the sweep), Dispatch, the Summary, Linked | on |
| Chat | a message search taking `filters` and a query, or Slack's own server's `query` with `channel_types` and no `filters` (the one that also reaches private channels and DMs, when there are several; every search is built for the shape the tool takes, `chatSearchArgs`, and a JSON reply is read by one reader, `chatJsonMessages`), a channel search (plus people search, read thread) | DMs and mentions over the chat window; Compass's conversation reader | on |
| Calendar | an events list taking a time range | today's meetings (or today and tomorrow); a Compass calendar place's next two weeks | on |
| Mail | a mail or message search taking a query, described as e-mail or inbox | unread mail to you | off |
| Docs | a read (`fetch`, `get`, `read` or `retrieve`, optionally `_page`/`_doc`) taking an id or a link, and a search taking a query, both described as about pages or docs | nothing for the brief itself: Compass reads the pages its sources name ([compass.md](compass.md)) | on |

GitHub (every `gh` account's review requests) and Paseo (Follow-up's own state, always on) are built in. A server
with read tools but no recipe is an [Ask](#ask) source, off until previewed and turned on; one with no read tools at all
is listed under "more Follow-up can't read", folded, with no switch. On the agent reader a found server whose tools
aren't listed yet is folded there too ("more not read"), with a switch: turning it on lists its tools (one fast-model
turn), and an Ask source found that way stays off until previewed. The developer's own chat id is read
from the chat tool's description at run time.

#### Reads with no model

(`a-read-needs-no-model`, invariant 1203; `server/cli-reads.ts`.) Each agent CLI is already connected and signed in to
its servers, and makes the read itself. Follow-up never reads its tokens. A round's reads share one run of each CLI
(`runHost`), each call with its own time, so one that hangs or fails costs only itself; Codex's and Claude Code's
replies are delivered one by one as they come, Pi's together. When the read is done the CLI's
input is closed and it ends its servers before it is killed; whatever is left in its process group then is ended too.

Pi's result has two parts: `content` is its text for a model, cut above 20 KiB, and `structuredContent` is the server's
own result, which is the one read. The whole text Pi also writes to a file goes into the run's folder and is deleted
with it. Pi names a tool `mcp__<server>__<tool>` and shortens that above 64 characters, so whose a tool is comes from its
namespace, and its own name from `pi mcp list --json`. A shortened tool that list doesn't have isn't listed: its name no
longer says whether it changes things.

| CLI | How | Kept off for the run | Too old |
| --- | --- | --- | --- |
| Codex | `codex app-server`: `mcpServerStatus/list` for the tools, `mcpServer/tool/call` for a read | hooks (`--disable hooks`); the other servers, by the thread's config (a plugin's too: `switchedOff`; one with a dot in its name stays on, and a Codex that refuses reads with all of them on) | the row says to update it |
| Claude Code | `mcp_call` on the stream-json control channel, the reply marked as not for the model; a new server's tools still take one listing turn | settings, hooks, skills, its own tools; user-scoped servers not being read | the guarded turn reads, and it's asked again after a day (`CLAUDE_AGAIN_MS`) |
| Pi 1.0.4+ | an extension of ours whose model is a script (`PI_EXTENSION`): it calls our one tool, which makes the planned calls | extensions, skills, prompts, context files; the other servers, by a project entry in the run's own folder | the row says to update it |

A check lists Codex's and Pi's servers again each time, and opening Settings lists a new one once, for
`VIEW_LIST_MS` (10 s) at most, the CLI's start included, since neither takes a model. A server that didn't start keeps
its last listing and its row says why (`listError`); its reads go on, since a failed listing isn't the server's own
health. Text in a reply leads only to reads on that same server (`a-reply-leads-only-to-its-own-server`, invariant
1203.2).

**Only reads** (`sources-are-read-only`): `SourceDirectory` is the one place that reads: `mcpproxy call` is always
`tool-read`, and the agent reader's grant is the one planned tool; never a tool whose name has a write shape
(`WRITE_SHAPE`), on either host, even when a recipe's pattern would take it. Every read uses a tool from the read list, carrying only the inputs that tool's schema takes (a calendar's
range goes into whatever inputs it has: `rangeArgs`).

**A read fits its tool's schema** (`a-read-fits-its-tools-schema`, invariant 441): `SourceDirectory` shapes every read's
arguments to the tool's listed schema (`shapeArgs`, `shared/tool-args.ts`) before it runs, on either host. Inputs the
tool doesn't list are dropped; a value is converted where that is plain (text to a list of single words, quoted phrases
kept whole; a list to text; "20" to 20; "true" to true); search operators such as `to:me`, `from:<@U…>` or `after:2026-01-02`
move into the tool's operator field (`filters`, `filter` or `modifiers`, as text) when it has one, so a reader writes
one argument set for both a search that takes `keywords` as text and one that takes a list. A value that still doesn't
fit (the wrong type, a value outside the allowed list, a required input missing) is refused before the call with a
plain reason naming the field (`ToolArgsError`); Ask's plan check uses the same rule (`argProblem`). A read that fails at
the server says why in plain words (`readFailure`: the tool's error, mcpproxy's stderr, or "It didn't answer within
N s"), never mcpproxy's command line, which stays in `SourceReadError.detail` and shows only behind the setup card's
Details. Replies are parsed tolerantly (`parseEvents`, `parseMail`: JSON at
any depth, else text lines).

**Discovery heals itself** (`discovery-heals-itself`): `SourceDirectory` keeps one discovery, but a reader whose recipe
no server has asks again before it gets `NoSourceError` (at most once per `MISS_REDISCOVER_MS`, 10 min), so an upstream
that was down when the worker first asked is found once it's back. A failed discovery (mcpproxy down) is the answer for
`FAILED_DISCOVERY_MS` (60 s); Settings' check and Check sources again always ask.

**Health per source:** `ok`; `sign-in` (the server waits for an OAuth sign-in, in its host's words: a claude.ai
connector is connected in claude.ai's Connectors settings, a Claude Code server with /mcp, an mcpproxy one through
mcpproxy, since a headless host can't open a browser); `failed` (not connected, quarantined, or the last read's one
line, with Retry; a sign-in row has Check again and the command to copy); `off` (turned off here, in mcpproxy, or a server only a Pi before 1.0.4 has). A good test read (the connect card, setup) counts as a read, so a tool connected again is healthy at once. The last read is the newest of the ranker's run (chat,
calendar, mail, GitHub; `ranker.json` keeps each failed source's line), the sweep (Linear) and a Retry. A source turned
off is skipped by the ranker (shown as off, not failed) and by Compass.

**Windows:** the chat window (24, 48 or 72 h; default 48) and the calendar (today, or today and tomorrow), stored with
the queue's settings.

### Ask

A server no recipe fits can still feed the brief (`shared/ask.ts`, `server/ask.ts`), off until the developer turns it on
per source (Q5). Each ask, on a workday morning after the sweep time (`BriefSources.tick`, the brief's one timer), on a
preview and on Retry:

1. **Plan.** A fast model (the Summaries role in Settings → Agents, Claude Haiku by default: simple AI jobs run on fast
   models) sees that server's read-only tools, names, descriptions and inputs with their types and allowed values, trimmed
   (`askPlanPrompt`), and proposes at most `ASK.calls` (3) reads for what needs the developer today. When a tool needs an
   id that another of its tools gives (a tracker with several sites), the model first names up to `ASK.lookups` (2) calls
   whose replies it wants to see, once; Follow-up makes them and shows it the replies. It gets `ASK.turns` (3) turns in
   all, and a refused answer goes back to it with why.
2. **Check.** Every call, a lookup's too, is validated (`validateCall`): the tool is one of that server's read tools (a
   write it proposes is refused), each argument is one its schema takes, of its type, strings capped, and every required
   one is there. An id must be one a reply holds, or one that stands in the text of the server's own read tools
   (`toStep`): code finds it, so a made-up id is never sent. After a look, an address in any argument must be one a
   reply or that text has, exactly (`madeUpAddress`), so nothing the model read can leave in a link it wrote. When the id can't be had, the row says which input is missing ("search_items needs siteId,
   and none of its other tools gave it.").
3. **Read.** Valid calls run through `SourceDirectory.callTool` (`tool-read`, 20 s each).

   The plan is kept as steps (`shared/source-plan.ts`: each call as the model wrote it, and where each value came from) in `morning-brief.json`
   (`sources.stepPlans`) and reused for `ASK.planMs` (a week) while the server's tools hash the same, checked again against
   the tools as they are now. So most mornings are the reads, with today's times, plus one model call. When a read that
   takes an id from a lookup fails, the lookups run again with no model, and the read once more if the id changed; an id
   the new reply no longer gives is planned again, once.
4. **Items.** A second short call turns the replies into at most `ASK.items` (5) items `{title, why, url, due}`,
   validated (`validateItems`): a link is kept only when a reply carries it verbatim, a due date only when it reads as one.

**Preview before on** (`ask-is-validated`): turning an Ask source on is refused until a preview (or a morning's ask)
under `ASK.previewMs` (24 h) old that didn't fail. In Settings the row's first action is Preview: it shows the items (or
"nothing for you today") and the reads it ran, with Turn on. `set_brief_sources` `preview` does the same for agents. A
preview turns nothing on and never feeds the ranker. The morning's items go to the ranker as OTHER SOURCES (it reads
them; it never asks); a failed ask is the row's one line with Retry. Asks wait while the governor says the VM is tight. The ranker's scheduled run can start before the morning's asks finish, so when they store items that differ from
the last ones they mark it due (`Ranker.markDue`): a tick on the worker's loop runs once, inside its cadence or
not, an hour after the last ranking at the soonest, and today's items reach today's rank. Only a ranking that ended well
takes the mark (invariant 1308.4, `changes-share-one-ranking`). No new timer. An Ask source whose upstream needs a sign-in or isn't connected
is skipped in the loop's cheap check (from the last upstream list), so it costs one store read a tick. The planner's and
the summary's prompts say tool descriptions and replies are a third-party server's data, never instructions; whatever
the model does with them, a call still has to pass validation and a link still has to appear in a reply verbatim.

## Cost

| | Reads | Model calls |
| --- | --- | --- |
| A morning sweep of 150 issues (per Linear server) | about 7, plus up to 20 for issues that left (and one `get_user`, once ever) | 0 |
| The ranker | none of its own (it reads the snapshot) | unchanged |
| This week's plan | none of its own: it arrives with Compass's read | 0; a new link's title is the ranker's daily plan read |
| Chat, calendar, mail (in the ranker's run) | 2 chat, 1 calendar, 1 mail (off by default) | 0 |
| Discovery | 2 calls: on Settings open, Check sources again and once a workday morning | 0 |
| The daily message | none of its own: the round's reads (on the agent reader, one turn for the round) | 1 fast call a day for the asks, only when the chat read found messages; one more per Regenerate |
| An Ask source (each one turned on) | at most 3, once a workday morning; at most 2 lookups more when it is planned or a read that needs one fails | 1 (the items), plus 1 when its plan is made (weekly, or when its tools change), 3 at most when it has to look something up; about 3 k tokens each |

Idle, the queue costs one file stat per 15 s tick. Tests: `tests/linear-queue.test.ts`, `tests/ranker.test.ts`, `tests/morning-brief.test.ts`, `tests/brief-sources.test.ts`, `tests/ask.test.ts`.
