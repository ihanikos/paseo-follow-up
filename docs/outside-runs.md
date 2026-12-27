# Outside runs

Another plugin's run in a workspace, read by Follow-up and shown where the developer already looks: the agent line,
Needs you, the brief card and agents' reads. Progress (1.17 on, proven against 1.19.2) is the first and, today, only reader. Follow-up only
reads: it never writes the other plugin's files, runs its scripts or calls its tools
(`an-outside-run-is-read-only`).

The developer-facing page is [progress.md](progress.md), "Using Follow-up with Progress". This page is the contract.

## The shape

`shared/outside-run.ts` holds the generic shape every reader returns (`outsideRunSchema`):

- `plugin`: the owner's name ("Progress"), used in ids and words.
- `title`, `now` (its ticker, else its working ticket), `done` and `total` (non-skipped tickets only, as Progress counts).
- `asks`: the open questions, each with the owner's own id (`Q1`), options, recommendation, mode, `askedBy`, `askedAt`, and
  `answeredThere` (answered in the owner's own UI and on its way to the agent; null otherwise).
- `stuck`: blocked tickets that aren't only waiting on another unsettled ticket, and items the agent set stuck.
  Overdue is not computed.
- `outputs`, `finished` (outcome and time, or null), `agentId`, `startedAt`, `updatedAt`.

The workspace stores the latest reduced run as `w.outsideRun` and the developer's answers to its asks as
`w.outsideAnswers` (`outsideAnswerSchema`: the question, its `askedAt`, the answer with its delivery, and `comeback`).
Nothing else from the file is kept.

## Reading Progress

`server/outside-runs/progress.ts` (`ProgressReader`) and the pure core in `shared/progress-run.mjs` (ported from
Progress 1.17.1 and checked against 1.19.2, MIT; see THIRD_PARTY_NOTICES.md):

- **Where.** A workspace's folder is the nearest directory with a `.git` entry above any of its root agents' working
  directories (`findRoot`, from the agent list the tick already holds). Its run file is
  `~/.local/state/paseo-progress/<basename(realpath(root))>-<sha1(realpath(root))[0:8]>/progress.jsonl`.
- **Strict parse.** Every line is `{v:1, ts, by?, ws?, type, …}`. A malformed line is skipped. A line version other than
  1, or an event type 1.19 doesn't have, is an unknown format (below). 1.19's progress reports (`ticket.update`'s
  `progress`, `eta`, `detail`) are checked as Progress checks them and shown nowhere.
- **Per workspace.** Progress 1.17's rule: a workspace sees its own lines (`ws`) plus the folder's lines from before it
  forked. A workspace that never wrote a line sees the folder's run unless that run was left behind (carried on by a fork,
  or finished after any fork). Only the latest run counts. A differential run against Progress's own `workspaceView`
  agreed on 20,000 random files.
- **When.** On the tick that already observes the workspace (`Engine.applyOutside`): one `stat` per workspace, a read
  from the last offset only when the file moved and only grew (`a-rewritten-run-file-reads-whole`: another inode or
  device, a shrink, an mtime change at the same size, or changed bytes just before the offset read it again from the
  start; Progress 1.19 replaces the file whole when a newer ticker or progress report replaces the earlier line), and a write to the state only when the reduced run changed (compared by identity, then by value once). The
  reader keeps only each workspace's latest-run lines. Dormant workspaces aren't read. A turn end re-reads its agent's
  workspace at once.
- **answers.json.** `~/.local/state/paseo-progress/answers.json` is a strict array of
  `{root, workspaceId, questionId, askedAt, answer: {choice}|{words}, state: queued|held|sent}`, read (cached by stat)
  only while a run has asks. A file of any other shape turns off only `answeredThere` and the pre-send re-check
  (Settings says so); the run still shows. `settings.json`'s `questionMode` is read for Settings.

### Unknown format

`an-outside-run-turns-off-when-unknown`: a run file Follow-up can't read with certainty turns the reader off for the
host until the worker restarts. Every Progress item, the agent line and the run line disappear, and Settings → Agents
says "Progress's file format changed, so Follow-up stopped reading it." It never guesses at a newer format.

## Where it shows

| Surface | What |
| --- | --- |
| Agent line (`shared/now.ts`) | Source `run`, before `stated` while the run is open (`an-open-run-speaks-before-a-stated-milestone`): "Ticket 03: Coupon field · 2 of 6 done". A finished run reads "Progress run finished · 4 of 4 done" after `task`, only until the agent's next turn. States: "Waiting on your answer to Progress Q1", "Q1 answered in Progress · goes at turn end / sent to the agent / held there", "Stuck · Ticket 04". |
| Needs you (`shared/attention.ts`) | Each open ask as a question, id "Progress Q1", in the same answer flow as Follow-up's own; each stuck item as `stuck` ("Stuck · <ticket>", "From Progress · <text>"). An ask answered in Progress counts nowhere. |
| Brief card, finish flag | They count open outside asks: never the stated-nothing line beside one (`briefCardShown`, `flagHeadline`). |
| Home row (`shared/headline.ts` `flagHeadline` with the run) | A finish beside an ask answered in the owner's UI reads "Q1 answered in Progress"; a finished run on a Finished row says it once: "Finished · Progress run · 4 of 4 done" (`runWork(run, false)`). |
| Follow-up's pill (`client/pill.tsx`) | `the-pill-leaves-an-owners-asks-to-its-own-pill`: while the owner is installed and enabled (`OutsideRun.ownerOn`, from Paseo's plugin list through the worker's shared read, re-read at most every `PLUGIN_LIST_TTL_MS`, `OutsideRuns.refreshOwner`, invariant 501), the pill's items, count and stepper leave its asks and stuck items to the owner's own pill (`withoutOwnerItems`, `ownerPillShows`); with the owner disabled it lists them. An uninstalled owner's runs show nowhere. |
| Copy, Put in chat | The owner's own text (`answerTextOf`): "Q1 A", never "Follow-up answer Q1 (…". |
| Activity (`shared/activity.ts`) | The run's start and finish in the owner's name (`runActivity`). |
| Remove's toast | "Removed Progress Q1. Progress still shows it open; …" (`follow.dismiss` returns `owner`, `removedMessage`). |
| Settings → Agents, Home's notice | Words from the owner's name (`runsSettingsCopy`, `runNotice`); the notice shows once per host (Display `notices_seen`, which `set_display` merges). |
| `workspace_status` | `outsideRun`: its line, `openAsks` (with `answeredThere` and the delivery state of an answer sent from Follow-up) and `stuck`. |
| `inbox_list` | A row's `outsideRun`: `work`, `openAsks`, `stuck`. |
| `workspace_now` | The agent line above. |

