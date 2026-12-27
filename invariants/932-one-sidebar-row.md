932. **One sidebar row holds every row's way in and its count** (`one-sidebar-row`). Display `sidebar_rows`
   (one row unless the developer chose `"four"`: unset and unreadable are one row, the default since 2.9.1; one of
   yours in settings sync, invariant 481) swaps Follow-up's four sidebar
   items (invariant 332) for one: Follow-up's own item, the same id so Paseo keeps its place and hide, with a button for
   each other row that is on, in the rows' order (Catch up, Dispatch, Pull requests, each still gated by its own switch and feature), and
   Settings, in the row's trailing slot. The one row is Follow-up's row, so while that row is off the sidebar shows the
   rows that are on (`oneRowOn` needs both; the default never hides a row the developer kept on) and the switch keeps
   the choice (`oneRowChosen`) for when it is back. The others are not registered (`rowRegistered`), so Paseo's Show menu lists one
   item instead of four. Every count the four rows and the buttons show comes from one function, `sidebarBadges`, and
   the Needs-you count still shows once (invariant 333). The open screen's button is lit (`oneRowLit`, one thing at a
   time); each button's name is its accessible label, its desktop hover title and, on a long-press, the row's name for
   a moment; a phone gets 44 pt targets. Settings → Display → Sidebar has the choice over its
   rows or buttons, and ticking one of those never changes a saved choice; agents use set_display. No new words: the buttons use the rows' own names and icons.
   2026-12-16, the developer: four rows are a lot, especially on the phone; one row, Follow-up opening Home, with
   inline buttons for the rest. 2026-12-20, the developer: "the sidebar on one row thing is not on by default to my
   friend that updated the plugin, I want that the default". Guarded by `tests/one-sidebar-row.test.ts`,
   `tests/one-row-default.test.ts` and `tests/agent-parity.test.ts`.
