1217. **The task is the report** (`the-task-is-the-report`). An `update_obligation` by anyone but the workspace's main
   agent that changes a task's status, evidence or ask is news for the main agent (`Obligation.unheard`), and it hears
   each update exactly once, one line per task: at its next turn (the hook's prompt text; where no hook runs, its next
   Follow-up tool reply, except updates newer than the running turn), at a turn end that already continues for something
   else, or, while it is idle, in one message ten minutes after the first unheard update that finished a task. A
   later update of the same task replaces the earlier line and keeps that clock. Only work another agent handed over
   that is done may send the message: never work still going or waiting, an agent's own task or Follow-up's own close. A
   line starts with the agent's own status: a waiting task is never called stuck. It never goes into a running turn, and never to an archived or replaced main agent, a resend included. One that failed
   because the main agent's conversation is gone never keeps the next main agent's back. A text names at most ten tasks,
   and only those it names are heard; the rest come next. The
   receipts are the workspace's (the hook's and the worker's, one writer each), so a new main agent hears what the last
   one didn't. A direct message between agents is never held or rewritten. An agent is told that no message is needed
   only while this is live, and only where it can write the task. Ships as a dry run (`task_updates.dry_run`, on): the
   same path runs and every text goes to `task-updates.jsonl` instead. Switch: Settings → Agents → Tell the main agent
   about task updates together (`enable_task_updates`, `set_feature`). 2026-12-22: over half of a busy main agent's turns
   were started by other agents' reports, most asking for nothing; holding them only to the turn's end saved none.
   2026-12-27: over the dry run's first days every update was said once, but of the waiting tasks it called stuck
   nearly all waited for a release, a review or their own check, which Follow-up can't see.
   A message stopped before it ran (invariant 1300) told nothing: its updates are unheard again and go with the next
   text.
   Guarded by `tests/task-updates.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
