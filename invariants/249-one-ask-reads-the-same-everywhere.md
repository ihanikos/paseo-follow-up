249. **One ask reads the same everywhere** (`one-ask-reads-the-same-everywhere`). An ask is one row, counted once, in
   the same words, icon and buttons on every surface (Home, the sidebar view, the new view's index and reader, the side
   panel, the pill, Catch up, `inbox_list`):
   - **One Home-level count.** Home's strip and group header, its brief line and headline, the sidebar view's badges,
     the sidebar item's badge and "Done while you were away" read `useHomeCounts` (`client/home-data.ts`:
     `arrangedCounts`, Display's filters applied); no client calls `homeCounts` on the unfiltered model or counts
     flagged inbox rows. A group counts its lines (`groupLines`, `shared/home.ts`).
   - **One Needs-you list per workspace.** The new view's rows are the block's (`needsEntries` over `needsYouBlock`): a
     brief that points at an open question is that question's row (invariant 79), and each row wears its kind's icon
     and words, Home's (`needLook`, `shared/view-r.ts`): a Review or a repair never reads as "a question waits".
     Follow-up's own PR-event brief ("Merge conflict to fix on #N") folds into the Send repairs row that holds that
     PR's repair (`repairBriefPrs`, `shared/brief.ts`; the send item's `prKeys`), before it is sent too; with no Send
     row (Auto-send has it) it keeps its own. Follow-up's own PR brief folded into its Send or reviewers row carries its
     words there (`withBrief`, `NeedsBlock.foldedInto`); a question card shows only its question, never an agent's brief
     (invariant `one-needs-you-item-per-ask`).
   - **The agent's words stay whole.** A row drops a PR ref its chip shows only from Follow-up's own lines
     (`rowLine`, `Headline.agentWords`): a question, a decision or a brief's ask keeps its "#N".
   - **One Done-check line.** A finish that stated no ask reads the settled check's line, or, while Ask again's check is
     out, that the agent is checking (`finishLine`, `shared/status.ts`), on Home, the pill, `inbox_list` and the
     Overseer (`rowFlagHeadline`), never "No ask stated".
   - **A running agent never hides an ask.** A running root agent's Working row leaves its workspace uncovered while
     the workspace asks something (`activeNeeds`): the workspace's own Needs-you row shows (an approved PR reads Merge)
     with "· N running", and the Working row folds into it (invariant 240). Merging under a running agent is the
     developer's call; nothing in `mergeReady` or `needsYou` held it, only Home's bookkeeping did.
   - **A fresh install's backlog is one line.** A workspace whose only ask is the backlog Auto-send found when it
     turned on (invariant 203; the send item's `backlog`) is drawn behind one Needs-you line, "N repairs waiting for
     your OK" (`backlog` entry, `shared/list-entries.ts`), that counts once and opens to those workspaces, each with its
     own Send. There is still no send-all.
   - **Same buttons.** A brief card draws its moves on every surface (an Action's Done included); `embedded` only means
     the pane has its own reply box. Home's pane passed it since its Overview days and dropped them.
   - **"From" once.** A message from another agent reads its sender label as given (`messageHead`, `shared/turn.ts`).
   - **A helper's quiet finish is no row.** A flag that is only "finished" with no ask (`quietFinish`, `shared/inbox.ts`)
     from a child started in another workspace, including one on another host (`delegatedFrom`, guarded by
     `tests/inbox.test.ts` and `delegated-finishes-stay-quiet-across-hosts`), or a contributor (a root
     agent beside the main agent: the workspace's row reports for it) is no Needs-you row on Home, the sidebar view or
     `inbox_list`, and counts nowhere, even when the workspace has no other row; the Agents section shows it idle. An
     ask, an error, a pause or a permission keeps its own row, also when the lookup of its parent hangs or fails and
     on either host: a delegated child's own ask flags it before the developer ever wrote to it. An agent the developer
     started alone keeps its row. A permission, failure, pause or open ask recorded on a child before its parent was
     known to share its workspace stays the child's until it is handled, and what handles it reaches it there
     (`holdsOwnAlert`, `shared/inbox.ts`; `an-alert-stays-with-the-entry-that-holds-it`). A flag about a subagent's own
     PR draws no row, and its parent still reports its failures, permissions and pauses. An archived parent
     on this host reports for nobody: a child brought back without it stands on its own. A helper has no row, so its
     child reports to the first agent above it that can have one, or keeps its own alerts.
   - **The agent's ask leads.** The agent's own asking brief (a Review included) is the row's headline over Send, as it
     leads the workspace's list in the new view and the panel; only Follow-up's PR news yields to its repair.
   - **Catch up counts what Needs you counts.** Its deck is one card per Needs-you row of the arranged model (Display's
     filters applied, what `useHomeCounts` counts), the row's lead ask in the block's order (`deckCards`, `rowCards`,
     `shared/catch-up.ts`); the row's next ask follows once that one is handled, and the backlog is one card.
   - **"N running" means an agent runs.** Another root agent's row counts only itself, and a Finished row whose agent is
     idle carries no mark; the row that speaks for the workspace keeps the workspace's count (invariant 240).
   2026-12-03, the developer's six (plus a seventh) on #482 and #490. Guarded by `tests/needs-you-rows.test.ts`,
   `tests/action-done-everywhere.test.ts` and `INVARIANTS`.
