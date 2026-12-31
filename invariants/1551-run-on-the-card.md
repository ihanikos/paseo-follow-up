1551. **An ask's command runs on its card** (`run-on-the-card`). Beside Open in terminal the command has Run. A press runs
   exactly the words an open ask shows, on the computer and in the folder the card names, and a terminal opens on the
   card, on every surface that draws it: the chat, Home, Catch up, the panel and phones.
   - **Only a person's press runs a command.** No agent tool does, and nothing starts by itself. One terminal per ask,
     wherever and however often Run is pressed; Run again uses the same tab unless something else was typed there. A
     command that is hard to undo (`shared/hard-to-undo.ts`) says why in bold red, and its Run is a red outline. While it
     runs there is no Done, on the card or in Home's row: it comes back when the command ended or nobody can hear the end.
     Home's row has no Run, since it doesn't show the command.
   - **What the card shows is what runs** (`the-card-shows-what-runs`): Run presses Enter, so a command with control
     characters, direction marks, zero-width or other invisible characters, or line separators is refused at the tool
     (`commandError`). It is checked again before anything is typed: an ask stored earlier has no Run, and Open in
     terminal types nothing. Copy stays. Letters of any language are fine.
   - **An ask says Running only while somebody will hear its end** (`running-means-heard`). The run remembers that its ask
     says so. Every end takes that back, on a closed ask too (dismissed while it ran, then brought back; an answered one on
     its row). A run is never forgotten without that, and one whose start the shell hasn't told within five
     seconds gives Run back. So does a tab closed before the command started, words that couldn't be typed, and another
     command reported instead: nothing is claimed about the command then. A start that comes later is Running again. The
     tab's shell is known by when it started, not only by its number, so after a computer restart another program with
     that number isn't taken for it.
   - **Only the line that ran is reported** (`only-the-line-that-ran-is-reported`). Run leaves its words in the run's folder
     right before it types them, and the shell reports those. Of a line the developer types, bash's history is believed
     only when that line just went into it; one it kept out (typed after a space, `HISTIGNORE`, history off) is told as
     something else, never as the asked command.
   - **Done that nobody pressed allows nothing** (`a-done-nobody-pressed-allows-nothing`): when the command worked,
     Follow-up answers under its own name (`FOLLOW_UP`), so neither the ask it quotes nor its note counts as the
     developer's word for a step on a pull request.
   - **Keys go straight to the terminal** while it has the keyboard, which it takes only after a press on Run and only
     when the keyboard hasn't gone elsewhere since. Ctrl+Enter leaves it for Stop. Its height is the same with and
     without the keyboard, and its text is as large as the command over it, whatever Paseo's Code size is. A held button,
     a press or a selection in it changes nothing one can see while it has the keyboard, and never takes it otherwise
     (`a-press-in-the-terminal-keeps-the-keyboard`, `client/terminal-keyboard.ts`, `tests/a-press-in-the-terminal-keeps-the-keyboard.test.ts`). Phones get a row of keys. Stop sends Ctrl+C; pressed again two seconds later it closes the
     terminal; the second tap of a double tap on Run does nothing.
   - **One frame for a command** (`one-frame-for-a-command`). The command with Copy, its terminal, and one bar with its state
     on the left and the buttons on the right, the main one last; on a phone the main one fills a row of its own. State and
     buttons are at the bottom: a real command needs its whole line, and the eye is there when it asks. The terminal is as
     high as its rows up to a limit and never shrinks while the command runs. The line about the keyboard shows only when
     it helps: how to answer while it asks, how to leave while one types. The prompt with the typed command isn't drawn a
     second time (`echoRows`: only where the first row is a prompt with exactly that command; a sentence before the mark or
     an empty row in between keeps every row). A sign-in with nothing to type here says "Waiting for your sign-in", only
     when the last line says so or holds the page or code; a line that asks for a key never does. 2026-12-31, the developer, after their first real
     run: "the whole UI/UX could be improved".
   - **A link is opened whole or not at all.** An address that wraps over rows is one link on each of them. The newest
     https address also gets a button that names its real host and copies a one-time code the tool printed.
   - **How it ends** is invariant 1537's, with two differences: a failure is told at once, and the tab closes about ten
     seconds after the command worked, never when something else was typed there. A terminal closed before the command
     ended is told as exactly that.
   - **Nothing of a sign-in stays.** Once it ended, a sign-in's card shows only how it ended, and any other command's card
     stops at the first sign-in address (`keptRows`), so a pasted code is never left on it. Run again after a sign-in gets
     a new tab. The worker keeps only that there was one.
   - The worker reaches a run's terminal over its own connection (`terminals` in `server/lasting-api.ts`), never over a request's client:
     Paseo 0.23 ends that one with the answer, and a run is read and its tab closed long after Run was answered.
   - **The worker draws, the card paints** (`server/terminal-screens.ts`, `client/run-terminal.tsx`): Paseo's stream of
     that one terminal goes into Paseo's own terminal code, and only changed rows are pushed (`follow.terminal-feed`).
     Nothing is read unless a card with a running command is on screen, and once more when its command ended, for the last
     screen: the end never stands under a picture that misses it. The terminal code is loaded for the first such
     card and let go with the last, and nothing it draws is saved or sent to an agent (what the agent gets is invariant 1553). A flood of output is
     skipped, never drawn. That code is `@xterm/headless` up to Paseo 0.22 and libghostty-vt from 0.23
     (`server/terminal-ghostty.ts`), always the copy in Paseo's own install, and it has to draw a small check right
     first. Where neither does, the card gets plain rows.
   Run is there only where Open in terminal is, the workspace is on the host Paseo is connected to, and the shell reports
   ends (bash 4.4 or newer, zsh). Everywhere else the card has Open in terminal and Copy as before.
   2026-12-28, the developer: "Can you make it so I actually have a terminal experience here? Not writing in a text box,
   but just pressing y in a terminal UI right here", and that sign-in links in it must work well.
   Guarded by `tests/run-on-the-card.test.ts`, `tests/terminal-screen.test.ts`,
   `tests/terminal-runs.test.ts`, `tests/open-in-terminal.test.ts` and `tests/a-done-nobody-pressed.test.ts`.
