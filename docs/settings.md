# Settings, onboarding, release notes and trust bypass

## Where settings live

| Setting | Stored in | Code |
| --- | --- | --- |
| Display (header button, the sidebar rows: Follow-up, Catch up, Dispatch and Pull requests, composer pill, cards in chats, inbox, closed-PR flags, brief nudge, Summaries, Assistant, ranker, trust bypass, Home's order) | Paseo host settings document `display` (`displayPreferences`). It's host-scoped and keeps older saved sidebar values. | `shared/display.ts`, `client/display.tsx`, `client/display-store.ts` |
| Question mode | host settings `questionPreferences` | `shared/questions.ts` |
| General → Help: where Follow-up's reports go (`reportWorkspaceId`) | `state.json` | `server/report-local.ts`; RPCs `follow.report-destination`, `follow.set-report-destination` ([report-issue.md](../docs/report-issue.md#reports-to-a-workspace)) |
| Following, projects, per-workspace exceptions; its Advanced section: the active window (`activeWindowDays`) and repairs at once (`maxAutoSends`); Finished workspaces: the weekly archive review (`archive_review`, absent is Off) | `state.json` | `shared/settings.ts`; RPCs `follow.follow-settings`, `follow.set-follow-settings`, `follow.project-settings`, `follow.set-project-tracking` |
| Agents (incl. Dispatch, role `dispatch`) and Wait | `agents.json` | [ai-roles.md](ai-roles.md), [wait.md](wait.md) |
| How PRs ship | `pr-workflow.json` | [prs.md](prs.md) |
| PR statistics (which repositories are on, window, team filter, hidden people, clock, GitHub share) | `stats.json` | [pr-stats.md](pr-stats.md), `client/pr-stats-settings.tsx` |
| Reviewers | `reviewers.json` | [prs.md](prs.md) |
| Dispatch: Dispatch's actions (order, shown, edits), team rules, bases per project, the no-team rule | `dispatch.json` (with Dispatch's records) | [dispatch.md](dispatch.md#settings), `client/new-settings.tsx` |
| Morning brief: this week's plan link and the Linear queue (states, sweep time, since, time zone, workdays) | `morning-brief.json` | [morning-brief.md](morning-brief.md#settings) |
| View state: settings category, settings folds, Home group folds, What's new "seen" | Paseo 0.16 device settings document `follow-up-view`, with localStorage as the first-paint cache; on 0.15, localStorage (memory on the phone) | `client/view-store.ts`, `shared/settings-nav.ts` |

- **The Follow-up sidebar row** is the Display field `enable_follow_up_sidebar_row` (2.9; 2.8 called it `showSidebar`).
  The host moves a saved `showSidebar` to the new name once, on start (`followUpRowMigration`), every reader goes
  through `followUpRowOn`, and `set_display` still takes `showSidebar` for a release.
- **One sidebar row** is the Display field `sidebar_rows` (`"one"` or `"four"`; unset is one row, the default since
  2.9.1; one of yours in settings sync): Follow-up's row with the other rows as buttons ([client.md](client.md#one-row)).
  Settings → Display → Sidebar's first choice writes it; while Follow-up's row is off the
  sidebar shows the rows that are on and the choice waits for that row (`oneRowOn`, `oneRowChosen`);
  a row ticked or unticked there meanwhile keeps a saved choice, and saves `four`, as it is shown, when nothing is saved;
  `set_display` sets it with `{ values: { sidebar_rows: "four" } }`, and still takes 2.9.0's
  `enable_one_sidebar_row` (true one, false four) for a release. 2.9.0's key had a schema default of false, which
  Paseo wrote to disk on any Display save, so it couldn't tell a choice from the default; it is dropped on read.
- **Booleans** use positive `enable_` names. Fields only ever gain defaults, so documents saved by older versions
  keep parsing.
- **A new field has no schema default** (invariant 1107, `display-defaults-stay-unset`). Paseo's settings store saves the
  schema's output, so a `.default()` is written to disk the first time any Display field is saved and can never be
  changed later. A new field is `.optional()`, and its reader decides what unset means (`oneRowOn`, `followUpRowOn`,
  `rankerEnabled`). `tests/display-defaults.test.ts` holds the fields that had a default before 2.9.1 to that list.
- **Home's order** is the Display field `home_sort` (absent until first chosen, read as Priority), and **the sidebar
  view's** is `sidebar_sort` (2.6), so the sidebar can read Recent while Home reads Priority. Each surface's Display
  menu Sort writes only its own key, and each is the same on every device. The first client to read a document with
  `home_sort` and no `sidebar_sort` copies one into the other, once (`homeSortSync`), and a write while the other is
  still unset stores what that surface shows (`sortPatch`), so nothing changes until the developer changes one.
  `set_display` with `{ values: { home_sort: "recent" } }` sets both until the sidebar's order is set apart; `sidebar_sort` sets the sidebar's.
- **Each list's Active filter** (invariant 294) is per surface like the sort: Home's is the Display field `home_active`,
  the sidebar view's `sidebar_active` (`any`, `1`, `7` or `30` days; absent reads `any`). Each surface's Display menu
  Active, and Settings → Display's two rows, write only that surface's key; neither is ever seeded from the
  other. It hides only Waiting and Quiet rows last active before the window (`activeAt`: the newest agent turn, message
  to an agent or Paseo workspace activity, never Follow-up's own `updatedAt`); Needs you, Older, Sending, Working, Later
  and pinned rows always show (`keepsAnyway`), so badges and phone counts never move. The line above the list says how
  many it hides, and Show all clears it; under a filter it follows the filters on the line ([needs-you.md](needs-you.md#filters)). Search ignores it. `set_display` sets either key alone.
- **How Home's list is arranged** is the Display field `home_view` (`shared/home-arrange.ts`): grouping
  (`status`, `project`, `none`), title (`title`, `branch`), show (`branch`, `project`, `pr`, `labels`, `time`),
  `projects`, `hosts` and `labels` (the Project, Host and Labels filters, [needs-you.md](needs-you.md#filters)), and `show_background`. The Display menu on Home and in the sidebar view writes it;
  `set_display` takes a partial one (`{ values: { home_view: { grouping: "project" } } }`). A saved `home_sort` of
  `project` (the old By project) is read as grouping Project with Priority and written back once.
- **Home's right pane width** is the Display field `home_detail_fraction`: the pane's share of Home's width, 0.2 to
  0.8, absent until first dragged (read as 0.42). Dragging the divider (or moving it with the keyboard) writes it once,
  on release, through `writeDisplay` (`shared/display.ts`); `set_display` sets it with
  `{ values: { home_detail_fraction: 0.5 } }`, and the Display feed brings an agent's change to an open Home.
- **Catch up's queue rail width** is the Display field `catch_up_rail_fraction`: the rail's share of the Catch up
  screen on a desktop, 0.16 to 0.5, absent until first dragged (read as 0.28). It saves the same way as Home's right
  pane; `set_display` sets it with `{ values: { catch_up_rail_fraction: 0.3 } }`.
- **The Pull requests pane width** is the Display field `prs_pane_fraction`: the open PR's pane's share of the page,
  0.3 to 0.75, absent until first dragged (then the pane follows the window, `prPaneFraction`). **A review session's** is
  `review_pane_fraction`, 0.4 to 0.95 (absent: the list is 288 px). **The workspace view's
  list width** is `view_index_fraction`, 0.15 to 0.5 (absent: `indexDefaultFraction`; before 2.10 it was kept per
  device, and that share still seeds it). Both save the same way as Home's right pane.
- **Every divider is saved** (`every-divider-is-saved`): each draggable divider is a `DisplaySplit`
  (`client/display-split.tsx`) with its own field in `SPLIT_FIELDS` (`shared/split.ts`). A drag saves once, on release,
  and this device keeps the last share as its first-paint seed (`readSplitSeed`, `shared/settings-nav.ts`), so a reload
  draws the saved share from the first frame; the host's value wins once read (`splitFraction`).
- **Opening a workspace** is the Display field `open_workspace_on`: `view` (the default when absent) or `chat`. A row in
  Follow-up's sidebar list and Home's Open open the workspace's view as a main-area tab (`follow-up-view`) or its
  main agent's chat; Cmd/Ctrl-click opens the other one (`rowOpens`, `shared/display.ts`). Enter on a Home row still
  opens the chat (invariant 57). Settings → Display → Opening picks it; `set_display` sets it with
  `{ values: { open_workspace_on: "chat" } }`.
- **What the header button opens** is the Display field `header_button_opens` (invariant 352): `view` (the default
  when absent) opens the workspace view as a tab in the main area, and `side` docks it in the side panel beside the
  chat. A second press goes back to the tab that was in front, else the view's neighbour in its pane (`view`), or hides the side panel (`side`), as Paseo's own
  side panel button does (`pressHeader`, `shared/header-press.ts`, on Paseo 0.19's workspace layout; older Paseo opens
  on every press). Follow-up's list as Paseo's sidebar view isn't a choice: Paseo lets a plugin register a sidebar view
  but not switch to it. Settings → Display → Opening, The button in a workspace's header opens, whose last
  choice is no button; `set_display` sets it with `{ values: { header_button_opens: "side" } }`.
- **How the Pull requests pane lists files** is the Display field `prs_files_view` (invariant 434): `list` (the default
  when absent) or `tree`. All, every diff in one scroll, is the view choice `prs_files` over it, because 2.11 refuses a
  Display document with a value it doesn't know in the field. The pane's switch writes both, `display_settings` reads one
  answer (`list`, `tree` or `all`), and `set_display` takes any of the three:
  `{ values: { prs_files_view: "tree" } }` ([prs](prs.md#the-pull-requests-page)).
- **Choices kept on Follow-up's pages** are the Display field `view_choices` (invariant 500, `shared/view-choices.ts`,
  `client/view-choice.ts`): the Pull requests page's repository (`prs_repo`) and its List / Stats tab (`prs_view`), whether it hides
  Paseo's own sidebar (`prs_sidebar`: `hidden`, the default, or `shown`), Files' All view (`prs_files`), in one column (`prs_diff`) and over the whole page (`prs_files_width`), the archive review left open in Needs you
  (`archive_review_open`, that review's id), PR
  stats' period (`stats_period`) and sort (`stats_sort`), and Follow-up activity's period (`usage_period`). Each is
  absent until the developer picks one, saved on the host so a reload, an update or another device opens the page the
  way it was left. A link's own params (a repository, a period, a sort) apply to that visit only and never write here,
  and a saved repository with no open PRs reads as all repositories. `set_display` merges it, and null forgets one:
  `{ values: { view_choices: { stats_period: "30d", prs_repo: null } } }`.
- **Language** is the Display field `language` (invariant 199, [translations](translations.md)): `app`, Same as Paseo
  (the default when absent), or a language Follow-up ships, each listed in its own name. It changes only Follow-up's
  screens. Settings → General → Language picks it, a row shown only once Follow-up ships a second language (with
  English alone a picker has one real choice; `languageRowShown`); `display_settings` lists the choices as `languages` and
  `set_display` sets it with `{ values: { language: "en" } }`, refusing a language Follow-up doesn't ship.
- **New workspace overview** is the Display field `enable_workspace_view_beta` (default off): the workspace view as
  an index and a reader ([client](client.md#the-new-workspace-view-beta), invariant 220). Off draws the view as before.
  Settings → Display → Opening; `set_display` sets it. The 2.7 betas' keys
  (`enable_new_workspace_view`, `use_previous_workspace_view`) are never read, so an update starts with it off.
- **Show Follow-up beside a chat** is the Display field `enable_dock_beside_chat` (default on): every chat Follow-up
  opens (a sidebar row on the chat setting, Home's Enter and Open, Open chat in the workspace view's More and its tab)
  docks the workspace view in the side panel beside it; off opens the chat alone (`rowOpenSteps`' `dock`,
  `dockBesideChat` in `client/open-steps.ts`). Settings → Display → Opening, under the select.
- **Open pull requests beside the view** is the Display field `enable_pr_beside` (off when absent, `prBesideOn`): a PR
  you press opens in a panel beside the view it was named in ([prs](prs.md#a-pr-beside-its-context)); off, it opens the
  Pull requests page or its sheet as before. Same place in Settings; it can't be turned on while the Pull requests
  feature is off. `set_display` sets it.
- **Screenshots and reports from agents and Keep the questions you ask** (Settings → Display → Chats; until 2.7 a card under Agents → Questions) are the switches that take a 2.6 feature away from agents
  (`settings-turn-features-off-for-agents`, invariant 193): `enable_cards` (cards in the workspace view, `show_card`)
  and `enable_chat_questions` (a question asked in an agent's chat lands in Your questions, `note_question`), both on by
  default. Off, the tool is never listed or callable (`featuresOff` in `shared/agent-text.mjs`, read by `toolList`,
  the native attach and the per-call check) and the words about it leave the workspace text and the bridge's
  instructions, so it costs no tokens. The worker writes both into `brief.json` for the hook and the bridge. A session
  keeps the tool list it opened with, but a call after the switch is turned off returns `featureOffError`, and the
  changed workspace text reaches the agent once (`changedInstructions`). Cards off also draws no card, no link to one
  and no spec card (`useCardsOn`); the saved cards stay and come back when it's on. `/ask` and asking from the panel or
  Home don't use `note_question` and keep working.
- **Summaries** is the Display field `enable_summaries` (default on), the switch on the Summaries row in Settings →
  Agents and setup (`SWITCH` in `client/job-rows.tsx`). Off is fully off (`off-means-fully-off`, invariant 242): no
  Summary job on any path, nothing drawn (the line under the title shows the goal, as before a sentence exists), no
  Rewrite summary, and `workspace_about` is taken from agents (`FEATURE_TOOLS`). The row says what it costs
  (`ROLE_COST`): up to 6 short calls an hour and 60 a day.
- **Cards in the chat** is the Display field `enable_chat_cards` (default on), Settings → Display → Chats:
  the card at the end of an agent's turn (`BriefTimeline`'s append) and Follow-up's chat transformers (repairs,
  answers, Done, created agents, tool rows; `chatCardsOn` in `client/display-store.ts`). Off, the worker appends nothing and
  chats show Paseo's own rows; a card a later feature adds to chats asks `chatCardsOn` too. `set_display` sets it.
- **Settings → Display is grouped by what a switch touches** (`client/display.tsx`): Sidebar (one row with buttons or a row
  each, which of them, and Follow-up as the whole sidebar; setup draws the same rows with a live picture over them,
  [client.md](client.md#sidebar-rows)), Chats (what needs you above the message box, cards, screenshots and reports,
  the questions you ask), Opening (what a workspace opens on, its header's button, Follow-up beside a chat), Home and the
  sidebar list (a row for each agent, finished workspaces, and how far back each list goes in one fold) and New, still
  changing. The header button is one choice: what it opens, or no button.
  A refused save is said in a toast (`useDisplaySettings`): the page is longer than a phone's screen.
- **Search from anywhere** is the Display field `search_shortcut`: `mod-shift-k` (⌘⇧K on a Mac, Ctrl+Shift+K elsewhere; the
  default when absent or saved as the retired `mod-slash`), `mod-shift-h` or `none`. Settings → General → Keys picks it (web
  and desktop only); `set_display` sets it with `{ values: { search_shortcut: "none" } }`. No choice is a key Paseo
  binds (`PASEO_BOUND`, `shared/search-key.ts`; invariant `every-shortcut-is-configurable-and-never-paseo-s`).
- **Start work from anywhere** is the Display field `new_shortcut`: `mod-shift-n`, `mod-shift-o` or `none`. Unset means the
  host's default: ⌘⇧N (Ctrl+Shift+N) in Paseo's desktop app, ⌘⇧O (Ctrl+Shift+O) in a browser tab, where Chrome keeps
  Ctrl/Cmd+Shift+N for a new incognito window. A pick wins everywhere. It opens Dispatch ([dispatch.md](dispatch.md#the-dialog)).
- **On Paseo 0.20+** both keys are Paseo actions: Settings → General → Keys shows each key as Paseo's badge
  and says to change it in Paseo's Settings → Shortcuts; a key set to None keeps the picker, since Paseo lists an
  action there only once it has a key. The two Display fields stay (agents still set
  them) and are each action's default key; a key changed in Paseo wins (AGENTS.md invariant 33,
  `keys-are-paseo-actions-on-0-20`).
- **Display fields** are read and written by agents through `display_settings` and `set_display`
  (`DISPLAY_TOOLS` in `server/agent-parity.ts`, PARITY key `settings.display`).
- **View state is per device; settings are per host** (invariant 22, `view-state-is-per-device-settings-are-per-host`).
  View state is how this screen looks on this device: the settings category, which sections are folded, Home's group
  folds and the What's new version last seen. On Paseo 0.16 it lives in the device settings document `follow-up-view`
  (`{ migrated, entries }`, keyed by the old localStorage names). The worker and agents never see it, so it has no
  tool and no PARITY entry. Anything an agent can set stays host-scoped: `home_sort` is a Display field on purpose
  (`tests/view-settings.test.ts` fails if it ever moves to a device document).
  - **Where 0.16 keeps a device document.** The app stores it with AsyncStorage under
    `@paseo:plugin-device-settings:follow-up/follow-up-view`. On web and desktop AsyncStorage is `window.localStorage`,
    which is where Follow-up already kept this state, so nothing changes there. On the phone it is native storage:
    the category and folds now survive reopening the app (before, they were memory only). A plugin reinstall keeps
    it; an app reinstall or cleared app data does not.
  - **No flash.** Reads take the document's value once it loads, else the localStorage cache, and every reader
    re-renders when the document arrives (`useViewVersion`). The first paint is the cached value, never the default.
    What's new waits for the document before deciding, so it never shows from a stale "seen".
  - **Migration.** The first time a device loads an empty document, it copies its view keys from localStorage and
    marks it `migrated: true`; a migrated document is never overwritten. Writes still go to localStorage too, as a
    cache and a downgrade path, for one release.
  - **Home group folds** persist per device, except Needs you: it opens on every mount, and closing it holds only for
    that mount. Quiet and Older start closed until the developer opens them.
  - **0.15.** `useSettings` is missing there, so nothing syncs and view state stays in localStorage, else memory.
  - **Manual check (the harness can't drive the phone):** on the phone app, pick a settings category and fold a
    section, close the app fully, reopen it: the same category and folds come back.
- **Six pages (2.11):** General (below), Connections (one
  list, below), Agents (below), Pull
  requests (the page, issue triage, how they ship, reviewer lists, stats), Dispatch, Display. Ids stay where a page only
  changed its name, so saved pages and links land there: Connections is `brief`, Pull requests `reviewers`, Dispatch
  `new`. Following's page is gone: its id opens Agents (`categoryOf`, `shared/settings-nav.ts`).
- **Connections is one list** (`client/connections.tsx`). Connected holds what works: GitHub, Slack, Telegram, the
  people and places that set the developer's priorities, the built-in inputs, then the servers Ask could read. Add holds
  what isn't there yet. A service is one component drawn in both with `place`, which draws nothing where it doesn't
  belong, so a row moves up by itself once it works, and never while its steps are followed. Each row says what is so in
  one line and opens in place for its own options; Slack is one row with two switches (messaging the Assistant, and
  reading messages). Under Add, what the connect card offers (`ConnectRows`) and Another source: the Assistant does it,
  or the form and the MCP endpoint open there. What decides your order is the switch for reading sources, the week's plan,
  when it is all read, and one fold for the rest. With sources off that is one row and nothing about them is read.
- **Agents is two cards** (`client/agents-page.tsx`, `client/agents.tsx`). What Follow-up does by itself: which
  workspaces it follows (opens to the exceptions and a search; never a list of all of them), sending fixes, Keep tasks
  moving (one switch; its eight parts open under it, and it says how many are off), asking agents, approving prompts and
  questions, then one fold whose title is the values inside. Follow-up's own agents: one row a job with its model and
  its switch; pressing the model opens the pickers, what the job needs and costs, and its limits.
- **Pull requests lists only what differs** (`client/shipping.tsx`, `client/reviewers.tsx`, `client/pr-stats-settings.tsx`).
  The page's switch, Issue triage with its options (one closed row while it is off), How they ship, Reviewers and Statistics. Each of
  the last three names the repositories set differently and ends with one search that adds another (`RepoAdd`,
  `client/repo-add.tsx`), so a long list of repositories never shows at once.
- **Dispatch** (`client/new-settings.tsx`): its switch, then what it offers in its order (a row drags by its handle on a
  computer, moves with the arrow keys on it, and opens to Move up, Move down, Reset and Delete; the ones switched off sit
  in one fold), where work goes (rules and what it learned in one list, and a row that adds a Linear team) and where new
  branches start from (only the projects with a branch of their own).
- **General** (`client/settings.tsx`, `client/updates.tsx`, `LanguageAndKeys` in `client/display.tsx`): setup first while it
  isn't finished; Updates (the version and Check now, when a new one installs, and one fold for Stable or Beta, What's
  new, the notes and past updates); Keys (Language and keys once there is a language to pick); Help (setup again, Report a
  problem, what Follow-up reads and
  changes, and one fold for where reports go).
- **Rows** (`client/settings-rows.tsx`): `SettingsSection` (a group's name and tip; the page parts the groups), `RowsCard` (Paseo's own card, so a page inside a
  host's card keeps one rail and one frame, invariant 1647; `none`: what it says while no row draws anything), `Row`, `OpenRow` (opens in place, kept per device by its `id`),
  `SubRow` (one option of it), `SwitchRow` (one that is on or off) and `MoreRow` (the fold that names what is inside and counts what was changed; `flat` draws its rows without it). Settings
  search reads them as folds and settings (`scripts/settings-index.mjs`): a row whose title is data goes in `UNREAD_OK`,
  an option under it names its fold (`fold`), and `unlisted` keeps one thing's own row out of the index.
- **Every setting has one place** (`every-setting-has-one-place`): `tests/support/settings-places.ts` names, for each
  field an agent can set, the row that sets it, or why it has none, and for each row no agent field sets, why.
  `tests/settings-places.test.ts` reads both sides from the product, so a new setting without a place fails.
- **Settings name their host** (invariant 453, `settings-name-their-host`). Settings are per host: each host's copy of
  Follow-up keeps its own, and Paseo opens them under Settings → Hosts → <host> → Plugins. When two hosts or more on
  the page have Follow-up, every settings screen starts with "Settings for <host>" and a link per other host ("Open
  settings for laptop", "(offline)" when Paseo can't reach it) that opens that host's settings on the same category,
  through that host's own copy (`client/settings-host.tsx`, `client/settings-copies.ts`: every copy registers on `globalThis` with its workspace
  ids and its `open`; `followUpHosts` in `shared/settings-hosts.ts` places them). One host draws nothing. Once two
  copies or more keep settings the same, the line says so instead ([below](#the-same-on-every-host)).
- **The settings screen.** `client/settings.tsx` (categories), `client/settings-shell.tsx` (collapsible blocks) and
  `shared/settings-nav.ts` (categories, summaries, saved view state). `client/settings-screens.ts` registers them
  with Paseo (`settings-link-lands-on-its-category`):
  - **Paseo 0.16 and later:** one settings screen per category, in the same order. Paseo draws them as tabs on
    Follow-up's plugin page, so Follow-up draws no tabs of its own. General keeps the old screen id `projects`.
  - **Paseo 0.15:** one screen, `projects` ("Follow-up"), with Follow-up's own tabs (a phone gets the category list),
    because 0.15 would list every settings screen as its own row in the plugin's ••• menu.
  - Every link into settings calls `openSettings(category)` (Home, the panel, the header, setup, the version mark,
    ⌘K), which remembers the category and opens the screen that shows it; without a category it reopens the last one
    this device showed. Nothing writes the category and then opens settings. Legacy screen ids still open the
    one-screen page. Guarded by `tests/settings-screens.test.ts`.

## Feature switches

One switch per big feature (invariant 242, `one-switch-per-big-feature`). First-run setup asks three of them in its Features group (Dispatch, Sources, the Assistant: the ones that start
agents or model calls), through the same `follow.set-feature`. The registry is `shared/features.mjs`: each
feature's id, label, where its switch is stored (the field it always had, so nothing is migrated), its default, the
agent tools it takes away while off, and its **gates**: every kind of background work and every surface that asks the
switch before it runs or draws. `server/features.ts` (`FeatureSwitches`) reads and writes the stores; the worker asks
`gate("<feature>:<what>")`; screens ask `useFeatureOn`/`featureOnNow`/`followFeature` (`client/features.tsx`), which
follow the Display feed, so a switch flipped anywhere takes effect live without a reload.

| Feature | Switch | Off stops |
| --- | --- | --- |
| Dispatch | Display `enable_dispatch`, top of Settings → Dispatch | `dispatch:run` (start, preview, sources; a queued dispatch waits and goes once it's on), `dispatch:home` (Home's rows), ⌘K's item, its key, the sidebar row, Home's + Dispatch and the dialog's host, `openNew`, the toast following a dispatch (`dispatch:toast`: it stops reading and goes), Start… on suggestions, the queue and the Since lines; tools `dispatch`, `dispatch_sources` |
| Sources (id `compass`) | Display `enable_compass`, top of Settings → Connections; a fresh install starts off (written once) and turning a source on turns it on ([morning-brief.md](morning-brief.md#setup-by-conversation)); while off, onboarding's row is setup's Set up link | `compass:read` (the morning and daytime reads, the queue sweep, the inputs' daily check, Read now, the plan's read, Retry/Check/Preview, Settings asking the source host on open), `compass:inputs` (every input AI priority reads), `compass:show` (notes, suggestions, Nobody's-on-it rows, reason lines, the Since block, the Assistant's Compass block), `compass:note`, the panel's Why it matters; tools `compass_find`, `read_compass`, `compass_note`, `why_suggested`, `brief_chat_search` (`regenerate_day` and its old name `sweep_queue` stay: Regenerate with Compass off reads nothing and calls no model) |
| Assistant | Display `enable_overseer`, its row in Settings → Agents | `overseer:run` |
| AI priority | Display `enable_ranker` (unset: the install's default) | `ranker:run` |
| Summaries | Display `enable_summaries` | `summaries:run` (invariant 242); tool `workspace_about` |
| Progress runs | agents.json `enable_outside_runs` | `progress:read` |
| Issue triage (id `issues`) | Display `enable_issues`, top of its section in Settings → Pull requests; **off by default** | `issues:read` (the Issues tab's read, every decision and Undo: zero GitHub issue reads while off, invariant 1012), `issues:tab` (the tab); tools `triage_issues`, `decide_issue` ([prs.md](prs.md#issues)) |
| Wait for background jobs | agents.json `enable_wait` | `wait:run` |
| Keep tasks moving (id `tasks`) | agents.json `enable_keep_tasks`, its row in Settings → Agents | its eight parts (`part: "tasks"` in the registry: `coordination`, `task-links`, `task-movers`, `task-nudges`, `task-updates`, `landed-closes`, `turn-dispositions`, `parked-wakes`), each with its own field, switch and gates |
| Tips to an agent that runs others (id `coordination`) | agents.json `enable_coordination_tips`, under Keep tasks moving | `coordination:note` (a file several pieces of work change, in `update_obligation`'s reply), `coordination:how-to` (the how-to when an agent runs a second agent), `coordination:load` (the load line in `sync_workspace`'s reply; task owners, quiet hand-offs and the load counts stay on, [workspaces.md](workspaces.md#tasks-obligations)) |

- **One switch, one write path.** Settings (`FeatureSwitch`, the first card of the feature's section, with
  nothing under it while it's off; the job rows' switches in Settings → Agents), the usage page and the
  agent action `set_feature` (planned, then confirmed) all call `follow.set-feature`; `follow.features` (and the
  `features` action) reads every state with what it does and what off stops. The older per-feature writes
  (`set_display`'s fields, `set_wait_for_jobs`, `set_outside_runs`) still work and land in the same field.
- **A switch over parts.** A feature with `part` is off while the switch it names is off, and keeps its own value: a part
  turned off stays off when the switch comes back on. Turning a part on while its switch is off is refused with the
  switch to turn on first, so nothing reads as done that isn't.
- **Off keeps everything.** Settings, sources, notes, actions, rules and queued dispatches are kept; on again picks
  up where it was. The settings under a switch that's off stay editable, so a feature can be set up first.
  Dispatch is the one exception: off, its page is the switch alone (everything is kept, and agents can still change it).
  Connections lists what reading sources found, and off reads nothing, so those rows wait for their switch too.
- **Findable.** Settings search indexes each `FeatureSwitch` by its registry label and what it does (`scripts/settings-index.mjs`), so "Sources" or "turn off Dispatch" lands on the switch.
- **Settings stay reachable to agents.** Off takes only the tools that do the feature's work; reading and changing its
  settings (`compass`, `set_compass`, `dispatch_actions`, `set_dispatch_settings`…) still work.
- **Not a big feature:** PR statistics is off until a repository is turned on (per repository, nothing runs before),
  and the daily brief is Home's own pane (its Compass parts go quiet with Compass). Small switches (cards, chat
  questions, the pill) stay where they are (invariant 242).
- Guarded by `tests/off-means-fully-off.test.ts`: each gate is called where the registry says, each guarded call
  (`compass.tick()`, `linearQueue.tick()`, `briefSources!.set(`, the dispatch retry's kick…) has its gate in the 8
  lines above it, no unregistered gate is called, off refuses and on resumes.

## When agents get no Follow-up tools

Paseo decides per session whether an agent gets plugin tools (Paseo 0.21+ says so in each session's capabilities).
When a session gets none, the agent's system prompt (or its instructions tool) and the note in Settings → Agents say
why, with the fix, in the same words (`shared/provider-support.ts` `toolsOffWhy` and `toolsOffText`, text keys
`settings.toolPolicy.why.*`). Follow-up tells the reasons apart from Paseo's `config.json` and the session:

| Reason | How Follow-up knows | Fix it names |
| --- | --- | --- |
| The host's Enable tools is off | `daemon.tools.enabled: false` (or the legacy `daemon.mcp.enabled` / `injectIntoAgents: false`) | Paseo Settings → this host → Agent tools → Enable tools |
| Paseo tools are off for that provider | `agents.providers.<id>.paseoTools.enabled: false` (exact id) | Remove it, or set it to true, in `~/.paseo/config.json` |
| The provider takes no MCP servers | the session's `mcpServers` is false | Pi: update to 0.99 or later, or install pi-mcp-adapter; others: use a provider that takes them |
| The agent opened before Paseo could serve it tools | nothing else explains it, and the provider takes Paseo's tools through Paseo's agent endpoint (not Claude Code or Oh My Pi, which get them natively: `NATIVE_TOOL_PROVIDERS`) | Start a new agent |
| None of these | the config is read and on, the session takes MCP, the provider is native | Says the settings are on; start a new agent, and send us the Paseo version if it still has none. Never a setting (`real-cause-or-none`) |

Follow-up respects the two explicit switches: with the host's Enable tools set off (`daemon.tools.enabled: false`) or
the provider's Paseo tools set off (`paseoTools.enabled: false`), it offers that agent none of its tools, not even
through its own stdio bridge (`server/native-tools.ts` `toolDelivery`, invariant `an-explicit-off-is-respected`), and
the agent's line, Settings and the notices say which switch and where to turn it on. A setting left unset or at its
default keeps the tools, the stdio bridge included.

Several can hold at once; each is listed in that order. When nothing Follow-up can read says which (the config can't
be read, or an older host doesn't say whether the session takes MCP), the note lists every reason it couldn't rule out,
numbered in the order to check them. Paseo picks a session's tools when it opens, so every fix ends with starting a
new agent.

Paseo 0.21.x turns a session's tools off in these places (`resolveSessionToolSupport`, agent-manager.ts), and only
these: the host's Enable tools; the provider's `paseoTools`; the provider has neither native Paseo tools nor MCP; the
agent endpoint not up yet when the session opened; a session that isn't interactive (Follow-up skips those); and, from
0.21.5, Paseo's own helper agents (commit messages, PR text, branch names: `internal`), which open as interactive with
every setting on. A helper agent isn't the developer's: `server/tools-off-open.ts` waits until Paseo's snapshot shows
the agent (a new agent has none yet when its session opens; it reads again after 1, 3, 10 and 30 seconds) and records
the provider's row and the card only for one that isn't internal (`tools-off-is-the-developers-agent`). A session that
got its tools is recorded at once, and a late record never overwrites a newer session's.

The developer also sees it where they look (`shared/tools-off.ts`, `client/tools-off.tsx`): the first time a session
opens without Follow-up's tools, Home shows a notice in the one-time notices' slot and that agent's chat gets a card
(`server/tools-off-cards.ts`: once per agent, after it loads; `tools-off-cards.json`; never with Cards in the chat off),
both naming the provider, the reason and its fix in the words above, with Settings (Settings → Agents) and Read. Read on
either closes both: Display `notices_seen["tools-off:<provider>:<reasons>"]` (a provider id too long for 60 characters is
cut and ends in a digest of the whole id), which an agent writes with `set_display`;
`agent_settings` returns each provider whose last session got none as `toolsOff`, with that key. A new reason is a new
key, so it shows again; a session that gets the tools takes its provider off the list. A session Follow-up gave only its
stdio bridge (Paseo's tools off in the config) counts as none when it takes no MCP servers.

### Turn on

When the reason is a switch turned off in Paseo's settings (the host's Enable tools, or Paseo tools for that provider),
Home's notice, the agent's card and Settings → Agents show **Turn on** beside it (`TurnOn` in `client/tools-off.tsx`).
It calls `follow.turn-on-tools`, which flips the switch through Paseo's own config API (the plugin SDK's
`paseo.config.patch`, the call Paseo's Settings toggle makes), never by writing Paseo's `config.json`
(`server/tools-turn-on.ts`). It writes only what is still off, reads Paseo's answer back, and says to start a new
agent: Paseo picks a session's tools when it opens. The provider's switch flips on one press; the host's Enable tools
reaches every provider on the host, so it shows that in a confirm line first. A provider that can't take tools, or a
reason Follow-up only guesses, gets no button. Agents ask through `turn_on_paseo_tools`, planned, and its confirm only
files an Approve/Decline row in Needs you (`OUTSIDE_CODE` in `shared/approvals.ts`, invariant 310; invariant 918): only a person's
press changes Paseo's settings.

## Search

One field on top of every settings category ("Search all settings", `client/settings-search.tsx`) searches every
category, not only the open tab (invariant 268, `every-setting-is-findable`).

- **The index is built from the screens.** `scripts/settings-index.mjs` reads the client's JSX with TypeScript 5's
  parser, starting at each category's branch in `FollowSettings` (`client/settings.tsx`) and following every component
  it renders across files (props and local constants included). Each `SettingsSection` and `Disclosure` is a section
  entry, each switch, select, action, input and row inside one a setting, with its hint, a select's choices, its
  section and the folds that must open to show it. It writes `shared/settings-index.mjs` (built, never committed; `npm run
  prepare`, typecheck, every test run and npm pack run it, and `tests/settings-search.test.ts` fails when the file isn't a fresh build). A new
  setting needs nothing but a static label: a label the walk can't read fails the test until it is made static or
  listed in `UNREAD_OK` with why (a data row such as a project's name, or a stand-in label). Rows drawn from a table
  come from the table (`TABLES`: the Helper agents' roles).
- **A hint ships once** (invariant 1130, `settings-help-text-ships-once`). The index never holds a hint's words: each
  entry's `hintRef` names where they live, a text key (`{ t: "settings.hints.…" }`), a big feature's `does`
  (`{ feature }`) or a table row's field (`{ table, row, field }`). The client reads them through its translator
  (`client/settings-hints.ts`), so search matches the words the screen shows, in the developer's language. Agents'
  find_action reads the English copy the build writes beside the index, `shared/settings-hints.mjs`, through
  `shared/settings-agent.mjs`; the client never imports either. A help text written in a screen fails
  `tests/settings-help-once.test.ts` with its file and line: put its words in `shared/text/settings.ts` and read them
  with `tr("settings.…")`. 2026-12-21: 86 help texts (about 11 KB, ~4 KB gzip) were in the compiled client twice.
- **Matching** (`shared/settings-search.mjs`) is the one matcher every search uses (`tokenMatch`, `shared/workspace-search/`):
  every word must match the label, the section, a choice, a plain synonym (`SYNONYMS`, keyed by index id), the hint or
  the category, by word, prefix, one typo or inside a word. "turn off", "enable", "the" and the like are optional and
  lift switches. A label match ranks first, then section, choices and synonyms, then hint and category.
- **Results** replace the category while the field has words, grouped by category (the best hit's group first), each
  row its label with the matched words marked, where it lives, and its hint or where it matched. The category stays
  mounted but hidden, so Escape or clearing returns to it as it was. No match says so, with the closest category when
  the words are each somewhere (`closestCategory`).
- **Keys** (web): `/` or ⌘F / Ctrl+F focus the field while a settings screen is up (never inside a dialog); ↑↓ move,
  Enter opens, Escape clears, then leaves the field.
- **A pick** (`pickSetting`, `client/settings-reveal.ts`) opens the setting's folds, switches to its category through
  `openSettings(category)` (0.16; Follow-up's own tab on 0.15 and phones) and leaves the setting for that screen, which
  finds its row in the page (`revealPending`, `findSettingRow`: only a root on screen, never a hidden copy of the previous tab; its label, widened to the row but never to a card holding another
  setting), scrolls it to the middle and marks it for about three seconds. Native has no page to search, so there the pick
  opens the category and the folds only.
- **Agents**: `find_action` with a query adds `settings` (where each matching setting lives, `settingsForAgent`), from
  the same index, so an agent points the developer at a setting or picks the tool for its screen. Home's search stays
  workspaces only.
- **Renders**: `scripts/screenshots.mjs --only settings-search` (through `harness-slot`, `HARNESS_PASEO=newest` or
  0.15.4) shoots the field empty and focused with `/`, a query reaching several categories, a typo, no match, and a
  pick from General landing in Agents with the row in view, desktop and 390 px, light and dark, plus Escape
  restoring the tab; it writes `settings-search.json` and fails on any failed check.

## Adding a setting

Settings search finds a new setting from its screen (see [Search](#search)): give it a static label and run
`npm run prepare`.

First, pick where it lives:

- **A host-wide switch for what Follow-up shows or does** (most switches) goes in `displayPreferences`. Add a field
  with a default to the schema in `shared/display.ts` and a row in `client/display.tsx`.
  - No new RPC is needed: the client uses the host's `settings.display` document.
  - Agents get it for free through `display_settings` and `set_display`, so there's no new tool.
  - The server reads it with `displaySettings.read()`, and an unreadable document means defaults.
- **Something that configures one of Follow-up's agents** goes in `agents.json`, as `enable_wait` does.
  1. Add the field to `AgentSettingsFile` and `parseAgentSettings` in `shared/agent-settings.ts`, and to the view
     schema.
  2. Add a getter and setter to `AgentSettingsStore` in `server/agent-settings.ts`. Write the field only when it
     differs from the default.
  3. Add a dedicated RPC in `shared/contracts.ts` (like `follow.set-wait`) and its handler in `index.server.ts`.
     Return the full agent settings view.
  4. Add a planned `RPC_TOOLS` entry and a `PARITY` entry in `server/agent-parity.ts`, the tool tuple in
     `server/mcp.mjs`, the name in `AGENT_TOOLS` (`server/agent-actions.ts`), and the tool count in
     `tests/mcp-usage.test.ts`. Then run `npm run prepare`.
  5. Add the UI in `client/agents.tsx` (a per-job control goes in the row's More, `RoleMore`) and the copy in `shared/`.
  6. Add tests in `tests/agent-settings.test.ts`, lines in [rpcs-and-tools.md](rpcs-and-tools.md) and here, and
     `changes/<branch>.md`.
- **Following, projects or per-workspace settings** go in `state.json`, through `follow.set-follow-settings` and
  `shared/settings.ts`.
- **A setting's control shows its new value in the click's frame** (`a-click-draws-in-its-frame`). Write it through
  `useOptimisticSetting` (`client/optimistic-setting.ts`, the logic in `client/setting-mutation.ts`) with an `apply`
  that writes the change into the cached copy. The control is never disabled while its write is out. A quick second
  change is never undone by the first's reply, and a refusal shows a toast and reads the server's copy again. Several
  workspaces' exceptions go in one `follow.set-follow-settings` call (`workspaces`, `mergeFollowWrites`), never one
  call each. The worker applies the change to the file inside its write (`store.mutate`), so two changes in flight both
  land. Settings → Agents, Projects and Developer, Updates, the Wait switch, setup's Choose page, Sources and Shipping
  PRs (their `apply`s: `client/settings-shown.ts`) use it; `tests/click-guard.test.ts` lists the controls that still
  wait, and fails a new one.

## Getting started (onboarding)

- **Files.** `shared/onboarding.ts` defines the pages (`ONBOARDING_STEPS`: intro, the welcome page; connect; choose;
  `stepSchema` reads 2.7-2.8's `setup` and 2.6's saved steps, `LEGACY_STEPS`, as connect), install detection and the checks schema. `server/onboarding.ts` holds `OnboardingStore`
  (`onboarding.json`) and `ReadinessChecks`.
- **Fresh or existing install** is decided once, before anything writes state. A host with any Follow-up data is
  existing and only gets an offer.
- **An unreadable file counts as finished**, so setup is never forced. While setup is open on a fresh install,
  auto-sends are held (`holdsAutoSends`).
- **Readiness checks** run on demand, cached a minute (`fresh` re-runs them):
  - GitHub (optional, `works-without-github`): `GithubSetup.check()` (`server/github-setup.ts`), then the signed-in
    login over the in-process client (`restAs(null, "user")`). Missing or signed out is an `off` row with the install
    link (`fix.url`, drawn as Get the GitHub CLI), or Sign in to GitHub (`fix.settings`, opens Pull requests) and `gh auth login` to copy, never a failure. A login gh
    didn't hand over (`no-token`) is a `warn` row with what to do about the keyring, and no Sign in;
  - GitLab (optional, 2.9): `glab auth status` (`glabSetupStatus`, `server/gitlab-hosts.ts`). Signed in is `ok`;
    missing or signed out is an `off` row that says it's only for merge requests on GitLab (`glabCheck`);
  - the provider snapshot;
  - Paseo's `config.json`;
  - the count of `hook-state/native-*.json`.
- **The pages** (`setup-pages-one-job-each`, invariant 435, `client/onboarding.tsx`):
  - Welcome: what Follow-up is, What it adds (`ADDS` in `client/setup-dialog.tsx`: to your agents, to your chats, to
    your pull requests) and how to undo it (`UNDO_LINE`). What's new is linked only on an upgrade's setup.
  - Connect, What Follow-up needs: the checks above (`setupChecks`: the agent tools row only when the tools fail; the
    working fallback through an extra process is a note in Settings and `onboarding_checks`, not on this page).
  - Choose, What Follow-up may do on its own: With your agents (Send fixes to agents on their own, applied to every
    followed workspace; Ask agents to say what they need; Approve prompts for agents with full access, off on
    a fresh install, `trustBypassEnabled`; While a question is open) and In the background (Follow every workspace,
    Summaries as a switch with its cost, `ROLE_COST`; Updates: Tell me first, where it starts, or Install automatically).
  - Done: what is now true, Try next (Home, the pill, search) and More you can turn on: Dispatch, the Assistant,
    Sources, Send to Paseo ([prs.md](prs.md#setting-it-up)) and, on a Paseo with sidebar views while Follow-up isn't
    the sidebar, Follow-up as your sidebar with a picture of where to pick it (invariant 289). Each row opens its
    Settings spot.
  - Skip, on every screen size, keeps the defaults and writes nothing. Finish saves the Updates choice through
    `follow.set-updates` only when no mode is saved yet (`finishSavesUpdates`, invariant 436); until one is saved, updates only tell (1260).
  Models, AI priority, shipping, reviewer lists, cards and the pill are Settings only.
- **Works well with** (`works-well-with-is-optional`, invariant 917): setup's last step (`works`, `WorksWellList` in
  `client/works-well.tsx`) and Settings → Connections (`WorksWellRows`) show the Paseo plugins Follow-up recommends:
  Navigator (`paseo-switcher`), Smart Session (`smart-session`) and MCP Proxy (`paseo-mcp-proxy`, by lerenn, not offered before Paseo 0.17, nor while the version in Paseo's list can't be installed: `server/listed-plugin.ts`), `WORKS_WELL` in `shared/works-well.ts`. One card per
  plugin that isn't installed: its icon and name, what it adds with Follow-up (worded from its own README), its state
  (`absent`, `installing`, `installed`, `unknown`: an unreadable plugin list is never absent) and Install, which is
  Paseo's own plugin install of its npm package, or of its reviewed copy in Paseo's plugin list (`installPluginSource`, the path Send to Paseo's Install takes), or, only
  where this Paseo can't, the `paseo plugin install <source>` command. No state line for a plain absent card. A plugin already installed when the list opened never shows;
  one installed from it reads Installed until the page closes (`worksWellCards`). The step is in the list only while
  one plugin isn't installed (`setupSteps`), so setup counts 1 of 5, or 1 of 4 when all are there; a saved `works`
  step whose page left resumes on Send to Paseo (`stepOn`). Settings keeps a row for each, which says Installed once it is. The worker reads
  Paseo's shared plugin list (`server/works-well.ts`, 10 s cache, answers within 300 ms) only when the list is on
  screen, every 2 s only while an install it started runs; nothing is in Needs you, Home or a notice. Agents:
  `recommended_plugins` and the planned `install_recommended`, whose confirm becomes an Approve/Decline row
  (invariant 310). Guarded by `tests/works-well.test.ts`; renders: `scripts/screenshots.mjs --only works-well`.
- **Choices** write through the same RPCs and settings document the Settings screen uses (`CHOICE_WRITES`).
- **Settings → Agents' job rows** come from one component, `client/job-rows.tsx` (`JobRows`);
  `shared/job-rows.ts` decides what each row says (`jobRow`: what the job does, the current pick, the Recommended
  chip, the need line, an amber line when the saved provider can't run here), the header (`jobsHeader`, with Use
  recommended) and what Use recommended saves (`recommendedEntry`: provider, model and effort only; limits and
  schedule stay). Setup shows no job rows. `tests/job-rows.test.ts` fails if Settings grows row content of its own.
- **No empty step** (`every-setup-step-has-something-to-do`, invariant 119): Connect's checks name
  only what applies here (no provider row for one the developer lacks, GitHub as optional).
- **Providers in the checks:** a provider Paseo is still loading is `pending` ("still checking"), and the step asks
  again (`fresh`) every 3 s for up to a minute; with no provider at all there's one `warn` row, Agents, saying to set
  one up in Paseo, and no provider row under it. Only providers that are there, still being checked or used by a helper get a row, so a developer with only Pi
  never sees Claude Code and Codex as missing. When another provider runs the helpers, a missing provider that only AI
  priority uses is `off` (optional: AI priority runs only where a job can have no tools: Claude Code, Codex, OpenCode
  or Pi), and its fix never offers to switch AI priority to a provider it can't run on. The step's lead says Follow-up
  works with every agent Paseo runs.
- **Trying it as a stranger:** `node scripts/screenshots.mjs --only onboarding --variant <v>` packs the plugin, installs
  it on a fresh PASEO_HOME with no mcpproxy and walks both pages: `no-gh` (no GitHub CLI, Claude), `claude`,
  `codex`, `other` (only a plugin provider, standing in for any other provider) and `none` (no provider, no gh).
- **Setup is one popup** (`setup-is-one-popup`, invariant 123): a dialog on desktop, a sheet on a phone. The intro
  step is its welcome page (the logo, the pitch, four features, Set up Follow-up, a quiet What's new link), the one
  step follows with "2 of 2" and a progress rule, and Finish shows a done page. `SetupGate` (`client/setup-gate.tsx`)
  draws it on whichever surface mounts first (Home, the panel, the sidebar item), once per app session. Close puts it
  away on every device (`set-onboarding` `close`), and only this host's setup: nothing about it is kept on the device,
  whose storage every host shares (`setup-close-is-one-hosts`). Setup stays on its step and Home shows "Finish setup" (`start`), which opens it there.
  Setup ending or Set up again clears the Close.
- **Setup never shows twice** (`setup-never-shows-twice`, invariant 244): the gate decides nothing while the host's view
  is unknown. A finished or skipped setup reopens only on `restart` (recorded as
  `reopenedAt`); `start` never reopens it, and Close on a reopened setup puts it back as it was (`reopenedFrom`). The worker logs every status change with its action, and repairs once a
  settled record left on its welcome page with no recorded restart (`repairReopened`). The rules are
  `shared/setup-popup.ts`; the frame, welcome and done pages are `client/setup-dialog.tsx`; the session (which surface
  draws it, the done page) is `client/setup-ui.ts`. The desktop dialog keeps one height, so steps never resize it.
- **RPCs:** `follow.onboarding`, `follow.set-onboarding`, `follow.onboarding-checks`, `follow.works-well`,
  `follow.install-recommended`. **Tools:** `onboarding_status`, `onboarding_checks`, `set_onboarding`,
  `recommended_plugins`, `install_recommended`. **UI:** `client/onboarding.tsx` (the steps), `client/works-well.tsx`,
  `client/setup-gate.tsx`, `client/setup-dialog.tsx`.

## Release notes, What's new and updates

- **Release notes.** `shared/changelog.ts` parses `CHANGELOG.md`, decides when What's new opens and what it lists.
  `shared/version.ts` orders versions (semver with prerelease identifiers) and selects channels.
- **What's new opens after every stable update.** The rule: What's new opens after a stable update that brings new release notes, unless the switch is off; betas never do (only
  stables carry notes). New notes means a CHANGELOG.md section newer than the version that device last saw; with none,
  no sheet. `whatsNew()` in `shared/changelog.ts` is the one place it lives. The sheet opens once per device (an rc,
  a minor's as much as a major's, carries its version's section and counts as its release; betas stay quiet). A first install, onboarding and a downgrade are quiet too. Settings → General's **Show What's new after updates**
  switch (`enable_whats_new` in `updates.json`, default on; agents: `updates_status`, `set_updates`) turns it off:
  each update is then recorded as seen without the sheet, so turning it back on never brings old notes, and Home's
  footer and Release notes still open it by hand. The invariant is `whats-new-after-every-stable-update`, with a grid
  test in `tests/update-announcements.test.ts`. Home's "Updated to X · What's new" needs notes of X's own.
- **Closed notes stay closed on a device, whichever host shows them** (`closed-notes-stay-closed`,
  `client/notes-seen.ts`). The device keeps one mark for every host the app shows: the newest version whose notes it is
  done with (`NOTES_SEEN_KEY`). It only goes up, so a host on an older version, or a downgrade, never brings notes
  back; betas leave it alone, so a beta on one host doesn't hide a stable's notes on another. Follow-up up to 2.10.1
  set `LAST_SEEN_KEY` to whatever its host ran, up or down, and a host still on one of those keeps doing it, so that
  key is only read. The mark and the open window are also the page's, since each host's copy of Follow-up is its own
  module: two copies open one window, and closing it holds in both at once.
- **Home announces every newer stable in Tell me mode.** `announcesUpdate(from, to)` decides the
  "Follow-up X is available" line for major, minor and patch releases, including a beta to its stable release.
  Prereleases stay in Settings → General. First installs, unchanged versions and downgrades get no available-update
  line, nor do Install automatically and Off. Dismissal is per version (`available:<version>`).
  Invariant `update-notice-every-stable`, grid test in `tests/updater.test.ts`; first-install and version cases in
  `tests/update-announcements.test.ts`. What's new follows its own notes-based rule above.
- **The installed version.** `server/release-notes.ts` reads Follow-up's own install row from the daemon's plugin
  list (`describeSelf`) and the package's `CHANGELOG.md`. It records `versions.json`: the current version, the
  previous one, and the host-wide "seen" record.
- **RPCs:** `follow.release-notes` (tool `release_notes`; `start: true` answers with the versions and no words, all
  the app needs at start; the words are read when the notes open) and `follow.whats-new-seen` (exempt from parity: it records
  a person closing the sheet).
- **UI:** `client/release-notes.tsx` shows What's new: one scroll like Paseo's own (`notes-read-like-one-feed`, invariant 120). `notesFeed` in `shared/changelog.ts` picks what it holds: every stable version's curated notes up to the installed one, newest first, plus an update's pending notes (the updater's `pendingNotes`, when Settings has read them) above it. Each version has a header row (its number, an Installed pill on the one this host runs, its date on the right, a rule under it), then its intro as the first paragraph and its bullets, headings and images, all shown: no fold, no "See all", no second view. It opens at the newest version after an update and from Home or Settings by hand. Betas never appear: they ship no curated notes, and what they carried is in the next stable's section. The collapsed "Full changelog" lists stay on the GitHub release pages. Every version ends in a Full changelog link to its own release (`versionReleaseUrl`, invariant 313: an rc's own tag while it runs or is on offer, `FeedNote.tag`), and the header's open-in-browser icon opens every release (the phone sheet's "On GitHub" in its pinned footer); the URL comes from package.json's `repository` (`releasesUrl`, the view's `releases`). A link a curated note is written with is a link run (`InlineRun.url`, http(s) only) that opens where it points; nobody writes the full changelog link by hand (check:notes refuses it). A curated note's images load by URL (the app may be a phone away from the host), never wider than their CSS size, at the shape the URL gives; one that fails to load is left out. A tap opens it in Follow-up's image viewer (`client/image-viewer.tsx`) over the notes, never in a browser tab; Esc or a click closes the viewer before the notes. Desktop draws the notes in a dialog of its own (the host's Modal has no header actions), as wide as its 720px reading column plus its inset (never past the window less 48px), so text, version rules, dates, screenshots, the credits' rule and the header's icons share one right edge (a screenshot shows larger in the image viewer); phones use the host's sheet. The notes are read once per installed version, not once per app session: after a live update the open app reads them again and What's new opens for the new version (invariant 198, `client/install-scope.ts`). The version marker at the top of Home and the panel (`VersionMark` in `client/updates.tsx`, text from `versionMark` in `shared/updates.ts`) shows only the running version, with no word or dot for the update state. Tapping it opens Settings → General, which shows the update state, Release notes and What's new.
- **Self-update** (check npm, install, watch, roll back) is in [updates.md](updates.md).
- How notes get written is in [releasing.md](releasing.md).

## Trust bypass

`server/trust-bypass.ts` (`TrustBypass`), on `agent.permission_requested`:

- **What it approves.** When the agent's current mode is `bypassPermissions` (Claude) or `full-access` (Codex), it
  approves plain tool permissions that Claude Code still prompts for (compound `cd … && git`, writes under `.git/`,
  and so on). Each approval is logged, redacted, to `trust-bypass.jsonl`.
- **What it never answers:** questions, plan approval, MCP elicitation or auth, or any other mode.
- **The switch.** Display `enable_trust_bypass`. Unset reads the install kind (`trustBypassEnabled`, 2.9): off on a
  fresh install, where setup's Choose page asks it, and on for an upgrade, as before; a saved value always wins.
- **RPC:** `follow.trust-bypass`, today's count and the recent approvals (tool `trust_bypass_status`).
- **Tests:** `tests/trust-bypass.test.ts` and `npm run test:trust` (a real daemon, in CI).

## The same on every host

Invariant 481 (`your-settings-are-the-same-on-every-host`). With Follow-up on two hosts or more, your settings are the
same on every host without a Sync button: change one anywhere (Settings, an agent's tool, a host that was offline) and
the others take it the next time the app sees them.

- **What is copied.** Every stored settings field has a kind in `SETTING_SCOPE` (`shared/settings-sync.ts`):
  - *Yours*: Display (every switch, both sorts, Home's arrangement and filters, the pane widths, keys, language,
    notices closed), the question mode, Following's switches (Follow every workspace, Auto-send for new workspaces,
    the active window, repairs at once), Agents (each role's provider, model, effort and mode; Wait; Progress runs),
    Pull requests' workflows and the rule for new repositories, default reviewers, Dispatch's actions and the no-team
    rule, and updates' mode, channel and What's new.
  - *Per project*, keyed by the repository: Following's project switches, a repository's workflow and reviewers,
    Dispatch's team rules and base branches. A project only one host has stays there.
  - *Never copied*: a workspace's own exceptions (it lives on one host), where reports go, the project Dispatch last
    used, sign-ins and providers (the machine's), and the settings of the jobs that run with the Assistant (saved to
    its host, invariant 478).
- **How.** Each worker stamps a field when it changes (`settings-sync.json`: a hash, when, which host; never the
  value). The app reads every copy's fields (`follow.settings-feed`, pushed on change) and writes each field's newest
  value where it differs, per field, keeping that stamp. A host still on a default takes yours silently.
- **The first meeting.** Fields saved before 2.9 have no stamp. Where two hosts set one differently, nothing is copied
  until you pick: Settings and Home show "dev-box and laptop have N settings set differently", each host's value (open
  for three or fewer, else See what differs; values that read the same say "set differently"), and Keep dev-box's
  settings · Keep laptop's settings. The first is the host that follows the most workspaces, and the card says so.
  An agent reads it with `settings_hosts` and picks with `use_host_settings` (planned, then confirm).
- **Settings' top line** reads "Follow-up on dev-box and laptop · Settings are the same on both." During the first
  meeting it shows the title only, since the card says the rest. A host on an older Follow-up keeps its own settings,
  says so, and keeps its "Open settings for" link; an offline host "gets your changes when it's back".
- **Agents** set settings on their own host as before (`set_display`, `set_agent_setting`, ...); the change reaches
  the others through the app.

