185. **An image in text is never its link** (`an-image-in-text-is-never-its-link`). A `![alt](src)` in text Follow-up
   shows (a message with an attached image, a tool's image, an agent's Markdown) is drawn by every RichText, Markdown
   mode or not: a small thumbnail that opens the image viewer when the source loads here, else a quiet "Image" chip
   (the alt text when it says more), never the raw link (`shared/markdown.ts` image spans, `client/text-image.tsx`). A
   Paseo attachment loads through `follow.attachment-image`, the one read of it, which takes only Paseo's attachment
   path shape (`attachmentImagePath`), requires the real path to be where Paseo writes them: `paseo-attachments/<64 hex>.<ext>`
   in the daemon's own home (`PASEO_HOME`), nothing beside or deeper, or, for a Paseo before 0.19, directly in a
   `paseo-attachments[-x]` folder (or its `user-<uid>/` folder) of the host's temp dir. It checks the extension, the bytes
   and the 5 MB cap, and refuses everything else; a remote image is
   a chip that links out, never loaded in place. 2026-11-29, after #409: the Chat section showed a developer message's
   attachment as `![Image](file:///tmp/paseo-attachments-…/<hash>.png)`. 2026-12-29: Paseo
   had moved the folder from the temp dir to its home (0.18), so every picture in an agent's message was a chip. Guarded
   by `tests/image-in-text.test.ts`, which also reads back a picture the installed Paseo saves itself
   (`scripts/paseo-picture.mjs`).
