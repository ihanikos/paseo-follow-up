426. **Headings step above the text** (`headings-step-above-the-text`). A Markdown heading in rich text (a PR
   description, a comment; `client/rich-text.tsx`) is semibold, and h1-h3 are a size step above the text around them
   (`HEADING_STEP`, `headingStyle`: +3, +2, +1 px, line height scaled with it); h4-h6 keep the text's size. The parser
   carries the level (`shared/markdown.ts`). Text read in full on a pull request (its description, conversation, reviews,
   comments and pending comments: RichText's `reading`, one style in one place) steps further: over 15 px text, 21, 20 and
   18 px in the full foreground, 30 px over a heading and 12 under it (`READING_GAP`, `HEADING_AIR`), 8 px between a list's
   points with a 17 px bullet, and inline code in a quiet neutral tone (never a link's colour) with no box behind it (a code block keeps its
   box). Rows and cards keep the small steps. 2026-12-12, the live review: a description's "## Testing" read as a
   bold line of body text. 2026-12-27, the developer:
   "something about the current PR page makes it harder on the eyes to read". Guarded by `tests/prs-design.test.ts`.
