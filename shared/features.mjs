// The big features and their one switch each (invariant 242, one-switch-per-big-feature, docs/settings.md#feature-switches).
// Plain JS: scripts/build.mjs inlines it into the agent hook and the stdio bridge through shared/agent-text.mjs, so
// what an agent is offered reads the same registry the worker and the screens read.
//
// A feature is one row here: its id, what the developer sees it called, where its switch is stored (an existing
// field: no second switch for the same thing), its default, the agent tools it takes away while off, and its gates.
// A gate is one kind of work or one surface that asks the switch before it runs or draws (`gate("compass:read")` on
// the worker, `useFeatureOn("dispatch")` / `featureOn(...)` on a screen). tests/off-means-fully-off.test.ts holds every
// gate to its call site and every guarded call (`guards`) to a gate, so a new background job or surface that skips
// its switch fails there. Off keeps every setting and every saved record; on again picks up where it was.

/**
 * `store`: "display" is Settings → Display's host document (the Display feed reaches every screen live);
 * "agents" is agents.json (Settings → Agents). `field` is the key there; only an explicit false is off, except AI
 * priority, whose unset value is the install's default (`rankerEnabled`, fresh-installs-start-ranker-off).
 */
export const FEATURES = [
  {
    id: "dispatch", label: "Dispatch", category: "new", store: "display", field: "enable_dispatch", default: true,
    does: "Start work from an issue, a PR, a link or your words: the dialog, + Dispatch on Home, the sidebar row, ⌘K and its key.",
    off: "Off: no dialog, button, sidebar row, ⌘K item or key, no Start… on suggestions, and a queued dispatch waits. Actions, rules and bases are kept.",
    tools: ["dispatch", "dispatch_sources", "pr_send_to_agent", "start_workspace"],
    gates: [
      { id: "dispatch:run", kind: "background", where: "server/dispatch.ts", guards: ["this.kick(r.id, null, null)"], what: "starting, previewing and retrying dispatches" },
      { id: "dispatch:home", kind: "data", where: "index.server.ts", guards: ["(await dispatcher.records().catch("], what: "Home's dispatch rows on the home feed" },
      { id: "dispatch:command", kind: "surface", where: "index.client.tsx", what: "⌘K's Dispatch… item" },
      { id: "dispatch:key", kind: "surface", where: "client/search-key.ts", what: "the Dispatch-from-anywhere key" },
      { id: "dispatch:sidebar", kind: "surface", where: "client/new-entry.tsx", what: "the sidebar's Dispatch row" },
      { id: "dispatch:button", kind: "surface", where: "client/home.tsx", what: "Home's + Dispatch and the dialog's host" },
      { id: "dispatch:open", kind: "surface", where: "client/new.tsx", what: "openNew, the one path into the dialog" },
      { id: "dispatch:start", kind: "surface", where: "client/brief-since.tsx", what: "Start… and the actions on suggestions, Nobody's-on-it rows, the queue and the Since lines" },
      { id: "dispatch:toast", kind: "surface", where: "client/dispatch-toast.ts", what: "the toast that follows a dispatch while it starts, and its reads" },
      { id: "dispatch:today", kind: "surface", where: "client/daily-message.tsx", what: "an action item's Open a workspace and a main task's issue opening Dispatch" },
    ],
  },
  {
    id: "prs", label: "Pull requests", category: "reviewers", store: "display", field: "enable_prs", default: true,
    does: "One page of every open pull request you're on, by what each needs from you, with one-click Approve, Merge and Auto-merge: its sidebar row, Home's icon, ⌘K and the badge.",
    off: "Off: no page, sidebar row, icon, ⌘K item or badge, and nothing is searched on GitHub. Sections and read marks are kept; PR stats stays in Settings.",
    tools: ["pr_inbox", "pr_detail", "pr_patch", "pr_batch", "pr_send_to_agent", "pr_reply", "pr_resolve", "pr_review", "set_pr_sections"],
    gates: [
      { id: "prs:read", kind: "background", where: "index.server.ts", what: "the page's search, the badge's read and the worker's warm read every 10 minutes (PrInbox asks it before every read)" },
      { id: "prs:sidebar", kind: "surface", where: "client/prs-entry.tsx", what: "the sidebar's Pull requests row" },
      { id: "prs:home", kind: "surface", where: "client/home.tsx", what: "Home's Pull requests icon and its p key" },
      { id: "prs:command", kind: "surface", where: "index.client.tsx", what: "⌘K's Pull requests item" },
      { id: "prs:page", kind: "surface", where: "client/prs.tsx", what: "the page itself" },
    ],
  },
  {
    // Off by default (Tom, 2026-12-17: "just make it all configurable and off by default, for example I have no need
    // for the issues page"). Off: no Issues tab, no triage tools, zero GitHub issue reads (invariant 1012).
    id: "issues", label: "Issue triage", category: "reviewers", store: "display", field: "enable_issues", default: false,
    does: "An Issues tab on the Pull requests page: a repository's open issues, one key per decision (yours, duplicate, not planned, done, to an agent), each with Undo.",
    off: "Off: no Issues tab, no triage tools for agents, and nothing about issues is read from GitHub. Settings and past decisions are kept.",
    tools: ["triage_issues", "decide_issue"],
    gates: [
      { id: "issues:read", kind: "background", where: "index.server.ts", guards: ["(await issueTriage()).read("], what: "the Issues tab's read of a repository's issues, and every decision and Undo (IssueTriage asks it before each)" },
      { id: "issues:tab", kind: "surface", where: "client/prs.tsx", what: "the Pull requests page's Issues tab" },
    ],
  },
  {
    // Shown as "Sources" (setup by conversation); `compass` stays the internal id. A fresh install starts off, written
    // once at its first start (server/source-setup.ts freshDefault), and turning a source on turns it on.
    id: "compass", label: "Sources", category: "brief", store: "display", field: "enable_compass", default: true,
    does: "Your connected tools (Slack, Linear, your calendar…), read each workday and while Follow-up is open, set your priorities.",
    off: "Off: no source is read and AI priority ranks from Paseo alone. Sources and notes are kept.",
    tools: ["compass_find", "read_compass", "compass_note", "why_suggested", "brief_chat_search"],
    gates: [
      { id: "compass:read", kind: "background", where: "index.server.ts", guards: ["compass.tick()", "linearQueue.tick()", "briefSources.tick()", "compass?.read(", "compass!.readWithin(", "compass!.find(", "briefSources!.set(", "linearQueue!.open()", "linearQueue!.sweepNow("], what: "the morning and daytime reads, the queue sweep, the inputs' daily check, Read now and the plan's read" },
      { id: "compass:inputs", kind: "background", where: "index.server.ts", guards: ["briefSources!.gate(id)"], what: "the inputs AI priority reads (Linear, chat, calendar, mail, docs)" },
      { id: "compass:show", kind: "data", where: "index.server.ts", guards: ["compass.suggestions(", "compass.since(", "compass?.lines()", "compass.forRanker()", "compass?.digest()", "linearQueue?.needs().catch(", "priorityStore.read(); return"], what: "notes, suggestions, Nobody's-on-it rows, reason lines (a saved priority's Compass reason too), the Since block and the Assistant's Compass block" },
      { id: "compass:note", kind: "background", where: "index.server.ts", guards: ["compass!.note(", "compass!.why("], what: "pinning, telling and explaining notes (compass_note, why_suggested)" },
      { id: "compass:panel", kind: "surface", where: "client/why-it-matters.tsx", what: "the panel's Why it matters" },
      { id: "compass:since", kind: "surface", where: "client/overseer-panel.tsx", what: "the Assistant panel's read of the queue (moving its since) and the message's link to the queue screen" },
      { id: "compass:summary", kind: "surface", where: "client/settings.tsx", what: "Settings → Connections's line under the tab" },
    ],
  },
  {
    id: "overseer", label: "Assistant", category: "agents", store: "display", field: "enable_overseer", default: true,
    does: "A coordinating agent with a digest of every workspace each turn, on Home and in its own chat.",
    off: "Off: no digest, no recreation, no Home row; an Assistant already running is never archived.",
    // Its tools keep their own answers while it's off (overseer_status says so; start and restart are how it comes back).
    tools: [],
    gates: [
      { id: "overseer:run", kind: "background", where: "index.server.ts", what: "the digest, its backstop and the Assistant's recreation" },
    ],
  },
  {
    // Off by default (niche-features rule; Tom 12-20, Q341: the Assistant on Slack, next to Telegram). Off: no Settings
    // section, no slack_* tools, and nothing of the line loads or is read, not even its files (invariant 1110).
    id: "slack", label: "Slack line", category: "brief", store: "display", field: "enable_slack", default: false,
    does: "Talk to your Assistant in a Slack DM. It's your own Slack app, and it answers only you.",
    off: "Off: nothing connects to Slack. Turn it on to set it up in three short steps, then talk to your Assistant in a Slack DM. Tokens you added stay.",
    tools: ["slack_status", "slack_act", "slack_send"],
    gates: [
      { id: "slack:run", kind: "background", where: "index.server.ts", guards: ["(await slackChannel())"], what: "the Socket Mode connection, the line's files and every Slack call" },
      { id: "slack:settings", kind: "surface", where: "client/slack-settings.tsx", what: "the Slack section's status, setup and member id under the switch (no status read while off)" },
    ],
  },
  {
    id: "ranker", label: "AI priority", category: "agents", store: "display", field: "enable_ranker", default: "install",
    does: "Ranks your work with a model, hourly on workdays and on new notes from your sources: Home's Priority order and its reasons.",
    off: "Off: no ranking runs and Priority falls back to Follow-up's own order.",
    tools: ["rerank_priorities"],
    gates: [
      { id: "ranker:run", kind: "background", where: "index.server.ts", what: "the scheduled and on-demand ranking" },
    ],
  },
  {
    id: "summaries", label: "Summaries", category: "agents", store: "display", field: "enable_summaries", default: true,
    does: "One sentence under each workspace's title, written by a small model.",
    off: "Off: no Summary job, read or row (invariant 242).",
    tools: ["workspace_about"],
    gates: [
      { id: "summaries:run", kind: "background", where: "index.server.ts", what: "every Summary job, ahead of time and on open" },
    ],
  },
  {
    id: "progress", label: "Progress runs", category: "agents", store: "agents", field: "enable_outside_runs", default: true,
    does: "Another plugin's runs (Progress) read-only: their asks in Needs you, the run line and the notice.",
    off: "Off: nothing of the run is read or shown.",
    tools: [],
    gates: [
      { id: "progress:read", kind: "background", where: "index.server.ts", what: "reading the runs" },
    ],
  },
  {
    // One switch over the parts below (`part: "tasks"`): each keeps its own field, so a part someone turned off is still off when this comes back on.
    id: "tasks", label: "Keep tasks moving", category: "agents", store: "agents", field: "enable_keep_tasks", default: true,
    does: "Wakes an agent whose task stopped, and closes a task once its pull requests are merged.",
    off: "Off: agents get no messages about their tasks, and tasks stay open until an agent closes them.",
    tools: [],
    gates: [],
  },
  {
    id: "coordination", label: "Give tips to an agent that runs other agents", category: "agents", part: "tasks", store: "agents", field: "enable_coordination_tips", default: true,
    does: "An agent that runs a second agent gets one short how-to on splitting and checking the work, and again after its chat was compacted. When most of a main agent's messages come from other agents, it hears who writes most.",
    off: "Off: no tips. Task owners, quiet hand-offs and the main agent's load are still followed.",
    tools: [],
    gates: [
      { id: "coordination:note", kind: "data", where: "index.server.ts", what: "the file several pieces of work change, in update_obligation's reply" },
      { id: "coordination:how-to", kind: "data", where: "index.server.ts", what: "the how-to when an agent runs a second agent" },
      { id: "coordination:load", kind: "data", where: "index.server.ts", what: "the load advice in sync_workspace's reply" },
    ],
  },
  {
    id: "task-links", label: "Link a new agent to the task it was given", category: "agents", part: "tasks", store: "agents", field: "enable_task_links", default: true,
    does: "A new agent whose first message names an open task's id is linked to it: it can register its PRs and update that task, and the task lists it.",
    off: "Off: no new links, no task tools for linked agents and no line about briefs without a task id. Links already made stay listed.",
    tools: [],
    gates: [
      { id: "task-links:link", kind: "background", where: "index.server.ts", what: "linking a new agent to the task its first message names" },
      { id: "task-links:tools", kind: "data", where: "index.server.ts", what: "a linked agent's register_pr and update_obligation" },
      { id: "task-links:line", kind: "data", where: "index.server.ts", what: "the open task ids the agent hook reads for its no-task-id line" },
    ],
  },
  {
    id: "task-movers", label: "Say on each task what it waits for", category: "agents", part: "tasks", store: "agents", field: "enable_task_movers", default: true,
    does: "A task's line says what is moving it now: the agent at work below its owner, a PR's checks, your answer, or how long ago it stopped.",
    off: "Off: a task's line names only the agent recorded on it, as before.",
    tools: [],
    gates: [
      { id: "task-movers:rows", kind: "data", where: "index.server.ts", what: "what moves each task, read with the agent list, and the lines that say it" },
    ],
  },
  {
    id: "task-wakes", label: "Wake an agent whose task stopped", category: "agents", part: "tasks", store: "agents", field: "enable_task_wakes", default: true,
    does: "When nothing has moved a task for a while, the agent nearest above it hears it once, with the task, then one level up if nothing moves. The same for an agent on no task that went idle without a word, and an agent whose background job was lost hears that. At most a few such messages an agent an hour.",
    off: "Off: no such messages and nothing planned. Tasks still say what moves them.",
    tools: [],
    gates: [
      { id: "task-wakes:send", kind: "background", where: "index.server.ts", what: "planning the wakes after each pass (stopped tasks, quiet agents, lost jobs), and sending them once dry run is off" },
      { id: "task-wakes:ladder", kind: "data", where: "index.server.ts", what: "the agents above a task's owner, read with the agent list" },
    ],
  },
  {
    id: "task-nudges", label: "Tell the main agent about tasks nobody works on", category: "agents", part: "tasks", store: "agents", field: "enable_task_nudges", default: true,
    does: "The main agent hears, at most once an hour, the handed-off tasks nothing moves (no agent at work below them, no checks running or watched, no PR news it waits for), each with its evidence and each once.",
    off: "Off: the main agent hears quiet hand-offs as before, in its due tasks.",
    tools: [],
    gates: [
      { id: "task-nudges:list", kind: "data", where: "index.server.ts", what: "the main agent's list in its Stop hook and workspace_status" },
    ],
  },
  {
    id: "task-updates", label: "Tell the main agent about task updates together", category: "agents", part: "tasks", store: "agents", field: "enable_task_updates", default: true,
    does: "When another agent updates a task, the main agent hears it in its next turn, one line per task. If it is idle, finished or stuck work reaches it in one message after 10 minutes. Starts in a dry run that only logs what it would say.",
    off: "Off: agents report by message as before, and the main agent hears only how many tasks were finished.",
    tools: [],
    gates: [
      { id: "task-updates:say", kind: "background", where: "index.server.ts", what: "the main agent's task updates in its hooks and tool replies, and the message while it is idle, once dry run is off" },
    ],
  },
  {
    id: "landed-closes", label: "Close a task once its pull requests are merged", category: "agents", part: "tasks", store: "agents", field: "enable_landed_closes", default: true,
    does: "A task whose PRs all merged (or, where you named a release, were released) closes itself after a settle time, unless an agent on it is still at work or it waits on a question; a new PR or question reopens it. Starts in a dry run that only logs what it would close.",
    off: "Off: nothing is planned or closed; tasks stay open until an agent closes them.",
    tools: [],
    gates: [
      { id: "landed-closes:close", kind: "background", where: "index.server.ts", what: "planning the closes after each pass, reading the named releases, and closing once dry run is off" },
    ],
  },
  {
    id: "turn-dispositions", label: "Turn a request into a task when an agent forgot", category: "agents", part: "tasks", store: "agents", field: "enable_turn_dispositions", default: true,
    does: "When you ask the main agent for something and its turn ends with no task, no question and no hand-off naming a task, Follow-up logs it (a dry run, on by default). With the dry run off, the agent hears one line once: record it as a task, or say the turn answered it.",
    off: "Off: nothing is logged or said at the end of the turn; requests become tasks only when the agent records them.",
    tools: [],
    gates: [
      { id: "turn-dispositions:line", kind: "data", where: "index.server.ts", what: "the main agent's line in its Stop hook (scopes.json `dispositions`)" },
    ],
  },
  {
    id: "parked-wakes", label: "Say what will wake a waiting task", category: "agents", part: "tasks", store: "agents", field: "enable_parked_wakes", default: true,
    does: "Waiting tasks say when nothing will wake them, set times go to the owner, and \"later\" answers come back.",
    off: "Off: as before.",
    tools: [],
    gates: [
      { id: "parked-wakes:rows", kind: "data", where: "index.server.ts", what: "the waiting line" },
      { id: "parked-wakes:owner", kind: "background", where: "index.server.ts", what: "times to the owner" },
      { id: "parked-wakes:later", kind: "data", where: "index.server.ts", what: "\"later\" answers" },
      { id: "parked-wakes:note", kind: "data", where: "index.server.ts", what: "update_obligation's note" },
    ],
  },
  {
    id: "wait", label: "Wait for background jobs", category: "agents", store: "agents", field: "enable_wait", default: true,
    does: "Agents hand a long job to Follow-up and get one message when it ends, instead of polling.",
    off: "Off: no wait_* tools and no words about them.",
    tools: [],
    gates: [
      { id: "wait:run", kind: "background", where: "index.server.ts", what: "the wait tools and their runner" },
    ],
  },
];

