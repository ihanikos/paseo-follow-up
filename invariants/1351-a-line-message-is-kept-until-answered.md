1351. **A message on a line is kept until the Assistant answered it** (`a-line-message-is-kept-until-answered`). What
   the developer writes on Slack or Telegram for the Assistant is in `owed.json` before it is handed over, and leaves
   only when it finished the turn that had it (never the end of another turn, or one Paseo queued it behind) or was
   stopped after it sent something in that conversation; one that failed after a first "on it" leaves the message owed.
   A turn that already ran when the message joined it had it only if the Assistant wrote in that conversation, or called
   a tool after it: else the message waits for its own turn, two minutes from that end, and then goes again
   with no line and no outage, later each time it is missed. A turn that begins meanwhile decides, also one that begins
   while the earlier one is read: nothing goes into it, and it had the message if it began with it or with nothing of its own.
   The end of a turn is told only once its rows are read. Until then it isn't known yet, never "none": only two minutes
   after the last turn was seen running does the message count as never started, so an end that never comes still sends
   it again. An end told later than that still counts, unless the message went again already.
   A finished turn that couldn't be read may have only compacted: the message is done if the Assistant wrote in that
   conversation, else the turn is read again for two minutes, and the message goes again if that shows no answer.
   A failed or stopped turn sends it again: after the usage limit's reset, else after 5, 15, 30, 60 minutes, or as soon
   as the Assistant finishes another turn; never while Session Guard holds the Assistant, whose resumed turn counts. A
   second stop of the same message by a person is on purpose: not sent again, one line says so. Each try has its own
   queue key, so a restart sends none twice, and says on a `[thread] ` line that it is sent again (invariant 1282): the
   words stay the developer's. Follow-up itself, without AI, says why and until when once per outage on each line, and
   once per turn that a message waits behind that it is next. Its images stay until it is answered. A line whose chat or
   member changed gets neither. Nothing owed: no timer; no line: nothing loads. 2026-12-24, the developer wants
   everything to go through the Assistant, so a silent Assistant would be a silent line. `server/line-owed.ts`. Guarded
   by `tests/line-owed.test.ts`, `tests/a-turn-answers-only-what-it-had.test.ts` and `scripts/check-assistant-out.mjs`.
