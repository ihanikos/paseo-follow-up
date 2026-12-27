1433. **Back leaves the Pull requests page** (`prs-back-leaves-the-page`). While Paseo's sidebar is closed beside the
   page, whoever closed it, a Back button stands at the left of its header (wide web and desktop). One press goes to the
   newest place in the app's history that isn't the page, however many steps the page took itself (List, Stats, one PR
   to the next, a link), never one step that stays inside. With no such place, or with its workspace archived or gone,
   it is Follow-up's Home, never an empty page. 2026-12-27, Tom: "I want an exit / return button that closes the prs
   page and returns to where the user was". `shared/prs-leave.ts`, `client/prs-leave.tsx`. Guarded by
   `tests/prs-leave.test.ts`; `scripts/shots/prs-hide-sidebar.mjs` presses it in the app.
