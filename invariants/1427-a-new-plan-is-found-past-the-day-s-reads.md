1427. **A new plan is found past the day's reads** (`a-new-plan-is-found-past-the-day-s-reads`). `COMPASS.extractionsPerDay`
   counts model calls, and finding a plan's link takes none. So once they are used, a place of a source with Posts the
   plan is still read (`Compass.readPlace`, `readDocPlace`) and its newest link goes on (`onPlan`). Its words wait: the
   place says "Paused until tomorrow", its cursor stays, and the next day's read takes them. Other places aren't read.
   2026-12-27: a long hold ended, the backlog used the day's reads in one morning, and a plan posted after that would
   have waited for the next day. Guarded by `tests/compass-move.test.ts`.
