import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DISPLAY_KEYS, displayPreferences, rowOpenSteps } from "../shared/display";
import { bridgeInstructions, featuresOff, workspaceText } from "../shared/agent-text.mjs";
import { availableTools, attachableTools, nativeTools, type SessionFlags } from "../server/native-tools";
import { callableTools, toolList } from "../server/mcp.mjs";

// Invariant 193 (settings-turn-features-off-for-agents): a 2.6 feature an agent drives has a Display switch; off
// means the tool is never offered or callable and no words about it reach the agent, and nothing of it is drawn.
const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const names = (list: { 0: string }[]) => list.map(t => t[0]);
const flags = (over: Partial<SessionFlags> = {}): SessionFlags => ({ recovery: false, brief: true, root: true, overseer: false, ...over });
const text = (off: string[] = [], contributor = false) => workspaceText({ contributor, native: true, clientEntry: "/fixture/client.js", bridge: "/fixture/mcp.mjs", off });

test("the new switches default on, and a document saved before them parses on (invariant 7)", () => {
  const values = displayPreferences.schema.parse({});
  assert.equal(values.enable_cards, true);
  assert.equal(values.enable_chat_questions, true);
  assert.equal(values.enable_dock_beside_chat, true);
  for (const key of ["enable_cards", "enable_chat_questions", "enable_dock_beside_chat"]) assert.ok(DISPLAY_KEYS.includes(key), `set_display takes ${key}`);
});

test("only an explicit false turns a feature off for agents", () => {
  // Issue triage (invariant 1012) and the Slack line start off: their tools are off until their switch is true.
  const on = { enable_issues: true, enable_slack: true };
  assert.deepEqual([...featuresOff(null)].sort(), ["decide_issue", "slack_act", "slack_send", "slack_status", "triage_issues"]);
  assert.deepEqual(featuresOff(on), []);
  assert.deepEqual(featuresOff({ ...on, enable_cards: "no" }), []);
  assert.deepEqual(featuresOff({ ...on, enable_cards: false }), ["show_card"]);
  assert.deepEqual(featuresOff({ ...on, enable_chat_questions: false }), ["note_question"]);
  assert.deepEqual(featuresOff({ ...on, enable_cards: false, enable_chat_questions: false }).sort(), ["note_question", "show_card"]);
});

test("a tool that is off is never listed or callable, on the bridge or natively", () => {
  const off = ["show_card", "note_question"];
  for (const contributor of [false, true]) {
    assert.ok(names(toolList(false, contributor, true, false, true)).includes("show_card"), "on by default");
    assert.ok(names(toolList(false, contributor, true, false, true)).includes("note_question"));
    for (const name of off) {
      assert.ok(!names(toolList(false, contributor, true, false, true, off)).includes(name), `${name} not listed`);
      assert.ok(!names(callableTools(false, contributor, true, false, true, off)).includes(name), `${name} not callable`);
    }
  }
  assert.ok(!names(attachableTools(flags({ off }))).some(n => off.includes(n)), "not attached at session open");
  assert.ok(names(attachableTools(flags())).includes("show_card"));
  // Turned off mid-session: the attached tool refuses on its next call.
  assert.ok(!names(availableTools(flags(), { role: "main", inbox: true, off })).includes("show_card"));
});

test("a call of a tool turned off mid-session says it's off, not that tracking stopped", async () => {
  const tools = nativeTools(flags(), async () => ({ role: "main", inbox: true, off: ["show_card"] }), async () => ({}));
  const card = tools.find(t => t.name === "follow_show_card")!;
  const out = await card.execute({ title: "t", blocks: [] }, { agent: { id: "a1" } } as never) as { isError?: boolean; text: string };
  assert.equal(out.isError, true);
  assert.match(out.text, /turned off in Follow-up's settings/);
});

test("no words about a tool that is off reach the agent", () => {
  for (const contributor of [false, true]) {
    const on = text([], contributor);
    assert.match(on, /note_question/);
    const off = text(["show_card", "note_question"], contributor);
    assert.doesNotMatch(off, /show_card|note_question|Your questions/);
  }
  assert.match(text(), /show_card/);
  assert.doesNotMatch(text(["show_card"]), /show_card/);
  assert.match(text(["show_card"]), /note_question/, "one switch takes only its own words");
  const bridge = (off: string[]) => bridgeInstructions({ role: "main", brief: true, acting: true, overseeing: false, off });
  assert.match(bridge([]), /show_card/);
  assert.doesNotMatch(bridge(["show_card"]), /show_card/);
});

test("the worker, the hook and the bridge each pass the switches on", async () => {
  const server = await src("index.server.ts");
  assert.match(server, /enable_cards: values\.enable_cards, enable_chat_questions: values\.enable_chat_questions/, "brief.json carries them");
  assert.match(server, /off: agentText\.featuresOff\(await inboxSettings\(\)\) \}\);/, "the system prompt's workspace text");
  assert.match(server, /off: agentText\.featuresOff\(display\)/, "the per-call check");
  assert.match(await src("server/agent-hook.mjs"), /workspaceInstructions\(\{ contributor, workflow, clientEntry: lease\.clientEntry, off \}\)/);
  assert.match(await src("server/mcp.mjs"), /bridgeInstructions\(\{ role, brief, acting, overseeing, workflow, off \}\)/);
});

