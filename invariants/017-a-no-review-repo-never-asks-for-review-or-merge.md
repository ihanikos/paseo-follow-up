17. **A No review repository never asks for review or merge** (`a-no-review-repo-never-asks-for-review-or-merge`).
   A repository ships with one **workflow** (`shared/workflows.ts`: shipping tool, merge method, Review, Review comments,
   fix command; the deploy check stays per repository): the one picked for it, else the rule's (`rule.own` for a
   repository under one of the developer's gh logins, never an org; `rule.other` for the rest). No per-field overrides:
   a repository that differs gets its own workflow. A workflow's Review is Team review (the developer adds reviewers
   and merges) or No review (the agent merges its own PRs once checks pass), set in Settings → Pull requests → How they
   ship or with `set_pr_workflow`. One rule decides it: `agentMerges(pr)` in `shared/pr-workflow.ts` is the PR's own
   register_pr answer, else the Review of its repository's workflow. Every consumer (the reviewers ask, merge asks, the
   quiet merge, status invariants) reads that helper, never `pr.agentMerges`; the review rules are filled before the
   first tick and on every save, so the lookup costs a map read. **Your own repos are opt-in** (`own-repos-are-opt-in`):
   a fresh install and an upgrade put both rule slots on Team review, with Agent merges ready to pick, so an update
   never starts anyone's repositories merging themselves. **A repository keeps its settings across the move**
   (`a-repository-keeps-its-settings-across-the-move`): version 1's per-repository fields become workflows (identical
   entries grouped into one), and every repository, and every new one, ships exactly as before. 2026-12-05, the
   developer: 16 own repositories took 16 `set_pr_workflow` calls and new ones still started on Team review. Guarded by
   `tests/review-mode.test.ts` and `tests/workflows.test.ts` ([docs/prs.md](docs/prs.md#workflows)).
