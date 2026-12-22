1213. **An ask carries its text.** (`an-ask-carries-its-text`) A text the developer sends or pastes themselves is on the
   item that asks them to, whole, with Copy:
   - **One field, `text`**, on `needs_you` (an ask, never `done` or `questions` alone), `ask_question` and a blocked
     task's `update_obligation` (`shared/ask-text.ts`). Line breaks and indents stay. Over 3,000 characters it is refused
     and sent to a card, never cut.
   - **One block, `CopyText`**, wherever the item draws, while it is open. A long text folds; Copy takes all of it.
   - **Another text replaces the question.** Asked again with a different text, the open question is superseded, never kept
     with the old draft; asked again with none, its text stays.
   - **On one decision only**: `needs_you` with two refuses it.
   - **On Telegram and Slack** it is its own message right before the question, every character as given; if it can't go, the question says it is in
     Paseo.
   - **It follows its task**: a status write keeps it, a new one replaces it, and it leaves with the ask. A `needs_you` that
     folds into another card says its text isn't on it and which call puts it there.
   2026-12-22, the developer, on an action whose text was only in the chat: "put everything in the needs you item or a
   custom card or reference / link explicitly to somewhere". Guarded by `tests/ask-carries-its-text.test.ts`.
