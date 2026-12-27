// works-well-with-is-optional: setup's last step and Settings → General recommend Navigator, Smart Session and MCP Proxy, one card
// per plugin that isn't installed, each installed through Paseo's own plugin install; an agent lists them and asks to
// install one through a plan whose confirm only files an Approve/Decline for the developer. Fixtures are invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { UNKNOWN_RETRIES, WORKS_WELL, setupSteps, stepOn, worksWellCards, worksWellLine, worksWellPolls, worksWellState, worksWellStepShown, type WorksWellView } from "../shared/works-well";
import { ONBOARDING_STEPS } from "../shared/onboarding";
import { WorksWell } from "../server/works-well";
import { LIST_URL, ListedPlugin, NO_MS, RETRY_MS } from "../server/listed-plugin";
import { AgentActions } from "../server/agent-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { OUTSIDE_CODE, outsideCode } from "../shared/approvals";
import { until } from "./support/until";

const NOW = Date.parse("2026-03-02T10:00:00Z");
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** Every recommended plugin, as rows of Paseo's list. */
const ALL = WORKS_WELL.map(p => ({ id: p.id }));
const base = { installing: new Set<string>(), errors: {}, canInstall: true, now: NOW, builds: () => true };
/** A listed version that is known to install. */
const listed = { builds: async () => true, peek: () => true, busy: () => false };
const stateOf = (view: WorksWellView, id: string) => view.plugins.find(p => p.id === id)!.state;

test("works-well: the command installs the source Install sends, and the approval row says where it comes from", () => {
  // Paseo's plugin install takes npm:<pkg> and a plugin in its own list (plugins.paseo.sh/<owner>/<name>); plugin ls prints both so.
  for (const p of WORKS_WELL) assert.equal(p.command, `paseo plugin install ${p.source}`, p.name);
  for (const p of WORKS_WELL) assert.equal(p.from, p.source.startsWith("npm:") ? `${p.source.slice(4)} from npm` : `${p.source.replace("plugins.paseo.sh/", "")} from Paseo's plugin list`, p.name);
});

test("works-well: the three plugins, by their real ids and sources", () => {
  assert.deepEqual(WORKS_WELL.map(p => [p.id, p.name, p.source]), [["paseo-switcher", "Navigator", "npm:paseo-switcher"], ["smart-session", "Smart Session", "npm:paseo-smart-session"], ["paseo-mcp-proxy", "MCP Proxy", "plugins.paseo.sh/lerenn/mcp-proxy"]]);
  assert.deepEqual(WORKS_WELL.map(p => p.by ?? null), [null, null, "lerenn"], "someone else's plugin says whose it is");
});

test("works-well: a Paseo too old for a plugin isn't offered it; an unknown version is", () => {
  const ids = (paseo: string | null) => worksWellState({ ...base, rows: [], paseo }).plugins.map(p => p.id);
  assert.deepEqual(ids("0.16.9"), ["paseo-switcher", "smart-session"]);
  for (const v of ["0.17.0", "0.22.3", "1.0.0", "", null]) assert.ok(ids(v).includes("paseo-mcp-proxy"), String(v));
  const old = worksWellState({ ...base, rows: [{ id: "paseo-switcher" }, { id: "smart-session" }], paseo: "0.15.4" });
  assert.equal(worksWellStepShown(old), false, "nothing left to offer there: no step");
});

test("works-well service: reads Paseo's version once, and a failed read hides nothing", async () => {
  let asked = 0;
  const old = new WorksWell({ listed, listPlugins: async () => [], install: async () => undefined, paseo: async () => { asked += 1; return "0.15.4"; } });
  assert.equal((await old.view(true)).plugins.length, 2);
  await old.view(true);
  assert.equal(asked, 1);
  const away = new WorksWell({ listed, listPlugins: async () => [], install: async () => undefined, paseo: async () => { throw new Error("daemon away"); } });
  assert.equal((await away.view(true)).plugins.length, 3);
});

