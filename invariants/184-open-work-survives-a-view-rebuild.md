184. **Open work survives a view rebuild** (`open-work-survives-a-view-rebuild`). Paseo rebuilds Follow-up's view
   whenever the window crosses its compact breakpoint (768 px: a phone or tablet rotated, a desktop window narrowed),
   and every component under it mounts again. What the developer has open or typed comes back: an open PR, question,
   spec or Later sheet and every draft on the workspace surfaces live in `useKept` (`client/kept.ts`), keyed by place
   and thing, never in a component's `useState`. Back to its initial value (a sheet closed, a draft sent) an entry is
   forgotten; memory only, so a reload starts clean. One exception: with the panel beside the view on
   (`enable_pr_beside`), a PR sheet comes back only by a press (invariant 462.2). The reply box's draft keeps its own store (invariant 173).
   **A clear before a close is kept** (`a-clear-before-close-is-kept`): `useKept`'s setter writes the store when it is
   called, never inside React's state updater, which runs only on a next render that an unmounting component never
   gets. 2026-12-07, the developer: Dispatch opened on the last dispatch's words; it clears them and closes in one go.
   2026-11-29 polish audit: a probe showed the view node replaced at 1440→390 and portrait→landscape, and the open PR
   sheet gone with it. Guarded by `tests/kept-state.test.ts` (a remount reads the value back, a value set just before
   an unmount included; any `useState` named like a sheet or a draft fails unless exempt with why).
