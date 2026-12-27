289. **The sidebar step shows only where it helps** (`the-sidebar-step-shows-only-where-it-helps`). "Or make Follow-up
   the whole sidebar" (in `SidebarSetup`, on setup's In your sidebar page and Settings → Display → Sidebar) shows only on a
   Paseo with sidebar views (Follow-up registered its view, `markSidebarViewOffered`) and only while Follow-up's view
   isn't the sidebar (`useSidebarViewActive`); one function decides it, `sidebarSetupShown` (`shared/sidebar-setup.ts`).
   It is optional. On Paseo 0.21+ it is one click (invariant 801); before that, Paseo gives plugins no way to switch the
   sidebar view or open Settings → Sidebar, so it names the place in Paseo's own words with a picture of it.
   2026-12-06: a teammate didn't know Follow-up could be the sidebar; only the guide said so.
   Guarded by `tests/sidebar-setup.test.ts`.