test("works-well: each detected state; an unreadable list is unknown, never absent", () => {
  const none = worksWellState({ ...base, rows: [{ id: "follow-up" }] });
  assert.deepEqual(none.plugins.map(p => p.state), ["absent", "absent", "absent"]);
  assert.match(none.plugins[0].line, /Back and forward/);
  assert.match(none.plugins[1].line, /Session Guard/);
  const one = worksWellState({ ...base, rows: [{ id: "follow-up" }, { id: "paseo-switcher", enabled: false }] });
  assert.equal(stateOf(one, "paseo-switcher"), "installed", "installed but off is still installed (Paseo's plugin settings turn it on)");
  assert.equal(stateOf(one, "smart-session"), "absent");
  assert.equal(stateOf(worksWellState({ ...base, rows: [], installing: new Set(["smart-session"]) }), "smart-session"), "installing");
  assert.deepEqual(worksWellState({ ...base, rows: null }).plugins.map(p => p.state), ["unknown", "unknown", "unknown"]);
  const failed = worksWellState({ ...base, rows: [], errors: { "smart-session": "npm said no" } });
  assert.deepEqual(worksWellLine(failed.plugins[1]), { tone: "warning", text: "The install didn't finish: npm said no" });
  assert.deepEqual(worksWellLine(one.plugins[0]), { tone: "success", text: "Installed" });
  assert.equal(worksWellLine(none.plugins[0]), null, "every card shown is not installed: no 'Not installed' line");
});

test("works-well: a card per plugin not installed; one already installed never shows, one installed here reads Installed", () => {
  const one = worksWellState({ ...base, rows: [{ id: "paseo-switcher" }] });
  assert.deepEqual(worksWellCards(one).map(p => p.id), ["smart-session", "paseo-mcp-proxy"]);
  const all = worksWellState({ ...base, rows: ALL });
  assert.deepEqual(worksWellCards(all), []);
  assert.deepEqual(worksWellCards(all, new Set(["smart-session"])).map(p => p.id), ["smart-session"], "the click's result stays until the page closes");
  assert.deepEqual(worksWellCards(undefined), [], "nothing before the first read");
});

test("works-well: setup's last step shows until all are installed; a saved step whose page left resumes before it", () => {
  assert.equal(ONBOARDING_STEPS.at(-1), "works");
  assert.equal(worksWellStepShown(undefined), true, "not read yet: the step stays (its cards show their loading shape)");
  assert.equal(worksWellStepShown(worksWellState({ ...base, rows: null })), true);
  const all = worksWellState({ ...base, rows: ALL });
  assert.equal(worksWellStepShown(all), false);
  assert.deepEqual(setupSteps(all), ["intro", "connect", "choose", "sidebar", "send"]);
  assert.deepEqual(setupSteps(undefined), ONBOARDING_STEPS);
  assert.equal(stepOn(setupSteps(all), "works"), "send");
  assert.equal(stepOn(setupSteps(undefined), "works"), "works");
});

test("works-well: installing the last missing plugin on the step keeps the step (its Installed result stays)", () => {
  const all = worksWellState({ ...base, rows: ALL });
  assert.equal(stepOn(setupSteps(all, true), "works"), "works", "the page that installed it stays until the developer leaves");
  assert.equal(stepOn(setupSteps(all), "works"), "send", "all installed before setup opened: no step");
});

test("works-well: the list polls while an install runs, and briefly while the plugin list is unknown", () => {
  const unknown = worksWellState({ ...base, rows: null });
  assert.equal(worksWellPolls(unknown, 1), true, "a slow first read: the next read fills it in");
  assert.equal(worksWellPolls(unknown, UNKNOWN_RETRIES), false, "bounded: never an idle poll");
  assert.equal(worksWellPolls(worksWellState({ ...base, rows: [], installing: new Set(["smart-session"]) }), 99), true);
  assert.equal(worksWellPolls(worksWellState({ ...base, rows: [] }), 0), false, "the idle view never polls");
  assert.equal(worksWellPolls(undefined, 0), false);
});

function service(rows: { id: string }[] | null = [{ id: "follow-up" }]) {
  const calls: string[] = [];
  let list = rows;
  // Set: Paseo's install holds until the test releases it (an event, never a fixed wait).
  let gate: Promise<void> | null = null;
  const ww = new WorksWell({
    listed,
    listPlugins: async fresh => { calls.push(fresh ? "list:fresh" : "list"); if (!list) throw new Error("daemon away"); return list; },
    install: async source => { calls.push(`install:${source}`); await gate; list = [...(list ?? []), { id: WORKS_WELL.find(p => p.source === source)!.id }]; },
  });
  const hold = () => { let release!: () => void; gate = new Promise<void>(r => { release = r; }); return release; };
  return { ww, calls, hold, setRows: (r: { id: string }[] | null) => { list = r; } };
}

