370. **The Pull requests page's keys are Home's walk plus its buttons** (`prs-keys-are-the-walk-plus-its-buttons`).
   On desktop web the page walks its rows through Home's one hook (`useListKeys`, invariant 27: J/K, ↑/↓, Home/End,
   ↵/O, S), with its own keys through the hook's `onExtra` under the same guards (never typing, never under a menu or
   dialog, only while focus is on the page or nothing is focused with the page on screen). One list, `PRS_KEYS`
   (`shared/prs-keys.ts`), is what the handler reads and the keys sheet draws, and the sheet lists only keys that work
   in the current state (`prsKeysSheet`: M and A only when they'd act, Esc only with a pane or a selection, G with two
   sections). M and A run the plan the row's button and the batch bar run (`keyBatch` over `batchOf`, then
   `follow.pr-batch`, which `pr_batch` also runs, so agent parity holds), on the selection or else the cursor's row,
   never on a row whose click is still running. Esc closes the pane first, then clears the selection; with neither it
   stays Paseo's. Every key is plain (⇧ only for J/K) but the two asked for by name, ⌘⇧C (Copy link) and ⌘F (invariant 379), none is a combo in `PASEO_BOUND` other than the plain Enter and
   Esc a focused surface owns, and a letter the page shares with Home means the same thing there; Home's P opens the
   page only while its feature is on. Guarded by `tests/prs-keys.test.ts` and `scripts/screenshots.mjs --only prs-keys`.
