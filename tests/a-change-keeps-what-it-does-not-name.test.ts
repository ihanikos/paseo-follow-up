// a-change-keeps-what-it-does-not-name: an agent's tool changes the fields its call names, and every other saved field is
// as it was. Every settings tool, with every field of the records it saves, through the real worker (index.server.ts) and
// its own files. A new tool or field without a case fails here. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EMPTY_AGENT_SETTINGS, resolveRole } from "../shared/agent-settings";
import { displayPreferences } from "../shared/display";
import { changedValues, type Changed } from "../shared/plan-change";
import { fileDocId } from "../shared/compass";
import { stateSchema } from "../shared/model";
import { RPC_TOOLS } from "../server/agent-parity";
import { ON_A_CARD } from "../server/card-acts";
import { actionTools } from "../server/mcp.mjs";
import { workspace } from "./fixtures";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { NOT_SETTINGS } from "./support/settings-places";
import { until } from "./support/until";

type Args = Record<string, any>;
type Case = { /** Everything the tool can set, saved to begin with, none of it a default. */ saved: Args[]; /** What only they can turn on, saved in Settings before that: values by document. */ theirs?: Record<string, Args>; read: string; at?: (view: any) => unknown;
  /** One call for each field, and the only paths it may change. */ change: [Args, RegExp][] };
const REPO = "example/app";
const role = (role: string, saved: Args, change: Args[]): Case => ({ saved: [{ role, entry: saved }], read: "follow.agent-settings", at: v => v.roles.map(({ summary: _s, isDefault: _d, ...r }: Args) => ({ id: r.role, ...r })),
  change: change.map(c => [{ role, entry: c }, new RegExp(`^\\[${role}\\]\\.(${[...Object.keys(c), ...c.model ? ["thinking"] : []].join("|")})$`)]) });
const ACTION = { id: "tidy", name: "Tidy", icon: "wrench", description: "Small things", instructions: "Tidy {title}.", agent: { provider: "claude", model: "m-1", mode: "plan", thinking: "high" }, workspace: "worktree", branch: "title", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: true }, appliesTo: ["issue"], hidden: true };
const AGENTS = { agent_messages_per_hour: 33, landed_closes: { dry_run: false, settle_hours: 9, release_sources: [{ repo: REPO, kind: "github-release" }] }, turn_dispositions: { dry_run: false }, task_updates: { dry_run: false }, parked_wakes: { dry_run: false }, outdated_asks: { dry_run: true } };
const settings = (v: any) => ({ agentMessagesPerHour: v.agentMessagesPerHour, landedCloses: v.landedCloses, turnDispositions: v.turnDispositions, taskUpdates: v.taskUpdates, parkedWakes: v.parkedWakes, outdatedAsks: v.outdatedAsks, roles: v.roles });
const QUEUE = { states: ["started"], sweepAt: "08:15", timeZone: "Europe/Lisbon", workdays: ["Mon", "Tue"], since: "workday", chatHours: 72, calendarDays: 2 };
const LABELS = { kind: "label", label: "ship it", check: "queue / gate", needsYou: "held", fast: "hurry", every: true };
const DEPLOY = { gcpProject: "acme-prod", serviceLabel: "app=shop", servicePrefix: "acme-shop-", roles: ["web"], registry: "us-docker.pkg.dev", imagePath: "acme-prod/images", images: ["web"], buildShaEnv: "BUILT_FROM" };
const { buildShaEnv: _env, ...NO_ENV } = DEPLOY;
const repoRow = (v: any) => v.repos.find((r: Args) => r.repo === REPO) ?? v.repos;

