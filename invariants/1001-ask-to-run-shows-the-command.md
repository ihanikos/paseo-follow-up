1001. **An ask to run a command shows the command** (`ask-to-run-shows-the-command`). An agent that needs the
   developer to run a command passes it as a field, never prose: `needs_you` kind=action `command`, or
   `update_obligation` status=blocked with an action ask and `command` (which makes it need=action; kept like `need`
   across blocked updates, `""` clears it, a new ask or leaving blocked drops it). It is one line: a newline, a control
   character or over 500 characters is refused at the tool with what to send instead (`&&` or a script path), never
   joined or cut (`shared/terminal-command.ts`). An older agent's single one-line ```` ```sh ```` block in an action's
   `context` becomes the command, and the lead-in that pointed at it ("Run:") goes with the block. Every surface that
   shows the ask (Home, the side panel, the pill above the composer, the chat card, phones) draws it through one row,
   `CommandRow` (`client/command-row.tsx`, from the brief's body and the question body), in this order: the title, the
   reason (the context), the command, Open in terminal. The command is verbatim in monospace, wrapped at spaces and
   never cut or ellipsized, with Copy. Open in terminal creates a terminal tab in that workspace on the host that owns
   it, named after the command's leading words (`gh auth login`, `terminalName`), writes the command as literal text,
   and focuses the tab through the app (the app's own `TerminalRef` from its list). It never sends a newline or Enter:
   the card then says where it typed it until it's done ("Typed in the terminal. Press Enter there to run it." only for a
   landing confirmed by id, invariant 1118). A new tab is focused
   first and the command typed once its prompt holds still, so the shell never draws it twice; if a late resize still
   does, Ctrl+L (which runs nothing) has the shell redraw the line once. A second press focuses the
   same tab and never types the command twice; only a closed tab gets a new one. Where the app can't create or focus a
   terminal (Paseo before 0.21's plugin terminals), the button is hidden and Copy stays. The chat's card and the
   composer name the host too, so a page opened straight on a chat has the button. Paseo's phone apps open
   terminal tabs (the compact header lists them), so phones keep the button.
   Where the command can run on the card, Run is there too (invariant 1551).
   Agent parity: the button's one Follow-up RPC only prepares the tab's start script (invariant 1537), and that
   command's end settles the ask as Done does; an agent reads the command back
   from the brief or the task, and opens a terminal with Paseo's own `create_terminal` and `send_terminal_keys` tools.
   2026-12-17, the developer: "Is there a way for follow up to display a button that takes the user straight to the
   terminal tab with the command or something? A lot of the time agents ask the user to run a command (that they
   can't), and I want an easier way for that in follow-up". The same day, the review of #1001: never truncate the
   command, the reason above it with no "Run:", say so after the click, name the tab after the command, and reuse it.
   Guarded by `tests/open-in-terminal.test.ts`,
   `tests/chat-names-its-host.test.ts` and `tests/copyable-commands.test.ts`.
