434. **A PR's files show as a list or a tree, coloured by the worker** (`pr-files-tree-and-highlight`). The Pull
   requests pane's Files lists a PR's changed files as a list or a tree, the Display field `prs_files_view` (`list`
   unless a read says `tree`, invariant 7, and All the view choice `prs_files` over it, invariant 1440; the pane's List / Tree / All switch and `set_display` write it, so an agent can
   too). The tree is one pure function (`fileTree`, `shared/file-tree.ts`): folders first, then files, by name; a chain
   of single-child folders is one row. A filter from `FILTER_FROM` files narrows both views alike (`filterFiles`) and
   opens the tree's folders that hold a match. A folder row carries no line totals; a file row is never silent about
   its change (+N −N, or its change word when it has no line changes: a pure rename, an image). Files sits under the
   facts and reading row and takes the pane's whole width (only Description and Conversation keep `READING_MAX`, side by side where the pane has room). A patch's syntax colours and changed words are worked out in the worker
   (`patchMarks`, `shared/highlight.ts`) and sent with the patch, one entry per drawn line; no client module imports the
   highlighter, so the client bundle carries no grammar and opening a file costs the client only drawing. Measured
   2026-12-13: the client entry grew 2.4 KB gzip (568.9 → 571.3) for the tree, switch and painter. Tom, 2026-12-13:
   "add an option to view the files in the pull request as tree" / "improve the file view a whole lot, it can get
   syntax highlighting". Guarded by `tests/pr-files-tree.test.ts` (the tree's shape, the filter, the Display field,
   runs that cover each line, each side's state, changed words, and an esbuild walk of the client entry that finds no
   `shared/highlight.ts`), `tests/pr-files-tree-rows.test.ts` (the rows as drawn, the chain rule, the width) and
   `tests/pr-files.test.ts`.
