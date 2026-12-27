// off-means-fully-off (invariant 242): every switch that takes a Follow-up feature away takes all of it: nothing drawn,
// no background work, no model calls and no words to agents for that feature. Server paths are in about.test.ts
// (Summaries) and brief-timeline.test.ts (the chat's brief card); this file holds the client and the wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile } from "node:fs/promises";
import { tempDir, testStore } from "./support/store-temp-dir";

register("./support/native/hooks.mjs", import.meta.url);

const { displayPreferences, DISPLAY_KEYS } = await import("../shared/display");
const { featuresOff, workspaceText } = await import("../shared/agent-text.mjs");
const { rowMenu } = await import("../shared/row-menu");
const display = await import("../client/display-store");
const { contributeChat } = await import("../client/chat");
const { withButtonVisibility } = await import("../client/button-visibility");
const { FEATURES, featureOn, featureStates, featureToolsOff, featureOfGate } = await import("../shared/features.mjs");
const { FeatureSwitches } = await import("../server/features");
const { AgentSettingsStore } = await import("../server/agent-settings");
const { agentsAdapter } = await import("../server/settings-sync");
const { DispatchService } = await import("../server/dispatch");
const { PARITY, RPC_TOOLS } = await import("../server/agent-parity");
const { actionTools } = await import("../server/mcp.mjs");

/** Features that start off (Issue triage, invariant 1012): their tools are off until the switch is on. */
const OFF_FIRST = FEATURES.filter(f => f.default === false);
const OFF_FIRST_TOOLS = OFF_FIRST.flatMap(f => f.tools);
const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const values = (patch: Record<string, unknown> = {}) => displayPreferences.schema.parse(patch);

test("upgrades keep today's behaviour: every switch reads on when a saved document doesn't have it", () => {
  const v = values({});
  for (const key of ["enable_summaries", "enable_chat_cards", "enable_composer_pill", "enable_cards", "enable_chat_questions", "enable_brief_nudge"] as const) assert.equal(v[key], true, key);
  // Agents set each one through the existing settings action (set_display takes every Display key).
  for (const key of ["enable_summaries", "enable_chat_cards"]) assert.ok(DISPLAY_KEYS.includes(key), `set_display takes ${key}`);
});

test("Summaries off takes workspace_about from agents: never listed, refused on call, never named in their text", async () => {
  assert.deepEqual(featuresOff({ enable_summaries: false }), ["workspace_about", ...OFF_FIRST_TOOLS]);
  assert.deepEqual(featuresOff({ enable_summaries: true }), OFF_FIRST_TOOLS);
  assert.deepEqual(featuresOff(null), OFF_FIRST_TOOLS, "unknown is on, except a feature that starts off");
  for (const contributor of [false, true]) assert.doesNotMatch(workspaceText({ contributor, workflow: null, clientEntry: "/x", bridge: "/y", off: ["workspace_about"] }), /workspace_about/);
  // The worker writes it into brief.json, which the hook and the stdio bridge read.
  assert.match(await src("index.server.ts"), /enable_summaries: values\.enable_summaries, enable_dispatch: values\.enable_dispatch, enable_compass: values\.enable_compass, pending:/);
  // The agent action refuses with the switch's words, not a stale sentence.
  assert.match(await src("server/agent-actions.ts"), /view\.status === "off"\) throw new Error\(featureOffError\("workspace_about"\)\)/);
});

