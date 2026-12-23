63. **A list that grows with a workspace batches, never throws** (`pr-scale-lists-batch-not-throw`). No schema cap
   fails because a workspace is big: lists that grow with its PRs, stacks, tasks, repositories or agents are bounded
   by `SCALE` (`shared/scale.ts`, far above any real workspace), and where the far side is untrusted (the browser
   exchange) the cap stays small and the sender batches to fit (`BROWSER_BATCH`, `BrowserBridge.request`). A list a
   model writes keeps its first items past the cap (`truncated`), a list a surface shows says "+N more" (`prRefs`,
   `browserWorkspaces`' `more`), and a producer that stores a capped list trims it before saving. A schema error that
   still happens never reaches a person or an agent as the validator's JSON: every RPC handler (`handle`) and
   `errorText` turn it into one plain sentence naming what didn't fit (`schemaErrorText`, `shared/errors.ts`) and log
   the issues. Every literal array cap in `shared/` and `server/` is a named bound or listed with why it doesn't grow
   (`FIXED_CAPS`). 2026-11-22, Tom: a workspace with one 65-PR stack showed `Too big: expected array to have <=50
   items` under its PR status: the status read sent every open PR in the repository to the browser companion as one
   command, whose schema allows 50. The same workspace showed Needs you's Merge check was cubic in a stack's length
   (a `find` per step of each PR's downstack; 2.5 s of one Home build at 520 PRs), now one memoised pass
   (`downstackScan`). Guarded by `tests/pr-scale.test.ts` (a 260-PR stack plus 12 repositories through status, Merge
   when ready, GitHub auto-merge, the panel, Home, pr-workspaces, agent tool inputs and the model replies) and
   `tests/check-linear.test.ts`.
   **Every list pages** (`every-list-pages`): a list that grows with use never draws or sends every row. On screen it
   draws through `usePagedList` or `PagedRows` (`client/paged-list.tsx`): folded, `PAGE.preview` rows and "Show all
   N"; opened, one `PAGE.size` page with "26–50 of 312", Previous and Next (`shared/paged.ts`); a search pages its hits
   and still finds across every page. On the wire, `follow.get` and `follow.list` carry live history whole and only the
   newest `HISTORY_KEPT` settled questions, batches and PR actions (`boundHistory`, `shared/history.ts`), and the
   Activity card reads `follow.activity` a page at a time, searched on the worker. 2026-11-26, Tom: "in this workspace
   for example I have tons of timeline items and questions, when I click "Show all" in the timeline it lags a bit then
   makes the whole sidebar scroll forever"; Activity drew every row, and follow.get carried ~680 KB for 175 questions
   and 400 batches. Guarded by `tests/paged-lists.test.ts` (render bounds, paging, search across pages, the wire
   bound, a scan for any "Show all" that draws every row) and `test:scale:live` (`pagedReplyVerdict`: the live-sized
   seed's 300-question, 400-batch workspace, enforced). **An agent tool's answer stays under `TOOL_BUDGET`** whatever a
   workspace's history: live items come whole while they fit, otherwise as glances with evidence-page pointers; finished ones (merged or closed PRs, done tasks, settled questions,
   batches, PR actions, quiet inbox rows, settled context asks, older release notes) come as the newest
   `PAGE.recentDone` plus a count with one line saying how to page the rest (`boundDone`, `agentView`, `offset`/`limit`,
   `history=<kind>`). **Finished items are never live** (`finished-items-are-history`): `shared/finished.ts` owns
   the history lifecycle for each kind, shared by `agentView`, `boundHistory`, task readers and `list_prs`.
   Closed questions (withdrawn or dismissed, even without an answer or with stale task references) are finished;
   an answer still awaiting delivery stays live, and a delivered answer still read by a live task stays as context.
   Completed, cancelled (including never sent) and superseded batches are history without needing a settlement
   timestamp; blocked batches with no settlement or supersession still need action.
   Merged and closed PRs are history regardless of disposition, and settled everywhere (`closed-prs-are-settled`):
   `settled` is `finishedPr`, so display, stack order, counts ("2 of 6 PRs merged, 1 closed", `prCountText`), the
   stack bar (closed fills in a muted ink) and the Done gate agree; a disposition is optional context nothing waits
   for. (What folds in the Pull requests section is `finished-prs-fold`'s: it never waits for a deploy.)
   2026-11-29, the developer: "also closed PR should be marked as settled, it doesn't seem like that"; closed
   PRs read "0 of 6 merged" and blocked Done until the agent gave a disposition. Guarded by
   `tests/closed-prs-settled.test.ts`. On 2026-11-27, closed unanswered questions consumed the
   live budget and reduced every recent-history glance to zero. The regression seed must retain `PAGE.recentDone`
   of every kind while fitting `TOOL_BUDGET`, and history pages must remain usable.
   2026-11-27: budget the representation actually sent, after summary compaction, never the larger intermediate RPC.
   Delivered answers retained as live-task context use compact question records (answer, delivery and task link);
   pending questions and pending deliveries stay whole while they fit. When live evidence exceeds the budget,
   every live section keeps schema-backed glances with `detail=full live=<kind>` offset/limit pointers to complete
   records. Compact evidence before fitting pages; never empty another section's live or recent-history glance.
   Shorten glance text further when needed, then cap each live section’s glances, urgent/newest first, with live
   page pointers for the rest. A large live queue must return state rather than throw a budget error (500 live tasks
   and 200 open questions; paging still reaches every full record). Pages retain exact original text.
   Finished tasks also use a schema-backed glance without evidence or notes; `history=tasks` returns their full
   records. Both summary and full must retain five of every kind with handler extras, even when the live-only
   payload exceeds `TOOL_BUDGET` (the 8-PR, 24-task, 13-question evidence-heavy regression).
   2026-11-26: a busy workspace's `workspace_status` summary was ~207k characters, 98% of it merged
   PRs, and the agent couldn't read its own status. Guarded by `tests/bounded-tools.test.ts` and the same
   `pagedReplyVerdict` (`follow.agent-status` summary and full on the live-sized seed).
   **Every tool, not only `workspace_status`** (`every-tool-reply-is-bounded`): any reply that embeds a workspace's
   data reuses this bounding, never its own lists. A report's local view is `agentView` reshaped (fitted with its
   `budget` to `REPORT_LOCAL_ROOM`; closed and archived agents are counts, `finishedAgent`), and `AgentActions.run`
   passes every action's reply through `boundReply` (`server/bounded-reply.ts`), so a stored workspace inside one
   comes as `workspace_status`'s summary. 2026-11-28 (2.6.0-beta.6): `report_issue` with `workspace_id` returned
   168,664 characters live (401 PRs, 345 agents, 174 tasks), and the scan then found `answer_question`,
   `dismiss_question`, `run_recovery`, `set_workspace_spec` and `set_task_trigger` returning the whole workspace on
   confirm (~1 MB on the live-sized seed). Guarded by `tests/tool-replies-budget.test.ts`: every bridge tool and action
   whose RPC contract's output reaches a workspace list is found by scanning the contracts and measured on the
   live-sized seed as sent; every other tool is measured or names why it carries no workspace, so a new one fails
   until classified; and `tests/report-subject-budget.test.ts`.
