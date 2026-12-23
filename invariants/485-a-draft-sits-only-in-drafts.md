485. **A draft sits only in Drafts and reads as one at a glance** (`a-draft-sits-only-in-drafts`,
   `a-draft-reads-at-a-glance`). On the Pull requests page an open draft is listed in Drafts and in no other built-in
   section (Needs your review, Returned to you, Ready to merge, No reviewers yet, Waiting on others, Waiting for
   author, Merging), whatever else is true of it: changes asked, open threads, auto-merge or a merge queue, a review
   the developer left on someone else's draft, a stack whose base sits elsewhere. One function places every row,
   `placed` (`shared/pr-inbox.ts`), before any other section rule: `sectionOf`, a stacked PR following its base in
   `buildInbox`, and the row a link opens (`linkedRow`) all pass through it, so a new section can't let drafts in.
   Counts read the lists (section headers, the sidebar badge and Home's count via `reviewCount`, `pr_inbox`); Ready for
   review is offered only on the developer's own drafts. Wherever a PR shows, a draft wears GitHub's convention: the
   draft pull request glyph in place of the plain one (`prGlyph`, `shared/pr-glyph.ts`, which every PR icon reads) and
   a muted "Draft" (`DraftMark`, `client/draft-mark.tsx`; `prs.draftMark`) on its row, its page's header, a PR link's
   hover preview and the PR chip on a workspace row (`PrChip.draft`), with no new colour. 2026-12-15, the developer:
   "don't show drafts in these sections, only in the Drafts section, in the "Returned to you" there are drafts. Also,
   make it more clear which PR is a draft from a glance"; `sectionOf` read changes asked, threads and auto-merge before
   the draft rule, a reviewed colleague's draft went to Waiting for author, and a draft stacked on a ready base
   followed it into Ready to merge. **A status icon says what it is** (`a-status-icon-says-what-it-is`): each icon in a
   row's Status column (checks, review, merge) names itself and its state with the PR's counts ("Checks: 11 passed",
   "Review: none yet, nobody asked", "Can't merge: conflicts with main"; `statusTip`, `shared/pr-status-tip.ts`, every
   word a `prs.tip*` key), as its hover title, its accessibility label and, on a phone, a tap's toast. React Native Web
   drops `title` on a View, so the title is set on the DOM node; before, the hover said nothing. 2026-12-15, the
   developer: "also make it so when hovering on this it says what they are". Guarded by
   `tests/prs-drafts-only.test.ts`.
   **A merge status says what is known** (`a-merge-status-says-what-is-known`). The pane's head, a PR link's hover
   preview, the row and the merge icon never call a PR "Blocked" for a merge state nobody has: UNKNOWN, none or one
   Follow-up doesn't know reads "Merge status unknown" (`mergeUnknown`), and "Checking merge status" with a spinner
   only in the pane's head while a read that brings that row is out (never another host's, nor GitHub's while its limit
   holds that row, `githubHeld`, nor over a held press's line). BEHIND names the base ("Behind main"). On the
   developer's own open PR in Waiting on others, Ready to merge or No reviewers yet, the row, the narrow row and the head
   all say it (`behindOnly`), before running checks, a reviewer nobody requires and who may merge, unless a check failed
   or a review is required; there the row and the head otherwise differ only as the table in
   `tests/pr-merge-status.test.ts` lists (`ON_PURPOSE`): the row says how far the PR is (running checks, the reviewer
   asked, the failed check's name), the head who acts or what the forge says ("Waits on its maintainers", "Review
   required", the block or that it is unknown), and the icon and its hover the merge state alone. Outside this rule, with
   words of their own: other sections (so auto-merge, "Auto-merge on"; unresolved threads, "1 unresolved"; drafts), and
   stacks, merge queues, a merged base, conflicts, cancelled checks and change requests. A real blocker says its known reason (`blockReason`: the review, or a
   required check cancelled), else that GitHub gives none, never a guessed rule and never a failed or running check,
   which may be optional. An unexplained blocker keeps its mark in the row (`blockedBy`, "Required checks or rules")
   and an unknown one has none, so a row from a host on an older version reads the same (an older GitLab row with no
   reason and no running pipeline is unknown: the row can't tell). Unknown has its own icon, never the one for nothing
   to say. A GitLab block with no words of its own says "A GitLab merge check", never unknown. Only the words differ:
   `mergeable` stays "blocked", so what may merge doesn't move, and no request is added. A gray "Blocked" beside a
   workspace's Merge had vanished on a refresh of the same head (ihanikos/paseo-follow-up#5). Guarded by
   `tests/pr-merge-status.test.ts`, `tests/prs-held-press.test.ts` and `tests/prs-last-known.test.ts`.
