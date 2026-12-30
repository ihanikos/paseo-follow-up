1642. **One rail for every row** (`one-rail-for-every-row`, `RowsCard` and `SettingsSection` in `client/settings-rows.tsx`).
   Every row of a settings page begins 16 px from its card's edge (another row's option 56, or 24 on a phone), every card
   begins at the same place, and the groups are 24 px apart with 8 px under each name, on a computer that knows one host or
   several. Paseo 0.23 draws a plugin's settings inside a card per host once it knows two, and there it pulls its own rows
   16 px outward, takes a card's frame away and gives a section other distances. A plugin can't ask whether that is so, so
   rows always stand in Paseo's own card, which puts both right by itself, and the names are Follow-up's own. 2026-12-30:
   with a second host known, "When a new version is out" began on its card's edge beside rows that began 16 px in, in a frame
   inside a frame. Guarded by `tests/one-rail-for-every-row.test.ts` (the source, and the measure itself) and by
   `--only settings-pages` of `scripts/screenshots.mjs`, which opens every page with one host and with two and measures
   every row (`scripts/settings-rail.mjs`).
