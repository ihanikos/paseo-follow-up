393. **Every person draws one face** (`every-person-draws-one-face`). Every drawing of a person (PR rows' authors and
   reviewers, the pane's Reviewers, Assignees and thread comments, the workspace PR sheet's facts, Home's pane, the PR
   stats page, the review session's authors) is `Disc` (`client/pr-detail.tsx`), and every Disc names its login and repository. Disc draws the
   person's forge picture over their initials: the client's one loader (`client/face.tsx`, `AvatarLoader` in
   `shared/avatars.ts`) asks `follow.avatars` in batches, once per person, and the worker (`server/avatars.ts`) reads
   each picture from the forge itself (GitHub's avatar host; a GitLab host's own user record, only that host or
   Gravatar), at most `MAX_AVATAR_BYTES`, image bytes only, inside `AVATAR_TIMEOUT_MS`, kept in memory (`AVATARS_KEPT`,
   `AVATAR_KEPT_BYTES` in all, `AVATAR_KEEP_MS`, a miss `AVATAR_MISS_MS`), never on disk. The client never loads a remote image on render. Any
   failure (the network, a non-image, too big, a timeout, a picture that won't draw) keeps the initials; a team keeps
   its glyph. 2026-12-10, the developer: "I noticed the gh users images don't show": no picture was ever read, by
   the page's first design ("no remote avatar loads"), which this replaces. Guarded by
   `tests/every-person-draws-one-face.test.ts`.
