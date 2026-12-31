1225. **A repair goes to the PR's own agent** (`a-repair-goes-to-the-prs-agent`). What Auto-send would send the main
   agent about a PR goes to the agent whose command opened it (`Pr.openedBy`), wherever it runs, whoever registered the PR
   and with or without a task; when nobody saw it opened, to the agent that registered it, unless that is the main agent, or was (its PRs go with the role).
   A task that only lists the PR may just wait for it, so that is never enough. Who opened a PR is said by the agent hook
   when the command runs, by the whole ended turn (also what came before another agent's message joined it) and by
   histories read anyway; nothing is loaded for it, and a link that may be another PR's (its output cut, a second command that reads PRs) credits nobody. The repair waits for what holds one to the main agent (invariant 56),
   and for the agent's own turn however long it takes. One try per condition, and no condition is ever with two agents.
   The agent keeps what is still open while anything moves (its turn, a job it left running for two hours, a push, a change on the PR; never a permission
   prompt). After an hour without, the nearest live agent above it hears once who had it and since when; without one, or
   after a quiet hour there too, the main agent does. A new problem on the PR is the opener's again. One agent per PR
   (`one-agent-per-pr`): while the main agent is on a PR, new conditions there are its own, and its message leaves out a PR
   another agent has a repair of. What a PR's merge queue
   says goes to the opener too, with the PR's other repairs, and its try is the only one: then the developer (invariant 1235,
   2026-12-27; before, any PR its queue couldn't land was the main agent's). Another agent that waits on the PR
   (`wait_for_checks`) is told who has it and starts nothing (`queueRepairer`), unless nobody gets one (Auto-send off, a hold). An
   opener that is archived, gone, failed or not in use lately is stood in for by the nearest live agent above it with an open
   task here, then its linked task's agent, then the main agent; the PRs of two such openers are two repairs, one after the other. An agent that works on its repair again
   has the PR to itself again. A repair an older version had put on its way goes as it was planned. One Paseo can't be asked about keeps it two hours at most. Everything
   Auto-send wouldn't send by itself (off, a hold, the backlog, a repair set to stay with the developer, a developer's
   Send) is the main agent's as before, and so is a PR the opener's own followed workspace repairs. It reads on every surface as the main agent's does
   (`a-repair-with-the-prs-agent-reads-as-handled`). It counts in Auto-send's turns at once until its agent's turn is over, and in the hourly pace,
   from the moment it is on its way. A send that never arrived goes again only once the agent's own turn is over.
   One whose message is missing from the queue after a start is read back from the agent's chat first: there, it had its try; not there,
   it goes to that same agent. For an agent that isn't loaded only the repair's own whole text counts, written since it was
   on its way: every repair begins alike. When that agent is gone for good the next one gets it; a read that failed says nothing. While
   it is queued it has a row with its Auto-send switch, and says since when it waits. A condition only a person can move
   goes to no agent.
   2026-12-29: before, only the agent of the one open task that registered or opened the PR, handed back two minutes after
   its turn or after two busy hours; most openers had no open task, and a PR opened before a message joined the turn was missed.
   2026-12-22: "Repairs to the agent that owns the PR … an archived or missing agent always falls back to the main
   agent" (the approved design); before, only for a coordinator with a workspace of its own, which most agents don't
   have. Guarded by `tests/owner-repairs.test.ts`, `tests/submissions.test.ts`, `tests/turn-end-own-items.test.ts`, `tests/send-to-idle-main.test.ts` and `INVARIANTS`
   ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
