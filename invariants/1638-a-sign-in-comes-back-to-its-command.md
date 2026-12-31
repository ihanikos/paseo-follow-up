1638. **A sign-in comes back to its command** (`a-sign-in-comes-back-to-its-command`). Some tools end a sign-in on
   `http://localhost:<port>`, where they wait. The developer signs in in a browser on another computer, so that last page
   fails to load. The card says to copy its address and paste it into the terminal, and the worker asks for it on the
   computer that runs the command (`server/local-answer.ts`).
   - **Only where the command said.** The port is the one in the `redirect_uri` of an address on that terminal's screen,
     the host is `localhost`, `127.0.0.1` or `[::1]`, over plain http, and a card shows that terminal now. Anything else
     that is pasted is text for the terminal, as before.
   - **One GET.** No redirect is followed, no proxy used, and only the answer's status is read, never its text. Pasted
     twice, both get the one answer, also when the card was closed and opened meanwhile. It ends within 10 seconds, however
     the command answers, and after a refusal, an error or that limit the same paste works again.
   - **It came back only when the command took it** (2xx or 3xx). Then the card stops asking and the button to the page
     goes. A refused address (an old one, one cut off at the end) may leave the command waiting, so the card keeps
     asking and says to paste the whole one. Only that sign-in and those printed before it are over: one printed
     meanwhile waits on, also after a worker restart.
   - **The address is never kept.** It holds the sign-in's code: it isn't typed into the terminal, saved, logged or told
     to an agent. No agent tool can send one. Pasted again after it worked it isn't typed either: the card knows the ports
     of the sign-ins that came back, nothing else of them.
   2026-12-28: links must work in the terminal, also for a sign-in that prints an address to open and wants something back.
   Guarded by `tests/a-sign-in-comes-back.test.ts` and `tests/run-on-the-card.test.ts`.
