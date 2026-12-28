1101. **Group by stack keeps the sections** (`prs-stacks-in-sections`). On the Pull requests page, Group by stack (the
   `prs_group` view choice, invariant 1003) never changes which section a PR sits in or any section's count: every
   section holds exactly the PRs and counts of the flat list. Inside a section, a stack's PRs form one contiguous block,
   head first and its base (next to merge) last, and the block sits where its best PR sorts under the section's own
   sort (Updated: its newest; Waiting longest: the one waiting longest in Needs your review (invariant 1567), its oldest elsewhere; Title: its first title; Changes: its largest), ties broken by
   that PR's key, never by the order the read came in (`connectStacks`, `sortRows(…, blocks)`). No stack card is drawn.
   A block of two or more opens with one quiet line (the stack's name, where its other PRs sit when the stack is split
   over sections, Copy stack); a split stack's place tip names the other sections' PRs (`stackElsewhere`). Every
   section's header shows its sort. Rows never move under the pointer (invariant 489) and J/K walk the order drawn.
   The switch stays (2.9.0's place, look and `prs_group` key, off by default), so a choice saved under 2.9.0 carries
   over; off draws main's list, each PR its own row. 2026-12-20, the developer: "I anyway thought the grouping will be
   inside the existing groups" and "if I sort by waiting longest, that means that if one of the PRs, the 3 PRs, is
   waiting the longest, then it will be shown at the start", "I still want to see what needs my review ... the main
   categories. So don't change that." and "make sure there's still a toggle to show by stacks or not". Guarded by
   `tests/prs-stacks-in-sections.test.ts` and `tests/pr-stacks.test.ts`.
