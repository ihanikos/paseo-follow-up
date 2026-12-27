1438. **A stack gets a name in words, quietly** (`a-stack-gets-a-name-in-words`). With Summaries on, one background job
   on Summaries' agent (`server/stack-names.ts`) names every stack on the Pull requests page that has no answer yet:
   one call for all, through `AiJobs` (its budget, its hold, usage.jsonl), after the worker's own warm read and never
   because the page opened. The page shows the name it works out (invariant 1003) at once and the model's replaces it on
   a later read. An answer, a refused one too, is kept until the stack gets a title it didn't have, so a
   stack landing from the bottom keeps its name and asks nothing. A name an agent registered in
   plain words stays; a slug may be replaced. The key the stack shares is added by code (invariant 1003), never asked
   for, and a stack whose titles already share a name is not asked about. Titles are other people's words: the job has no tools (`outside`), and
   `checkStackName` keeps only a short name made from them, never one title copied, a key or number they don't have.
   Summaries off: no call, and no name of the model's shown. 2026-12-27, the developer: "The stack name is bad, maybe
   run a haiku model for stuff like this?" Guarded by `tests/stack-names-ai.test.ts`.
