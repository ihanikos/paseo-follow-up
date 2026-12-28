1497. **A card the worker makes is in the Assistant's chat** (`a-new-card-is-in-the-chat`, `newCards` in `server/questions.ts`,
   `Inbox.withNewCards` in `server/inbox.ts`). When what the developer picked comes to nothing, the worker makes a new card
   and tells the Assistant. The new card names the one it follows (`follows`), and the turn in which the answer message of
   that one arrives, naming the new card, has it as its ask, also when the turn says that nothing is needed. It is drawn
   once: a turn that was running as the card was made doesn't have it, nor does a later one, and one that is answered,
   closed or replaced by then isn't drawn. A message that holds several answers counts for each, and one that another
   message follows in the same turn still counts (`answersHeard`). A turn that was stopped or failed draws nothing, so the
   next one that ends by itself does. Words that only name the card, or quote the message, don't count. Invariant 905
   holds for every other question. 2026-12-28: the chat said that there was a new card and showed none, as the card is made
   just before the turn and a turn's end counted only what was asked in it. Guarded by
   `tests/a-new-card-is-in-the-chat.test.ts` and `scripts/shots/new-card-in-chat.mjs`. It is told once: a chat line gets it as it is made, and the turn's end sends
   nothing (`tests/a-new-card-is-told-once.test.ts`, through the real worker).
