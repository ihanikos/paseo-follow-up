1227. **A card stays until its last item is settled** (`a-card-stays-until-its-last-item-is-settled`). A chat's Needs you
   card holds the agent's ask and every item beside it. However one is settled (dismissed, answered, Done, allowed or
   denied, on this page, Home, the phone, Telegram or by an agent), in any order, it becomes one short line where it
   stood and leaves the header's count; every item still open stays whole and can be answered there, and an Undo brings
   an item back in its place. A row that leaves on its own says Done only when the data proves it (its PR is merged);
   otherwise (a new commit, a red check, a closed PR, an alert taken back) it leaves without a line. The card collapses to the ask's one line only when nothing on it is open. What a closed
   ask's card held is recorded by the server as it closes (`Brief.beside`), so a reload draws the same card and an old
   card never opens again for an item that arrived later. 2026-12-22, the developer: a card had two items; he dismissed
   the first and the whole card collapsed to "Removed · <its text>". The second was gone from view: "I expect it to
   still show the other one". The chat had drawn the block only while the agent's own ask was open. Guarded by
   `tests/card-keeps-open-items.test.ts`, the status invariant of the same name in `INVARIANTS`, and
   `scripts/screenshots.mjs --only card-keeps-items`.