/** What a pick of its own workflow changes for a repository: never its deploy check or merge queue. */
const SHIPS = /^(?!deploy|queueSetting)/;
const FILE = "/srv/notes/plan.md", LINK = "https://claude.ai/artifact/11111111-2222-4333-8444-555555555555";
const CASES: Record<string, Case[]> = {
  set_agent_setting: [
    role("overseer", { provider: "claude", model: "m-1", thinking: "high", mode: "plan" }, [{ model: "m-2" }, { thinking: "low" }, { mode: "acceptEdits" }, { provider: "claude", model: "m-3" }]),
    role("recovery", { provider: "claude", model: "m-1", thinking: "high", mode: "plan", same: false }, [{ thinking: null }, { model: "m-2" }, { same: true }]),
    role("dispatch", { model: "m-1", mode: "plan", same: false }, [{ thinking: "low" }]),
    role("about", { model: "m-1", thinking: "high", dailyCap: 5, maxPromptChars: 8_000, renameWords: 5, renameChars: 31 }, [{ model: "m-2" }, { dailyCap: 7 }, { maxPromptChars: 9_000 }, { renameWords: 6 }, { renameChars: 33 }]),
    role("ranker", { model: "m-1", dailyCap: 2, cadenceMinutes: 600, maxPromptChars: 8_000 }, [{ model: "m-2" }, { cadenceMinutes: 540 }, { dailyCap: 3 }]),
    { saved: [AGENTS], read: "follow.agent-settings", at: settings, change: [
      [{ agent_messages_per_hour: 34 }, /^agentMessagesPerHour$/], [{ landed_closes: { settle_hours: 8 } }, /^landedCloses\.settleHours$/], [{ landed_closes: { dry_run: true } }, /^landedCloses\.dryRun$/], [{ landed_closes: { release_sources: [] } }, /^landedCloses\.releaseSources/],
      [{ turn_dispositions: { dry_run: true } }, /^turnDispositions\.dryRun$/], [{ task_updates: { dry_run: true } }, /^taskUpdates\.dryRun$/], [{ parked_wakes: { dry_run: true } }, /^parkedWakes\.dryRun$/], [{ outdated_asks: { dry_run: false } }, /^outdatedAsks\.dryRun$/]] },
  ],
  set_dispatch_actions: [{ saved: [{ change: { op: "upsert", action: ACTION } }], read: "follow.dispatch-actions", at: v => v.actions.map(({ by: _by, ...a }: Args) => a), change: [
    [{ change: { op: "upsert", action: { ...ACTION, agent: { model: "m-2" } } } }, /^\[tidy\]\.agent\.(model|thinking)$/], [{ change: { op: "upsert", action: { ...ACTION, agent: { provider: "claude", model: "m-3" } } } }, /^\[tidy\]\.agent\.model$/],
    [{ change: { op: "upsert", action: { ...ACTION, agent: { model: "m-3", thinking: "low" } } } }, /^\[tidy\]\.agent\.thinking$/], [{ change: { op: "upsert", action: { ...ACTION, agent: { mode: "acceptEdits" } } } }, /^\[tidy\]\.agent\.mode$/], ...[false, true].map((hidden): [Args, RegExp] => [{ change: { op: "hide", id: "tidy", hidden } }, /^\[tidy\]\.hidden$/])] }],
  set_dispatch_settings: [{ saved: [{ rules: { ACME: "p1", SHOP: "p2" }, bases: { p1: "main", p2: "next" }, noTeam: "ask" }], read: "follow.dispatch-settings", change: [
    [{ rules: { ACME: "p2" } }, /^rules/], [{ bases: { p1: "trunk" } }, /^(bases|projects)/], [{ noTeam: "last" }, /^noTeam$/]] }],
  set_pr_workflow: [
    { saved: [{ repo: REPO, deploy: DEPLOY, mergeQueue: LABELS }], read: "follow.pr-workflow", at: repoRow, change: [
      [{ repo: REPO, mergeQueue: { kind: "label", label: "merge it" } }, /queue.*label$/i],
      ...Object.entries({ check: "queue / door", needsYou: "wait", fast: "first", every: false }).map(([k, v]): [Args, RegExp] => [{ repo: REPO, mergeQueue: { kind: "label", label: "merge it", [k]: v } }, new RegExp(`queue.*${k}$`, "i")]),
      [{ repo: REPO, deploy: { ...NO_ENV, roles: ["web", "jobs"] } }, /^deploy\.roles/], [{ repo: REPO, deploy: { ...DEPLOY, roles: ["web", "jobs"], buildShaEnv: "MADE_FROM" } }, /^deploy\.buildShaEnv$/], [{ repo: REPO, mergeMethod: "rebase" }, SHIPS], [{ repo: REPO, setting: "github" }, SHIPS], [{ repo: REPO, reviewComments: "off" }, SHIPS]] },
    { saved: [{ define: { name: "Mine", ship: "github" } }, { define: { name: "Theirs", ship: "github" } }, { rule: { own: "Mine", other: "Theirs" } }], read: "follow.pr-workflow", at: v => v.rule, change: [[{ rule: { own: "Theirs" } }, /^own$/], [{ rule: { other: "Mine" } }, /^other$/]] },
    { saved: [{ define: { name: "Slow", ship: "github", mergeMethod: "merge", review: "team", reviewComments: "off", reviewFix: { kind: "builtin" } } }], read: "follow.pr-workflow", at: v => v.workflows.map(({ line: _l, repos: _r, ...w }: Args) => w), change: [
      [{ edit: { workflow: "Slow", mergeMethod: "squash" } }, /\.mergeMethod$/], [{ edit: { workflow: "Slow", review: "none" } }, /\.review$/], [{ edit: { workflow: "Slow", reviewComments: "reply" } }, /\.reviewComments$/]] },
    { saved: [{ define: { name: "Steps", steps: { ready: "agent", reviewers: "ask", comment: "agent", labels: "ask", retarget: "agent", close: "ask", reply: "agent" } } }], read: "follow.pr-workflow", at: v => v.workflows.map(({ line: _l, repos: _r, ...w }: Args) => w), change:
      Object.entries({ ready: "ask", reviewers: "agent", comment: "ask", labels: "agent", retarget: "ask", close: "agent", reply: "ask" }).map(([k, v]): [Args, RegExp] => [{ edit: { workflow: "Steps", steps: { [k]: v } } }, new RegExp(`\\.steps\\.${k}$`)]) },
  ],
  set_pr_stats: [{ saved: [{ repo: REPO, enable: true, windowDays: 30, team: { kind: "people", logins: ["dana"] }, ignore: ["*-bot"], slice: 0.05, clock: "working", hours: { days: [1, 2], from: 540, to: 1290 }, timeZone: "Europe/Lisbon", weekStart: 0, enable_stack_aware: false }], read: "follow.pr-stats-settings",
    at: v => { const { repos, ...s } = v.settings, { status: _s, estimate: _e, ...own } = repos[REPO]; return { ...s, own }; }, change: [
      [{ repo: REPO, windowDays: 90 }, /^own\.windowDays$/], [{ repo: REPO, team: { kind: "everyone" } }, /^own\.team/], [{ repo: REPO, ignore: ["sam"] }, /^own\.ignore/], [{ slice: 0.04 }, /^slice$/], [{ clock: "calendar" }, /^clock$/], [{ hours: null }, /^hours/], [{ timeZone: null }, /^timeZone$/], [{ weekStart: 1 }, /^weekStart$/], [{ enable_stack_aware: true }, /^enable_stack_aware$/]] }],
  set_brief_settings: [{ saved: [QUEUE], read: "follow.brief-settings", at: v => v.queue, change: [
    [{ states: ["triage"] }, /^states/], [{ sweepAt: "08:20" }, /^sweepAt$/], [{ timeZone: null }, /^timeZone$/], [{ workdays: ["Wed"] }, /^workdays/], [{ since: "read" }, /^since$/], [{ chatHours: 24 }, /^chatHours$/], [{ calendarDays: 1 }, /^calendarDays$/]] }],
  set_compass: [{ saved: [{ instructions: "Mind the release.", glossary: [{ words: "the big one", means: { issue: "ACME-12" } }], expiry: { undatedDays: 9, graceDays: 4, decayWorkdays: 6 }, routing: { urgentStrength: "normal", urgentWithinWorkdays: 5, suggestions: "new-only" }, cadence: "4h", plan: { mode: "off", replaceWhenNewer: false }, queue: { states: ["started"], chatHours: 72, calendarDays: 2 } }], read: "follow.compass",
    at: v => ({ settings: v.settings, plan: v.plan, queue: v.brief.queue }), change: [
      [{ instructions: "Mind the site." }, /^settings\.instructions$/], [{ glossary: [] }, /^settings\.glossary/], ...Object.entries({ undatedDays: 8, graceDays: 3, decayWorkdays: 7 }).map(([k, v]): [Args, RegExp] => [{ expiry: { [k]: v } }, new RegExp(`^settings\\.expiry\\.${k}$`)]),
      ...Object.entries({ urgentStrength: "high", urgentWithinWorkdays: 4, suggestions: "off" }).map(([k, v]): [Args, RegExp] => [{ routing: { [k]: v } }, new RegExp(`^settings\\.routing\\.${k}$`)]), [{ cadence: "1h" }, /^settings\.cadence$/],
      [{ plan: { replaceWhenNewer: true } }, /^plan\.replaceWhenNewer$/], [{ queue: { chatHours: 24 } }, /^queue\.chatHours$/]] },
    { saved: [{ source: { label: "Team notes", who: { kind: "anyone" }, places: [{ kind: "doc", id: fileDocId(FILE), name: "plan.md", path: FILE }], roles: ["priorities"], instructions: "Dates first.", enable_needs_you: false, enabled: false } }], read: "follow.compass", at: v => v.settings.sources, change: [
      [{ source: { label: "Our notes" } }, /\]\.label$/], [{ source: { who: { kind: "me" } } }, /\]\.who/], [{ source: { roles: ["deadlines"] } }, /\]\.roles/], [{ source: { instructions: "Names first." } }, /\]\.instructions$/], [{ source: { enable_needs_you: true } }, /\]\.enable_needs_you$/], [{ source: { enabled: true } }, /\]\.enabled$/],
      [{ source: { places: [{ kind: "doc", id: fileDocId(`${FILE}x`), name: "planx.md", path: `${FILE}x` }] } }, /\]\.places/]] }],
  set_follow_settings: [{ saved: [{ enable_follow_every: false, enable_auto_sends_default: false, activeWindowDays: 9, maxAutoSends: 4, archive_review: { day: "Wed", hour: 7 } }], read: "follow.follow-settings", change: [
    [{ enable_follow_every: true }, /^enable_follow_every$/], [{ enable_auto_sends_default: true }, /^enable_auto_sends_default$/], [{ activeWindowDays: 8 }, /^activeWindowDays$/], [{ maxAutoSends: 3 }, /^maxAutoSends$/], [{ archive_review: { day: "Thu", hour: 7 } }, /^archive_review/],
    [{ workspaces: [{ workspaceId: "w1", enable_auto_sends: false }] }, /^workspaces.*enable_auto_sends$/], [{ workspace: { workspaceId: "w1", follow: true, enable_auto_sends: true } }, /^workspaces.*enable_auto_sends$/]] }],
  set_brief_plan: [{ saved: [{ mode: "off", replaceWhenNewer: false }], read: "follow.brief-plan", at: v => ({ mode: v.mode, link: v.link, replaceWhenNewer: v.replaceWhenNewer }), change: [[{ replaceWhenNewer: true }, /^replaceWhenNewer$/], [{ link: LINK }, /^(link|mode)$/], [{ mode: "compass" }, /^mode$/]] }],
  set_updates: [{ saved: [{ mode: "off", enable_whats_new: false }], read: "follow.updates", at: v => ({ mode: v.mode, channel: v.channel, enable_whats_new: v.enable_whats_new }), change: [[{ mode: "notify" }, /^mode$/], [{ enable_whats_new: true }, /^enable_whats_new$/]] }],
  telegram_act: [{ saved: [{ action: "redaction", enable_redaction: false, rules: [{ pattern: "acme-\\d+", replace: "[id]" }] }, { action: "reactions", enable_reactions: false }, { action: "questions", enable_questions: false }], read: "follow.telegram-status", at: v => ({ redaction: v.redaction, reactions: v.reactions, questions: v.questions }), change: [
    [{ action: "redaction", enable_redaction: true }, /^redaction\.enable_redaction$/], [{ action: "redaction", rules: [] }, /^redaction\.rules/], [{ action: "reactions", enable_reactions: true }, /^reactions$/], [{ action: "questions", enable_questions: true }, /^questions$/]] }],
  set_question_mode: [{ saved: [{ mode: "stop", secret_lifetime: "30d", still_needed_after: "60d" }], theirs: { questions: { own_ideas: "do" } }, read: "question_settings", at: v => ({ mode: v.mode, own_ideas: v.own_ideas, secret_lifetime: v.secret_lifetime, still_needed_after: v.still_needed_after, hidden: v.still_needed_hidden_until }), change: [
    [{ mode: "keep-building" }, /^mode$/], [{ secret_lifetime: "1d" }, /^secret_lifetime$/], [{ still_needed_after: "30d" }, /^still_needed_after$/], [{ still_needed_hide: "2w" }, /^hidden$/], [{ own_ideas: "ask" }, /^own_ideas$/]] }],
  set_display: [{ saved: [{ values: { home_sort: "name", sidebar_sort: "recent", home_active: "7", enable_cards: false, home_view: { grouping: "project", labels: ["billing"], show: { branch: true } }, issue_triage: { repos: [REPO], queue: "open", labels: ["bug"], decisions: ["mine"], lookalikes: false }, view_choices: { stats_period: "30d", prs_files: "all" }, notices_seen: { welcome: "1" } } }], read: "display_settings", at: v => v.values, change: [
    [{ values: { enable_cards: true } }, /^enable_cards$/], [{ values: { home_sort: "oldest" } }, /^home_sort$/], [{ values: { sidebar_sort: "priority" } }, /^sidebar_sort$/], [{ values: { home_view: { grouping: "status" } } }, /^home_view\.grouping$/], [{ values: { home_view: { show: { branch: false } } } }, /^home_view\.show\.branch$/],
    [{ values: { issue_triage: { queue: "unassigned" } } }, /^issue_triage\.queue$/], [{ values: { issue_triage: { repos: [REPO, "example/site"] } } }, /^issue_triage\.repos/], [{ values: { view_choices: { stats_period: "90d" } } }, /^view_choices\.stats_period$/], [{ values: { notices_seen: { tips: "1" } } }, /^notices_seen\.tips$/]] }],
};
/** Tools whose call is one value, or says all of it: nothing it leaves out was saved beside it. */
const WHOLE: Record<string, string> = {
  set_report_destination: "one workspace", set_project_tracking: "one project's switch", set_feature: "one switch", set_wait_for_jobs: "one switch", set_outside_runs: "one switch", set_onboarding: "one press", use_host_settings: "one host's settings, all of them, as it says",
  use_sidebar_view: "one choice", save_reviewers: "one list", set_pr_sections: "a call without both its lists is refused, and it says to pass the whole value",
  install_recommended: "an install", install_update: "an install", set_up_send_to_paseo: "one setup", slack_act: "one act on the line",
};

