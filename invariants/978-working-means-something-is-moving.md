978. **Working means something is moving** (`working-means-something-is-moving`). A working task's row says what moves
   it now, never the stored status alone: the deepest agent at work among its owner, its linked agents and every agent
   below them (Paseo's `parentAgentId`; an agent linked to another open task moves that one), else an open PR's running
   checks, its merge queue or the agent that registered it while it runs, else an open question about the task, a
   Session Guard pause of one of its agents, a check-back not sent yet or an outside wait (`waitsFor`), else "Stopped
   <age> · <agent> idle". The row, the panel's live line and `workspace_status` `moving` read one function
   (`shared/task-movers.ts` `taskBacking`), from the directory snapshot the worker already holds. Extends
   `a-task-only-says-working-when-its-agent-is` from the recorded agent to the agent the row names. Settings → Agents →
   Say on each task what it waits for (`enable_task_movers`) turns it off; the rows then name only the recorded agent. 2026-12-16: 19 of
   54 task chains were dead while their rows read working or named an idle coordinator with no age, and nobody noticed
   for 25 minutes to 2.4 hours. Guarded by `tests/task-movers.test.ts` and the invariant in `shared/status-invariants.ts`.
