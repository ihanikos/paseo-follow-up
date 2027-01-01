431. **Our layers never fight the host** (`our-layers-never-fight-the-host`). Every Follow-up layer drawn over the page
   (dialogs, the setup popup, What's new, the image and notes viewers, floating menus) is `Layer`
   (`client/layer.tsx`); nothing else in the client renders react-native's Modal. On the web that Modal holds
   react-native-web's focus trap, which pulls focus back into the topmost Modal on every focus move, while Paseo's
   own overlays (the plugin approval sheet, host dialogs and menus) pull focus back into themselves a microtask
   later. So while a Follow-up layer is open, a focus move to an element outside every Follow-up layer stops at the
   window (`yieldsFocus`, `holdLayer`) before the trap sees it: the host keeps what it takes, and Tab and nested
   layers inside ours work as before. One exception: a pull request open over a dialog of Paseo's takes the focus back from
   it once each time it gets it, so two that pull never go on (`hold`, invariant 462.2). A popup that opens by itself (setup, What's new) waits while a host overlay is
   showing and steps aside while one opens over it (`hostOverlayUp`, `useHostOverlayClear`: a visible
   `aria-modal` element that isn't ours and holds no `LAYER_MARK`, re-read every `OVERLAY_POLL_MS` only while the popup
   wants to show). The fix is ours and needs no host change. 2026-12-13 (an outside report on Paseo 0.21.1 desktop):
   the setup popup opened while the approval sheet still showed the next plugin, the two traps took focus from each
   other forever and the renderer spun at full CPU. **A host overlay is found in every layout**: what counts is one
   selector, `HOST_OVERLAY_SELECTOR`: a visible `aria-modal` element, or the approval sheet by its own test id
   (`plugin-execution-approval`), since on a phone Paseo draws that sheet as a bottom sheet nothing marks `aria-modal`.
   The same day, the harness at 390x844: the page held no `aria-modal` at all, so setup's Welcome opened over the
   sheet and covered its Allow (main did the same; the focus loop was already gone). Guarded by `tests/layer-focus.test.ts`.
