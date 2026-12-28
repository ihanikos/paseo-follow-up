# Assistant answers with live cards (design, round 1)

The developer asks the Assistant "which PRs are ready and need reviewers?". Today it answers in prose and asks a
decision card ("Yes, all 8 / Only some / Not now"). With this design it answers with one line and a card: the PRs as
rows, each with an Add button that names the people, one Add to all, and a link to the Pull requests page. The
Assistant's surface becomes its real chat, with today's panel beside it.

## Before → after

| Today | After |
| --- | --- |
| `show_card` blocks are data (text, table, list…); in a chat a card is only a link to the workspace view (`client/moments.tsx`) | A new block, `prs`, holds **references** (PR keys). A card with one draws in place in the chat, live; the same block draws in the workspace view (one renderer) |
| "Want me to add Ana and Ben to all eight?" + a decision card; the answer costs a turn, then the agent runs `pr_batch` | The question becomes the button: "Add Ana, Ben to all 8". The click runs the page's own `follow.pr-batch`; no turn is spent |
| The Assistant has no `show_card` (its workspace isn't tracked) | It lists `show_card` with object blocks only; its cards live under its own workspace id |
| The Assistant panel redraws a conversation (`OverseerPanel`'s conversation column) | Paseo's own chat for the Assistant, with Follow-up's panel beside it (below) |

## The block

```ts
{ type: "prs", id?, keys: string[] /* owner/repo#n, 1-50 */, more?: string[] /* drawn as one quiet line */,
  action?: "add_reviewers" /* each row's button */, all?: "add_reviewers" /* one button for all */ }
```

Rows are grouped by repository in the agent's order. The sketch for what comes next follows the same shape: the agent
names objects and actions, never words or layout.

| Block | Holds | Row | Actions (from the catalog) |
| --- | --- | --- | --- |
| `workspaces` | workspace ids | Home's row (state, line, chips) | Open, Send now, Sign off, Archive… (`ROW_ACTIONS`) |
| `issues` | issue keys | New's issue row | Dispatch (its dry run's scope is the label) |
| `actions` | `{ action, args }` from `find_action` | the action's dry-run plan as one line | Run (the plan's scope is the label: "Merge 3 PRs at the heads shown") |

## Safety rules

- **503, a card button does exactly what its label says** (`a-card-button-does-what-it-says`). Labels and scope come
  from the action itself: the row's reviewer preset (invariant 395, `reviewerPreset`) gives "Add Ana, Ben"; the page's
  own `sectionAsks` gives "Add Ana, Ben to all 8" (when rows ask different people it says so and names them, "Add each PR's
  suggested reviewers (Ana, Ben and Cy)", or past three people "Add each PR's suggested reviewers to all 8"). Every button's accessible name says
  whom it asks on which PR ("Ask Ana Park and Ben Ito to review #2241", "… to review 8 pull requests"); a row's
  title is named for where it goes ("Open #2241 Retry failed webhook deliveries in Pull requests, checks passed"). The
  agent can't write a button, a label or a scope. An action the page would refuse isn't offered (invariant 8).
- **504, a card of Follow-up objects draws them live** (`a-card-draws-follow-up-objects-live`). The card stores keys,
  not copies. Each row reads the Pull requests page's own query (`PRS_KEY`, `follow.pr-inbox`: one cache with the page,
  read while on screen, never in the background) and says what is true now, in place: "Merged", "Dana asked",
  "No longer open", checks finished. A row whose state moved since the agent showed it gets a thin edge in a neutral
  ink (never the accent, which is for actions), and its accessible name says "changed since shown". Merged reads in
  the merged purple.
