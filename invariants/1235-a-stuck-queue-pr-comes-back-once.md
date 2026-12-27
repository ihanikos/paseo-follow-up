1235. **A PR its queue can't land comes back once** (`a-stuck-queue-pr-comes-back-once`). A queue that merges by a label can put
   a second one on a PR it can't land. Where the developer named that label (`needsYou`; suggested from its description, never
   assumed), it is the only thing Follow-up acts on: the queue's title is shown as written and never understood, so waiting
   for an approval asks nobody. The PR's agent gets one repair with the queue's line and next step (`queue:<PR>`,
   `tasksFor`), and is told to push the fix and leave the labels alone. That is the PR's own agent where it has one (invariant
   1225), else the main agent, never both: a try by either counts as the one (`queueSent`, `noProgressSends`), and the PR's own
   agent, which answers nothing, has answered when its last turn ended. While it works, and for ten minutes after so the queue
   can try again (`queueRetrying`), the PR stays in Merging. The queue's line moves by itself meanwhile (no check on the new
   head, "Testing", "Queued"), so until the queue puts its label on again after the answer, it is the same problem whatever the
   line says (`queueSameProblem`). A label that is still on after those minutes, or is back with the same line without its
   numbers (`queueProblem`), is one Needs-you item, never a second message; back with another line, it is
   new work. The PR is then in Returned to you, in red, the next step on a line of its own, and never says "Can merge". All
   of it goes when the label comes off.
   2026-12-22, the design the developer approved. Guarded by `tests/label-queue.test.ts` and `tests/owner-repairs.test.ts`.
