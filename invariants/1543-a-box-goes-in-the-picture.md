1543. **A box goes in the picture, and only a picture that may be copied** (`a-box-goes-in-the-picture`). A box drawn on a PNG
   of a GitHub PR's description goes with its comment as that picture with the box drawn in, in red, uploaded to the PR's
   repository right before the review's first write and after every refusal (`server/box-picture.ts`, `server/png-box.ts`).
   Whatever goes wrong, or takes over 8 seconds for the whole review, leaves the comment with the original image and the
   box in words: the review is never held back, lost or sent twice for a picture, and one sent again uses the picture it has.
   GitHub signs a private attachment for whoever may see it, whichever repository's PR names it, and can't delete a copy.
   So only an image anyone can open is copied or, in a private repository, one whose uploader (the account id in its signed
   address) first put it into this description, read from the description's versions (`uploaderPutItIn`). Any doubt means
   words and no upload. The pane draws the box once, on the description's own image. 2026-12-28, the developer: "make the
   red square no too annoying, and make it look good". Guarded by `tests/box-picture.test.ts` and `tests/png-box.test.ts`.
