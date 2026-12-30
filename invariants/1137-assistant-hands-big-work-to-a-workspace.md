1137. **The Assistant hands big work to a workspace** (`assistant-hands-big-work-to-a-workspace`). The Assistant does
   quick things itself (answers, lookups, a single action, a short read-only check). Work that needs subagents, code
   changes or a PR, or a long run goes to a new top-level workspace through `start_workspace` with `pr: false` (New's
   hidden Do the work action), whose own main agent runs it; it is never parented to the Assistant. The developer's
   own words, quoted, are the go-ahead for it (`a-true-quote-starts-it`).
   The start, each new question from that workspace and each Done that holds reach the live Assistant once each, with
   the workspace's name and link and where the developer asked (`server/handoffs.ts`), so it tells them there; the ask
   stays the workspace's own Needs-you card, never copied. A subagent the Assistant starts anyway gets one plain nudge
   (PostToolUse, at most once in 10 minutes), never a block. 2026-12-21, the developer gave the Assistant a job over
   many workspaces and it started six subagents itself: none of that work had a sidebar, tasks, PR tracking or cards,
   and it filled the Assistant's context. Guarded by `tests/assistant-hands-big-work-to-a-workspace.test.ts`.