## Answers

`server/outside-answers.ts`, wired in `server/engine.ts`:

- **Send** queues the owner's own message through Follow-up's queue (kind `answer`, `ref.askedAt` set), to the agent that
  asked (`a-message-is-saved-before-sent-and-arrives-once`): "Q1 A", "Q1: words", or "Q1:\n…" for several lines; a note
  on a pick goes as "Q1 A" with the note on the next line. The agent records it in Progress as it would its own answer.
- **Right before it goes**, the queue re-reads the run and answers.json (`resolveOutside`): if Progress already shows an
  answer (given in its own pill or panel) or the ask left the run (the agent recorded one), the send is dropped with
  "Answered in Progress". One decision is never answered twice.
- **Delivered**, the ask leaves Needs you. If the agent's next turn ends and Progress still shows it open, it comes back
  once for that delivery: "Your Progress Q1 answer was sent; Progress still shows it open" (`comebacks`). Only a turn that
  started after the answer left counts, and never one that only compacted (`a-turn-answers-only-what-it-had`). **Send again** there sends the recorded answer once more, its pictures included (from
  `answer-images/`). A picture no longer kept stays out, and an answer that was only pictures is then refused, with why.
- **Remove** hides it in Follow-up only and sends nothing (invariant 59); it is keyed by `askedAt`, so a re-ask comes back.
- **Refusals.** Not open in Progress, answered there, already answered, or (for an agent) its own ask or its own
  workspace's main role's ask.
- `answer_question`, `dismiss_item`, `dismiss_question` and `follow.answer-question` take "Progress Q1"
  (`QUESTION_REF`).

## What agents hear

Only while the agent's workspace has an open run and the switch is on. The worker writes the run onto each tracked
agent's `scopes.json` entry (`run: {plugin, open, asks, sameIds}`, plus `runFile`, where the run file is or would be
before a run starts, `server/scopes.ts`); the hook and the turn-end
event read it.

- **The run line** (`runOpenLine`, `shared/agent-text.mjs`), said only when it changes: at every SessionStart, then on
  the first prompt after the run opens or closes (a close says `runClosedLine` once; a run that's gone because the
  switch went off says nothing). While a Follow-up question and a Progress question share an id, it adds that a bare
  "Q1 B" could mean either (`runSameIds`). Recorded per agent in `hook-state/run-line-<agent>.json`, shared by every
  path: Claude Code and Codex get it from the hook, other providers in their next Follow-up tool result or their
  turn-end message, whichever comes first. Budget (`tests/tool-budget.test.ts`): at most 70 tokens at open (69 today),
  20 at close, 0 on other prompts.
- **Asked elsewhere.** An open ask from this agent counts as asked at every turn end, so it gets no `needs_you` nudge
  (`one-decision-one-card`). The hook also re-reduces the run file when it moved during the turn, so an ask made through
  Progress's catch-all tool or its shell command counts before the worker's next read.
- **Bookkeeping turns** (`a-bookkeeping-turn-asks-nothing`). A turn whose only change was the run's own (ticket moves,
  activity, deliverables, finish) gets no sync reminder and no nudge. Told by the run file moving during the turn while
  the working tree's fingerprint (`git status --porcelain=v2 --branch` plus each changed path's size and mtime,
  `treeFingerprint` in `shared/turn-checks.mjs`) stayed the same and no Follow-up tool ran; never by tool names. The hook
  takes the print at UserPromptSubmit and Stop; the worker takes it at turn start and end for providers without the hook
  (`server/outside-runs/turn-print.ts`). A run file that didn't exist at the turn's start reads as absent (`RUN_ABSENT`),
  so the turn that starts the run and asks counts too (found by the real-agent check,
  `scripts/check-progress-proof.mjs`); facts that couldn't be read (a stat error, no git) are never bookkeeping.

## The switch

Settings → Agents → "Show Progress runs", on by default (`agents.json` `enable_outside_runs`, stored only when off;
`follow.set-outside-runs {progress}`, agent tool `set_outside_runs`; `agent_settings` shows it as `showProgressRuns`).
The row shows only once a Progress file was seen on this host. Off: Follow-up stops reading Progress; at the next tick
every Progress item and line disappears. Progress is untouched either way.
