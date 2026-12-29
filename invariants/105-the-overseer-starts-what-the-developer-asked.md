105. **The Overseer starts what the developer asked** (`the-overseer-starts-what-the-developer-asked`). The Overseer's
   `start_workspace`, and New's `dispatch` when the Overseer calls it, start a workspace only for what the developer
   approved and no start has used yet (`a-request-counts-until-it-is-done`; `startApproval`, `shared/overseer.ts`): a request in chat in any grammar (plurals,
   imperatives, polite questions, keys on their own lines) approves the keys it names; "yes", "go ahead" or "do both"
   approves the keys the Overseer proposed since the developer's previous message (its reply and its card); a card
   answer approves exactly the decisions answered New workspace. A key the developer didn't approve, or declined (Skip,
   "not ACME-14"), is refused by name; questions ("which open workspaces need me?") and refusals ("don't start a
   workspace yet") approve nothing, and "but not yet" or "not now" takes back the request before it. The refusal says what counts and suggests one plain ask, never that only the card
   counts. Deterministic: no model call. The new agent gets the issue by its key and the developer's own words
   (`developerNote`), never the Overseer's paraphrase. Several issues may share one workspace (`linear_keys`): one plan,
   and every key needs the developer's approval, at the dry run and again at the confirm. The Assistant's `task` goes
   along with the keys as a brief (`briefLines`): at most 2,000 characters, headed as its words and quoted line by line,
   for what the issues don't say, never a summary of them; a longer one is refused, not cut. New's built-ins are short: the source, one line telling the
   agent to read all of it itself (dropped for typed words, which have no key), what to do, and only Follow-up's own
   steps; they never paste its body (`{body}` only in an action that asks for it). 2026-11-23, the developer on 2.4.0-beta.4: "Can you create workspaces for
   these" with two keys was refused (the gate's regex needed `\bworkspace\b`, which "workspaces" fails), and the
   Overseer put up a card asking again; the same regex said yes to "which open workspace…" and let any approval start
   any key. The same day: "the overseer read the linear issues and wrote their contents in the requests to the agents…
   no need to chew their food for them". Guarded by `tests/start-approval-corpus.test.ts`, `tests/overseer-start-gate.test.ts`,
   `tests/one-press-several-issues.test.ts` and `tests/dispatch-flow.test.ts`.
