105. **The Overseer starts what the developer asked** (`the-overseer-starts-what-the-developer-asked`). The Overseer's
   `start_workspace`, and New's `dispatch` when the Overseer calls it, on this host or another, start a workspace only on the developer's own
   words, quoted (`a-true-quote-starts-it`), or on their press on a card (`a-press-is-remembered`), checked at the dry run and again at the
   confirm. Deterministic: no model call. The new agent gets the issue by its key and the quote as the developer wrote it, never the
   Overseer's paraphrase. Several issues may share one workspace (`linear_keys`): one plan. The Assistant's `task` goes
   along with the keys as a brief (`briefLines`): at most 2,000 characters, headed as its words and quoted line by line,
   for what the issues don't say, never a summary of them; a longer one is refused, not cut. New's built-ins are short: the source, one line telling the
   agent to read all of it itself (dropped for typed words, which have no key), what to do, and only Follow-up's own
   steps; they never paste its body (`{body}` only in an action that asks for it). 2026-11-23, the developer on 2.4.0-beta.4: "Can you create workspaces for
   these" with two keys was refused, and the Overseer put up a card asking again. The same day: "the overseer read the linear issues and wrote their contents in the requests to the agents…
   no need to chew their food for them". Guarded by `tests/overseer-start-gate.test.ts`,
   `tests/one-press-several-issues.test.ts` and `tests/dispatch-flow.test.ts`.
