1224. **The how-to comes once per context** (`the-how-to-comes-once`). When a second agent started by a followed
   workspace's main agent, or by an agent below one, is at work, the one that started it gets one short text on running
   agents, once: after its next tool call or with its next prompt
   (the hook), or in its next Follow-up tool result where no hook runs. One receipt, `hook-state/how-to-<agent>.json`,
   holds across restarts and between the two ways. A compaction or a clear takes the text out of the context, so the
   hook drops the receipt then and the next start of one of its agents makes it due again. It starts no turn and reads only the directory's rows, when an agent
   another agent started begins a turn. It says only what is true now: an agent is asked to message only when it needs
   an answer while task updates are heard (invariant 1217, live) and hand-offs link their task, never before. An
   agent that isn't the main agent is never told to record tasks, which it can't. The developer's own instructions win, and nothing is said while Coordination tips is off. 2026-12-22: it replaces the two
   tips sized by open tasks (`coordination-tips-say-it-once`), which sent a main agent with many small tasks to start
   coordinators. 2026-12-27: it was once in a main agent's life; a long-running one lost it at its first compaction, and
   most agents that run others aren't a main agent, so they never got it. Guarded by `tests/how-to.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
