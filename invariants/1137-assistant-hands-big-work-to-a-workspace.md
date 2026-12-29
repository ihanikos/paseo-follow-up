1137. **The Assistant hands big work to a workspace** (`assistant-hands-big-work-to-a-workspace`). The Assistant does
   quick things itself (answers, lookups, a single action, a short read-only check). Work that needs subagents, code
   changes or a PR, or a long run goes to a new top-level workspace through `start_workspace` with `pr: false` (New's
   hidden Do the work action), whose own main agent runs it; it is never parented to the Assistant. The developer's
   own request is the go-ahead for such a job with no issue key (`asksForWork`, never the channel's envelope), until
   it is done or taken back (`a-request-counts-until-it-is-done`); a
   question, a "don't" or a message from anyone else is not, and a key still needs its own approval (invariant 105).
   The start, each new question from that workspace and each Done that holds reach the live Assistant once each, with
   the workspace's name and link and where the developer asked (`server/handoffs.ts`), so it tells them there; the ask
   stays the workspace's own Needs-you card, never copied. A subagent the Assistant starts anyway gets one plain nudge
   (PostToolUse, at most once in 10 minutes), never a block. 2026-12-21, the developer gave the Assistant a job over
   many workspaces and it started six subagents itself: none of that work had a sidebar, tasks, PR tracking or cards,
   and it filled the Assistant's context. Guarded by `tests/assistant-hands-big-work-to-a-workspace.test.ts`.
