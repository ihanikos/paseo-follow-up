379. **One search over the Pull requests page** (`search-on-the-pull-requests-page`). "/" (and the header's search
   icon, on a phone too) opens one field under the header that matches each PR's title, number, author, repository and
   the name of the tracked Paseo workspace it belongs to (the one its Open workspace opens: `workspaceTitle` beside
   `workspace`, from the same lookup), with the matcher every other search uses (`filterItems`, `tokenMatch`,
   invariant 28). It filters the sections in place (`searchInbox`, `shared/pr-inbox.ts`): each keeps its matches in
   its own order and its count, the sections column and the counts line follow; sections with none are not drawn, All stays the sections column's (never a card unless focused, `drawnSections`) so each
   hit shows once, a row found by a field it doesn't show says which
   ("Workspace · Billing retries", `matchedBy`, as Home's search does, invariant 15), and no match at all says so. Esc clears and closes it. `pr_inbox` takes the same `query` through the same function, so
   an agent sees what the page shows. A custom section's PRs stay in their built-in sections, and its gear says so
   under Edit filter… (`ALSO_ABOVE`). "/" is in the keys sheet, is never Paseo's and means search on Home too.
   ⌘F (Ctrl+F) opens the same search, or goes back to it with its words selected (`usePageFind`, `client/page-find.ts`;
   `findOwner`, `shared/prs-keys.ts`). It works wherever focus is while the list is on screen, the sidebar row that opened
   the page included, and stays with whatever else has a find: another tab or chat in front, an open menu or dialog, any
   field or editor but the search itself, the Stats and Issues views, and the PR open beside the list, whose text the
   browser's find searches (focus in it, or the last click on its text). Paseo's desktop app has no find of its own, so
   there a press in that PR searches the list instead of doing nothing. A PR panel docked in the page (invariant 462.2)
   keeps the key as a dialog does, in the desktop app too. A held ⌘F never lets its repeat reach the browser.
   2026-12-22, the developer: "in the PRs list page, make cmd+f also search". Guarded by `tests/pr-search.test.ts`,
   `tests/pr-find-key.test.ts` and `scripts/screenshots.mjs --only prs-find`.
