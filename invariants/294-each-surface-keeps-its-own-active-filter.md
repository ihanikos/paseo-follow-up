294. **Each surface keeps its own Active filter** (`each-surface-keeps-its-own-active-filter`). Display's Active filter
   (Any time, Last day, Last week, Last month) is per surface like the sort: Home's is the Display field `home_active`,
   the sidebar view's `sidebar_active`. Each surface's Display menu (and its Settings → Display row) writes only
   its own key (`activeFilterPatch`), neither is seeded from the other, and unset or unreadable reads Any time
   (`activeWindows`, invariant 7), so an upgrade shows everything. It thins only rows that ask nothing: Needs you,
   Older, Sending, Working, Later (snoozed) and pinned rows always show (`keepsAnyway`, `shared/home-arrange.ts`), so
   no badge or phone count moves and an old unanswered question never disappears. Active means the newest agent turn,
   message to an agent or Paseo workspace activity (`Workstream.activeAt`), never Follow-up's own `updatedAt`, which its
   PR polls move. A workspace with no Needs-you row still has its agents' own activity (`newestActivity`: the newest last prompt, last turn needing attention or `lastActivityAt`, never Paseo's `updatedAt`, which a sign-off, rename or label moves; the
   worker's `follow.agent-titles` read, then Paseo's agent stream, re-rendering only when it moves an hour), since Paseo
   0.19's workspace descriptor sends no `activityAt`; 2026-12-06 renders: without it every signed-off workspace hid. Without that map (an older worker, or before the first read) the filter fails open and hides nothing (`HomeModel.activityKnown`, invariant 7); with it, a workspace with no known activity counts as old. A filtered list says what it hides in one line ("Active in the last week · 19 hidden", Show all);
   search ignores it. 2026-12-06, the developer (Q239): "give the option to change the filter for both the sidebar and
   homepage, and don't sync them, like the sorting." Guarded by `tests/active-filter.test.ts`.
