429. **Follow-up's rows carry its mark** (`follow-ups-rows-carry-its-mark`). Every row Follow-up adds to Paseo's
   sidebar other than Follow-up's own (Catch up, Dispatch, Pull requests: every `SIDEBAR_CARD_ROWS` id
   but `follow-up-overview`) draws through `OwnedSidebarRow` (`client/sidebar-mark.tsx`), which adds Follow-up's
   glyph, so its rows read apart from Paseo's at a glance. Follow-up's own row needs none: its icon is the glyph.
   It is a faint 12 px glyph last in the row's trailing slot (`markedTrailing`), after any count or key; a corner badge
   on each row's own icon was tried and dropped (illegible at sidebar size, its cut-out ring fought hover and active).
   Settings' picture of the sidebar draws the same mark. 2026-12-12: the rows' icons and owned titles told them apart
   only in Paseo's Settings, not in the sidebar itself. Guarded by
   `tests/sidebar-mark.test.ts` (a row drawn with a bare `SidebarRow` fails it).
