1282. **Nothing sent to the line disappears without a word** (`nothing-sent-to-the-line-disappears`). Whatever the paired
   developer sends the Assistant on Slack or Telegram either reaches it or is named in one plain line in the thread. A
   forwarded message arrives with who wrote it, where and when, beside the developer's own comment. A part that can't be
   delivered (an image, a file, a kind nobody knew of) is named, and so is a cut. That line is saved with the message and
   sent until the service takes it or refuses it for good, across restarts. A pasted link's preview is no forward,
   and only an attachment whose address is in the text is one.
   A forward is someone else's words: content to read, never the developer's request, approval or answer. Every line of it
   carries `fwd> ` (a mark on each line, so nothing in it can close the block), and everything that asks what the developer
   said reads one function, `ownWords` (`shared/agent-text.mjs`), which skips those lines and what Follow-up and Paseo
   wrap a message in. A clip someone else recorded is marked too, and so are words that may be the forwarded message's. A message that holds a forward answers no decision and
   runs no command.
   2026-12-23, Tom: "I forwarded this message to you, why didn't you receive it? sounds like a follow-up bug". Slack puts a
   forward in the event's `attachments` and leaves its text empty; the line read only the text.
   Guarded by `tests/channel-forwards.test.ts`.
