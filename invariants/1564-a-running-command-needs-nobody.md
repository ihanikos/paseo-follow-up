1564. **A running command needs nobody** (`a-running-command-needs-nobody`). From the press on Run until its command asks,
   fails or stops, an ask is out of Needs you and out of every count. One rule says so, `runsNow` (`shared/questions.ts`):
   questions leave through `deferredNow`, an agent's card through its row's flag (`liveFlag`), so Home, the sidebar's
   number, the pill above the composer, phones, Catch up, the Assistant's list, Slack and Telegram agree.
   - **It doesn't vanish.** The workspace's row is under Working with "Running" and the command, after what its agent does.
     Its card stays in the chat and in the workspace's view, with the terminal and Stop, titled Running, last and
     uncounted (`needsYouBlock` `runs`).
     The Overview browses it after the asks (`boardAsks`) and stays on it when Run was pressed there; "1 of 2" counts asks
     alone (`readerPlace`). Run changes nothing about which chat card draws an ask.
   - **A settled ask never runs**, also before the worker cleared its mark; nor does "stopped until you answer" show while
     the command runs.
   - **It comes back** when it asks (invariant 1558), when it fails, or when its terminal closed and nobody pressed Stop.
   - **He stopped it:** Stop goes through the worker (`TerminalRuns.halt`), and Ctrl+C typed in its terminal counts too.
     However the command then ends, that is no failure: the ask closes, nothing comes back, and the agent
     hears that it was stopped. Closed, not dismissed: an agent that still needs it may ask again.
   2026-12-28: a dev server the developer had started stayed in Needs you for as long as it ran. Guarded by
   `tests/a-running-command-needs-nobody.test.ts`, over every surface.
