220. **The new workspace view is an opt-in beta and never costs more** (`new-view-is-an-opt-in-beta`). The
   index-and-reader view (`client/view-r.tsx`, `client/view-r-header.tsx`, `shared/view-r.ts`;
   [docs/client.md](docs/client.md#the-new-workspace-view-beta)) draws only while the Display field
   `enable_workspace_view_beta` is on: Settings → Display → **New workspace overview**, off by default
   (unset or unreadable reads off, invariant 7; `set_display` sets it). Every reader asks `newViewOn`
   (`shared/display.ts`). Neither key the 2.7 betas stored is read (zod drops both): `enable_new_workspace_view` was
   saved false when never touched, then `use_previous_workspace_view` false when never touched meant the new view, so
   no stored value tells a choice apart (2026-12-07, the developer: "make it beta again and not the default";
   supersedes Q238). Off, `WorkspaceView` draws exactly what it drew before. Opening the view and
   a new question arriving draw no more texts or views and make no more reads than the previous view on the same packed
   workspace (`tests/support/view-r-cost.ts`; 2026-12-03: tab 1440 open 243 texts · 244 views · 5 reads against
   296 · 572 · 8, side panel 440 92 · 103 · 5 against 297 · 536 · 8). Every section of the index folds from its header
   (click or Enter), per device (`useFold`, invariant 132), and folded keeps its count and most urgent state in words
   (`sectionSummary`). Guarded by `tests/view-r.test.ts`.
