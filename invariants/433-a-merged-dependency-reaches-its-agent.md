433. **A merged dependency reaches its agent** (`a-merged-dependency-reaches-its-agent`). When a registered PR reaches
   the stage an open waiting task's `afterPrs` needs (`dependencyStage`: merged, or deployed), the task's own main agent
   gets one message saying so, as a merge or deploy trigger would: the task goes out as an obligation in the repair
   batch (`reachedDependency`, `shared/task-due.ts`; `tasksFor`, `server/tasks.ts`), so the batch's rules hold: Auto-send
   and the hold are honored, a main agent not in use within the active window waits for Send (invariant 1), and the
   fingerprint (task id plus the fact) sends it once. Only for a task the main agent recorded itself (`createdBy` is
   the main agent) with no trigger of its own; a task with a trigger already goes as its trigger. Once waiting tasks wake their
   own agent (`a-waiting-task-wakes-its-own-agent`), that rule decides and a task another agent has goes to that agent. Closed is not
   archived: an agent Paseo unloaded (status `closed`) still gets it, and the send resumes it; an archived (or deleted)
   agent or workspace never does. Before, such a task only came due for the Stop hook's nudge, which needs the agent to
   end a turn, so an idle agent never heard its PR merged. Guarded by `tests/merged-dependency-reaches-agent.test.ts`.
