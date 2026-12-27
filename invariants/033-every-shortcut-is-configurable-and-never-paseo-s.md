33. **Every shortcut is configurable and never Paseo's** (`every-shortcut-is-configurable-and-never-paseo-s`). A key
   Follow-up handles outside its own focused surface is a Display setting with a None choice (so `display_settings`
   reads it and `set_display` sets it), matched with exact modifiers (Mod is ⌘ on a Mac, Ctrl elsewhere; never while
   composing or on auto-repeat), handled by one capture-phase document listener on web only, and never a combo Paseo's
   web app binds (`PASEO_BOUND` in `shared/search-key.ts`, read from its bundles). `PASEO_BOUND` covers Paseo's latest and beta; run
   `npm run check:paseo-keys` manually when Paseo ships to keep it current. Today that is Search from anywhere,
   `search_shortcut` (⌘⇧K by default): it opens Home with the cursor in its search from any screen, even mid-message,
   and on Home only moves the cursor; with the sidebar view on screen its filter comes first (invariant 190) (`client/search-key.ts`); inside a code editor (Paseo 0.16's CodeMirror binds
   Mod-/) the editor keeps the key. The ⌘K "Follow-up: Search" row and Home's search
   chip name the chosen key. Where the caret lands is invariant 116. Guarded by `tests/search-shortcut.test.ts`, `tests/agent-parity.test.ts` and
   `scripts/screenshots.mjs --only shortcut` (the key from a chat's composer, on Home, with the sidebar collapsed,
   None, another preset, after a reload; writes `shortcut.json`).
   **On Paseo 0.20+ the keys are Paseo actions** (`keys-are-paseo-actions-on-0-20`): with `addAction` and
   `addKeybinding` on the client (`actionsHost`), Search from anywhere and New from anywhere are global actions
   (`installAnywhereActions`, `client/anywhere-actions.ts`) instead of the listener: Settings → Shortcuts lists them
   under Follow-up and is where the developer changes or clears their keys, their ⌘K rows run the action and show its
   keys, and the Display pick (`search_shortcut`, `new_shortcut`, which `set_display` still sets) is the default key,
   re-registered under the action's own binding id so a key changed in Paseo stays. None registers the action with no
   key. Dispatch off removes New's action, key and row (invariant 242). Each press does what the listener does (the
   sidebar filter first, `searchPress`). Wherever Follow-up names the key (Home's search chip, the sidebar filter's chip
   and its "again" line, Home's + New, the sidebar's New row, Settings → General → Keys) it draws Paseo's `<Shortcut>` badge
   (`useKeyBadge`, `client/key-badge.tsx`), which follows the developer's change, and hover titles say "the search
   key" instead of a combo; Settings → General → Keys shows the keys and says to change them in Paseo's Settings → Shortcuts.
   A key set to None keeps Follow-up's picker there, since Paseo 0.20.0's Settings → Shortcuts lists an action only once
   it has a key. Paseo's dispatcher takes a Mod combo before any page listener, inside a code editor too, as it does
   for its own keys, so there the editor-keeps-the-key rule above holds only on older Paseo. Older Paseo: everything
   above, unchanged. Guarded by `tests/anywhere-actions.test.ts`.
