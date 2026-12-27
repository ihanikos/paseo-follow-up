1. **Never wake a dormant agent.** Reading an unloaded agent's timeline or provider subagents loads it (about 650 MB)
   for an hour. Check `isLoaded()` (`shared/agent-load.ts`) or use the cached directory first. For an unloaded
   agent, read its transcript on disk (`server/transcript.ts`). A cached row can say loaded up to ten minutes after
   Paseo unloaded the agent, so a read outside a turn's own events confirms it first (`DaemonDirectory.confirmLoaded`);
   no answer counts as unloaded. It asks about that agent, unless an agent list says so that started in this engine tick
   and under 15 s ago, and the agent hasn't closed since: an answer older than a close never says loaded again. 2026-12-22:
   Summaries read the live history on the row's word alone; now an agent that isn't running is read from disk first
   (`summaryHistory`). Sending is not reading: whether Paseo has an agent
   loaded never decides an Auto-send (Q177; Paseo unloads after an idle hour, so 106 of 118 main agents read unloaded
   and Auto-send almost never sent), and a send resumes it. What decides is use: a main agent not in use within the
   active window (`activeWindowDays`, Settings → Agents, in its fold) gets its repairs on the developer's Send only
   (`sendWait` `stale`, "this agent hasn't been in use lately, so it waits for you"), and the limit of invariant 133
   paces the rest. **A working agent is in use** (`a-working-agent-is-in-use`): use is the developer's last message or
   the main agent's own work (`recentlyUsed`, `Workspace.mainUseAt`, marked hourly at most by `markInUse`): its own
   Follow-up calls (`OWN_USE_CALLS`: cards, tasks, sync, `register_pr`, questions, `wait_for_checks`), a turn another
   agent or its own schedule started (`ownTurn`), and a message it asked for (`OWN_USE_KINDS`: a time trigger, a
   `wait_for_checks` verdict, an answer). Follow-up's repair, recovery and bookkeeping turns never count, nor any call
   made in one, so a forgotten agent can't keep itself in use. Every signal is one Follow-up already has (its RPCs,
   the turn read it keeps, its queue), so nothing reads an agent for it. The class: a liveness rule that read one
   proxy (the developer's message) for what it means (is this agent in use); 2026-12-08, the developer, on a main
   agent busy with its own cards and checks: "why are these not sending by themselves?" A message the agent requested (a time trigger or `wait_for_checks` verdict) resumes an
   unloaded agent too, including status `closed` (Paseo's idle runtime cleanup, shutdown or provider retirement),
   outside the window and the limit. It waits for a running turn and cancels only for an archived workspace, an
   archived agent or a gone agent. A stopped task's wake (invariant 982) reopens a closed owner the same way, never an archived or held one, at most a few an hour (invariant 982.3), and ships as a dry run. The one message about finished work (`the-task-is-the-report`) reopens a closed main agent too, ten minutes after another agent finished work it was handed, and ships as a dry run. A task Follow-up closes because its PRs landed sends nothing: its owner hears it at its next turn end (invariant 985.2). The Chat section in the workspace view (invariant 135) never loads an agent: it reads
   live while the agent is loaded and its saved transcript otherwise (`follow.agent-turn`); Home's item pane and its
   Overseer pane read the same way (`useTurn`) and no pane offers a Load button. Guarded by `tests/never-wake.test.ts`, `tests/workspace-view.test.ts`, `tests/auto-send-limit.test.ts`, `tests/agent-in-use.test.ts`,
   `tests/daemon-load.test.ts`, `tests/task-wakes.test.ts`, `tests/task-updates.test.ts` and `npm run test:scale`. See [docs/resources.md](docs/resources.md).
