// --only connect-card: the one card that connects the developer's tools (docs/morning-brief.md#setup-by-conversation), in
// the Assistant's chat and in Settings → Connections, desktop and phone. Every state comes from the real worker: a stand-in
// Claude Code (`connectorsClaude`) lists what `claude-world.json` says is connected on claude.ai and answers the reads,
// so Connect is pressed and the row turns green by itself, as it does for a person. No model runs; all names are invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;

export default {
  names: ["connect-card"],
  paseo: 16,
  review: true,
  traits: ["fixture-owners", "seed-audit-billing-email", "overseer-provider", "claude-connectors"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => connectCardShots({ shoot, call, home }),
};

/** The stand-in's own script: `mcp list`, `auth status`, and the two reader turns, all from `world` (a JSON file). */
export const connectorsClaude = world => `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const world = (() => { try { return JSON.parse(fs.readFileSync(${JSON.stringify(world)}, "utf8")); } catch { return {}; } })();
const servers = world.servers || {};
if (argv[0] === "--version" || argv[0] === "-v") { console.log("2.1.354 (Claude Code)"); process.exit(0); }
if (argv[0] === "auth") { console.log(JSON.stringify(world.apiKey ? { loggedIn: true, authMethod: "api_key" } : { loggedIn: true, authMethod: "claude.ai" })); process.exit(0); }
if (argv[0] === "mcp" && argv[1] === "list") { for (const [name, s] of Object.entries(servers)) console.log(name + ": https://mcp.acme.example/" + s.kind + " - " + (s.signedOut ? "! Needs authentication" : "✔ Connected")); if (!Object.keys(servers).length) console.log("No MCP servers configured."); process.exit(0); }
if (!argv.includes("-p") && !argv.includes("--print")) process.exit(1);
const TOOLS = {
  linear: [["list_issues", ["assignee", "state", "orderBy", "limit", "cursor", "query"]], ["get_issue", ["id"]]],
  slack: [["search_public_and_private", ["query", "channel_types", "limit"]], ["search_channels", ["query"]]],
  calendar: [["list_events", ["timeMin", "timeMax", "timeZone"]]],
  notion: [["fetch", ["id"], "Read a page"], ["search", ["query"], "Search pages"]],
  database: [],
};
const COUNT = { linear: 23, slack: 6, calendar: 4, notion: 9, database: 0 };
const prefix = s => "mcp__" + s.replace(/[^A-Za-z0-9_-]/g, "_") + "__";
const send = (o, after = 0) => setTimeout(() => process.stdout.write(JSON.stringify(o) + "\\n"), after);
// A read: the CLI makes the call itself on its control channel (server/cli-reads.ts), so no model runs.
const read = r => {
  const s = Object.entries(servers).find(([name]) => r.tool.startsWith(prefix(name)))?.[1];
  if (!s || s.fails) return { content: [{ type: "text", text: s ? s.fails : "No such tool" }], isError: true };
  const items = Array.from({ length: COUNT[s.kind] }, (_, i) => ({ id: "ACME-" + (i + 1), title: "Example item " + (i + 1), url: "https://tracker.acme.example/ACME-" + (i + 1), status: "Todo", statusType: "unstarted", start: { dateTime: "2026-03-04T1" + i % 10 + ":00:00Z" } }));
  return { content: [{ type: "text", text: JSON.stringify({ [{ linear: "issues", slack: "messages", calendar: "events" }[s.kind] || "items"]: items, hasNextPage: false }) }] };
};
let turn = "";
require("node:readline").createInterface({ input: process.stdin }).on("line", l => {
  const m = (() => { try { return JSON.parse(l); } catch { return {}; } })();
  if (m.type !== "control_request") { turn += l + "\\n"; return; }
  const response = m.request.subtype === "initialize" ? { capabilities: ["mcp_call_result_not_for_model_v1"] } : m.request.subtype === "mcp_call" ? read(m.request) : {};
  send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } }, m.request.subtype === "mcp_call" ? world.slowMs : 0);
}).on("close", () => {
  // A server's tools are listed by a turn.
  if (!/Tool name prefixes/.test(turn)) return;
  const loaded = []; const tools = [];
  for (const [server, s] of Object.entries(servers)) if (turn.includes(prefix(server))) for (const [name, inputs, description] of TOOLS[s.kind]) {
    loaded.push(prefix(server) + name);
    tools.push({ name: prefix(server) + name, description: description || name.replace(/_/g, " "), inputs: inputs.map(i => ({ name: i, type: i === "limit" ? "integer" : "string", required: false })) });
  }
  send({ type: "assistant", message: { content: [{ type: "tool_use", id: "t0", name: "ToolSearch", input: {} }] } });
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t0", content: [] }] }, tool_use_result: { matches: loaded } });
  send({ type: "result", subtype: "success", result: JSON.stringify({ tools }), total_cost_usd: 0.001, usage: { input_tokens: 10, output_tokens: 10 } });
});
`;

const ONLY = /What you connect there works only for your Claude agents\./;

async function connectCardShots({ shoot, call, home }) {
  const { DESKTOP, PHONE, clockFile, openHome, openSettingsAt, scrollsSideways, setDaemonClock, until } = kit;
  // The card looks again after 10 s (30 s when it is opened again), so here the daemon's clock runs, and waiting for a
  // state steps it on.
  const step = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms, 1); };
  await step(0);
  const visible = l => l.filter({ visible: true }).first();
  const world = (servers, more = {}) => fs.writeFile(join(home, "claude-world.json"), JSON.stringify({ servers, ...more }));
  const LINEAR = { "claude.ai Linear": { kind: "linear" } }, SLACK = { "claude.ai Slack": { kind: "slack" } }, CAL = { "claude.ai Google Calendar": { kind: "calendar" } }, NOTION = { "claude.ai Notion": { kind: "notion" } }, DB = { "acme-database": { kind: "database" } };
  const read = async () => { const v = await call("follow.connect-tools", { look: true }); if (!v.looking && !v.rows.some(r => r.state === "testing")) await step(31_000); return v; };
  const state = async () => Object.fromEntries((await read()).rows.map(r => [r.id, r.state]));
  const settle = (what, ok) => until(what, async () => ok(await state()), { tries: 40, every: 1_500 });

  // The Assistant's setup turn: the scan, whose card is live. It is played by the fixture provider.
  const started = await call("follow.overseer-start", {});
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8").catch(() => "{}"));
  const say = text => ({ item: { type: "assistant_message", text } });
  const scan = { item: { type: "tool_call", callId: "scan-1", name: "mcp__paseo__follow_sources_scan", status: "completed", error: null, detail: { type: "unknown", input: {}, output: JSON.stringify({ found: [], github: null }) } } };
  scripts["Set up my sources."] = [say("Here's what I can use so far. Connect the rest here and I'll carry on by myself."), scan];
  scripts[`agent:${started.agentId}`] = [say("Got it.")];
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));
  await world({});
  await call("follow.source-setup-start", {});
  await until("setup is running", async () => (await call("follow.source-setup-state", {})).active, { tries: 60, every: 250 });

  const card = page => page.getByTestId("follow-up-connect-tools");
  const places = {
    chat: async (page, vp) => {
      await openHome(page);
      if (vp === PHONE) { await page.setViewportSize(PHONE); await visible(page.getByRole("button", { name: /^Assistant\. / })).click(); }
      await visible(page.getByTestId("follow-up-overseer-panel").getByTestId("follow-up-connect-tools")).waitFor({ timeout: 60_000 });
    },
    settings: async (page, vp) => { await openSettingsAt(page, "brief", vp); await visible(card(page)).waitFor({ timeout: 60_000 }); const slack = card(page).getByTestId("slack-set-up").filter({ visible: true }); if (await slack.count()) await slack.first().click(); },
  };
  /** One state in both places on both sizes; `check` runs on the open card, `act` once before the first shot. */
  const shots = async (name, check, where = Object.keys(places), opts) => {
    for (const place of where) for (const [device, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) await shoot(`connect-card-${name}-${place}-${device}`, vp, "dark", async page => {
      await places[place](page, vp);
      const c = visible(card(page));
      await check(c, page);
      await c.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
      if (await scrollsSideways(page)) throw new Error(`${name}: scrolls sideways`);
      const words = await c.innerText();
      if (/localhost|I signed in|acme-database|mcpproxy/i.test(words)) throw new Error(`${name}: ${words}`);
      if ((words.match(new RegExp(ONLY, "g")) ?? []).length > 1) throw new Error(`${name}: says the Claude line more than once`);
      const b = await c.boundingBox(); console.log(`BOX connect-card-${name}-${place}-${device} ${[b.x, b.y, b.width, b.height].map(Math.round).join(",")}`);
    }, opts);
  };
  const button = (c, name) => c.getByRole("button", { name, exact: true });

  // Nothing connected (a database is there, and is no source, so it isn't listed).
  await world(DB); await settle("the first look", s => s.linear === "off");
  await shots("nothing", async c => { await button(c, "Connect: Slack").waitFor(); await c.getByText(ONLY).waitFor(); });

  // No claude.ai account: no Connect that couldn't work. Before anything is connected, so nothing in the chat says otherwise.
  const way = want => until(`the way is ${want}`, async () => (await read()).way === want, { tries: 100, every: 1_500 });
  await world(DB, { apiKey: true }); await way("none");
  await shots("no-claude", async c => { if (await c.getByRole("button", { name: /^Connect: / }).count()) throw new Error("no-claude: a button shows"); });
  await world(DB); await way("claude");

  // Connect pressed on the card itself, in Settings: the page it opens is claude.ai's, and the row waits.
  let opened = null;
  await shoot("connect-card-pressed-settings-desktop", DESKTOP, "dark", async page => {
    await page.context().route("https://claude.ai/**", r => { opened = r.request().url(); return r.fulfill({ status: 200, contentType: "text/html", body: "<title>claude.ai</title>" }); });
    await call("follow.connect-tool", { service: "linear", cancel: true });
    await places.settings(page, DESKTOP);
    await button(visible(card(page)), "Connect: Linear").click();
    await visible(card(page)).getByText(/turns green by itself/).waitFor();
    await until("claude.ai's connectors page opens", async () => opened !== null, { tries: 40, every: 250 });
    if (opened !== "https://claude.ai/settings/connectors") throw new Error(`Connect opened ${opened}`);
    // Connected over there: nothing is pressed here, and the row turns green.
    await world({ ...DB, ...LINEAR });
    await button(page, "Hide Linear's settings").or(button(page, "Show Linear's settings")).filter({ visible: true }).first().waitFor({ timeout: 90_000 }); // its row under Connected
  }, { noWide: true }); // Linear is connected after it, for good
  // A run of only some shots skips the press above.
  await world({ ...DB, ...LINEAR });
  await settle("Linear is there", s => s.linear === "on" || s.linear === "found");
  if ((await state()).linear === "found") await call("follow.connect-tool", { service: "linear" });
  await settle("Linear is on", s => s.linear === "on");
  await shots("one", async (c, page) => {
    await c.getByText("Read 23 issues", { exact: true }).waitFor();
    if (await page.getByTestId("follow-up-overseer-panel").filter({ visible: true }).count()) await visible(page.getByText("Linear connected, read 23 issues", { exact: true })).waitFor();
    if (await page.getByText(/Go on with setup/).filter({ visible: true }).count()) throw new Error("one: the note to the Assistant reads as typed");
  }, ["chat"]);
  // The same line in Paseo's own chat.
  await shoot("connect-card-one-paseo-desktop", DESKTOP, "dark", async page => {
    await places.chat(page, DESKTOP);
    await visible(page.getByRole("button", { name: /^Open full/ })).click();
    const line = visible(page.getByText("Linear connected, read 23 issues", { exact: true })); await line.waitFor();
    if (await page.getByText(/Go on with setup/).filter({ visible: true }).count()) throw new Error("Paseo's chat: the note reads as typed");
    const b = await line.boundingBox(); console.log(`BOX connect-card-one-paseo-desktop ${[b.x - 20, b.y - 6, b.width + 24, b.height + 12].map(Math.round).join(",")}`);
  });

  await call("follow.connect-tool", { service: "slack" });
  await shots("waiting", async c => { await button(c, "Stop waiting for Slack").waitFor(); });
  await call("follow.connect-tool", { service: "slack", cancel: true });

  // Connected already, never used: Use it.
  await world({ ...DB, ...LINEAR, ...SLACK }); await settle("Slack is found", s => s.slack === "found");
  await shots("found", async c => { await button(c, "Use it: Slack").waitFor(); });

  // The test read fails: why, and Try again.
  const slack = "claude.ai Slack";
  await world({ ...DB, ...LINEAR, [slack]: { kind: "slack", fails: "this workspace's admin hasn't approved Claude yet" } });
  await call("follow.connect-tool", { service: "slack" }); await settle("Slack's read failed", s => s.slack === "failed");
  await shots("failed", async c => { await button(c, "Try again: Slack").waitFor(); });

  // Being read once: held long enough to see, and pressed again for each shot, as a read ends at its own limit.
  await world({ ...DB, ...LINEAR, ...SLACK }, { slowMs: 90_000 });
  const press = () => call("follow.connect-tool", { service: "slack" });
  await shots("testing", async c => { await c.getByText("Reading it once to check", { exact: true }).waitFor(); }, ["chat"], { setup: press });
  await world({ ...DB, ...LINEAR, ...SLACK }); await press(); await until("Slack is on", async () => (await state()).slack === "on", { tries: 130, every: 1_500 });

  // Something else: another source gets its own row.
  await call("follow.connect-tool", { service: "other" });
  await world({ ...DB, ...LINEAR, ...SLACK, ...NOTION }); await settle("Notion is on", s => s["claude.ai Notion"] === "on");
  await shots("something-else", async c => { await c.getByText("Notion", { exact: true }).waitFor(); }, ["chat"]);

  await world({ ...DB, ...LINEAR, ...SLACK, ...NOTION, ...CAL }); await settle("the calendar is found", s => s.calendar === "found");
  await call("follow.connect-tool", { service: "calendar" }); await settle("the calendar is on", s => s.calendar === "on");
  await shots("all", async c => { await c.getByText("Linear, Slack and your calendar are connected", { exact: true }).waitFor(); }, ["chat"]);
  // Settings then offers none of the three, and another one under Another source.
  await shots("another", async (c, page) => { if (await button(c, "Connect: Linear").count()) throw new Error("another: Linear is offered again"); await button(c, "Show Another source's settings").click(); await button(c, "Connect: Something else").waitFor(); }, ["settings"]);
}
