95. **A taken issue is not a suggestion** (`a-taken-issue-is-not-a-suggestion`). One predicate decides whether an issue
   already has a workspace, `issueWorkspaces` (`shared/issue-workspace.ts`): a live (unarchived) workspace that links it,
   or one tracking a PR whose branch or title names its key as a whole token, the PR's workspace first, then the most
   recently active. Of two Linear organizations' issues with one key, a workspace whose link names the organization has
   only that one's (invariant 1228). The worker builds it once per read from state it already holds (`issueHolders`,
   `takenIssues`), so invariant 94 still holds. Every surface that offers to start work from an issue reads it: New's list and its
   preselection (a taken issue folds into "N issues already have a workspace" and ↵ opens its workspace), dispatch's
   `existing` (paste, preview, the `dispatch` dry run), `dispatch_sources`' `taken`, Needs you's raised issues
   (`raisedNeeds`), Compass's suggestions (`suggestions`: Nobody's on it, New's My issues, the brief) and the brief's
   Since block. 2026-11-23, on 2.4.0-beta.3: 8 of New's first 9 issues were ones a
   planning workspace had made and linked, already In Review with PRs open in other workspaces, because "has a
   workspace" was two rules that counted only links and New listed every issue anyway. Guarded by
   `tests/taken-issues.test.ts`, `tests/new-view.test.ts` and `tests/compass-suggestions.test.ts`.
