1041. **A task's agent updates its task** (`a-task-s-agent-updates-its-task`). The agent named as a task's working agent
   (`workingAgentId`), when it isn't a root agent, or any agent it started at any depth, may update that one task's
   status, evidence, recheck, what it waits for (afterPrs, dependencyStage, waitsFor) and its trigger through `update_obligation`, and a linked agent (invariant 977) may do the
   same for its linked task. The same agents may register that task's PRs with `register_pr`, never one another task
   lists or whose agent registered it: a PR is not moved or taken over. The owner chain stops below the first root agent and leaves it out, so a task whose
   working agent is a root agent stays that root's: an agent under it is refused with the call that works, and gets no
   tools from it. Such an agent may never create, reassign or waive, nor set status blocked: blocked puts an item in
   the developer's Needs you, which only the root agent decides, so it is told to use waiting with evidence and send
   the decision to the agent that started it. Every one of its writes is audited on the task with the caller
   (`Obligation.audit`). Root agents keep their usual path; every other tool keeps the root
   guard. Hand-offs link their task (`enable_task_links`) turns it off. 2026-12-17: agents named on a task
   couldn't update it, so every status change went through the root agent (12 of its 14 turns in one hour). 2026-12-22:
   register_pr took only linked agents, so a main agent was asked again and again to register a PR. Guarded by
   `tests/task-owner-writes.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
