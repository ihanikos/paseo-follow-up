1482. **An ask the developer's message is about is settled in that turn, or said once more** (`a-touched-ask-is-settled`).
   After the Assistant's open asks, its hook names the ones the developer's own words touch (`touchedAsks`): by number, by
   two words of its title or options that no other open ask has, or by a bare yes or no while one thing is open. Unsure
   is not touched, and an agent's report or a schedule touches nothing. A touched ask that is still open and not named in the
   reply is said once at the next turn's start, then it is an ordinary open ask. The turn's end says nothing (invariant
   995): it only counts, in numbers (`assistant-asks-count.json`). Guarded by `tests/touched-asks-are-settled.test.ts`.
