1561. **A request counts until it is done** (`a-request-counts-until-it-is-done`, `requestFor` and `AskedStarts` in
   `server/open-requests.ts`). When the developer asks the Assistant for a workspace, with an issue or without one, that request
   counts however it arrived (typed, steered into a running turn, Slack, Telegram, a voice note) and whatever came after
   it, until they say otherwise or a start was made on it. An agent's message, a notification or a schedule never hides it. Only their own words
   count (`developerTurns`, `ownWords`, `classify` and the ledger). An older request, or their newest one once somebody else wrote after it, counts only for the work it asked
   for: it names the issue, or shares its words with the task; when that can't be told, the start goes on a card.
   When neither shares a word with the work, their newest message wins over an older request as it does alone, and its words stay out of the new
   agent's message (2026-12-28: one old request nobody used turned every differently worded start into a card). "No", "not yet",
   "never mind" and the like after it end it; a message about something else doesn't. One in another script can't be read here,
   so an older request then goes on a card (in another language with Latin letters, a take-back isn't seen). The claim uses it up in
   `asked-starts.json` before the start is recorded, so one request starts its work once, also after a restart, and a start that failed gives it
   back. The new agent gets the words of that request, never what they said since. 2026-12-28, the developer asked on
   Slack for a workspace, an agent's message came in a second before `start_workspace`, and it answered that their latest message didn't
   ask for this work, so they had to press a button for something they had asked for. The rule asked for: "a request from the developer
   counts, however it arrived and whatever came after it, until they say otherwise or it has been done". Guarded by
   `tests/a-request-still-counts.test.ts`.