test("a change keeps every saved field it doesn't name, in every settings tool", { timeout: 170_000 }, async t => {
  const host = await hangingHost();
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  await mkdir(join(host.directory, "telegram"), { recursive: true });
  const at = new Date().toISOString(), task = (id: string, more: Args) => ({ id, title: `Task ${id}`, status: "waiting", afterPrs: [], evidence: "", enable_follow_up: false, revision: 3, createdAt: at, updatedAt: at, source: "agent", ...more });
  await writeFile(join(host.directory, "state.json"), JSON.stringify(stateSchema.parse({ version: 1, workspaces: [workspace({ id: "w1", title: "Refunds", mainAgentId: "main", enable_tracking: true, enable_auto_sends: true, updatedAt: at,
    obligations: [task("o1", { trigger: { event: "deploy", delayDays: 2 }, enable_follow_up: true }), task("o2", { afterPrs: ["example/app#1"] })] as never })] })), { mode: 0o600 });
  const docs = new Map<string, { revision: string; values: Args }>();
  const daemon: Args = { connectionState: { status: "connected" }, connect: async () => undefined, close: async () => undefined, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }),
    fetchWorkspaces: async () => ({ entries: [{ id: "wa", name: "Notes", projectId: "p1" }, { id: "w1", name: "Refunds", projectId: "p1" }], pageInfo: { hasMore: false, nextCursor: null } }), fetchAgents: async () => ({ entries: [{ agent }, { agent: { ...agent, id: "main", workspaceId: "w1", title: "Refunds" } }], pageInfo: { hasMore: false, nextCursor: null } }), fetchAgent: async () => ({ agent }), listProjects: async () => ({ projects: [] }), listPlugins: async () => [{ id: "follow-up", enabled: true, status: "running", path: host.root, installation: { identity: { kind: "npm" }, currentRevision: "2.11.0" } }],
    invokePluginRpc: async (_id: string, name: string, { values }: Args) => { const id = /^settings\.(.+)\.write$/.exec(name)?.[1] ?? ""; docs.set(id, { revision: String(Number(docs.get(id)!.revision) + 1), values }); return { status: "saved" }; } };
  const agent = { id: "fen", workspaceId: "wa", provider: "claude", cwd: host.root, title: "Fen", labels: {}, status: "idle", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archivedAt: null };
  class DaemonClient { constructor() { return new Proxy(daemon, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => Promise.reject(new Error(`no ${key} here`)) }) as never; } }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((name: string) => name === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : name === "@getpaseo/client" ? { createPaseoApi: () => paseo } : load(name), load); t.after(() => { g.require = load; });
  let providers: unknown[] | null = null;
  const paseo = { providers: { snapshot: async () => { if (!providers) throw new Error("no providers here"); return { entries: providers }; } }, workspaces: { ref: () => ({ refresh: async () => null }) }, projects: { list: async () => ({ entries: [] }) }, agents: { ref: () => ({ refresh: async () => ({ agent }) }) } };
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  server.registerSettings = (definition => { const { id, schema } = definition as unknown as { id: string; schema: { parse(v: unknown): Args } }; docs.set(id, { revision: "1", values: schema.parse({}) }); return { read: async () => ({ status: "ready" as const, ...docs.get(id)! }), subscribe: () => () => undefined }; }) as typeof server.registerSettings;
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await host.close(); });
  const call = async (name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return structuredClone(await rpc.run(await rpc.input.parseAsync(input), { paseo })) as any; };
  const act = (tool: string, args: Args) => call("follow.agent-act", { agentId: "fen", tool, args });
  const set = async (tool: string, args: Args) => { const plan = await act(tool, args); if (plan.planId) await act(tool, { ...args, confirm: true, planId: plan.planId }); return plan as { changes?: Changed[] }; };
  const wrong: string[] = [];
  for (const [tool, cases] of Object.entries(CASES)) for (const c of cases) {
    const read = async () => { const v = c.read.startsWith("follow.") ? await call(c.read, {}) : await act(c.read, {}); return structuredClone(c.at ? c.at(v) : v); };
    for (const [id, values] of Object.entries(c.theirs ?? {})) { const doc = docs.get(id)!; docs.set(id, { revision: String(Number(doc.revision) + 1), values: { ...doc.values, ...values } }); }
    try { for (const args of c.saved) await set(tool, args); } catch (e) { wrong.push(`${tool}: the start wasn't saved: ${(e as Error).message}`); continue; }
    for (const [given, may] of c.change) {
      // A source is changed by the id it got.
      const args = given.source ? { source: { id: (await call("follow.compass", {})).settings.sources[0].id, ...given.source } } : given;
      const was = await read(), what = `${tool} ${JSON.stringify(args)}`;
      let said: Changed[] | undefined;
      try { said = (await set(tool, args)).changes; } catch (e) { wrong.push(`${what}: ${(e as Error).message}`); continue; }
      const changed = changedValues(was, await read());
      if (!changed.length) wrong.push(`${what}: changed nothing`);
      // An empty list reads as "nothing changes".
      if (said && !said.length) wrong.push(`${what}: the dry run listed no change`);
      for (const d of changed) if (!may.test(d.at)) wrong.push(`${what}: also changed ${d.at} from ${JSON.stringify(d.before)} to ${JSON.stringify(d.after)}`);
    }
  }
  assert.deepEqual(wrong, []);

  // The dry run says every value that will be other than it is, by its old and new value, and the save does exactly that.
  const plan = async (tool: string, args: Args) => (await act(tool, args)).changes as Changed[];
  const over = async () => (await call("follow.agent-settings", {})).roles.find((r: Args) => r.role === "overseer");
  await set("set_agent_setting", { role: "overseer", entry: null });
  await set("set_agent_setting", { role: "overseer", entry: { model: "m-1", thinking: "high", mode: "plan" } });
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { model: "m-2" } }), [{ at: "overseer.model", before: "m-1", after: "m-2" }, { at: "overseer.thinking", before: "high", after: null }], "an effort is one model's: another may not have it, and then the agent doesn't start");
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { model: "m-2", thinking: "low" } }), [{ at: "overseer.model", before: "m-1", after: "m-2" }, { at: "overseer.thinking", before: "high", after: "low" }], "unless the call names it");
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { model: "m-1" } }), [], "the model it has keeps its effort");
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { model: null } }), [{ at: "overseer.model", before: "m-1", after: null }, { at: "overseer.thinking", before: "high", after: null }], "null: that field's default");
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { provider: "codex", mode: "auto" } }), [{ at: "overseer.provider", before: "claude", after: "codex" }, { at: "overseer.model", before: "m-1", after: null }, { at: "overseer.thinking", before: "high", after: null }, { at: "overseer.mode", before: "plan", after: "auto" }], "another provider has models and modes of its own");
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { provider: "codex" } }), /Name the mode for codex too: the overseer agent is set to "plan" now/);
  const gone = [{ at: "overseer.model", before: "m-1", after: null }, { at: "overseer.thinking", before: "high", after: null }, { at: "overseer.mode", before: "plan", after: "bypassPermissions" }];
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: null }), gone, "null: the whole role");
  assert.deepEqual(await plan("set_agent_setting", { landed_closes: null, agent_messages_per_hour: null }), [{ at: "agent_messages_per_hour", before: 34, after: 12 }, { at: "landed_closes.settle_hours", before: 8, after: 6 }]);
  await set("set_agent_setting", { role: "overseer", entry: null });
  assert.equal((await over()).isDefault, true);
  assert.deepEqual(await plan("set_dispatch_actions", { change: { op: "upsert", action: { ...ACTION, agent: { model: "m-4" } } } }), [{ at: "tidy.agent.model", before: "m-3", after: "m-4" }, { at: "tidy.agent.thinking", before: "low", after: null }]);
  assert.deepEqual(await plan("set_dispatch_actions", { change: { op: "upsert", action: { ...ACTION, agent: null } } }), [{ at: "tidy.agent", before: { provider: "claude", model: "m-3", thinking: "low", mode: "acceptEdits" }, after: null }]);
  await assert.rejects(act("set_dispatch_actions", { change: { op: "upsert", action: { ...ACTION, agent: { provider: "codex" } } } }), /Name the mode for codex too/);

  // An effort one model has and the next one doesn't: saved together, Claude refuses to start.
  await set("set_agent_setting", { role: "overseer", entry: { model: "claude-haiku-5-5", thinking: "off" } });
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { model: "claude-opus-5-6" } }), [{ at: "overseer.model", before: "claude-haiku-5-5", after: "claude-opus-5-6" }, { at: "overseer.thinking", before: "off", after: null }]);
  await set("set_agent_setting", { role: "overseer", entry: { model: "claude-opus-5-6" } });
  assert.deepEqual([(await over()).model, (await over()).thinking], ["claude-opus-5-6", null]);

  // A link pasted is the plan from then on, and the dry run says so.
  assert.deepEqual((await act("set_brief_plan", { link: LINK }) as { change: Args }).change, { link: LINK, mode: "link" });
  assert.deepEqual((await act("set_compass", { plan: { link: LINK } }) as { change: Args }).change, { plan: { link: LINK, mode: "link" } });

  // The app sends the whole record, and its undo leaves out what wasn't there: that still replaces.
  await call("follow.set-agent-setting", { role: "overseer", entry: { model: "m-1", mode: "plan" } });
  await call("follow.set-agent-setting", { role: "overseer", entry: { model: "m-1" } });
  assert.equal((await over()).mode, "bypassPermissions");

  // A task waits for a time and for pull requests: naming one never drops the other.
  const wait = (obligationId: string, more: Args) => act("set_task_trigger", { workspaceId: "w1", obligationId, expectedRevision: 3, ...more });
  await assert.rejects(wait("o1", { afterPrs: ["example/app#1"] }), /say trigger too\. That task has one now \(deploy\)/);
  await assert.rejects(wait("o2", { trigger: { event: "merge", delayDays: 0 } }), /say afterPrs too\. That task waits for example\/app#1 now/);
  assert.ok((await wait("o2", { trigger: { event: "merge", delayDays: 0 }, afterPrs: [] })).planId, "said, it is cleared");

  // A new label that is another of the saved ones is refused before anybody is asked for a yes.
  await assert.rejects(act("set_pr_workflow", { repo: REPO, mergeQueue: { kind: "label", label: "first" } }), /One label can't mean two things/);

  // What the developer changes between the dry run and the confirm stays.
  const args = { values: { issue_triage: { queue: "open" }, home_view: { grouping: "project" } } }, planned = await act("set_display", args), now = docs.get(displayPreferences.id)!;
  const card = ON_A_CARD.set_display!.say(planned, args, {} as never) as { items: { key: string }[] };
  assert.deepEqual(card.items.map(i => i.key), ["issue_triage.queue", "home_view.grouping"], "a card says what changes, and nothing of what stays");
  docs.set(displayPreferences.id, { ...now, values: { ...now.values, issue_triage: { ...now.values.issue_triage, lookalikes: true }, home_view: { ...now.values.home_view, labels: ["design"] } } });
  await act("set_display", { ...args, confirm: true, planId: planned.planId });
  const { issue_triage, home_view } = docs.get(displayPreferences.id)!.values;
  assert.deepEqual([issue_triage.queue, issue_triage.lookalikes, home_view.grouping, home_view.labels], ["open", true, "project", ["design"]]);
  // The sidebar goes along with Home until its order is set apart.
  await set("set_display", { values: { home_sort: "name", sidebar_sort: "name" } }); await set("set_display", { values: { home_sort: "recent" } });
  assert.equal(docs.get(displayPreferences.id)!.values.sidebar_sort, "recent");

  // The reply says what was saved, not what the dry run expected.
  await set("set_display", { values: { home_sort: "priority", sidebar_sort: "priority" } });
  const sort = { values: { home_sort: "recent" } }, sorted = await act("set_display", sort), apart = docs.get(displayPreferences.id)!;
  docs.set(displayPreferences.id, { ...apart, values: { ...apart.values, sidebar_sort: "name" } });
  assert.deepEqual((await act("set_display", { ...sort, confirm: true, planId: sorted.planId })).changed, ["home_sort"], "the sidebar was set apart meanwhile, and stays");

  // Null clears one part, in one call: the dry run says its old and new value, it is gone from the file, and the rest stays.
  const cleared = async (tool: string, args: Args, says: Changed[], read: () => Promise<unknown>, is: unknown, why?: string) => {
    assert.deepEqual(await plan(tool, args), says, why); await set(tool, args); assert.deepEqual(await read(), is, why);
    assert.deepEqual(await plan(tool, args), [], "cleared already");
  };
  const tidy = async () => (await call("follow.dispatch-actions", {})).actions.find((a: Args) => a.id === "tidy").agent, upsert = (agent: Args | null) => ({ change: { op: "upsert", action: { ...ACTION, agent } } });
  const PICK = { provider: "claude", model: "m-1", thinking: "low", mode: "plan" }, start = async (agent: Args | null) => { await set("set_dispatch_actions", upsert(null)); await set("set_dispatch_actions", upsert(agent)); };
  await start(PICK);
  await cleared("set_dispatch_actions", upsert({ thinking: null }), [{ at: "tidy.agent.thinking", before: "low", after: null }], tidy, { provider: "claude", model: "m-1", mode: "plan" });
  await start(PICK);
  await cleared("set_dispatch_actions", upsert({ mode: null }), [{ at: "tidy.agent.mode", before: "plan", after: null }], tidy, { provider: "claude", model: "m-1", thinking: "low" });
  await start(PICK);
  await cleared("set_dispatch_actions", upsert({ model: null }), [{ at: "tidy.agent.model", before: "m-1", after: null }, { at: "tidy.agent.thinking", before: "low", after: null }], tidy, { provider: "claude", mode: "plan" }, "the effort was that model's");
  await start(PICK);
  await assert.rejects(act("set_dispatch_actions", upsert({ provider: null })), /Name the mode too: "Tidy" is set to "plan" now, which goes with claude/);
  await assert.rejects(act("set_dispatch_actions", { change: { op: "upsert", action: { ...ACTION, name: "Sweep", agent: { provider: null } } } }), /"Tidy" is set to "plan" now/, "by the name it has");
  await cleared("set_dispatch_actions", upsert({ provider: null, mode: "plan" }), [{ at: "tidy.agent.provider", before: "claude", after: null }, { at: "tidy.agent.model", before: "m-1", after: null }, { at: "tidy.agent.thinking", before: "low", after: null }], tidy, { mode: "plan" });
  await start({ provider: "claude", model: "m-1", mode: "bypassPermissions" });
  await cleared("set_dispatch_actions", upsert({ provider: null }), [{ at: "tidy.agent", before: { provider: "claude", model: "m-1", mode: "bypassPermissions" }, after: null }], tidy, null, "nothing of its own is left: New's own agent");
  await start({ model: null, thinking: "low" }); assert.deepEqual(await tidy(), { thinking: "low" }, "nothing to clear");

  const ships = async () => { const { deploy, queueSetting } = repoRow(await call("follow.pr-workflow", {})); return { deploy, mergeQueue: queueSetting }; };
  const whole = { kind: "label", label: "ship it", check: "queue / gate", needsYou: "held", fast: "hurry", every: true };
  for (const [part, before] of Object.entries(whole).slice(2)) {
    await set("set_pr_workflow", { repo: REPO, mergeQueue: null, deploy: DEPLOY }); await set("set_pr_workflow", { repo: REPO, mergeQueue: whole });
    const { [part]: _gone, ...left } = whole as Args;
    await cleared("set_pr_workflow", { repo: REPO, mergeQueue: { kind: "label", label: "ship it", [part]: null } }, [{ at: `mergeQueue.${part}`, before, after: null }], ships, { deploy: DEPLOY, mergeQueue: left });
  }
  await cleared("set_pr_workflow", { repo: REPO, deploy: { ...DEPLOY, buildShaEnv: null } }, [{ at: "deploy.buildShaEnv", before: "BUILT_FROM", after: null }], async () => (await ships()).deploy, NO_ENV);
  await set("set_pr_workflow", { repo: REPO, mergeQueue: whole });
  await set("set_pr_workflow", { repo: REPO, mergeQueue: { kind: "label", label: "ship it", needsYou: "hurry", fast: null } });
  assert.deepEqual((await ships()).mergeQueue, { kind: "label", label: "ship it", check: "queue / gate", needsYou: "hurry", every: true }, "a label that is cleared is free again");
  await assert.rejects(act("set_pr_workflow", { repo: REPO, mergeQueue: { kind: "graphite", label: null } }), /label/, "what a queue can't be without");
  // One call can name more than the queue: the dry run lists all of it, in the call's own words.
  const queueNow = (await ships()).mergeQueue, mixed = async (more: Args) => (await plan("set_pr_workflow", { repo: REPO, mergeQueue: queueNow, ...more })).map(c => c.at);
  const row = repoRow(await call("follow.pr-workflow", {})), review = row.review === "none" ? "team" : "none", mergeMethod = row.mergeMethod === "squash" ? "merge" : "squash";
  assert.ok((await mixed({ review })).includes("review"), "with a queue that stays");
  const together = await plan("set_pr_workflow", { repo: REPO, mergeMethod, mergeQueue: { kind: "label", label: "ship it", check: null } });
  assert.deepEqual(together.filter(c => c.at === "mergeMethod" || c.at.startsWith("mergeQueue")), [{ at: "mergeMethod", before: row.mergeMethod, after: mergeMethod }, { at: "mergeQueue.check", before: "queue / gate", after: null }]);
  assert.deepEqual(await mixed({}), [], "nothing changes, and it says nothing");
  assert.ok((await mixed({ edit: { workflow: "Slow", review: "team" } })).some(at => /^workflows\[slow\]\.review$/.test(at)), "a workflow edited along with it");
  await assert.rejects(act("set_pr_workflow", { repo: REPO, mergeQueue: queueNow, workflow: "No such one" }), /No such one/, "what the save refuses, the dry run does");
  // A card says it, and its press goes the same way.
  const { workflowWords, workflowShown, saveWorkflow } = await import("../server/workflow-words"), clear = { repo: REPO, mergeQueue: { kind: "label", label: "ship it", check: null } } as never;
  const config = { workflows: [{ id: "gh", name: "GitHub", ship: "github", mergeMethod: null, review: "team", reviewComments: "reply", reviewFix: { kind: "builtin" } }], rule: { own: "gh", other: "gh" }, repos: { [REPO]: { mergeQueue: { ...whole } } } } as never as Parameters<typeof saveWorkflow>[0];
  const said = workflowWords(clear, { config, logins: [] }) as { label: string };
  assert.match(said.label, /check: not set \(now queue \/ gate\)/i);
  saveWorkflow(config, { ...clear as object, shown: workflowShown(clear, { config, logins: [] })! }, []);
  const { check: _check, ...unchecked } = whole;
  assert.deepEqual(config.repos[REPO]!.mergeQueue, unchecked);

  const saves = async (r: string) => { const v = structuredClone(await handlers.get("follow.agent-settings")!.run({}, { paseo, parts: true } as never)) as Args; return v.saved[r]; };
  await set("set_agent_setting", { role: "overseer", entry: null }); await set("set_agent_setting", { role: "overseer", entry: { provider: "codex", model: "c-2", mode: "read-only" } });
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { provider: null } }), /Name the mode for claude too: the overseer agent is set to "read-only" now, which goes with codex/);
  await cleared("set_agent_setting", { role: "overseer", entry: { provider: null, mode: "plan" } }, [{ at: "overseer.provider", before: "codex", after: "claude" }, { at: "overseer.model", before: "c-2", after: null }, { at: "overseer.mode", before: "read-only", after: "plan" }], () => saves("overseer"), { mode: "plan" });
  await set("set_agent_setting", { role: "overseer", entry: { provider: "claude", model: "m-1" } });
  await cleared("set_agent_setting", { role: "overseer", entry: { provider: null } }, [{ at: "overseer.provider", before: "claude", after: null }], () => saves("overseer"), { model: "m-1", mode: "plan" }, "it stays on Claude, the default, so its model and mode stay");
  // The app names no part, so a null from it is no clearing: its contract is as it was.
  await assert.rejects(call("follow.set-agent-setting", { role: "overseer", entry: { provider: null } }));
  await assert.rejects(call("follow.set-dispatch-actions", upsert({ model: null })));

  // A computer without Claude, and nobody picked a provider: the role runs on Codex. What is picked for it there needs
  // the provider said, and the dry run lists all that is then saved.
  await set("set_agent_setting", { role: "overseer", entry: null });
  providers = [{ provider: "codex", status: "ready", label: "Codex", models: [{ id: "c-1", label: "C 1", isDefault: true }] }];
  await call("follow.agent-settings", { catalog: true, fresh: true });
  assert.deepEqual([(await over()).provider, (await over()).mode], ["codex", "full-access"]);
  const provider = { at: "overseer.provider", before: "claude", after: "codex" };
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { mode: "read-only" } }), /Name the provider too: claude isn't on this computer, so the overseer agent runs on codex/);
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { provider: "codex", mode: "read-only" } }), [provider, { at: "overseer.mode", before: "full-access", after: "read-only" }]);
  const ran = await over();
  await set("set_agent_setting", { role: "overseer", entry: { provider: "codex", mode: "read-only" } });
  assert.deepEqual(changedValues(ran, await over()).filter(c => !/isDefault|summary/.test(c.at)), [{ at: "mode", before: "full-access", after: "read-only" }], "it runs as the reply said");
  await set("set_agent_setting", { role: "overseer", entry: null });
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: null }), [], "nothing is saved, so a reset changes nothing");
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { provider: "codex", model: "c-2" } }), [provider, { at: "overseer.model", before: null, after: "c-2" }, { at: "overseer.mode", before: "bypassPermissions", after: "full-access" }], "the mode it runs with is saved with it, and said");
  await set("set_agent_setting", { role: "overseer", entry: { provider: "codex", model: "c-2" } });
  assert.deepEqual([(await over()).model, (await over()).mode], ["c-2", "full-access"]);
  // Only a model was saved, one of Claude's.
  await set("set_agent_setting", { role: "overseer", entry: null });
  const codex = providers; providers = [{ provider: "claude", status: "ready", label: "Claude", models: [{ id: "m-1", label: "M 1", isDefault: true }] }]; await call("follow.agent-settings", { catalog: true, fresh: true });
  await set("set_agent_setting", { role: "overseer", entry: { model: "m-1" } });
  providers = codex; await call("follow.agent-settings", { catalog: true, fresh: true });
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { model: "c-2" } }), /Name the provider too/);
  assert.deepEqual(await plan("set_agent_setting", { role: "overseer", entry: { provider: "codex", thinking: "low" } }), [provider, { at: "overseer.model", before: "m-1", after: null }, { at: "overseer.thinking", before: null, after: "low" }, { at: "overseer.mode", before: "bypassPermissions", after: "full-access" }], "the model that goes is said");
  await set("set_agent_setting", { role: "overseer", entry: null });
  await set("set_agent_setting", { role: "about", entry: null }); await set("set_agent_setting", { role: "about", entry: { dailyCap: 7 } });
  let about: Args | undefined;
  await until(async () => (about = JSON.parse(await readFile(join(host.directory, "agents.json"), "utf8").catch(() => "{}")).roles?.about)?.dailyCap === 7, "the limit on the disk");
  assert.equal(about!.provider, undefined, "a limit picks no provider");
  // A provider that was picked, on a computer that lacks it and the default: nothing goes with none.
  await set("set_agent_setting", { role: "overseer", entry: null }); await call("follow.set-agent-setting", { role: "overseer", entry: { provider: "claude", model: "m-1", mode: "plan" } });
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { provider: null } }), /Name the provider and the mode, not null: claude isn't on this computer, so without one the overseer agent runs on codex/);
  await assert.rejects(act("set_agent_setting", { role: "overseer", entry: { provider: null, mode: "read-only" } }), /Name the provider, not null/);
  const none = { role: "overseer", entry: { provider: null, mode: null } };
  assert.deepEqual(await plan("set_agent_setting", none), [{ at: "overseer.provider", before: "claude", after: "codex" }, { at: "overseer.model", before: "m-1", after: null }, { at: "overseer.mode", before: "plan", after: "full-access" }]);
  await set("set_agent_setting", none); assert.deepEqual([(await over()).provider, (await over()).mode], ["codex", "full-access"], "it runs as the dry run said");
  // "Same as the main agent" too: the dry run refuses it, not first the save.
  await set("set_agent_setting", { role: "dispatch", entry: null });
  await assert.rejects(act("set_agent_setting", { role: "dispatch", entry: { model: "c-2" } }), /Name the provider too: claude isn't on this computer, so the dispatch agent runs on codex/);
  await set("set_agent_setting", { role: "recovery", entry: null });
  await assert.rejects(act("set_agent_setting", { role: "recovery", entry: { same: false, mode: "read-only" } }), /Name the provider too: claude isn't on this computer, so the recovery agent runs on codex/);

  // Where the role runs has no mode of its own: Claude's full access, saved without a provider, doesn't go along.
  await set("set_agent_setting", { role: "overseer", entry: null }); await call("follow.set-agent-setting", { role: "overseer", entry: { mode: "bypassPermissions" } });
  providers = [{ provider: "opencode", status: "ready", label: "OpenCode", models: [{ id: "o-1", label: "O 1", isDefault: true }, { id: "o-2", label: "O 2" }] }]; await call("follow.agent-settings", { catalog: true, fresh: true });
  assert.deepEqual([(await over()).provider, (await over()).mode], ["opencode", null]);
  assert.ok((await plan("set_agent_setting", { role: "overseer", entry: { provider: "opencode", model: "o-2" } })).some(c => c.at === "overseer.mode" && c.before === "bypassPermissions" && c.after === null), "the mode that goes is said");
  await set("set_agent_setting", { role: "overseer", entry: { provider: "opencode", model: "o-2" } });
  assert.deepEqual([(await over()).model, (await over()).mode, (await saves("overseer")).mode ?? null], ["o-2", null, null]);

  // Any change over anything saved, with Claude and without it: the dry run says all that the save does and nothing else,
  // what is saved goes only by name or as said, and a refusal says what to name.
  let n = 7; const pick = <T,>(...of: T[]): T => of[(n = (n * 48271) % 2147483647) % of.length]!;
  const CODEX = { provider: "codex", status: "ready", label: "Codex", models: [{ id: "c-1", label: "C 1", isDefault: true }, { id: "c-2", label: "C 2" }] };
  const both = [{ provider: "claude", status: "ready", label: "Claude", models: [{ id: "m-1", label: "M 1", isDefault: true }] }, CODEX];
  const on = async (list: unknown[]) => { providers = list; await call("follow.agent-settings", { catalog: true, fresh: true }); };
  const any = (role: string): Args => Object.fromEntries(Object.entries({ provider: pick(undefined, undefined, "claude", "codex"), model: pick(undefined, undefined, null, "m-1", "c-2"), thinking: pick(undefined, undefined, null, "low", "high"),
    ...role === "about" ? { dailyCap: pick(undefined, 4, 9) } : { mode: pick(undefined, undefined, null, "plan", "read-only", "full-access", "bypassPermissions") }, ...role === "recovery" || role === "dispatch" ? { same: pick(undefined, true, false) } : {} }).filter(([, v]) => v !== undefined));
  const odd: string[] = [], seen = { done: 0, refused: 0 };
  for (let i = 0; i < 250; i++) {
    const role = pick("overseer", "recovery", "dispatch", "about"), saved = any(role), entry = pick(0, 1, 2, 3, 4) ? { ...any(role), ...pick(0, 1, 2) ? {} : { provider: null } } as Args : null, only = pick(true, false);
    if (entry && !Object.keys(entry).length) continue;
    // Saved as the app saves it: the whole record, on a computer with both.
    await on(both); await call("follow.set-agent-setting", { role, entry: null }); if (Object.keys(saved).length) await call("follow.set-agent-setting", { role, entry: saved });
    await on(only ? [CODEX] : both);
    const what = `${only ? "codex only" : "both"} ${role} saved ${JSON.stringify(saved)} call ${JSON.stringify(entry)}`;
    const now = async () => { const v = structuredClone(await handlers.get("follow.agent-settings")!.run({}, { paseo, parts: true } as never)) as Args; const { summary: _s, isDefault: _d, ...row } = v.roles.find((r: Args) => r.role === role); const { isDefault: _i, ...is } = resolveRole({ ...EMPTY_AGENT_SETTINGS, roles: v.saved }, role); return { row, file: v.saved[role] ?? {}, set: is as Args }; };
    const was = await now(); let list: Changed[];
    try { list = await plan("set_agent_setting", { role, entry }); } catch (e) {
      seen.refused++; if (!/^Name the (provider|mode)/.test((e as Error).message) || entry?.provider && entry.mode !== undefined) odd.push(`${what}: refused with ${(e as Error).message}`); continue;
    }
    try { await set("set_agent_setting", { role, entry }); } catch (e) { odd.push(`${what}: the dry run was fine, and the save said ${(e as Error).message}`); continue; }
    seen.done++;
    const is = await now(), said = new Map(list.map(c => [c.at.slice(role.length + 1), c]));
    for (const c of changedValues(was.row, is.row)) if (JSON.stringify([said.get(c.at)?.before, said.get(c.at)?.after]) !== JSON.stringify([c.before, c.after])) odd.push(`${what}: ${JSON.stringify(c)} wasn't said`);
    for (const f of Object.keys(is.set)) if (was.set[f] !== is.set[f] && !said.has(f)) odd.push(`${what}: ${f} set to ${was.set[f]} is now ${is.set[f]}, and nobody said so`);
    if (entry?.provider === null && is.file.provider !== undefined) odd.push(`${what}: the provider stayed`);
    if (entry?.provider === null && was.file.provider !== undefined && !said.has("provider")) odd.push(`${what}: nobody said the provider goes`);
    for (const f of said.keys()) if (was.set[f] === is.set[f] && was.row[f] === is.row[f] && was.file[f] === is.file[f]) odd.push(`${what}: said ${f} changes, and it didn't`);
    const held = was.file.mode && !/^(bypassPermissions|full-access)$/.test(was.file.mode);
    if (held && entry && entry.mode === undefined && is.file.mode !== was.file.mode) odd.push(`${what}: ${was.file.mode} was lost`);
  }
  assert.deepEqual(odd.slice(0, 12), [], `${odd.length} of them`);
  assert.ok(seen.done > 90 && seen.refused > 20, JSON.stringify(seen));
});