export const FEATURE_IDS = FEATURES.map(f => f.id);
/**
 * The registry's own categories, each the Settings category its switch lives in. `follow.features`'s contract takes its
 * enum from here, so a feature in a new category can't fail its own read (tests/features-contract.test.ts).
 */
export const FEATURE_CATEGORIES = [...new Set(FEATURES.map(f => f.category))];
export const featureById = id => FEATURES.find(f => f.id === id) ?? null;
/** The parts a switch is over: each has its own switch, and is off while this one is. */
export const featureParts = id => FEATURES.filter(f => f.part === id);
/** The feature a gate belongs to: the part before the colon. */
export const featureOfGate = gate => featureById(String(gate).split(":")[0]);

/**
 * Whether a feature is on, from its store's values (the Display document, agents.json, or brief.json, which carries
 * the Display switches). Only an explicit false is off; a missing or unreadable value is on (invariant 7). AI
 * priority's unset value is the install's default: off on a fresh install, on for an upgrade or an unknown one.
 */
export function featureOn(id, values, install = null) {
  const f = featureById(id);
  if (!f) return true;
  // A part is on only while the switch over it is.
  if (f.part && !featureOn(f.part, values, install)) return false;
  const v = values?.[f.field];
  if (typeof v === "boolean") return v;
  if (f.default === "install") return install !== "fresh";
  return f.default !== false;
}

/** Every feature's state, from the two stores, for `follow.features` and its readers. */
export function featureStates({ display, agents, install = null }) {
  return FEATURES.map(f => ({ id: f.id, label: f.label, category: f.category, on: featureOn(f.id, f.store === "agents" ? agents : display, install), does: f.does, off: f.off }));
}

/** The agent tools the switches take away (featuresOff in shared/agent-text.mjs adds these to the Display ones). */
export function featureToolsOff(values, agents = values) {
  return FEATURES.filter(f => f.tools.length && f.default !== "install" && !featureOn(f.id, f.store === "agents" ? agents : values)).flatMap(f => f.tools);
}

/** What a feature's refused call says, so the agent stops rather than retries. */
export const featureOffMessage = id => `${featureById(id)?.label ?? id} is turned off in Follow-up's settings. Carry on without it; don't retry. The developer can turn it on in Settings, or ask you to with set_feature.`;
