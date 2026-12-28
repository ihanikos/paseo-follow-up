1599. **The agent gets the output, a sign-in's never** (`the-agent-gets-the-output`). The card's Run has a switch, "Share
   the output with the agent", on until the developer switches it off for that command. When a shared Run ends, the
   worker reads its terminal once (`TerminalRuns.output`), cuts out that command's lines (`shared/terminal-output.ts`)
   and saves them in one private file (`server/terminal-output.ts`, `terminal-output/<workspace>/`, mode 0600).
   - **It failed:** the agent's message carries the last 20 lines, marked as printed by the command, and the file's path.
     **It worked:** the agent hears the path with the rest.
   - **Nothing is read** when it isn't shared, and nothing while the command runs. Open in terminal never shares.
   - **Nothing of a sign-in is saved or sent:** not for a command that is one (its card has a line instead of the switch),
     and not when a sign-in address or a one-time code is anywhere in that tab or a card saw one there. Nothing is kept
     either once anything else was typed in the tab.
   - **It doesn't stay:** the file goes 24 hours after the command ended, and at once when its workspace is archived.
   Paseo keeps the newest 10,000 lines of a terminal, so a longer output has lost its start and the agent is told so. This
   keeps what the agent is given clean; it can't hide a terminal, since Paseo lets agents read any open one.
   2026-12-28, from the design the developer read: the agent gets the output too, except for sign-ins. Guarded by
   `tests/command-output.test.ts` and `tests/run-on-the-card.test.ts`.
