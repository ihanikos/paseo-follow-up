1612. **A true quote starts it** (`a-true-quote-starts-it`, `findQuote` and `AskedStarts` in `server/open-requests.ts`). The
   Assistant starts what the developer asked for: it passes their own words as `asked`, and Follow-up checks one thing, that
   those words stand in a message the developer wrote to it (Paseo, Slack, Telegram, a voice note), whatever
   came after, as far back as it reads (4,000 rows or 14 days: `docs/ai-roles.md`); further back is a card that says so. Where words stand, never what they mean: whether they asked, and whether they took it back, is the
   Assistant's to read, and the reply gives back the whole message with its time. A quote is four words in a row or more, or a
   whole message; one shorter than that counts for the issue it names, or as the answer to the question right before it (a reply to another message answers that one).
   Never theirs: a forwarded or pasted part, a quoted line, an agent's message, a notice, a task's text, the Assistant's
   own words, also in single or double quote marks. A message that may be theirs, while nobody can tell who wrote all of it or when, starts nothing, and a yes after it answers no older question. A chat that can't be read is a card with that reason, never "you didn't ask". Words are used up by message
   and place (`asked-starts.json`), before the start is recorded, so a retry, a restart or a second call never makes a second workspace; the same
   words in a later message are a new request, and two organizations' issues with one key are two starts (`every-linear-server-feeds-the-queue`). No quote is the Assistant's own idea: a card with one press, unless the
   developer chose "Do it" (`own_ideas`), which no agent can. Undo takes a start back for an hour and loses nothing
   (`server/started-undo.ts`): the agent stops, and a workspace with unsaved work, a file git ignores that the
   project's own checkout doesn't have the same, another agent or a terminal stays, named. 2026-12-29: the
   check that guessed from the words whether something had been asked turned plain requests into cards; the developer asked for an
   Assistant that decides for itself. Guarded by `tests/a-true-quote-starts-it.test.ts` and `tests/an-undo-loses-nothing.test.ts`.