- Rows hold their place (invariant 489's spirit): a row never moves or leaves the card; its words change. A phone
  row keeps its trailing 44 px slot when its button goes (its title never reflows), and once the card asked, the bulk
  slot stays as a status of the button's height: "Requesting…", then "Asked Ana, Ben on 8".

## The click

One click, the developer's own (invariants 6 and 395): the row's Add runs `follow.pr-batch add_reviewers` for that PR
with its preset, exactly as the page's row does. The row shows "Requesting…", then "Asked Ana, Ben"; one Undo
toast (`undoFlow`, the page's, with the card's words: "Asked Ana, Ben to review #2241", `askedMessage`) removes them
again. One verb pair everywhere: Add on the button, Asked for the outcome. When Undo's remove settles, a plain toast
says so ("Removed Ana, Ben from #2241"), or an error names the failure with Retry (`removedToast`). On desktop the
card's toasts sit just above Paseo's composer, centred over the chat column (`toastPlace`, `client/toast-place.ts`),
never on the pane's tab strip; the page's own toasts keep the top. Add to all is one `pr-batch` over every askable row, with one
Undo. Every press sends `ack: true`, as the page does (invariant 871, `a-page-batch-replies-once-queued`): the reply
comes once the worker planned it, and the rows and the Undo settle from the outcomes later reads bring (`batchResults`),
so a slow forge never turns a request that went through into "Not requested"; a read from a restarted worker leaves the
row unconfirmed, never cleared. On desktop "Open all in Pull requests" is a secondary button and the card's buttons are 32 px (DESIGN.md). Nothing goes through the agent and no turn is spent. A row with nobody to suggest says so and opens the PR on
the Pull requests page, where the picker is.

**What the agent sees afterwards (built in round 2).** A press on one of the Assistant's cards sends the card's id with
its `follow.pr-batch` (`card`); the worker keeps the press and its replies, once a queued press's writes ran (`PrInbox.batch`'s `onSettled`), so the line never says "running" (`Overseer.recordCardClick`,
`overseer-card-clicks.json`, the newest 20) and rebuilds the digest. The Assistant's next turn starts with them, above
everything else so truncation never drops them: "On your cards since your last turn: card ready: the developer pressed
Add ana-park, ben-ito on example/app#2241 (done), example/app#2246 (refused: …)" (`clickLine` in
`shared/card-prs.ts`, built from the press and its replies, never from the agent's words). That turn's digest
carries them, and they stay in every rebuild until the next turn starts (another press or the backstop may rebuild
before the hook reads), which drops them. A press that lands mid-turn rides the next turn too, but each press has an id (`cardIds`) and the hook
shows an id once (`overseer-seen-<agent>.json`'s `cards`), so the Assistant never reads one press twice. A workspace agent's card sends no `card`, so only the Assistant's
presses are kept.

**What it costs.** The agent writes ~60 tokens of keys instead of a bulleted list (~250) plus a decision card, and
saves the turn the "Yes" would cost. Teaching it is one sentence in `overseer-prompt.md` ("for Follow-up's objects,
show a card with the keys and the action instead of listing them and asking") and the block in `show_card`'s
description (+~40 tokens on the Assistant's tool list only).

## Part 2: the Assistant is its real chat

The Assistant already lives in its own Paseo workspace ("Assistant", `server/overseer.ts`). Opening it (the sidebar's
Assistant row, Home's row, the daily card) does `navigation.openAgent(assistant)` and then
`workspaceLayout(assistantWorkspace).open({ panelId: "follow-up/assistant" }, { placement: { type: "beside" } })`
(Paseo 0.21): the real chat in the main pane, Follow-up's Assistant panel in the side pane, resizable by Paseo.

| Today's Assistant panel | After |
| --- | --- |
| Header: Assistant, model, Restart, Open full | Paseo's chat header. Model and Restart move to the panel's top line; Open full goes (it *is* the chat) |
| Sources row | Panel, top |
| Today's message | Panel, first section |
| What's moving | Panel, second section (folded on a phone) |
| The conversation column (a redraw of the chat, its decision card, the reply box) | Gone: Paseo's own timeline and composer. Cards, setup cards and the decision card already draw there as timeline items |
| Home's detail pane with nothing selected | Stays the panel without the conversation, plus "Open the Assistant" |

**Built in round 2.** `openOverseer` (the sidebar's Assistant row, the day card, setup's entry points) and the
panel's Open full now run `openAssistantChat` (index.client.tsx): `layout.open({ panelId: "follow-up-assistant" },
{ placement })`, then the chat through Home's `open` relay. The panel is `client/assistant-side.tsx`: the Assistant
panel with `chat={false}` (no conversation, no reply box, no Open full). Where Paseo has no layout API or doesn't
know the workspace yet, the old full-width panel opens. On a phone the card's bulk button sits under its header
(above the fold, not under the composer), and its Undo toast lifts above Paseo's composer (`composerTop` in
`client/toasts.tsx`, the lowest text field's box when no Follow-up dock marks itself). A phone opens the chat full
screen; the header's Follow-up button in the Assistant's workspace toggles the panel as the Explorer overlay.

**Phone.** Paseo has no splits on a phone: `beside` lands in the main pane. The chat opens full screen and the panel
is the workspace's Explorer overlay (`placement: { type: "explorer" }`), opened from the chat header's Follow-up
button; today's message stays one tap away.

**What Paseo 0.21's plugin API can't do.** Keep the side pane open: the developer can close it, and Follow-up reopens it
only on the next Open. Put anything inside the chat column but timeline items, the composer's pills and the chat
footer. Show chat and panel side by side on a phone. Load-on-open is fine here: the developer allowed loading the
Assistant's whole conversation (an exception to invariant 1, for the Assistant only).

## The Assistant's `show_card` (round 2)

- **Permission.** The Assistant's workspace is untracked, so its role lists no workspace tools; `overseerList`
  (`server/mcp.mjs`) adds `show_card` to its own tools, native and bridge alike. Display's `enable_cards` off still
  takes it away. One sentence under rule 4 of `overseer-prompt.md` teaches it.
- **Chat only (Q2=A).** Its cards never reach a workspace view: `follow.show` from the Assistant keeps them in
  `cards.json` under the reserved key `assistant` (`ASSISTANT_CARDS`), for read-back (`show_card {id}`), replace by
  id and the cap, and the chat draws them live from the tool call. `follow.show` answers `workspaceId: null`.
- **Blocks.** Only `prs` (`ASSISTANT_BLOCKS`): its words go in its message, and media, files and code would read files
  from its folder, the home folder. Anything else is refused with an example.
- **No "Finished" card in its chat.** A turn end that asks nothing ("It didn't say what it needs from you", or
  done) draws no brief card in the Assistant's chat (`BriefTimeline`'s `quiet`): in a Q&A chat every turn ends
  that way. A decision it asks (`needs_you`) still draws its card.

Tests: `tests/assistant-cards-turn.test.ts`.

## Its asks, in one place (invariant 1153)

- **Questions.** A decision or action it asks with `needs_you` becomes a question on its own record, `state.assistant`
  (`ASSISTANT_KEY` in `shared/assistant-key.ts`, `assistantRecord` in `shared/model.ts`), made on its first ask by `store.ensureAssistant`. The
  record sits beside the workspace list, never in it; `holderOf` and `questionHolders` let the engine, the queue,
  the chat cards and the Telegram and Slack messages find it like any workspace's.
- **Panel.** Its open asks (`assistantAsks`, sent as `asks` on the Assistant's status in the Home feed) lead the side
  panel under "Asks you": Home's `NeedsYouBlock`, through `client/assistant-asks.ts`. Its chat card is the same block
  (`briefDeps.workspace("assistant")`), so both copies answer the same question; at desktop width both show.
- **A card the worker made** (invariant 1497, `a-new-card-is-in-the-chat`). What was picked came to nothing, so the worker makes a new
  card and tells the Assistant. It keeps which card it follows (`follows`), and the turn that the message about that card
  arrives in has the new one as its ask (`newCards` in `server/questions.ts`, `Inbox.withNewCards`), also when the
  Assistant says that nothing is needed. So the chat draws it once, there, while it is open. A turn's items start at its last message, so
  `Inbox.answersHeard` keeps the answer messages that came before that, until a turn ends by itself. An earlier turn that was
  running as it was made doesn't have it.
- **Row.** "Asks you · <first ask>", or "Asks you · 2 · <first ask>" with more than one (`overseerRowState`). Later
  puts them off. Home's Needs-you list shows no row for them.
- **Answers.** Any surface's answer goes to the Assistant itself (queue target `workspaceId: null`) and settles the
  rest. On a phone, opening the Assistant with an ask open also opens the panel over the chat.
- **Its tools.** No `wait_for_checks`, `make_main_agent` or Wait, and no per-turn `needs_you` paragraph or Wait text
  in its prompt; `show_card` and `needs_you` describe its own chat (`forAssistant` in `server/mcp.mjs`).

Tests: `tests/assistant-asks.test.ts`, `tests/a-new-card-is-in-the-chat.test.ts`,
`tests/a-new-card-is-told-once.test.ts`.

## Out of scope

`workspaces`, `issues` and `actions` blocks beyond the schema sketch; any action but Add reviewers.
