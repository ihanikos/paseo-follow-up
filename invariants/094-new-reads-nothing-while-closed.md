94. **New reads nothing while closed** (`new-reads-nothing-while-closed`). Closed, New makes no request: no feed, no
   timer, no mcpproxy call. Open, it reads the Linear list once (shared for 60 s), one issue per paste, and a search
   only on an explicit press. Home reads dispatches from its own feed (on Paseo 0.15, once at start, when New
   closes and once when a dispatch its toast follows settles, `onDispatchSettled`). Settings → Dispatch reads New's own settings once when the tab opens, never Linear. The only timers are a
   queued dispatch's retry and the toast that follows a dispatch just picked (invariant 265), which reads that one
   record a second only while it starts and stops once it settles, is queued for Paseo, or after three minutes.
   Guarded by `tests/new-dialog.test.ts` and `tests/new-settings.test.ts`.
