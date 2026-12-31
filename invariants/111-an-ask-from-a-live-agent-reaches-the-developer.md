111. **An ask from a live agent reaches the developer** (`an-ask-from-a-live-agent-reaches-the-developer`). Archived
   is Paseo's state, never a latch Follow-up keeps. A workspace Paseo shows live (`paseoShowsLive`, `shared/reopen.ts`:
   listed and not mid-archive, or its record archived with its main agent unarchived in it, since a prompt unarchives
   only the agent and sends no event) is never read as archived, and its main agent's Needs-you row is never gone: the
   main agent's turn start, any of its tool calls and the engine's pass over archived workspaces reopen both, and the
   turn start also ends a Done, so new scope makes it working again. While Paseo still has it archived, no tool answers
   ok for an ask nobody sees: write tools refuse with why and what to call (`archivedAskError`), and `needs_you` still
   reaches Needs you and says so (`ARCHIVED_NEEDS_YOU_NOTE`). 2026-11-25: a Done workspace was archived; the developer
   unarchived its agent and gave it new scope in chat, and its two `needs_you` kind=decision calls showed nowhere and
   answered ok, because `w.archived` and the row's `goneAt` were cleared only by `enroll_workspace` and an unarchive
   event nothing sent. 2026-12-30: a followed workspace another plugin made with `background: true` was archived on
   every tick and its agent's open questions closed, because Paseo's plain list leaves such a workspace out;
   `withFollowed` (`server/directory.ts`) now asks for it and its agents by id, and nothing lists them. A plain list proves nothing about such an agent: not loaded, not fresh, not gone. Guarded by `tests/archived-asks.test.ts`,
   `tests/followed-background-workspace.test.ts`, `reopenViolations` and `INVARIANTS`.
