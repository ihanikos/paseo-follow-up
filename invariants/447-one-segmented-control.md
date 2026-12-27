447. **One segmented control** (`one-segmented-control`). Every two-or-three-way choice on the Pull requests page draws
   through `Segmented` (`client/kit.tsx`): the page's List | Stats, the pane's Description | Conversation | Files (each
   count in a badge) and the files' List | Tree | All. A tinted track with the picked segment raised, hover tints, keyboard
   focus rings, 44 px segments on a phone. The pane's sections are tabs: the section in view is the picked one (the
   pane's scroll spy), and a pressed tab holds while its jump scrolls; where the conversation stands
   beside the description both are in view, and the pressed one of the two stays picked. 2026-12-14, Tom on the old dotted line: "They
   just don't look like buttons / tabs". Guarded by `tests/pr-jump-counts.test.ts` and `tests/prs-polish.test.ts`.
