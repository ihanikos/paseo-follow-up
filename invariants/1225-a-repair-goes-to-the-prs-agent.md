1225. **A repair goes to the PR's own agent** (`a-repair-goes-to-the-prs-agent`). What Auto-send would send the main
   agent about a PR goes to that PR's own agent, wherever it runs: the working agent of the one open handed-off task
   whose agents (it, or one linked to the task) registered the PR, or opened it when the main agent registered it or nobody did (2026-12-25; the turn that
   opened it says so, `Obligation.opened`). A task that only lists the PR may just wait for it,
   so that is never enough, and two tasks with different agents leave it with the main agent. One try per condition:
   what is still open on a GitHub read newer than the agent's turn is the main agent's from then on, and no condition
   is ever with both. One agent per PR (`one-agent-per-pr`): while a tried condition of a PR is open, new ones there
   are the main agent's, and its message leaves out a PR whose own agent has a repair. What a PR's merge queue
   says goes to that agent too, with the PR's other repairs, and its try is the only one: then the developer (invariant 1235,
   2026-12-27; before, any PR its queue couldn't land was the main agent's). Another agent that waits on the PR
   (`wait_for_checks`) is told who has it and starts nothing (`queueRepairer`), unless nobody gets one (Auto-send off, a hold). An agent that is archived,
   gone, failed, not in use lately or unreadable gets none, and one that becomes so hands it back at once. Everything
   Auto-send wouldn't send by itself (off, a hold, the backlog, a repair set to stay with the developer, a developer's
   Send) is the main agent's as before. It waits for what holds a repair to the main agent (invariant 56), at most two
   hours past the send unless the agent's own turn runs, and reads on every surface as the main agent's does
   (`a-repair-with-the-prs-agent-reads-as-handled`). It counts in Auto-send's turns at once and hourly pace,
   from the moment it is on its way. A send that never arrived goes again only once the agent's own turn is over. While
   it is queued it has a row with its Auto-send switch, and says since when it waits. A condition only a person can move
   goes to no agent.
   2026-12-22: "Repairs to the agent that owns the PR … an archived or missing agent always falls back to the main
   agent" (the approved design); before, only for a coordinator with a workspace of its own, which most agents don't
   have. Guarded by `tests/owner-repairs.test.ts`, `tests/submissions.test.ts`, `tests/send-to-idle-main.test.ts` and `INVARIANTS`
   ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
