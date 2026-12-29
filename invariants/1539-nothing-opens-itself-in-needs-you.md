1539. **Nothing in Needs you opens itself** (`nothing-opens-itself-in-needs-you`). Whatever Needs you holds, closed it is at
   most two workspace rows tall with its longest words, in the sidebar view, on Home and on a phone. A thing that stands
   for a list (the archive review, Still needed?, a fresh install's backlog) is one row, at most a workspace row tall: an
   icon, a title, one line (`NeedsRow`, client/needs-row.tsx). Only the developer's press opens it, in place, and another
   closes it. A single ask cuts a long reason and shows it whole on a press of its words. An archive review left open is
   open after a reload; the next week's starts closed (`view_choices.archive_review_open` holds the review's id).
   2026-12-28, the developer, with the sidebar full of the archive review: "this is too interrupting in the sidebar,
   make it be a regular one row notification that I can expand or dismiss, but not like this by default, it just takes up
   the whole sidebar". Guarded by `tests/needs-you-rows-stay-small.test.ts` (each one measured closed at four widths; a new
   component in Needs you's slots, or a new list on an item, fails until it is measured) and
   `tests/archive-review-row.test.ts`.
