386. **A box on a description image says where it is, in words and in a marker** (`a-box-says-where-it-is`). In the
   pane a description image opens in the viewer's drawing mode (`DrawMode`, `client/image-viewer.tsx`): drag a box (or
   B, arrows, ⇧ arrows, Enter) and its comment waits like a text comment, stored as the image's place, its alt and the
   source the body writes, with the box as fractions (`pr-review-drafts.json`). GitHub has no thread on an image, so on
   Submit its section re-embeds the image from that **raw source** (never the signed bodyHTML URL, which expires),
   width 360 (a box on a PNG that may be copied: that picture with the box drawn in, `a-box-goes-in-the-picture`), then "**In the image above, <area words>:**" and the words (`areaWords`), then the hidden marker
   `<!-- follow-up:box v1 image=N x= y= w= h= -->` (`imageSection`, `boxMarker`). Follow-up reads its marker back: the
   pane's Conversation shows every sent review with words (the developer's and others', `submitted` in the pane's one
   request, still 1 point) and draws each marked box on its image, and a quote still in the description jumps to its
   place (`reviewSections`). An image that moves keeps its comment (found by its source); one gone from the description
   keeps it with its name and still sends. `pr_review add` takes `image` (1-based) and an optional `box`. B and the
   arrows act only while the viewer draws, never while typing, and never a combo Paseo binds (`boxKey`, `PRS_KEYS`).
   2026-12-10, the developer: "click an image, it opens large, draw a box and comment". Guarded by
   `tests/pr-review.test.ts` and `tests/prs-keys.test.ts`.
