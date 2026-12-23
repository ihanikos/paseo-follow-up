461. **A PR link previews its PR** (`a-pr-link-previews-its-pr`). Every PR link in Follow-up (a PR number or URL in
   rendered text, Needs you's Open #N and its icon link, a row's PR chip, a brief's links and Open PR, a question's
   link rows, a workspace's PR resource lines, PR statistics' rows) goes through one wrapper (`usePrLink`, `PrLinkText`, `PrHover`;
   `client/pr-link.tsx`, its rules pure in `shared/pr-link.ts`), never per-site code. On desktop web a rest of the
   peek's intent (`OPEN_MS`) on the link, or keyboard focus on it, opens the Pull requests page's PR detail in a popover:
   its head, title and line (`PrHeadline`), its state, then `PrDetailBody` with the page's facts, read-only (no switch,
   picker or Refresh: those are the page's). Text selects, the body scrolls inside it (`overscrollBehavior: contain`),
   and it stays while the pointer or focus is in the link or the popover, through DOM enter and leave (invariant 287)
   and the document's pointer (invariant 151's rule), with the peek's grace; leave, Esc or a click outside closes it,
   one open app-wide. It opens against the link (`previewPlace`, invariant 1015): under it, or above it when the room
   below is short, its left edge on the link's, inside the window, never over the link, its height capped to the room;
   it may cover the card's text (2026-12-17, replacing 2026-12-15's beside-the-column rule, which opened it far from a
   chat card's link). It draws in a Follow-up Layer whose page-wide shield lets the pointer through,
   and a hover gives focus back where it was. Open full page opens the PR in Pull requests; the forge's icon opens it on
   GitHub (or Graphite, GitLab). Touch: long-press opens the same body as a sheet. Its read is the page's
   (`useDescription`: one `follow.pr-detail`, its cache and budget, invariants 328, 329, 331), made only once the preview
   opens, so a pointer passing over costs nothing; with the Pull requests feature off there is no preview (nothing reads
   for the page then). 2026-12-14, the developer: "on hover on the PR link, I get a preview of the whole PR description
   and status ... I can interact with the preview (select text, scroll further) and I have the ability to view the full
   page". Guarded by `tests/pr-link.test.ts` and `tests/pr-link-sites.test.ts`.
