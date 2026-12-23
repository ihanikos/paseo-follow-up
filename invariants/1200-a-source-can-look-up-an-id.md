1200. **A source can look up an id** (`a-source-can-look-up-an-id`). A source whose read tools need an id that another
   of its tools gives can be turned on. The planner may see up to `ASK.lookups` (2) replies, in one round, and gets
   `ASK.turns` (3) turns in all; each lookup passes the same check and read-only path as a read. Code finds where
   every id came from (`toStep`, `shared/source-plan.ts`): one that no reply holds and the server's own tool text
   doesn't have is never sent. After a look the planner has read the server's words, so an address in any argument is
   refused unless a reply or the tools' text has exactly it (`madeUpAddress`). Not covered: a bare host/path with no
   scheme, in an input whose name doesn't say link. The steps are saved with the text the model wrote, and a query is
   built from it anew each time, so two dates in one stay two. A plain word a reply also has stays the word. So a
   normal morning makes only the reads; when a read that needs a looked-up id fails, the lookups run again with no
   model, the read once more if the id changed, and an id that is gone is planned again, once. When it can't be
   planned, the row names the missing input, and a lookup that failed is the row's error, never "nothing for you".
   Nothing knows a product's name. The steps have their own key
   (`sources.stepPlans`), and ones that don't parse are dropped alone, so a rollback never costs the settings.
   2026-12-22, a user: a tracker "can't be turned on as a source: its tools need a cloud ID". Guarded by
   `tests/ask-lookup.test.ts`.
