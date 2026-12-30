411. **GitLab description images load through glab, and a box goes as an image** (`gitlab-description-images`). A
   GitLab description's `/uploads/…` images are read for the pane through the developer's glab (`GET
   projects/:id/uploads/:secret/:filename`, `PrInbox.image`, `gitlabUploadOfUrl`), only on a known GitLab host, only
   image bytes and at most 5 MB, held in memory, never stored. A box on a PNG goes as a new upload: the same
   PNG with the box drawn into its pixels, the same thin red line as on GitHub (`drawBoxOnPng`, `server/png-box.ts`: Node's zlib only, every colour type,
   bit depth and Adam7, zlib's async inflate and deflate and loops that give way every 8 ms, so the daemon's event loop isn't held, at most 4K: 3840 ×
   2160 pixels; past it the note keeps the original image and the box in words), posted to `POST
   projects/:id/uploads`, and its note embeds that upload,
   the area in words in its alt, then the words and the box marker (`gitlabNote`, invariant 386). Any other type
   (JPEG, GIF, WebP) is embedded as it is, unchanged and not uploaded again, with "In the image above", the area in
   words and the marker. An SVG wrapper is never uploaded: gitlab.com serves an SVG upload as
   `application/octet-stream`, an attachment a browser won't draw (live, 2026-12-11). When the image can't be read or
   uploaded the note falls back to the original image and the words. Guarded by
   `tests/pr-review-gitlab.test.ts`.