test("Show Follow-up beside the chat off opens the chat alone; unset docks", () => {
  const row = { agentId: "a1", workspaceId: "w1" };
  assert.deepEqual(rowOpenSteps(row, "chat", false, false, false), [{ kind: "agent", agentId: "a1" }]);
  assert.deepEqual(rowOpenSteps(row, "chat", false, false, undefined), [{ kind: "agent", agentId: "a1" }, { kind: "side", workspaceId: "w1" }]);
  assert.deepEqual(rowOpenSteps(row, "chat", false, false, true), [{ kind: "agent", agentId: "a1" }, { kind: "side", workspaceId: "w1" }]);
  assert.deepEqual(rowOpenSteps(row, "view", false, false, false), [{ kind: "workspace", workspaceId: "w1" }, { kind: "view", workspaceId: "w1" }], "the tab is untouched");
});

test("every chat open passes the dock switch", async () => {
  for (const file of ["client/home.tsx", "client/sidebar-view.tsx", "client/open-steps.ts"]) {
    const code = await src(file);
    const calls = code.match(/rowOpenSteps\([^;]*\)/g) ?? [];
    assert.ok(calls.length, `${file} opens rows`);
    for (const call of calls) assert.match(call, /dockBesideChat\(\)/, `${file}: ${call}`);
  }
});

test("cards off draws no card and no link to one", async () => {
  for (const [file, fn] of [["client/shown-cards.tsx", "useShownCards"], ["client/card-link.tsx", "CardLinkRow"], ["client/spec-card-chip.tsx", "SpecCardChip"]] as const) {
    const shown = await src(file);
    const body = shown.slice(shown.indexOf(`export function ${fn}`)).split("\nexport ")[0];
    assert.match(body, /useCardsOn\(\)/, `${fn} asks the switch`);
  }
  assert.match(await src("client/linked.tsx"), /useCardsOn\(\) && !!w\.shownCards/);
});

test("opening pull requests beside the view is the developer's to turn on: unset is off, and it follows them to every host", async () => {
  const { prBesideOn } = await import("../shared/display");
  const { SETTING_SCOPE } = await import("../shared/settings-sync");
  assert.equal(prBesideOn({}), false); assert.equal(prBesideOn({ enable_pr_beside: false }), false); assert.equal(prBesideOn({ enable_pr_beside: true }), true);
  assert.equal("enable_pr_beside" in displayPreferences.schema.parse({}), false, "no save writes a choice nobody made");
  assert.ok(DISPLAY_KEYS.includes("enable_pr_beside"), "set_display takes it");
  assert.equal(SETTING_SCOPE.display.enable_pr_beside, "yours");
});

test("the switches are in Settings with plain labels", async () => {
  const display = await src("client/display.tsx");
  assert.match(display, /label=\{tr\("settings\.display\.openPullRequestsBesideTheView"\)\}[^\n]*enable_pr_beside/);
  assert.match(display, /label=\{tr\("settings\.display\.showFollowUpBesideTheChat"\)\}[^\n]*enable_dock_beside_chat/);
  assert.match(display, /label=\{tr\("settings\.display\.screenshotsAndReportsFromAgents"\)\}[^\n]*enable_cards/);
  assert.match(display, /label=\{tr\("settings\.display\.questionsYouAskInChat"\)\}[^\n]*enable_chat_questions/);
  // 2.7: grouped by what they touch, in Chats & display's In your chats beside the pill and Cards in chats. 2.9: the
  // nudge moved to Agents → With your agents, beside the other things Follow-up does with agents.
  const chats = display.slice(display.indexOf('title={tr("settings.display.inYourChats")}'), display.indexOf('title={tr("settings.display.whereItShows")}'));
  for (const key of ["pillAboveTheMessageBox", "cardsInChats", "screenshotsAndReportsFromAgents", "questionsYouAskInChat"]) assert.ok(chats.includes(`label={tr("settings.display.${key}")}`), key);
  const agents = display.slice(display.indexOf("export function AgentDisplaySwitches"));
  assert.match(agents, /label=\{tr\("settings\.agents\.askAgentsToSayWhatTheyNeed"\)\}/);
  assert.doesNotMatch(await src("client/settings.tsx"), /AgentFeatureRows/, "no second copy under Agents → Questions");
});

test("a gate that throws answers its feature's default: the Slack line stays off (fail closed, invariant 1110)", async () => {
  const { FeatureSwitches } = await import("../server/features");
  const failing = () => Promise.reject(new Error("store unreadable"));
  const switches = new FeatureSwitches({ display: failing, agents: failing, install: failing, writeDisplay: async () => {}, writeAgents: async () => {} });
  // Unreadable stores: each feature's default (invariant 7), so off-by-default ones are off.
  assert.equal(await switches.gateOrDefault("slack:run"), false);
  assert.equal(await switches.gateOrDefault("issues:read"), false);
  assert.equal(await switches.gateOrDefault("prs:read"), true);
  // A throw past the store read (gate itself failing): still the default, never "on".
  switches.gate = () => Promise.reject(new Error("gate failed"));
  assert.equal(await switches.gateOrDefault("slack:run"), false);
  assert.equal(await switches.gateOrDefault("prs:read"), true);
  // An unregistered gate is off: an unknown prefix, and an unknown id under a registered feature's prefix (whose
  // default would otherwise answer, e.g. a typo of a PRs gate reading as on).
  const plain = new FeatureSwitches({ display: async () => ({}), agents: async () => ({}), install: async () => null, writeDisplay: async () => {}, writeAgents: async () => {} });
  assert.equal(await plain.gateOrDefault("nope:x"), false);
  assert.equal(await plain.gateOrDefault("prs:bogus"), false);
  assert.equal(await switches.gateOrDefault("prs:bogus"), false);
  // The worker's gate is this one, not a catch that turns a failure on.
  const worker = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(worker, /const gate = \(id: string\) => features\.gateOrDefault\(id\);/);
  assert.doesNotMatch(worker, /features\.gate\(id\)\.catch\(\(\) => true\)/);
});
