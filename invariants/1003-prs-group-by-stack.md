1003. **A stack reads as one, grouped or not** (`prs-group-by-stack`). On the Pull requests page every row of a stack
   shows it: a stack sits head first in its section, each of its rows joins the stacked rows beside it on a rail
   (`railLinks`, `shared/pr-stacks.ts`), and its place ("2/3") names its stack and neighbours on hover (`stackTip`). A
   stack has one name everywhere (`stackLabel` on its rows, from the worker's `nameStacks`, `shared/stack-name.ts`; the line over its block, the hover, the pane's
   Stack header, `pr_inbox`'s `stackName`): what all its PRs share in
   their titles, the issue key first ("ACME-120: Orchard map"), on every kind of name and never twice; then the name its
   agent registered, else a model's name in words (invariant 1438), else the words its titles share, else its issue's title, else the words its branches share, else its
   bottom PR's title (2026-12-27, the developer: "any info piece that's the same for all PRs, goes to the stack title"). **The letters of an issue key are never
   a name**, for any key and any separator: branches that share only "acme-120-" once named their stack "acme"
   (2026-12-27, the developer: "The stack name is bad"). Group by stack (the header's switch, the `prs_group` view choice, kept per developer as
   invariant 500 keeps every view choice, off by default; a 2.9.0 choice carries over) joins each stack's PRs inside their sections (invariant 1101). Stacks are
   base→head chains among the listed PRs (`stacksOf`), so Graphite and plain GitHub stacks read the same, in every
   repository on the page. 2026-12-17, the developer: "can you do an option to group pull requests in the PRs page by
   PR stacks? Make it the best UI I've seen" and "I want to also easily know which PRs belong to a stack". Guarded by
   `tests/pr-stacks.test.ts`, `tests/stack-name.test.ts` and `tests/pr-inbox.test.ts`.
