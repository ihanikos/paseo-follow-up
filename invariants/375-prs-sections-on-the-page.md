375. **The page edits its own sections, and a refused filter says so** (`prs-sections-on-the-page`). Add section (the
   sections column's last item; once a PR is open and on a phone, after the last card) takes a name and a filter in
   GitHub's search words, up to `CUSTOM_MAX` (6); it is offered only below the cap and where GitHub is listed, and on a
   page that lists GitLab too the form says the filter searches GitHub only. Each card has one gear (`sectionMenu`,
   `shared/pr-sections.ts`, drawn by Home's `RowMenu`): Sort, Start folded, Hide, and for a custom section Rename…,
   Edit filter…, Move up/down and Delete; it replaces the card's Sort cycle and Hide buttons. Every edit is one whole
   `PrSections` value through `follow.set-pr-sections` (`applySectionOp`), which `set_pr_sections` sends with plan →
   confirm; each gear item's `ROW_ACTIONS` entry names it, and the server checks the value by the page's own rules
   (`checkSections`: unique names, never a built-in's, no filter that can't match beside `is:pr is:open`). Custom
   sections are cards after the built-in ones, drawn even when empty. A filter GitHub refuses comes back as an error on
   its own alias and stays that card's (`customErrors`): the card says "GitHub couldn't search this filter" with
   GitHub's words and Edit filter, never an empty card, never the page's error, and `pr_inbox` gives agents the same.
   A filter not searched yet reads "Searching GitHub for …". A hidden section isn't counted in the sidebar either
   (`reviewCount`), and an edit has the sidebar read again, so one shown again counts at once. Guarded by
   `tests/pr-sections.test.ts` and `tests/hidden-section-not-counted.test.ts`.
