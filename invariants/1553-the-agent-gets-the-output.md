1553. **The agent gets the output, a sign-in's never** (`the-agent-gets-the-output`). The card's Run has a switch, "Share
   the output with the agent", on until the developer switches it off for that command. It starts off when
   the command names a secret (`SECRET_WORD`). When a shared Run ends, the
   worker reads its terminal once (`TerminalRuns.output`), cuts out that command's lines (`shared/terminal-output.ts`)
   and saves them in one private file (`server/terminal-output.ts`, `terminal-output/<workspace>/`, mode 0600).
   - **It failed:** the agent's message carries the last 20 lines, marked as printed by the command, and the file's path.
     **It worked:** the agent hears the path with the rest.
   - **Nothing is read for the agent** when it isn't shared, and once more only when a command doesn't end (invariant 1558). Open in terminal never shares.
   - **Nothing of a sign-in is saved or sent:** not for a command that is one (its card has a line instead of the switch),
     and not when a sign-in address or a one-time code is anywhere in that tab or a card saw one there. Nothing is kept
     either once anything else was typed in the tab. A sign-in is known by the command's words (`isSignIn`), or by an
     address with a sign-in word in its host or path, or a one-time code (`signsIn`, `CODE`). When one came in the middle
     of a shared command, its card says the agent didn't get the output.
   - **A secret printed by any other command is left out** of the file and the message when it reads as one: a known kind
     of key or token, a private key, a value given to a secret's name, a random-looking run (`withoutSecrets`, the shapes
     of `shared/secret-shape.ts`). A password in plain words, or a short code
     nobody recognises, stays; the card says so under the switch, on or off, before Run.
   - **It doesn't stay:** the file goes 24 hours after the command ended, and at once when its workspace is archived.
   Paseo keeps the newest 10,000 lines of a terminal, so a longer output has lost its start and the agent is told so. This
   keeps what the agent is given clean; it can't hide a terminal, since Paseo lets agents read any open one.
   2026-12-28, from the design the developer read: the agent gets the output too, except for sign-ins. Guarded by
   `tests/command-output.test.ts` and `tests/run-on-the-card.test.ts`.
