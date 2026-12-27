1441. **Unfolding reads one file, once** (`unfolding-reads-one-file-once`). In Files' All view a bar of unchanged lines is a
   button: a press puts all of them in place, or 20 from either end where more than 40 are hidden; after the last hunk
   it shows the file's next 20 while the file's length isn't known, and all the lines left once it is. Nothing is read before a press. The first press in a file reads that file whole at the
   PR's head (one REST read, kept in the worker), and its other bars open from it; a failed read is not kept, says so on
   its own bar, and a press tries again. Only a file the PR lists is read. The worker puts the lines into the patch
   (`server/unfold.ts`), so numbers, colours and heights come out as for any patch, and the client ships none of it. The
   patch and the file are always of one head: when GitHub names another commit for the patch, every line it keeps or adds
   is found in the file at its number, else both are read again, once, and a press says so when they still differ. How a
   file is encoded never keeps its lines closed. What the reader looks at doesn't move when lines open below it.
   2026-12-27, Tom: "Add an option to see all the files expanded, like graphite does" / "I want to make the transition
   from graphite easy on the eyes". Guarded by `tests/diff-unfold.test.ts` (which lines a bar hides, both sides'
   numbers), `tests/pr-files.test.ts` (one read for a file's bars, a failed one asked again, a push seen by one read first) and the scene `prs-files-all`.