test("works-well service: Install goes through Paseo's plugin install with the plugin's npm source, answers at once, reads back", async () => {
  const { ww, calls, hold } = service();
  const release = hold();
  const first = await ww.install("smart-session");
  assert.equal(stateOf(first, "smart-session"), "installing");
  release();
  await ww.settled();
  assert.ok(calls.includes("install:npm:paseo-smart-session"));
  const after = await ww.view();
  assert.equal(stateOf(after, "smart-session"), "installed");
  assert.ok(calls.includes("list:fresh"), "the read after an install goes to Paseo, not the cache");
});

test("works-well service: installs only an absent, recommended plugin", async () => {
  const { ww, calls } = service([{ id: "paseo-switcher" }]);
  assert.equal(stateOf(await ww.install("paseo-switcher"), "paseo-switcher"), "installed");
  await assert.rejects(() => ww.install("acme-unknown"), /isn't one Follow-up recommends/);
  assert.deepEqual(calls.filter(c => c.startsWith("install")), []);
  const away = service(null);
  await assert.rejects(() => away.ww.install("smart-session"), /couldn't read Paseo's plugin list/, "an unreadable list installs nothing and fails, so an Approve stays retryable");
  assert.deepEqual(away.calls.filter(c => c.startsWith("install")), []);
});

test("works-well service: no installer means the command, never a throw on read", async () => {
  const ww = new WorksWell({ listed, listPlugins: async () => [], install: null });
  assert.equal((await ww.view()).canInstall, false);
  await assert.rejects(() => ww.install("smart-session"), /paseo plugin install npm:paseo-smart-session/);
});

const AGENT = "agent-acme-1";
test("agent parity: recommended_plugins reads the list; install_recommended's confirm only asks the developer", async () => {
  assert.deepEqual(RPC_TOOLS.filter(t => t.name === "recommended_plugins" || t.name === "install_recommended").map(t => [t.name, t.rpc, t.kind]),
    [["recommended_plugins", "follow.works-well", "read"], ["install_recommended", "follow.install-recommended", "planned"]]);
  assert.ok("follow.install-recommended" in OUTSIDE_CODE, "invariant 310: it installs outside code");
  assert.deepEqual(outsideCode("follow.install-recommended", { pluginId: "smart-session" }), { what: "Install and start Smart Session", from: "paseo-smart-session from npm" });
  assert.deepEqual(outsideCode("follow.install-recommended", { pluginId: "paseo-mcp-proxy" }), { what: "Install and start MCP Proxy", from: "lerenn/mcp-proxy from Paseo's plugin list" });

  const { ww, calls } = service();
  const handlers = new Map<string, (i: any) => unknown>([
    ["follow.works-well", () => ww.view(true)],
    ["follow.install-recommended", (i: { pluginId: string }) => ww.install(i.pluginId)],
  ]);
  const requests: unknown[] = [];
  const actions = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined },
    rpc: { validate: async (_m: string, i: unknown) => i, call: async (m: string, i: unknown) => handlers.get(m)!(i) },
    approvals: { request: (r: unknown) => { requests.push(r); return { id: "req-1", what: "x", from: "y" }; } },
    agentTitle: async () => "Setup helper",
  } as never);
  const listed = await actions.run(AGENT, "recommended_plugins" as never, {}) as WorksWellView;
  assert.deepEqual(listed.plugins.map(p => p.state), ["absent", "absent", "absent"]);
  const plan = await actions.run(AGENT, "install_recommended" as never, { pluginId: "paseo-switcher" }) as { planId: string; needsApproval?: string };
  assert.match(String(plan.needsApproval), /paseo-switcher from npm/);
  await actions.run(AGENT, "install_recommended" as never, { pluginId: "paseo-switcher", confirm: true, planId: plan.planId });
  await until(() => requests.length > 0, "the request for the developer");
  assert.deepEqual(calls.filter(c => c.startsWith("install")), [], "the agent's confirm installs nothing");
});

