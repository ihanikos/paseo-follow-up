114. **Dispatch's sidebar row is optional; Dispatch stays reachable** (`new-row-is-optional`). The sidebar's
   Dispatch row (called New before 2.4) is one Display switch, `enable_new_sidebar_row` (on by default; unreadable means
   on, invariant 7), shown in Settings → Display → Sidebar (invariant 332; Dispatch's page points there) and set by agents with `set_display`; the row is registered only while
   it's on, live on every device (`contributeNewRow`, `client/new-entry.tsx`). Off removes only the row: Home's
   + Dispatch, ⌘K and Dispatch's key never read it. Where the switch shows, so does the tip to hide Paseo's own New
   workspace row, naming the place (Paseo 0.17.4 gives plugins no way to change or open its sidebar settings;
   [docs/dispatch.md](docs/dispatch.md#paseos-new-workspace)). Every user-facing name for the feature builds from
   `shared/new-name.ts`, so a rename is one line, and ⌘K still finds it by its old name. 2026-11-25, the developer:
   "The "New" button on the left sidebar should be optional and configurable in the onboarding and settings, also
   recommend on its config to turn off the "New workspace" default button". Guarded by `tests/new-row.test.ts`.
