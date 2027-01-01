# AI roles: Summary, the Assistant, AI priority (the ranker), recovery

## Settings → Agents (`agents.json`)

- **Roles.** `shared/agent-settings.ts` defines the roles (`AGENT_ROLES`: `about`, `overseer`, `recovery`,
  `ranker`, `dispatch`), their defaults (`ROLE_DEFAULTS`) and lenient parsing. A missing or invalid entry means the
  default. `dispatch` is Settings → Agents → Dispatch, the agent Dispatch starts for an action without its own
  ([dispatch.md](dispatch.md#settings)); like recovery it has `same` (`hasSame`), here "Same as the Assistant", its
  default. It's in Settings only, not setup's step.
  The file also holds `enable_wait` ([wait.md](wait.md)).
- **Store.** `server/agent-settings.ts` has the store (`AgentSettingsStore`, with serialized atomic writes) and
  `ProviderCatalog`.
  - An agent's change keeps the fields it doesn't name; the app's replaces the whole entry
    ([rpcs-and-tools.md](rpcs-and-tools.md#a-change-keeps-what-it-does-not-name), `server/saved-parts.ts`).
  - The catalog is Paseo's provider snapshot. It's read only when the settings screen opens and cached for 10
    minutes.
  - `providersFor` offers every provider in the catalog to every role. `CLI_JOB_PROVIDERS` (Claude, Codex, Pi) only
    names the providers with a headless CLI fast path; any other provider runs jobs through `server/job-agent.ts`.
  - **Outside content stays on a guarded provider** (`a-job-that-reads-outside-content-can-only-read`, invariant 81).
    A job whose prompt carries words someone else wrote is marked `outside` (AI priority's `rank`, `rank-reasons` and
    `rank-plan`, Ask's `ask-plan` and `ask-items`, the daily message's `day-asks`, `compass-extract`, and a Summary with linked issues or threads).
    `AiJobs.run` refuses it before any runner on a provider without a guard (`providerCaps(...).guard`,
    `shared/provider-support.ts`: Claude, Codex and Pi through their CLIs, OpenCode through a locked session; anything
    else, ACP agents included, can't promise a job no tools), with reason `unguarded`. The Summary leaves the linked
    text out there and still runs on the workspace's own work. AI priority (`needsGuard`) is never recommended on such a
    provider, and with none available its row shows it off and says what to install or turn on; the Summary's
    linked items, Compass and Ask are named in the block under the rows (`providerNotes`), and the source's own row
    (Compass, an Ask server) says why.
  - `catalogFrom` keeps each model's description (cut to 200 characters), which the recommendations read.
- **RPCs and tools.** `follow.agent-settings`, `follow.set-agent-setting` and `follow.set-wait`; tools
  `agent_settings`, `set_agent_setting` and `set_wait_for_jobs`.
- **UI:** `client/agents.tsx` (Settings → Agents) and setup's step both render the shared job rows
  in `client/job-rows.tsx`; see [settings.md](settings.md).
- **Names.** `ROLE_INFO` holds each role's title and what it does, the one copy both surfaces use. `ROLE_COST` says what a job costs in plain words: under its switch in setup, and under its model in Settings, where pressing the model opens it. Summaries has its own switch, Display `enable_summaries` (off means fully off, invariant 242: no job, nothing drawn, no `workspace_about`); AI priority's is `enable_ranker` (unset is off on a fresh install and on for an upgrade, `rankerEnabled`; every reader goes through it), the Assistant's `enable_overseer`. The ranker is
  **AI priority** in all user-facing copy; code and files keep `ranker`.
- **Recommendations** (`shared/recommend.ts`). `ROLE_TIER` says what size of model each job needs (Summary small,
  AI priority mid, the Assistant strong, recovery the same as the main agent, Dispatch the same as the Assistant) and `ROLE_NEED` says it in one line.
  `recommend(role, catalog)` picks:
  - with Claude available, the declared `ROLE_DEFAULTS`;
  - otherwise the first ready provider (Claude, then Codex, then the rest), and in it the model whose description
    (`modelTier`, then whole-word name patterns like `mini` or `opus`) fits the tier; a small job gets the lowest
    effort the model offers;
  - when nothing fits, the provider's default model with a hint (`source: "fallback"`).
  `isRecommended` compares a saved pick with it. `shared/job-rows.ts` turns this into what a row says.
- **A role runs on a provider you have** (`runnableRole`, `shared/job-rows.ts`). A role whose provider was never
  picked runs on its declared default while Paseo has it; when Paseo's catalog says the default can't run and another
  provider can, `AgentSettingsStore.role()`/`all()` return the recommendation instead, so with no Claude installed
  the Summary, AI priority and the Assistant run on what the developer has, and Settings → Agents shows that pick. A
  picked provider is never moved, and an unknown catalog (not read, failed, still loading) keeps the default. The
  catalog is the last one read (the worker reads it once in the background when it first gets a Paseo handle, and
  Settings reads it when it opens); reading a role never waits on Paseo, so no RPC does (tests/rpc-ack.test.ts).
- **Defaults.** Jobs default to fast models: Summary on Haiku, the ranker on Sonnet. Validate required fields rather
  than raising effort.

## How a helper asks for its permissions (`shared/launch-mode.ts`)

Every agent Follow-up starts (the Assistant, Dispatch, `start_workspace`, recovery, a report's workspace, a one-shot
job) builds the permission part of its config with one function, `launchConfig`, through the worker's `helperLaunch`.
What a provider does when a launch says nothing is never relied on: Oh My Pi starts with full access, and Paseo turns
Auto Accept on for an unattended ACP or OpenCode agent unless the launch says no.

- **A mode the developer picked** (Settings → Agents, an action, their words to the Assistant) is the one asked for.
- **Claude Code and Codex** (custom ones that extend them too): each path keeps the mode it chooses itself; the
  function adds nothing.
- **Any other provider:** `safeMode` picks from the modes Paseo's catalog lists, by Paseo's tier (`tier`,
  `unattended` on `CatalogProvider.modes`) and, for an ACP agent's own modes, by their names. A mode that skips the
  prompts is never picked. Work prefers one whose reviewer still asks about risky actions ("smart"), then the ordinary
  one; a one-shot job prefers the one that asks about everything.
- **Auto Accept** is sent as `auto_accept: false` to ACP agents and OpenCode, unless the developer set it for that
  provider in Paseo's config (`configuredAutoAccept`; a one-shot job never takes it). Pi and Oh My Pi don't have the
  option and Paseo refuses a launch that names it.
- **OpenCode's modes** are its agents, not permissions, so its own default agent stands.
- **Nothing readable:** no mode is invented (Paseo refuses an unknown one); Auto Accept off keeps it asking.
- **Recovery** set to the main agent's provider copies that agent's own mode and options; only what they leave unsaid
  is filled in (`withLaunch`).

With Auto Accept off, a helper can stop at a permission prompt; the developer answers it in Paseo, or picks a mode that
doesn't ask. A mode never makes a provider guarded: jobs that read other people's words stay refused there (invariant
81). Invariant 1212; tests: `tests/launch-mode.test.ts`.

## AI jobs (`server/ai-jobs.ts`)

`AiJobs` runs bounded one-shot model jobs: a prompt in, validated JSON out.

- **Claude:** `claude -p` with no tools, MCP servers, settings or saved session.
- **The job guard** (`server/job-guard.ts`, sources-are-read-only): every Claude job runs with a PreToolUse hook,
  passed with `--settings`, that refuses any tool call outside the job's grant before Claude Code runs it, whatever
  the prompt or `--allowedTools` say. The default grant is nothing; the plan reader's is the Artifact tool's `read`
  (`ARTIFACT_READ`, never with `out_dir`). A refused call doesn't fail the job: the model is told no and answers from
  what it read. The hook is Node with `-e` (the grant in `FOLLOW_UP_JOB_TOOLS`) and refuses what it can't parse.
- **Codex:** `codex exec --ephemeral` with no user config and a read-only sandbox in an empty temp folder, offered no
  tools (`server/codex-tools.ts`, a-codex-job-is-offered-no-tools). What Codex offers depends on its version, the model
  and the login, so Follow-up turns off what this Codex lists, then reads a request Codex sends to a server on
  127.0.0.1 (a fixed prompt, invented logins, no model) and starts the job only when it offers nothing. The answer is
  kept for an hour per Codex version, model, effort and model provider (the check runs with the job's own provider
  flags, aimed at our server and without its key); the first check takes about 1.5 s. A Codex that still offers a
  tool gets no job: reason `unguarded`, with the tool's name and what to do. A check that fails (a slow machine, a
  crash) refuses that one job and isn't kept: the next job checks again. Codex 0.149
  to 0.179 pass; 0.146 and older can't turn every tool off.
- **Pi:** `pi -p --no-tools` with no extensions, skills, prompt templates or context files and no saved session
  (`piArgs`); the prompt on stdin, from the temp folder.
- **Models from the developer's own setup** (`server/job-models.ts`, `an-offered-model-can-run-a-job`). Settings offers
  every model Paseo lists, and some exist only in that setup, so each CLI gets back the part that says where its
  models live, and nothing else:
  - Claude Code: `settings.json`'s endpoint variables (`ANTHROPIC_*`, Bedrock, Vertex, proxies) and the settings that
    fetch its credentials (`claudeEndpoint`), in a private file, never on the command line (`withGuard`). The agent
    reader's turns get them too.
  - Codex: the `model_provider` its config names, asked from Codex itself (`config/read`) only when `config.toml` has
    one, passed with `-c`; a key or header written there goes by environment variable (`codexEndpoint`). A custom
    provider with an `OPENAI_BASE_URL` gets the provider Paseo gives its sessions. If Codex can't say, the job fails:
    its prompt never goes to the default endpoint instead.
  - Pi: a model only an extension adds loads that one extension for the job, and no other (`--no-extensions -e <it>`).
    `piPlan` asks Pi for its models without extensions and with them, then, for the enabled extensions Pi itself
    resolves (its packages included, never one the developer turned off), which one adds the model alone. No job text
    exists yet; the answer is kept 6 h and dropped when a job on it fails. If it can't tell (a Pi installed as a
    standalone binary, a model that needs two extensions), the job is refused with a line saying so. An id on no list
    runs without extensions, as Pi allows on a provider it knows.
    What stays true: that one extension runs its own code and can read the material and change the request. Its tools
    are off (`--no-tools` covers them from Pi 0.68.0; an older Pi is refused with a line saying to update), and the
    material goes in a private file given as the system prompt, never through Pi's input, where Pi's own inline-bash
    example runs `!{command}`; the job runs in its own empty folder. Checked on real Pi 0.68.0, 0.74.0, 0.87.1, 0.99.0,
    1.0.4 and 1.11.0, beside an extension that adds a provider's web search to every request and must not load.
- **A model that can't run** ends the job with reason `model` and one line: the provider, the model, the cause and
  Settings → Agents (`modelProblem`). Ask and Compass show that line.
- **OpenCode:** a job agent (`server/job-agent.ts`) whose session carries `permission: "deny"` (every tool, Paseo's
  MCP tools included, refused by OpenCode before it runs) and Auto Accept off (`lockedConfig`); a job that still asks
  for a permission fails and is archived.
- **Limits:** one turn, a 90 s timeout (the whole process group is killed), and one job at a time.
- **Budget:** a background or scheduled job waits at the hourly ceiling and while the account it would run on is near its limit
  (reason `ceiling` or `usage`, nothing sent to the model); a click or an agent's call never does
  ([resources.md](resources.md#model-use-the-usage-record-and-the-hourly-budget), invariant 203). Each spec says its
  `trigger` and, where it has one, `workspaceId`.
- **Log:** each call’s row (tokens, cost, duration, trigger) goes to the usage record, `usage.jsonl`. A caller may attach a privacy-safe
  `validationReason` rule code through `diagnose`; never a reply, prompt, name or issue key. Calls the guard refused
  are logged as `refused`, tool and action names only ("Artifact.publish").
- **Any other provider** (`server/job-agent.ts`, `jobAgentRunner`): when neither a CLI runner applies, `AiJobs`
  falls back to `opts.generic`, a short-lived Paseo agent. Paseo refuses hidden internal agents from plugins, so jobs
  run in one background workspace ("Follow-up jobs", home `jobs-home/`, id cached in `jobs-workspace.json` and
  recreated once if it's gone). Background workspaces and their agents stay out of Paseo's lists. Each job creates
  an agent (label `follow-up-job`, `autoArchive`) with the job's system prompt, waits for it to finish, takes
  its last message as the answer and archives it. A permission prompt, timeout or empty reply fails the job
  visibly; with no Paseo connection yet it fails with "Follow-up isn't connected to Paseo yet". Tests:
  `tests/any-provider.test.ts`.

## Summary (internal id `about`)

User-facing copy calls it **Summary** (the Settings → Agents role is "Summaries"; before 1.4.0-beta.28 it was "What's this about?"). Code, RPCs and files keep
`about`.

- **Files.** `shared/about.ts` has the schema, prompt and parsing. `server/about.ts` has `AboutService`,
  `AboutStore` (`about.json`) and the source readers.
- **Reading an agent's steps.** It reads the root agent's latest steps from the live timeline only when Paseo
  already has the agent loaded. Otherwise it reads the provider transcript on disk (`server/transcript.ts`).
- **Linked items.** Only the Linear issues and Slack threads the workspace itself links, through
  the source directory (`mcpproxy call tool-read`, or the agent reader without mcpproxy: [morning-brief.md](morning-brief.md#sources)). It never searches. A linked PR's title and body come from one in-process GitHub REST
  read, or for a GitLab merge request one `glab api` read of the MR (`liveSources`, the GitLab module loaded on demand),
  never a GitHub read of a GitLab link.
- **When overviews are written:**
  - Ahead of time only for non-dormant workspaces in Needs you, up to the daily cap (60).
  - Never while the account Summaries run on is above 85 % of a limit, or while the governor holds background work.
  - Opening the section (`follow.workspace-about` with `open`) starts one when the cached overview is older than
    `ABOUT_TTL_MS` (1 h) and its inputs changed; `refresh` always does. A failed attempt retries after
    `ABOUT_RETRY_MS` (10 min). Its inputs (history, subagents) are read once per workspace; the reply waits for
    them up to 300 ms (`collectWaitMs`), so a fast read answers in full. Past that the view says pending and the
    client asks again after 500 ms, backing off to 3 s (`pendingPollMs`); each ask waits on the read under way the
    same way. The agent tool's `wait` waits for all of it.
- **Agent tool:** `workspace_about`.
- **UI:** `client/about.tsx`. Placement tests: `tests/about-placement.test.ts`.

## Ask for unknown sources

The Morning brief's Ask (docs/morning-brief.md#ask) runs on the Summaries role too: one call plans at most 3 read-only
reads of a server no recipe fits (weekly, or when its tools change), one turns the replies into at most 5 items. Every
call and item is validated; the model runs nothing itself. Off until the developer previews and turns a source on.

## Stack names

The Pull requests page's stacks get a name in words from Summaries' agent, one background call for all that need one
(`server/stack-names.ts`, [prs.md](prs.md#a-stacks-name)). Titles are other people's words, so the job is `outside`:
it runs only on a provider with every tool off. Summaries off: no call, and the page names stacks itself.

## Rename title with AI

A short workspace name from what Follow-up already stored, on Summaries' agent (Settings → Agents → Summaries, Claude
Haiku by default). About $0.001 and 3 s a suggestion. This one-line Haiku subprocess explicitly disables
thinking with job-only environment settings; it does not change Summaries or saved CLI preferences.

- **Files.** `shared/rename.ts` has the name rules (`checkName`), the prompt and the Undo rules; `server/rename.ts`
  has `RenameService`, `RenameStore` (`rename.json`) and `renameDaemon`; `client/rename.tsx` the dialog.
- **Inputs, stored data only:** the name now, the branch, the goal, the Summary sentence, the spec name, PR titles,
  linked items and the titles of the workspace's agents from the cached directory. Never a timeline, a transcript or a
  `fetch_agent` (invariant `rename-never-wakes-an-agent`).
- **Workspace lookup.** `findWorkspace(id)` on newer clients, otherwise 200-row cursor pages. Include background workspaces only when the client reports
  `supportsBackgroundWorkspaces() === true`; omit that option on older clients or unsupported hosts. Never use `idPrefix`: the server accepts but ignores it. No agent or timeline reads.
- **The name.** One rule, `nameRule(limits)` ("Start with a verb. Up to 8 words."), stated word for word under the
  dialog's field and in the prompt, and enforced by `checkName`: sentence case, at most 60 characters by default, no quotes or
  branch shapes. A linked Linear key may go inline after the verb (`Verify ABC-123 parcel mismatch`, not counted as a
  word), never first and never alone; an unlinked key is refused. The prompt carries two short examples. Before `checkName`, `normalizeSuggestion` removes quotes and trailing punctuation,
  drops unlinked keys, moves a leading linked key after the verb, and cuts to the word and character limits on a word
  boundary. Only empty, unchanged or branch-like content needs one retry. If it is still unusable, the best candidate
  stays in the editable field with the rule hint. The developer's edits still pass the strict `checkName`; no invalid
  name is applied. `checkName` returns privacy-safe rule IDs for the job log, never the rejected name text.
- **Name length.** The developer sets both limits in Settings → Agents → Summaries' More: words from 4 to 10
  (`NAME_WORDS`, default 8) and characters from 20 to 120 (`NAME_CHARS`, default 60), saved on the `about` role as
  `renameWords` and `renameChars` in `agents.json` (agents: `set_agent_setting` role `about`). `nameLimits` turns
  them into the limits used; the prompt, `normalizeSuggestion`, both `checkName` calls (the suggestion and the
  rename) and the dialog's counter and rule line all read them, and `follow.rename-status` returns them (`limits`).
- **Limits.** 30 suggestions a day (each model run counts), separate from Summaries' cap. A developer's rename
  click may wait 250 ms for room but is never refused as busy.
  The daily cap leaves an editable field with a limit notice, rather than a suggestion-failure error.
- **Renaming** sets Paseo's own workspace title (`set_workspace_title`) and records the old title in `rename.json`.
  The toast after it has Undo for 10 s; for 24 h the dialog's Undo last rename and `ai_rename undo=true` restore it,
  but only while the workspace still has the name the rename gave it (invariant `rename-is-always-undoable`).
- **RPC boundary.** `renameIssueKeys` selects only Linear-style issue keys before the 20-key wire limit. Artifact
  and document URLs can be much longer than the 40-character issue-key field and must never enter it. Otherwise a
  successful model answer can still fail output validation. A fictional long-artifact fixture guards this path.
- **Errors.** Provider failures and timeouts show “Couldn't suggest”; repairable or still-editable replies do not.
- **Entry points:** the row menu (Home, Follow-up's sidebar view, the panel's More button), ⌘K "Follow-up: Rename
  title with AI", and the agent tool `ai_rename` (planned). Tests: `tests/rename.test.ts`.

### Daemon list audit

Production list requests in `server/` were audited for ignored filters and options:
`server/rename.ts` was the only caller sending `idPrefix`, which the server ignores. It now uses an exact id lookup
across pages. `server/directory.ts` lists agents and workspaces with supported `page.limit` and `page.cursor` only,
then matches locally; its agent refresh uses the same paging. `server/daemon.ts` declares those list methods but
sends no additional list options. The `filter` in `server/data-move.ts` belongs to filesystem copying.
No other ignored daemon filter or option was found. `tests/support/workspace-list.ts` deliberately ignores
wire-only `idPrefix` and `includeInternal`, applies background visibility and pagination, and rejects unmodelled
filters rather than inventing server behaviour. Rename tests share it.


## The Assistant (beta)

One long-lived agent the developer talks to about all workspaces. It routes asks and never does the work: quick things
it answers itself, bigger work goes to a new workspace.

- **Files:**
  - `shared/overseer.ts`: the label `OVERSEER_LABEL`, the digest, routing scores.
  - `server/overseer.ts`: the `Overseer` class and `OVERSEER_TOOLS`.
  - `server/overseer-prompt.md`: its system prompt, generated into `server/overseer-prompt-source.ts`.
- **Lifecycle:**
  - Created only on Start (`follow.overseer-start`) in a workspace under `overseer-home/`. Its id is in
    `overseer.json`.
  - Recreated if archived, from `inboxLoop`.
  - A model change in Settings → Agents applies only on restart (`follow.overseer-restart`). The new agent gets the
    old one's last steps.
- **Per-turn digest.** The worker writes `overseer-digest.json` at most once a minute, only on change, and not
  while background work is paused. The hook injects it at each UserPromptSubmit.
- **Its open asks, every turn.** Before the digest, the same hook says each ask that "Asks you" shows: number, title and
  age (`assistantAsksText`). The worker keeps them in `assistant-asks.json` (`Overseer.writeAsks`, from
  `assistantAsks` and `assistantAlerts`, the card's own source), written when one changes, when a turn starts, and on the
  10-minute check. It is not part of the digest, because the digest can be skipped or old. A put-off ask is in the file
  with the time it is due, so the hook leaves it out until then without waiting for a write.
- **The asks a message is about.** After that list the hook names the asks the developer's own words touch
  (`touchedAsks`, `touchedAsksLine`), so the Assistant settles them in that turn: `record_answer`, `withdraw_question`,
  or say in the reply that it stays open. Touched means the words name its number, share two words with its title or
  options that no other open ask has, or are only a yes or a no while one thing is open. Unsure is not touched, and an
  agent's report or a schedule touches nothing. Stop says nothing (invariant 995): it notes which touched asks are
  still open and not named in the reply, and the next turn's start says those once. It also counts, in numbers only,
  how turns end: `assistant-asks-count.json` ([data-files.md](data-files.md)). A provider without hooks gets none of it.
- **It closes its own asks** with the tools any agent has: `record_answer` when the developer's words answered one,
  `withdraw_question` when one no longer matters, and `needs_you` with `replaces` when a new ask takes an old one's place.
  The handlers find its record through `onOwnAsks`. `dismiss_question` is for another agent's question; given the
  Assistant's own workspace, it names the right id (`askWorkspaceRefusal`).
- **Its tools** come through `follow.overseer-act`: `workstreams`, `agent_digest` (the transcript on disk for an
  unloaded agent, never its timeline), `route_candidates`, `send_to_agent`, `start_workspace` (dry run, then
  confirm; it runs as Dispatch's Create PR, or with `pr: false` as Do the work, [dispatch.md](dispatch.md); `provider`, `model` and `thinking` pick the new
  agent, as Dispatch's Agent chip does) and `rerank`. A followed main agent's `start_workspace` is a separate tuple with
  one call instead of a plan ([dispatch.md](dispatch.md#an-agent-starts-a-workspace)); the Assistant keeps this one.
- **A forward comes from the Assistant.** `send_to_agent` queues the developer's words with the Assistant's own agent
  as the sender (`from` on the queue item, Paseo's `sourceAgentId`), so the agent's chat shows Paseo's "Sent by
  Assistant" bubble instead of a bubble that reads as the developer typing there. Under that header the text opens with
  `From the developer:`. Where Paseo can't name the sender (a host before 0.21.5, without `agentMessageProvenance`; the
  Assistant's agent not loaded or archived; an agent on another host, which goes through that host's copy) it goes as a
  plain message opening `From the developer via the Assistant:`. Either way the agent knows whose words they are.
  When the Assistant's own chat couldn't be read, twice, it opens `From the Assistant. Follow-up couldn't check whether
  the developer wrote this:` instead (`UNCHECKED_PREFIX`), and the tool's reply says so. That is the Assistant's message
  everywhere, also as plain text (`ASSISTANT_PREFIXES`), and answers no ask. The same goes for what it passes on of a
  message nobody can say they wrote (`UNPROVEN_PREFIX`), and `record_answer` refuses when only such words came since the ask.
- **Past conversations.** Transcript Search's native tools (`transcript_search_conversations`,
  `transcript_read_conversation`) reach the Assistant like any interactive Claude or Codex agent with a workspace;
  Follow-up adds nothing. The prompt points "when did we decide X" questions at them with scope `host`, since the
  default scope (its own workspace) holds only its own chats.
- **Questions are requests.** What the developer asked (anything from Telegram, or `send_to_agent` with `question`)
  carries a request id and how to answer, and the answer comes back to the Assistant, which tells the developer what
  matters where they asked, never "Sent to <workspace>" or an agent's raw answer ([channels.md](channels.md#answers-come-back)). `agent_digest` lists the workspace's open tasks, so status
  questions are answered without asking the agent.
- **Who counts as the Assistant** (invariant 1246, `server/assistant-caller.ts`): the agent it runs as now, never one that
  only carries its label. `needs_you`, `show_card` and `request_secrets` use its own record, since its workspace is
  never tracked ([secrets](needs-you.md#secret-requests)).
- **Its asks are questions** (invariant 1153): a `needs_you` decision or action is a question on its own record,
  answered from its panel, its chat, its row, Telegram or Slack ([assistant-cards.md](assistant-cards.md#its-asks-in-one-place-invariant-1153)).
  It has no `make_main_agent` or Wait; those are for workspace agents. It waits on other agents' PRs with `tell_me_when`.
- **Big work goes to a workspace** (invariant 1137, `assistant-hands-big-work-to-a-workspace`; `shared/handoff.ts`,
  `server/handoffs.ts`). Quick things are the Assistant's own: answers, lookups, a single action, a short read-only
  check. A job that needs subagents, code changes or a PR, or a long run goes to a new top-level workspace with
  `start_workspace` and `pr: false`: New's hidden Do the work action (`HANDOFF_ACTION`, its line `HANDOFF_LINE`: the
  whole job there, subagents when they help, a PR only if it changes code, Done when finished). `task` is the goal plus
  a short brief pointing at what the Assistant found. Its own main agent runs it, never parented to the Assistant, so
  the work has a sidebar, tasks, PR tracking, cards and Needs you like any other. The developer's own words, quoted, are
  the go-ahead ([below](#a-true-quote-starts-it)). The start
  is kept in `handoffs.json` with where it was asked (this chat, Telegram, Slack); once the workspace exists, each new
  question its agent opens (`ask_question`, `needs_you` decisions) and each Done that holds, Follow-up queues the
  Assistant one message (once per key, to the live Assistant only, never one it starts for this) with the workspace's
  name and link (`workspaceLink`: `https://app.paseo.sh/h/<server id>/workspace/<id>`, Paseo's own route), and the
  Assistant says it there in one line. The ask stays the workspace's card in Needs you; nothing is copied. A question in
  work that was asked for on Slack or Telegram goes the way of every decision there instead
  ([docs/channels.md](channels.md#decisions)). A handoff
  queued for another host isn't reported back. If the Assistant starts a subagent anyway (Claude Code's Agent, Paseo's
  `create_agent`, `paseo run`), the hook's PostToolUse adds one plain line pointing at `start_workspace` pr=false, at
  most once in 10 minutes (`assistantSubagentNudge`); nothing is blocked.
- <a id="a-true-quote-starts-it"></a>**A true quote starts it** (invariant 1612, `a-true-quote-starts-it`, `server/open-requests.ts`).
  The Assistant passes the developer's own words for a start as `asked` (`start_workspace`, `dispatch`), and Follow-up checks only that they
  stand in a message the developer wrote to it. What they mean, and whether they were taken back, is the Assistant's to read.
  - *What a quote is:* four words in a row or more of one message, or a whole message. Case, spaces, quote marks and a chat
    line's own marks (`*bold*`, `&amp;`) don't matter (`wordsIn`); in scripts without spaces three signs are one word. A shorter whole message
    counts for the issue it names, or as the answer to the question in the Assistant's message right before it (`shortFor`), when that
    question was there in full before they pressed Send (`seenBefore`). A Reply answers the row it quotes, and one on Slack or Telegram the message it is about (`aboutAnother`), so there it isn't one.
  - *Whose words:* `theirOwn` says who wrote the message (`only-their-message-counts`), so a program's message without a
    mark, the Assistant's own continue note too, never counts. One sent with Dictation counts
    when the recorded words are all of it, each recording for the first message that has them (`saidBefore`). A message that reads like theirs while nobody can tell who wrote all of it, or when or in what order (`maybeTheirs`, `judgedAt`),
    starts nothing, and an older question isn't answered past it. In one of theirs, a forwarded or pasted part,
    a quoted line and the words on a card aren't theirs, and neither is something in quote marks that the Assistant had said, however far back; what they typed on a card is.
  - *How far back:* this chat page by page, 4,000 rows or 14 days (`QUOTE_ROWS`, `QUOTE_BACK_MS`); the first page of 40 usually has it. Then the
    chats of the agents it ran as before (`overseer.json`, `before`, up to 5), where Paseo reads a stopped agent's stored chat without starting
    it (0.22). When it can't be read, or not to the end, the start goes on a card and the refusal says so.
    Two limits: a message sent with Dictation counts for the day Dictation keeps its recording, and a line's message only while Follow-up has it in its
    list of deliveries (30 days, none from before 2.12). After that it gives a card, which says that nobody can tell who wrote it.
  - *Used:* the claim writes the message, the place in it, the issue and the work to `asked-starts.json` before the start is
    recorded. So the same words start an issue, or the same work, once, also after a restart; one message can start several;
    and the same words in a later message are a new request. A start that failed gives them back.
  - *Its own idea:* without a quote it goes on a card with one press. Settings → Agents → Work you didn't ask for (`own_ideas`) changes that to
    Do it; `set_question_mode` can only set it back to Ask me first.
  - *After:* the reply has the whole message with its time (`said`), so the Assistant sees a "don't" it cut off. The chat shows the start as a row with its
    workspace and Undo, for an hour ([docs/dispatch.md](dispatch.md#a-dispatch)). Asked for on Slack or Telegram, Follow-up itself says it there once it
    runs, in the quoted message's thread: one line with the link and an Undo button ([docs/channels.md](channels.md#a-start-is-said-there)).
  - *On another host* the start has the same Undo, in New there: the queued item's id says that the Assistant made it (`assistantStart`).
    A host with a Follow-up before 2.12 has its usual Undo of 10 minutes, without the check. No link comes back to the chat; the Assistant is told both.
- **One press starts it** (invariant 1449, `a-press-runs-its-plan`, `server/held-plans.ts`). When only the developer's go-ahead is
  missing, `start_workspace`'s dry run gives an `askPlanId`. The Assistant puts it on an option of its card
  (`needs_you`, `approves: [askPlanId]`, up to ten), and the worker keeps the plan on the question (`question.plans`
  in `state.json`) with everything the card names already picked: project, base, branch, agent, title, the new agent's
  first message. The option's label and consequence are the worker's own words for that plan, the Assistant's are
  dropped, and what else goes to the new agent stands whole on that option when it is one short line, else in the
  card's background, after its option's letter (refused over 4,000 characters, never cut; a failed press that no card
  can hold whole offers Plan it again). That part is made anew from the plans
  still on an open card whenever they change, after the Assistant's own words; a closed card keeps the text it had. The line names only what
  isn't the usual (`view.own`): a name that isn't made from the issue, a base that isn't the project's default, an agent
  that isn't New's default. The app gets no plan, only `starts` on such an option (`withoutPlans`: which plans, by short ids; every answer and feed goes through `leavingFrom`): while it is picked
  with no note, the card's button says "Start it" instead of "Send to agent".
  - **At most what was shown.** A press gives `starts` back, from the app and from a message on a chat line
    ([channels.md](channels.md)). When the option holds a plan that wasn't there, or the press doesn't say (an older
    app), nothing is recorded and nothing starts (`onlyWhatItShowed`): the card is shown as it is now,
    and the toast and a row's chips offer Open, never Retry (`isStale`): the same press would be refused again.
  - **The press.** `developerAnswer` records the answer and marks the picked option's plans `due` in one write; the
    other options' plans are used up. `HeldPlans.run` then reads Dispatch's preview again. Same agent, nothing that blocks it,
    no issue that got a workspace since: it dispatches with the plan's id as the dispatch's id, so a second try is the
    same start. New commits on the base, or a reworded action, change nothing. The answer goes to the Assistant once
    the dispatch's record says how it ended ("What this press did: …").
  - **The Assistant's brief** may name other issues. The card's line lists only the approved ones, and `briefLines`
    tells the new agent that the work is those only.
  - **It didn't start** (something changed, it failed, or a restart cut it off): the developer gets a new card with the
    reason and a new plan, or Plan it again when none can be made. The Assistant's chat draws that card at the end of the
    turn that tells the Assistant about it ([assistant-cards.md](assistant-cards.md)). The old plan is used up. While Paseo is away the
    press stays due and is tried again; at the worker's start, `HeldPlans.open` picks up what was due.
  - **A press with a note or a picture** runs nothing by itself, whatever the note says. It approves exactly that plan:
    the Assistant reads the note, then confirms the plan by its id, and the note goes along. It runs and ends as a
    bare press does: a failure gives the new card and a message, and the plan is never called started. It can't be
    confirmed before the Assistant has the answer. If it says no, the same plan can go on a new card, which takes the
    approval over ("asked again on Q5") without the old note; a go-ahead in chat gets a fresh plan without it too, and the dry run's reply says which note it leaves out. A note
    still on its way can't be passed over by a new card; one that never comes can't be confirmed, only asked again. While it waits (Paseo is away) the card says
    why, and once it starts after a "waits" reply, a message says so.
  - **One piece of work, one start.** Every start of a held plan and every start the Assistant makes passes one claim
    (`claimIn`), in the write that makes it certain: the press itself, the confirm of a noted plan, or right before a
    start in chat is recorded (Dispatch's `claim`). A start the developer makes in New is never claimed or refused.
    - *Refused:* another start on its way that shares one issue is enough (with no issue: the same project and the same
      branch or name). So does an answer about that work the Assistant doesn't have yet: queued, sending, retrying, or
      held by Paseo until its turn ends. For a held one the chat decides (`arrival`); a new turn counts only when the
      chat can't be read. One that never comes refuses nothing: it failed, went to a chat that isn't the Assistant's any
      more, or isn't there after a turn that began since has ended too. A plan whose card is closed, or that was passed over, never starts; the refusal says why.
    - *Used up:* only what the start covers whole, on an open card, an approved one or a closed one. A card with
      nothing left to start closes ("Started in chat.", "Started from Q4."); one that offers more stays, and its option
      says what started and starts the rest.
    - *Given back:* a start in chat that was refused, failed, or has no record after a restart gives back what it used
      up (`plan.by`): the card opens again through `reopenAsk` with the reason on top, and the Assistant gets a
      message that says what became of the card. A card that came back goes to Slack or Telegram again, once each time
      (`forward`'s `again`); its old message there starts nothing. Folded, it says why on one line. The
      reason never shortens the question: it is cut to the room left, or stands over the text above the options (`sayWhy`).
      A card asked again with another plan and no context keeps the Assistant's own words from the one it replaces (`keepOwnWords`). The text
      above a card's options is only about what they still start. On a card that was answered, only a plan on the option the developer
      picked themselves comes back, as approved; after any other answer it stays used up. A write that fails is tried
      again on the timer. A start the developer cancelled gives nothing back, and the card says they cancelled it (its closing reason too, once every start on it was cancelled). A press that fails has its own new card instead.
    - *The dry run* that equals a plan on an open or approved card gives back that plan's id and names the card. With no
      issue it also names any other such card in the project, since reworded work can't be told apart by its text.
  - **A press never waits without a word.** When the starts can't be read or a run breaks, the card says why
    (`delivery.reason`), it is logged, and it is tried again on a timer. Presses start one after another, so the check
    before each has a limit (`CHECK_MS`): when it runs out nothing was recorded, and the plan stays due under its id.
  - **The same work on two cards:** a press on one closes the other ("Started from Q1."). When that start came to nothing, the
    other card says so instead, with the reason and the new card's number (`unclaimIn`). It stays closed.
  - **What isn't a press:** another agent's `answer_question`, `record_answer`, an answer quoted in chat, a brief's
    copy of the question (refused). The start gate never reads such an answer as approval for another start.
  - **A press on a card without a plan** (invariant 1453, `a-press-is-remembered`, `pressFor`) covers its issues until it is used,
    whatever the developer says in between; the newest answer on that card is the one that counts.
    - *What it covers:* the issues on the picked option's label; without any there, the question's one issue. A
      question about several with a label that names none covers none.
      A pick that names no issue at all stands for one start, only while it is their newest message. "Not ACME-12" in a label
      takes that issue out, and "New workspace for the docs cleanup" isn't for the question's issue (`forOther`).
      A bare Yes or Start is a press only when the question itself asks for the start (`asksStart`).
    - *The note on it* goes to the new agent. What it says is the Assistant's to read.
    - *Used:* what was started on it is kept on the question (`used`), so it never starts the same issue twice. The list is
      written with the answer: one from before that has none, and never counts. A start on another host has no record
      here (`unrecorded`): when a restart cuts it off, the press stays used and the Assistant is told to look for it.
    - *On another host* (invariant 1474, `HeldPlans.landed`, `FleetStore.onEnd`): a start queued there is on its way, also after a restart, so the same work
      can't start here meanwhile. What it used up comes back only when nothing started for certain: that host's Dispatch
      refused what it was given (no such project, an unknown action: those say "Nothing started", `Refused`), or it
      waited a day and the app never began to hand it over (`tried`). A device says that before it does (`trying`), and is refused once the item left the queue. That host's Dispatch gives every hand-over of one item the first one's answer. "Is starting already" isn't such a refusal: it can be this very start, handed over a second time. The Assistant hears the reason, also when there was no press to give back. After that, a timeout, no answer or an
      older host's error nobody knows: the press stays used, and the Assistant is told to look on that host before it
      asks again. The limit: once that host has recorded the start, a failure there is shown there and isn't reported here.
    - A start that failed gives the press back, and the notice says that the answer counts again unless they answered about it since; the next dry run decides.
    - The new agent gets the note of every press the start stands on, once each, in the order they were written (`notesFor`),
      looked up by the key the gate asks about (a GitHub issue's too). Of what the developer typed, only the message
      that asks for this start goes along (`requestFor`). A plan approved with a note ends the same way, in the dry run and the
      confirm alike (`approvalEnded`), and once more right before its start is recorded (`HeldPlans.stands`): one taken
      back while it was checked starts nothing, and no new card asks for it. When the chat can't be read there, nobody
      can tell, so nothing starts and the usual card comes back. One start_workspace call reads the chat once
      (`Overseer.once`), their last message and their earlier presses off the same read (`chatNow`), and the claim reads
      it anew, so a "not now" in between counts.
  - A card that is replaced, withdrawn or removed takes its plans with it (Undo gives them new ids), and a start the
    developer asked for in chat closes the card that offered it.
- **One press does it** (`a-press-runs-any-plan`, `server/card-acts.ts`, `server/card-runner.ts`). An option of its card
  can also do something else the Assistant planned: send a message to an agent or answer its question, ask reviewers, rerun checks,
  send repairs, tidy the list, or change a setting. It puts the dry run's `planId` in `approves`; `send_to_agent` and
  `send_repairs` have a `dry_run` for that. One option starts work or does something else, never both.
  - **On the card.** The worker makes the dry run again and keeps the call with the question (`question.acts`). The
    option's label and consequence are its own words for it (`ON_A_CARD`), and `items` holds what would be done, one by
    one. What a card can't say whole is refused, and so are two settings changes on one option that touch the same thing
    (`clash`; how pull requests ship is one thing): one call saves all of it or nothing. From then on the plan's own confirm is refused.
  - **Which tools.** `ON_A_CARD` and `OFF_CARD` name every one, and `SETTING_FIELDS` every field of the settings tools; a new
    one that is on neither is refused, and `tests/card-acts-list.test.ts` fails. Nothing that merges, posts, closes or
    archives is on it, nor whom a chat line answers.
  - **Another agent's question** stands on the option in its own words, with the whole answer. The press carries both the
    question and its text (`carries`), and one that changed since isn't answered. One that may ask to merge, post, close or
    archive (`speaksOfActing` in `server/their-word.ts`: the same verbs as for the developer's own words, and `saysMerging`, which
    reads a label's words too, so "ship it" and "push to main" mean a merge in both) can't go on a
    card: it is answered on its own, and the refusal has the Assistant say which question it is and in which workspace.
  - **How pull requests ship** (`server/workflow-words.ts`) is worked out from the saved workflows before and after the
    change. Letting agents merge, or reply and close threads, by themselves is said first and in those words, with what
    is so now. A workflow it names is shown with all it holds, and that is what the press is compared with. The save
    compares once more (`shown`, `saveWorkflow`) and changes nothing when a workflow was edited in between. A card about
    one repository's own fields is held to those fields only ([a press changes its own part](prs.md#what-an-agent-may-do-on-a-pull-request)). A workflow
    picked for a repository is a change where the rule picks the same one too: a later change of the rule tells them apart.
  - **The press** is recorded and made due in one write. `CardActs.run` then makes every dry run on that option again
    and compares `items`: targets, values, the message, the commit for a repair or a rerun, never ages or counts. One
    that differs holds the ones beside it. Each is `begun` on disk before it runs, and the answer goes to the Assistant
    once it is known what became of all of them ("What this press did: …"). Settings and the list change as the
    developer's own click does, and a mark of theirs is recorded as theirs. Reviewers are the ones the card showed, whoever
    the default is by then, and a rerun is compared by the commit it reruns.
  - **A message** is shown whole where it is pressed: under the picked option in the app, and on a chat line up to 700
    characters. A press that doesn't say it was shown whole (`Shown.whole`: a longer one on a line, an older app)
    sends nothing and says to open the card; a row's quick button opens it. Words added
    there still reach the Assistant, which puts the message on a card again if it stands. When the agent can't answer back, the
    answer says so. It goes out as the Assistant's, with "sent on
    the developer's press", never as words they typed, so it approves nothing with that agent. The same message sent in
    chat meanwhile closes the card; one only queued for another host doesn't, since it can still expire there. What a line hides (redaction) isn't shown either (`shown`): when the message there
    isn't word for word what was meant, no option that does something is pressed on it.
  - **Only a press does it.** Making a card, checking it and looking after a restart all go through `AgentActions.dry`,
    which only ever plans, whatever the arguments say; a tool that would act without a plan is refused before it is
    called. `tests/a-card-runs-only-on-a-press.test.ts` takes every tool on the list through that with everything watched.
  - **It didn't happen**, or only partly: the answer says which did and which didn't, and a new card holds only the rest,
    planned anew. Only a refusal before it began is "not done". When Follow-up restarts in the middle, or
    the act throws, what can be read again is (`readBack`, `shows`): done only when that shows it, else offered again or
    said why it can't be done any more. A new Compass source has no id to look for, so one that holds the same is it
    (`hasSource`). A message, a rerun or a repair may have gone, so the card says that nobody knows,
    and why, and recommends leaving it.
  - **Two minutes for a press** (`runMs`), everything in it included, and half a minute more for its new card: then the next
    press goes on. A press that is over is given up on before the card says anything. Whatever wakes up later asks right
    before it sends, starts or saves (`began`), also between two pull requests and after a message's delivery is noted, and stops there. So "not done" stays
    true, and one that had begun is "nobody knows". A new card whose dry run doesn't answer in time asks for a new plan.
  - **A note or a picture** with the press: nothing runs, and the Assistant reads it and does it itself. While Paseo is away the press stays due and is tried again.
- **What it does only on the developer's word** (invariant 1484, `the-assistant-acts-on-their-word`): Follow-up's own tools
  merge, turn on merge when ready, fast-track, approve, send a review, reply, close an issue, archive a workspace and
  file a report for the Assistant only when the developer said so themselves. `server/held-acts.ts` lists which calls those are.
  - *Where it is asked:* right before the act, by the worker, from the chat (`TheirWord.run` in `server/their-word-gate.ts`).
    What the Assistant says the developer said is never asked for or read.
    A review GitHub couldn't be read for, or archiving when no workspace is ready, doesn't run and says why; undoing a
    start that still waits only cancels it. Before a label is put on, how that repository merges is read when it isn't
    known (`LabelQueues.mergeLabels`): the queue's own label counts, and every label whose name or description says it merges (only a name like "do-not-merge" takes one out).
    When it can't be read, or an app merges there by a label nobody is sure of, no label is added.
  - *Which messages:* every one of the developer's since the Assistant's last finished answer (`theirMessages`), typed in the
    app, on Slack or on Telegram, also one that came in before that answer's last line. A worker that didn't see the turn begin takes only the chat's newest prompt. Another agent's
    message, a forwarded one, an answer another agent gave and anything quoted are not their words. An option they
    picked on a card isn't either, but one that says no takes back what they said before it; what they type under
    Something else counts, about what the card asked.
  - *Whose words they are* (`theirOwn`, `only-their-message-counts`): a message counts as theirs when they typed it in Paseo's app or
    Follow-up delivered it for them (a line, an answer). In an agent started from New the words they typed there count, for its first message alone, and
    with Dictation the words they sent with its Send, when those are the whole message: each recording counts for one message, the first that has its words (`saidBefore`). Anything else, a message sent from a terminal too, asks first. It allows
    nothing and answers nothing, but taking back needs no proof of who wrote it (`maybeTheirs`): a no in it still takes back what they
    asked for before, and no older request for a workspace stands behind it. Only a message that a program is known to have sent says nothing at all. What an agent (`overseer_ask`) or Follow-up itself tells the Assistant is noted with its sender for that.
    *What they say through Paseo by Voice* counts like what they type (`spoken-counts-as-typed`), everywhere this check is asked. The worker asks
    that plugin about each such message (`voice.vouch {v: 1, agent, message, text}`, answer `{v: 1, counts}`, `vouchedFor`): yes only when it sent this very
    text to this agent under this id and its switch "What I say counts like what I type" is on. Anything else is no, a plugin that doesn't
    answer or doesn't know the call too, and then the next rule holds. For what a spoken "yes" is about, the time in its first line counts, less 5
    seconds. Known limit: that says what stood in the chat by then, not what was read out to them. A prompt that holds several messages counts
    for nothing here either. The hook can't ask, so it goes by that line to remind an agent of its open ask; `record_answer` asks. Another known limit: a picked option's
    own answer line has to be sent by the card, never spoken.
    *Words that were heard* (`heard-words-allow-nothing`) by any other plugin, or without that yes: a plugin that writes what a person said into a chat can have misheard it, so it marks
    the message by how its first line begins: `[<name>, a plugin, wrote this message at <ISO time>. The person spoke`. For example
    `[Ear, a plugin, wrote this message at 2027-01-15T08:00:00Z. The person spoke to a speaker.]`, an empty line, then the words. Only that beginning
    counts (`heardWords`). The message shows as theirs and the agent acts on it, but it allows nothing and picks nothing on a card, whatever its id; a no in it
    takes back. `record_answer` refuses while all they said to that agent since the ask was heard, and an answer the Assistant passes on (`reply_to_ask`) goes
    out as its own, with the mark, unless what it is answering holds words of theirs that count and none that were heard. Known limits: a plugin that doesn't write the mark isn't
    recognized, and what an agent says it heard in its own words isn't either. Voice notes on Slack and Telegram and Dictation's Send count as typed.
    Everything asks first while a record it needs can't be read (`server/sent-records.ts`). Follow-up's own boxes in the app send with a typed message's id, and the worker's sends refuse to go without one (`server/worker-send.ts`). In a Reply only the words below the line about its row count. Every permission uses this one check: this
    one, a pull request step, a workspace they asked for. Flags keep their own (`classify`).
    A message Smart Session sends again after a full conversation (`smart-session-resend-<uuid>-<first id>`) is judged by its first id
    (`idsOf`) and the time in it, at its first row when the chat still shows that (`judgedAt`). When something that
    may be theirs came in between, sent again or not, or the chat wasn't read back to when they first sent it, it allows nothing, so the
    order of their words is never in doubt. What was used before isn't used again. A message without a time allows nothing, and a no in it, or in their answer on a card, still takes back what came before it.
  - *What counts* (`coveredBy` in `server/their-word.ts`): an instruction with the act's own verb and the name of what it is about
    ("merge #12 and #13", "archive Refunds export"). Every part of the sentence has to be readable: an instruction, a yes, thanks
    or "looks good". One other part ("ask Dana and merge #12") and the whole sentence allows nothing. A message that also says or asks
    something else ("what does Dana mean?" over a pasted line) allows nothing either; the order in a message of its own does.
    "When it's ready" goes with a merge only. What they type on a card counts too, under Something else and on a question without
    options (`answersOf`); a picked option doesn't, and a no in one still takes back. A typed answer that reads like a pick
    ("B — not that one") is theirs when the question asked in that chat has no options and was answered with exactly that (`typedAnswer`). After a question about what to write, the message is the text.
    A question mark right behind a link (`linkOf` in `shared/link-end.ts` says where a link ends) makes its sentence a question.
  - *"It", "them" and a yes* are about what they named themselves since the Assistant last wrote, else about what its last message
    named. An answer on a card is about the question it was given on (`askedIn`: this agent's own with that number, without a draft
    on it for somebody else); when that isn't exactly one, about the title in the answer itself. A yes also needs that message to ask one question that is itself that instruction ("Shall I merge #12?"). Under another
    agent's message on a line, neither counts. That message had to be finished before they sent theirs (`seenBefore` in
    `server/start-workspace.ts`): what was still being written, or came while theirs waited, is no message to say yes to.
    The time of theirs is when they pressed Send. With Dictation it is when the recording began, the latest moment its record is sure of.
    A name that fits two of the people saved for the repository names neither.
  - *What doesn't:* a question, a condition, a name that fits two things, and what follows a colon ("Dana: merge #12"), which is
    somebody else's words or the text to post. A stack goes along when they said "and its stack". A text that gets posted is theirs or
    was shown to them whole, and a review goes as the kind they said. A report with
    pictures that would become public is always a card.
  - *Taking it back:* a no, for what it names or for all, and anything after the instruction that isn't thanks, a question about
    something else or another instruction ("hang on", "I meant #13").
  - *Once:* each message allows each act on each target once. It is used up in `assistant-word.json`, in one write for the whole
    call, before anything runs. What the answer says didn't go gets it back, and so does a report that wasn't filed; what others may have seen all the same doesn't. A
    batch runs only for the pull requests that were checked.
  - *Otherwise a card:* nothing runs, also for the ones in a batch they did ask for, and Needs you gets one card with what the
    act is (beside its Done), which ones aren't covered and why (under it), the text to post, and a link that opens each. The same call again, or a part of it, finds that card. It closes
    by itself when everything on it is merged, closed or archived, or once exactly that went on their word (`Question.awaits`). A chat
    that can't be read, or words that can't be saved as used, end the same way.
- **Overrides.** `FOLLOW_UP_OVERSEER_PROVIDER` overrides the model, for isolated test daemons only.
- **UI.** Home's Assistant card (`client/home.tsx`) and the Command Center item "Ask the Assistant"
  (`follow.overseer-ask`).
- **Several hosts, one Assistant** (invariant 478, `shared/assistant-host.ts`, `server/fleet.ts`,
  `client/assistant-host.ts`). With Follow-up on two hosts or more there is one Assistant. The app chooses its host:
  the newest choice stands while that host has Follow-up (asleep or not; nothing takes over on its own); two
  Assistants meeting keep the one whose sources are set up, else the one started first; a fresh fleet takes the host
  with most tracked workspaces. Every copy is told (`follow.set-fleet`); the others archive their own Assistant (its
  `overseer.json` and daily messages stay) and skip the one-host jobs: the periodic recreation, the morning round
  (Linear queue, sources, Compass), the daily message, the ranker, PR statistics and the Pull requests page's warm
  read. The app routes those surfaces' RPCs to the Assistant's host from any route (`ONE_HOST_RPCS`,
  `useRoutedRpc`), opens its chat on that host whichever host's copy drew the row, the card or Open full
  (`client/open-assistant.ts`), and carries the other hosts' rows to it while open, so `workstreams`, `route_candidates` and the
  ranker see every host (rows name their `host`; another host's say `asOf`). `send_to_agent` to an agent on another
  host is queued ("Queued for laptop") and goes onto that host's own message queue the next time the app sees both;
  one older than a day is dropped and `assistant_host` lists it. The panel's header says "on dev-box"; Settings'
  host line says what runs there. A worker never told (one host, an older app) runs everything, as before.

## Priority ranker (beta)

- **Files.** `shared/ranker.ts` has the prompt, input fingerprint and validation. `server/ranker.ts` has `Ranker`
  and `liveRankSources`.
- **Inputs:**
  - Follow-up's own state.
  - The developer's Linear queue, from the Morning brief's snapshot ([morning-brief.md](morning-brief.md)): its top
    100 issues by priority plus every issue that changed since the last workday's sweep, each with its change ("raised
    Low → High"). The ranker makes no Linear call of its own; with no snapshot yet it asks for one sweep first.
  - Slack DMs and mentions (and unread mail, when on) back to the start of the last workday before today
    (`rankChatSince`: a Monday reads Friday's asks), or the brief's chat setting when that reaches further, never
    more than 7 days. Up to 50 per search and 100 in the prompt (`RANK_READS`, `RANK_LIMITS`), read through the source directory (mcpproxy, or the agent reader). On the agent reader a background read of the same call reuses the morning's result for 3 h, so the hourly run adds no turns.
  - Open review requests, from the Pull requests page's search (`PrInbox.reviewRequests`, invariant 373): its copy
    under 10 minutes old, else that search once. The ranker runs no search of its own.
  - The weekly planning artifact, read through one Claude turn with only the Artifact tool's read (the job guard
    refuses every other action), at most once a day. Its link
    is Settings → Connections's ([morning-brief.md](morning-brief.md#settings)): `FOLLOW_UP_PLAN_URL`, else a pasted
    link, else the newest a Compass source with Posts the plan shared (or last week's).
- **Prompt size.** The role's `maxPromptChars` defaults to 120k characters: at real sizes (2026-12-16) the larger
  queue and chat window came to about 75k, 1.3× the earlier input. Over the cap, resting workstreams and list tails go first.
- **Replies are kept item by item** (invariant 957, `ranker-reply-kept-item-by-item`). `parseJsonReply` repairs almost-JSON
  (a stray closer, a trailing comma, a cut-off end; `repairJson`). `rankReplySchema` keeps every item with a workspace id and a
  score (text numbers read as numbers, held to 0–100) and counts the rest in `invalid`, which goes to the log. A reply
  that still isn't JSON, or whose every item was bad, is asked once more (`rank-retry`); a second failure fails the run.
- **When it runs.** It hashes its inputs and calls the model only when they changed. It runs hourly on the
  developer's workdays, 08:00–20:00 in their zone (the brief's clock: Settings → Connections's zone, else the device's, else the host's; the workdays
  are the zone's usual week), within the daily cap, while the governor allows background work. New notes and Ask items rank sooner, but never
  within an hour of the last ranking: they share the next one (invariant 1308.4, `changes-share-one-ranking`).
- **The plan is read once a day** (invariant 1308.3, `one-plan-read-at-a-time`). One read costs about 55,000 tokens, so
  two who need the same link share it, the background reads only when the ranking after it can still start (`PLAN_KEEPS`),
  and after a failed or empty read it waits four hours (`PLAN_AGAIN_MS`). A read and a ranking in one hour can pass its
  120,000 tokens; then other background work waits for the next hour. Until then the ranking uses the last plan, or none.
  A press in Settings or Re-rank now is never held.
- **Not started** (`notStartedFrom`): issues that are Urgent, or were raised to High or Urgent since the last workday,
  with no workstream naming their key. Read from the queue, never asked of the model.
- **Output:** `priorities.json` (`server/priorities.ts`, `shared/priorities.ts`) and `ranker.json`.
- **One row shows the reason.** A priority is stored per workspace, and its score orders every row of that
  workspace. A workspace can have several Home rows, one per flagged root agent, and the reason was written about
  the row the ranker read. That row is `row` on the stored priority, and only that row shows the reason. A priority
  for the whole workspace (`set_priorities`, or one stored without `row`) shows on the workspace's only row, its own
  `ws:` row, or its main agent's row (`priorityRow`). The invariant is `row-lines-own-row` (`homeViolations` in
  `shared/status-invariants.ts`).
- **RPCs:** `follow.rank-status`, and `follow.rank-now`, which returns at once; poll the status.
- **Agent tools:** `set_priorities` (an agent can supply priorities itself), `priorities`, `rank_status`,
  `rerank_priorities`.

## Recovery agents

`follow.recover` (`run_recovery`) starts a separate agent that rebuilds missed PRs and tasks from a workspace's
history.

- It runs only when started, and never edits code.
- `server/recovery-config.ts` copies the main agent's settings and applies the recovery role. A different provider keeps
  the copied system prompt, MCP servers and preapproved tools, and drops provider-specific options; its permissions are
  asked for by the shared rule (`shared/launch-mode.ts`).
- What is copied depends on the daemon's version (invariant `recovery-says-what-it-left-out`), never on whether a file is
  there:
  - Before Paseo 0.23: everything, from the main agent's saved record, its MCP servers included, with its live model,
    mode, thinking and features on top. A record that is missing or names another agent stops the start.
  - From 0.23: only what Paseo gives. That is the live settings, the provider options, and for most providers the system
    prompt and the preapproved tools. Paseo never gives an agent's MCP servers, so recovery has only Follow-up's own. The
    context file (`mainAgent.notCopied`) and the log name what wasn't given, never a value. An agent Paseo can't return
    stops the start.
  - A version Paseo doesn't say stops the start.
- `server/recovery-handoff.ts` proves a handoff from the caller's own record, without loading the previous agent.

Tests: `tests/about.test.ts`, `tests/overseer.test.ts`, `tests/ranker.test.ts`, `tests/agent-settings.test.ts`,
`tests/recovery-config.test.ts`, `tests/recovery-handoff.test.ts`.
