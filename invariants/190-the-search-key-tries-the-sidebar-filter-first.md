190. **The search key tries the sidebar filter first** (`the-search-key-tries-the-sidebar-filter-first`). With
   Follow-up's sidebar view on screen (`surfaceVisible`, no menu or dialog over it), the search key (`search_shortcut`)
   puts the caret in its "Filter workspaces", selecting the query; pressed with the caret already there it opens Home's
   search (invariant 116) with the filter's text as the query (`createFilterStep`, `shared/search-focus.ts`; `carry` on
   `request`). No sidebar view, a collapsed sidebar or a dialog over it: Home's search at once, as before. The ⌘K
   "Follow-up: Search" row still goes straight to Home. It says so where it acts, with the chosen key and never ⌘K
   (Paseo's Search): the filter's chip names the key, a quiet line under the focused filter reads "⌘⇧K again: search
   all of Home" (`filterAgainLine`), Home's search chip title and Settings → General → Keys describe both steps. Phones have
   no key: no chip, no line, nothing else changes; None removes the chip and the line. 2026-12-01, the developer
   chose the two-step key and asked: "This should be clear to the user somehow though". Guarded by
   `tests/sidebar-filter-key.test.ts` and `scripts/screenshots.mjs --only sidebar-filter-key`.