test("Summaries off: no read asks the worker for one, no row, no Rewrite in the row menu, no sentence to a job", async () => {
  const about = await src("client/about.tsx");
  assert.match(about, /enabled: on,/, "useSummary's query never runs while off");
  assert.match(about, /if \(!on\) return null;/, "the Summary row draws nothing");
  assert.match(await src("client/panel.tsx"), /\{summariesOn && <CardRow[^\n]*<SummaryRow/);
  const menu = (summaries?: boolean) => rowMenu({ s: { title: "acme", agentId: "a1", workspaceId: "w1" } as never, flagged: false, w: { id: "w1", mainAgentId: "a1", enable_tracking: true, prs: [] }, summaries })
    .flatMap(section => section.items.map(i => i.key));
  assert.ok(menu().includes("rewrite_summary"), "absent is on");
  assert.ok(!menu(false).includes("rewrite_summary"));
  // The background pass, Compass's index and Rename's inputs read nothing while off.
  const server = await src("index.server.ts");
  assert.match(server, /if \(!await summariesOn\(\)\) throw new Error\("off"\);\n\s+const rows = \(await inbox\.list\(\)\)/);
  assert.match(server, /summariesOn\(\)\.then\(on => on \? aboutStore\.read\(\)/);
  assert.match(server, /const summary = await summariesOn\(\) \?/);
  assert.match(server, /enabled: summariesOn,/);
});

type Transformer = { id: string; transform(input: { item: unknown }): unknown };
function fakeTimelineClient() {
  const transformers: Transformer[] = [];
  const client = { addTimelineTransformer: (t: Transformer) => { transformers.push(t); return () => {}; }, addTimelineRenderer: () => () => {} };
  return { client: client as never, transformers };
}

test("Cards in chats off: every chat row stays Paseo's own (tool calls, the created card, repairs and answers)", () => {
  const { client, transformers } = fakeTimelineClient();
  const stop = contributeChat(client);
  const tool = transformers.find(t => t.id === "follow-tool-calls")!;
  const prompts = transformers.find(t => t.id === "follow-batch-prompts")!;
  const declare = { type: "tool_call", callId: "c1", name: "mcp__paseo__follow_declare_done", status: "completed",
    detail: { input: { summary: "Shipped the acme fix" }, output: { output: { workspaceId: "w1", done: true } } } };
  const created = { type: "tool_call", callId: "c2", name: "mcp__paseo__create_agent", status: "completed", detail: { input: { title: "acme helper" }, output: { output: { agentId: "a9", title: "acme helper" } } } };
  const answer = { type: "user_message", text: "Follow-up answer Q1 (acme): A — Ship it" };
  try {
    display.publishDisplay(values({ enable_chat_cards: false }));
    // #465's moment cards (a card shown, a question asked) are Follow-up's too: off, Paseo's own row.
    const shown = { type: "tool_call", callId: "c3", name: "mcp__paseo__follow_show_card", status: "completed", detail: { input: { title: "Retry curve" }, output: { output: { cardId: "k1", title: "Retry curve" } } } };
    const asked = { type: "tool_call", callId: "c4", name: "mcp__paseo__follow_ask_question", status: "completed", detail: { input: { question: "Retry declines?" }, output: { output: { id: "Q2" } } } };
    for (const item of [declare, created, shown, asked]) assert.equal(tool.transform({ item }), undefined, "off: Paseo's row");
    assert.equal(prompts.transform({ item: answer }), undefined, "off: Paseo's plain message");
    assert.equal(display.chatCardsOn(), false);
    // On (and unknown) draws Follow-up's cards as before.
    display.publishDisplay(values({}));
    assert.equal(display.chatCardsOn(), true);
    assert.notEqual(prompts.transform({ item: answer }), undefined, "on: the answer card");
  } finally { stop(); display.publishDisplay(values({})); }
});

test("Cards in chats off: a brief card already in a chat draws nothing; the worker appends none", async () => {
  assert.match(await src("client/brief.tsx"), /const on = useChatCardsOn\(\);.*return on && !inSection \? <ChatAsk \{\.\.\.props\} deps=\{deps\} \/> : null/);
  assert.match(await src("index.server.ts"), /enabled: async \(\) => \(await inboxSettings\(\)\)\.enable_chat_cards !== false,/);
});

test("Composer pill off: no pill is registered with Paseo, for any agent, until it's on again", () => {
  const registered: string[] = [];
  const host = { addHeaderButton: (input: { id: string }) => { registered.push(`header:${input.id}`); return { remove() {}, update() {} }; },
    addComposerPill: (input: { id: string }) => { registered.push(`pill:${input.id}`); return { remove() { registered.push(`removed:${input.id}`); }, update() {} }; } };
  display.publishDisplay(values({ enable_composer_pill: false }));
  const { client, dispose } = withButtonVisibility(host as never);
  try {
    const pill = { id: "follow-up", agentId: "a1", button: { title: "Decision", icon: "Bell", behavior: { kind: "action", onPress() {} } } };
    client.addComposerPill(pill as never);
    client.addComposerPill({ ...pill, agentId: "a2" } as never);
    assert.deepEqual(registered.filter(r => r.startsWith("pill:")), [], "off: nothing reaches Paseo");
    display.publishDisplay(values({}));
    assert.equal(registered.filter(r => r.startsWith("pill:")).length, 2, "on: both come back");
    display.publishDisplay(values({ enable_composer_pill: false }));
    assert.equal(registered.filter(r => r.startsWith("removed:")).length, 2, "off again: both removed");
  } finally { dispose(); display.publishDisplay(values({})); }
});

test("the new workspace view honours the same switches: no Summary read, no card while Agent cards is off", async () => {
  // 2.7 #489's index-and-reader view: it shows the goal, never the Summary, so it never asks the worker for one.
  for (const f of ["client/view-r.tsx", "client/view-r-header.tsx", "shared/view-r.ts"]) {
    const text = await src(f);
    assert.doesNotMatch(text, /workspaceAboutRpc|useSummary|SummaryLine|SummaryRow/, `${f} draws no Summary of its own`);
  }
  assert.match(await src("client/view-r.tsx"), /useCardsOn\(\)/, "its cards ask the Agent cards switch");
});

// --- One switch per big feature (the registry clause of invariant 242, `one-switch-per-big-feature`). ---
// every big feature has one switch in the registry (shared/features.mjs),
// every gate it lists asks that switch where it says, and every guarded call (a background job, a read, an outside
// call) sits behind its gate, so a new call site that skips the switch fails here. Off stops the work and hides the
// surfaces; on again brings them back with the settings and records as they were.

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A gate call on the worker (`gate("x:y")`, `gated("x:y")`) or a screen's ask of the feature's switch. */
const gateCall = (gate: string) => new RegExp(`\\bgated?\\??\\.?\\(\\s*"${esc(gate)}"`);
const screenCall = (feature: string) => new RegExp(`\\b(?:useFeatureOn|featureOnNow|followFeature|useFeature)\\(\\s*"${esc(feature)}"`);

test("every feature has an id, a label, a stored field, gates and a default that upgrades keep (invariant 7)", () => {
  const ids = new Set<string>();
  for (const f of FEATURES) {
    assert.ok(!ids.has(f.id), `one row per feature: ${f.id}`); ids.add(f.id);
    assert.match(f.field, /^enable_/, "boolean settings use positive enable_ names");
    assert.ok(f.gates.length || FEATURES.some(p => p.part === f.id), `${f.id} gates something, itself or through its parts`);
    for (const g of f.gates) assert.equal(featureOfGate(g.id)?.id, f.id, `${g.id} is named after its feature`);
    if (f.store === "display") assert.ok(DISPLAY_KEYS.includes(f.field), `${f.field} is a Display field, so set_display and the Display feed carry it`);
    // Unknown is on: a document saved before the switch existed reads on. A feature that starts off (Issue triage,
    // invariant 1012) reads off until the developer turns it on, so an upgrade never starts its reads.
    assert.equal(featureOn(f.id, {}, "existing"), f.default !== false, f.id);
    assert.equal(featureOn(f.id, null, null), f.default !== false, f.id);
    assert.equal(featureOn(f.id, { [f.field]: true }), true, f.id);
    assert.equal(featureOn(f.id, { [f.field]: false }), false, f.id);
  }
  const values = displayPreferences.schema.parse({});
  assert.equal(values.enable_dispatch, true);
  assert.equal(values.enable_compass, true);
  // AI priority keeps its install default (fresh-installs-start-ranker-off).
  assert.equal(featureOn("ranker", {}, "fresh"), false);
});

test("every gate asks its switch where the registry says, and every guarded call sits behind its gate", async () => {
  const all = new Map<string, string>();
  for (const f of FEATURES) for (const g of f.gates) {
    const file = all.get(g.where) ?? await src(g.where); all.set(g.where, file);
    if (g.kind === "surface") assert.match(file, screenCall(f.id), `${g.id}: ${g.where} asks the ${f.label} switch`);
    else assert.match(file, gateCall(g.id), `${g.id}: ${g.where} calls gate("${g.id}")`);
    // A guarded call anywhere in its file has its gate within the 8 lines above (or on its line).
    const lines = file.split("\n");
    for (const guard of g.guards ?? []) {
      const at = lines.flatMap((l, i) => l.includes(guard) ? [i] : []);
      assert.ok(at.length, `${g.id}: ${guard} is still in ${g.where} (update the registry when it moves)`);
      for (const i of at) {
        const before = lines.slice(Math.max(0, i - 8), i + 1).join("\n");
        assert.ok(f.gates.some(other => gateCall(other.id).test(before)), `${g.where}:${i + 1} runs ${guard} without asking the ${f.label} switch`);
      }
    }
  }
  // Every gate called in the worker is one the registry lists, so a gate can't be invented and forgotten.
  const known = new Set(FEATURES.flatMap(f => f.gates.map(g => g.id)));
  for (const file of ["index.server.ts", "server/dispatch.ts"]) {
    for (const m of (await src(file)).matchAll(/\bgated?\??\.?\(\s*"([a-z]+:[a-z-]+)"/g)) assert.ok(known.has(m[1]), `${file} calls an unregistered gate ${m[1]}`);
  }
});

test("the switches read the stores they always had, and write through one place", async () => {
  let display: Record<string, unknown> = {}; let agents: Record<string, unknown> = {};
  const set: string[] = [];
  const features = new FeatureSwitches({
    display: async () => display, agents: async () => agents, install: async () => "existing",
    writeDisplay: async (field, value) => { display = { ...display, [field]: value }; set.push(`display.${field}`); },
    writeAgents: async (field, value) => { agents = { ...agents, [field]: value }; set.push(`agents.${field}`); },
  });
  const heard: string[] = [];
  features.onSet((id, on) => heard.push(`${id}:${on}`));
  assert.ok((await features.states()).every(f => f.on === !OFF_FIRST.some(o => o.id === f.id)), "everything on by default, except what starts off");
  await features.set("compass", false);
  await features.set("wait", false);
  assert.deepEqual(set, ["display.enable_compass", "agents.enable_wait"]);
  assert.deepEqual(heard, ["compass:false", "wait:false"]);
  assert.equal(await features.gate("compass:read"), false);
  assert.equal(await features.gate("dispatch:run"), true);
  await assert.rejects(features.gate("compass:nothing"), /Unknown feature gate/);
  // A store that can't be read means on (invariant 7).
  const broken = new FeatureSwitches({ display: async () => { throw new Error("down"); }, agents: async () => { throw new Error("down"); }, install: async () => null, writeDisplay: async () => {}, writeAgents: async () => {} });
  assert.ok((await broken.states()).every(f => f.on === !OFF_FIRST.some(o => o.id === f.id)));
  // Back on restores: the field goes back to true and nothing else changed.
  await features.set("compass", true);
  assert.deepEqual(display, { enable_compass: true });
});

test("a switch over parts turns them all off, and a part turned off stays off when it comes back", async () => {
  let agents: Record<string, unknown> = {};
  const features = new FeatureSwitches({
    display: async () => ({}), agents: async () => agents, install: async () => "existing",
    writeDisplay: async () => {}, writeAgents: async (field, value) => { agents = { ...agents, [field]: value }; },
  });
  const parts = FEATURES.filter(f => f.part === "tasks");
  assert.ok(parts.length > 1);
  const gates = async () => Object.fromEntries(await Promise.all(parts.flatMap(f => f.gates).map(async g => [g.id, await features.gate(g.id)] as const)));
  const all = (on: boolean) => Object.fromEntries(parts.flatMap(f => f.gates).map(g => [g.id, on]));
  await features.set("task-nudges", false);
  const mine = await gates();
  assert.ok(parts.find(f => f.id === "task-nudges")!.gates.every(g => mine[g.id] === false));

  const heard = new Map<string, boolean>(); features.onSet((id, on) => heard.set(id, on));
  await features.set("tasks", false);
  assert.deepEqual(await gates(), all(false), "off stops every part's work");
  assert.deepEqual(parts.map(f => heard.get(f.id)), parts.map(() => false), "each part's own listener hears it");

  // On inside a switch that is off would read as done and change nothing.
  await assert.rejects(features.set("task-updates", true), /Keep tasks moving, which is off\. Turn on tasks first\./);
  assert.equal("enable_task_updates" in agents, false, "nothing was written");

  heard.clear(); await features.set("tasks", true);
  assert.deepEqual(await gates(), mine, "on brings back what was on, and the part turned off stays off");
  assert.equal(heard.get("task-nudges"), false); assert.equal(heard.get("task-updates"), true);
});

test("overlapping changes: a listener ends on what each switch really is", async () => {
  let agents: Record<string, unknown> = {}; let hold: Promise<void> | null = null;
  const features = new FeatureSwitches({
    display: async () => ({}), agents: async () => agents, install: async () => "existing",
    writeDisplay: async () => {}, writeAgents: async (field, value) => { if (field === "enable_task_links") await hold; agents = { ...agents, [field]: value }; },
  });
  const heard = new Map<string, boolean>(); features.onSet((id, on) => heard.set(id, on));
  // The part's write passes its check while the switch over it is on, then waits; that switch is turned off meanwhile.
  let release!: () => void; hold = new Promise(res => { release = res; });
  const part = features.set("task-links", true); const over = features.set("tasks", false);
  await new Promise(res => setImmediate(res)); release();
  await Promise.all([part, over]);
  assert.equal(await features.on("task-links"), false);
  assert.equal(heard.get("task-links"), false, "the listener agrees with the switch");
  // A refused change never holds up the next one.
  await assert.rejects(features.set("task-links", true), /which is off/);
  await features.set("tasks", true);
  assert.equal(heard.get("task-links"), true);
});

test("what a listener hears is the switch as it reads back, not what was asked", async () => {
  // The switch over it goes off (another host's change, by settings sync) while the part's own write is under way.
  let agents: Record<string, unknown> = {};
  const features = new FeatureSwitches({
    display: async () => ({}), agents: async () => agents, install: async () => "existing",
    writeDisplay: async () => {}, writeAgents: async (field, value) => { agents = { ...agents, [field]: value, enable_keep_tasks: false }; },
  });
  const heard = new Map<string, boolean>(); features.onSet((id, on) => heard.set(id, on));
  const states = await features.set("task-links", true);
  assert.equal(states.find(s => s.id === "task-links")!.on, false);
  assert.equal(heard.get("task-links"), false);
});

test("Keep tasks moving changed on another host: each part's listener hears it here, and saved parts stay as they were", async t => {
  const store = testStore(AgentSettingsStore, await tempDir(t, "features-sync-"));
  const features = new FeatureSwitches({
    display: async () => ({}), agents: async () => (await store.load()).file as unknown as Record<string, unknown>, install: async () => "existing",
    writeDisplay: async () => {}, writeAgents: async () => {},
  });
  await store.setTaskNudges(false);
  const parts = FEATURES.filter(f => f.part === "tasks").map(f => f.id);
  const heard = new Map<string, boolean>(); features.onSet((id, on) => heard.set(id, on));
  const adapter = agentsAdapter(store as never, () => features.reread("agents"));
  await adapter.write({ "agents.enable_keep_tasks": false });
  assert.deepEqual(parts.map(id => heard.get(id)), parts.map(() => false), "off reaches every part");
  assert.equal((await store.load()).file.enable_task_nudges, false);
  assert.equal("enable_task_links" in (await store.load()).file, false, "a part nobody set stays unset");
  heard.clear();
  await adapter.write({ "agents.enable_keep_tasks": undefined });
  assert.deepEqual(parts.map(id => heard.get(id)), parts.map(id => id !== "task-nudges"), "back on, less the part turned off");
  // The worker passes that to the real adapter, so its flags and scopes.json follow.
  const after = /agentsAdapter\(agentSettings as never, async \(\) => \{([\s\S]*?)\n {6}\}\)/.exec(await src("index.server.ts"))?.[1] ?? "";
  assert.match(after, /dispositionsDry = [\s\S]*updatesDry = [\s\S]*features\.reread\("agents"\)/, "the dry runs travel too, and are read before scopes.json is rewritten");
});

test("off takes the feature's tools from agents: never offered, refused on call; on gives them back", () => {
  assert.deepEqual(featureToolsOff({}), OFF_FIRST_TOOLS);
  const off = featuresOff({ enable_dispatch: false, enable_compass: false });
  for (const tool of ["dispatch", "dispatch_sources", "compass_find", "read_compass", "compass_note", "why_suggested"]) assert.ok(off.includes(tool), tool);
  // Regenerate stays with Compass off: it gates the reads, not the button (zero reads, no model call), and so does its old name.
  for (const tool of ["regenerate_day", "sweep_queue", "daily_message", "daily_brief"]) assert.ok(!off.includes(tool), tool);
  // Settings stay reachable while off, so the developer (or an agent asked to) can set it up before turning it on.
  for (const tool of ["compass", "set_compass", "dispatch_actions", "set_dispatch_actions", "dispatch_settings", "set_dispatch_settings", "dispatch_records", "dispatch_undo"]) assert.ok(!off.includes(tool), tool);
  assert.deepEqual(featuresOff({ enable_dispatch: true, enable_compass: true }), OFF_FIRST_TOOLS);
  assert.deepEqual(featuresOff({ enable_issues: true, enable_slack: true }), [], "turned on, a feature that starts off offers its tools");
  for (const f of FEATURES) for (const t of f.tools) assert.ok(actionTools.some(a => a[0] === t), `${t} is a real action`);
});

test("one RPC and one agent action for every switch: Settings, the usage page and set_feature", async () => {
  assert.deepEqual(PARITY["follow.set-feature"], { tools: ["set_feature"] });
  assert.deepEqual(PARITY["follow.features"], { tools: ["features"] });
  assert.equal(RPC_TOOLS.find(t => t.name === "set_feature")?.kind, "planned", "planned and confirmed like the others");
  // Every settings switch for a feature writes through follow.set-feature, never its old field directly.
  const jobs = await src("client/job-rows.tsx");
  assert.doesNotMatch(jobs, /display\.save\(\{ \.\.\.display\.values, \[field\]/, "the job rows' switches go through set-feature");
  assert.match(jobs, /features\.change\.mutate\(\{ id: field, on: v \}\)/);
  const agents = await src("client/agents-page.tsx");
  assert.match(agents, /write\(\{ id: "wait", on \}\)/);
  assert.match(agents, /write\(\{ id: "progress", on \}\)/);
  // Off is one row: Dispatch's other settings are neither drawn nor read.
  assert.match(await src("client/new-settings.tsx"), /<FeatureSwitch id="dispatch" [^>]*\}\} \/><\/RowsCard>\s*\{on && <>/);
  // Sources off is one row: nothing about them is drawn or read under it.
  const connections = await src("client/connections.tsx");
  assert.match(connections, /<FeatureSwitch id="compass" [^>]*\/>\s*\{on && settings && <>/);
  assert.match(connections, /useBriefSettings\(on\)\.data, sources = useSourcesView\(on\), compass = useCompassView\(on\)\.data/);
});

type Rec = Record<string, { id: string; state: string; nextTryAt: string | null; attempts: number }>;
function fakeDispatch(on: () => boolean) {
  const file: { actions: null; records: Rec; settings: object } = { actions: null, records: { d1: { id: "d1", state: "queued", nextTryAt: null, attempts: 1 } }, settings: {} };
  const kicked: string[] = [];
  const svc = new DispatchService({
    store: { read: async () => file, mutate: async (fn: (f: typeof file) => void) => { fn(file); return file; } } as never,
    featureGate: async () => on(),
    linear: { list: async () => { throw new Error("read Linear while off"); }, search: async () => { throw new Error("read Linear while off"); } } as never,
    projects: async () => [], learned: async () => ({}),
  } as never);
  (svc as unknown as { kick(id: string): void }).kick = id => { kicked.push(id); };
  return { svc, kicked };
}

test("Dispatch off: nothing starts, nothing is read, a queued dispatch waits; on again picks it up", async () => {
  let on = false;
  const { svc, kicked } = fakeDispatch(() => on);
  await assert.rejects(svc.sources(), /Dispatch is turned off/);
  await assert.rejects(svc.preview({ source: "ACME-1" }), /Dispatch is turned off/);
  await svc.retryDue();
  assert.deepEqual(kicked, [], "the queued dispatch waits");
  on = true;
  await svc.retryDue();
  assert.deepEqual(kicked, ["d1"], "on again: it goes");
  svc.stop();
});

test("Compass off: the worker's loop, inputs, notes and Nobody's-on-it rows all ask the switch", async () => {
  const server = await src("index.server.ts");
  // The Assistant's host alone runs the round (one-assistant-on-one-host, invariant 478); the switch is still asked.
  assert.match(server, /if \((?:oneHost\(\) && )?await gate\("compass:read"\)\) \{\n\s+if \(linearQueue\) round\.push\(linearQueue\.tick\(\)/, "the 15 s loop starts no read");
  // The day's message builds without sources; its chat read (and so its model call) asks the switch first.
  assert.match(server, /chat: async since => \{\n(.*\n)?\s+if \(!await gate\("compass:inputs"\)\) return null;/, "the daily message reads no chat");
  assert.match(server, /gate: async id => await gate\("compass:inputs"\) \? briefSources!\.gate\(id\) : \{ on: false \}/, "AI priority reads no input");
  assert.match(server, /if \(!await gate\("compass:show"\)\) return undefined;\n\s+const q = await linearQueue\?\.needs\(\)/, "no Nobody's-on-it row");
  assert.match(server, /check: !!check && await gate\("compass:read"\)/, "opening Settings asks mcpproxy nothing");
  // A saved priority's Compass reason isn't shown, on the home feed or the 15 s poll (renders: "… · Compass" stayed).
  assert.match(server, /items: await shownPriorities\(\)/);
  assert.match(server, /Promise\.all\(\[shownPriorities\(\), ranker!\.status\(\)/);
  assert.match(server, /x\.kind === "compass"\) \? \{ \.\.\.p, reason: ""/);
  // The brief pane's Since block and Settings → Connections's line follow the switch.
  assert.match(await src("client/overseer-panel.tsx"), /openQueue=\{compassOn \? deps\.openQueue : undefined\}/);
  assert.match(await src("client/settings.tsx"), /brief: !compassOn \? tr\("settings\.categories\.off"\)/);
  // The panel's Why it matters reads nothing while off.
  assert.match(await src("client/why-it-matters.tsx"), /enabled: on \}\);/);
});

test("the features' states carry what each does and what off stops, for Settings and the usage page", () => {
  const states = featureStates({ display: { enable_compass: false }, agents: { enable_wait: false }, install: "existing" });
  assert.equal(states.find(s => s.id === "compass")?.on, false);
  assert.equal(states.find(s => s.id === "wait")?.on, false);
  assert.equal(states.find(s => s.id === "dispatch")?.on, true);
  for (const s of states) { assert.ok(s.does.length > 20 && s.off.startsWith("Off"), s.id); assert.ok(s.off.length <= 240, `${s.id}'s off line fits a settings hint`); }
});

test("setup asks none of the big features; Done offers them, each opening its own Settings spot with its one switch (invariants 242, 435)", async () => {
  const setup = await src("client/onboarding.tsx");
  assert.doesNotMatch(setup, /SETUP_FEATURES|useFeature\("(dispatch|compass|overseer)"\)/, "no big-feature switch on a setup page");
  const more = setup.slice(setup.indexOf("function MoreToTurnOn"), setup.indexOf("function SidebarPicture"));
  for (const category of ["new", "agents", "brief"]) assert.match(more, new RegExp(`category: "${category}"`), `${category} is offered on Done`);
  assert.match(more, /onPress=\{onPress\}[\s\S]*open\(r\.category\)/, "each row opens its Settings category, where the one switch lives");
});


test("Dispatch off while a dispatch starts: its toast stops reading and goes (dispatch:toast)", async () => {
  const { followDispatch, FOLLOW_BEAT_MS } = await import("../client/dispatch-toast");
  const { toastsNow, dismissToast } = await import("../client/toast-store");
  display.publishDisplay(values({ enable_dispatch: true }));
  const rec = { id: "d-off-1", at: new Date().toISOString(), by: "developer", source: { kind: "linear", key: "ACME-301", title: "Trim the export header", url: null }, actionId: "pr", actionName: "Create PR", projectId: "web", projectName: "acme/web", workspace: "worktree", base: "main", branch: "acme-301", prNumber: null, title: "ACME-301 Trim the export header", agentLabel: "Claude", agent: null, promptHash: "h", prompt: null, state: "creating", step: "Creating the worktree from main", workspaceId: null, agentId: null, error: null, leftBehind: null, attempts: 0, nextTryAt: null, undoUntil: null } as never;
  let reads = 0;
  const stop = followDispatch(rec, { read: async () => { reads++; return { records: [rec] }; }, undo: async () => rec, retry: () => {} });
  try {
    assert.ok(toastsNow().some(t => /ACME-301/.test(t.message)), "the toast follows while Dispatch is on");
    await new Promise(r => setTimeout(r, FOLLOW_BEAT_MS + 200));
    assert.ok(reads >= 1, "on: the toast reads its record");
    display.publishDisplay(values({ enable_dispatch: false }));
    await new Promise(r => setTimeout(r, FOLLOW_BEAT_MS + 200));
    const after = reads;
    await new Promise(r => setTimeout(r, FOLLOW_BEAT_MS * 2 + 200));
    assert.equal(reads, after, "off: no more reads");
    assert.ok(!toastsNow().some(t => /ACME-301/.test(t.message)), "off: the toast is gone");
  } finally { stop(); for (const t of [...toastsNow()]) dismissToast(t.id); display.publishDisplay(values({})); }
});
