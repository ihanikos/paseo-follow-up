# Wait for checks

Agents often find out when CI finished by polling GitHub: `gh pr checks --watch`, `gh run watch`, or a `while`/`sleep`
loop around `gh pr checks`, `gh pr view` or `gh api`, every few seconds, often inside a background shell or a Monitor.
Each loop spends the developer's GitHub budget, the same 5000 points an hour Follow-up, gt and every other agent share.
Follow-up already reads every tracked PR, so it tells the agent instead. GitLab merge requests work the same way, from
the reads Follow-up already makes through `glab` ([prs.md](prs.md#reading-gitlab-merge-requests)); a wait only on
GitLab merge requests goes on while GitHub is off.

## The tool

`wait_for_checks({ prs?, minutes?, cancel? })` (RPC `follow.wait-for-checks`, `server/wait-for-checks.ts`). Every root
agent gets it: the main agent, contributors and untracked root agents; recovery sessions don't. It acts only on the
caller's own workspace (the caller is `context.agent.id`; there is no `agentId` input).

1. `prs` are URLs (a GitLab merge request's too), `owner/repo#N`, `host/group/project#N` or numbers; none means every open PR of the caller's workspace. A GitHub PR of the
   caller's that Follow-up doesn't follow yet is registered through `register_pr`'s own path first (its stack can be
   fixed with `register_pr` later).
2. It records one watch per PR (`server/check-watches.ts`, `check-watches.json`) and nudges the caller's workspace
   (`engine.nudge`): one read of its due PRs, where each watched PR is due once after its wait began, usually a probe.
   It waits at most `ANSWER_READ_MS` (8 s) for that read.
3. It answers at once: a PR that already merged, closed, conflicts, failed, or whose checks already finished
   (seen running and finished, or a head quiet for `WATCH_SETTLE_MS`) is answered in the reply, and its watch ends.
   The rest are "waiting": the agent ends its turn.
4. After that, every engine pass judges the watches of the workspaces it read (`CheckWatches.evaluate`, from
   `Engine.afterPass`). A verdict is one `checks` message on the queue (invariant 36), sent after the agent's turn:
   - all checks passed on the current head, every required one included;
   - which required check never reported while nothing runs (a draft's gate, a check only a label starts, a fork's
     unapproved run), and how many passed;
   - which failed, with their names, what still runs and the PR's checks link, as soon as a read shows it, required or
     not;
   - no check failed and only Graphite's own is left, which waits for the PR below (`stack-waits`);
   - merged, closed, or a merge conflict, whichever comes first;
   - a check cancelled with nothing newer, a required one or one that kept a required check from reporting, once nothing runs and the head has been quiet 3 minutes;
   - Follow-up couldn't read the PR's full status for 10 minutes (`unread`, `WATCH_UNREAD_MS`): it says so and stops, never silence;
   - in a queue joined by a label (invariant 1239.2), checks passing isn't the end: the wait goes on until the PR merges,
     has been out of the queue for a minute (`WATCH_OUT_MS`; a landing takes the label off seconds before it reads
     merged), the queue can't merge it, or only an approval is missing. One the queue already couldn't merge when the wait
     began is said after 10 minutes (`WATCH_RETRY_MS`): the agent may have just pushed the fix. While the workspace's
     main agent has that repair or gets it (`queueRepairer`, `server/tasks.ts`), any other agent is told so and to start
     nothing (invariant 1225);
   - the time limit ran out (3 h by default, at most 12 h, like Wait's jobs).
5. One-shot: a verdict, the PR leaving the workspace, or `cancel: true` ends the watch. Asking again for the same PR
   restarts its clock. Asking again after a green result, with the same head and no new run, is answered at once with
   that result, and the wait goes on for what comes next ([rule](#rules) `a-result-is-told-once-and-a-merge-always`).

Only a read made after the watch began decides anything about checks (`watchVerdict`, `shared/check-watch.ts`): an older read may
predate the agent's push. Merged is final, so any read of it counts. A closed PR can be reopened, so "closed" needs a read made after the wait began: the wait gets it one check (`Github.recheckClosed`, retried like any failing read). "All passed" needs the checks to have been seen running on that head, or the head to have
been quiet for `WATCH_SETTLE_MS` (60 s), because right after a push GitHub can list a head with no check suites yet.
Quiet is measured up to the last read that worked (`Github.askedAt`), never up to now: while reads fail or wait for
GitHub's limit, nobody knows whether new checks started.

### Reviews

The watch is about checks. Review comments keep flowing through repairs (Auto-send on) or Needs you (Auto-send off);
the watch doesn't fire on them. An agent waiting on checks with Auto-send off isn't working on review comments anyway,
and the developer decides when those go out.

## Rules

- **Waiting for checks adds no GitHub read** (`waiting-for-checks-adds-no-github-read`). The watch reads nothing
  itself: it judges the observations the engine's passes already made. A watched PR counts as due at the running-checks
  cadence (`watchedSince` in `dueForRead`, `shared/poll.ts`): once after its wait began, then at most every 30 s (2 min
  once checks run past 10 min), as a probe unless the probe sees a change, and never past the reserve or for a merged
  PR; a closed one is checked once per wait. Guarded by `tests/wait-for-checks.test.ts`. A wait on a PR in a label queue makes that queue's own narrow
  read run every 15 s instead of 30 s (invariant 1239, [prs.md](prs.md#label-queues)).
- **A requested verdict reopens an unloaded agent** (`a-requested-verdict-reopens-an-unloaded-agent`, renamed from
  `a-watch-never-wakes-a-closed-agent`). Paseo's `closed` means the runtime was unloaded (idle cleanup, shutdown or
  provider retirement). The requested verdict still arrives once: sending reopens it. A running agent waits for its
  turn to end. An archived workspace, archived agent or gone agent cancels, checked again when the message goes.
  This and a scheduled task's message are invariant 1's requested-message exception; automatic nudges, repairs,
  briefs and auto-sends still never wake an unloaded agent.
- **A coordinator's PR is watched for the coordinator too** (`pr-events-go-to-the-pr-owner`). A PR in the caller's
  `prRoutes` (its coordinator also registered it, [workspaces.md](workspaces.md#tasks-obligations)) gets a second watch
  under the coordinator's agent and workspace. The caller keeps its own and ends its turn as usual; the reply and its
  message name the owner ("With Docs coordinator, who gets the repair; merges are yours."), and what that message told
  the main agent isn't repeated by its roll-up. Guarded by `tests/pr-routing.test.ts`.
- **A waited-for failure is sent once** (`a-waited-for-failure-is-sent-once`). When the agent waiting is the main agent,
  Auto-send is on and a repair batch carrying this PR's checks task is queued or out, the repair is the one message and
  the watch ends quietly (`coveredByRepair`). The same goes for a PR's own agent that has its repair
  (`a-repair-goes-to-the-prs-agent`), until that repair is out: a wait it starts after that is about a rerun, so it
  hears the result. With Auto-send off, or a contributor waiting, the watch sends it.
- **Checks belong to the current head** (`checks-belong-to-the-current-head`, invariant 152). A pass, a failure or a
  conflict is reported only for results read for the PR's head at a read asked after the wait began. The full read and
  the probe ask for the rollup's commit (`commits(last:1){commit{oid}}`) beside `headRefOid`; when they differ (after
  a push GitHub's commit list can still end at the old head) `parsePr` reads the checks as not reported yet
  (`checksRunning`, `checksPending`, `checksHead` naming the other commit), so the message, Needs you and the PR row
  all keep waiting, and the commit catching up is a change the probe sees. A head with no check that counts
  (`checksSeen` 0; a skipped or neutral review bot doesn't count) never passes on the 60 s settle: the watch waits for
  checks on that head, or 10 min of quiet (`WATCH_NO_CHECKS_MS`), then says "no checks ran on <head>". Actions can
  create a run 88 s or more after a push (#375's shape). `observedAt` is when the query was sent,
  not answered, so a read in flight across the agent's push predates the watch. A verdict held for a running turn is
  checked again when it goes: if the PR's head moved meanwhile it is dropped and the wait goes on to the new head (the
  agent's own new wait, or the old one re-armed until its limit). Guarded by `tests/checks-head.test.ts`.
- **A result is told once, a merge always** (`a-result-is-told-once-and-a-merge-always`, invariant 876.4). The green
  result (`passed`, `queue-waits`) an agent last heard of a PR is kept with its head (`told` in `check-watches.json`, 3
  days): when its message arrives, or when the tool's reply says it. A later wait of that agent carries it (`heard`).
  While the head stands and no new run was seen (`stillHeard`), the reply repeats the result, says what the wait goes on
  for (`heardText`), and lists the PR in both `done` and `waiting`. Then only a merge, a close, a conflict, a failure,
  or checks finishing on a new head or in a new run sends a message; its time limit ends it silently, since the reply
  named it. Any other verdict clears what was heard, so green after a failure is news. A green held for a busy turn is
  dropped when that turn's own call already said it. The other half: a wait ends with its first result, so a merge after
  a green one used to reach nobody. Every merge of a workspace's PR now rides on its main agent's next turn
  ([workspaces.md](workspaces.md#tasks-obligations)), and one its own wait told isn't repeated there. Guarded by
  `tests/merges-told-once.test.ts`.
- **Only the newest run of each check decides it** (`superseded-runs-never-decide`, invariant 497). The rollup lists
  every run on the head: a PR opened with a label gets one from `opened` (no label yet) and one from `labeled`, and a
  re-run or another push event adds more, all under the same check names. `parsePr` keeps one entry per check, the
  newest (`latestChecks`, `shared/latest-checks.ts`: the workflow run's id between two runs, since job ids don't follow
  the runs; within one run the job's `databaseId`, then `startedAt`, a queued one beating a finished one). A newer run
  that skipped the job or was cancelled replaces only what was created before it. So the older run's failure, or its cancellation by the newer run, never ends a wait while the newer
  one is queued. A check is its name and the workflow it belongs to (outside Actions, its app): two workflows' jobs of
  one name are two checks, and the wait ends as passed only when both passed. The Pull requests page, Rerun failed
  checks and GitLab's jobs read through the same helper. Guarded by `tests/superseded-runs.test.ts`,
  `tests/an-older-run-hides-nothing.test.ts` and `tests/checks-by-workflow.test.ts`.
- **A cancelled check is never a failed one** (`a-cancelled-check-never-failed`, invariant 855). Each check's newest
  run is judged by one rule (`checkVerdict`, `shared/latest-checks.ts`). A newer run that cancels an older one leaves
  the older run's jobs cancelled, including a job only the older event runs, and before the newer run lists its own
  jobs every check reads cancelled: a cancel with a newer run of that check, or of a check that isn't required, says
  nothing. A required check whose newest run was cancelled with nothing newer (a `timeout-minutes` limit, a
  hand-cancel) is its own answer: once nothing runs and the head has been quiet `WATCH_CANCELLED_SETTLE_MS` (3 min) the
  wait ends with "1 check cancelled on <head>: build", which names `rerun_checks`. SKIPPED and NEUTRAL are reported and
  never failed. Guarded by `tests/cancelled-checks.test.ts`.
- **"Passed" needs every required check** (`passed-needs-every-required-check`, invariant 1170). Agents merge on this
  message, so it never says "all checks passed" while a required check is missing on the head. When a run is cancelled,
  the required job that needs the cancelled one is never listed under its name, so nothing runs and nothing failed. With
  another check cancelled, `parsePr` names that one in `cancelledChecks`: rows say "Check cancelled", Rerun offers it
  and the wait ends with "1 check cancelled". A cancelled check whose workflow has a newer run on the head doesn't count
  (a draft's run, cancelled when the PR is marked ready). With none cancelled the wait ends with `unreported`, which says
  what is true and names the check (`missingChecks`): "3 checks passed on <head>. Required check live hasn't reported and
  nothing is running, so GitHub still blocks the merge." The gap between a job and the one that needs it looks the same for a few seconds, so
  that waits for 60 s of quiet after checks were seen running on the head, 3 min when none were, and 10 min when the
  head lists none. Guarded by `tests/cancelled-checks.test.ts`, over every mix of results.
- **A wait ends when only the stack is left, and a failure is told at once**
  (`a-wait-ends-when-only-the-stack-is-left`, invariant 876.5). Graphite's check on a PR above an open one is in progress
  until the PRs below merge. `parsePr` keeps it in `checksRunning` and `checksPending`, so no other reader sees "passed",
  and names it in `stackChecks` only when its name, its title, the missing workflow run and the open PR below prove it.
  With nothing else running (`runningChecks`), `watchVerdict` judges the head as finished, by the same settle times, and
  a pass is `stack-waits`; "all checks passed" stays news for after the merge below. A failure ends the wait at once and
  names up to 5 checks that still run. It is kept like a green result (`told`), so a new wait on that head only speaks
  again for another failure, a rerun that failed or the end of the rest, and a repair that was already out doesn't
  silence that (`repairTellsMore`). A queued failure is dropped as heard only when the agent was told of every check it
  names, and that the rest finished if it says so. A wait keeps the kinds an older version doesn't
  know in its own `told`, since one unknown `heard` would make that version drop every wait. Guarded by
  `tests/waits-on-stacked-prs.test.ts`.
- **The tool call owns its own verdict.** While the call answers, its watches are `answering` and passes skip them, so a
  verdict in the reply isn't also messaged. A worker that stops mid-call clears the flag on load.

## PRs Follow-up can't see

An untracked workspace, a PR in another forge, or a reference that doesn't resolve: the tool says so and names the way
on. On Paseo 0.17+ (`server_info.version`; there is no feature flag) that is Paseo's own `subscribe_change_request`;
otherwise "end your turn and check it once later". Follow-up never adds a second poller for them.

### Why not Paseo's watch for everything

Paseo 0.17's `subscribe_change_request` messages an agent after its turn when a check fails, all pass, a comment or
review arrives, or the PR merges or closes. It reads every watched PR on the host every 15 s in one aliased GraphQL
query (`PaseoWatchedChangeRequests`, up to 25 PRs, with checks, the last 100 comments, reviews and review threads).
Measured with `rateLimit(dryRun: true)` on that query shape against public PRs (2026-11-22): **1 point for 1 PR, 1 for
5, 6 for 25**, so about 240 points an hour while any PR is watched and about 1440 an hour at 25. Follow-up already
reads every tracked PR, so answering from those reads costs nothing extra, while a Paseo watch would add a second
15 s read of the same PR and a second failed-check message beside the repair.

## The polling nudge

The provider hook already runs on every PostToolUse (no matcher), so the nudge costs no new process. When a shell
tool's input (`Bash`, `Monitor`, Codex's `exec_command`, any tool named like a shell or terminal) polls GitHub for CI,
`pollsGithub` (`server/agent-hook.mjs`) adds context telling the agent to stop, call `wait_for_checks` and end the
turn. It matches a watch command (`gh pr checks --watch`, `gh run watch`), or a `gh pr checks|view|status`,
`gh run list|view` or `gh api` (graphql, pulls, check runs, check suites, statuses, actions runs) together with a
`while`/`until` loop, a `sleep N`, `watch -n`, `setInterval` or `time.sleep(`. A single `gh pr checks`, and a `for`
loop that reads each PR once, aren't polling. `pollsGitlab` does the same for glab: a watch
(`glab ci status --live`, `glab ci view --wait`), or `glab ci status|view|get|list`, `glab mr view` or a `glab api`
read of pipelines, jobs or merge requests inside a loop; the nudge (`pollNudgeGitlab`) names glab's commands.

**The polling nudge never blocks** (`the-polling-nudge-never-blocks`): it is context, never a `block`, and comes at
most once per turn (`pollNudged` in the turn's hook state). Tracked agents and untracked root agents get it.
False-positive check: 11 polling shapes and 13 non-polling ones written for the test (fictional repositories),
0 misses and 0 false positives (`tests/wait-for-checks.test.ts`).

SessionStart adds one line for root agents (`checksLine`): don't poll, call `wait_for_checks` and end the turn. A
GitLab workspace's turn-start text uses `checksLineGitlab` (`checksLineFor`); where the line sits in the static
system prompt instead, it still names GitHub's commands.

## Files

- `shared/check-watch.ts`: the watch record, `watchVerdict`, `coveredByRepair`, `parsePrRef`, the message text.
- `server/check-watches.ts`: `CheckWatches` (the store, `evaluate`, the `checks` queue channel).
- `server/wait-for-checks.ts`: the tool's answer (`waitForChecksAnswer`), `hostWatches`, `unseenAdvice`.
- `server/agent-hook.mjs`: `pollsGithub`, `pollsGitlab`, `pollNudge`, `checksLine`; `shared/agent-text.mjs`: `pollNudgeGitlab`, `checksLineFor`.
- Tests: `tests/wait-for-checks.test.ts`, `tests/waits-on-stacked-prs.test.ts`, `tests/merges-told-once.test.ts`, `tests/unread-prs.test.ts`; the live check `scripts/check-wait-for-checks.mjs`.
