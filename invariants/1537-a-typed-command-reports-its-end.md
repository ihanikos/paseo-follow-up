1537. **A command typed by Open in terminal reports its end** (`a-typed-command-reports-its-end`). The tab Open in
   terminal creates starts the developer's own shell (bash or zsh, `$SHELL`) through a small start script
   (`server/terminal-shell.ts`), prepared by `follow.terminal-run` on the workspace's own host. The developer still
   presses Enter. When the ask's command ends, the worker (`server/terminal-runs.ts`) hears its exit code and how long
   it took, never its output (a Run's is invariant 1553):
   - **It worked (0):** the ask is settled exactly as Done does, and the agent hears that it ran, worked and how long
     it took.
   - **It failed:** the ask stays open, its card says "Failed, exit code 2. The agent knows.", and the agent gets one
     message, only when the developer hasn't run it again within 15 seconds.
   - **The tab was closed, or another command was typed there:** nothing is claimed and the ask stays as it was.

   An edited command counts when its leading words are the same (`isTheCommand`), and the agent hears what ran, unless
   an added word may be a secret. The shell writes down only lines that hold the asked program's name, in a private
   folder that goes when the ask is settled or the tab is closed; the file is read once a second only while such a tab
   exists, and a reload picks it up again. Any other shell, an older bash, Windows, an older Follow-up on that host or a
   slow answer opens the plain terminal of before, with Done.
   2026-12-28, the developer, on a design for a better Open in terminal; agents waited on a Done nobody pressed after the
   command had long finished. Guarded by `tests/terminal-runs.test.ts` (both shells in a real terminal), `tests/terminal-runs-worker.test.ts` and
   `tests/open-in-terminal.test.ts`.
