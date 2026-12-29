1350. **An agent's answer comes back to the Assistant** (`answers-come-back-to-the-assistant`). What the Assistant asked
   an agent for the developer (a request with `via: "assistant"`) never goes to Slack or Telegram by itself. Its
   answer, a failed ask, and ten minutes without an answer (which says so when the agent's turn was stopped or failed) each reach the live Assistant once. A `context_reply` that comes after
   the request had settled always reaches it too, once, marked as a correction, over restarts and as long as the request
   is kept (30 days); in Your questions it is unread again. The same text twice is told once. A question the
   developer withdrew is told to nobody, however often its agent still replies. Each is a notice with the
   developer's question, the workspace and agent, and where they asked, Slack's thread included; the Assistant tells
   them there, in its own words. The same for a question from its chat in Paseo (Your questions keeps its row). What it
   asks an agent next from that turn keeps the same place, and a message from another line steered into the turn doesn't
   take the question over. A notice is never the developer's words: it opens
   `Follow-up notice: `, the agent's text is on `[thread] ` lines (invariant 1282), and it goes in an envelope of its
   own. For a question the Assistant is never told to say "Sent to <workspace>"; handed-over work gets one line. Only a
   request seen while it was asking is told, so nothing old is told after an update; without one nothing loads, reads
   or waits. 2026-12-24, the developer: "I don't want him to just connect me to another person, I'm expecting him to do
   the talking with the other persons and tell me what's actually important". `server/answers-back.ts`,
   `shared/answer-report.ts`. 2026-12-29: a wrong answer was told first, and the real one, which came later,
   was dropped. Guarded by `tests/the-real-answer-arrives.test.ts`, `tests/answers-back.test.ts` (two threads and two agents, Telegram, Paseo,
   failed, slow, withdrawn, a restart, files from 2.11.0-beta.4), `tests/overseer.test.ts` and
   `tests/telegram-inbound.test.ts`.
