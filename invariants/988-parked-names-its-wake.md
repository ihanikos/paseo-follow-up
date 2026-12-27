988. **Parked names its wake** (`parked-names-its-wake`). A waiting task always names what wakes it (a trigger that
   can still fire, a `waitsFor` link, an open PR it waits for, or an open question), and that thing reaches its owner:
   a time trigger goes to the task's owner (or its nearest parent that isn't archived), never only the main agent. A
   trigger that can no longer fire (`now`, merge or deploy with no PRs, a sent one, one on a task Follow-up doesn't
   follow) never counts as moving a task. A waiting task that names nothing (on its row a re-check date still ahead
   names a day, invariant 212) reads "Waiting on nothing named", not a
   wait, and the main agent's list of tasks nothing moves names it; `update_obligation` saves it with one note that teaches the
   fields, never a refusal. A question answered only "later" keeps its place, leaves Needs you until the time it
   names (tomorrow 09:00 by default) and returns by itself, once; a picked option is always an answer. The switch
   `enable_parked_wakes` turns it all off. 2026-12-16: 18 asks sat as waiting or working with nothing that would move
   them (11 on the developer, 7 on upstream work nobody watched), and a question answered "later" never came back.
   Guarded by `tests/parked-wakes.test.ts` and the `parked-names-its-wake` status invariant.
