1457. **A turn answers only a message it had** (`a-turn-answers-only-what-it-had`). Wherever a turn's end is read as an
   answer (a question to an agent, an answer sent to Progress, a message the Assistant owes on a channel), a turn that
   only compacted settles nothing, and neither does one that started before the message left, unless its items show
   the message joined it and the agent worked after it. A question to an agent settles only when the chat shows its
   message with the agent's work after it, by a turn that finished: on every path, after a restart too. A turn that was
   stopped, failed, never had it or can't be read leaves it open. The chat is read back to the question (`lookBack`) only
   while one is owed and the turn's own items don't show it. An agent that is archived or deleted, or whose conversation
   is gone, can't answer: what it owes fails at once (`gone`, `closeGone`). A message that
   arrives inside a turn is never the agent's own work, even where the provider lists it as a tool call (`isDelivered`, `shared/message-sender.ts`; `compactionOnly`, invariant 130).
   2026-12-27, an agent was told its question was "answered only in its own chat" while the question still waited behind
   a compaction: "A turn that started before the request reached the agent, or a compaction turn, must not count as its
   answer." 2026-12-28, it came back: the read of a compaction's turn ran out of time, and an unread turn still counted
   as an answer. "When the turn can't be read, don't say answered: keep it open." Guarded by `tests/a-turn-answers-only-what-it-had.test.ts` and `tests/line-owed.test.ts`
   ([docs/needs-you.md](docs/needs-you.md)).
