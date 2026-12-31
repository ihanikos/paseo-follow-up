1213. **An ask carries its text.** (`an-ask-carries-its-text`) A text the developer sends or pastes themselves is on the
   item that asks them to, whole, with Copy:
   - **One field, `text`**, on `needs_you` (an ask, never `done` or `questions` alone), `ask_question` and a blocked
     task's `update_obligation` (`shared/ask-text.ts`). Line breaks and indents stay. Over 3,000 characters it is refused
     and sent to a card, never cut. It is measured in one pass, however long the call is.
   - **It answers only words that can mean it** ("the draft below"). A card the ask names is still linked, and renders or a
     page it shows nowhere are still refused. Clearing it reads the ask again.
   - **One block, `CopyText`**, wherever the item draws, while it is open, at Content size (invariant 479). A long text
     folds; Copy takes all of it.
   - **An answer counts for the text it was given on.** A task card's text is replaced in place, so each surface sends the
     one it showed (`askedText`) and a changed one is refused. On Telegram and Slack a typed letter never answers a question
     that took another's place there: the bot asks for its button.
   - **Another text replaces the question.** Asked again with a different text, the open question is superseded, never kept
     with the old draft; asked again with none, its text stays.
   - **On one decision only**: `needs_you` with two refuses it.
   - **On Telegram and Slack** it is behind a button under the question, and comes on a press, alone, every character as
     given (invariant 1357); if it can't go, the press says it is on the card.
   - **Beside a command it explains it** (`a-text-beside-a-command-explains-it`). On a card with a command the text stands
     above it, read as an agent's words (`RichText`: links, Markdown), without a box or Copy, unless the ask says to send
     or paste it ("paste this", "send Dana the note below"; `explains`, `shared/ask-text.ts`; in doubt it keeps Copy). The
     card decides, whatever the agent did, and the agent hears it in the reply to its call, when the card shown carries it. The rule reads English words only; in any language, a text asked for by itself, without a command, keeps its Copy.
     2026-12-31, the developer: "I don't get what's the text in the bottom and why it had a copy button". Guarded by
     `tests/a-text-beside-a-command.test.ts`.
   - **It follows its task**: a status write keeps it, a new one replaces it, and it leaves with the ask. A `needs_you` that
     folds into another card, or a task another question covers, says its text isn't on that card and which call puts it there.
   2026-12-22, the developer, on an action whose text was only in the chat: "put everything in the needs you item or a
   custom card or reference / link explicitly to somewhere". Guarded by `tests/ask-carries-its-text.test.ts`.
