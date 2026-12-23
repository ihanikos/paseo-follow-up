84. **Ask is validated** (`ask-is-validated`). A source no recipe fits is read only through Ask (`shared/ask.ts`,
   `server/ask.ts`), off until the developer (or an agent's confirmed `set_brief_sources`) turns it on per source, and
   only after a preview under `ASK.previewMs` (24 h) old that didn't fail; a preview turns nothing on and never feeds the
   ranker. The model only proposes: at most `ASK.calls` reads, each refused unless the tool is one of that server's
   read tools and every argument is one its schema takes, of its type (`validateCall`, also re-run on saved steps),
   and every id is one the server gave (a-source-can-look-up-an-id);
   Follow-up runs them through `SourceDirectory.callTool` (`tool-read`, sources-are-read-only). Its items are at most
   `ASK.items`, with a link only when a reply carries it (`validateItems`). It runs on the Summaries role's fast model,
   once a workday morning with the sources check (the-brief-has-one-timer), its plan reused for a week; the ranker reads
   the stored items and never asks. Guarded by `tests/ask.test.ts`.
