1468. **A + adds in place** (`a-plus-adds-in-place`). On a pull request's page Reviewers, Labels and Assignees each have
   a + that opens one picker (`ReviewerPicker`) in its block; folded and on a phone, each line's Add opens the same one.
   It shows only where the developer may write, and labels and assignees only on GitHub. What it adds goes through the
   page's batch (`follow.pr-batch`), so it has the page's toast and an Undo that takes back only what was added, and
   agents reach the same with `pr_batch`. A label that joins the merge queue is refused on the page's copy and again on
   the worker's fresh read: adding it is a merge, and Merge has the checks. A label the repository doesn't have is
   refused, never made, and people GitHub drops without an error are named. 2026-12-27, the developer's brief: "A +
   beside Reviewers, Labels and Assignees", "One picker for the three, the same undo and toasts as elsewhere, and agent
   tools with the same reach". Guarded by `tests/pr-add-labels-assignees.test.ts`.
