1444. **Viewed is GitHub's own mark** (`viewed-is-githubs-mark`). In Files' All view each file's Viewed box is the mark
   GitHub keeps for the developer, never a copy of Follow-up's own, so it agrees with github.com. The marks ride the
   pane's one read (invariant 331) and are asked again when the view opens or the window comes back, once a minute at
   most; a press is one write. A press shows in its own frame (invariant 1143) and redraws its file and its tree row,
   not the tree; a refused one goes back, says why and moves nothing. A read that began before a press never undoes it.
   A viewed file starts folded and its diff isn't drawn until it is opened; one pushed to since opens again and says so.
   Agents mark with `pr_viewed` (invariant 3). A forge without such marks shows no box. 2026-12-27, Tom: "I want to make
   the transition from graphite easy on the eyes". Guarded by `tests/pr-files-viewed.test.ts` and the scene
   `prs-files-all` (a tick against a plain fold, from the middle of a diff, refused, and after a reload).
