1449. **One press on the Assistant's card is the approval** (`a-press-runs-its-plan`). An option of its card can hold a start
   the worker planned (`server/held-plans.ts`). The developer's own press on that option records the answer and the due
   start in one write, and the start runs once under the plan's own id, whatever presses it again: two devices, Slack
   and the app together, a restart in the middle. A start that was cut off or failed is told as not started, on a new
   card, never lost silently. The option's words and everything the new agent is told come from the plan the worker
   holds, never from the Assistant's text; if the start would do something else by now, nothing runs and a new card with
   a new plan says why. A press starts at most
   what the card or the chat message it was made on showed: when there is more by then, a start that came back included, nothing
   starts and the card is shown, or sent, as it is now. What a new agent is told is never cut there,
   nor is the question by a reason on top of it, and the Assistant's own words stay when it asks again without any. A card that comes back goes
   again to the chat its last message is in, and the old message says so, whatever it said when the card closed. Only the developer's press counts: another agent's answer, `record_answer`, a quoted answer or a
   brief's copy starts nothing, and none of them approves another start. A press with a note or a picture runs nothing by
   itself, whatever it says: it approves exactly that plan, which the Assistant starts after reading it, and that start
   ends as a press does. The same work starts once whichever way it was asked for: every press and every start the
   Assistant makes passes one claim, in one write, that uses up each plan it covers whatever became of its card, and is
   refused while a start that shares an issue is on its way or an answer about it hasn't reached the Assistant. A card closes only when everything it offers has started,
   and a start in chat that fails gives its card back with the reason, never an approval the developer did not give. A
   plan whose card is closed never starts. When
   Follow-up can't read who the Assistant is, no agent's start goes through; the developer's own do. A
   press that can't run yet says why on its card and is tried again. One plan, one
   card, one option, one use; a card that is replaced, withdrawn, removed or archived takes its plans with it, and one
   that opens again gets new ids. 2026-12-27, the developer: "why do we still need me writing stuff?" Guarded by
   `tests/one-press-runs-its-plan.test.ts`, `tests/one-press-one-start.test.ts`,
   `tests/one-press-only-what-it-showed.test.ts` and `tests/one-press-comes-back-through-the-worker.test.ts`.
