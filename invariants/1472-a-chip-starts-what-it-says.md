1472. **A chip starts what it says** (`a-chip-starts-what-it-says`, `chipActs` in `shared/row-chips.ts`). A row's chip that
   starts work does so only when its label, drawn whole, says all that the card would have said before the press. When the
   label is cut, its option has a line under it (an issue that already has a workspace), the card has text above its
   options (what the new agent is told) or the question says more than its title (why a card came back), a press opens the
   card with that option picked, and sends nothing. On a phone the chip has the row's width and two lines (`tall` in
   `fitChips`); a label that needs more opens the card. The chip of an ordinary answer is one press, as before. The Assistant's own row has its first open ask's chips
   through the same `ChipLine`, with the same wait and Undo. A card that came back says its question once, as its title,
   with the reason under it (`underTitle`, shared/questions.ts), in the app, Slack and Telegram. Guarded by
   `tests/home-chips-start-work.test.ts` and `tests/one-press-comes-back-to-the-chat.test.ts`.
