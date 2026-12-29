1565. **No word typed in a review is lost or sent twice** (`no-word-is-lost`). Every word typed is on screen, on disk or on
   GitHub, exactly once and on its line, or the developer deleted it: through two windows and two computers, an app that
   closes, a worker that restarts, a net that is slow or gone, a full storage, new commits and a GitHub that refuses.
   Its named limits, each let pass in one place only (`tests/support/words-world.ts`): two windows of one computer share one
   draft for a line or a thread; words typed while the storage is full, said so on the page, end with the app; words shown
   as waiting or sent and pressed again go twice; a changed comment and what it was changed from may both stay, and then
   both are shown, never one chosen for the developer. A find is fixed, or named here, never left out of the test in silence.
   Not covered: a direct Submit with words only, its answer lost and the worker restarted (its try is only in memory); more
   than 500 things sent or deleted a day (the worker remembers no more); words on their way to a phone's own storage (the
   test's windows have a browser's).
   2026-12-28, after several ways to lose or double review words were found one at a time: "every word typed is on screen,
   on disk or on GitHub, exactly once and on its line, or the developer deleted it".
   Guarded by `tests/no-word-is-lost.test.ts`: random orders of steps, and one directed case for a full storage.
