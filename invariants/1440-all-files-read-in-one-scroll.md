1440. **Every file's diff reads in one scroll, and a long PR costs what a short one does** (`all-files-read-in-one-scroll`).
   Files' All view (the view choice `prs_files: all`, `client/pr-files-all.tsx`) puts every diff under the last, with the file tree
   held beside them when there is room. List stays the default. Only rows near the screen are drawn; the rest is boxes
   of the height those rows will have (`shared/diff-rows.ts`), so the number of files and lines never reaches the page.
   A diff that lands above the reader never moves what they read, and a jump lands on its file. The view
   alone holds that place: the browser's own scroll anchoring is off in it, since both correcting one landing slid a jump. The view costs GitHub
   what opening one file does: patches come a dozen at a time from the one REST page the worker keeps (invariant 331),
   and asks at the same time share that read. Nothing scrolls sideways (invariant 155). The view, one or two columns and
   the whole width are kept (invariant 500), All never as a value of Display `prs_files_view`: 2.11 refuses the whole
   document over it, which stops settings sync to a host still on 2.11. One file that can't be read fails alone; Esc gives the list back first and changes no saved choice. A bar of
   unchanged lines is a button (`unfolding-reads-one-file-once`). 2026-12-27, Tom: "Add an option to see all the files
   expanded, like graphite does" / "I want to make the transition from graphite easy on the eyes" / "the files on the
   top left are sorta pinned and always shown, while the user scrolls down". Guarded by `tests/diff-rows.test.ts` (rows,
   wrapping and heights over a hundred invented files), `tests/pr-files.test.ts` (one GitHub read for a hundred patches) and the
   scene `prs-files-all` (the jump, the tabs on a running clock, Esc, a reload, frame times against List).