// ---------- nothing is left out ----------

/** An object's fields, through optional, nullable, default and catch, and of every branch of a choice; null for anything else (a list is one value). */
function fieldsOf(schema: unknown): Record<string, unknown> | null {
  let s = schema as { shape?: Record<string, unknown>; def?: { innerType?: unknown; options?: unknown[] } } | undefined;
  while (s && !s.shape && s.def?.innerType) s = s.def.innerType as typeof s;
  const branches = s?.def?.options?.map(fieldsOf).filter(f => f !== null);
  return s?.shape ?? (branches?.length ? Object.assign({}, ...branches) as Record<string, unknown> : null);
}
const paths = (schema: unknown, at = ""): string[] => Object.entries(fieldsOf(schema) ?? {}).flatMap(([k, s]) => fieldsOf(s) ? paths(s, `${at}${k}.`) : [`${at}${k}`]);
const has = (args: unknown, path: string) => path.split(".").reduce<any>((v, k) => v?.[k], args) !== undefined;
/** A field no case names, and why it can't take another saved one along. */
const ALONE: Record<string, string> = {
  ...Object.fromEntries(["name", "ship", "mergeMethod", "review", "reviewComments", "reviewFix.kind", "reviewFix.command", "from"].map(f => [`set_pr_workflow.define.${f}`, "a new workflow"])),
  ...Object.fromEntries(["workflow", "edit.workflow", "edit.name", "edit.ship", "edit.reviewFix.kind", "edit.reviewFix.command", "delete.workflow", "delete.moveTo", "reviewFix.kind", "reviewFix.command", "default"].map(f => [`set_pr_workflow.${f}`, "a workflow's name or one more of its fields, all through editWorkflow and changeRepo, as the ones above"])),
  ...Object.fromEntries(["ready", "reviewers", "comment", "labels", "retarget", "close", "reply"].flatMap(s => [[`set_pr_workflow.define.steps.${s}`, "a new workflow"], [`set_pr_workflow.steps.${s}`, "one repository's, through changeRepo with the same merge (tests/pr-step-settings.test.ts)"]])),
  "set_pr_workflow.review": "\"none\" lets agents merge, so an agent's call of it takes the press (tests/pr-steps-gate.test.ts)",
  "set_dispatch_actions.change.id": "which one", "set_dispatch_actions.change.to": "its place in the list",
  ...Object.fromEntries(["set_pr_stats.team.logins", "set_pr_stats.team.team", "set_compass.source.who.person.id", "set_compass.source.who.person.name", "set_compass.source.who.people"].map(f => [f, "whose: one value, said whole"])),
  "set_pr_stats.repo": "which one", "set_pr_stats.enable": "saved to begin with", "set_pr_stats.delete": "deletes, as it says", ...Object.fromEntries(["days", "from", "to"].map(f => [`set_pr_stats.hours.${f}`, "one value: a call without all three is refused"])),
  "telegram_act.action": "which one", "telegram_act.secret_file": "one act on the line", "telegram_act.who": "one act on the line", "set_updates.reviewed_only": "moves the install", "set_updates.channel": "takes the developer's Approve",
  ...Object.fromEntries(["plan.", ""].flatMap(p => ["person.id", "person.name", "channels"].map(f => [`${p ? "set_compass" : "set_brief_plan"}.${p}${f}`, "refused: it is a Compass source now"]))),
  "set_brief_plan.find": "one read", "set_compass.plan.find": "one read", "set_compass.plan.mode": "set_brief_plan's", "set_compass.plan.link": "set_brief_plan's", "set_compass.remove": "deletes, as it says", "set_compass.source.id": "which one",
  "set_compass.queue.states": "set_brief_settings'", "set_compass.queue.calendarDays": "set_brief_settings'",
  ...Object.fromEntries(["on", "retry", "check", "preview", "endpoint.url", "endpoint.keyFile", "endpoint.header"].map(f => [`set_compass.inputs.${f}`, "set_brief_sources'"])),
};

