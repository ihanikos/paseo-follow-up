1558. **A command that asks says so** (`a-command-that-asks-says-so`). While a Run waits for the developer its card says "It
   asks you something" where it said Running, and the ask's row says it before its own words, so somebody who went
   elsewhere sees why to come back. The worker looks once a second, only while a Run runs (`server/terminal-asks.ts`):
   the programs in front in that terminal, what they sleep in, and, once they went quiet, the terminal's settings and
   its last 24 lines (`asksNow`, `shared/terminal-asks.ts`). Those lines are judged and let go, never saved or sent.
   - **It asks** when keys don't show (a password), when a program reads the terminal after something was printed, or
     when it takes single keys and shows a question, a menu or an editor.
   - **A sign-in that waits for its page asks too** (`SignInWait`), though its program only waits for its network: somebody
     has to open the address or type the one-time code. From when it stands there and nothing new comes, until the command
     prints on, the code was typed back or the command ended; then the button to that page goes as well. A spinner, a
     clock, the developer's own typing and "Press Enter to open it" are no answer. Read from the lines, so also on a Mac.
     Guarded by `tests/a-sign-in-waits-for-you.test.ts`.
   - **It only runs** while it prints, works, waits for a network, or takes hotkeys without a question (a dev server).
     Where nobody can tell it says Running, never the other way round, and typing works all the same. Linux only: on a
     Mac the card says Running.
   - **A command that doesn't end:** the agent hears once that it still runs, with the output so far when the Run is
     shared (invariant 1553), and decides itself whether to go on or wait: Follow-up can't know which is meant. A command
     known to keep running (`keepsRunning`: a dev server, a watcher, a followed log) is told once it printed and went
     quiet, any other after two minutes. Never while it asks, and never for a sign-in. The ask stays open.
   2026-12-28, from the design the developer read: "It asks you something" brings him to the terminal, and "the agent goes
   on once it has started". Guarded by `tests/command-asks.test.ts`.
