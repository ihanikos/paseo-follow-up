1275. **Home's feed sends only what moved** (`home-feed-sends-what-moved`). A change to Home's data reaches a client that
   asks for parts (`patch: true` on `follow.home-feed`) as the fields that moved, and for the lists that grow with an
   install (`LISTS`, `shared/home-parts.ts`: More context asks and Catch up notes) as the rows that moved, by id. The
   first value is whole. Each part is numbered (`seq`) and goes only on the copy right before it: a client that missed
   one subscribes again, once, and draws nothing from the gap; a push that didn't go out leaves that subscriber's next
   one whole (invariant 290). What didn't move keeps its object in the client, so nothing drawn from it is drawn again.
   The result is exactly the worker's value. An older client gets whole values as before. A new list in Home's value
   that grows with an install goes in `LISTS`.
   2026-12-23, the developer: "make everything snappy and not laggy". On a big install the value was some 370 KB, almost
   all of it asks answered long ago, and every small change resent, parsed and redrew all of it. Guarded by
   `tests/home-feed-parts.test.ts` (`HOME_CHANGE_BUDGET_BYTES`, any run of changes ends at the worker's value, kept
   identity, a missed part).