test("every settings tool is here, with every field it saves", async () => {
  // Read here: loaded at the top, it would come before the first test's own host folder.
  const { TOOL_INPUT } = await import("../server/agent-actions");
  const inputs = new Map<string, unknown>([...Object.entries(TOOL_INPUT), ...RPC_TOOLS.map(t => [t.name, t.input] as const)]);
  const setters = (actionTools.map((t: unknown[]) => t[0]) as string[]).filter(n => (/^(set|use|save)_|_act$/.test(n) || /^install_/.test(n)) && !NOT_SETTINGS[n]);
  assert.deepEqual(setters.filter(n => !CASES[n] && !WHOLE[n]), [], "a new settings tool: a case for each field it saves, or why a call always says all of it");
  assert.deepEqual([...Object.keys(CASES), ...Object.keys(WHOLE)].filter(n => !setters.includes(n) && !NOT_SETTINGS[n]), [], "a tool that is gone");
  const fields = Object.keys(CASES).flatMap(tool => paths(inputs.get(tool)).filter(p => p !== "confirm" && p !== "planId").map(p => [tool, p] as const));
  assert.deepEqual(Object.keys(CASES).filter(tool => !fields.some(([t]) => t === tool)), [], "a tool whose input can't be read");
  const named = (tool: string, p: string) => CASES[tool]!.some(c => c.change.some(([args]) => p.split(".").reduce<any>((v, k) => v?.[k], args) !== undefined));
  assert.deepEqual(fields.filter(([tool, p]) => !named(tool, p) && !ALONE[`${tool}.${p}`] && !(p in { role: 1, repo: 1 })).map(f => f.join(".")), [], "a new field: a case that changes it alone");
  assert.deepEqual(Object.keys(ALONE).filter(k => !fields.some(f => f.join(".") === k)), [], "ALONE names a field that is gone");
  // Display's values are one flat document, but for the records in it.
  const records = Object.entries(fieldsOf(displayPreferences.schema)!).filter(([, s]) => fieldsOf(s) || typeOf(s) === "record").map(([k]) => k);
  assert.deepEqual(records.filter(k => k !== "sidebar_view_request" && !CASES.set_display!.some(c => c.change.some(([args]) => k in args.values))), [], "a new record in Display: merge what an agent names into it (server/agent-actions.ts displayTool)");
});
const typeOf = (schema: unknown): string | undefined => { let s = schema as { def?: { type?: string; innerType?: unknown } } | undefined; while (s?.def?.innerType) s = s.def.innerType as typeof s; return s?.def?.type; };

