1009. **An icon-only control says what it is** (`an-icon-says-what-it-is`). A control whose face is only an icon (a ×, a
   gear, an arrow, a source's mark in the Assistant's row) names itself on hover and on a phone's long-press with the
   same words as its accessibility label: `{...hoverTitle(label)}` (`client/hover-title.ts`) draws the text against the
   control on desktop while the pointer rests on it (after `HOVER_DELAY_MS`) or it has keyboard focus, gone when the
   pointer leaves, presses or scrolls (`wireHoverLabel`, `shared/hover-title.ts`; pressed, the same words stay away
   until the pointer comes back, though the press redraws the control: 2026-12-27, "Add labels" stood over the picker it had just opened), and shows it on a long-press where there
   is no hover, standing against the pressed control (`labelPlace`, `shared/hover-title.ts`: under it, above it with no room, inside the window, touching within 3 px, after invariant 1015's rule), above any dialog and never in the toast list (`client/label-store.ts`: an Undo keeps its place); a control
   with words gets no onLongPress, since even an empty one makes a held press skip onPress, and neither does any control where there is hover (a held click on Close still closes). The web label takes Interface size (`useScaledSize`), and a ToastHost inside a clipped card never hosts labels (`labels={false}`). It reveals nothing on hover, so a control never hides under the pointer (invariant 287). `IconButton`
   always carries it, and `SmallButton` and `Segmented` in their icon-only forms. The Assistant's source icons lead with the
   source's name as a title, in its own casing ("Warehouse: not read yet…"), its server's when they differ, what the Assistant reads there and its state (`sourceTip`,
   `shared/source-display.ts`); a server no product or recipe names wears an icon from a word in its name or its first
   letter, so two of them never look alike. 2026-12-15, the developer on the Pull requests page's status icons: "also
   make it so when hovering on this it says what they are" (invariant 485's addendum); 2026-12-17, on the Assistant's
   row of four identical database icons: "MAke sure that whne I hover on these it says what they are". Guarded by
   `tests/icon-hover-label.test.ts` (every icon-only pressable in client/, parsed, carries `hoverTitle` and an
   accessibility label, with a short allow list that says why) and `tests/source-tip.test.ts`.
   **Drawn by Follow-up, never a native `title`.** Paseo's desktop window draws no tooltip for a DOM `title` (Paseo's own
   controls draw their own), so the words go on the node as `data-hover-label` (what scenes read back) and no client
   code sets a `title` (a stale one is taken away, so a browser never draws a second box). 2026-12-21, the developer
   on 2.10.0-beta.3, on the Assistant's "The Assistant reads" row: hovering the source icons "shows nothing", although
   each carried hoverTitle; the PR status glyphs, the stack rail, the stats page's cells, the linked-items chip, Home's
   search chip, Catch up's and the brief's tips and a Button cut to its icon set a `title` themselves and said nothing
   either. Guarded by `tests/label-tip.test.ts` (resting the pointer draws the label against the control, leaving
   hides it, a touch never shows it, no native title), `tests/source-tip.test.ts` (a re-render keeps the label up, an
   unmount hides it) and `tests/icon-hover-label.test.ts` (no `setAttribute("title")` in client/); the `source-hover`,
   `hint-hover`, `workspace-labels` and `secret-gives` scenes shoot the real label under a resting pointer.
   **A hint shows too.** A control with an `accessibilityHint` (a Pressable, or a Text with onPress) says that hint on
   hover and on a long-press, against the control, after its label when it is icon-only: Follow-up's own `Pressable`
   and `Text` (`client/text.tsx`, `withHint`) do it for every control, keeping a control's own onLongPress;
   `hintTitle={false}` only where the control opens its own preview on hover (a PR link, a peek row). A footer link's
   few words never explain it alone, so `FooterLink` (`client/pill.tsx`) requires a hint. 2026-12-17, the developer on
   the pill popover's "Don't flag finishes": "What does this mean? Explain on hover", then "also this" on "Read & mute
   this turn", which had none. Guarded by `tests/hint-on-hover.test.ts`.
