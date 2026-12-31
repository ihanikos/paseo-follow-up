59. **Dismissing anything in Needs you sends the agent nothing** (`dismissing-anything-in-needs-you-sends-the-agent-nothing`,
   which widens `dismissing-a-question-sends-the-agent-nothing`). Every Needs-you item, on every surface (the panel, Home's
   detail pane, the pill, the question dialog, Catch up, phones), has one Dismiss: a small muted x top right beside its
   age (`DismissX`, `client/dismiss.tsx`; ⇧D in Catch up), one request (`follow.dismiss`) and one toast with Undo.
   Dismissing takes two clicks in place (`dismiss-takes-two-clicks-in-place`): the first click, tap or key arms the x
   into two small buttons on the same spot (`armed-dismiss-shows-remove-and-keep`): a quiet neutral "Keep" first and a
   red-tinted "Remove" (they grow leftward over their neighbours; the card never reflows). Remove removes; Keep, a
   click elsewhere, Esc (focus back to the x), focus leaving the pair, the pointer leaving the card (600 ms grace) or
   4 s untouched disarms, and only one x is armed app-wide. Arming moves focus to Keep, so Enter twice never removes,
   and a double-click's second click (DOM `detail` 2) on Remove is ignored. Phones: the x and both buttons are 44 px tall targets, 8 px
   apart. The words the developer sees and hears are "Remove", "Keep", "Remove, or Keep to cancel", "Removed
   <what>", and afterwards "Removed" on the card and "Removed by you" in question history (`outcomeLabel`,
   `closedLine`: display only, the stored "Dismissed" / `closed.dismissed` stay); internal names (`dismiss_item`, `follow.dismiss`, `DismissX`) stay. No pop-up. An
   agent dismisses for the developer with `dismiss_item` (planned, audited; never its own brief, question or
   workspace; `dismiss_question` is the question alias). It leaves Needs you and every count at once, and nothing is
   queued or sent, so no agent spends a turn on it (but an agent that Follow-up told to wait for that card hears once that
   it is gone: `server/step-cards-together.ts`); nothing Follow-up holds is dropped (a queued batch stays queued, a
   paused workspace stays paused). A workspace item is pinned to what it is about (`dismissPrint`): a new head, a new
   failure, a new batch brings it back. A question closes as dismissed (re-asking returns it as dismissed:
   `findDismissedMatch`); an agent's brief is signed off as dismissed and a `needs_you` restating the same ask
   (`sameAsk`) ends the turn quiet with a note. The agent learns only when it looks (`workspace_status`:
   `dismissedQuestions`, `dismissedItems`, `dismissedAsk`). Per kind: [docs/needs-you.md](docs/needs-you.md#dismiss).
   2026-11-19, Tom: "sometimes a question is not relevant anymore ... I have no reason to waste tokens on telling him
   that again", then "Maybe the dismiss button should be on all "Needs you" actions? ... I want it to be really not
   intrusive". Then, on 2.3.0-beta.2: "This is a destructive action, so maybe we should have a confirmation pop-up?" and
   Q113=B, "Two clicks, in place ... No pop-up, no accidental dismiss. Undo stays." Then, 2026-11-22 on 2.3.0-beta.4:
   "the word dismiss can also mean to 'dismiss' the operation, a user can click the x on accident, then the word
   dismiss pops up and a clicks it to cancel it": the lone red pill was the only thing on screen, so it read as the
   way out. Q123=A, a red "Remove" and a quiet "Keep". **Every Dismiss can be seen** (`every-dismiss-can-be-seen`): on
   desktop the x hides until hover only inside a RevealScope (a list row); the selected item (Home's detail pane, Catch
   up's card, the new view's reader: `DismissReveal` "always") and an x outside any RevealScope (a dialog, the pill, a
   peek) always show it. 2026-12-06, on 2.7.0-beta.23 with a question open in the new view: "where's the dismiss
   option?" (opacity 0, nothing to hover). Guarded by `tests/dismiss-reveal.test.ts`, `tests/view-r-tab.test.ts`,
   `tests/dismiss-question.test.ts`,
   `tests/dismiss-everywhere.test.ts`, `tests/dismiss-two-click.test.ts` and `tests/dismiss-remove-keep.test.ts`.
