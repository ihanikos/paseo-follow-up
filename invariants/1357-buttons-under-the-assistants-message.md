1357. **Buttons go under the Assistant's message** (`buttons-under-the-assistants-message`). The Assistant puts an agent's
   decision in its own words and names it when it sends (`slack_send` / `telegram_send`, `decisions`), and Follow-up puts
   a button per option under that message, on Slack and Telegram alike. A press records the
   developer's answer as the card does and never starts an Assistant turn; the message says what was chosen. Answered or withdrawn first, it says so in one line and a press isn't recorded. A
   letter counts only when it can mean one thing: a reply that is just the letter, to its message (in a
   Slack thread also the last one sent there, with no other open). Everything else goes to the Assistant. A decision that
   isn't open sends nothing; the same key sends once, across a crash. One sent by an agent before this works as it did.
   Pictures that don't fit the message's one album are never left out silently: the cards they're on are named.
   A message that went out keeps its buttons working also when saving it failed; the next try saves it.
   **A person can read it** (`decisions-a-person-can-read`, `server/line-decision.ts`). One decision is one message, three at most at once,
   sent in order; when one fails, what went out stays answerable and the same key sends only the rest. It starts with what it asks, in bold. Every option has its
   letter and words above the buttons, and the recommended one says "(Recommended)" there. Buttons are short, never cut, and
   letters alone when one label is too long. Nothing is posted
   that the reader didn't ask for: a text to copy (alone in its message) and a new agent's instructions stand behind a button, come whole on a
   press of someone whose press counts, once, and act by themselves in no way. A start is one line with every name,
   and what isn't usual under it; what is hidden or doesn't fit is never started from there. The sender gets every
   message that went back as it was read, `dry_run` gives it before, and what went out earlier is only named. This holds for what Follow-up posts by itself too.
   2026-12-29, the developer, about a message with several decisions: "I don't get anything, is this a follow-up bug?"
   2026-12-24, the developer: "think of it like this - I'm phoning my personal assistant". `ChannelDecisions.put` in
   `server/telegram-decisions.ts`. Guarded by `tests/line-decisions.test.ts` and `tests/decision-buttons.test.ts` (two threads and two agents, both with a
   Q1, a file saved by the version before) and `scripts/check-assistant-out.mjs`.