// ---------- null clears one part, or there is a reason ----------

/** Why an optional field doesn't take null. A new one: let null clear it (CLEARS in server/rpc-bridge.ts), or say why here. */
const VALUE = "always has a value: the default is one more to name", ACT = "what the call does, or to which one: nothing saved";
const NO_NULL: [reason: string, tool: string, ...fields: string[]][] = [
  [ACT, "set_agent_setting", "role"], [VALUE, "set_agent_setting", ...["same", "dailyCap", "maxPromptChars", "cadenceMinutes", "renameWords", "renameChars"].map(k => `entry.${k}`), "landed_closes.dry_run", "landed_closes.settle_hours", "landed_closes.release_sources", "turn_dispositions.dry_run", "task_updates.dry_run", "parked_wakes.dry_run", "outdated_asks.dry_run"],
  [ACT, "set_dispatch_actions", "change"], ["a list: said whole, {} for none", "set_dispatch_settings", "rules", "bases"], [VALUE, "set_dispatch_settings", "noTeam"],
  [ACT, "set_pr_workflow", "repo", "define", "define.name", "define.from", "edit", "delete", "delete.moveTo", "rule"], ["a workflow always has each of these; the merge method alone can be the repository's own, and takes null", "set_pr_workflow", ...["ship", "review", "reviewComments", "reviewFix"].flatMap(k => [`define.${k}`, `edit.${k}`]), "edit.name", "rule.own", "rule.other", "default"],
  ["a step inside takes null; for replies only the developer's first answer ends that nobody chose", "set_pr_workflow", ...["define.", "edit.", ""].flatMap(p => [...p ? [`${p}steps`] : [], `${p}steps.reply`])],
  [ACT, "set_pr_stats", "repo", "enable", "delete"], [VALUE, "set_pr_stats", "windowDays", "team", "ignore", "slice", "clock", "enable_stack_aware"],
  [VALUE, "set_brief_settings", "states", "sweepAt", "since", "chatHours", "calendarDays"],
  [ACT, "set_compass", "source", "source.id", "remove", "plan", "plan.find", "inputs", "inputs.on", "inputs.retry", "inputs.check", "inputs.preview"],
  [VALUE, "set_compass", ...["label", "who", "places", "roles", "instructions", "enable_needs_you", "enabled"].map(k => `source.${k}`), "instructions", "glossary", "expiry", "expiry.undatedDays", "expiry.graceDays", "expiry.decayWorkdays", "routing", "routing.urgentStrength", "routing.urgentWithinWorkdays", "routing.suggestions", "cadence", "plan.mode", "plan.replaceWhenNewer", "queue", "queue.states", "queue.chatHours", "queue.calendarDays"],
  ["refused: it is a Compass source now", "set_compass", "plan.channels"], ["the endpoint is said whole", "set_compass", "inputs.endpoint.header"],
  [VALUE, "set_follow_settings", "enable_follow_every", "enable_auto_sends_default", "activeWindowDays", "maxAutoSends", "workspace.follow", "workspace.enable_auto_sends"], [ACT, "set_follow_settings", "workspace", "workspaces"],
  [VALUE, "set_updates", "mode", "channel", "enable_whats_new", "reviewed_only"],
  [ACT, "telegram_act", "action", "secret_file", "who"], [VALUE, "telegram_act", "enable_redaction", "enable_reactions", "enable_questions", "rules"],
  [VALUE, "set_question_mode", "mode", "secret_lifetime", "still_needed_after", "own_ideas"], [ACT, "set_question_mode", "still_needed_hide"],
  ["the settings to change, each with its own null (server/agent-actions.ts displayTool)", "set_display", "values"],
  [ACT, "set_project_tracking", "projectId"], [VALUE, "set_project_tracking", "enable_default_tracking"], [ACT, "set_feature", "id"], [VALUE, "set_feature", "on"], [VALUE, "set_wait_for_jobs", "enable_wait"], [VALUE, "set_outside_runs", "progress"],
  [ACT, "set_onboarding", "action", "step"], [VALUE, "use_sidebar_view", "view"], ["a list: [] for none", "save_reviewers", "reviewers"],
  [ACT, "install_recommended", "pluginId"], [ACT, "install_update", "version", "npm", "anyway", "host"], [ACT, "set_up_send_to_paseo", "action"], [ACT, "slack_act", "action", "app_token_file", "bot_token_file", "name"],
];
/** Every record a field can be, each branch of a choice on its own. */
function records(schema: unknown): Record<string, unknown>[] {
  let s = schema as { shape?: Record<string, unknown>; def?: { innerType?: unknown; options?: unknown[] } } | undefined;
  while (s && !s.shape && s.def?.innerType) s = s.def.innerType as typeof s;
  return s?.shape ? [s.shape] : (s?.def?.options ?? []).flatMap(records);
}
/** Optional fields that refuse null, the records in them too. */
const refusing = (schema: unknown, at = ""): string[] => [...new Set(records(schema).flatMap(r => Object.entries(r)).flatMap(([k, f]) => {
  const s = f as { safeParse(v: unknown): { success: boolean } };
  return [...s.safeParse(undefined).success && !s.safeParse(null).success ? [`${at}${k}`] : [], ...refusing(f, `${at}${k}.`)];
}))];

