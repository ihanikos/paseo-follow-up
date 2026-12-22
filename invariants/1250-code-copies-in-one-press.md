1250. **Code copies in one press.** (`code-copies-in-one-press`) A selectable monospace text in Follow-up has a Copy with
   it, always visible, and one control draws them all (`CopyButton`, `client/copy-text.tsx`):
   - **Exactly the text.** A card's `code` block copies its `text`: all of it when folded, line breaks and tabs kept, no
     line numbers, a diff as the agent wrote it. It says Copied where it was pressed, or that it couldn't.
   - **The path is not the code.** With a `ref`, pressing the path copies the path; the button says Copy code.
   - **By hand too.** On web a selection across lines gives the lines: line numbers are decoration (`client/text.tsx`
     leaves out any text a screen reader skips) and a blank line is a real line break. A phone app selects one line at a time.
   - **A fence in a card's text is a code block**, never run into the paragraph (`parseMd`).
   2026-12-22: an agent put two messages to send on a card as two code blocks; the developer couldn't copy them and asked
   for both again in chat. Guarded by `tests/code-copies-in-one-press.test.ts`, which fails on a new monospace text without
   a Copy unless it says why nobody copies it; the `card-code-copy` scene reads the real clipboard.
