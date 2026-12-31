# Provider hooks

## Installing the hooks

`server/agent-hooks.ts` (`AgentHooks`):

- **What it installs.** It writes `agent-hook.mjs` (from `server/hook-source.ts`, generated from
  `server/agent-hook.mjs`) into `plugin-data/follow-up/`. It adds one command per event to Claude Code's
  `~/.claude/settings.json` and Codex's `~/.codex/hooks.json` for SessionStart, UserPromptSubmit, PostToolUse and
  Stop. For PreToolUse on `Bash` and `Monitor` it adds `pr-guard.sh`, which asks the worker before a shell command that
  names `gh`, `gt`, `glab` or `hub` ([prs.md](prs.md#the-shell)); a `claude -p` or `codex exec` an agent runs counts as that agent there.
- **When it's written.** `AgentHooks.start()` rewrites `agent-hook.mjs` and the settings entries on every worker
  start (each plugin load or reload). `stop()` removes them at teardown.
- **Reversible.** Entries end with `# paseo-follow-up-hook`, and `reconcileHooks` removes them.
- **One entry per daemon** (invariant 315). Two Paseo daemons under one OS user share these files. Each worker adds
  and removes only the entry that runs its own data dir's script, so both daemons' hooks stay installed side by side
  and one stopping leaves the other's. Every agent launch carries `FOLLOW_UP_DATA_DIR` (the launching worker's data
  dir), and a hook gives an agent stamped by another data dir nothing, so each agent hears from its own daemon's
  Follow-up only.
- **Only the agent's own session** (invariant 315.2). A `codex exec` or `claude -p` the agent runs inherits
  `PASEO_AGENT_ID` and runs these hooks too. `nestedSession` tells it by the enclosing session its environment names
  (`CODEX_THREAD_ID`, `CLAUDE_CODE_SESSION_ID`, `FOLLOW_UP_SESSION`), or by a CLI that isn't the agent's provider, and
  the hook does nothing. Claude Code gives its hooks its own id, so SessionStart writes `FOLLOW_UP_SESSION` to
  `CLAUDE_ENV_FILE` for the commands the session runs. Not caught: a `claude -p` that Claude Code starts another way
  (from a hook or an MCP server), or where it has no `CLAUDE_ENV_FILE`.
- **The same for every user.** When `plugin-data/follow-up` is under the home dir, the command spells the script
  from `$HOME`, so a settings file kept in a dotfiles repo and shared between machines reads the same everywhere
  and isn't rewritten on each one. A data dir outside the home dir keeps its absolute path.
- **Written through symlinks.** Settings files are often symlinks (dotfiles, a shared account dir). Every write to a
  user-owned config file goes through `server/write-through.ts`: it resolves the path, then backs up and replaces the
  target, so a link stays a link. A dangling link is refused with an error naming the path; Follow-up never creates
  the missing target. `tests/write-through.test.ts` fails when a module that names a user config file writes it
  another way.
- **Never from a harness into a real home.** When `plugin-data/follow-up` is under the OS temp dir (a test or
  harness daemon), Follow-up skips, with a warning, any settings file outside the temp dir, whatever
  `CLAUDE_CONFIG_DIR`/`CODEX_HOME` it inherited.
- **Lease.** The worker renews `hooks-enabled.json` every 30 s, and it expires 120 s after the last renewal. The
  hook does nothing without a fresh lease, so a stopped Follow-up costs nothing.

## What the hook does (`server/agent-hook.mjs`)

It runs on every event, so it reads only small files: `scopes.json`, `brief.json`, its `hook-state/` markers, and
`tools-instance.json`. It never reads `state.json` when `scopes.json` exists. It skips subagent events, recovery
agents and anything without `PASEO_AGENT_ID`.

| Event | Effect |
| --- | --- |
| SessionStart | Adds Follow-up's instructions for tracked agents (worded for the agent's PR workflow, contributor or main; in a workspace whose repositories are all No review, `workflow.noReview` in `scopes.json`, the agent merges its own PR once its checks passed, see `mergeLine`; one team repository keeps the team wording), the native tools' guidance (`nativeExtras`, since native tools carry no MCP instructions), and Wait's guidance (`waitExtras`: `waitInstruction` when `FOLLOW_UP_WAIT=1`, or on Paseo 0.16 `backgroundWorkInstruction` when `FOLLOW_UP_BACKGROUND_WORK=1`). Root agents, tracked or not, also get one line on waiting for CI without polling (`checksLine`). After a compaction or a clear, drops the receipt of the how-to for running agents, so it can come again. Untracked Claude sessions with Wait get only Wait's guidance. On Paseo 0.17 all of it goes in the system prompt instead and the hook leaves it out (see [Session text in the system prompt](#session-text-in-the-system-prompt-paseo-017)). |
| UserPromptSubmit | Starts a turn marker. Repeats the context when it changed (Codex always repeats). Tells a demoted agent once that it lost the main role. For the Assistant, says its open asks, which of them the developer's message is about ([ai-roles.md](ai-roles.md)), and then the digest. |
| PostToolUse | Marks the turn dirty after shell or edit tools. Says the how-to for running agents once, when `scopes.json` carries it (`howTo`, untracked agents too; UserPromptSubmit too, whichever comes first). Says once per session that native tools are detached after a reload (only on a Paseo before 0.17.5; a newer one attaches them again at the next request). When a shell command polls GitHub or GitLab for CI (`pollsGithub`, `pollsGitlab`), adds once per turn, never blocking, that the agent should call `wait_for_checks` and end its turn ([wait-for-checks.md](wait-for-checks.md)); tracked and untracked root agents. When the developer's message asked for a workspace and a followed main agent uses Paseo's `create_workspace`, or `create_agent` for a new one, says once in that turn that `start_workspace` does it in one call (`ownWorkspaceNudge`; [dispatch.md](dispatch.md#an-agent-starts-a-workspace)). Appends each gh command's words to `hook-state/gh-commands.jsonl` (`ghCommands`; invariant 439), and the links of the PRs a command opened to `hook-state/opened-prs.jsonl` (`openedBy`; invariant 1225). |
| Stop | Blocks the stop once if the turn didn't `sync_workspace` (only after a turn that changed something, [how](#where-each-rule-lives)) (read from `hook-state/sync-<agent>.json`, written by the RPC handler, so any tool spelling counts), or if a root agent (Claude Code or Codex) didn't call `needs_you` after a turn that changed something (`shouldNudge`, from the one decision below; [what counts](#where-each-rule-lives)), unless the turn already asked the developer through another tool (PostToolUse records `askedAt` when a call's input is an ask, `isAskInput`; [one decision, one card](#another-plugins-ask)). Also names the agent's due tasks (`pickNudges` over `scopes.json`'s `due`: at most 3, each at most twice and once a day; nothing when none is due; [due by fact](workspaces.md)), though `sync_workspace` and `needs_you` name them first ([below](#a-turn-end-reminder-is-never-an-error)). Names the tasks handed to this agent that it left unreported (`ownerBlock`, from `scopes.json` `owners`; [coordination](workspaces.md#tasks-obligations)). A main agent with coordinators hears their PRs' roll-up once per change, with a count of the tasks they finished since it last heard (the count only on a Stop that continues anyway, else in the next UserPromptSubmit text, `promptDone`; `scopes.json` `rollup`, receipt `hook-state/rollup-<agent>.json`; [PR routing](workspaces.md#tasks-obligations)). A main agent hears its list of handed-off tasks nothing moves at most once an hour, each task once (`scopes.json` `nothingMoving`, `pickNothingMoving`, receipt `hook-state/nothing-moving-<agent>.json`; [one list](workspaces.md#tasks-obligations)). An agent that owns or is linked to a task Follow-up closed because its PRs landed hears the close once, in any role (`scopes.json` `closed`, `pickClosed`, receipt `hook-state/closed-<agent>.json`; [landed work](workspaces.md#tasks-obligations)). On Claude Code it continues the turn with `additionalContext`, never a block; Codex gets the block. Never twice in one turn, or while background tasks run. Also, for the main agent, one line on a developer's request that ended with no task ([a request with no task](#a-request-with-no-task)). For the Assistant it says nothing: it only notes and counts how the turn left the asks the developer's message was about. |

## A turn-end reminder is never an error

Invariant 246. Claude Code shows every Stop hook `decision: "block"` to the user as "Stop hook error occurred" (a
`stop-hook-error` notification; Paseo draws it as a warning row under the agent's last message), though the agent only
gets "Stop hook feedback" and the hook worked as designed. So:

- **Most turns need no Stop output.** `sync_workspace` and `needs_you` reply with the caller's due tasks (`due`, the
  `dueBlock` text; `AgentHooks.dueFor`), counted in the same receipt (`hook-state/task-nudges-<workspace>.json`) the
  hook and the turn-end event read, so a turn that made its turn-end calls leaves the hook nothing to say.
- **The last resort continues without a block.** A turn that skipped `sync_workspace` or `needs_you` still gets its
  reminder, as Stop's `hookSpecificOutput.additionalContext` on Claude Code ("non-error feedback… the conversation
  continues"; proven on 2.1.323: the model acts on it, no notification, the next Stop has `stop_hook_active`).
  `stopOutput` decides: Codex (its provider, or the `turn_id` only Codex's Stop input carries) keeps `decision:
  "block"`, the only way its Stop hook continues a turn; Codex turns it into a hidden hook prompt Paseo doesn't draw.
- **Never twice in one turn**: the turn marker's `stopped`, as before.

Measured on the harness's agent runs (the hook logs of `scripts/agent-check-harness.mjs`): see the PR.

## Session text in the system prompt (Paseo 0.17)

On a host whose session-open result takes `appendSystemPrompt` (Paseo 0.17.0+, detected by `features.checkoutWorktreeList`,
which 0.17.0 first advertises; 0.16's schema is strict and would refuse the field), the worker puts all of a session's
text in its system prompt (`withSystemPrompt`, `server/session-prompt.ts`): for Claude, for Codex from 0.121
(`codex --version`; older Codex throws on a new thread with plugin instructions) and for every provider without the
hook. One delivery path (invariant 147). It names the parts in `FOLLOW_UP_SYSTEM_PROMPT` (`needsYou`, `action`,
`overseer`, `wait`, `backgroundWork`, `checks`, `workspace`) and the hook leaves exactly those out (`inPrompt`), so on
this path the SessionStart hook adds nothing.

- **The workspace instructions** (`workspace`, `shared/agent-text.mjs` `workspaceText`) follow the role and the PR
  workflow, which can change mid-session. The worker records the hash of the text it put in the prompt
  (`hook-state/prompt-<agent>.json`, `""` for a root agent with none yet). A change (enrolled, made main, demoted, the
  workflow switched) reaches the agent once, through whichever comes first: its next Follow-up tool result, led by
  "Follow-up's instructions for this session changed…" (`changedInstructions`, any provider), or the hook's next
  prompt (Claude Code, Codex). Each records the new hash, so the other stays quiet, and Codex no longer gets the text
  again every turn.
- **Offered, then given** (`PromptOffers`, `server/prompt-offers.ts`): a changed text that an open puts in the prompt is
  only `offered` in that record; `hash` stays what the session was given. A plugin reload runs the open again for a live
  session and keeps only its tools (getpaseo/paseo#10106), a real open can fail after the handler, and the request
  doesn't say which it is. The agent's status does: Paseo sets `initializing` only when a launched session takes over,
  and that makes the offer given. The worker watches for it (`watchLaunches`) only while something is on offer, for
  `WATCH_MAX_MS` at most, so the watch never keeps a retired daemon connection open for long. When it isn't certain (the
  status never seen, the worker stopped), the next Follow-up tool result gives the text once more,
  then never again for that text. The hook can't see a launch, so it says nothing about a text that is only on offer.
- **Compaction and resume:** the system prompt survives both as it is, and SessionStart, which re-runs on each, adds
  nothing (it used to re-add the workspace text: ~1.8k tokens for a main agent on every compaction, resume and plugin
  reload). A setting changed mid-session (the inbox turned off) reaches the system prompt at the session's next open.
- **The Stop hook's sync reminder** is one line naming `syncCall` on every path; it never re-sends the workspace text
  (the hook already gave it this session; the old path re-sent ~5.8k chars per continuation). A turn that settled its
  batch (`acknowledge_batch` completed or blocked, `AgentHooks.acknowledged`) counts as synced and as its `needs_you`, so it draws no reminder and no nudge (`settled-<agent>.json`).
- **A question still open when the developer writes** (invariants 280 and 995): with the hook, the open ask is said
  at the turn's start, never at its end. The worker keeps the card's open asks (its linked questions, or the card
  itself as `card` while it asks, `cardHoldsRow`) in `hook-state/asks-<agent>.json` (`server/replied-open.ts`, written
  when the card opens, pruned as questions settle, removed when the card settles). On UserPromptSubmit, when the
  prompt is the developer's own words (`developerPrompt`: not another agent's message, Paseo's prompt or Follow-up's
  own message), the hook adds one line, `openAskLine` ("Q7 on your card is still open. If the developer's message
  answers it, call record_answer; if not, just answer the message."), about 30 tokens. The agent decides in the same
  reply. The Stop hook never names an open ask (`turnEndDecision` drops `stillOpen` for `trigger: "hook"`): it can't
  tell "didn't answer" from "forgot", so it re-asked after every message, and its continuation's reply became the
  turn's last message, which Paseo shows while folding the real answer under "View turn details" (issue #928). The
  developer's reply to an asking card still counts as a changed report for the `needs_you` nudge (Q235), from the
  worker's `hook-state/replied-<agent>.json`. A provider without hooks has no turn start to say it at, so its
  turn-end message still names it (`stillOpenLine`, from the note and the workspace's questions, skipped after a
  `record_answer` call and for `card` after `needs_you`, invariant 432).
- **Who gets what doesn't change**: `tests/session-prompt.test.ts` runs every role (main native and stdio, contributor,
  untracked root, the Assistant, a subagent, recovery, a background helper) on both paths and checks that the system
  prompt plus the hook equal what the hook alone added, each part once. Recovery and background agents get nothing
  (invariant 9). `tests/tool-budget.test.ts` holds each role's injected text, per event, to a budget.
- On an older host or provider, nothing changes: no `appendSystemPrompt`, no flag, the hook adds it all.

## Other providers

Paseo runs agents on more than Claude Code and Codex (OpenCode, Pi, Oh My Pi, Copilot, Cursor, Kimi, Kiro, any ACP
agent), and Follow-up's hook lives only in those two. Every feature still works on every provider, from one capability
model, `providerCaps` (`shared/provider-support.ts`, an-agent-on-any-provider-gets-follow-up); no feature checks a
provider id of its own.

- **Tools and `needs_you`**: the same as on Claude or Codex, native through Paseo's agent MCP (or the bridge).
- **Instructions** (`instructions`): on Paseo 0.17 `withSystemPrompt` puts all of what the hook's SessionStart would
  add in the system prompt (`hooklessParts`): the tracked workspace's instructions (`workspaceInstructions`, exported
  `shared/agent-text.mjs` `workspaceText`, the same text the hook adds), the
  role texts and the checks line. `tests/session-prompt.test.ts` checks, for every role, that the prompt equals what the
  hook alone adds on Claude. Paseo passes it to OpenCode, Pi and plugin providers. ACP agents don't take a plugin's
  system prompt yet, so the same text is a tool, `follow_session_instructions` (`instructionsTool`), whose description
  tells the agent to read it first and after compaction; no `FOLLOW_UP_SYSTEM_PROMPT` claim. Nothing makes an agent
  call that tool, so its first other Follow-up tool result carries the same text (`PromptOffers.carry` and `take`),
  once for the agent: `told` in `hook-state/prompt-<agent>.json` keeps it from coming again after a reload or a reopen,
  and calling the tool counts too. A workspace text that changes later then reaches it like any other agent's. Which providers are ACP
  comes from Paseo's config (`isAcp`): a built-in ACP id, or any provider whose `extends` chain reaches one. On Paseo
  0.21+ the session says itself (`request.capabilities`, `openCapabilities`): `appendSystemPrompt` picks the system
  prompt or the tool, and a session with no plugin tools (or with the tool blocked) gets the text in its first
  turn-end message, once ([below](#instructions-in-a-turn-end-message)); the config and the list are only the fallback for an older host (invariant 484). The result never
  carries `capabilities` (`withoutCapabilities`): Paseo fails the hook on a changed one.
- **Tool policies** (Paseo 0.21+, `capabilities.tools` and `disabledTools`): Follow-up's own tools the developer's Paseo
  tool policy blocks on a session are named to the agent (`blockedToolsInstruction`, in its system prompt or the
  instructions tool) and to the developer in Settings → Agents' notes and `agent_settings`' `notes`
  (`blockedToolsNote`, from the last session on each provider, `server/session-capabilities.ts`). A session that gets
  none of them says why, in the same words in both places (`toolsOffWhy`, `toolsOffText`, invariant
  `tools-blocked-says-why`; see [settings.md](settings.md#when-agents-get-no-follow-up-tools)).
- **A custom provider** (`agents.providers.<id>` with `extends`) gets what the built-in provider its chain reaches gets
  (`baseProvider`, invariant 396): one extending `claude` has the hook and the Stop hook's turn-end checks, never a
  second chat message, and runs read-only jobs with its own command and env. One whose env sets another
  `CLAUDE_CONFIG_DIR` or `CODEX_HOME` has no Follow-up hook in that home, so its checks come from the turn-end event.
- **Turn-end checks** (`turnEnd: "event"`, also a Codex that won't run the Stop hook, [above](#when-codex-doesnt-run-the-hooks)): the Stop hook's checks (sync after a turn that changed something, the
  `needs_you` nudge, due tasks) run from Paseo's turn-end event instead (`server/turn-end.ts`), with the hook's own
  words and the same decision (`turnEndDecision`, [one turn-end decision](#one-place-for-the-words-one-turn-end-decision)). An event can't block a
  stop, so they go as one queued message after the turn, only when something is due, never into a running turn and
  never after the agent started a newer turn (that turn's own end is checked; `turnEndDelivery`, invariant 247), never for the turn that message
  started (told from that turn's own prompt, so a worker restart in between can't start a loop), and only to the agent
  whose turn just ended (it is loaded). The `needs_you` nudge, free in-turn on a hook but a whole turn here, follows
  only a turn the developer started (their message or a card answer) that changed something ([below](#where-each-rule-lives)), never a repair, a recovery or another agent's
  message. Due tasks share the hook's receipt. A turn that only compacted is never checked (`compactionOnly`,
  invariant 130). A turn that asked the developer through another tool gets no `needs_you` nudge, and that call
  counts as no change for the sync check (`askedElsewhere`). The check reads only the ended turn's own items, each
  once ([below](#a-turn-end-check-reads-only-its-turn)).
  A harness daemon can list stand-in providers in `FOLLOW_UP_HOOKED_PROVIDERS` (`hookStandIn`): they count as running the
  hook, so no turn-end message goes to them. The screenshot harness sets it for its scripted agents, which stand in for
  Claude Code, so no render draws the check as the developer's own bubble; unset in a real install.
- **Wait** (`wait`): every provider with a shell tool. Outside Claude Code the prepared command detaches itself
  (`nohup … &`, its output in the job's `output.log`), so any shell tool can start it; see [wait.md](wait.md).
- **Not there**: the per-turn context (the Assistant's open asks and digest, the demoted and detached notices, which the Assistant and
  the tools' own results carry instead) and the polling nudge, which only a hook can add mid-turn.
- **Read-only jobs** (`guard`): see [ai-roles.md](ai-roles.md). `providerNotes` says in Settings → Agents' one block
  only what a provider the developer has can't do: an ACP agent's instructions come through a tool, and with Summaries
  on a provider without a guard, its linked items, Compass and Ask don't read (`guardAction`: use, turn on or install
  one that can, never a pick the developer can't make).

## When Codex doesn't run the hooks

Codex runs a hook from `hooks.json` only after the developer reviews it in Codex's `/hooks`. A hook never reviewed (a
new user, a new Codex home) or changed since (Follow-up rewrote its command or its place in the file, so its content
hash moved) is skipped without a word, so a Codex agent would end every turn with no sync reminder, no `needs_you` nudge
and no due tasks. Invariant 179, a-hook-codex-doesnt-run-falls-back:

- **Codex says what it runs.** `CodexHooks` (`server/codex-hooks.ts`) asks Codex's app server: one short-lived `codex
  app-server` with Follow-up's `CODEX_HOME`, `initialize`, then `hooks/list`, which gives each hook its command, whether
  it is on and its `trustStatus` (trusted, untrusted, modified, managed), computed by Codex (`listCodexHooks`). Follow-up
  never re-derives Codex's hash and never reads `config.toml` or `auth.json` itself. Its hooks are the ones whose command
  runs its `agent-hook.mjs`, spelled as the command spells it (`shellPath`: from `$HOME` under the home dir)
  (`readCodexHooks`). A Codex without `hooks/list` (from before hook review) runs every hook.
- **Which Codex home.** The one Codex agents use: the `CODEX_HOME` in Paseo's provider settings for Codex
  (`agents.providers.codex.env`), else the worker's own (`codexHomeFor`, index.server.ts). Follow-up installs its hooks
  in that home too (`AgentHooks.addCodexHome`, removed on stop like the others), so there is something to review, and
  asks Codex about that home; each home keeps its own answer. A `HOME` in the same provider env is the one the
  command's `$HOME` expands to: when the script isn't under it, Follow-up's hooks count as not running there
  (`CodexHooks.refresh`'s `userHome`), so the fallback below covers them.
- **When it asks.** When a Codex session opens (at most `CODEX_OPEN_WAIT_MS`, so the session's instructions can follow
  the answer), when a Codex agent's turn starts, and when setup's checks run while Paseo has Codex on (so the row below
  shows before any Codex agent runs), and only when that home's `hooks.json` or `config.toml` changed
  (size and modified time) since it last asked, one check per home at a time; never at worker start, so a host without
  Codex on never runs Codex. Until Codex has answered the Stop hook is assumed to run, as before; a check Codex doesn't answer is tried
  again after `CODEX_HOOKS_RETRY_MS`.
- **The fallback.** While Codex won't run Follow-up's Stop hook, `providerCaps(provider, { hooksRun: false })` makes
  Codex a provider without the hook: the turn-end event covers its agents ([below](#other-providers)), one queued message
  after a turn with something due. Exactly one of the two acts: the event stays quiet while the Stop hook runs. A review
  takes effect at the next Codex turn.
- **The instructions.** Nothing adds them unless the session open does (`withSystemPrompt`'s `hooksRun`): on Paseo 0.17+
  (and Codex 0.121+) the system prompt carries them, as for every provider without the hook; before that, the session's
  first turn-end message carries them once (`TurnEnd.pending`), even when nothing else is due. Not a tool: Codex shows a
  model its MCP tools only when the model searches for one, so a tool's "read this first" never reaches it (2026-11-29:
  on Paseo 0.15.4 a Codex agent with unreviewed hooks got no Follow-up text at all, and given the ACP agents'
  `follow_session_instructions` it never looked and said it had none).
- **Said once.** The checks step (Settings, and setup) shows one "Codex hooks" row while any of Follow-up's five hooks
  doesn't run: Codex skips Follow-up's hooks until you approve them; type `/hooks` in Codex and approve the ones that name
  `agent-hook.mjs` (`toolsCheck`, `shared/onboarding.ts`).
- **Not covered:** a `CODEX_HOME` set per agent in its own launch env rather than the provider's settings.

## Instructions in a turn-end message

A session that can have neither a system prompt nor the instructions tool gets its text in a turn-end message
(`TurnEnd.pending`, set at every session open). A plugin reload opens every session again, so the worker keeps the hash of
the text a message brought (`hook-state/message-<agent>.json`) and sends it again only when the text changed. It counts as
given once the queue delivered the message (`TurnEnd.settled`). A message dropped because the agent had started a newer
turn doesn't count, so a later turn end carries the text.

## One place for the words, one turn-end decision

Everything Follow-up says to an agent is in `shared/agent-text.mjs`, and the turn-end checks are decided by
`turnEndDecision` in `shared/turn-checks.mjs` (invariant 147). The hook and the bridge import both from the repository;
`scripts/build.mjs` inlines them into `hook-source.ts` and `mcp-source.ts` (`scripts/inline.mjs`), so the files the worker
writes to the data directory still import nothing. A test that runs the hook from a temp directory writes the shipped
copy (`tests/support/shipped.ts`).

The decision takes facts, never a provider: a tracked agent (main or contributor) that changed something and didn't
sync is reminded to; a root agent that isn't a contributor (a tracked main, or a root agent outside any tracked
workspace), with the inbox and its nudge on and no permission prompt, that didn't call `needs_you` or ask through
another tool, is nudged; a tracked agent's due tasks are named. Both count only a turn that changed
something (below); the nudge also counts a turn that changed only the developer's report (`reportChanged`). Items Paseo
writes itself (job ends, messages from other agents, schedules, PR updates) do not count as a change (`paseoWrote`,
`server/turn-end.ts`). The Stop hook acts in the turn, and the turn-end event nudges only a turn the developer started,
since its message costs a turn.

### A check asks only for tools the session has

A session's Follow-up tools are fixed when it opens; its role, the inbox and the Display switches can change while it
runs (invariant 921, `checks-ask-only-for-tools-the-session-has`). At session open, `withTools` in `index.server.ts`
records what each role can call in that session, after Paseo's tool policy, in `hook-state/tools-<agent>.json`
(`server/session-tools.ts`). The worker's turn-end event and the Stop hook both pass the list for the agent's role now
(`sessionToolsFor`) to `turnEndDecision`, which says a part only when the session has its tool (`PART_TOOLS`: the sync
reminder needs `sync_workspace`, the nudge `needs_you`, due tasks `update_obligation`, a still-open question
`record_answer`). A session opened before the record existed has none, and its role decides as before.

**An agent may not find the tools its session was given** (invariant 1378, `a-check-works-without-the-tools`). It looks in
the wrong place (`mcp_search` lists MCP Proxy's catalog, never a session's own tools), or its tool server is still
starting, or the provider left that server out (Codex, after 30 s, for the whole session; Paseo only logs "Codex MCP
server startup failed", so no plugin hears it). The record says `proven: false` until a Follow-up tool is called in that
session. A turn-end check that asks for a tool before then adds `toolsMissingLine`: the tool's full name among the
session's own tools (`mcp__paseo__follow_...` on Claude Code and Codex, the plain name elsewhere), then the bridge's
command (`$FOLLOW_UP_CLI`) for a session that really lacks it.

A root agent that isn't main when its session opens (a contributor) gets `needs_you` attached while the inbox is on,
so being made main mid-session needs no new session; until then its role refuses the call, and only the main agent's
system prompt and Stop hook carry `FOLLOW_UP_BRIEF`. When the agent's role lists tools the session still lacks (a
stdio-bridge session, or the inbox turned on after it opened), it is told once per role which ones, and that they
arrive with the agent's next session (`restartNoticeFor` in `shared/turn-checks.mjs`, text `restartToolsLine`): by
whichever comes first of a native tool result, a bridge tool result (`restartLead`, unprefixed names) or the hook's
next prompt, each recording the role in the record's `told`. The record's `missing` is computed at open under the same
tool policy, so a tool Paseo blocks is never promised. 2026-12-16 (#854): a contributor made main
was asked by the turn-end check to call `follow_needs_you`, which its session didn't have.

## Where each rule lives

Each rule Follow-up tells agents has one home (invariant 208, `agent-text-has-one-home`):

- **A tool's description**: what the tool does and what each field means, only what an agent needs to decide whether
  and how to call it.
- **The tool's reply or refusal**: a rule that matters only once a field is set. `update_obligation` adds the trigger
  rules (`triggerNote`) or the stakeholder-reply rules (`communicationNote`) to its reply's `note` when the call sets
  `trigger` or `communication` (`fieldNotes`); `ask_question`'s reply says how answers arrive. A rule code already
  enforces with a clear refusal isn't said ahead of time.
- **The session text**: turn-level behaviour (quiet bookkeeping, sync and `needs_you` before a turn ends, how batches
  and answers arrive) and the one-line "when X, call Y" triggers (`note_question`, `link_item`, `show_card`,
  `wait_for_checks`, Wait), which stay here because a host with tool search may not show a tool's description until
  the agent loads it.

`tests/tool-budget.test.ts` holds the bytes: a main agent's tool definitions as Claude Code sends them (total, per tool,
per description) and each role's session text. Measured 2026-12-02, before → after: tools 20,494 → 16,251 bytes (22
tools; update_obligation 4,498 → 2,696), a tracked main agent's system-prompt block 8,134 → 3,645 characters.

## A turn-end check reads only its turn

Invariant `a-turn-end-check-reads-only-its-turn`: whatever decides a turn end reads that turn's own items, each once.

- **The event path** reads the turn through `TurnTimeline` (`server/turn-timeline.ts`): the turn start's read plus
  what's new since. Paseo's `after` read hands back an entry whole, under its first row's seq, whenever any row it
  collapses is newer than the cursor, so a tool call the turn start read `in_progress` comes back `completed` at the
  turn end. `mergeReads` keeps one copy per entry, the newest read's. `ownTurn` drops an entry tagged with another
  turn's `turnId` (Paseo tags each entry; the prompt is always kept), and a second reader of a turn gets that turn's
  read, never another turn's. The decision itself counts each call once (`turnCalls` in `shared/turn-checks.mjs`: one
  per `callId`, the finished copy deciding), so `askedElsewhere` and the sync check's "changed" read the same calls.
  2026-11-28 walk with a question-board plugin (an ACP agent): an ask-only turn held the ask twice, unfinished and
  finished; the unfinished copy counted as a change (sync reminder) while the finished one kept the nudge quiet.
  Guarded by `tests/turn-end-own-items.test.ts`.
- **The Stop hook** (Claude Code, Codex) never reads a timeline: its facts are this turn's own by construction, from
  the turn marker UserPromptSubmit writes (`startedAt`) and what PostToolUse records after it (`askedAt`, `dirtyAt`, `workAt`, `reportAt`).
- **How the hook decides "changed"** (`sync-only-after-a-changing-turn`). The same rule as the event's: a tool call
  that isn't Follow-up's, isn't an ask and isn't read-only (`READ_ONLY_TOOL`: ToolSearch, Read, Grep, Glob, LS, web
  reads, view_image; a closed list, so an unknown tool counts), and isn't a shell call that only reads (`readOnlyCall`,
  `shared/turn-checks.mjs`, invariant 420: every segment of the command a known reader such as grep, cat, git log or
  gh … view, with no redirect, substitution or writing flag; anything unknown counts, so a push or a deploy still gets
  the reminder). PostToolUse records `workAt`; Codex's code-mode `exec` counts. Opus loading a deferred schema with ToolSearch on a question turn was enough to get the reminder before. PostToolUse
  runs only for a call that finished without an error, so a call that failed part way (a script that wrote files, then
  exited non-zero) leaves no trace there: the hook also takes the working tree's fingerprint (`treePrint`: git status
  with the branch line, plus each changed path's size and mtime) at UserPromptSubmit and compares it at Stop when no
  such call ran. A tree that can't be read (no git, a timeout, no print at the start) counts as moved, so an unseen
  change is never "no change" (invariant 7). The cost: one `git status` per prompt for a tracked agent, and one more at
  Stop only after a turn with no tool call. Before 2026-12-05 the hook passed `changed: true`, and the reminder after a
  turn that only answered in words cost two extra model requests (the bookkeeping call and a second reply; measured
  with `scripts/measure-tokens.mjs`).
- **The `needs_you` nudge takes the same rule** (`needs-you-only-after-a-changing-turn`, invariant 147), plus what
  changes the developer's report without touching the work (`reportChanged`): a Follow-up call to `ask_question`,
  `record_answer`, `update_obligation` or `acknowledge_batch` under any spelling (`reportCall`: native, bridge or
  `run_action`'s action name; PostToolUse records `reportAt`, the event reads the turn's calls), a card's answer
  arriving as the turn's prompt (`answerPrompt`: "Follow-up answer …"), and a card the developer replied to in
  free text (invariant 280's `"card"` in `stillOpen`). A root agent outside any tracked workspace has no tree print,
  so its tool calls alone decide (PostToolUse records its `workAt` too). A turn of words only gets no nudge and its
  card stands: the inbox keeps a still-asking card after such a turn (`changingTurn` in `server/turn-end.ts`,
  `standing` in `Inbox.turnEnded`) instead of the "No ask stated" fallback. The session text says the same
  (`needsYouInstruction`), so after a words-only turn agents call it only when the developer has something to decide or do, never for a
  kind=done report. Q235, measured 2026-12-16
  (`scripts/measure-tokens.mjs`): `needs_you` still ran after every turn, and each one after a turn that changed
  nothing cost one extra model request, about 5.7k weighted tokens at a 40k context.

## Env flags

The worker sets these at `agent.session_open`:

- `FOLLOW_UP_TOOLS`: `native` or `stdio`.
- `FOLLOW_UP_PROVIDER`.
- `FOLLOW_UP_ROOT`.
- `FOLLOW_UP_BRIEF`: the provider, when the nudge applies.
- `FOLLOW_UP_SYSTEM_PROMPT`: Paseo 0.17, the parts already in the system prompt (comma-separated), `workspace` included.
- `FOLLOW_UP_OVERSEER`.
- `FOLLOW_UP_RECOVERY`.
- `FOLLOW_UP_CLI`: the bridge path.
- `FOLLOW_UP_WAIT`.
- `FOLLOW_UP_BACKGROUND_WORK` (Paseo 0.16, instead of `FOLLOW_UP_WAIT`).

Tests: `tests/agent-hooks.test.ts` and `tests/hook-native.test.ts`, plus `tests/session-mcp.test.ts`. The hook's
`main()` runs only when the file is the script node started (the hook command, `node <path>`). Importing it, whether
from a test or from the worker's system-prompt copy, only loads its functions, with or without `FOLLOW_UP_HOOK_IMPORT=1`.
Inside an agent's shell `PASEO_AGENT_ID` is set and stdin never closes, so an import that ran `main()` waited forever
(hook-import-never-runs-main, `tests/hook-import-never-runs.test.ts`).
A test that spawns the hook or the bridge builds the child's environment with `hookEnv({...})`
(`tests/support/hook-env.ts`), never by spreading `process.env`. That environment is the parent's minus every
`FOLLOW_UP_*` and `PASEO_*` variable (and the legacy prefix), then the test's own. Run from an agent's shell, a spread
handed the hook that agent's `FOLLOW_UP_SYSTEM_PROMPT` or `PASEO_HOME`, or a `FOLLOW_UP_HOOK_IMPORT=1` that another test
had set, and the hook did nothing. `tests/hook-env.test.ts` guards it per file: a test file that runs the hook or the
bridge copies `process.env` nowhere, so an env built in a variable before the spawn is caught too, and every hook or
bridge spawn passes an `env`.

## Another plugin's ask

Another plugin can have its own ask-the-developer tool (a question board's `*_question_ask`, Claude Code's
AskUserQuestion). A turn whose ask went through one already put its decision in front of the developer, so neither
the Stop hook nor the turn-end event nudges `needs_you` for it: the agent would restate it as a second card
(`one-decision-one-card`, invariant 73). An ask is told by its input's shape, never by tool name: a question with
choices, `{question, options[]}` or `{questions: [{question, options[]}, …]}`, from a tool that isn't Follow-up's, that
finished without an error. A bare `question` with no choices is a lookup (a docs or code search), not an ask.
`isAskInput` in `shared/turn-checks.mjs` is the rule (the hook carries it inlined), `askedElsewhere` in `shared/ask-shape.ts` reads a timeline with it, and
`tests/other-ask.test.ts` checks both agree. The sync check and due tasks are unchanged.

## Outside runs

While a workspace has another plugin's run (Progress first; [outside-runs.md](outside-runs.md#what-agents-hear)),
`scopes.json`'s entry carries `run`, and the hook adds three things. The run line, said only when it changes
(`runLineChange`, recorded in `hook-state/run-line-<agent>.json`): every SessionStart, then the first prompt after the run
opens or closes. An open ask from this agent counts as `askedElsewhere` at every Stop, read from the file (it re-reduces
the run with the inlined `shared/progress-run.mjs` when the file moved during the turn). A bookkeeping turn (the run file
moved, the tree's fingerprint didn't, no Follow-up tool ran: `bookkeepingTurn`) gets no sync reminder and no nudge; the
print is taken at UserPromptSubmit (`print` in the turn marker) and at Stop, and PostToolUse marks a Follow-up tool
(`followAt`). Providers without the hook get the same decision from the turn-end event (`TurnEnd`'s `print` and `runLine`
deps) and the run line in their next Follow-up tool result or turn-end message.

## Task updates the main agent hasn't heard

`scopes.json` `updates` (`true`, or `"dry-run"`; absent while the feature `task-updates` is off) and the main agent's own
`updates` list: UserPromptSubmit says the ones neither receipt has (`freshUpdates`), and Stop says them only when that turn
end already continues for something else (`turnEndDecision` `updates`). The hook writes only its own receipt,
`hook-state/updates-<workspace>.json` (`updatesReceipt`); in the dry run it appends the text to `task-updates.jsonl` and says
nothing. The rule and the worker's side: [workspaces.md](workspaces.md#tasks-obligations), The task is the report.

## A request with no task

`every-developer-turn-has-a-disposition` (invariant 987; `a-disposition-is-asked-once`, 987.2): asks died when the agent acknowledged them in chat and never
recorded them, or handed them to another agent with no task. At UserPromptSubmit the hook reads who wrote the prompt
(`developerText` in `shared/turn-checks.mjs`, the hook's copy of `shared/message-sender.ts`'s rule: another agent's
message, Follow-up's batches, answers and hook text, and harness wrappers are never the developer) and whether it carries
a request (`developerAsk`). Not a request: a Needs-you Done click (`Done: <ask>`), an acknowledgement (6 words or fewer with
no verb of request), a status or opinion question (ends in `?`, 25 words or fewer, not "can you…"), or a short remark
with no request verb. The turn record keeps the request's 4-character id (`turnId`).

A call disposes of it (`disposingCall`, PostToolUse): `update_obligation` (also through `run_action`), `ask_question`,
`note_question`, `record_answer`, `sync_workspace` with `answered`, or a hand-off (`create_agent`, `paseo run`/`send`,
`send_agent_prompt`) whose words name one of the caller's open tasks (scopes.json `tasks`; with Hand-offs link their task
off, any hand-off counts). At Stop, a main agent's request with none of these gets one line (`dispositionLine`): record it
with `update_obligation` `fromTurn`, or call `sync_workspace` with `answered`. `a-disposition-is-asked-once`: the line names
one turn, is said once for it (`dispositionSaid` in the turn record), and the first call that answers it (either named
field, or any disposing call after the line) drops the turn from `hook-state/dispositions-<agent>.json`. Nothing is sent
to an idle agent. The switch is the feature `turn-dispositions` (`enable_turn_dispositions`, gate
`turn-dispositions:line`): off, scopes.json carries no `dispositions` and the hook says nothing.

**Dry run first** (on by default; agents.json `turn_dispositions.dry_run`, set_agent_setting `turn_dispositions`,
shown in the agent settings view as `turnDispositions`). Replayed, the line fell on too many turns that were finished
within the turn, and no signal of what the turn did (a hand-off, a background job, a PR, a schedule, a question, a
promise of later work) separated them well enough. So scopes.json says `dispositions: "dry-run"` and the agent hears
nothing: the Stop hook appends the line it would have said to `turn-dispositions.jsonl`, with the turn's open-work
signals (`openWork` at PostToolUse, `promisesLater` on the last reply), for the shadow to judge. The turn still goes to
`hook-state/dispositions-<agent>.json`, so the compaction check keeps the request. Smart Session reads the agent's open
tasks through `follow.agent-open-work` (one read, [rpcs-and-tools.md](rpcs-and-tools.md)); that read carries the list
(named in its `request_compaction` reply, as advice) only once `dry_run` is false, so a dry run reaches no agent. `dry_run: false` says the line.
