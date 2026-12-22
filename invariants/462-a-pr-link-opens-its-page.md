462. **A PR link opens its page** (`a-pr-link-opens-its-page`). With the Pull requests feature on, a plain press on a
   PR link opens that PR beside what named it (`a-pr-opens-beside-its-context`), and Open full page, there or in the
   preview, opens it in the Pull requests tab (`linkParams`: the PR, `from=link`, how its link ships); Cmd/Ctrl/Shift
   and the middle button open the browser, as every press does with the feature off (`linkPressGoes`). The page paints at
   once: a PR the list holds opens in the list's own pane; any other (someone else's, an older merged one, the list not
   read yet) opens full width (`LinkedPane`) from what is known, its repository and number, a title a preview's read
   holds, with Open on GitHub (or Graphite) in its head from the first frame, and its loading body keeps a row for the
   same button, shown after `FALLBACK_MS` (3 s) or at once on a failed read, so nothing moves (`fallbackShown`). The
   description's one request carries the PR's title, state and list row (`ROW_FIELDS`, `rowNode`; still 1 point,
   measured 12-14, where a second threads connection had made it 2), so the pane draws the page's own facts and
   actions for it (`linkedRow`; a closed PR, which has no row, its title, Closed and its detail). Back (web) returns
   through the app's history to where the press came from. 2026-12-14, the developer: "if the Pull Requests feature is
   turned on, on click on the link it goes to the PR page we have ... if the Pull Request page doesn't load in like 3
   seconds, it displays a button to go to the github / graphite PR pages"; 2026-12-22, the plain press moved beside
   the view (ihanikos/paseo-follow-up#7). Guarded by `tests/pr-link.test.ts`,
   `tests/pr-link-detail.test.ts` and `tests/pr-link-sites.test.ts`.
