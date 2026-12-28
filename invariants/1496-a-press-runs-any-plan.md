1496. **One press on the Assistant's card does what its option says** (`a-press-runs-any-plan`, `server/card-acts.ts`,
   `server/card-runner.ts`). An option can hold any dry run of the Assistant's own that is on the list in
   `server/card-acts.ts`: a message to an agent, reviewers, checks and repairs, the list, a setting. The worker keeps the
   call and writes the option from it, a message whole, with whom it goes to. Making, checking or looking at a card never does any of it. Only the developer's own press runs it, saved
   to disk before it runs, so two presses or a restart do it once. Right before, the same dry run is made again: when it would do
   something else, nothing on that option runs and a new card says what it would do. A set that goes partly says which, and
   its new card holds the rest. After a restart in the middle, or when it throws once it began, the worker looks first and
   says "done" only for what that shows; a message, a rerun or a repair that may have gone is never done again by itself,
   and a card says that nobody knows. One limit holds for the whole press, its new card included, so one that doesn't answer
   doesn't hold up the next. It is given up on before the card says so, and what wakes up later does nothing any more. A
   setting's words name what changes, from what and to what. Another agent's question
   shows its own words and the whole answer, isn't answered when it changed, and isn't on a card at all when it may ask to
   merge, post, close or archive. A setting that lets agents merge or post by themselves says so in plain words, and a
   workflow is shown and compared by what it holds and held before, once more in the save itself, which changes nothing when it was edited
   in between. Reviewers are the ones the card named, and a rerun is of the commit it was checked for. A press from a place that couldn't show
   the whole message, or hid a part of it, does nothing and says to open the card. A message goes out as the Assistant's, sent on the
   developer's press, never as their words. What merges, posts, closes, archives, starts work or says whom a chat line
   answers isn't on the list, and a new tool or settings field has to be sorted. 2026-12-27, the order: "a card's option
   runs any plan the Assistant has". Guarded by `tests/card-acts.test.ts`, `tests/card-acts-list.test.ts` and `tests/a-card-runs-only-on-a-press.test.ts`.
