# Client: surfaces and files

`index.client.tsx` registers everything with Paseo's plugin client:

- **Screens:** the Home screen (`OVERVIEW`) and the settings screen `projects` (plus legacy screen ids, among them
  the retired larger view's `LARGE_SCREEN`, which now opens the workspace and its view tab).
- **Workspace panels:** `PANEL` (`follow-up`, the right side panel) and `VIEW` (`follow-up-view`, the workspace view
  as a main-area tab). Both draw the workspace view (invariant 135).
- **Header button:** one per workspace.
- **Sidebar rows** ([below](#sidebar-rows)): Follow-up (Home, with a gear that opens Settings), Catch up, Dispatch and Pull requests, each optional; or [one row](#one-row) with the others as buttons.
- **Command Center items:** open (the view tab), open in the side panel, spec, Home, Search, Done while you were away, settings, Set up
  again, and Ask the Assistant.
- **Slash command:** `/follow-up`.
- **Chat renderers, the composer pill, inbox commands and the brief card.**

All state comes from RPCs ([rpcs-and-tools.md](rpcs-and-tools.md)) through React Query keys in `client/keys.ts`.
Nothing polls while the app is hidden.

### Stable move selectors

`client/move-testids.ts` defines the automation contract for the composer pill card, Home's pane head
(including its fallback without a live agent), and Home's phone dock above the composer:

| Move | React Native `testID` (web: `data-testid`) |
| --- | --- |
| Sign off | `follow-up-move-sign-off` |
| Sign off & next | `follow-up-move-sign-off-next` |
| Later | `follow-up-move-later` |

Scope selectors to the surface being tested, since the same move uses the same ID on every surface.
The pill already shows Later's time choices inline: its choice group has the Later ID. Home's Later
triggers carry the same base ID. Every time choice adds its stable choice key (`-hour`, `-tonight`,
`-tomorrow`, `-next-event`) to that base ID, identically in the pill, both Home pane-head branches and
the phone's Later sheet. For example, the hour choice is always `follow-up-move-later-hour`.
`client/kit.tsx` forwards `testID` through Button to its pressable; the pane's existing `nativeID`
still controls focus. `tests/move-testids.test.ts` pins the strings, every render site and native forwarding.

## Design rules

- Use native React Native controls and host theme tokens (`client/theme.ts`).
- Write font sizes as plain numbers, tuned at Paseo's default size, and draw text through `Text` and `Field`
  (`client/text.tsx`, `client/field.tsx`): they follow Paseo's Settings → Appearance → Interface size on 0.21+
  (`client/type-scale.tsx`, invariant 479). An agent's words follow Content size and code follows Code size instead:
  every `RichText` that isn't `plain` is Content size by default, so agent text needs nothing; a line Follow-up
  composes itself (a status line, a timeline event) passes `textRole="ui"` and joins the list in
  `tests/type-scale.test.ts`, monospace text `textRole="code"`; other text wraps in `TextRole`. Text drawn
  outside React Native (a DOM node) takes `useScaledSize`.
- Use the type scale in `client/kit.tsx`.
- A kit `Button` never cuts a word (`a-button-never-cuts-a-word`): in a narrow column it drops its key hint, then
  draws its `shortTitle`, then its icon alone (name on hover and in its accessible label). Give a long label a
  `shortTitle`, a trailing header control `iconAlign="end"`, and wrap a caption beside a title in `WholeOrNone`.
- Use the motion helpers in `client/motion.tsx`. `useReducedMotion()` is right on the first render
  (`shared/motion.ts`), but it can still change later: an effect or value that reads it must follow it (list it in
  the deps, derive in render), never decide once at mount (`tests/reduced-motion.test.ts`).
- Follow [DESIGN.md](../DESIGN.md) and [PRODUCT.md](../PRODUCT.md) (voice).
- Every UI change goes through `/impeccable critique`, and you render each state yourself: desktop and 390×844,
  light and dark.
- `npm run preview` starts an isolated daemon with the packed plugin ([testing.md](testing.md)).
- User copy says "Summary" for the `about` feature.
- A dialog or sheet whose content ends in a row of actions draws through `DialogFrame` (`client/dialog-frame.tsx`),
  never a bare `Modal.Content`, whose scroll carries the actions away with the body. On desktop the body scrolls
  inside `dialogBodyMax` (`shared/dialog-fit.ts`: Paseo's desktop card, 85 % of the window less its overlay's padding,
  less its title bar and the measured footer) and the actions stay under it, with an `edge` hairline while the body has
  more below; on a phone they end the sheet, or dock through DockedPane with `pinOnPhone` (Report an
  issue). `footer` brings its own padding, and `scope` wraps body and footer in one SubmitScope. Invariant 43;
  `tests/dialog-fit.test.ts` fails on a Modal.Content that ends in Buttons.
- **Text a person may copy is selectable** (`client/text.tsx`). react-native-web sets user-select on a Text only when
  `selectable` is passed, and Paseo's containers set none, so text inherited none. Follow-up's `Text` is selectable on
  web unless it labels a control-role `Pressable`; `tests/selectable-text.test.ts` keeps every surface on it. Content
  inside a control (an option card's description) opts back in with `copyable`. An explicit `selectable` is only
  needed for native, where the default is unchanged.
- **A paragraph reads by its letters** (`a-paragraph-reads-by-its-letters`, `readsAs` in `shared/text-direction.ts`).
  `RichText` and `CopyText` give each paragraph with Hebrew or Arabic in it its own direction, a list, a quote and a
  table one direction as a whole, and code none of it. A text without those letters gets no style of ours.
- **Agent-written text renders through `RichText`** (`client/rich-text.tsx`). Root cause of the unclickable artifact
  link: every surface put agent-written text in a plain `<Text>`. `linkify` in `shared/links.ts` turns http(s) URLs
  and `owner/repo#123` into links (no markdown). `tests/rich-text.test.ts` fails when a field an agent or the
  developer wrote (question, option, answer words, brief ask/context, task title/evidence, summary, results,
  Assistant replies, activity details) sits in a plain `<Text>`. A one-line title inside a pressable row uses
  `<RichText plain>`. Add new agent-written fields to the scan (titles included). Every `RichText` reads the text as
  the Markdown agents write (`shared/markdown.ts`: inline code, bold, italic, strikethrough, links, lists, fenced code,
  quotes, rules; never HTML, nothing dropped; invariant 187), linking bare URLs and PR refs inside each span. Short
  text (`plain`, a search hit's `marks`, `numberOfLines` of 3 or fewer) stays one `<Text>`: marks styled, blocks run
  inline. Longer text, and any given `markdown={colors}` (the theme's code and quote tints; without it a neutral
  grey), lays out its blocks, and `numberOfLines` bounds the whole block. A laid-out fenced code block has a Copy
  that copies the whole block, a clamped one too. Draw any selectable monospace text in a `CopyBlock` (`client/copy-text.tsx`, invariants 362 and 1250): the box with the copy icon of Paseo's own code blocks (invariant 1285). Card text reads its marks with the same
  `parseInline` (`tests/markdown.test.ts`). The `style` a caller passes is text props for the words and layout for
  the outer element once (`splitStyle`, invariant 192): pass `flex: 1` or a `paddingLeft` freely, it never reaches a
  list marker or a block inside.
- **Every dialog or card with a primary action is keyboard-sendable** (`tests/keyboard-send.test.ts`). Root cause of
  "I can't press command+enter to send": no card or sheet had a key handler, and the answer field is multiline. Wrap
  the body in `SubmitScope` (`client/kit.tsx`) and mark the primary Button `shortcut`. Cmd+Enter (Ctrl+Enter off a
  Mac) submits from anywhere; plain Enter only outside multiline fields, buttons, links and radios. It fires once,
  never while the action is disabled, and stops the key so the host composer doesn't act on it.
- <a id="keyboard-send"></a>**Enter in a message box behaves like Paseo's composer** (`tests/send-shortcut.test.ts`). Every box
  whose words go to an agent (the reply box under Recent steps and the Assistant's, Your questions' reply and ask
  boxes, every question's answer field including Something else, the chat's brief card) passes `message` and
  `compact` to its `SubmitScope`; none handles Enter itself. On desktop web, plain Enter in its field sends and
  Shift+Enter adds a line, unless Paseo's Settings → "Send with" is ⌘↵ (the app setting `sendShortcut`), when only
  Cmd/Ctrl+Enter sends. Plugins can't read that setting through the API, so `readSendShortcut`
  (`shared/send-shortcut.ts`) reads Paseo's stored settings (`@paseo:app-settings` in localStorage) read-only on each
  press, so a change applies without a reload; missing, unreadable or unknown means Enter, Paseo's default. Phones
  and narrow windows (`compact`) keep Enter as a new line. IME composition and repeats never send, and Enter with
  nothing to send stays a new line.
- **Quick actions close first.** A dialog's primary action closes it at once and runs the work through
  `runAction` (`client/toast-store.ts`): a toast confirms it, or says what failed with Retry and Open (errors stay
  until dismissed, at most three stacked). `ToastHost` mounts beside WhatsNewGate on Home, the panel and the sidebar
  row; only the first mounted one draws, in the host toast's place and shape, below Paseo's own toast. With none
  mounted, `runAction` uses the host toast. A sent answer stays in `client/pending-answers.ts` (localStorage on web
  and desktop, memory on phones) until the client's copy has it, and every surface reads it as answered at once
  through one overlay (`shared/optimistic-answers.ts`, invariant 138 `answering-is-optimistic`); a failed one is open
  again with "Not sent · Retry", the pick, the words and the images. A send that throws is never "not sent" on its own
  say (`a-failed-send-reconciles-with-the-server`): every answer path sends through `sendAnswerChecked`, which reads
  the server's copy (`useAnswerRead`, `client/workspace-data.ts`) and calls this answer recorded a success, answered
  otherwise or withdrawn the moot refusal, and only no answer a failure. The failure toast carries `settled`
  (`ActionSpec`), so it never shows over, and leaves once, an answer the server's copy settles, the lite list's
  `settledQuestions` included. On a phone a toast with buttons puts its words on their own line.
  `tests/quick-actions.test.ts` fails when a dialog closes in a mutation's `onSuccess`. Left blocking, with the
  reason in the test: Merge and merge-when-ready, which re-check the stack and can ask again.
- **The composer pill is always a popover**, Undo included (Paseo 0.16 draws a chevron on popover pills;
  `tests/pill-popover.test.ts`).
- **The composer pill registers only for composers on screen** on Paseo 0.20+ (`pill-registers-only-agents-on-screen`):
  one pill item (`addComposerPillItem`) draws nothing and reports each agent composer the host shows, and the pill is
  registered only for those agents; older hosts register one per agent with something to show
  (invariant 891, `client/visible-agents.ts`, `tests/pill-on-screen.test.ts`).

## Files

| File | What it is |
| --- | --- |
| `client/home.tsx` | Home: the list and the detail pane, the Assistant card, setup's Finish setup line. |
| `client/display-split.tsx` | `DisplaySplit` and `useSplitFraction`: every draggable divider, a ResizableSplit whose share is a Display field in `SPLIT_FIELDS` (Home's right pane, Catch up's rail, the Pull requests pane, the workspace view's index), saved once per drag and restored on load ([settings](settings.md)). |
| `client/agent-live.tsx`, `client/reply-box.tsx` | An agent's live state and its permission block (`useAgentLive`, `PermissionBlock`), and the reply box under an agent's question (`ReplyBox`). Home's detail pane, Catch up, the workspace view, the peek and the Assistant's panel share them without importing Home (invariant 357). |
| `client/layout-notice.tsx`, `client/priority-line.tsx`, `client/note-link.tsx` | Small pieces several surfaces draw: the search box's layout notice, a row's reason line, the icon link under a question. Each is its own module so no surface imports a hub for it (invariant 357). |
| `client/catch-up.tsx` | Catch up ([needs-you.md](needs-you.md#catch-up)): Needs you one card at a time over the pure session in `shared/catch-up.ts`. Each card renders the shared components (QuestionBody, NeedsYouList, BriefCard, the permission block); More context asks through `follow.context-ask` and parks the workstream; answers arrive on Home's feed (`extras.context`). Phones: one card with the moves in thumb reach, swipe to skip or go back. Desktop: the queue rail in a `DisplaySplit` (`catch_up_rail_fraction`) and the keys. `CatchUpButton` is Home's way in. |
| `client/slash-commands.tsx`, `client/float-over.ts`, `shared/agent-commands.ts` | The reply box's `/` list ([Slash commands](#slash-commands)): `useSlashCommands` (reads, cache, keys on the field) and `SlashCommandList`; the pure filter, query and key rules. |
| `client/raise-over.tsx` | `Raisable` and `useRaiseWhile`: a section holding an overlay that draws past its edge (a PR's floating Comment button) rises over the sections after it while the overlay is out, so the overlay takes clicks everywhere it draws (overlay-takes-clicks-where-it-draws). |
| `client/image-attach.tsx` | Pasted images ([Pasted images](#pasted-images)): `useImageAttachments`, `ImageField`, `ImageAttachmentsRow`, `useImagePaste`. The one component every agent-bound field uses. |
| `client/more-context.tsx` | More context for every question surface ([needs-you.md](needs-you.md#more-context)): `MorePanel`, `MoveResult` and `ContextAnswer` (Catch up's), and `QuestionMoreContext`, the quiet link `QuestionBody` draws on an open question outside Catch up. Reads the asks from one store, Home's extras (`setContextSource`, set in `index.client.tsx`), or the fleet's while one is drawn (`client/context-source.ts`). |
| `client/motion.tsx`, `client/settings-skeleton.tsx`, `client/page-skeleton.tsx` | The shared loading set ([Loading states](#loading-states), invariant 819): `Skeleton`, `SkeletonText`, `SkeletonRows`, `AfterDelay`, `skeletonColor`, `Spinner`; `SettingsSkeleton` (a settings card still being read) and `StatsSkeleton` (Activity and Usage still being read). |
| `client/last-known.ts`, `shared/last-known.ts`, `client/last-known-device.ts` | What each store kept when the client stopped or the app went to the background, drawn by the next client on its first frame; on the phone, from the device document ([A client restart](#a-client-restart), invariants 213 and 873). |
| `client/kept-large.ts` | Where a list too long for `localStorage` is kept on web and desktop: IndexedDB, with a marker in `localStorage` ([Feeds](#feeds), `a-big-list-is-kept-too`). |
| `client/feeds.ts` | `openFeed`, `hasFeeds`: the stores subscribe to the worker's feeds on Paseo 0.16 (resubscribing after a worker restart) and poll on 0.15. See [Feeds](#feeds). |
| `client/shared-read.ts` | `sharedRead`: a read the client's modules make together at mount (the Display document on Paseo 0.15, the usage meters, the Pull requests badge) goes out once; a caller joins the read in flight or, for `freshMs`, reuses its answer (one-read-per-key-at-mount, invariant 142). On Paseo 0.16 the feeds' first events are the documents, so Home's order and the search shortcut read none, and each feed is subscribed once: Home's order follows the Display store's feed (`followDisplayDoc`, `client/display-store.ts`). |
| `client/joined-reads.ts` | `joinedRead`, `useJoinedRpc`: reads that start together go as one `follow.reads` call (reads-that-start-together-are-one-call). "now": the first screen's, and an opened workspace's own read, its cards and the reviewer settings; "painted": setup, the release notes and the Pull requests badge, once that screen is drawn. A read alone, on an older host, or without an answer is its own call. |
| `client/home-list.tsx`, `shared/list-entries.ts` | The one virtualised list, used by Home and the sidebar view; `listEntries` builds what it draws, in order. A desktop row's badges and PR chip sit in `ChipRail`, which yields (shrinks, drops the last chip in `railChips`' red-amber-green-grey order, truncates) before the time column moves (invariant `row-chips-never-cover-the-time`, `tests/row-chips.test.ts`). A red chip (Conflict, failed checks) never folds: the rail holds its width (`railHolds`, capped by the room the row leaves, `holdsCss`) and the line gives way first (invariant `a-red-chip-never-folds`, `tests/red-chip-never-folds.test.ts`). A phone row draws the same chips as text in its meta line, badges and the PR in the rail's order, from `metaChips` (`shared/home.ts`); the sidebar view's one-line rows keep the PR alone (invariant `a-phone-row-says-what-the-desktop-row-says`, `tests/phone-row-says-the-rail.test.ts`). A row draws again only when what it shows moved: `Row` compares its search hit by value (`sameHit`), the result pick is one stable callback, and `ChipRail` and the time are memoised on the row's `sig`, so a key in the search redraws only rows whose highlight moved (invariant `typing-never-redraws-unchanged-rows`, `tests/search-rows.test.ts`). |
| `client/home-chrome.tsx` | Omnibox (the field takes each key at once; results follow the typed query through `useDeferredValue`, and Enter reads the typed query's own results with `enterItem`), Display menu (`DisplayMenu`) and its filter line, status strip, provider and memory meters. |
| `client/off-screen-hold.tsx` | The sidebar view while it is off screen: Paseo keeps it mounted under a closed phone drawer or a collapsed sidebar, so `HoldWhileHidden` holds its list in React's `Activity` (hidden) while the host says `visible: false` or, on web, an IntersectionObserver can't see it; the list catches up in one render when it shows. A host that says neither, or a React without `Activity`, draws as before (invariant 949, `tests/off-screen-hold.test.ts`). |
| `client/list-keys.ts`, `shared/list-keys.ts` | The keyboard walk through a list's rows, for Home and the sidebar view. See [Keyboard walk](#keyboard-walk). |
| `client/current-row.tsx`, `shared/current-row.ts` | Where am I (AGENTS.md invariant 355): the current row's foreground bar and once-only pulse (`CurrentMark`), the edge marker with its name while it is scrolled off (`CurrentWaypoint`), and the reveal on a switch that never moves a list being scrolled (`useCurrentRow`, `mayReveal`). `listEntries`' `current` keeps the row drawn through folds, pages and Display's filters. |
| `client/row-menu.tsx`, `client/submenu.tsx`, `client/menu-item.tsx`, `client/row-actions.ts`, `shared/row-menu.ts`, `client/panel-menu.tsx`, `client/rename.tsx` | The row menu: right-click, long-press or the menu key (Shift+F10) on a Home row or search result. See [Row menu](#row-menu). |
| `client/home-view.ts` | Home's derived model: sort choice, priorities, titles for search, limits. |
| `client/home-data.ts` | Paseo's own workspace list, for untracked rows (Quiet) and header buttons; `useHomeModel`, Home's model for every surface that draws it (Home, Catch up, the sidebar view, the sidebar rows' count), built once per store change and shared (`sharedHome`, invariant 141). |
| `client/count-pace.ts` | The sidebar rows' Needs-you number (`useSidebarNeeds`) wakes once per burst: the first change after a quiet moment at once, the rest together 250 ms later, a click's own change never waits (invariant `the-sidebar-count-wakes-once-per-burst`). Home, Catch up and the sidebar view follow every change |
| `client/sidebar-view.tsx`, `client/sidebar-visibility.ts`, `shared/sidebar-hosts.ts` | Home's list as Paseo's sidebar (on hosts that support it), and its registration. With two hosts or more it draws one list over every host: each host's copy registers its fleet entry (`registerSidebarSection`, placed by `assignHostSections`), `client/fleet.ts` merges them into one `HomeSources` and routes every action to the owning copy, a host without a compatible copy adds its workspaces as plain Quiet rows, and rows from hosts other than the main one carry the host's label (AGENTS.md invariants 356, 363, 364). `client/fleet-view.tsx` is the gate: the registry, the last-seen memory and `WithFleet`, through which Home, the Catch up it draws and the sidebar rows' badges read the same merged sources (one host: their own copy's, unchanged), with every action routed to the owning host and the detail pane naming the host (invariants 401-403). On a phone the list ends with room for Paseo's floating controls only where they float over the view: `FrameGuard` reports the window under the view's frame and `phoneEnd` drops the room on Paseo 0.21.2+, which bounds the view above them itself (invariant 413). |
| `client/tab-showing.ts` | Whether a workspace's Follow-up tab is on screen (`useTabShowing`) and whether the side panel's column is (`useColumnShowing`); each reports its own root (web only). Beside the tab the side panel draws the new view's column, which drives the tab's reader (`tabLink`: the tab publishes its row, the panel sends picks); the tab gives the reader its whole width while the column shows (invariant 278). Pure part: `shared/tab-showing.ts`. |
| `client/open-steps.ts` | Runs a picked row's open steps (`rowOpenSteps`, invariant 135): the workspace view's tab alone, or the agent's chat with the view docked in the side panel; `openRowChat` is Open chat's plan wherever it's offered (the view's More, the tab's Open chat). |
| `client/row-badges.tsx`, `shared/row-badges.ts` | Paseo 0.17.1+: Follow-up's badges on Paseo's own sidebar workspace rows (`addWorkspaceRowBadgeItem`). One item, "Follow-up: Done" in the sidebar's Show menu: a green Done where Home shows the workspace as Done, while no agent there has an ask open, read from the live store and the inbox (no poll of its own). It replaces the worker's Done label there; older hosts register nothing and keep the label (invariant 113). |
| `client/panel.tsx` | The workspace view (`WorkspaceView`) and its two panels: this workspace only. In more than one column the cards' measured heights and placement live in `Columns`, so a card that changes height (a question picked or closed) redraws the columns and no other card (invariant `a-card-resize-redraws-no-other-card`, `tests/card-resize.test.ts`). |
| `client/fold.tsx` | The one fold (panel-sections-fold): `useFold` (open or closed per device, per section) and `FoldButton` (the header button with its expanded state), used by every panel section (`Card`'s `fold`, Your questions) and settings' `Disclosure`. Section ids are `PANEL_FOLDS` (`shared/settings-nav.ts`). |
| `client/recovery-actions.ts` | The Recovery block's one primary action per state (`recovery-offers-one-primary-action`): Retry recovery after a failure, Run recovery (or Run queued recovery) otherwise, plus Open recovery agent when an agent exists. |
| `client/large.tsx` | The retired larger view's screen id, redirecting to the workspace and its view tab. |
| `client/item-reply.tsx`, `client/field-handoff.ts` | The one Reply on every Needs-you row and shown card ([needs-you.md](needs-you.md#reply-to-anything)): the link in the row, the field under it, the sender the boxes beside a card use, and a pasted key's move to the row's own field. |
| `client/agent-card.tsx` | The workspace view's agent card: each agent's row, then the Chat section (`RecentSteps`, the peek's `TurnView` rows) and the reply box. |
| `shared/workspace-layout.ts` | The workspace view's tiers from width (`layoutFor`) and its card placement into the shorter column (`placeCards`). |
| `client/hint.tsx` | A section's help behind a ? after its title (`useHint`, `HintIcon`, `HintBubble`). |
| `client/header.tsx` | The stack bar and the header status. |
| `client/stacks.tsx` | Stacks drawn top to base; merged and closed PRs always behind a fold (`foldedPr`, invariant `finished-prs-fold`). |
| `client/section-search.tsx`, `shared/section-search.ts` | Section search in the panel's Pull requests and Activity. See [Section search](#section-search). |
| `client/paged-list.tsx`, `shared/paged.ts`, `shared/history.ts` | Every long list in pages, and a workspace's history bounded on the wire. See [Paged lists](#paged-lists). |
| `client/pr-sheet.tsx`, `client/pr-controls.tsx` | One PR's sheet, with merge and reviewer controls; with `enable_pr_beside` on it draws in the panel below. |
| `client/pr-panel.tsx`, `shared/pr-panel.ts` | The one panel a PR opens in beside what named it, once Display `enable_pr_beside` is on: docked, floating or a sheet. See [A PR beside its context](prs.md#a-pr-beside-its-context). |
| `client/reviewers.tsx` | Settings → Pull requests → Reviewers, and the picker. |
| `client/repo-add.tsx` | The last row of a list that shows only the repositories set differently: a search that adds one (How they ship, Reviewers, Statistics). |
| `client/assistant-asks.ts` | The Assistant's open asks (its status's `asks`) as a record `NeedsYouBlock` draws, for its panel and its chat card. |
| `client/needs-you.tsx` | The workspace's one Needs you block: the asks (question cards, the brief), then the decision rows (Send repairs, Merge, Resume, Retry, Check). |
| `client/question-context.tsx` | A question's own context, `QuestionContextBlock`: its note, links, PR line, task line and More context. `QuestionBody` draws it, and so does the chat's brief card under each decision that is a tracked question (`decisionQuestion`), so a question reads the same in the chat as on the panel (`one-answer-flow-for-every-question`). |
| `client/questions.tsx` | The question dialog and answer form (`QuestionBody`), the one answer flow every question surface draws; its field's role comes from `answerDraft` (`one-answer-flow-for-every-question`). Send, then Put in chat with Copy as an icon on Paseo 0.16 (Copy keeps its label on 0.15). |
| `client/put-in-chat.ts` | Paseo 0.16's composer controls, feature-detected (`hasComposers`, `useChatComposer`); the insert rule is `shared/put-in-chat.ts`. |
| `client/tasks.tsx` | Agent's tasks (tasks-are-the-agent-s): one folded line ("6 open · 2 due · 1 stale"), opened a row per open task saying what moves it (`shared/task-view.ts`), stale and due first with the agent's note, a row opening in place, and the "Send on a schedule…" sheet (the trigger editor). |
| `client/messages.tsx` | The Messages to the agent card: the send queue's strip (who, how many, when and why; Preview, Send now, Open agent while sent) and the open repairs with their PR chip and sheet (per-task Auto-send, the message with its line highlighted). A PR's own agent that has repairs gets a line of its own (`ownerStrips`), and a row per queued repair for its Auto-send switch. Rows come from `shared/task-rows.ts`. |
| `client/spec.tsx` | The spec link chip, row and sheet. The chip sits in the references line (`client/linked.tsx`). |
| `client/linked.tsx`, `shared/linked-display.ts` | Linked items on screen: the references line (Spec and Linked chips), the Linked sheet, the disclosure row, and Home search's index. See [linked-items.md](linked-items.md#ui). |
| `client/brand-icons.ts` | Monochrome brand marks (Simple Icons, CC0) for linked items, passed to the host `Icon` as inline SVG. |
| `client/follow-up-icon.ts` | `FOLLOW_UP_ICON`, Follow-up's own mark (a cursive l) as a `currentColor` glyph: the sidebar row, header button, panel tab, Settings, the open command and the larger view's empty state (`follow-up-has-one-mark`). |
| `client/about.tsx` | Summary at the top of Home's detail pane and the panel. |
| `client/inbox.tsx`, `client/inbox-store.ts`, `client/done-windows.ts` | Needs-you rows, the undo bar and inbox commands, plus the shared inbox poll and Done's per-agent Undo windows (the pill says Done while one is open). |
| `client/brief.tsx` | The brief card in agent timelines. |
| `client/question-draft.ts`, `shared/question-draft.ts` | The one store of answers in progress (invariant 205): the pick, the words and the open note per question (or per brief-only decision), read by every surface that draws the question, kept in memory and this device's localStorage, cleared on Send. |
| `client/pill.tsx` | The composer pill. |
| `client/visible-agents.ts` | The agent composers on screen, from one pill item (Paseo 0.20+), so the pill registers only for those. |
| `client/chat.tsx` | Compact rows for Follow-up's tool calls, batch cards and Done cards in chats (recognised by `shared/chat.ts`). |
| `client/live.tsx`, `client/workspace-data.ts`, `shared/list.ts` | The shared workspace poll (diffed `follow.list`, list forms only) and the per-workspace full read (`follow.get`). Opening a workspace reads it once: the check it asks for (`follow.refresh`) reaches the view as a list change (one re-read) or as read stamps over the copy it holds (`newerReadStamps`), and new reviewer lists redraw that copy, never a read (invariant `opening-reads-the-workspace-once`, `tests/panel-open-reads.test.ts`). |
| `client/visibility.ts` | Foreground detection; hidden means no polling. |
| `client/display.tsx`, `client/button-visibility.ts` | Settings → Display, and button visibility (unknown is not off). `button-visibility.test.mjs` covers the lifecycle. |
| `client/display-settings.ts` | `useDisplaySettings`: Display for a page of its switches; a save Paseo refused is said in a toast. |
| `client/display-store.ts` | The Display store: the host's Display values as this client last read them (`displayValues`, `subscribeDisplay`, `useCardsOn` and the other live reads) and the Display document's followers. `contributeDisplay` (`client/display.tsx`) feeds it; it imports no screen, so anything can read it (invariant 357). |
| `client/settings.tsx`, `client/settings-shell.tsx`, `client/settings-screens.ts` | The settings screens (one per category on Paseo 0.16, one with Follow-up's own tabs on 0.15) and their collapsible sections. |
| `client/kept-device.ts` | The device settings document `follow-up-words` on Paseo's phone app: the words of a review nobody has yet (invariant 1465.7), through `client/kept.ts`, one save at a time |
| `client/device-document.ts` | A settings document that stays on this device, where the phone app keeps things: how one is defined and read; used by `client/kept-device.ts`, `client/last-known-device.ts` and `client/view-store.ts`. What phones already hold is written out in `tests/device-documents.test.ts` |
| `shared/page-storage.ts` | The page's own storage and the tab's, or null where there is none or the browser shuts it off |
| `client/review-words.ts` | What this page knows of a review's words that the worker may not, in memory and on the device (invariants 1465.3 and 1465.7) |
| `client/view-store.ts` | The device settings document `follow-up-view` (Paseo 0.16): view state per device, seeded once from localStorage; `<ViewSync />` mounts it on each surface ([settings.md](settings.md#where-settings-live)). |
| `client/agents-page.tsx` | Settings → Agents: what Follow-up does by itself (which workspaces, fixes, Keep tasks moving and its parts, approvals, questions, the fold with Wait). |
| `client/agents.tsx` | Settings → Agents: the shared job rows, with what only Settings has under each model. |
| `client/job-rows.tsx` | The job rows Settings → Agents and setup's step share (`JobRows`, `RolePickers`). |
| `client/shipping.tsx` | Settings → Pull requests → How they ship. |
| `client/review-mode.tsx` | Per-repository review mode: the Settings Review row (its menu uses `MenuItemContent`), the Needs-you reviewers row's "Let the agent merge in <repo>" link, and the Undo toast both share. See [docs/prs.md](prs.md#review-mode). |
| `client/onboarding.tsx` | Getting started: the steps and their moves. |
| `client/onboarding-read.ts` | `useOnboarding`: the one read of setup's state (once per installed version), shared by setup, Home and the job rows (the install kind). |
| `client/setup-gate.tsx`, `client/setup-dialog.tsx`, `client/setup-ui.ts` | Setup's popup (`setup-is-one-popup`): `SetupGate` on the first surface to mount, Home's `FinishSetupLine`, the dialog/sheet frame with the welcome and done pages, and the session store. |
| `client/updates.tsx` | Settings → General's Updates sections, Home's update notice, setup's Updates step ([updates.md](updates.md)). |
| `client/install-scope.ts` | Reads kept for the session (`INSTALL_SCOPED_KEYS`: release notes, onboarding) refetch when the client hears a new installed version: a reply that carries it, or the home feed's `version` (invariant 198). |
| `client/release-notes.tsx` | What's new and the notes list. Home's version marker is `VersionMark` in `client/updates.tsx`. |
| `client/image-viewer.tsx` | The image viewer a notes screenshot or an attached image opens in (Paseo's SDK has none for plugins), in a `FullWindow`: dimmed, fitted to the window, never past the image's CSS width; closes on a click, Esc or the X. Its sizing is `fitImage` in `shared/image-fit.ts`. With `draw` (the PR pane's description images, `ImageCommentsContext`) it is also where a box is drawn to comment on: a crosshair, drag or B and the arrows, the caller's composer beside the box or docked on a phone, and a click on the image no longer closes it (invariant 386, [prs](prs.md)). |
| `client/zoomable.tsx` | `Zoomable`: the layer every opened image zooms in on a phone, two fingers to zoom and one to move, iOS's own zoom or the touches on Android (`shared/image-zoom.ts`; `an-opened-image-zooms`, invariant 1405.2). |
| `client/full-window.tsx` | `FullWindow`: every layer meant to cover the whole window (the image viewers, New's desktop dialog) opens in a Modal at the top of the page, never `position: fixed` inside its opener (`a-full-window-layer-covers-the-window`, AGENTS.md invariant 145). What a layer puts at the top starts below the status bar or notch, `useTopInset` in `client/kit.tsx` (`a-full-window-layer-clears-the-status-bar`, invariant 1405). |
| `client/layer.tsx` | `Layer`: the one react-native Modal in the client. While one is open it lets a focus move to anything outside every Follow-up layer go, so react-native-web's focus trap never fights a Paseo overlay's (the plugin approval sheet); `useHostOverlayClear` keeps setup and What's new from opening, or staying, over a host overlay (`our-layers-never-fight-the-host`, AGENTS.md invariant 431). |
| `client/modal.tsx` | `Modal`: Paseo's dialog, for every dialog of Follow-up's. A pull request open over one is asked for its Esc first (invariant 462.2). |
| `shared/notes-scrollbar.ts` | The notes' scrollbar style: always visible while they overflow (macOS hides overlay scrollbars otherwise), scoped to the notes' scroll container. |
| `client/docked-pane.tsx`, `client/dock.ts` | `DockedPane`: a scrolling pane with a bar docked under it (Home's detail pane, the Assistant's pane, setup, Catch up's card). On a phone, while a field in the pane has focus or the keyboard is up, the dock drops its extras (`dockYields`), the pane stops above a keyboard that overlays the page (`keyboardOverlap`), and the focused field's primary form, the field with its Send marked `PRIMARY_FORM`, scrolls into view (`revealFocused`), again when the keyboard or the dock changes size. Native scrolls the focused input clear of the keyboard with room for its Send. Invariant `a-focused-field-and-its-send-stay-in-view`, `tests/dock-in-view.test.ts`. The dock is at most a share of the pane (`dockMaxHeight`: 60 %, 85 % while its own field has focus) and scrolls on its own when taller, so a question docked under its card (`CardScreen`, a card opened from a question on a phone) reaches its last option and Send; no dock caps its own height (invariant `a-docked-half-scrolls-on-its-own`, `tests/dock-scrolls.test.ts`, `--only split-scroll`). |
| `client/field.tsx`, `client/keyboard.tsx` | The phone keyboard never covers the field you type in (invariant `the-keyboard-never-covers-a-field`). Paseo moves its own composer and positions fields in its sheets, but its app draws edge to edge, so a plugin's screens and panels get no room from the keyboard on iOS or Android. `Field` is the one text field (the SDK's `TextInput`, so sheets still position it) and reports focus to the nearest `KeyboardRoom`. Every surface (Home and the Assistant, the workspace view in the panel and its tab, every settings screen) and `DockedPane` is a `KeyboardRoom`: it reads the keyboard once for the whole client (`useKeyboard`: native `endCoordinates.screenY`, web the visual viewport), pads its bottom by what the keyboard covers of it (`roomOverlap`, so a host that already moved it leaves nothing), then brings the focused field into view: on the web `revealFocused`, on native `revealPlan` (`client/dock.ts`) scrolls the field's `ScrollView` (this file's, which knows its offset; a docked pane keeps room for Send) and lifts the room by what scrolling can't cover. Guarded by `tests/keyboard-field.test.ts`. |
| `client/field.tsx`, `shared/placeholder-fit.ts` | A placeholder never wraps (invariant 153, `a-placeholder-never-wraps`). Android draws a one-line field's hint as wrapping text, and the web clips it mid-word, so `Field` measures its text room on layout and shows the longest of its wordings that fits the drawn font (`fitPlaceholder`: a conservative Roboto estimate times the system font scale on a phone, canvas `measureText` on the web), else the shortest cut after a whole word with "…" (never inside a word), else none. `placeholder` takes one string or wordings longest first (`QueryField` passes them through; Home's are `searchPlaceholder`). The field is named by its full wording whatever the width shows; on a phone it shows its shortest wording until its width is known. Multi-line fields are left alone. Guarded by `tests/placeholder-fit.test.ts`. |
| `client/split.tsx`, `shared/split.ts`, `client/pane-allowlist.ts` | `ResizableSplit`: a pane beside a flexible side with a draggable divider (11 px hit area, col-resize cursor, hover and drag highlight, a grip), keyboard moves (arrows 2 %, Shift 10 %, Home and End to the ends, Enter or double-click resets) and a separator role; the width updates locally per frame and commits once on release. `shared/split.ts` holds its clamping. Home's list and right pane use it, saving `home_detail_fraction`. Phones keep their stacked layout. Layouts allowed to stay fixed are in `client/pane-allowlist.ts` with a reason (invariant `side-panes-are-resizable`, `tests/side-panes.test.ts`). Every column draws inside itself even when the split is narrower than both minimums (about 230 px for the pane in an 860 window): the kit's `Button` is at most its container's width and shrinks with an ellipsis in a tight row (invariant `a-split-pane-fits-its-column`, `tests/split-pane-fits.test.ts`, `--only pane-width`). Before its first measure the side pane is its share as a percentage (`firstWidth`), so the first frame never jumps (invariant 874.2). |
| `client/search-key.ts`, `shared/search-key.ts` | Search from anywhere: one capture-phase `keydown` listener (web and desktop) that opens Home with the cursor in its search, or only moves the cursor when Home is on screen; the key (⌘⇧K / Ctrl+Shift+K by default) is the Display field `search_shortcut`, read at start and from the Display feed. `shared/search-key.ts` holds the presets, the exact-modifier matcher, the labels each platform prints and `PASEO_BOUND`, Paseo's own combos, which no preset may take. The ⌘K "Follow-up: Search" row and Home's search chip name the key (`createSearchKey`). Where the caret lands is `client/search-focus.ts` and `shared/search-focus.ts`: one owner holds a search request until the developer acts (the request's own key, repeating or with a modifier pressed alone, is not an act; characters typed before the caret lands become the query) and gives it to the Home search on screen (AGENTS.md invariant 116, `every-search-request-lands-in-the-visible-search`). With Follow-up's sidebar view on screen the key's first stop is its filter (`createFilterStep`, `useFilterStepField`); a second press goes on to Home's search with the filter's text (AGENTS.md invariant 190, `the-search-key-tries-the-sidebar-filter-first`). Dispatch from anywhere (`new_shortcut`, `createNewKey`) is matched by the same listener ([dispatch.md](dispatch.md#the-dialog)). |
| `client/anywhere-actions.ts`, `client/key-badge.tsx` | Paseo 0.20+ (`addAction` and `addKeybinding` on the client): Search and New from anywhere are Paseo actions instead of the listener (AGENTS.md invariant 33, `keys-are-paseo-actions-on-0-20`). `installAnywhereActions` registers each with its ⌘K row and a keybinding whose default is the Display pick; the developer changes the key in Paseo's Settings → Shortcuts. `useKeyBadge` draws Paseo's `<Shortcut>` badge wherever Follow-up names the key, and is null on older Paseo, where the labels stay. |
| `client/scroll-allowlist.ts` | The React Native ScrollView/FlatList imports allowed to stay native, each with why it never renders inside a host sheet or popover; every other scroll view is the kit's (invariant `sheet-content-scrolls-with-the-sheet`, `tests/sheet-scroll.test.ts`). |
| `client/kit.tsx`, `client/motion.tsx`, `shared/motion.ts`, `client/theme.ts`, `client/keys.ts` | The type scale, motion (and the first-render reduced-motion read), theme helpers and query keys. |
| `client/rich-text.tsx`, `shared/links.ts`, `shared/markdown.ts` | The one renderer for agent-written text, the linkifier behind it, and its Markdown parser. |
| `client/text-image.tsx` | An image in agent text ([Images in agent text](#images-in-agent-text)): `TextImage` (a thumbnail, or the chip) and `ImageChip`; inside `PrImagesContext` (the PR pane) an image draws from the daemon's data URL, fitted to the column (`fitSize`, invariant 443). |
| `client/text.tsx`, `client/text-rules.ts` | Follow-up's own `Text` and `Pressable`: text is selectable on web and desktop, except a control's label (a Pressable with a button, link, tab or option role). Surfaces never import react-native's. |
| `client/toasts.tsx`, `client/toast-store.ts`, `client/pending-answers.ts` | The toast host, `runAction` for quick actions, and answers kept until the server has them. |

## Row menu

Right-click a Home row or search result (or long-press it on a phone, or press the menu key or Shift+F10 on a focused
row) for quick moves without opening it. `rowMenu()` in `shared/row-menu.ts` lists only what applies to that row:

An item with choices of its own (Later, a section's Sort) opens them as a submenu beside the menu, and so do the Display
menu's rows (`submenus-open-beside-their-item`). `useSubmenu` (`client/submenu.tsx`) is the one submenu, since the plugin
API has none, with Paseo's own menus' timings and overlap (`shared/submenu.ts`): it opens 90 ms after the pointer rests
on the item, or at once on a click, and closes 260 ms after the pointer leaves. A pointer inside the triangle toward it
changes nothing on the items it crosses. It flips left without room on the right. Right or Enter opens it on its first
choice, Left or Esc closes only it, the arrows, Home, End and typed letters move in it. On touch, and in a window with
no room on either side, the choices open in place on a tap or click, so it never covers its own item.

1. Triage: Later (the same four choices as the detail pane and the pill, `LATER_CHOICES`), Bring back now on a
   snoozed row (`inbox_act` `unsnooze`; the detail pane offers it too), then Sign off. Later and Sign off show the
   Undo bar. A workspace-only Needs-you row gets the workspace's own Later and Bring back now instead (no Sign off).
2. Answer Q<n> for up to two open questions.
3. Resume follow-up, Send N repairs and Retry repairs, each shown only when it applies.
4. Open chat, and Ask the Assistant about this (it pre-fills the omnibox and doesn't send).
5. Copy workspace name, Copy workspace ID (on every row with a workspace, tracked or not; invariant 194), Copy
   branch name, Rename title with AI…, Rewrite summary, Make <agent> the main agent, Stop
   following… (which asks first), and Archive workspace….
6. Report a bug…: the Report sheet, already about that workspace (invariant 154,
   [report-issue.md](report-issue.md#about-a-workspace)). Last, in its own section, on every row with a workspace,
   so the panel's ⋯ has it too.

Archive workspace… is on any row whose workspace Paseo lists (tracked or not) when the host's Paseo API has
`workspaces.archive`; a row Follow-up calls ready to archive (Home's "N to archive") leads with it, first in triage,
instead. It sends Paseo's own archive request (`archive_workspace_request`, what Paseo's Archive sends), so it does
what Paseo's archive does: every agent in the workspace is archived (a running one stops), its terminals close, it
leaves the list (and shows under Archived in search), and for a worktree Paseo created Paseo runs the teardown and
deletes the folder with `git worktree remove --force`, so uncommitted changes there are lost; the branch and its
commits stay and Paseo can restore it, without the files that were only in that folder (`archive-questions-name-what-is-lost`,
1148.7). The confirm step says so for this workspace (`archiveConfirm`), from what
Paseo's workspace list already streams (`ArchiveFacts`: kind, `isPaseoOwnedWorktree`, `isDirty`, `diffStat`,
`aheadOfOrigin`, a running status), never a new git read. Paseo's list streams `isDirty` only once something read the
worktree's status, so while it's unknown (and no diff) the line says uncommitted changes, if any, are lost; it says
the folder is clean only when Paseo says so. The workspace leaves every Follow-up list on the click
(`an-archive-hides-the-row-at-once`, invariant 1139): the confirm puts `<workspaceId>/archive` in
`client/pending-removals.ts` before Paseo's request, and Home's one model (Home, the sidebar view, Catch up, every
count) reads its inputs through `withoutArchiving` (`shared/optimistic-removals.ts`). An Undo from Paseo's own app
cancels the archive: the row is back and the toast says so. A refusal brings the row back with the error toast and
Paseo's reason. Paseo's own Archive hides the row the same way: Paseo drops it from its client state on the click, and
the list (`watchHost` in `client/home-data.ts`, which reads every change of that state, not only the first) hides a
workspace that leaves it and shows it again when it comes back (Undo, a refusal); Paseo's descriptor saying
`archivingAt` does the same for an archive started anywhere else (an agent, another client). The entry settles once
Paseo confirmed and every copy the model's sources hold dropped the workspace, its inbox rows included
(`settledArchives`), at most `CONFIRMED_KEEP_MS` after the confirm; only sources that had it settle it
(`ownedArchives`). The removal store lives on the page, shared by every host's copy of Follow-up, so the fleet's
merged lists hide an archive any host saw start. Agents archive with Paseo's own `archive_workspace` tool (the `ROW_ACTIONS` exemption). Follow-up never
archives by itself (invariants 6 and 87, `tests/archive-on-click.test.ts`).

The row menu's other moves on a workspace draw on the click too (`a-click-draws-in-its-frame`, invariant 1143): Mark
important / Not important, Later and Bring back, Make main agent, Resume Follow-up, Stop following, Pin / Unpin, and
the panel header's Auto-send switch and the rename dialog. Each passes `runAction` an `optimistic` patch
(`client/pending-patches.ts` `patchNow`): the fields the server will write, drawn before the request through
`withPendingPatches` (`shared/optimistic-patches.ts`) by the live store, `useWorkspace` and, for Pin and the name,
Paseo's row in `createPaseoWorkspaces`. A reply confirms it until the server's copy shows it (`settledPatches`, at
most `CONFIRMED_KEEP_MS`); a refusal drops it and the toast says why. Stop following also takes Follow-up's flags off
its agents' rows in the inbox store (`withoutEndedFacts`, invariant 1142) until the worker's rows drop them. The store is the page's, shared by every
host's copy; only an inbox that had the agents' rows ends a Stop following (`heldFollows`).

The same menu opens from the workspace panel header's More button (`client/panel-menu.tsx`, the workspace's own
`ws:<id>` row) and from the rows of Follow-up's sidebar view (`client/sidebar-view.tsx`), so there is one menu
everywhere. Rename title with AI… opens the rename dialog (`client/rename.tsx`, [ai-roles](ai-roles.md#rename-title-with-ai)).
The sidebar view's top row is "Filter workspaces" and Home's Display menu as an icon (invariant 8 on phones: a 44px field
and a 44px icon, nothing else). On desktop web the filter's chip names the search key, its first stop (invariant 190). While the filter holds a query the list is Home's search results for it (`useListFilter`,
`FilterField` in `client/home-chrome.tsx`, `homeSearchResults`): one flat list with no group headers, a title match
first, then linked items, branch and PR, then the second line and the rest, archived hits last, the Assistant row on
top only when the query is about it (the first stop of the arrows); the arrows step through the results and Enter opens
the active one. The line under the results says "Searching all workspaces" ("past your filters" while a Display filter
is on; `searchFooter` in `shared/search.ts`). It never says "Search" or takes a shortcut, because Paseo's own sidebar
Search opens the Command Center (⌘K). The Display menu (`DisplayMenu`, the same one as Home's, Paseo's Settings2 icon
and menu shape) holds its rows in three plain sections (`DISPLAY_SECTIONS`, invariant 414): **Which workspaces**: the
Project, Host (two hosts or more) and Labels (once there are any) filters ([needs-you.md](needs-you.md#filters)), Active
and Background (Hidden or Shown); **Arrange**: Group by (Status, Project, None) and Sort by; **Each row**: Title
(title or branch name) and Details (branch, project, pull request, labels, last activity, its value naming what is on,
`detailsValue`; each draws in every layout, wide Home rows put branch, project and labels on a line under the row,
invariant `show-means-shown`; labels only on a workspace's own row, see [Workspace labels](#workspace-labels)). It is one Display field, `home_view` (`shared/home-arrange.ts`), shared with Home; a
filter on puts a neutral dot on the icon and one "Project: acme/app · 2 need you elsewhere · Clear" line above the list. Paseo's pins (`pinnedAt`) are the Pinned section on top, the Assistant
first; a host without pins draws none (invariant `sidebar-view-is-paseo-s-sidebar-plus-follow-up-s-line`). Under the
filter bar, above Pinned, one wrapping row of status badges ("12 Needs you", "4 Working"; `StatusBadges` in
`client/home-chrome.tsx`) counts each status group the list holds, in its order, zero counts left out. A tap is the
same one-group filter Home's strip sets (HomeList's `filter`), its badge then shows an × and a second tap clears it.
The counts are `arrangedCounts` (`shared/home-arrange.ts`): Display's filters applied, pinned rows counted in their
group, raised issues in Needs you, so each equals the rows its tap lists (`ArrangedHome.byGroup`, which the filter
lists from too); Home's strip reads the same counts (`tests/status-badges.test.ts`). Home's strip also makes
"N to archive" a filter (`HomeFilter` "archivable"): the rows ready to archive from the same `byGroup`, under a
"Ready to archive" header that folds under its own key (`ARCHIVABLE_FOLD`), never Quiet's. The header carries
Archive N (`client/archive-all.tsx`, also on a phone): one confirm under the header, then `follow.archive-finished`
([workspaces.md](workspaces.md#finished-workspaces)). Rows there read "Finished"; other Quiet rows say why they stay. Its Sort
page ends with one footer line,
`rankFooter` in `shared/ranker.ts`: when the ranking last ran ("Ranked 1h ago"), "Not ranked yet", "Ranking now" before
the first run, or a failed run's short reason. It never shows a run's cost (agents read it from `rank_status`).
In the sidebar view there is no omnibox, so Ask the Assistant is left out (not shown disabled), and Open and Answer
open the agent's chat.
The sidebar view pins Home's Assistant row under the filter, from the same state (`listOverseerRow`,
`shared/overseer.ts`; invariant `every-home-list-pins-the-overseer`). It stacks like the sidebar's other rows: "Assistant"
on the first line, its state line under it on up to two lines, the amber or red edge kept, no chevron on touch
(`HomeList` `stackOverseer`). Selecting it opens the Assistant's chat while it's idle, working or asking; Start and a
failed restart open Follow-up Home with the Assistant selected (`openScreen` with `item: "overseer"` and an `at` token,
which an already-open Home also follows), where those controls live. "Filter workspaces" keeps the row only when the
query is in "Assistant" or its line, and marks the match the way rows mark theirs.

### Keyboard walk

On desktop and web, Home and the sidebar view walk their rows with the same keys, through one hook (`useListKeys`,
`client/list-keys.ts`, called once in `HomeList`; invariant `one-keyboard-walk-for-every-list`). ↑/↓ and j/k step one
row, Home/End jump to the first or last, Enter (or O, Catch up's letter) opens. The order is the list as drawn: the Assistant,
then every row of an open group (a collapsed group and a closed Quiet fold are skipped; a filter walks only the
matches). The focus moves with the keys, so the row shows the keyboard focus ring (`focusRing`, `client/kit.tsx`;
never after a click) and the browser keeps it in view. On Home the selection follows the keys and the detail pane
with it. Double-clicking a workspace row (including a search result) opens its chat through the same callback as Enter
(`client/row-open.ts`); nested buttons and menus keep their own actions, and touch taps still select. Enter opens the selected workspace's chat (Open full, whose button shows a quiet ↵), however it was
selected: a focused row opens itself, and with nothing focused the selection opens (`enterTarget`, invariant
`the-selected-workspace-opens-with-enter`). In Home's search the first Enter shows the active result in the pane and
Enter again on that result opens it; Esc clears the search, a second Esc leaves it, and Enter then opens the selection
(`searchEnter`). S (or the keyboard button beside settings) shows Home's keys, read from `HOME_KEYS`
(`shared/home-keys.ts`) in Catch up's sheet (`KeysSheet`). In the sidebar view only the focus moves and Enter opens the chat,
since each open loads a chat and moves the main pane. If opening leaves focus nowhere, it goes back to the row so ↓ ↓
Enter keeps walking; if Paseo puts it in the composer, it stays there. The open chat's row wears Paseo's own
selected-item fill (`sidebarSelected`, `client/theme.ts`: Paseo's `surfaceSidebarSelected`, which the plugin theme
doesn't carry), so it reads like a selected native item in both themes. The keys count only while
focus is inside the surface (Home also takes them with nothing focused, but only while it's on screen: a Home kept
mounted behind another tab or chat leaves them to what's in front, `surfaceVisible`) and never while typing, except the arrows in
the sidebar's filter and Home's empty search, which step into the list. Modified keys stay Paseo's: ⌘[ ⌘] and ⌘1…9
(Ctrl, or Alt on the web) walk Paseo's own sidebar, which a plugin view can't feed. Escape and Space are left to Paseo
too. Phones have no hardware-key walk.

Rules:

- **Rows only.** The DOM `contextmenu` listener sits on each row's own node, so the browser's menu stays everywhere
  else. `tests/row-menu.test.ts` fails on a `contextmenu` listener anywhere else.
- **Every list has it** (`every-list-row-has-the-row-menu`). `menu` is required on `HomeList` (and the opener on
  its rows), so a new list surface can't ship without it and fall back to the platform's Copy/Paste menu. The test
  checks every `<HomeList>` in `client/` passes the shared `useRowMenu`.
- **Parity.** Each action is a `ROW_ACTIONS` entry that names its agent tool, or why it needs none (open, copy,
  pre-fill). Every pick goes through `runAction` and the RPC its usual button calls. Both are tested.
- **One item layout** (`menu-glyphs-center-on-their-item`). Every menu item, here and in the Display menu, renders
  `MenuItemContent` from `client/menu-item.tsx`: the leading glyph's slot is centred on the item (a check beside a
  two-line option, not at its top) and the glyph grows on touch with the text. `tests/menu-glyph.test.ts` fails on a
  menu item that builds its own glyph slot.
- **Layout.** On desktop it's a popover at the pointer, clamped inside the viewport (`placeMenu`). On a phone it's a
  sheet. It has `role=menu`, arrow keys and Home/End to move, Right and Left to open and close Later, Enter to pick,
  and Escape to close. Focus returns to the row.
- **Not here yet.** There's no archive or merge (those stay deliberate), and no manual priority, because
  `set_priorities` only takes ranker scores. The workspace panel's navigator and the sidebar view don't have the menu
  yet.

## The workspace view

One `WorkspaceView` (`client/panel.tsx`, invariant 135 `one-workspace-view`) draws a workspace in three places: Home's
detail pane (`place` "home"), the right side panel (`follow-up`, "panel") and a main-area tab (`follow-up-view`,
"tab"). Its layout comes from its own width only (`layoutFor`, `shared/workspace-layout.ts`):

| Width | Layout | The Chat section |
| --- | --- | --- |
| under 560 | one column, dense: the head's moves are icon buttons | 5 |
| 560 to 759 | one column, labelled buttons | 6 |
| 760 to 1399 | two columns, the left at 55%: Needs you's while it has items, else the agent's | 8 |
| 1400 and up | three columns, the left one Needs you's or the agent's as in two | 10 |

### On a wide screen

The new view's reader (`client/view-r.tsx`) uses a large monitor's width in columns, never in longer lines (invariant
301, `wide-screens-use-their-width`; the numbers live in `shared/question-layout.ts`):

| Reader content width | A question | A card | Other pages |
| --- | --- | --- | --- |
| under 1100 (a 1440 window) | stacked, or the newspaper (a lead, then the rest beside the answers) | full width | up to 760 |
| 1100 to 1299 (a 2000 window) | its text at 680, the answers at 440-480 beside it, the note unfolded | up to 1100, the reply box beside it | up to 760 |
| 1300 and up (2560 and wider) | as above, plus its context in a third column (note, links, PR, More context's ask open) | as above | up to 760 |

The index beside the reader is 380 px from a 1600 px view (`indexDefaultFraction`).

### A card that can't be drawn

Each card and sheet in the view draws inside `CardBoundary` (`client/card-boundary.tsx`). When one throws while it
renders (data the client wasn't built for, a bug in that card), it becomes one line, "This card couldn't be shown",
with the error, and the rest of the view keeps working; new data for the workspace tries it again (invariant 189).

The new view goes further (invariant 266, `one-row-never-blanks-the-view`): each index row, section, the dock and the
side panel's lists drop alone when they throw, the index builds its parts one at a time, and the reader shows one
line with Back. Every part a boundary leaves out is also reported to the daemon, fire and forget
(`client/drop-report.ts`, `follow.client-drop`, at most 20 a run), since a phone's console never reaches the host:
`client-drops.jsonl` keeps the part, its section, the error, its first stack lines, the version and the platform.
Briefs are read through `wholeBrief` (`shared/brief.ts`), so a brief missing a list draws it as empty.

In the index, Needs-you rows that would read the same say which is which (invariant 293, `alike-rows-say-which`):
another plugin's row always carries its detail as its second line, and so does any row whose title another row shares
(`needSubs`, `shared/view-r.ts`).

### Opening it: drawn at once, detail fills in place

The view never waits on `follow.get` to draw (invariant 180, `the-view-draws-before-its-read`). `useWorkspace`
(`client/workspace-data.ts`) returns `shown`: the full read when it has one (the last one stays `DETAIL_KEEP_MS`, 30
minutes, after the view closes, so reopening draws it and reads again in the background), else the list copy as a full
workspace (`provisionalWorkspace`, `shared/list.ts`), with `partial` true. `WorkspaceView` puts `partial` in the
`DetailPending` context, and the few spots that show a field the list leaves out read it and draw `SkeletonText`
rows of the text's own height (a due or stale task's note, an opened task's note, the next message's text in the
Messages card and its preview); the PR and question sheets open once the read lands. With no copy at all
(the app just started), `PanelSkeleton` draws the view's shape in rows: the header, the agent card, the PR card.

The head spans every column; nothing is centred in a max-width box. In one column the order is Shipped, Needs you, the
agent card, Messages to the agent, Your questions, what agents show (cards; [cards](cards.md#in-the-view)), the shipped history, Pull requests, Agent's tasks, Activity, then
Spec, agent and recovery. In more columns the left column (the wide one in two) holds Shipped, the agent card, Messages
and the history; Needs you, Your questions, Pull requests and Agent's tasks take the next. While anything waits on the
developer, Needs you takes the left column under Shipped instead and the agent card, Messages and the history move to
the next, so the decision reads first as it does in one column. Activity and Spec go to the shorter column
(`placeCards`, with 32 px of hysteresis so a card never flips back and forth).

- **The agent card** (`client/agent-card.tsx`): one header line, then the Chat section and the reply box. The header
  is the selected agent's row (who and their state on the left, the work it stated leading when it stated one), with
  Chat's controls at its right end: the ? hint (its words open under it), the fold ("Chat · live", "Chat · saved
  chat", "Chat · couldn't refresh" or just "Chat", with its chevron; one button, named "Chat, <caption>"; it folds the
  body and the reply box, the rows stay), and Open chat.
  With several agents (the main agent and contributors) every agent keeps its row, so each one's state shows at a
  glance; a row selects its agent (Cmd/Ctrl opens its chat), and the controls move to the selected row. When no agent
  has a row yet, a plain "Chat" line carries them. Below the header, the peek's `TurnView` rows for the selected agent,
  then the reply box. The Chat section reads
  live while shown and an unloaded agent's saved transcript otherwise (`follow.agent-turn`), never waking it
  (invariant 1). "live" shows only while the agent works. See [the Chat section](#chat-section) for its body and
  [The reply draft](#the-reply-draft) for the box; typing `/` at the start of
  the box lists the agent's commands ([Slash commands](#slash-commands)).
- **Per place** only two things differ: the head's own controls and the reply box. Home's head carries Back, Open
  (per `open_workspace_on`), Sign off, Sign off & next and Later; the side panel's "Open in a tab"; the tab's "Open
  chat". The side panel never draws the reply box (the chat is beside it) and never marks the agent's timeline as on
  screen; Home's pane and the tab mark it while the Chat section shows, so its status-line peek stays shut. On a phone
  Home's moves and reply box sit in the bottom dock.
- **Permissions** an agent waits on sit at the top of Needs you with Allow and Deny.
- **What agents show** (`client/shown-cards.tsx`): a card an open question points at sits right under Needs you in
  every layout; the others follow Your questions in one column and take their own slots in the pool with more.
- **Amber is Needs you's alone**: stale tasks and Your questions' unread chip are neutral.

## The new workspace view (beta)

Settings → Display → **New workspace overview** (Display `enable_workspace_view_beta`, default off;
invariant 220) draws the workspace view as an index and a reader (`client/view-r.tsx`). Off, `WorkspaceView` draws as
above, unchanged. Neither key the 2.7 betas stored (`enable_new_workspace_view`, `use_previous_workspace_view`) is
read, so an update starts with it off whatever it stored. On, `WorkspaceViewBody` returns `ViewR` with its own one-row header (`client/view-r-header.tsx`:
⌂ Home, the title, the status, the stack bar, Checked and ↻, Auto-send, ⋯ with Settings and the version), and keeps the
same sheets and actions.

- **The Overview** (invariant 343, `Board` in `client/view-r.tsx`, the layout in `shared/overview-board.ts`): where
  the view opens, and the index's first row. A band (the goal, Now, the spec and resources as one line of chips, a held
  fix), then tiles: Needs you as one card (a numbered step per ask, one ask open and answerable in place, Previous and
  Next) with the main agent's latest turn under it, Pull requests (invariant 295's rows), Tasks, Agents, Resources,
  Activity (the log Follow-up keeps, `activityPage`) and Cards, and from four columns the newest card whole.
  `boardLayout` picks the columns from the reader's width (1 under 1000 px, 2 under 1560, 3 under 2200, then 4; always
  1 on a phone and in the side panel) and puts each tile in the shortest column. On a desktop the columns reach the
  fold: tiles grow, lists show the rows that fit (`useFitRows`), the chat's steps grow (`RecentSteps` `height`). The
  index marks the card's ask and, on the Overview, moves the card when an ask's row is pressed. Every PR count in the
  view is `prTally` ("14 open, 3 merged"). On a phone and in the side panel the same board sits under the dock.
- **The index** (on the right of the reader, from 760; invariant 269): a divider the developer drags (← → on it, Enter
  or a double-click resets), its share kept per device (default the old column, 272-320 px by the view's width; never under 240 px). One line
  per thing in the workspace, in one fixed order on every surface (`indexSections`, `shared/view-r.ts`, invariant 272):
  Needs you, the goal, Resources, Cards, then the machinery, Agents, Pull requests and Tasks, which start folded
  (`MACHINERY`, `startsOpen`). Nothing sorts them; there is one good default.
  Every section header folds it (click or Enter), remembered per device (`useFold("view-r.<section>")`); folded, it
  keeps its count and most urgent state in words (`sectionSummary`: "1 to fix", "a question waits", "1 working · 8
  subagents"). Only what isn't settled shows (invariant 271): open PRs, open tasks, unsettled agents and subagents,
  live links; counts are those. A section shows at most 5 rows, then "Show all N" (N: everything, settled included),
  which opens the whole list in the reader (`capRows`, `unsettledRows`; the selected row stays in view).
- **Resources** (invariant 273, `resourceRows`): one section for what the work turns on. Pinned rows, as many as there
  are, each with its kind's icon: a spec an agent or the developer set (first), then what an agent pinned with
  `link_item` or the developer pinned or added, in the order they came. What Follow-up only found (links seen in the
  work, artifacts published, a detected spec) sits behind one "N more found" row (`foundWords`), outside the cap and
  the count; a detected spec is a row only while nothing is pinned. A row's press opens the resource itself (its link;
  one without a link opens its page). One … at the row's end holds the rest, Details, Copy link and Pin or Unpin
  (`resourceMenu`, the row menu's popover or sheet, `ROW_ACTIONS` `resource_*`): on a desktop it shows on the row's
  hover or focus (invariant 287), on a phone always; right-click and long-press open the same menu. Details is the
  resource's page in the reader: who pinned it
  and why, Open, and Pin or Unpin (`usePinResource`, `client/linked.tsx`: Pin is the Linked sheet's Add, the same
  `LinkedItems.link` an agent's `link_item` runs; Unpin is Remove, or removing the spec link for a set spec). The found
  page lists each found link with Pin. Edit resources opens the Linked sheet.
- **One Back** (invariant 270): plain "Back", one step of the view's history (a card, the question that opened it,
  the overview); Esc and ← do the same, walking rows adds no step, and only one Back is ever drawn.
- **The side panel and a phone** (invariant 225): a header and a dock over the Overview's board (invariant 343). The header is two short lines (the status keeps
  every number, what waits first). Under it the dock (`Dock`, `dockTiles`, `dockRows`): five tiles in two
  rows, in the index's order, Resources · Cards and Agents · PRs · Tasks, that never move with a count (a tile never
  cuts its words: a row whose one-line words don't fit puts each status under its name and count, `dockOneLine`); Resources counts
  the pinned ones, reads "Resources · 2 found" (muted) with none pinned, and is left out with nothing pinned or found. A tile opens its list in the board's place under the one plain Back,
  unsettled rows first and "Show all N" in place. Under the dock the Overview's board, one column (invariant 343): Needs
  you as one card when there are asks, else the Overview's line ("Nothing needs you · last activity 2h ago",
  `lastActivityWords`) with the main agent on a phone (never in the side panel, invariant 348); the board scrolls like
  a page. A stack row opens its PRs in place; an agent row has its
  own Open chat. A panel drawn without a board falls back to `NeedsFill` (`fitCount`, "N more"; `quietRows` when nothing
  waits).
- **Agents** are a tree (invariant 221): an agent with unsettled subagents has a folded "N subagents" row (a closed
  subagent is settled; "Show all N" adds them) that reads
  `follow.agent-tree` when opened and shows them nested, each with its state; any of them opens in the reader. The
  "N subagents" row only folds and unfolds: the reader keeps what it shows and a click leaves the highlight where it
  was (j/k can step onto the row, Enter folds it there); the agent row above it opens the chat.
- **Pull requests**: one row per stack ("Checkout retries · 4 PRs · 1 to fix") and one per PR outside a stack
  (`stackRows`, the ones to fix first). A stack opens in the reader base to top, joined by a stack line, each PR with
  its state, checks and what's queued for its agent; the header's **All** opens every stack and lone PR, merged ones
  folded: a stack's in the stack, those outside a stack behind one toggle at the end (`loneFold`). A PR opens `PrDetail` (`client/pr-sheet.tsx`, the sheet's facts and controls inline), where each failing
  optional check has **Add to repairs** (invariant 222).
- **The reader** opens on the first ask on wide surfaces. A question there (`QuestionBody` `split`) is stacked, its
  answers under it, unless it is long and the reader has room: then it is a newspaper, its first lines full width and
  the rest of it with its context left of the options, field and Send (`questionLayout`, `shared/question-layout.ts`,
  invariant 254; CSS floats and Pretext were weighed in PR notes: the estimate needs no measuring pass and runs on
  phones too). `scripts/screenshots.mjs --only question-layout` renders six question shapes in every place. Narrow, a row pushes the reader with Back and ‹ ›, and a question's
  answer foot sticks to the bottom (`footSticky`) with Later and Reply while it fits in a share of the screen
  (`footPin`); taller, it follows the question in the scroll and only its Send row sticks. Every surface draws a question's options
  through one piece, `OptionList` and `OptionRow` (`client/option-list.tsx`, sizes in `shared/option-rows.ts`): one
  grouped list with hairline dividers, a boxed letter only with a fine pointer, 44 px rows on a phone. An option's label is drawn by
  `OptionLabel` (`client/option-label.tsx`, RichText, so its Markdown shows as code and bold) on every surface, Home's answer
  chips included, and put in words by `optionWords` (`shared/option-label.ts`) wherever marks can't be drawn: spoken
  names, the Undo toast, a cut chip's hover card, the width a chip fits (invariant 1029, `option-labels-render-one-way`). Cards open at full width with a reply box to
  their agent; a question's card link opens it in the reader with "Back to Q1" (`CardOpenContext`). The goal row opens
  the overview (the goal, what the work waits on, the main agent's last messages) at any time; it is also what the
  reader shows when nothing waits. Its "Waiting on" rows come from `overviewWaits` (`shared/overview-waits.ts`,
  invariant 295): each PR says what it waits on and who moves it, alike rows grouped with a count, red only when
  nobody handles it; the goal folds to two lines with Read all, with the main agent's milestone under it. A queued fix
  says why it waits on the head, the Overview and the PR rows, in Home's Sending words (`queuedFix`): while the resource
  governor holds auto-sends, Home's hold line shows once on the Overview with Send now. `useAutoSendHold`
  (`client/send-hold.ts`) reads the hold through Home's shared `follow.usage` read, only while a fix is queued.
- **Keys** (invariant 223, `keyIntent`): j/k and ↑/↓ walk the index, Enter or → move into the reader, a-e pick an
  option, ⌘↵ sends, Esc or ← go back. The header's "5 need you" and "1 to fix" select the first ask and the first PR to
  fix.
- **One Needs-you count** (invariant 224): the section header (open and folded), the header's "N need you" and the
  overview count the same rows, `needsCount(needsEntries(...))` in `shared/view-r.ts`; `headline` takes that count.
  The rows are the panel block's (`needsYouBlock`): a brief that points at an open question is that question's row,
  and each row has its kind's icon and words, Home's (`needLook`; invariant 249).
- **Cost**: `tests/support/view-r-cost.ts` measures opening the view and a new question, off and on; on never costs
  more (`tests/view-r.test.ts`).

## Chat section

The Chat section's body (`StepsBody`, `client/agent-card.tsx`; invariant 172 `a-chat-section-keeps-what-it-read`):

- **A steady height.** The steps sit in one scroll of a fixed height from the layout tier's row count (`stepsHeight`:
  50 px a row, 260 to 460, at least 300 on a phone), the same for a live turn, a saved one, an empty one and the first
  read, so nothing below it moves as steps arrive or a refresh lands. A first read with nothing kept shows a spinner
  only after 300 ms. A finished read with no saved transcript says "No saved chat for this agent." (`turnPhase`
  `none`, `a-read-with-nothing-saved-says-so`), as the peek and the Assistant's pane do; it never spins.
- **Kept per agent.** `useTurn` (`client/turn-view.tsx`) keeps the last read per agent for the app session (the newest
  24, `TURN_CACHE`): a fold, an unfold, a remount (switching rows on Home, reopening the tab) or a
  switch back paints it at once and refreshes it in place. Folded, it reads nothing. A refresh that fails keeps the
  rows, and the header's caption says "couldn't refresh".
- **Pinned to the newest step.** It opens at the end and stays there as steps arrive; scrolled up, it stays put and a
  Latest button takes the developer down.
- **Scroll back.** Show earlier messages at the top reads one more turn back (`follow.agent-turn` with `turns`, or a
  longer live tail; at most `MAX_TURNS`), never waking the agent, and keeps what was on screen where it was. How far
  back is kept per agent for the session.
- **An answer reads as its answer.** A message Follow-up delivered with the developer's answer (one question, or
  several decisions at once) shows its answer line (`answerLine`, `shared/overseer.ts`: "Answered: B · Wait for
  review"), as the developer's own rows do; the full view adds Show original, which shows the message as the agent got
  it.
- **Open the chat.** The header line's expand button (`Open <agent>'s chat`, a hover tooltip on desktop) opens the agent's
  own tab through the surface's `openAgent`, on every surface that has one, phones included.
- **Not beside its own chat.** In the side panel next to Paseo's view of the same agent, the card leaves Chat out and
  keeps its agent rows (`useChatBeside`, `client/composers.ts`: Paseo's focused composer is that agent's; the panel
  draws no reply box anyway). Another agent's Chat still shows.
- **Not Paseo's `<AgentChat>`, except for another plugin's card** (#683). Paseo's chat lets installed plugins turn an
  assistant reply's fenced block into a card (charts, forms); Follow-up's body draws every fence as code, and a plugin
  can't run another plugin's renderers. Only `<AgentChat>` can. So when a read reply carries a fenced block in a language
  Follow-up has no meaning for (`hasForeignFence`, `shared/foreign-fence.ts`: anything but the code languages in
  `CODE_LANGS`; no plugin's format is named), the full Chat section hands its body to `<AgentChat composer={false}>` for
  that agent for the app session, in the same steady height, and reads nothing more itself (`chatBodyDrawer`). The peek
  stays text. The reply box stays Follow-up's. Follow-up's turn-end card ("Finished · …") draws nothing inside it
  (`InChatSection`, `client/host-chat.ts`), as Follow-up's body leaves it out: it sits under the reply and would fill
  the section as it opens. Paseo's own rows Follow-up's body doesn't draw (its agent line, fixed above the list, and the empty space under
  the turn footer) are cropped inside the section's box (`PASEO_CHAT_TOP`, `PASEO_CHAT_TAIL`, measured on Paseo 0.21.5),
  so it opens on the reply at the same steady height. On web the crop box can't be scrolled by code (`holdCrop`: `overflow: clip`), so a `scrollIntoView` inside Paseo's chat never shows the cropped tail. Another host's agent (Home's merged list) is drawn from that host (`ownerHostForAgent`, passed as `hostId`). A fence inside `<details>` or a quote counts, and so does one the reply's length cap cut (the fold marks the reply `foreign` first). Once Paseo draws the body, the Chat fold shows no live dot: Follow-up no longer reads that agent. The switch goes once Paseo ships a component that draws one message as
  its chat does (asked for upstream, name not settled) and Follow-up's body draws such replies through it, in the same
  change; the export alone never turns it back, or the card's source would show again.
  What it costs, measured on Paseo 0.21.5 (2026-12-17, invented chats, 3 runs, median; Follow-up's body against
  `<AgentChat>`): the newest message shows at 1.14 s vs 1.30 s (about 2,000 items), 0.64 s vs 1.07 s (10,000) and
  0.40 s vs 0.91 s (1,000 with four helpers) on desktop; 3.7 vs 6.5 s, 2.2 vs 3.7 s and 2.3 vs 10.5 s on a phone at
  4x CPU. Data on opening is close (431 vs 435 KB, 59 vs 110 KB, 58 vs 56 KB): since 0.21 the embed's first read is
  paged (on 0.20 it streamed the whole history, 5.2 MB at 10,000 items). Mounting it never loaded a closed agent,
  with or without `composer={false}`. It shows Follow-up's hook feedback (it has no filter), and it scrolls back
  faster (about 0.2 s to three turns back, against 0.5 to 0.6 s of Show earlier messages here). So it stays the
  exception: an agent whose replies carry no such block keeps this body.
- **Every message in full.** The Chat section folds with `full` (`shared/turn.ts`): every row, and each message's whole
  text up to `FULL_MESSAGE_CHARS` / `FULL_REPLY_CHARS`. A long message shows its first lines (`CLAMP`,
  `shared/turn-clamp.ts`) with Show more, which opens it in place. The peek stays bounded and clamped.

## The reply draft

The reply box under the Chat section keeps a draft per agent (invariant 173 `a-reply-draft-is-kept`): what was typed and
pasted survives a fold, leaving, a remount and a reload, and Send clears it.

- **Words** are the agent's own composer draft wherever Paseo lets a plugin reach it: `useComposers({ agentId })`
  (Paseo 0.16+, `client/draft-text.ts`), its `prompt` read (always through `composerText`, `shared/composer-text.ts`)
  and `setPrompt` written, so the box and the chat's composer
  show one text and an edit on either side shows on the other. Typing writes through at once; `DraftSync`
  (`shared/reply-draft.ts`) ignores the composer's echoes of the box's own recent writes, so a fast typist or an IME
  never loses a keystroke to a late echo. Without it (Paseo 0.15, an agent Paseo's composers don't cover, a composer
  whose `prompt` isn't a string, as the Android app handed one over on 2026-12-07)
  the words are kept here: memory, then this device's localStorage
  (`follow-up.reply-draft.<agentId>`).
- **Images** are always kept here (`client/reply-draft.ts`): a plugin can't read or add the composer's images. Memory,
  then IndexedDB on the web (`follow-up-reply-drafts`); a phone keeps them for the app session. With a shared draft and
  images, one line under the box says the chat's box shows only the words.
- **The box grows** with the words (`useGrowHeight`, `client/grow.ts`; `the-box-grows-with-the-words`): from one line
  up to 240 px on desktop (200 on a phone), then it scrolls inside. On desktop the browser's handle also drags it
  taller (up to `HAND_MAX`), and that height is kept for the session. The image and Send buttons stay at its bottom
  right. Dispatch's task field grows through the same hook. The words wrap at the box's width, so a width change
  (Home's divider dragged, a phone browser rotated) measures it again, without a keystroke
  (`a-field-measures-at-its-own-width`, `tests/grow-width.test.ts`).

## Section hints

A section's help sits behind a small ? after its title (`client/hint.tsx`; `Card`'s `hint`), never as text in its
body or a line under its field: Your questions' "The answer lands here" and More context's note on what happens while
the agent answers live there too, and so does each agent card's "who made this" beside its ⋯ (`beside`, `align="end"`,
docs/cards.md). Where several ? share a screen, each names its section (`label`, "About Your
questions"). A section whose first content is the field the hint is about draws its bubble above the header
(`HintBubble` `place="above"`, Your questions), so the bubble never hides that field. Desktop shows it on hover or focus; touch opens it on a tap and closes it on a tap elsewhere. The bubble draws
under the header, over the section's content, so nothing moves.

## Panel sections fold

Every section of the workspace panel (Needs you, Your questions, Messages to the agent, Pull requests, Agent's tasks,
Activity, Spec, agent and recovery) folds the same way, through one fold (`client/fold.tsx`, invariant
panel-sections-fold):

- **The header is the button**: the icon, title, count and a chevron at the end, with its expanded state for screen
  readers; a click or Enter toggles it (Space never reaches a plugin's button in Paseo's web app, whose window
  listener takes it first). Controls in the header (search, Activity's tabs) sit beside the button
  and show only while the section is open. Only `FoldButton` draws the chevron: one size and color, in a box that
  never shrinks, last in the button, so it always sits at the right just before the section's own controls.
- **Home's pane** draws the same view and folds. It is a screen without Paseo's panel-only client state, so Spec,
  agent and recovery reads agent titles there through `AgentTitleSource` (short ids) instead of `useAgent`, which throws.
- **Folded**, the body unmounts and the header keeps its count, plus a short plain line where it helps: Needs you's
  first ask, the next message ("2 repairs queued"), the PRs ("6 PRs in 2 stacks") when the open count doesn't say it,
  Activity's latest event, the tasks' line (shown open too). No new labels.
- **Remembered per device, per section**, never per workspace: the device document's `follow-up.settings.fold.panel.<id>`
  (`PANEL_FOLDS`), the same store as settings' folds (invariant 22), so it survives reloads. Open by default, except
  Agent's tasks and Spec, agent and recovery, which start folded as before.
- Every place and phones draw the same sections, so they fold the same way. The Chat section (`PANEL_FOLDS.steps`) is open
  by default in Home's pane and the tab and folded in the side panel, which sits beside the chat; the developer's own
  fold wins.
- **Adding a section**: give its card `fold={{ id }}` with a new `PANEL_FOLDS` id, or an exemption with a reason in
  `tests/panel-folds.test.ts`, which fails on any element the panel lays out without one, and on any `Card` without
  a fold that isn't an error or empty state. Exempt today: the Shipped notice and the shipped
  history fold.

## Section search

The panel's Pull requests and Activity cards each have a search icon at the right of their header, shown while the
section is open (`useSectionSearch`, `client/section-search.tsx`). Pressing it turns the header into the shared `QueryField`
("Search pull requests", "Search activity") with focus in it, "n of N" inside the field and ✕ beside
it. Esc or ✕ closes it, and focus returns to the icon. There's no key binding, so Ctrl/Cmd+F stays the browser's find.

- **What each section searches** (`shared/section-search.ts`): Pull requests, the number and title (shown) and the
  branch and failed check names (hidden); Activity, both tabs at once: a timeline entry's line and detail, a question's "Qn · title" and its
  status line. A match only in a hidden field replaces line 2 with "<Key> · excerpt", as on Home's rows.
- **A filter, not a ranking.** `filterItems` (`shared/search.ts`) uses the matcher every workspace search uses
  (invariant 28) and keeps the list's own order. Matched words take the sidebar filter's hit style (`marks`).
- **Agent's tasks has no search**: it is the agent's list, folded to one line, a handful of rows when open.
- **Folds are ignored while a query is typed**: merged PRs, settled stacks and Activity's "Show all" show
  their matches in place, done ones muted as usual, a page at a time ([Paged lists](#paged-lists)). Activity searches on
  the worker (`follow.activity`), across its whole history. The next-message strip, held merges and in-flight lines step
  aside. Activity's tab chips move under the field and count their matches, so a hit in the other tab is never hidden.
- Nothing matches: "No tasks match ‘x’" (or pull requests, activity).
- **View state only.** The query lives in the card, per section, and belongs to the workspace it was typed in:
  another workspace opens with it closed (`queryFor`). Agents read the same lists whole through `workspace_status`
  and `list_prs` (`VIEW_PARITY`, `server/agent-parity.ts`).

## Loading states

A loading state never shows static text (invariant 819, `loading-is-never-static-text`; 2026-12-15, the developer:
"Also nicen up the loading indicators when stuff is loading, I don't want to see static text"). Everything comes from
one set in `client/motion.tsx`, so every wait looks alike:

- **A list, a card or a page still being read** draws the content's shape: `Skeleton` bars, `SkeletonText` lines as
  tall as the text that replaces them, `SkeletonRows` as tall as the rows, `SettingsSkeleton` (a settings card with
  label, hint and control placeholders, `client/settings-skeleton.tsx`) or `StatsSkeleton` (tiles, a chart band and
  rows, `client/page-skeleton.tsx`). Sizes match what replaces them, so nothing below moves when it arrives.
- **`AfterDelay`** (`LOADING_DELAY_MS`, 250 ms; `useShownAfter`) holds the shape back, so a fast read never flashes it.
  It keeps its place while hidden, so nothing moves when it appears.
- **A small inline wait** is a `Spinner`, or a Button's own `loading`: the button keeps its title ("Send answer",
  "Check again", "Run recovery") and the spinner takes its icon's place, never "Sending…" as its words. A status line
  that is re-read keeps its last value beside the spinning button ("Read 09:02", "Checked 10:14").
- **Colour**: `skeletonColor(c)`, the raised surface in light and a faint ink in dark. **Reduced motion**: bars hold
  still and the Spinner is a still mark (invariant 207).
- **Screen readers** hear what the shape stands for: the set's `label` or the container's `accessibilityLabel`.

`tests/loading-indicators.test.ts` reads every client file and fails on a loading word ending in "…" or "..." rendered
as text (JSX text, a string in JSX, a text property, or a text key whose English is one), a Button or Btn title swapped
for an "-ing…" word, and React Native's bare `ActivityIndicator` outside `motion.tsx`. It exempts no file.

## Paged lists

Every list that grows with use draws one page at a time (invariant `pr-scale-lists-batch-not-throw`, "every list
pages"). One component, `client/paged-list.tsx`: `usePagedList` returns the rows to draw and the footer, and
`PagedRows` is the same as an element, for a list inside a condition or a fold. Page math and copy are
`shared/paged.ts` (`PAGE.size` 25 rows a page, `PAGE.preview` 5 folded; a fold that would hide 2 rows or fewer shows them all, `foldHides`, invariant 425). Headings in rich text step up in size (h1-h3, invariant 426). Text a person reads in full takes `reading={c}` with `text().reading` in place of `markdown={c}`: larger headings with room over them, clear bullets, inline code without a box.

- **Folded**: a list with its own fold shows `preview` rows and "Show all N". **Opened**: one page and the pager:
  Show less on the left, then Previous, "26–50 of 312" (read as "Rows 26 to 50 of 312 …, page 2 of 13", a polite
  live region) and Next. A list without a fold of its own (a card that folds whole, a settings section) pages from
  the first row with no Show all or Show less. The buttons are plain buttons: Tab reaches them, Enter or Space
  presses them; 44 pt tall on phones.
- **Search pages its hits** from the first page, with no fold. A new query, tab or filter (`resetKey`) goes back to
  page 1; `follow` keeps a row's page in view (Catch up's rail follows the card on screen).
- **Data is bounded too.** `follow.get` carries what is live in full and the newest `HISTORY_KEPT` settled questions,
  batches and PR actions (`boundHistory`, `shared/history.ts`); `follow.list` carries live work and counts of the rest
  (`shared/lite-list.ts`, [architecture](architecture.md)); the Activity card reads its rows a
  page at a time from `follow.activity` (`activityPage`), which searches the whole history on the worker. The panel's
  own copy draws the first page until the worker answers. History lifecycle predicates live in `shared/finished.ts`:
  withdrawn and dismissed questions are finished even without answers or with old task references. Unsent answers
  and delivered answers still used by live tasks remain context; signing off ends an unreferenced answer's lifecycle.
  Completed, cancelled-before-send and superseded batches are history even without a settlement timestamp.
  Task rows, Activity's finished-task events, the panel's history count and task pruning share `finishedTask`.
  An old question opened from Activity draws from the page's copy (`QuestionSheet`'s `fallback`).
- **Every adopter**: Activity (timeline and questions), Agent's tasks, Messages to the agent, Needs you (items and
  question cards), Pull requests (stacks, 10 a page, and each stack's rows), held merges, other agents, Catch up's
  rail, Done while you were away, Settings → Agents (projects, workspaces, repositories, PR statistics),
  Reviewers (repositories, the default's chips), Dispatch (rules, learned teams, bases), Compass's sources and
  servers, the queue screen and Nobody's on it, What's new (5 versions a page; a preview's bullets), PR stats
  (people, a person's PRs and reviews) and onboarding's workspaces. Linked items stay whole: the store keeps at most
  50. `tests/paged-lists.test.ts` fails on a "Show all" or "Show N more" that draws every row anywhere else.

## Chat rows and Paseo's grouping

Timeline transforms must not break Paseo's grouping. Paseo groups only `tool_call` and thought items, and a transform
can only return plugin items, so a transformed call always leaves the group and renders loose.

- **Classify every agent tool.** Follow-up's tools and Wait's are classified in `TOOL_PRESENTATION`
  (`shared/chat.ts`).
- **Routine bookkeeping returns `undefined`** and stays Paseo's own call.
- **Only a moment the developer must see becomes a row or card:** `declare_done`'s card, and the moment cards
  (`show_card`, `ask_question`, `note_question`; [below](#follow-up-s-moments-in-the-chat)).
- **A new tool is routine** unless it's such a moment.
- **A repeated `declare_done`** for the same workspace and summary draws one card.
- **Tests:** `tests/chat-grouping.test.ts`.

## Feeds

An idle open client makes at most one RPC a minute (invariant `idle-client-makes-at-most-one-rpc-a-minute`,
`tests/idle-rpc.test.ts`). The shared stores (the live list in `client/live.tsx`, Needs you in `client/inbox-store.ts`,
Home's extras in `client/home-view.ts`, the Display preferences in `client/display.tsx`) subscribe to the worker's feeds
through `openFeed` ([rpcs-and-tools](rpcs-and-tools.md#subscriptions-paseo-016)). When the host has no
`client.subscribe` (Paseo 0.15) the store polls its RPC as before. `openFeed` keeps each feed open: when the worker
restarts (a plugin reload or a crash closes every subscription) or refuses a topic (an older worker during a rolling
reload), the store reads at once, polls until the feed is back, and subscribes again every second for 15 tries, then
backing off to 30 s. A resubscribe's events apply as soon as it is acknowledged, and once it has stayed open for 30 s
(`FEED_STEADY_MS`) the poll stops and the retry count starts over. So a host that accepts each subscription and drops
it at once costs what a refusing one does (the store's own poll, retries every 30 s), not a read a second. A websocket reconnect is the host's: it replays open subscriptions. `tests/feed-recovery.test.ts` and
`npm run test:feeds` (the harness, end to end) prove a push lands, and that a restart or a refused feed recovers. A store's `refresh()`
after an action is a no-op with a feed, since the worker pushes the change. The live store keeps each workspace's read stamps (`reads`, invariant 140) apart from its entries and fills them into each entry it holds, so an entry the feed sends bare still says when its PRs were read, and a stamps-only push makes a new object only for the workspaces whose stamps moved. Opening reads only what a feed leaves
out: the Home order once (it migrates this device's old choice) and `follow.usage` once (the worker's resources).
Browser status (`follow.browser-status`) is read on open only, never polled: when the pill's popover opens, when the
panel opens and again when its PR sheet opens, and when Home's or a brief's PR sheet opens. Each read is fresh
(`staleTime: 0`, `refetchOnMount: "always"`), so it is never older than the surface's last open. Screen-scoped polls stay as they are, since they run only while their screen or card is open: the settings screens,
an open brief card, the PR controls and Summary's pending back-off. A created-agent card follows Paseo's own agent
stream on 0.16 (`watchAgent` in `client/home-view.ts`) and polls `follow.created-items` every 20 s on 0.15. Clock
ticks (ages, the pill's 60 s re-render) make no RPC.

**A run of changes** (`feeds-pace-a-burst`). The list's and Needs you's feeds push a change at once. After
`FEED_BURST` (4) pushes in quick succession they push at most every `FEED_PACE_MS` (250 ms, `server/feeds.ts`), with
everything that moved since, until it is quiet again. So a pass over
every workspace, which saves them one by one, is a few pushes a second and not one per workspace. A client that just
subscribed and a read the developer asked for never wait.

**What a feed costs on a slow link** (invariant 253, `a-change-sends-only-what-changed`). The live store subscribes
with `patch: true`, so a change inside a busy workspace arrives as the items that moved, not its whole entry
([architecture](architecture.md)). Home's extras open Paseo's agent subscription with a one-agent first page
(`AGENT_FIRST_PAGE`) and no cursor loop: Paseo sends updates for every agent its filter matches, on that page or not.
Search's agent titles come from one `follow.agent-titles` read (the worker's directory, `[id, title, workspaceId]`
rows, answered from the directory's cache and never waiting on Paseo; before the worker's first directory read it says `ready: false` and Home asks again every 3 s, at most 10 times), and Paseo's updates keep them current (an update wins over the read; an archived or removed agent stays out).
Since the client no longer holds every agent's state at connect, the first update it sees for an agent counts as
activity (`noteActivity`), so a permission request on an agent outside the first page still nudges Needs you and the
pills. Paseo's own workspace listing (`client/home-data.ts`) still pages through every workspace: each one is a Home
row (Quiet), so there is nothing to leave out. Guarded by `tests/feed-bandwidth.test.ts`.


**A delta feed heals itself** (invariant 290, `a-delta-feed-heals-itself`, `tests/feed-heals.test.ts`). Every diff the
workspaces feed or `follow.list` sends names the revision it starts from (`since`). The live store applies a diff only
on that copy: one that starts past the revision it holds (an event it never got), or arrives while it holds none, reads
the list whole once (`resync`); one older than what it holds is skipped. On the worker, a push that didn't go out makes
that subscriber's next push whole, and a feed's first value goes out through the same pass as every change, so it never
lands after a newer one. `follow.get` names the list revision it was read at: the live store's `accept` ignores a read
older than its list copy, and `useWorkspace` reads again when the list copy changed at a later revision (`revisionOf`,
`detailBehind`), never by `updatedAt`. A press on a row that is already gone reads every list whole (`resyncLists` in
`client/live-copies.ts`) and says so in a toast.

**A feed resumes from its revision** (invariant 888, `a-feed-resumes-from-its-revision`, `tests/feed-resume.test.ts`).
The workspaces feed's input names the revision the live store holds (`since`), kept current on the one input object.
Follow-up's own resubscribe (`openFeed`) and Paseo's replay after a websocket reconnect both send that object, so the
worker answers with what changed since instead of the whole list; a worker that restarted (or another host) can't diff
from that revision and answers whole, as before. The kept list (`last-known`, invariant 213) is the worker's copy at a
revision: bare entries, their read stamps and the revision. A client that recalls it at once (the web's
`localStorage`) holds it as if it had just read it and subscribes from that revision; the phone's device records arrive
after the feed has subscribed, so there it only draws the first frame.

**A big list is kept too** (`a-big-list-is-kept-too`, `tests/kept-large.test.ts`). A list past localStorage's cap
(`LAST_KNOWN_MAX_CHARS`) goes to IndexedDB on web and desktop (`client/kept-large.ts`): the same text under the same key,
so the same host, age, format, schema and fingerprint checks read it, and `localStorage` holds a marker that one is there.
A client that finds the marker holds its feed for up to `LARGE_WAIT_MS` while the record is read, then subscribes from its
revision. Only time the page is free counts (`freeWait`, short turns): a big install's page freezes for a second or two as
it starts, and one timer over the wait would be due before IndexedDB's answer gets its turn; one without a marker subscribes at once. A record that comes later only draws. It is written when the page
hides or the client stops, and on screen at most every `LARGE_KEEP_MS` and when the page is idle, never on a push and
never when nothing changed. Chromium drops a write of this size that starts as the page unloads, so after a reload the
last on-screen copy is the one that counts, and the feed sends what changed since. A failed or full store keeps nothing, and the client asks for the whole list as before. The
phone app has no IndexedDB: a list over the caps isn't kept there.

## Paseo's lists at open

The client never lists a Paseo directory whole when the app opens (invariant 881,
`paseo-lists-come-from-the-host`). Home's agent subscription opens with a one-agent page (`AGENT_FIRST_PAGE`,
invariant 253) and Paseo's workspace list (`createPaseoWorkspaces`, `client/home-data.ts`) with a one-row page
(`PASEO_FIRST_PAGE`): a subscription's updates cover every entry its filter matches, on that page or not, and Paseo's SDK
hands a plugin's `subscribe` listener only the updates of the plugin's own subscription, so the subscription stays.
Which workspaces exist comes from Paseo's replica-backed client state, read through the public `useWorkspaces` (0.21+;
`usePluginClientStateSource` is the host's, not exported to plugins). Every Follow-up surface, the Needs-you sidebar view, the
sidebar item and the header button render `HostWorkspaces`. Its `where` records each snapshot, since the hook returns refs only, and the
first surface inside the host's state provider hands them to the list (`adopt`), filtered to this client's host.
Outside that provider Paseo's hook throws: a boundary draws nothing there and another surface hands the state over. The
last client's rows still draw first (invariant 213; on the phone they arrive a moment later, invariant 873), and a
kept row the state doesn't name is removed then. That hand-over, or a whole listing, is what `listed()` reports to the
kept sidebar. The
snapshot draws a row whole (name, project, branch, labels, pin, background; activity from the last prompt or status
change). What it lacks is read only when a surface needs it, never at open: one row's archive facts when its row menu
opens (`details`, one `refresh()`), and every row's PR when search opens (`whole`, one paged listing). So a phone,
which keeps nothing between opens, lists nothing either. A host without `useWorkspaces` predates client state and
lists every workspace once at a surface's mount. A first open with nothing kept and no surface on screen lists once
after `PASEO_LIST_FALLBACK_MS`, so its header buttons register. `tests/paseo-lists.test.ts` holds every
client listing to the known sites and checks the paths above; `tests/paseo-lists-surface.test.ts` renders the bridge
inside and outside the provider and on an older host.

## A client restart

Paseo stops and starts a plugin's client on a plugin reload and, on Paseo 0.19.0 to 0.20.2's web app, on every popstate
navigation (browser Back, Workspace Switcher's fallback when a workspace's row isn't drawn in Paseo's sidebar). Paseo
0.20.3 keeps plugin clients running through a popstate (getpaseo/paseo#11916, #12521), and Paseo 0.21.0 through a
connection failover or swap (relay to direct, a reconnect), since a client lives as long as its host id
(getpaseo/paseo#12827); older hosts restart the client there too. The reload path is unchanged. The new
client's stores start before any feed answers, so each draws what the last client kept (invariant 213,
`a-client-restart-never-blanks-follow-up`): the tracked list (`workspaces`), Needs you (`inbox`, without its etag),
Home's feed values (`home`), the Display document (`display`, which the header button and pill wait on) and Paseo's
workspace list (`paseo`, which registers the header buttons at once; a kept row the first whole listing doesn't name
is removed then). Each store registers what it keeps (`registerLastKnown`) and recalls it once (`recallLastKnown`);
`keepLastKnown` writes them when the client stops, first in its cleanup, on `pagehide`, and each time the app leaves
the foreground, never on a push. The feeds' first events replace what was drawn, and nothing is settled against a kept value. A record is
bounded (`LAST_KNOWN_MAX_CHARS` per store, `LAST_KNOWN_MAX_TOTAL_CHARS` in all), dropped when older than `LAST_KNOWN_MAX_AGE_MS` and when its format or shape
changed. With two hosts on one page see [Several hosts](#a-restart-with-several-hosts).
Storage that throws keeps nothing and draws as before. Each record names the host whose client kept it (the `host.id` a mounted surface was given, else the `/h/<serverId>/` route when the client started), and a client that knows its host draws only records kept for it, so switching hosts in one page (the desktop app) never draws one host's lists under another; with no host known on either side, one host per page is assumed. Once a host keeps something, every record kept for another host is removed (one host's records at a time).

### A restart with several hosts

With Follow-up on two hosts the page runs two copies, each its own module, and Paseo doesn't tell a copy its host
when it starts (`a-restart-with-two-hosts-draws-every-host`, amending invariant 213). Each copy keeps its records under
its own host's keys (`hostedKey`, `follow-up:last-known:v2:host:<serverId>:own:<store>`), within its share of the total
(`hostShare`), and the fleet marks (`fleetMarkKey`: one entry per host that kept, with when, never one shared map, invariant 314) say the page had several
hosts. A copy starting with two copies alive or the marker on waits for its host before it draws: a mounted surface's
`host.id` (`noteLastKnownHost`), its place in the merged list (`noteHost` on its fleet entry, `client/fleet-view.tsx`),
or one of its own workspaces in the app's list (`adopt`, `client/home-data.ts`). Hosted records written before a copy
was sure of its host lack `own:` before the store's name: they are never read and go at the next keep. The stores' `late` callbacks
then draw that host's records, unless the feed answered first. The route's host is never taken as a copy's own there.
A copy that never learns its host keeps nothing and leaves the others' records alone. A host whose mark is older than
`LAST_KNOWN_MAX_AGE_MS` is dropped with its records; with one host left marked the page is one host's again (its next
keep writes one host's records and removes the marker). One host draws on the first frame, as before.

### A phone open (invariant 873)

The records outlive the app, not just the tab (`a-phone-open-draws-the-last-sidebar`). Web and desktop keep them in
localStorage, read synchronously, so a new tab or the next morning's launch draws the last sidebar on its first frame.
Paseo's phone app has no web storage; there they live in Follow-up's device settings document `follow-up-last-known`
(Paseo keeps device documents in the app's native storage), which only a mounted surface can read:
`client/last-known-device.ts`'s `useKeptDevice`, mounted by the sidebar view and every surface that mounts `ViewSync`,
loads it into an in-memory copy and saves it on each keep. Until it has loaded, `recallLastKnown(name, schema, late)`
returns nothing and calls `late` once it arrives, unless the store's own data came first (the store cancels), and a
keep never saves over the document before it was read. Keys carry their version (`follow-up:last-known:v2:`); 2.9's
sessionStorage keys are removed on start. Records older than three days are not drawn. A host is a single-user
daemon, so records kept per host are kept per developer; a host change removes the other host's records.

The sidebar view keeps what it drew, not its inputs: at about 170 workspaces the tracked list is 2.3 MB of JSON, over every
cap, while the drawn rows are a few hundred bytes each. `client/kept-sidebar.ts` registers a `sidebar` record holding
the last live model (`shared/kept-sidebar.ts`: its groups and counts, no Maps), tagged with the plugin version. At
read time the record is checked against this copy's version and the fields a row draws and a tap reads; anything else
is dropped silently. `useSidebarModel` draws the kept model until the stores behind the live one have each heard from
the worker or Paseo (`live.heard()`, `inbox.heard()`, `paseo.listed()`; a kept record never counts, and on a fleet
every online host must answer), or `KEPT_SIDEBAR_MAX_WAIT_MS` passed, then swaps to the live model in one render.
A kept row opens its workspace on a tap (it carries the key and ids); its row menu, chips and question peeks show
once the live model draws.

The first frame after Follow-up loads is one long task on a phone: Paseo decodes and compiles the bundle, the client
starts, and the sidebar renders, with nothing painted in between (about 1.9 s at 4x CPU on about 170 workspaces). It carries
only what that frame shows (`shared/first-paint.ts`): on a touch layout the list's first commit draws
`FIRST_DRAW_ROWS.touch` rows (a phone shows about five) and the rest come in its next batches below the fold, and work
the frame never reads, such as the phone app's timezone report, runs `afterFirstPaint` (invariant 885, `a-phone-open-paints-first`). `tests/first-paint.test.ts`.
On the web and desktop that report waits for the first press or key (`client/clock-report.ts`, invariant 885.1).
`tests/last-known.test.ts` restarts the real stores against a fake host; `scripts/screenshots.mjs --only restart` measures each
surface's blank frames after a plugin reload and, on 0.19.0 to 0.20.2, a popstate restart; on 0.20.3 and later it checks
that a popstate stops no client and blanks no surface.

## Created agent and workspace cards

Paseo's `create_agent` and `create_workspace` tool calls render as a card that opens what they made
(`client/created.tsx`, parsing in `shared/created.ts`). The card replaces the raw call, so Paseo's "N tool calls"
group no longer counts it, the same as the Done card (a transform can only replace an item).

- **Card:** a provider tile with a presence dot (green while working, hollow when closed), the title, the status word
  and a chevron, then "New agent · <model> · <workspace>" or "New workspace · <branch> · <repo>". A Follow-up line
  shows only when there is something to say: the workspace's first open question, up to two PR chips, or its live
  line. An agent's card shows it only when that agent is the workspace's main agent.
- **`start_workspace` too:** its result with a `workspaceId` draws the same card (direct, through Codex, or through
  `run_action`); a dry run stays Paseo's plain row. A start of the Assistant's answers before its workspace exists: it draws Dispatch's own row
  (`DispatchRows`) from the record, with the workspace, how it went and Undo while it is offered. A workspace's card says "Open" beside its chevron.
  Once a turn ends, Paseo folds its calls, these cards included, behind the turn's summary row; the agent's reply has the link.
- **States:** starting and creating (Follow-up's spinner); working and idle (tappable); closed, a session Paseo ended
  (the idle unload or a plugin reload), reads "Closed · Open chat" with a hollow dot and stays tappable, since the
  developer's tap is the only load and nothing reads, prefetches or previews it; archived (words only, no chevron);
  unknown, not listed or not read yet (words only; the task line reads "Agent unavailable"); failed ("Couldn't start <title>", the error on two lines, in full
  in the accessibility label).
- **Opening:** timeline items get no navigation, so a tap opens Follow-up's Home screen with `open=<agentId>` or
  `openWorkspace=<id>`. `useNextRelay` hands off to the host: the agent's chat, or the workspace with its Follow-up
  panel docked.
- **Live facts:** `follow.created-items`, from the engine's directory snapshot as it stands (`DaemonDirectory.snapshotFor()`: it never waits on the daemon, and nothing is
  woken) and the store.
- **The one exception to snapshot-only: archived agents.** Paseo's `fetch_agents` leaves archived agents out, so after
  the directory's next re-read an archived agent would vanish and its card and task line would read unknown instead of
  "archived". Two things cover it, both in `server/directory.ts`:
  - A memo of archived agents, in memory and bounded (`ARCHIVED_MEMO_MAX`, 500, least recently used out), fed by the
    archive event, by listed rows that carry `archivedAt` and by lookups. It survives re-reads.
    `withArchived` / `snapshotFor` add it back only for the ids a card or task line names.
  - `lookup(ids)`: for an id a card or task line names that the directory lacks, one `fetch_agent`, at most once per
    id for the worker's life (ids Paseo reports gone included), capped at 40 a call. It runs on demand (the
    created-items RPC, the engine's task-agent read), never on a timer, and never waits the caller: the answer shows
    on the next read. `fetch_agent` is metadata only: Paseo projects an unloaded agent from its stored record and
    doesn't load it (`tests/daemon-load.test.ts`; `scripts/check-archived-lookup.mjs` checks the archived agent is
    still unloaded afterwards, on 0.15 and 0.16). Agent states go through `taskAgentStates` and `PRESENCE` (`shared/task-status.ts`), the same
  words and link rule as task lines. Cards in one chat share one request; they poll every 20 s only while a card shows
  an agent that isn't archived and the app is visible. `tests/daemon-load.test.ts` checks that a closed or archived
  agent's card and task line cost no daemon request.
- **Feature detection:** without `addTimelineTransformer` / `addTimelineRenderer` nothing is registered; a call whose
  result has no `agentId` / `workspaceId` keeps Paseo's plain row. Tests: `tests/created-card.test.ts`.
- **Reading the result:** through `toolResult` (`shared/tool-result.ts`), like every tool result Follow-up reads.
  Paseo never hands the bare JSON: Claude's result is `{ output: <parsed JSON> }`, Codex's is the MCP envelope whose
  text has Paseo's `<key>_count=` summary in front of the JSON (the object is in `structuredContent`). Tests run every
  reader over the real shapes in `tests/fixtures/paseo-tool-results.ts` (`tests/tool-result.test.ts`).


## Follow-up's moments in the chat

Three of Follow-up's own calls draw as a card in the created card's frame (`client/timeline-card.tsx`, shared by
both), parsed by `followChatItem` (`shared/moments.ts`) and drawn by `client/moments.tsx` (invariant 195):

| Moment | Card says | Tap opens |
| --- | --- | --- |
| `show_card`, the first show of each card | the card's live title; "Agent card · in Follow-up", or removed | the card (`goToCard`: scrolled to beside the chat, else its own screen) |
| `ask_question` | Q-id and title; "Waiting for you", then "Answered" with the choice and words, or Withdrawn | the workspace's Follow-up view (docked beside the chat unless that's off or on a phone), scrolled to it in Needs you, while it is open |
| `note_question` | the developer's question; "Asking", then "Answered" with the answer's first line under it (`answerLine`) | while asking, the workspace's Follow-up view at Your questions; once answered, the whole answer opens in place and counts as read (invariant 259: no Paseo API scrolls the chat to the message) |

- **One target:** every tap goes through `open(workspaceId, target, compact)` (`client/moments.tsx`, wired in
  `index.client.tsx`), the target a card, a question or Your questions.
- **The new workspace view** (Display `enable_workspace_view_beta` on): the tap opens the view as above and sets the
  target in `client/view-at.ts` (`openViewAt`); the reader (`client/view-r.tsx`) picks the question's Needs-you row
  (its ask, else its answer still to send) or the card's row (`viewAtRow`, `shared/view-r.ts`), and an Earlier card
  opens alone in the reader. A view that opens late still takes the target for 10 s. That view has no Your questions,
  so a chat question's card is words only there and its line never names it: "Your question", then "answered in this chat".
- **Live, no request:** a card reads the live store (`shownCards`, `questions`) and Your questions' store
  (`useContextStore`), both kept current by the feeds.
- **One item per moment:** the ledger keeps the first call per card, question or request. A finished follow-on call
  to a drawn one (a re-show or remove, a repeated ask or note, `record_answer`, `withdraw_question`, the `context_reply`
  that answers a noted question) folds into its card: the transform returns no items, so it leaves Paseo's stream and
  its group's count, and the card's live words say what it did. Running, failed and refused calls stay in the group.
- **Off switches:** Agent cards off and Questions you ask in chat off drop their item in the transform and at render.
- **Skipped on purpose:** `register_pr` and `update_obligation` are frequent bookkeeping; a card would pull them out of
  the group, and PR chips already show on the created cards.

## File links in agent text

Invariant 360 (`a-file-link-is-a-chip`): a Markdown link to a local file (`[retry.ts](file:///work/app/src/retry.ts#L42)`)
is a `file` span (`parseInline`, `shared/markdown.ts`), drawn by `FileRun` (`client/rich-text.tsx`) in every RichText
and in agent cards: a monospace chip with the short name and lines (`retry.ts:42`), the full path on hover and to
screen readers, and a click, tap, Enter or Space that copies the full path with its lines. In a `plain` line it is
inert monospace text. It never opens as a URL.

## Images in agent text

A message can carry an image as Markdown, `![alt](src)`: Paseo writes an image the developer attached, or one a tool
made, as `![Image](<path>)` to a content-hashed file in its private temp folder. Invariant 185
(`an-image-in-text-is-never-its-link`): every RichText, Markdown mode or not, draws it, never the raw link. The parser
(`shared/markdown.ts`) makes it an image span for any source; `client/text-image.tsx` draws it:

- **A thumbnail** (96 px tall, its own shape, on its own line; a click or tap opens the image viewer,
  `client/image-viewer.tsx`) when the text has room (not `plain`, and no clamp under 4 lines) and the source loads here:
  a Paseo attachment, read on the host through `follow.attachment-image` (only Paseo's attachment path shape,
  `attachmentImagePath` in `shared/images.ts`; the real path, symlinks resolved, must be directly in
  `paseo-attachments` in the daemon's home, where Paseo keeps them, or in the folder a Paseo before 0.19 used:
  `paseo-attachments` or `paseo-attachments-<x>`, or its `user-<uid>/` folder, of the host's temp dir; then a regular file, an image by its bytes that matches its extension, at most 5 MB), or a `data:image/...` URI. While it reads, the frame
  holds the thumbnail's place. Reads are cached per source in the client (24 MB at most).
- **A quiet "Image" chip** (inline, muted, an image glyph before its words; the alt text, up to 40 characters, when it
  says more) otherwise: a clamped or inert line, a read the host refused (the file is gone: an older Paseo kept them in the temp
  dir, which the system clears), bytes that don't draw, another local path. It says why on hover and to screen readers ("This image is no
  longer on this machine." for an attachment, else "Can't show this image here.").
- **A remote http(s) image** is a chip that opens it in the browser (the link colour, an external-link glyph after its
  words, no fill), never loaded in place: loading it on render would tell whatever host the text names (an agent
  quoting a PR, an issue or a thread) that the developer looked, and when, with no click from them. On its own line a
  chip gets a phone's tap height.
- What shows follows the source, never the first source's outcome: the PR pane draws a description's image as its link
  (a chip) and then swaps in the loaded data URL (`useDescription`), and the same thumbnail turns into the picture
  (`tests/text-image-source.test.ts`).
- A thumbnail is drawn outside a clamp's line budget, whole, and the clamp's estimate (`overflows`,
  `shared/turn-clamp.ts`) reads an image as its alt words, so a short message with an image has no "…" or Show more.

The words around an image stay as written. A one-line string RichText doesn't draw (a title, a label) reads an image as
its alt words (`imagesAsWords`).

## Pasted images

Every field whose words reach an agent takes pasted images through one component, `client/image-attach.tsx`
(invariant 97, `every-agent-field-takes-images`): Dispatch's task field and its note, the Assistant's reply box (Home's pane),
Home's search when it asks the Assistant, an agent's reply box in Home's detail pane, More context's ask (`MorePanel`),
a question's answer or note (`QuestionBody`), the brief card's answer and note, and Catch up's note to the card's
agent. Catch up's question and More context fields are `QuestionBody` and `MorePanel` themselves.

- **Desktop web**: a paste into the field (image items of the clipboard; a paste that is only images types no file name)
  or a drop on it adds images. The field takes a dashed accent outline while a file is dragged over it. Each image shows
  as a small thumbnail under the field with a remove ×; hovering a thumbnail names it and its size, and a click shows it
  larger in the release notes' viewer (`client/image-viewer.tsx`) so the right screenshot is checked before Send. A
  reply box (an agent's, the Assistant's) draws its thumbnails inside the composer, above the words.
- **Add image** (`AttachImageButton`): every field that takes images has one, from the same component. It opens the
  system file picker for the caps' types, several at once, the way Paseo's composer does on web (a hidden file input;
  Paseo's desktop app opens its system dialog for it). A one-line field or a reply box draws it among its own controls
  (`ImageField` `attach="inline"`: before Dispatch's ⌘V, beside a reply box's Send, at the end of Home's search while it
  asks the Assistant, named "Add image for the Assistant"); every other field gets a quiet "Add image" line under it and
  its thumbnails. At the cap a press opens nothing and says why on the field's line, as a refused paste does. No
  picker, no button: the phone app draws none (`PICKER_ON`).
- **Caps** (`shared/images.ts`): PNG, JPEG, GIF and WebP; 6 per message, 5 MB each (Claude's API limit), 20 MB in all.
  A paste past a cap is refused at once with the reason under the field ("6 images is the most one message takes.",
  "That image is 7.2 MB; the most is 5 MB." then "Nothing was added."), and nothing is added.
- **An image alone sends** (invariant `an-image-alone-is-enough`): `sendable(words, img)` is the one rule for whether a
  field can send: words or an image, no image still being read, and a recipient that takes them. `wordsToSend` fills the
  words with a plain line when there are none ("The answer is the attached image.", `imageLine` in `shared/images.ts`),
  so the agent, the chat card and every channel read a sentence. The answer field's placeholder turns from "Your answer
  (required)" to "Add words (optional)". After a failed send the image is back and the field is empty: `seedDraft`
  never types that line. On Home's search, Enter or the button under the thumbnails sends the images alone; Dispatch
  puts "Start from your image" on top of its rows, selected, for an image on the task field, and calls that work
  "From an image" and the time (`imageTitle`). A card with several questions gives the image to one of them, the one
  whose field it is drawn in: where it was added, or the last open field once that one closes; the others still need words.
- **A recorded answer shows its pictures** (`client/answer-images.tsx`): under the words of an answered question and an
  answered brief card, read once by id through `follow.answer-image`; a press opens the viewer. One that is no longer
  kept (`server/image-store.ts` `keep`: the newest 200, 100 MB in all) is a quiet "Image" chip.
- **Before Send**: when the first image is added, the field asks `follow.image-support` once for its recipient (cached
  per recipient for the session; a Reply asks about its item each time, since who answers it can change). A recipient that can't take images says so on the field ("Acme Agent can't take
  images; remove them to send.") and Send waits until they are removed. Never after Send.
- **Home's search** stays one line: a paste or drop on it while the Assistant is on adds images, drawn on their own line
  under the search row with "Sent with your ask to the Assistant.", or "Send as is, or type your ask first." and a
  Send button while nothing is typed.
- **Dispatch** keeps one set for the task field and the note; the thumbnails sit under the task field on desktop, and under
  the note on a phone-width web window, where the note's screen is the one showing.
  The source card ("Your words · 2 images", or "2 images" with nothing typed) and the phone bar's line count them, so what goes is on screen before the click.
- **A failed send keeps them** (`client/unsent-images.ts`): a field that sends puts its images (and a reply box its
  words) under its key before the call, and only a confirmed send takes them out. The model (`useImageAttachments`
  `keep`) starts with what is kept, so a reply box or Home's search opened again after a failure shows them, and a
  question's Retry (pending-answers, `answerImagesKey`) sends them again. Memory only, since images don't fit in
  localStorage: after a reload the unsent answer says how many images weren't kept. The brief card has one image set
  for its answer and note fields and draws its thumbnails under the last open one.
- **Phones (the native app)**: the plugin client has no image picker for plugin fields (`@getpaseo/plugin/client`'s
  attachment sources serve Paseo's own composer), so nothing is drawn and no space is kept.
- `tests/every-agent-field-takes-images.test.ts` classifies every TextInput in `client/`: agent-bound fields must be
  inside `ImageField`, every other field is listed with why its words never reach an agent.

## Opening links

Every link opens through `client/open-link.ts` (invariant `one-link-opener`). `openLinkQuietly(url, { workspaceId })`
is what a press does; components inside a workspace surface use `useOpenLink()`, which takes the workspace from the
nearest `LinkWorkspaceProvider`. A loopback link (`isLoopbackUrl`, `shared/link-open.ts`) opens in Paseo's browser in
that workspace when the desktop app gives the surface `navigation.openBrowser` (Paseo 0.18); `LinkBrowser` registers
it from every navigable surface, so links in timeline cards, sheets and popovers use it too. Anything else opens in the
system browser.

## Shared copy

- `shared/presentation.ts` is the PR status label and tone (`prPresentation`) and the Graphite link.
- `shared/errors.ts` turns RPC errors into the human part.

Tests: `tests/surfaces.test.ts`, `tests/mobile.test.ts`, `tests/presentation.test.ts`, `tests/settings-nav.test.ts`,
`tests/access.test.ts`.

Paseo shortcut compatibility: `shared/paseo-keys.ts` extracts bundle combos and expands Mod for both platforms.
`scripts/check-paseo-keys.ts` (`npm run check:paseo-keys`) manually packs the latest and beta server releases,
checks every search preset and modified Catch up/Home key, and lists collisions and additions to `PASEO_BOUND`.
Run it when Paseo ships, then review and refresh the snapshot union in `shared/search-key.ts`. A missing or
unreadable bundle fails the check rather than claiming compatibility. There is no schedule or CI network check.
Home’s search chip names itself on hover through `hoverTitle` (Follow-up draws the label; Paseo's desktop window draws no native `title`, invariant 1009).

## Slash commands

An agent's reply box (`ReplyBox`, every box whose target is an agent: the agent card, Home's item pane) lists the
agent's slash commands and skills for the `/` word at the caret, as Paseo's composer does (`client/slash-commands.tsx`,
pure logic in `shared/agent-commands.ts`, `activeSlash` mirrors Paseo's `findActiveSlashCommand`): a `/` at the start
of the box or after a space or newline anywhere in it, up to the caret, with no space, slash or quote in the name so far
(a path like `/tmp/app` or `and/or` never opens it). At the start it lists every command and skill; mid-message only
skills, as Paseo does. It filters by name as you type (a prefix first, then a later word's prefix, then anywhere) and
closes at the first space. ↑/↓ move (wrapping), Enter or Tab pick, Esc closes until the words change; ⌘↵ and ⇧↵ stay
the box's. Picking replaces only that word with `/name` (and a space when it ends the text), keeps the rest of the
message and puts the caret after it; Send sends the words as they are, which is how Paseo's composer passes a provider
command. The Assistant's box has no list.

- **One hook, one spot.** `useSlashCommands` takes the field's ref and listens for keydown on the field's own element,
  so while the list is open an Enter it takes (preventDefault and stopPropagation) never reaches a submit listener
  above the field. `ReplyBox` calls the hook once and draws `SlashCommandList` once.
- **Floats over the chat, never grows the card** (invariant 188, `the-slash-list-floats`). The list is drawn
  absolutely above the composer's top edge, so the card or pane keeps its size and the field stays put; best match
  nearest the words, at most six rows tall, then scrolling. Its height is capped to the room up to the nearest edge
  that clips it (the agent card, a scroll view, the visible viewport over a phone keyboard), measured while it's open
  (`roomAbove`; native measures the box in the window). When fewer than three rows fit above and below has more room
  (`roomBelow`: down to the scroll view or the viewport, past the agent card), it opens below the box instead
  (`listPlacement`), best match at the top; the agent card lets it out over the cards after it (`LetListOut`,
  `client/float-over.ts`, as it does for its ? hint), and ↑/↓ move the way the rows look (`arrowOnScreen`). It stays in
  the composer's tree, not a portal: a modal portal (`FloatingSurface`) would take focus from the field.
- **Never wakes the agent.** Paseo's `list_commands` loads an unloaded agent to answer, so `follow.agent-commands`
  asks only while the agent is loaded (`DaemonDirectory.confirmLoaded`) and otherwise answers with the last list the
  agent gave while loaded (`commands.json`, `server/agent-commands.ts`). An agent never seen loaded says "Commands show
  once this agent is running." The reply never waits on Paseo past `COMMANDS_REPLY_MS` (350 ms): a slower answer comes
  back `pending` with what is saved, the ask finishes and saves behind it, and the open list reads again every 1.5 s
  (at most four times) until it lands.
- **Instant after the first open.** The client keeps each agent's list for the app session and reads it again at most
  once a minute when the list opens; the worker keeps it five minutes (`COMMANDS_FRESH_MS`) before asking the agent
  again. Guarded by `tests/agent-commands.test.ts`.

## Open work survives a view rebuild

Paseo rebuilds Follow-up's view whenever the window crosses its compact breakpoint (768 px): a phone or tablet rotated,
a desktop window narrowed. Every component under the view mounts again, so state held in one is lost. What the developer
has open or typed lives in `client/kept.ts` instead: `useKept(key, initial)` is `useState` whose value lives in the
module, so a remount under the same key reads it back (memory only; a reload starts clean, but for the words of a review nobody has yet, which are
on the device too: invariant 1465.7). Keys name the place and the
thing (`panel:<workspace>:sheet`, `answer:<workspace>:<question>:words`, `ask:<workspace>`), so the side panel and the tab,
or two workspaces, never share one. Setting a value back to its initial one (a sheet closed, a draft sent) forgets it.

Kept: the PR, question, spec and Later sheets (the panel, Home's pane, the pill, the brief card, PR stats, What's new),
and the drafts in the question card, Your questions (ask and reply), Catch up's note, More context, Report an issue,
Dispatch's field, the spec sheet's fields, and Home's search and the sidebar filter. `tests/kept-state.test.ts` fails a
`useState` named like a sheet or a draft (`KEPT_NAMES`) unless it is listed in `EXEMPT` with why (Settings screens, the
phone-only peek sheet, Dispatch's highlighted row). The reply box's draft has its own store (invariant 173).

## Controls shown on hover

Invariant 287 (`a-hover-control-stays-under-the-pointer`). A control drawn only while the pointer or focus is on its row
(a resource row's …, a toast's hold on its timer, the agent peek staying open) reveals through `useHoverWithin` or
`hoverWithinProps` (`client/hover-within.ts`, its handlers pure in `shared/hover-within.ts`) on a View that holds the row
and the control, never through a Pressable's own `onHoverIn`/`onHoverOut`. React Native Web's Pressable hover is
contained: the pointer entering a Pressable inside or over the hovered one runs the outer one's `onHoverOut`, so the
control vanished as the pointer reached it, and with it gone nothing brought the hover back (2026-12-06, a resource
row's Unpin). DOM `mouseenter`/`mouseleave` never fire between an element's descendants, and focus counts until it
leaves the View. `tests/hover-reveal.test.ts` lists every Pressable `onHoverOut` left in the client with why nothing it
takes away can be under the pointer.

## Icons say what they are

Invariant 1009 (`an-icon-says-what-it-is`). A control whose face is only an icon (a ×, a gear, a source's mark in the
Assistant's row, a status glyph) says what it is: `{...hoverTitle(label)}` (`client/hover-title.ts`, the DOM side pure
in `shared/hover-title.ts`) sets the node's `title` on desktop and shows the same text on a long-press where there is
no hover (`showLabel`, `client/label-store.ts`; `client/label-tip.tsx` draws it on native, standing against the pressed control: `labelPlace` puts it under it, or above it
with no room, inside the window, touching within 3 px; on the web one element at the end of the body, above every layer; on
native the topmost `LabelHost`, which every `Layer` and `ToastHost` mounts; never a toast, so it can't push out an
Undo); with no words it returns no `onLongPress`; the same words are its `accessibilityLabel`. React Native Web drops a `title` prop on a Pressable or
View, so it is set on the node through a callback ref; it is not a hook, so it works in a list's `map`. `IconButton`
always carries it, and `SmallButton` and `Segmented` in their icon-only forms. The Assistant's source icons read
`sourceTip` (`shared/source-display.ts`): the source's name, its server's when they differ, what the Assistant reads
there and its state; a server no product or recipe names wears an icon from a word in its name or its first letter,
so two of them never look alike. `tests/icon-hover-label.test.ts` parses every client file and fails on an icon-only
pressable (no words always drawn: a word behind `&&` doesn't count) without `hoverTitle` or an accessibility label,
with a short allow list (the hint ?, a PR link's preview) that says why. A control with an `accessibilityHint` shows that hint the same way (`withHint` in
Follow-up's own `Pressable` and `Text`, `client/text.tsx`), after the label when it is icon-only, unless it passes
`hintTitle={false}` because it opens its own preview on hover; `FooterLink` in the pill popover requires a hint.

## Cut lines on hover

Invariant 258 (`a-cut-ask-line-shows-itself-whole`). A Needs-you ask line or an option chip cut with "…" shows its whole
text in one card on desktop web: `useLineHover` (`client/line-hover.tsx`) on the row (Home's `Row` in
`client/home-list.tsx`, which is also the sidebar view's, and the workspace view's `IndexRow`) and on each option in
`ChipLine` (`client/row-chips.tsx`, label, Recommended and consequence). It opens on the peek's timing (`peekStep`)
only when `isCut` says the text is cut, sits where `lineCardPlace` (`shared/line-hover.ts`) puts it, and draws nothing on
touch. A line's card is skipped where the row already peeks (Home's question card or agent turn); an option's card shows on
every desktop row and closes the row's peek as it opens (`usePeekClose`, `client/turn-view.tsx`). The card is plain DOM on
`document.body` (`buildCard`), since React Native Web offers no non-modal portal, a modal one traps focus, and `position:
fixed` inside the sidebar is caught by Paseo's transformed container. A wrapped chip line's lines
sit `CHIP_ROW_GAP` apart (`shared/row-chips.ts`). A row's title line is the row's (invariant 275): every `ChipLine` says how tall the row's content over it is
(`above`); a chip's slop reaches down only (`CHIP_SLOP_DOWN`: 12 px on touch, so a phone chip is 44 px), never up into
the text, and `chipLineTop` keeps a single chip line `CHIP_CENTRE_MARGIN` below the row's centre. A wrapped line adds no
room, so on a wrapped row a centre press can land on a chip; the title line opens the row. Every hook in a component runs before its first early return (invariant 277; `tests/hooks-before-return.test.ts` sweeps
`client/`; no lint runs here): ChipLine's held-pick branch once returned before two `useRef` calls and blanked Home
(React #300) when an option was picked.

A chip that starts work (`starts`, the Assistant's cards) starts it only when its label says all that the card would have
said before the press (`chipActs`, invariant 1472, `a-chip-starts-what-it-says`): the label is drawn whole, its option has no line under it,
the card has no text above its options, and its question only repeats the title. Else a press opens the card
with that option already picked (its draft, client/question-draft.ts), so the next press is Start it; opening sends nothing.
When the Assistant's chat or panel on screen shows that question already, no second card opens: `showAsk`
(`client/ask-in-sight.ts`) scrolls to the card there, with the option picked, and puts the focus on its Start it. In sight
means the list it scrolls in is drawn and on top; a closed, hidden or covered chat, another chat, or one without the
question opens the card, and so does the phone app. The label
takes the room it needs in `fitChips`. On a phone the first such chip that doesn't fit one line has the row's whole
width and two lines (`tall`), and one that is judged to fit is drawn without a line limit, so it is never cut; a longer label opens the card. An ordinary option's chip answers as before. The Assistant's own row
(`OverseerRow`, `overseerRowState`) has its first open ask's chips, on Home and in the sidebar view: the same `ChipLine`,
the same wait of 6 seconds with Undo.

## The agents pill

Invariant `the-agents-pill-counts-the-whole-tree`. One Follow-up pill per chat with subagents counts **every agent
under it, at every depth**, in Paseo's words, marks and order (needs input, failed, working, waiting; "9 subagents"
once nothing is happening), and opens the whole tree. Paseo's own subagents pill counts direct children only, so a
permission prompt two levels down shows nowhere above the composer without it.

- **The label** is the most urgent state within Paseo's plugin-pill cap (`PILL_LABEL_MAX`, 14 characters):
  "2 need input" (this chat's own ask counts as one more needs input), else "4 working". On a Paseo whose
  `ComposerPill` takes `segments`, the replacement pill draws the ask and every state with Paseo's marks ("Decision ·
  ● 1 needs input ◌ 4 working"); an older host ignores `segments` and shows the label. The accessible name and phone
  sheet title: "Decision 4m · Agents: 1 needs input, 4 working" (`pillTitle`).
- **Counts cost no request**: `follow.inbox-list`'s `subagents[id].states` (`subagentCounts`, `server/inbox.ts`),
  read from the directory snapshot the worker holds (invariant 316).
- **Two ways in, one pill**:
  - Default (Paseo's subagents pill on screen): Follow-up's own pill (`client/pill.tsx`) carries the tree under its ask
    and shows only when something needs the developer: this chat's ask, or an agent anywhere below needing input
    (`pillShown`). It never repeats counts Paseo's pill already says.
  - On a Paseo that lets a plugin pill stand in for its subagents pill (`addComposerPillItem({ replaces: "subagents" })`,
    feature-detected by `replacesSupported`), Follow-up offers one (`contributeAgentsPillItem`, `client/agent-tree.tsx`).
    Paseo mounts it only where the developer picked it (Settings → Chat → Subagents pill), in the subagents slot, so a
    mount is the pick; Follow-up's own pill steps aside in that chat (`Replaced`). Off by default; offered once: a line
    in Settings → Display → Chats (`AgentsPillSetup`) and a dismissible line in the tree, kept per
    developer (`agents_pill_offer`, invariant 500).
- **The tree** (`AgentTreeSection`), right under the ask and above its moves (while moves follow, only its first `ROWS_ABOVE_MOVES` rows (3 in the desktop popover, 4 on a phone), then "Show N more", naming any live agent it holds back ("· 1 working"), with Archive finished waiting until it opens, so the moves stay on screen): "Agents · 1 needs input · 4 working" (just "Agents" on a phone, where Paseo titles the sheet with the pill's title, which already says the counts: `treeHeading`; the stand-in item's sheet is titled "Follow-up", so its heading keeps them), then each agent: Paseo's mark, its title (the name its parent gave
  it, never an invented role), its workspace when it isn't this chat's, background work, its age, and one line on what
  it is doing. Siblings sort by the most urgent state in their branch, then latest activity; a finished branch folds into its root, done leaves past
  three fold into "N more done" (`treeRows`); indent stops at four levels. Archive N finished archives through Paseo's
  client API. A row opens the agent's own chat (`openAgentChat`, `client/open-link.ts`), else Follow-up's reader.
- **Lines** (`server/agent-tree-lines.ts`): sources 1-4 are `workOf`'s (work Follow-up sent, the stated milestone, the
  owned task, the one open PR), so the tree, the panel and Home agree; else the first sentence of the latest reply from
  the transcript's last 64 KB on disk, or, with no transcript on disk, from a loaded agent's own timeline tail (the
  directory refuses an unloaded one; re-read only when its activity time moves) (lead-ins dropped, 80 characters); else
  the state. Read only while the tree is
  open (every 15 s), at most 60 rows, cached by file, size and mtime: a refresh is a `stat` per row. No model call and
  never the daemon (invariant 1).
- **Agents**: `agent_tree` reads the same tree (docs/rpcs-and-tools.md).
- Not yet: the hover peek on a row inside the popover, a row menu (Open, Archive), and Claude Code's in-process
  subagents (Paseo doesn't expose them to plugins).

## Agent peek

Invariant 137 (`a-peek-is-bounded-and-never-wakes`). Resting the pointer on an agent's line for 350 ms, or focusing it,
shows that agent's current turn beside it: the panel's agent lines (under the line), Home's desktop rows and the
larger view (beside the row). On a phone, a tap on a panel line opens the same turn in a sheet with one Open chat
button. A click still opens the chat.

- **One fold, one component.** `shared/turn.ts` `foldTurn` turns timeline or transcript items into the chat's rows
  (your message, a run of steps folded like Chat Polish's merged row, the reply, tasks, notices, errors), bounded to
  `TURN_ROWS` rows; `fitTurn` cuts it further for narrow surfaces. `client/turn-view.tsx` `TurnView` draws only the
  rows, so the peek and the workspace view's Chat section share them; `useTurn` reads it (live when loaded, the saved
  transcript through `follow.agent-turn` when not) and `turnSource` writes "Saved chat · last active 3h ago".
- **A note from another agent is its own turn** (invariant 892, `a-note-from-another-agent-is-its-own-turn`). A turn starts
  at a message in either shape (`itemStep`, `shared/home.ts`): the developer's or a marked note (a user message with
  Paseo's trailing `<paseo-message kind="agent-message" …/>`), or Paseo's live projection of a note, an `agent_message`
  tool call. Either one is a "From <agent>" row and ends the reply before it, so the agent's replies on either side
  are never joined; only streamed chunks of one reply are. The projected shape has one recogniser,
  `isAgentNote` (`shared/message-sender.ts`), which the inbox classifier, the turn-timeline cursor, Home's tail and
  linked-item extraction also ask. Guarded by `tests/agent-note-turns.test.ts`.
- **Timeline already on screen.** `shared/peek.ts` `timelineOnScreen` is the one predicate: an agent marked by a
  surface (`useMarkTimelineOnScreen` in `client/on-screen.tsx`: Home's detail pane for its selected row, the
  workspace view for its selected agent) or the chat beside the caller. Such a line has no peek.
- **Timing.** `peekStep` is a pure state machine: 350 ms intent to open (a line crossed on the way to the open peek only
  arms a takeover, which needs the same rest), 150 ms grace to close, and a peek showing a permission stays once the
  pointer entered it. Esc, a click outside or a scroll that moves the line closes it. From a focused line, → (or
  Alt+↓) moves focus into its open peek; Esc there closes it and returns focus to the line. Timers use
  `performance.now()`: wall time can jump, and the screenshot harness freezes `Date`.
- **Closing never waits on one event or one timer** (invariant 151). The one timer ticks only once its deadline has
  passed on the clock (`peekWait`), since browsers fire `setTimeout` up to ~1 ms early and an early tick changes nothing.
  While a peek is open or arming, `PeekHost` reads the
  pointer from the document (`pointermove`, once a frame, and every 400 ms for a pointer at rest) and hit-tests it
  against the open line, the arming line and the peek (`pointerWhere`); the `pointer` event drives `peekStep` like
  enter and leave, and gives back the same state when nothing changes. Focus on the line or in the peek holds it.
- **Where it draws.** `PeekHost` draws it with `FloatingSurface`'s nonmodal mode inside the host's own box, not the
  modal portal: React Native Web's Modal traps focus (it focuses itself on open and pulls outside focus back), which a
  hover-opened peek must never do. So the panel's peek opens under the line (wholly above it when it doesn't fit
  below), within the panel; beside-the-row falls back to that when the row leaves no 440 px beside it.
- **Live data.** A loaded agent's timeline is read client-direct (tail 60, re-read at most every 400 ms on its
  updates; on Paseo 0.15, with no timeline subscription, re-read every 2 s while open). One subscription per open
  peek, closed with it.


Invariant 134 (`menus-stay-visible`): `client/floating-surface.tsx` is the shared overlay for row menus (including
panel More), sort, repository review choices, Catch up's keys, Later and More context. `shared/floating.ts` places
it in viewport coordinates, flips at edges, shifts it inside the visual viewport (including keyboard/zoom offsets),
and limits its width and scrollable height. An offscreen anchor still produces an onscreen menu.

The old row overlay measured a fixed containing block, not the visible sidebar slot. The installed host renders
its footer after `SidebarViewSlot` as a sibling; Vitals contributes a normal footer row with no elevated z-index.
A transformed ancestor changes
that containing block, and the host sidebar can clip its descendants and paint its footer above them. A local z-index
cannot escape either boundary. The shared React Native Modal portals to the document body on web, retaining plugin
context and drawing above host chrome on sidebar, panel, Home and main tabs. The probe remains with the opener and
is remeasured on window/visual viewport resize, opener resize and captured scroll; listeners and observers exist only while open.
Each popup links to its opener probe (`floatingScopes`), so Catch up keeps its scoped More context shortcuts across
the portal without claiming another surface's popup. A hidden opener closes its popup. Native uses the same Modal
and its own scroller, outside a host sheet's gesture context. Host-owned modals/popovers
and inline sheet bodies keep the host's positioning. Use this shared component for future custom popovers.

The workspace view's tab (`follow-up-view`) receives the same `HomeSources` as the side panel, so its existing shared
More menu is available and uses the same bounded portal on the main tab.

Web Escape is handled on keydown. React Native Web's modal keyup callback is disabled so the same Escape cannot
back out of a row confirmation and then close its restored menu. Native hardware Back still closes the modal.

Keys help uses `modal={false}`: it stays a nonmodal ARIA dialog so Home's keyboard walk keeps working. Without a
public context-preserving nonmodal portal, it is clamped to the intersection of its pane and the visual viewport
and scrolls there, instead of drawing into host chrome. Action menus and popovers retain the modal portal.

## Sidebar rows

Follow-up adds up to four rows at the top of Paseo's sidebar (invariants 332, 333 and 429; `client/sidebar-rows.tsx`,
`shared/sidebar-rows.ts`):

| Row | Opens | Display field | Icon |
| --- | --- | --- | --- |
| Follow-up | Home, Needs you first (`sidebarItem`, `client/live.tsx`) | `enable_follow_up_sidebar_row` (2.8: `showSidebar`) | `FOLLOW_UP_ICON` |
| Catch up | Catch up, full width (`contributeCatchUpRow`) | `enable_catch_up_sidebar_row` | Layers |
| Dispatch | Dispatch (`contributeNewRow`, `client/new-entry.tsx`) | `enable_new_sidebar_row` | ClipboardPlus (`NEW_ICON`) |
| Pull requests | the Pull requests page (`contributePrsRow`, `client/prs-entry.tsx`) | `enable_prs_sidebar_row` | GitPullRequest |

- **One place to switch them:** Settings → Display → Sidebar, a card with a live picture of the
  sidebar beside a switch per row (`SidebarRowsCard`). Each is a host-scoped Display field, on by default, live on
  every device, and `set_display` sets it. Dispatch's tab keeps its own switch and points here; Pull requests' tab only
  points here. With Dispatch or Pull requests off, that row's switch is disabled and says where to turn it on. Every
  row registered with `addSidebarHeaderItem` is listed in `SIDEBAR_CARD_ROWS` with its field, and
  `tests/sidebar-rows.test.ts` fails on one that isn't.
- **Off removes only the row.** What it opens stays reachable: Home from ⌘K's "Follow-up: Home", the search key and
  Back to Home; Catch up from Home's button and ⌘K; Dispatch from Home, its key and ⌘K; Pull requests from Home's header icon and ⌘K.
- **Paseo owns order and per-device hiding.** Paseo 0.20's Settings → Sidebar lists every row, Paseo's and plugins',
  with up/down and a switch, per device. A plugin can't read or set that order or open that page, and it lists every
  plugin row with one shared icon, so each Follow-up row's title names its owner (`ownedTitle`: "Follow-up: Catch up")
  and each draws a plain icon no other Follow-up surface uses (`ROW_ICONS`). **One feature, one icon:** Dispatch's is
  `NEW_ICON` (ClipboardPlus, `shared/new-name.ts`) on its row, Home's Dispatch buttons, ⌘K and its Settings tab, so
  Plus stays Paseo's New workspace alone. Candidates checked against Follow-up's icons and Paseo's app: Send (Send and
  the Sending section), Plus (Paseo's New workspace), SquarePen (Paseo's New agent), ListPlus (Merge's queue button),
  SquarePlus (Paseo's file changes), CopyPlus (Paseo's file menu), CirclePlus (Plus again); tool and magic metaphors
  (Pickaxe, Hammer, WandSparkles, Rocket) are out. ClipboardPlus, adding a task, is used by neither.
- **The count shows once** (`countRow`): on Catch up while its row is on, else on Follow-up's. Both read the same Home
  counts (`useHomeCounts`, invariant 249), and so does the card's picture. With nothing to catch up on the Catch up row
  stays, without a count, and opens Catch up's "Nothing needs you" end.
- **Follow-up's mark on its rows** (invariant 429, `client/sidebar-mark.tsx`): Catch up, Dispatch and Pull requests
  draw through `OwnedSidebarRow`, which adds Follow-up's glyph (`FOLLOW_UP_ICON`), so they read as Follow-up's beside
  Paseo's own rows. Follow-up's row needs none: its icon is the glyph. The mark is a faint 12 px glyph last in the
  row's trailing slot, after any count or key, one column down the rows (a corner badge on each row's icon was tried and
  dropped: at sidebar size it read as a scribble and its cut-out ring couldn't match hover or active). Settings'
  picture of the sidebar draws the same mark.
- **One row is lit at a time** (`followUpRowActive`): Catch up is Home's screen with `view: "catchup"`, so while the
  Catch up row is on that view lights Catch up's row only; with it off, Follow-up's row stays lit for Catch up.
- **Every count comes from one function** (`sidebarBadges`): the four rows and the one row's buttons draw the same
  numbers, so they can't disagree.

### One row

Display `sidebar_rows` (unset is one row, the default since 2.9.1; `"four"` keeps four; `one-sidebar-row`,
`client/one-row.tsx`) swaps the four items for
one. Follow-up's own item (`follow-up-overview`, the same id, so Paseo keeps its place and its per-device hide) draws
`OneSidebarRow`; Catch up's, Dispatch's and Pull requests' items are unregistered (`rowRegistered`), so Paseo's Show
menu and Settings → Sidebar list one Follow-up item instead of four.

- **The buttons** sit in the row's trailing slot (`SidebarRow`'s `trailing`, which presses on its own): one per row
  that is on, in the four rows' order (Catch up, Dispatch, Pull requests), then Settings (`oneRowButtons`). Each row's switch and feature still decide: Dispatch
  off, or the Pull requests page not offered, takes its button. Each keeps its row's icon (`ROW_ICONS`).
- **Counts** sit on the button's corner, so the row never changes width: Catch up's Needs-you count (amber) and Pull
  requests' Needs your review (muted, amber once one waited over a day; none while that section is hidden on the page). With no Catch up button the count sits on the
  row, as in four rows (invariant 333).
- **What's open is lit** (`oneRowLit`): Dispatch while it is open, Pull requests while its page is on screen, Catch up
  for Home's Catch up view, else the row for Home. Settings is Paseo's screen, which a plugin is never told about, so
  its button is never lit.
- **Names:** each button's name is its accessible label (with its count), its hover title on desktop web (hover also shows it in place of the row's name at once), and on a
  long-press it replaces the row's name for `ONE_ROW_NAME_MS` (a phone has no hover).
- **Size:** 28 px buttons on desktop, 44 pt targets on a phone, four of them beside Follow-up's name in the drawer.
- **Host API:** `addSidebarHeaderItem` with Follow-up's own `Component`, `SidebarRow`'s `trailing` slot and the
  item's `openScreen` and `currentScreen`, all in Paseo's plugin types since 0.15. Nothing here needs a newer Paseo,
  and nothing reaches into Paseo's own sidebar settings, which a plugin can't read or change.

## Workspace labels

Paseo's workspace labels (a dot and a name: one the developer set, or one another plugin set, such as a "Deferred"
label while some agent in the workspace has messages scheduled) describe the whole workspace, never one ask
(`an-item-row-never-shows-workspace-labels`). `shared/home-arrange.ts`'s `itemRow` says which rows are items: a
Needs-you or Updates row, whose line is an ask or an update. `rowDetail` leaves labels off those rows in every layout,
so a label never sits beside a question and its PR where it would read as their state. The workspace's own row (any
other group) and its header (`client/header.tsx`, `client/view-r-header.tsx`, fed by `useWorkspaceLabels` from Paseo's
workspace list, no read of its own) show them. Each label is `WorkspaceLabel` (`client/workspace-labels.tsx`): on hover
it says what it is (`workspaceLabelTip`, `shared/workspace-labels.ts`, the same `hoverTitle` rule as invariant 1009),
and a phone long-presses the header's label for the same words. Paseo's label catalog keeps only a name and a colour,
so the tip says "Workspace label"; once Paseo records who set a label, the tip should name it.
Guarded by `tests/workspace-labels-off-items.test.ts` and the status invariant of the same id.
