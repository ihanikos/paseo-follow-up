1096. **One request, one item** (`one-request-one-item`). One request reaches the developer as one Needs-you item,
   whichever source carries it.
   - **Another plugin's item about a blocked task's ask is that task's card** (`alertCard` in `shared/one-ask.ts`,
     `alertsOnCards` in `shared/attention.ts`). An item from `follow.attention-set` that names an agent, and exactly
     one open card of a blocked task that agent asked or whose task it made, whose ask names every word the item's
     title names (the server or service, `itemNames`), are one item: the card keeps its id, Done and age and draws the
     plugin's own button (`client/card-alert.tsx` in `QuestionBody`, the row's first button in the list). The plugin's
     row leaves every list and count. Deterministic and conservative: no agent, another agent, two candidate cards or
     a title that names only its action keep both. When the plugin clears its item, the same card stays.
   - **A blocked task asked again while its card is open rewords that card** (`syncTaskQuestions`): same id, same age,
     keyed by the task id alone, never by its words. After an answer a new ask is a new step with its own card.
     A task renamed alone renames its open card the same way, and never asks an answered or dismissed ask again
     (`a-task-s-card-keeps-its-title`, 2026-12-22: a card still named a beta its task had moved past).
   - **The agent has one obvious path.** `update_obligation` with a blocked ask names the card it made
     (`taskCardLine`, shared/agent-text.mjs); `needs_you` points at it with `questions=["Qn"]` (kind `action` for a
     Done card, `decision` for a question); the agent's own next step ("I'll send the sign-in next") is never a second
     ask (`joinedAsks`).
   2026-12-20, the developer: "the agent requested me the same stuff multiple times, this is a great usage example".
   Connecting an outside service took three steps; at the sign-in step the connecting plugin's row sat beside the
   blocked task's Done card for the same sign-in, and the agent filed each step up to three ways after `needs_you`
   refused its first two calls. Guarded by `tests/one-request-one-item.test.ts` and `INVARIANTS`
   (`one-request-one-item`), with `another-plugin-s-ask-is-one-needs-you-row` counting a carried item as shown
   ([docs/needs-you.md](../docs/needs-you.md#one-request-one-item-invariant-1096)).

   Every item that matches one card rides it (two plugins, or one plugin's two items), each with its own words, its
   button (keyed by the item, so a typed value never moves to another) and why a press failed; one the developer
   dismissed rides nowhere until the plugin changes it. The list copy keeps a blocked task's creator, so every surface
   matches the same card. An answer sent from a surface carries the ask it showed (`asked`): a card reworded since is
   refused ("changed since you saw it"), never answered with the old words' Done. 2026-12-20, review of #1096.
