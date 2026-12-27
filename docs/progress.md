# Using Follow-up with Progress

[Progress](https://www.npmjs.com/package/@stevecastaneda/paseo-progress) is another Paseo plugin: it keeps a run of tickets for a
workspace, with its own panel, pill, questions and settings. With both installed, Follow-up shows each workspace's
Progress run where you already look, and never changes Progress. This page says what shows where, who owns what, how
answers travel, what agents are told and how to turn it off. The server side is [outside-runs.md](outside-runs.md).
Proven against Progress 1.17.1 and 1.19.2.

## What shows where

| Where | What you see |
| --- | --- |
| **Agent line** (the panel's agent card, Home rows, the phone) | The run's ticker or working ticket and its count: "Ticket 03: Coupon field · 2 of 6 done". An idle agent waiting on a Progress question says "Waiting on your answer to Progress Q1"; one whose question you answered in Progress says "Q1 answered in Progress · goes at turn end" (or "sent to the agent", "held there"); a blocked ticket says "Stuck · Ticket 04". A finished run says "Progress run finished · 4 of 4 done" until the agent's next turn. |
| **Home row** | On a row whose word is already Finished, the run is named once: "Finished · Progress run · 4 of 4 done". A turn that asked through Progress never reads as stating nothing. |
| **Needs you** (Home, the panel, Catch up, the phone) | Each open Progress question as a question card titled "Progress Q1", in the same count as Follow-up's own, answered with the same card. A blocked ticket, or one the agent set stuck, as "Stuck · Ticket 04: Payment retries" with "From Progress · <why>" under it and Open chat. Overdue tickets stay on the agent line. |
| **Brief card in the chat** | "Waiting on your answer to Progress Q1" instead of "It didn't say what it needs from you." |
| **Follow-up's pill** | While Progress is installed and enabled, Progress's own pill lists its questions in the chat, so Follow-up's pill leaves them out. With Progress disabled, Follow-up's pill lists them, since nothing else in the chat would. |
| **Activity** | "Progress: Checkout coupons started" and "Progress: Checkout coupons finished", with the run's own outcome. |
| **Settings → Agents** | Under While a question waits for you: "Progress questions follow Progress's own setting: Work around." Under What Follow-up does by itself: the Show Progress runs switch. |
| **The first time** | Home's notice line, once per host: "Progress runs show here now", with Settings and Got it. |

Not copied: the ticket list, stages, estimates and history stay in Progress's panel. Progress's outputs aren't shown
yet (they need the workspace view's cards).

## Who owns what

| Thing | Owner | Follow-up's part |
| --- | --- | --- |
| Run, tickets, stages, estimates, % done, deliverables, history | Progress | Shows the current ticket and count |
| Progress questions and their mode | Progress | Lists and answers them across workspaces, with Progress's own message |
| Progress's pill, panel, settings, skill, chat rows | Progress | Nothing |
| PRs, repairs, tasks, Needs you, Home, Catch up, Assistant, Compass | Follow-up | — |
| Follow-up's questions and their mode | Follow-up | — |

## Answering, all four ways

| You answer in | What happens | Progress shows | Follow-up shows |
| --- | --- | --- | --- |
| Follow-up (Home, the panel, Catch up, the phone) | Follow-up queues Progress's own message, `Q1 A` or `Q1: <words>`, to the agent that asked | Q1 open until the agent records it, then answered | Sending, then gone from Needs you once delivered |
| Progress's pill or panel | Progress queues it, by its own setting | Its own states | "Q1 answered in Progress" on the agent line and a Finished Home row; out of Needs you and every count |
| The agent's chat, typed | The agent records it | Answered | Gone once Progress says so |
| Both, by accident | Right before Follow-up's message goes, it reads Progress's answers again and drops its own | Answered once | "Q1 answered in Progress" |

- **Copy** and **Put in chat** give Progress's own text (`Q1 A`), so a pasted answer closes the question in Progress
  too. A note on a pick goes on the next line.
- **An answer that never lands comes back** once: if the agent's next turn ends and Progress still shows the question
  open, Needs you says "Your Progress Q1 answer was sent; Progress still shows it open", with Retry.
- **Remove** hides a Progress question or stuck item in Follow-up only and sends nothing; the toast says Progress still
  shows it open. A new ask of the same question comes back.

## What agents are told

Only while the agent's workspace has an open Progress run and the switch is on, one short line, said only when it
changes (at session start, then on the first prompt after a run opens or closes): keep tickets and questions in
Progress, ask each decision once with Progress's own ask while the run is open, and leave Follow-up's milestone out. An
open Progress question counts as asked at every turn end, and a turn that only moved the run (ticket updates, finish)
gets no turn-end reminder. Nothing in Follow-up's standing instructions changes. Details:
[outside-runs.md](outside-runs.md#what-agents-hear).

## Turning it off

Settings → Agents → **Show Progress runs**. Off, Follow-up stops reading Progress and every Progress
item, line and notice disappears at the next tick; answers you already sent keep going. Progress is untouched either
way. Agents turn it off or on with `set_outside_runs` (a plan first, then confirm).

It also turns itself off:

- **Progress uninstalled**: its runs show nowhere.
- **Progress's file format changed** to one Follow-up doesn't know: Follow-up stops reading it, the switch says why, and
  Home's notice says "Follow-up stopped showing Progress runs" once.
