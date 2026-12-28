1465. **A review session goes one by one, and nothing leaves it by accident** (`a-review-session-goes-one-by-one`,
   `a-typed-letter-is-never-a-verdict`, `the-same-changes-need-no-second-look`). Review N at the head of Needs your review, or R, opens every PR there one after
   another. A verdict or Skip opens the next at once; each verdict goes through op `hold`, so the worker waits and sends
   it (invariant 1442), and the page only shows what the worker says: Undo while it is held, nothing once it left, back
   to do with its words and why when it didn't go. Verdicts are one key, so while the box for words is open no letter is
   ever a verdict, wherever focus is, and one within half a second of a move is ignored. A key counts only while the
   page is in front with nothing over it, by the lists' own guard (`keyIsMine`). An Undo names its hold, goes at once
   and stops that hold even before it arrives. A verdict or Undo nobody answered is not known: it says so, repeats that
   Undo until the worker answers, and takes no second verdict; only that answer says "not sent" or "it went". Words and
   comments that wait are shown before they go, and one not read yet counts as waiting. Words typed are saved a second later,
   dropped only once the worker has them, and never replaced by older ones. A PR pushed to since it was looked at waits
   for a look, whatever happened between. The code and description on screen never change
   by themselves (the checks and reviewers beside them are of now): new commits that change the PR's own diff put one button where the verdicts were, and until it is pressed
   no verdict can be given. A push that changed nothing of its own (a stack's lower PR moved) takes nothing away and the review goes to the
   new commit, but only when that is certain: every file read whole on both commits, the same lines in the same place
   (`server/same-changes.ts`); whatever can't be told is a change. Whenever no verdict can be given, why stands where their buttons are.
   2026-12-28, Tom: "why doesn't it let me click "Approve", this is weird". A failed or running check stands
   beside the title and stops nothing. A stack stands in the list once (`a-stack-stands-once`): one of its PRs that comes during the
   session goes to its place in the stack, and no row already there moves; 2026-12-28, Tom's list had one stack twice. No session for a forge whose files don't show here (GitLab today).
   2026-12-27, Tom: "when submitting a review, it goes straight to the next one". In the prototype's first keyboard run
   the box lost focus and a typed "a" approved the pull request. Guarded by `tests/review-session.test.ts`, `tests/same-changes.test.ts`, `tests/review-session-screen.test.ts`, `tests/list-keys.test.ts`.
