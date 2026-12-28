1115. **Every divider is saved** (`every-divider-is-saved`). Every draggable divider in Follow-up is a `DisplaySplit`
   (`client/display-split.tsx`) with its own Display field in `SPLIT_FIELDS` (`shared/split.ts`): Home's right pane
   (`home_detail_fraction`), Catch up's queue rail (`catch_up_rail_fraction`), the Pull requests page's pane
   (`prs_pane_fraction`), a review session's pull request (`review_pane_fraction`) and the workspace view's index (`view_index_fraction`). No client file draws a raw
   `ResizableSplit`. Each field is optional with no schema default (unset draws the divider's own default, which
   follows the window's width) and is clamped to its range. A drag saves once, when it ends, per developer on the host,
   so the share survives a reload, an update and another device (invariant 500), and `set_display` sets it. This
   device keeps the last share as its first-paint seed (`readSplitSeed`), so a reload draws the saved share from the
   first frame. The host's value wins once read (`splitFraction`). 2026-12-20, the developer: "remember the placement
   of the divider in the middle between the PR list and the PR itself, so when I drag it it stays there". The page drew
   its split with no saved share and a no-op `onCommit`, so every drag was dropped on release. Guarded by
   `tests/dividers-persist.test.ts`, `tests/view-r-tab.test.ts` and `INVARIANTS` (`every-divider-is-saved`).
