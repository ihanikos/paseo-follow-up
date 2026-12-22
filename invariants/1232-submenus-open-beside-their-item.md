1232. **Submenus open beside their item** (`submenus-open-beside-their-item`). A menu item with choices of its own (Later
   in a row's menu, a section's Sort, every row of the Display menu) opens a submenu beside its menu, as Paseo's own
   menus do. Every menu with children goes through `useSubmenu` (`client/submenu.tsx`) and takes its timing from
   `shared/submenu.ts`: a mouse resting on the item opens it after 90 ms, a click at once, and leaving closes it after
   260 ms. A pointer on its way into the open submenu (`headedFor`, the triangle to its near edge) changes nothing on
   the items it crosses, unless it stops there for 300 ms. It opens on the right, flips left without room there, and
   opens in place when neither side has room (`besideSide`), never over its own menu. Right or Enter opens it on its
   first choice, Left or Esc closes only it and gives the focus back to its item, and the arrows, Home, End and typed
   letters move in it. While the keys drive, a bumped mouse closes nothing they opened. Screen readers hear an item
   with a submenu, and whether it is open. Touch, phones and narrow windows keep the choices in place. 2026-12-22:
   Later unfolded inside the menu on a click, unlike every other menu in the app. Guarded by `tests/submenus.test.ts`
   (the aim, the timing, the sides, type-ahead, and that no menu draws children without the shared submenu) and
   `node scripts/screenshots.mjs --only submenus` (a real browser: opening time, a slow diagonal, the left flip, the
   keys, a bumped mouse, a narrow window and a phone).
