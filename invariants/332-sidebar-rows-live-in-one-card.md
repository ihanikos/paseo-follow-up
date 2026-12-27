332. **Follow-up's sidebar rows live in one card** (`sidebar-rows-live-in-one-card`). Follow-up adds four optional
   rows to Paseo's sidebar: Follow-up (Home), Catch up, Dispatch and Pull requests. Each is one host-scoped Display field
   (`showSidebar`, `enable_catch_up_sidebar_row`, `enable_new_sidebar_row`, `enable_prs_sidebar_row`; on by default, unreadable means on, invariant 7), registered
   only while on, live on every device, and set by agents with `set_display`. All four switch in one card, Settings →
   Display → Sidebar (`SidebarRowsCard`, `client/sidebar-rows.tsx`), beside a live picture of the
   sidebar, and every row registered anywhere is in it (`SIDEBAR_CARD_ROWS`); Dispatch's and Pull requests'
   pages point there with no second switch, and the row of a feature switched off shows
   greyed with where to turn it on. Off removes only that row: Home stays in ⌘K, the search
   key and Back to Home, Catch up on Home's button and in ⌘K, Dispatch as invariant 114 says, Pull requests on Home's header icon and in ⌘K. Order and a per-device hide
   are Paseo's (its Settings → Sidebar, which a plugin can't read, set or open), and it lists plugin rows by title with
   one shared icon, so every row's title names Follow-up (`ownedTitle`, "Follow-up: Catch up") and every row draws a
   plain icon no other Follow-up surface uses (`ROW_ICONS`, `shared/sidebar-rows.ts`). One feature, one icon:
   Dispatch's is `NEW_ICON` (ClipboardPlus) on its row, Home's buttons, ⌘K and its Settings tab, so Plus stays Paseo's
   New workspace alone; no tool or magic metaphors. 2026-12-08, the developer: a Catch up row so Home becomes optional, and one setup section where every
   sidebar entry can be toggled. Guarded by `tests/sidebar-rows.test.ts` and `tests/new-row.test.ts`
   ([docs/client.md](docs/client.md#sidebar-rows)).
