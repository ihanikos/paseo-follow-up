331. **A PR's files ride its description's read; a patch is read when its file opens**
   (`pr-files-ride-the-description-read`, `pr-files-patches-read-on-open`). The pane's changed files (the first 100:
   path, what changed, +/−, the developer's Viewed mark) come in the description's one GraphQL request (`detailQuery`, `server/pr-inbox.ts`): 1 point
   measured, the same as without them, so opening a PR still costs what it did. No patch rides it. A file's patch is
   read only when that file opens (`follow.pr-patch`, `pr_patch`): the REST files page that holds it (100 files a
   page, the list's order), once for the PR's head, so the other files on that page open without a read; a new head
   reads again. The All view reads the same page: up to 12 files an ask
   (`also`), and asks at the same time share the one read. Nothing is read for a path the PR's read didn't list. Past 100 files, the next page is read only on ask
   (`follow.pr-detail` with `filesAfter`, `pr_detail`'s `files_after`). Guarded by `tests/pr-files.test.ts`.