test("works-well: a card in setup, a row in Settings → Connections; nothing on Home; tool tuples in the bridge", () => {
  const card = read("client/works-well.tsx");
  assert.match(card, /export function WorksWellList\(/);
  assert.match(read("client/onboarding.tsx"), /<WorksWellList theme=\{theme\} compact=\{compact\}/);
  assert.match(read("client/connections.tsx"), /<WorksWellRows \{\.\.\.look\} \/>/);
  for (const home of ["client/home.tsx", "client/needs-you.tsx", "client/brief.tsx"]) assert.doesNotMatch(read(home), /works-well|WorksWell/, `${home}: never a nag`);
  const mcp = read("server/mcp.mjs");
  assert.match(mcp, /\["recommended_plugins", /);
  assert.match(mcp, /\["install_recommended", "[^"]*" \+ ask \+ approve/);
});

test("works-well: the command shows only where one-click install is unavailable; the optional line is said once, in the intro", () => {
  const card = read("client/works-well.tsx");
  for (const [i, half] of card.split(/canInstall$|canInstall\n|canInstall \? /m).slice(1).filter(x => x.includes("InstallCommand")).entries()) {
    const [withInstall, withoutInstall] = half.split(/\n\s*: </);
    assert.doesNotMatch(withInstall!, /info\.command/, `no command beside a working Install (${i})`);
    assert.match(withoutInstall!, /info\.command/);
  }
  const setup = read("client/onboarding.tsx");
  assert.doesNotMatch(setup, /worksWell\.skipLine/, "the footer doesn't repeat the intro");
  assert.match(read("shared/text/onboarding.ts"), /lead: \["Optional: [^"]*Follow-up works the same without them\./);
});

type Rows = { id: string }[] | null;
function deferred<T>() { let resolve!: (v: T) => void; const p = new Promise<T>(r => { resolve = r; }); return { p, resolve }; }

test("works-well service: a read that started before an install finished never hides the install", async () => {
  const pending: { fresh: boolean; d: ReturnType<typeof deferred<Rows>> }[] = [];
  const done = deferred<void>();
  const ww = new WorksWell({ listed, listPlugins: fresh => { const d = deferred<Rows>(); pending.push({ fresh: !!fresh, d }); return d.p; }, install: () => done.p });
  const start = ww.install("smart-session");
  await until(() => pending.length === 1);
  pending[0].d.resolve([]);
  await start;
  const poll = ww.view(true);
  await until(() => pending.length === 2);
  done.resolve();
  await ww.settled();
  pending[1].d.resolve([]);
  await until(() => pending.length === 3);
  assert.equal(pending[2].fresh, true, "the old read's rows don't count: a new read goes to Paseo");
  pending[2].d.resolve([{ id: "smart-session" }]);
  assert.equal(stateOf(await poll, "smart-session"), "installed");
});

test("works-well service: Install checks a fresh, completed list, never the cache a slow read falls back to", async () => {
  let list: Rows = [];
  const installs: string[] = [];
  let slow: ReturnType<typeof deferred<Rows>> | null = null;
  const ww = new WorksWell({ listed, listPlugins: () => slow ? slow.p : Promise.resolve(list), install: async s => { installs.push(s); } });
  await ww.view();
  list = [{ id: "smart-session" }];
  slow = deferred<Rows>();
  const view = await ww.install("smart-session");
  assert.equal(stateOf(view, "smart-session"), "installing", "answers at once while the check runs");
  slow.resolve(list);
  await ww.settled();
  assert.deepEqual(installs, [], "installed elsewhere meanwhile: no second install");
});

test("works-well service: two Installs at once start one install", async () => {
  const gate = deferred<Rows>();
  let installs = 0;
  const ww = new WorksWell({ listed, listPlugins: () => gate.p, install: async () => { installs += 1; } });
  const a = ww.install("smart-session"); const b = ww.install("smart-session");
  gate.resolve([]);
  await Promise.all([a, b]);
  await ww.settled();
  assert.equal(installs, 1);
});

// ---------- a listed version that doesn't install is never offered ----------

const COMMIT = "a".repeat(40);
/** Paseo's list and GitHub, as this plugin's two reads see them. */
function lists(o: { build?: string[][]; status?: number; body?: string } = {}) {
  const urls: string[] = [];
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => typeof body === "string" ? body : JSON.stringify(body) });
  const state = { ...o };
  return { urls, state, fetch: async (url: string) => {
    urls.push(url);
    if (state.status) return reply(state.status, "");
    if (url.startsWith(LIST_URL)) return reply(200, state.body ?? { artifact: { kind: "git", remote: "https://github.com/example/tools.git", commit: COMMIT } });
    return reply(200, { id: "paseo-mcp-proxy", ...state.build ? { build: state.build } : {} });
  } };
}

test("works-well: a listed version that declares no build step is known not to install; one that does, is", async () => {
  let now = NOW; const l = lists(); const p = new ListedPlugin({ fetch: l.fetch, now: () => now });
  assert.equal(p.peek("example/tools"), null, "not read yet is not known");
  const [a, b] = await Promise.all([p.builds("example/tools"), p.builds("example/tools")]);
  assert.deepEqual([a, b, p.peek("example/tools")], [false, false, false]);
  assert.deepEqual(l.urls, [`${LIST_URL}/example/tools.json`, `https://raw.githubusercontent.com/example/tools/${COMMIT}/paseo-plugin.json`], "one read, of the commit the list pins");
  l.state.build = [["npm", "ci"]];
  assert.equal(await p.builds("example/tools"), false, "a no is kept a while");
  now += NO_MS + 1;
  assert.equal(await p.builds("example/tools"), true, "the listing moved on: offered with no Follow-up update");
  now += 100 * NO_MS; await p.builds("example/tools");
  assert.equal(l.urls.length, 4, "a yes is not asked again");
});

test("works-well: a list that can't be read is not a yes, and is asked again later", async () => {
  for (const bad of [{ status: 503 }, { body: "<html>" }, { body: JSON.stringify({ artifact: { kind: "git", remote: "https://example.com/x/y.git", commit: COMMIT } }) }]) {
    let now = NOW; const l = lists({ build: [["npm", "ci"]], ...bad }); const p = new ListedPlugin({ fetch: l.fetch, now: () => now });
    assert.equal(await p.builds("example/tools"), null);
    const asked = l.urls.length; await p.builds("example/tools");
    assert.equal(l.urls.length, asked, "not hammered");
    l.state.status = undefined; l.state.body = undefined; now += RETRY_MS + 1;
    assert.equal(await p.builds("example/tools"), true);
  }
});

test("works-well: MCP Proxy is hidden until its listed version installs, then shows; the others never wait for it", async () => {
  const l = lists(); let now = NOW; const installs: string[] = [];
  const s = new WorksWell({ listPlugins: async () => [], install: async source => { installs.push(source); }, now: () => now, listed: new ListedPlugin({ fetch: l.fetch, now: () => now }) });
  const first = await s.view(true);
  assert.deepEqual(first.plugins.map(p => p.id), ["paseo-switcher", "smart-session"]);
  assert.equal(first.checking, true); assert.equal(worksWellPolls(first, 0), true, "the open list looks again"); assert.equal(worksWellPolls(first, UNKNOWN_RETRIES), false);
  await until(async () => !(await s.view(true)).checking, "the check ends");
  assert.equal(worksWellPolls(await s.view(true), 0), false);
  await assert.rejects(s.install("paseo-mcp-proxy"), /can't be installed right now/, "an agent's request says so too");
  assert.deepEqual(installs, []);
  l.state.build = [["npm", "ci"]]; now += NO_MS + 1;
  await until(async () => (await s.view(true)).plugins.length === 3, "it shows");
  await s.install("paseo-mcp-proxy"); await s.settled();
  assert.deepEqual(installs, ["plugins.paseo.sh/lerenn/mcp-proxy"]);
});

test("works-well: with MCP Proxy installed nothing outside is asked, and it is listed as installed", async () => {
  const l = lists();
  const s = new WorksWell({ listPlugins: async () => ALL, install: null, listed: new ListedPlugin({ fetch: l.fetch }) });
  assert.equal(stateOf(await s.view(true), "paseo-mcp-proxy"), "installed");
  assert.deepEqual(l.urls, []);
});
