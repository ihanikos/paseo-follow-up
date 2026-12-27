62. **A settings link lands on its category** (`settings-link-lands-on-its-category`). Paseo 0.16 draws a plugin's
   settings screens as tabs on its plugin page, so there each settings category (General, Connections, Agents,
   Pull requests, Dispatch, Display, in that order) is its own screen and Follow-up draws no tabs of its own; 0.15 lists every
   screen as a ••• menu row, so it keeps one screen with Follow-up's tabs (`client/settings-screens.ts`, detected from
   the 0.16 client API). General keeps the old id `projects`, so saved links land on the first tab. Every link into
   settings passes its category to `openSettings`, which remembers it and opens the screen that shows it; nothing
   writes the category and then opens settings. Guarded by `tests/settings-screens.test.ts` (both hosts, every
   category, the host's refusal of an unknown screen id). A page that moved into another one keeps opening: Following's id
   opens Agents (`categoryOf`), saved or linked.
