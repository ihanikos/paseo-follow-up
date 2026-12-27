35. **Follow-up has one mark** (`follow-up-has-one-mark`). Every surface that stands for Follow-up itself (the
   sidebar row, the header button, the workspace panel tab, Settings, the "open for this workspace" command and the
   larger view's empty state) draws `FOLLOW_UP_ICON` (`client/follow-up-icon.ts`): one 24-unit glyph in
   `currentColor`, valid for `findSvgIconProblem`. `assets/icon.svg` (and `assets/icon.png` rendered from it) is the
   same mark on the app tile. Lucide GitPullRequest stays for pull requests only (PR chips, the stacks card, briefs,
   the PR sheet, reviewers). The header button's Needs-you dot sits on the glyph's end dot, clamped inside the icon box
   (`needDotBox`), bottom right since the 2026-11-18 mark (a cursive l from a start ring to the end dot): Paseo clips
   a header icon to its 16 px box (`overflow: hidden`), and 2026-11-16 the centred dot drew flat-topped. Guarded by `tests/follow-up-icon.test.ts` and `scripts/screenshots.mjs --only panel` (the dot
   inside every clipping box, and its amber box as tall as wide within 1 px); `--only icon` renders every brand
   surface close up, light and dark, for the PR (docs/evidence.md).
