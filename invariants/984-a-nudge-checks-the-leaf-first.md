984. **A nudge checks the leaf first** (`a-nudge-checks-the-leaf-first`). The main agent hears a handed-off task in one
   list, and only when nothing backs it, checked at the leaf before the owner: no agent at work at any depth below the
   owner or its linked agents, no running checks or merge queue, no open question, check-back, Session Guard hold or
   outside wait (`taskBacking`, invariant 978), no live check watch by one of those agents or on one of its PRs, and
   no open PR still running, unread or queued to merge (a merge queue, or merge when ready on; a merge, close, failure,
   conflict or a green PR nobody is on and nothing queued is news). Its key
   is the task and the moment nothing started moving it (`stoppedAt`, `shared/stop-clock.ts`), so neither a write nor an idle
   turn re-arms it. The list comes at most
   once an hour, each task once, in the main agent's Stop hook and in `workspace_status` `nothingMoving`, never in a
   `sync_workspace` or `needs_you` reply; its words name each task with its evidence and ask for a move, never a halt.
   Switch: Settings → Agents → Keep tasks moving → Tell the main agent about tasks nobody works on (`enable_task_nudges`, `set_feature`); off, the
   quiet hand-off line (`quiet-hand-offs-are-said-at-the-source`, `a-parked-hand-off-waits-for-its-wake`) comes back. 2026-12-16: the hand-off line fired dozens of
   times a day, nearly all for tasks whose builder was at work, whose CI was watched or whose PRs were still open, and
   rode every sync reply. A task waiting only on a PR queued to merge, its owner idle, gets no line in either path
   (the queued PR keeps `parkedHandoff` parked past a re-check date). Guarded by `tests/task-nudges.test.ts`.
