121. **A scheduled task arrives once, at its time** (`a-scheduled-task-arrives-once-at-its-time`). A task's trigger can
   be a time (`{event: "at", at}` with an offset, or `inMinutes`), set by the developer (At a time in Send on a
   schedule) or by the agent for its own check-back on something Follow-up can't see; the hook, tool and skill say so in
   the one trigger rule. It goes to the main agent exactly once, never before its time and within a tick after it, as a
   `scheduled` queue message saved before it is sent (invariant 36), whether Auto-send is on or not; now, merge and
   deploy keep following Auto-send. It waits for a running turn and reopens an unloaded (`closed`) agent. An archived
   workspace, archived agent or gone agent cancels, and the task row says why, in amber ("Didn't go out · the agent
   was archived"). This is invariant 1's requested-message exception, shared with `wait_for_checks` (invariant 71).
   A worker down at the time sends it once on its first pass, saying it is late. So does one the resource governor
   held (invariant 2). A late message names its reason only when that accounts for the delay, never from the lateness
   alone. 2026-12-22: one held by a busy machine said Follow-up had been down while it was up.
   The developer reads times on their own clock; an agent reads ISO with an offset. 2026-11-26, the developer: agents
   that wanted to hear back at a time used a separate defer plugin other Follow-up users don't have, or sleep loops.
   Guarded by `tests/scheduled-tasks.test.ts` ([docs/workspaces.md](docs/workspaces.md)).
