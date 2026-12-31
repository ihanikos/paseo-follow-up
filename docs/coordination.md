# Coordination: helping the main agent split work well (design, not built)

Status: research and design, 2026-12-15. Step 1 shipped in #853; step 2's lanes and hot files are built (docs/workspaces.md, Lanes and hot files); step 3's PR routing is built (docs/workspaces.md, PR routing); hand-offs that link their task are built (docs/workspaces.md, Hand-offs link their task); the rest is not built yet. Code names in this doc that don't exist yet are
written without backticks.

The idea: when a main agent records its tasks in Follow-up, Follow-up tells it how to run them, sized to the work. A
few tasks: do them, or start one or two agents. Many: start coordinators that run their own agents. Follow-up also
supplies what makes that safe: an owner for every task, warnings about files that several pieces of work touch, a
time limit on hand-offs, and a count of how often the main agent gets interrupted.

This doc covers what the research says, what our own runs show, where I disagree with the idea, the design, a
before → after table, and what ships first.

## What the research says

Primary sources, read 2026-12-15:

- Anthropic, [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) (ANT-RES)
- Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) (ANT-BEA)
- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) (ANT-CTX)
- Claude Code, [Subagents](https://code.claude.com/docs/en/sub-agents) (CC-SUB) and [Agent teams](https://code.claude.com/docs/en/agent-teams) (CC-TEAM)
- Cognition, [Don't Build Multi-Agents](https://cognition.ai/blog/dont-build-multi-agents) (COG-1, 2025) and [Multi-Agents: What's Actually Working](https://cognition.ai/blog/multi-agents-working) (COG-2, 2026)
- LangChain, [How and when to build multi-agent systems](https://blog.langchain.com/how-and-when-to-build-multi-agent-systems/) (LC)
- Cemri et al., [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) (MAST)
- [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296) (SCALE)
- [AI Agent Pull Requests on GitHub: Frequency, Structure, and Merge Conflict Rates](https://arxiv.org/abs/2607.04697) (PR-CONC) and [AgenticFlict](https://arxiv.org/abs/2604.03551) (PR-FLICT)
- OpenAI Agents SDK, [Agent orchestration](https://openai.github.io/openai-agents-python/multi_agent/) (OAI-SDK)

### When splitting work pays

- **Broad, independent directions.** In Anthropic's research system, a lead agent with 3–5 parallel subagents beat a
  single agent by 90.2% on breadth-first questions, and cut research time by up to 90% (ANT-RES).
- **When the extra tokens are what you're buying.** On ANT-RES's browsing benchmark, token use alone explained 80% of
  the difference in results.
- **Verbose side work.** A subagent fits "when a side task would flood your main conversation with search results,
  logs, or file contents you won't reference again" (CC-SUB). Even COG-1 credits Claude Code's subagents with keeping
  investigation out of the main history.
- **Clean-context review.** A reviewer catches more when it shares no context with the agent that wrote the code
  (COG-2).

### When it hurts

- **Cost.** Agents use about 4× the tokens of a chat, and multi-agent systems about 15× (ANT-RES).
- **Coding.** Coding has "fewer truly parallelizable tasks than research" (ANT-RES). "For sequential tasks, same-file
  edits, or work with many dependencies, a single session or subagents are more effective" (CC-TEAM).
- **Parallel writes.** "Conflicting write actions typically produce far worse outcomes" (LC). "Actions carry implicit
  decisions, and conflicting decisions carry bad results" (COG-1). COG-2's 2026 conclusion: multi-agent systems work
  "when writes stay single-threaded".
- **Merge conflicts.** When agent PRs open at the same time were replayed as real merges, 19.8% to 41.7% conflicted
  (PR-CONC). Across 107K simulated agent PRs the rate was 27.67%, and bigger PRs conflicted more (PR-FLICT).
- **Strong baselines and sequential work.** Once one agent already succeeds more than 45% of the time, adding agents
  makes results worse. Sequential planning dropped by up to 70% under independent agents (SCALE).
- **Information lost at every hand-off.** Everything a child needs has to be squeezed into a message (SCALE, CC-SUB).
  A discovery one child makes doesn't reach the others unless the manager passes it on (COG-2).
- **Common failures.** Seven open multi-agent systems failed 41% to 87% of the time. The top causes were repeated
  steps, not noticing a task was done, ignoring the spec, and checks that were missing or shallow (MAST).
- **Over-spawning.** Anthropic's early lead agents started 50 subagents for simple questions and distracted each other
  with too many updates (ANT-RES).

### How to brief a child, and how results come back

- **Give each child four things:** an objective, an output format, the tools and sources to use, and clear boundaries.
  Short briefs led children to duplicate each other's work (ANT-RES).
- **Be exact about the goal, the boundaries and the output, and leave the method to the child.** Managers who
  over-prescribe "backfire when the manager lacks deep codebase context" (COG-2). This settles the disagreement
  between ANT-RES (detailed briefs) and COG-2 (broad questions).
- **Fork the context for a child that decides things.** Give a reviewer a clean slate (COG-1, COG-2, CC-SUB).
- **Send results back as a short summary plus pointers to files.** A summary should be about 1–2K tokens (ANT-CTX).
  Larger work goes in files the parent can open: "pass lightweight references back to the coordinator" (ANT-RES).
- **Keep the plan in a file, not only in context.** Then a fresh agent can pick up where another left off (ANT-RES).
- **Treat a report as data, never as orders.** A child's report carries no authority (CC-SUB).

### How big the tree should be

- **Scale with the work.** "Simple fact-finding requires just 1 agent with 3-10 tool calls, direct comparisons might
  need 2-4 subagents… complex research might use more than 10 subagents with clearly divided responsibilities"
  (ANT-RES).
- **Teams of 3–5.** That's the starting size, with "5-6 tasks per teammate". Fifteen independent tasks need about
  three teammates, not fifteen (CC-TEAM).
- **Add depth only when a delegated task splits again.** Claude Code allows three levels below the main conversation
  by default (CC-SUB). Agent teams can't nest at all (CC-TEAM).
- **Put a hub that checks results at each level.** With a central coordinator, errors grew 4.4×. With independent
  agents they grew 17.2× (SCALE). The working shape is "map-reduce-and-manage": a manager splits the work, children do
  it, the manager puts it together (COG-2).

### Where the sources disagree

- **Whether to build multi-agent systems at all.** ANT-RES says yes. COG-1 (2025) said no, and COG-2 (2026) softened
  that to "yes, if writes stay single-threaded". LC reconciles them: split reading freely, keep writing in one place.
- **How much context a child gets.** A summarized brief (ANT-RES, CC-SUB) or the full context (COG-1, COG-2). COG-2
  splits the difference: full context for children that decide, none for reviewers.

## What our own runs show

These are counts and shapes only, from one orchestrator's day on this repository (2026-12-14 and 15).

| What happened | Count |
| --- | --- |
| Agents one orchestrator started in a day | about 30 |
| PRs merged in one day | 31 |
| Those PRs that edited the same numbered list in AGENTS.md | 18 of 31 |
| Those PRs that edited the same 19.7k-line screenshot script | 10 of 31 |
| Merges of main into a PR branch to resolve drift (2 days) | 56 |
| CI reruns | about 21 |
| Invariant numbers renumbered after a collision, despite a claims ledger | 4 in one day |
| PR events and agent reports routed to the one main agent | all of them |

Follow-up's own store has the same shape:

- 327 of 371 workspaces have no open tasks, 27 have one or two, and 19 have three or more.
- Two workspaces have twelve or more open tasks.
- 61 of 174 open tasks name an agent other than the main one (`workingAgentId`).

So most workspaces need no coordination advice at all, and the few that do are the long-running orchestrators.

Three things cost us the most, and none of them was too few agents:

1. **Shared write hotspots.** One numbered list and one huge script turned parallel PRs into one serial queue: merge
   main, renumber, rerun CI. A claims ledger only moved the collision from git into a file.
2. **Hand-offs that went quiet.** An agent ended its turn without reporting, and nobody noticed until the
   orchestrator looked.
3. **Everything went through the main agent.** Every check result, every report and every merge was a context switch
   for one agent. That's the "bloated main agent" the developer saw. More depth only helps here if reports stop at
   the coordinator instead of passing through to the main agent.

## Where I disagree with the idea

1. **Task count is the wrong measure. Independence is the right one.** The research is consistent: coding work splits
   badly when the pieces touch the same files, and once one agent does well, more agents make results worse (SCALE).
   Ten tasks that all edit AGENTS.md are one lane, not ten. Follow-up should size its advice by **lanes**: groups of
   tasks whose files don't overlap, counted from the files they declare and the files their open PRs change. The
   count of tasks only sets an upper bound.
2. **"Agents running agents running agents" should stop at two levels below the main agent.** A coordinator earns its
   place when its area splits again (CC-SUB) and when it absorbs that area's events and reports, so the main agent
   doesn't have to. A third level adds hand-offs, and every hand-off loses information (SCALE, COG-2). Claude Code's
   default limit is three levels. Follow-up's advice should say two and let the developer raise it.
3. **Don't build claims as a Follow-up feature.** Our ledger existed to hand out the next number in one shared list.
   The fix is to stop needing a number: use slug ids (AGENTS.md already uses some), split the list by subsystem, and
   regenerate generated lists at merge instead of committing hand-merged copies. Follow-up's generic part is
   warning about files several open PRs touch ("AGENTS.md is in 4 open PRs"), not handing out numbers.
4. **The biggest win is routing, not advice.** The main agent was overloaded because every event landed on it. Advice
   text alone doesn't change that. Sending a PR's check results and repairs to the agent that owns the PR does.

## The design

Everything below goes into things Follow-up already has: tasks (`update_obligation`, `workspace_status`), the
hook's turn-end lines, the task rows on the panel, and Settings → Agents. It adds no new screen or concept.

### 1. Advice sized to the work, said once at the moment it matters

The advice follows the existing rule for where agent text lives (invariant 208): a rule that matters only once a
field is set goes in the tool's reply. So the advice goes in `update_obligation`'s reply `note`, and only when a write
moves the workspace into a different size band. It isn't in the session text and isn't repeated every turn. Most
workspaces (327 of 371) never hear it.

The bands are counted in lanes, with the open-task count as a cap. The thresholds are data in a settings file, not
controls on a screen.

| Band | When | What the note says (draft, about 60 tokens each) |
| --- | --- | --- |
| Solo | 1–2 lanes | "Do these yourself. Start a subagent only for read-heavy side work whose result you need back as a summary, or for a clean-context review." |
| Team | 3–5 lanes | "Start one agent per lane (up to 3), each owning its tasks: pass workingAgentId. Keep the edits to shared files yourself, or give them to one lane. Brief each agent with the goal, its boundaries and the output you want back." |
| Coordinators | 6+ lanes, or lanes in several areas | "Give each area a coordinator in its own workspace. It owns that area's tasks and PRs and runs its own agents, at most one level below it. Reports stop at the coordinator; you keep the goal, the questions to the developer, merges and Done." |

Every note ends the same way: "The developer's own instructions win." That covers developers who already run their own
orchestration rules, and resolves the conflict between two sources of advice without a separate switch.

When files overlap, the note names them: "AGENTS.md is in 4 open PRs and 2 tasks: give its edits to one owner, or
land them in one PR after the rest."

### 2. Making it safe

**One owner per task.** This exists already as `workingAgentId`. The change is in the advice: a task handed to
another agent is `waiting` with that agent recorded, never "working" without one. Task rows already show the owner's
live state (invariant `a-task-only-says-working-when-its-agent-is`).

**Files each task touches.** `update_obligation` gets an optional field, touches, a list of paths or globs. Follow-up
adds the files that open PRs already change (it reads those for the Pull requests page). Two tasks with different
owners whose files overlap are in the same lane, and `workspace_status` says so. A **hot file** is a file in three or
more open PRs or owned tasks. That threshold is data.

**A time limit on hand-offs.** There are two layers, and neither wakes an agent:

- **At the source.** When an agent named as a task's owner ends a turn without updating that task, its Stop hook adds
  one line: "Task T4 is yours: update it (done with evidence, or waiting with what you wait on) before you stop." The
  agent is warm at that moment, so this is the cheapest point to fix a quiet hand-off. Today's per-agent due list
  (`dueByAgent`) only reaches agents in the same workspace, so it has to cover owners in other workspaces too.
- **The backstop.** If the task's owner is idle, closed or archived and the task hasn't changed in 30 minutes (a
  number in data), the main agent's next turn-end line names it: "Hand-off quiet: T4 · <agent> idle 30 min, no
  update." It uses the same due-by-fact nudge path, with the same caps: at most 3 tasks, each at most twice.

**What the main agent keeps.** The goal, the task list, questions to the developer, merges (the developer's or their
delegate's), Done, and putting the final result together (LC, ANT-RES). Everything else can have another owner.

### 3. The main agent's own load as a signal

Follow-up already receives `agent.turn_started` for every agent, and its inbox classifier already reads what started
each turn (`turnPrompt`). From that it can count, with no new reads, **the turns started for the main agent in the
last hour, by source**: the developer, another agent's message, a Follow-up message (a batch, an answer, a check
result, a scheduled task). It also counts **hand-offs waiting**: open tasks whose owner isn't the main agent.

- **Agents** see this in `workspace_status` as a load object with the last hour's count by source and the hand-offs
  waiting. When agent messages pass a threshold (data, default 12 an hour), the next `sync_workspace` reply gets one
  line, at most once an hour: "14 of the 20 messages you got this hour came from other agents: give each area a
  coordinator so its reports stop there."
- **The developer** sees one more phrase on the main agent's line in the workspace view, only above the threshold:
  "20 messages in the last hour · 14 from agents". It uses plain words, with no new term and no new chip.

**Routing PR events to the PR's owner.** This is the change that actually lightens the load. Follow-up already
records who registered each PR (`server/pr-owner.ts`). Check results from `wait_for_checks` and repair batches for that
PR would go to its owner when the owner is a live root agent in another workspace, which is what a coordinator is.
The main agent would get one line in its next turn-end roll-up: "3 PRs green, 1 failing (with Docs coordinator)".
Merges stay with the main agent. The advice tells it to turn on auto-merge when it approves a PR, so a green PR
doesn't need another turn. See question 1 below.

### 4. Agent tools and the developer's view

Agent parity holds: every switch the developer has is also a tool.

- `update_obligation`: the new touches field, and the band note in the reply.
- `workspace_status`: a coordination object with the band, the lanes (their task ids and owners), the hot files, the
  load and the quiet hand-offs.
- `set_feature` / `set_agent_setting`: the switch and the thresholds. The developer gets a screen for the switch; the
  thresholds are edited by an agent or in the file.

On the developer's side:

- **The panel's Agent's tasks** stays one folded line, plus "· 4 with other agents" when there are some. Opened, the
  rows are grouped by owner. Each owner shows as its agent's title and live state, with the line already used today:
  "Docs coordinator · working · 3 of 5 done".
- **A coordinator's own tasks** live in its own workspace, so the developer sees the tree by following the owner link
  to that workspace. There's no new tree screen. This matches the "one fleet Home" direction.
- **Hot files** show as one line in the tasks fold, and only when there are some: "AGENTS.md is in 4 open PRs".

### 5. Is it a setting? Yes, one switch, and it covers only the words

The developer's lean: on by default, one switch, thresholds as data rather than UI. I mostly agree, with one
change.

- **On by default.** Agreed. The note costs about 60 tokens at a band change and nothing otherwise. The workspaces
  that never pass Solo never hear it.
- **One switch.** Agreed: a row in the feature registry (`shared/features.mjs`, one switch per big feature, invariant
  242), shown in Settings → Agents, inside Keep tasks moving, as "Give tips to an agent that runs other agents". Off removes the notes and the load line from what agents
  read, and nothing else.
- **My change: the switch covers the advice only, never the facts.** Task owners, quiet hand-offs, hot files and the
  load count stay on, because they describe what is actually happening and the developer's view needs them. They
  aren't advice. A developer who runs their own orchestration rules turns the tips off and still gets the safety
  mechanics.
- **Thresholds as data.** Agreed. They're in agents.json and editable by `set_agent_setting`, with no screen for them.
  A screen for "lanes per band" would be a new term in the UI.

## Before → after

| Today | After | Where |
| --- | --- | --- |
| Tasks record work; nothing advises how to split it | The `update_obligation` reply carries one note when the work changes band (Solo, Team, Coordinators), counted in lanes | tasks |
| `workingAgentId` is optional and the hand-off is invisible until someone looks | A handed-off task is waiting with an owner. The owner's Stop hook asks it to update the task, and the main agent gets a line about a quiet hand-off after 30 min | tasks, hook text |
| Shared files collide silently; a hand-run ledger hands out numbers | touches on tasks, plus the files open PRs change, gives hot files, named in the note and in `workspace_status` | tasks |
| Every check result and repair goes to the main agent | They go to the PR's owner when it's a live coordinator, and the main agent gets a roll-up line (question 1) | batches, wait_for_checks |
| The main agent's load is invisible | A count of turns by source in the last hour and the hand-offs waiting, in `workspace_status`, plus a line in the view above the threshold | workspace view, tasks |
| "Subagents report to the main agent" (one line of session text) | Unchanged. Coordinators report to whoever started them, and the band note says reports stop at the coordinator | session text |
| Dispatch starts one workspace from one source | Unchanged. A coordinator is started with `start_workspace` or Dispatch, and its tasks are recorded there | Dispatch |

## What ships first

1. **Quiet hand-offs and the band note** (one PR). The owner's Stop-hook line, the main agent's backstop line,
   `dueByAgent` covering owners in other workspaces, the band note counted by open tasks (lanes come in step 2), and
   the switch. This attacks the stalls, which cost us the most, with the least new surface.
2. **Lanes and hot files.** The touches field, the PR file overlap, hot files in `workspace_status` and the tasks fold,
   and band notes counted in lanes. Built as `coordination-lanes-follow-files` ([workspaces.md](workspaces.md#tasks-obligations)).
   Two changes from this design: Follow-up didn't read the files open PRs change (the Pull requests page reads them
   only when a PR's pane opens), so GitHub's full read of a workspace's PR now asks for its first 100 paths when its head moved; and the
   hot-file threshold is data in `COORDINATION` beside the bands, not in agents.json, since the panel draws it too.
3. **Load count and routing.** The turn count by source and the load line, then PR-event routing to owners: a
   coordinator-owned PR's check results and repair requests go to the coordinator that started it, with a one-line
   roll-up for the main agent (question 1, decided A). Load count: shipped as `the-main-agents-load-is-counted`
   ([workspaces.md](workspaces.md#tasks-obligations)); routing: #876.

Separately, and not in Follow-up: this repository's own hotspots (see question 2).

## Task updates are heard together

Added 2026-12-22. More than half of a busy main agent's turns were started by another agent's report, and most of those
reports asked for nothing. So the task is the report: an agent updates its task, and the main agent hears the updates
together, in its next turn or in one message once it has been idle for ten minutes.

- **Why ten minutes, and not only at the turn's end.** Most reports arrive while the main agent is idle, so holding them
  to the turn's end saved nothing in a replay of real timings (4% more turns). Ten minutes cut up to 35%; an hour only a
  little more.
- **Why finished work may start a turn now.** The count of 876.2 never did (876.3), because each worker also sent a
  message, which did. Once workers stop sending those, finished work would wait for whatever woke the main agent next.
  Work still going never starts a turn.
- **Direct messages stay as they are.** Follow-up never holds or rewrites one: a worker that needs an answer writes.

How it works: [workspaces.md](workspaces.md#tasks-obligations), The task is the report.

## Repairs to the agent that opened the PR

Added 2026-12-22. #876 sent a PR's repairs away from the main agent only when a coordinator had registered it in a
workspace of its own. Most agents a main agent starts have no workspace, so their failed checks still came to it, and it
passed them on. They now go straight to the agent that opened the PR, once per problem, and wait for it while it works;
the agent above it, or else the main agent, hears only once nothing has moved for an hour.

- **Why the agent that opened it.** It has the context. In practice the main agent registers nearly every PR, so who
  registered it says little (2026-12-25), and most agents that open one have no task of their own (2026-12-29). A task
  also lists PRs it only waits for: a repair to that agent would have it push to someone else's branch.
- **Why one try.** The agent has the context, so its first try is the cheap one. A second one of the same problem is a
  decision, which is made above it.
- **Why an hour, and no limit on a busy agent.** Handing a repair back two minutes after the agent's turn, or because its
  turn took two hours, sent the main agent work that was already moving.

How it works: [workspaces.md](workspaces.md#tasks-obligations), A repair goes to the PR's own agent.

## Why a stopped task wakes nobody

Decided by the developer 2026-12-27 (invariant 1411). For a week Follow-up planned a message to the agent nearest a task nothing moved, and to one whose
helper went idle without a word, in a dry run that only logged them. Every planned one was read against what happened
next, twice. It is gone, never having sent one.

- **Too few were right.** About one in ten at first; after the first fixes, none in a whole day. Nearly all the tasks were
  waiting for something no fact says: a deploy, the next release, another agent's review.
- **Better rules didn't get there.** Replayed over both readings with every known cause fixed, about a third of the
  messages would have been right, and some of the right ones were lost. The same facts (merged, no deploy check) meant
  "stuck" on one day and "waiting for the release" on another.
- **It didn't catch the real ones.** Read the other way round, a handful of tasks really did stand still in those days,
  and the rule would have caught none: their main agent was gone, or they waited for a deploy that was never seen.
- **What stays costs no turn.** A task's row says since when nothing moves it, and the main agent gets the list of such
  tasks at the end of a turn it was in anyway.

- **A fact is something else.** A task that names the PRs it waits for says what should wake its agent. When they are
  merged, deployed or released, that agent hears it by itself, so no lead has to remember to pass it on
  ([workspaces.md](workspaces.md#tasks-obligations), A waiting task wakes its own agent).

How the list works: [workspaces.md](workspaces.md#tasks-obligations), One list of tasks nothing moves.

## How to run agents

Added 2026-12-22. The two size tips of section 1 are gone. They counted lanes, and since almost no task names its files,
a lane was just a task: they told a main agent with many small tasks to start coordinators. Now a main agent hears one
short how-to when a second agent it started is at work, which is when the advice can be used, and the load line names who
writes most.

- **Coordinators aren't the main fix.** They add a hand-off where detail is lost. What reports go through matters more
  than how deep the tree is, so the how-to leads with tasks and evidence, and one lead per area only when it needs several.
- **It comes again when it was forgotten** (2026-12-27). It was said once in a main agent's life, so a compaction lost
  it. Now the next agent started after one brings it back.
- **Any agent that runs agents gets it** (2026-12-27), when it works below a followed main agent. Its text differs: it
  can't record tasks, and its agents report to it by message.
- **It never asks for silence nobody would notice.** A worker is told to skip its message only while its task updates
  really reach the main agent.

How it works: [workspaces.md](workspaces.md#tasks-obligations), How to run agents.

## Questions for the developer

**Q1. Where should a PR's check results and repairs go when a coordinator owns the PR?** Decided 2026-12-15: A.

- A. To the owner, with a one-line roll-up for the main agent (recommended: this is what actually unloads the main
  agent).
- B. Stay with the main agent. Follow-up only counts them.
- C. To the owner only, with no roll-up.

The developer chose A: a coordinator-owned PR's check results and repair requests go to the PR's owner (the
coordinator or lead that started it), plus a one-line roll-up for the main agent. It ships in step 3.

**Q2. How do we remove this repository's write hotspots (the numbered invariant list, the 19.7k-line screenshot
script, the generated tool lists)?**

- A. Remove the need: slug ids for new invariants, the list split by subsystem, the screenshot script split per
  surface, and generated files rebuilt at merge (recommended: it removes the collision instead of managing it).
- B. Keep the ledger, and Follow-up adds a generic claims tool.
- C. One owner agent lands every AGENTS.md and screenshot edit, after the other PRs.
