1457. **A turn answers only a message it had** (`a-turn-answers-only-what-it-had`). Wherever a turn's end is read as an
   answer (a question to an agent, an answer sent to Progress, a message the Assistant owes on a channel), a turn that
   only compacted settles nothing, and neither does one that started before the message left, unless its items show
   the message joined it and the agent worked after it. Such a turn is read before its end settles a question, on every
   path; one that can't be read settles it without the text, so no question is left open. A message that
   arrives inside a turn is never the agent's own work, even where the provider lists it as a tool call (`isDelivered`, `shared/message-sender.ts`; `compactionOnly`, invariant 130).
   2026-12-27, an agent was told its question was "answered only in its own chat" while the question still waited behind
   a compaction: "A turn that started before the request reached the agent, or a compaction turn, must not count as its
   answer." Guarded by `tests/a-turn-answers-only-what-it-had.test.ts` and `tests/line-owed.test.ts`
   ([docs/needs-you.md](docs/needs-you.md)).
