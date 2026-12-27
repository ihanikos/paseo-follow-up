1467. **Pull request pages use the width** (`pr-pages-use-the-width`). The developer reviews on a 2560 monitor, so these
   pages are drawn and checked there first, then at 1920, 1440 and on a phone, and no size gets worse for another. On
   the list no single hole opens in a row: the title grows to a long title's length and the columns share the rest,
   Reviewers the most (`shareRoom`). Those widths come from the list's width alone, so a filter or a refresh moves no
   column; only a count or a button label longer than its column widens it. A tall window shows more rows of a folded
   section, the top sections first (`previews`). A wide pull request has its conversation beside its description, then
   the facts, and its files across the whole width below; with no conversation the facts stand next to the text. What
   is said about a file stands beside its name, never at the far edge.
   2026-12-27, Tom: "Usually I'm reviewing PRs on a large monitor btw, so make sure all these pages look their best on a
   2560 monitor". Guarded by `tests/pr-wide.test.ts` (the shares, the names, the rows, fixed columns),
   `tests/pr-files-tree-rows.test.ts` (a file's counts) and the scene `prs-wide`.
