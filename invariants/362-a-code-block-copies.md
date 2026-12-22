362. **A command for the developer is one press from the clipboard** (`a-code-block-copies`). Every fenced code
   block RichText lays out (a card's context, a reply, a Needs-you row, the Chat section) has a Copy button that copies
   the whole block, a clamped one too (`CopyButton`, `client/copy-text.tsx`); a `plain` line has none. A command the developer runs has its own field since invariant 1001 (`needs_you`'s
   `command`, drawn with Copy and Open in terminal); a ```` ```sh ```` block an older agent still writes in `context`
   becomes that field. The sync reminder stays:
   the workspace text asks for `sync_workspace` before the final reply, so the hold rarely
   continues a turn after its reply, and the reply Follow-up records is never the bookkeeping one (`finishedReply`).
   2026-12-10, an outside contributor: commands in agents' replies had to be selected by hand. Guarded by
   `tests/copyable-commands.test.ts`, `tests/markdown.test.ts` and `tests/follow-up-text.test.ts`.
