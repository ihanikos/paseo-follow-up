436. **Setup says what it changes** (`setup-says-what-it-changes`). Every sentence setup shows is true of the code: the
   welcome page names what Follow-up adds (`ADDS`, Settings → General → Help → What Follow-up reads and changes opens the page with all of it) and
   what uninstalling leaves (`UNDO_LINE`: Paseo's plugin removal takes the hooks out of Claude Code's and Codex's
   settings and deletes the plugin's settings documents; `plugin-data/follow-up` stays), and the hold line appears
   only while auto-sends are held. Nothing is saved silently: Skip and Close write no setting, and the Updates choice
   is explicit. Finish saves the mode Choose shows through `follow.set-updates` only when none is saved yet
   (`finishSavesUpdates`, `modeChosen` on the updates view); the host's `set-onboarding` writes no other setting. Until a
   mode is saved, updates only tell (invariant 1260). In
   Settings, changing "Send fixes to agents" asks "Also for the N workspaces you follow now?" and says
   what each button changes; setup applies it to every followed workspace, since nothing has been sent yet.
   2026-12-13, the setup audit: Skip and Finish both switched a fresh install to automatic updates while the page
   only mentioned it in a link line. Guarded by `tests/onboarding.test.ts`.
