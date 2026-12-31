1608. **A waiting task wakes its own agent** (`a-waiting-task-wakes-its-own-agent`). When the PRs a waiting task names
   reach what it waits for (merged, deployed, or released: the first published version whose tag contains the PR's merge
   commit), or one closes unmerged, the agent that has the task hears it by itself, not the main agent and not when a
   lead remembers. Only such a fact does it, never a quiet task, an idle agent or a date (invariant 1411). Once per task
   and fact, over restarts too; joined when several are true for one agent; only while Auto-send is on, for the task too (Auto off keeps it with the developer); never into a
   running turn; an agent that is archived or gone hands it to the main agent. What was true before the task was last
   written, or before this was switched on, is never sent. The message names the PR's repository too where the workspace
   has PRs in several. A re-check date set before the fact doesn't hold it. A task's
   own agent may set what it waits for and its trigger, and now, merge and deploy triggers go to it. An older version reads such a task as one that waits for the deploy, and keeps its queue. Ships as a dry run
   (`parked_wakes.dry_run`, on): every message goes to `wait-wakes.jsonl` instead. Switch: Say what will wake a waiting
   task (`enable_parked_wakes`). Releases are read with it off too, for every unfinished task that waits for one: it comes due,
   and closes, by the release, and its settle time starts there. 2026-12-29: agents that waited for a merge or a release heard of it only when another
   agent passed it on, and a due task's trigger went to the main agent whoever had the task. Guarded by
   `tests/wait-wakes.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
