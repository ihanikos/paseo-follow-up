1245. **Finished PRs fold** (`finished-prs-fold`). In a workspace's Pull requests section a merged or closed PR is always
   behind a toggle, whatever its deploy says, and open PRs (drafts too) come first: a stack with nothing open sits
   behind the settled row, a stack with open PRs folds its finished ones. `foldedPr` (`shared/presentation.ts`) is the
   one rule, for the card (`client/stacks.tsx`), at every width, and the new workspace view's All pull requests
   (`client/view-r.tsx`, `stackRows`), where a stack folds its own finished PRs in place and those outside a stack go
   behind one toggle at the end (`loneFold`). A PR whose status isn't known is not merged: it stays in view, unless its agent
   recorded it merged or closed. A fold says how many of its PRs a fresh deploy check found missing from production
   ("2 not deployed yet", `notDeployedWords`); an unknown deploy says nothing. Display only: the Done gate, tasks that
   wait for a deploy and the header's counts keep their own rules (`settledForDisplay`, `deployed`). 2026-12-22: a
   deploy check that read "unknown" kept whole merged stacks above the open PRs for good. Guarded by
   `tests/merged-prs-fold.test.ts` and `node scripts/screenshots.mjs --only merged-fold`.
