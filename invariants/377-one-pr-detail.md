377. **One PR detail** (`one-pr-detail`). A PR's description, conversation, files and facts column are one component,
   `PrDetailBody` (`client/pr-detail.tsx`, with the pane's `Facts` of invariant 376 and `DetailFacts`), with one read
   hook (`useDescription`): the Pull requests page's pane and the workspace view's PR sheet (`PrSheet`,
   `client/pr-sheet.tsx`) both draw it, each with its own facts in its facts slot (the pane's `Facts`: status, checks,
   reviewers, linked, assignees, labels; the sheet's workspace facts, Add to repairs and merge and reviewer controls,
   in the panel beside the view on desktop and in `DialogFrame` on a phone, invariant 43). One place per fact: the sheet's own status already says the checks and
   reviewers, so from the detail it adds only `DetailFacts` (Linked, Assignees), never a second Checks or Reviewers
   block; Description's Edit is `editLink` on both, on the sheet only when the read says the developer opened it
   (`sheetEdit`, `PrDetail.mine`: GitHub's `viewerDidAuthor`, GitLab's author among their logins). No surface draws a
   PR's description, threads, files or facts column its own way, and only `client/pr-detail.tsx` reads
   `follow.pr-detail`. What a read shows never depends on which surface read first: it passes the head the caller
   knows (`head`; a kept read for another head is read again), a tracked merge request the list never read gets its
   description from GitLab once (`mrDescription`), a thread write drops the PR's other kept reads (`dropOtherReads`),
   the feature off draws nothing from a warm cache, the Files heading never shows a partial sum as the PR's
   (`fileTotals`), and the facts keep one parent across the width breakpoint so the sheet's picker stays open. The sheet reads it only while open, only with the Pull requests feature
   on (`sheetReads`, `shared/pr-subject.ts`; invariant 328), keyed by the PR's head and newest thread, the same read
   and cache as the pane's (invariants 329, 331). DESIGN.md (2.8.0): the sheet showed status, no description.
   Guarded by `tests/pr-sheet-detail.test.ts`.
