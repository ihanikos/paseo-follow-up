1605. **A view reads the pictures it shows** (`a-view-reads-the-pictures-it-shows`, `useNear` and `useMediaData` in `client/card-data.ts`,
   `client/media-reads.ts`). A picture on a card is read when its box comes within 400 px of the screen, at most 4 reads
   at once, and a thumbnail as a small version (`width` on `follow.card-media`, `server/small-png.ts`, made once and kept
   beside the original); the full picture only when it is opened, with the small one shown until then. Its height is known
   before it is read (`sizes` in `follow.cards`), so a scroll to what is below it lands. What was read is
   kept by size, 24 MB. 2026-12-29: opening a workspace with 72 made-up pictures sent 72 calls at once and 11.9 MB; Paseo
   opens a connection for every plugin call, so everything else the view asked for waited behind them. Guarded by
   `tests/a-view-reads-the-pictures-it-shows.test.ts`: 90 pictures start at most 4 reads, and none far below the screen.
