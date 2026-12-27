1405. **A full-window layer clears the status bar** (`a-full-window-layer-clears-the-status-bar`). React Native draws a
   Modal edge to edge on a phone, and Paseo's home-screen web app draws under its bar too, so whatever a layer of ours
   puts at the top (an X, a title, a hint, a picture, a dialog's card, a menu) starts below `useTopInset()`
   (`client/kit.tsx`): the bar's own height on Android, the notch on iOS, `env(safe-area-inset-top)` on the web. The dim
   still covers the whole window. It goes by the device, never by the window's width, since a phone on its side is as
   wide as a tablet. 2026-12-25, a user reported that on Android the X of an opened image sat under the status bar and
   couldn't be tapped: every viewer placed it 6 to 8 px from the screen's top. Guarded by
   `tests/full-window-clears-the-status-bar.test.ts` (the real viewers on Android and iOS, and every client file that
   draws a `Layer` or a `FullWindow` asks for the inset or says why not).