test("null clears each part that can be missing, and every other optional field has its reason", async () => {
  const { TOOL_INPUT } = await import("../server/agent-actions"), { CLEARS } = await import("../server/rpc-bridge");
  const rpcOf = new Map(RPC_TOOLS.map(t => [t.name as string, t.rpc as string])), listed = new Map((actionTools as unknown as [string, string, string, Record<string, { type?: string | string[]; properties?: Record<string, never> }>][]).map(t => [t[0], t[3]]));
  const setters = [...Object.keys(CASES), ...Object.keys(WHOLE)].filter(n => !NOT_SETTINGS[n]);
  const inputs = new Map<string, unknown>([...Object.entries(TOOL_INPUT), ...RPC_TOOLS.map(t => [t.name, t.input] as const)]);
  const clears = (tool: string) => CLEARS[rpcOf.get(tool) ?? ""] ?? [], reasons = new Map(NO_NULL.flatMap(([why, tool, ...fields]) => fields.map(f => [`${tool}.${f}`, why])));
  const refused = setters.flatMap(tool => refusing(inputs.get(tool)).filter(p => p !== "confirm" && p !== "planId").map(p => [tool, p] as const));
  assert.deepEqual(refused.filter(([tool, p]) => !clears(tool).includes(p) && !reasons.has(`${tool}.${p}`)).map(f => f.join(".")), [], "null clears it, or why not");
  assert.deepEqual([...reasons.keys()].filter(k => !refused.some(f => f.join(".") === k)), [], "a reason for a field that is gone or takes null");
  assert.deepEqual(refused.filter(([tool, p]) => clears(tool).includes(p) && reasons.has(`${tool}.${p}`)), [], "one or the other");
  assert.deepEqual(setters.flatMap(tool => clears(tool).filter(p => !refused.some(([t, f]) => t === tool && f === p)).map(p => `${tool}.${p}`)), [], "CLEARS names a field that is gone");
  // What the agent's own tool says it takes (server/mcp.mjs) lets null through for these fields, and for no other it names.
  const wrong: string[] = [];
  for (const tool of setters) {
    for (const p of clears(tool)) { let at: { type?: string | string[]; properties?: Record<string, unknown> } | undefined = { properties: listed.get(tool) };
      for (const k of p.split(".")) { if (!at?.properties) break; at = at.properties[k] as typeof at; if (!at) wrong.push(`${tool}.${p} isn't in mcp.mjs`); }
      if (at && !at.properties && at.type !== "object" && !(Array.isArray(at.type) && at.type.some(t => t === "null" || t === "object"))) wrong.push(`${tool}.${p}: mcp.mjs refuses null`); }
    for (const [k, f] of Object.entries(fieldsOf(inputs.get(tool)) ?? {})) { const s = listed.get(tool)?.[k]; if (!s || k === "confirm" || k === "planId" || !s.type) continue;
      const takes = (f as { safeParse(v: unknown): { success: boolean } }).safeParse(null).success || clears(tool).includes(k), says = [s.type].flat().includes("null");
      if (takes !== says) wrong.push(`${tool}.${k}: ${takes ? "takes null, and mcp.mjs doesn't say so" : "refuses null, and mcp.mjs says it takes it"}`); }
  }
  assert.deepEqual(wrong, []);
});
