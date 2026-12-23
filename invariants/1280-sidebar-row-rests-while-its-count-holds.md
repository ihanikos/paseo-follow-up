1280. **The sidebar row rests while its count holds** (`sidebar-row-rests-while-its-count-holds`). Follow-up's sidebar row
   reads Needs you's count from Home's model, which every change anywhere builds again. Only the small component that
   reads the count follows it (`FollowSidebarRow`, `client/live.tsx`); the row, What's new, setup's popup and the toasts
   mounted in it draw again only when the number or a prop from Paseo moves. Anything new mounted in the row goes
   inside `CountedRow` and follows what it shows by itself, never by the row being drawn: the Pull requests count follows
   the page's read and the minute clock (`usePrsSummary`, `client/prs-entry.tsx`).
   2026-12-23, the developer: "make everything snappy and not laggy". An open What's new drew its whole list again on
   every agent update. Guarded by `tests/sidebar-row-rests.test.ts`.
