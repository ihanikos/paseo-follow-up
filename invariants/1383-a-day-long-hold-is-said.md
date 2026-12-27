1383. **A day-long hold is said** (`a-day-long-hold-is-said`). Background AI work that an account's limit has held for
   `LONG_HOLD_MS` (24 hours) heads the Activity page with since when, why and until when (or that no reset is known), marks the rows of the jobs it
   holds and Home's dot, and goes to the Assistant once per hold (`DayHolds`, `server/day-hold.ts`), naming only work that is on. A shorter wait
   stays on its own row, and the hour's own budget is never a day's hold. It ends with room, another agent or a passed
   reset. It asks `AiJobs.hold` on the Summaries loop: no model call and no timer of its own. 2026-12-24: every
   background job had waited for days while the page said "Running normally". Guarded by `tests/day-hold.test.ts`.
