// a-press-on-the-assistant-goes-to-its-host (invariant 478). A user report: Follow-up on two hosts, the Assistant on one;
// the pinned row showed that one's status and opened the other host's Assistant, archived when the first took over. The
// row read the merged sources, the press the status of whichever copy Paseo drew the sidebar from. Every id is invented.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { FLEET_CONTRACT } from "../shared/sidebar-hosts";
import { ASSISTANT_FLEET_CONTRACT } from "../shared/assistant-host";

register("./support/native/hooks.mjs", import.meta.url);
const { createElement: ce } = await import("react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { testQueryClient } = await import("./support/query-client");
const { act, create, theme } = await import("./support/render");
const stand = await import("./support/native/plugin-client.mjs" as string) as { refHost: { set(v: { hosts: unknown[]; workspaces: unknown[]; titles: Record<string, string> }): void } };
const { SettingsHostBar, registerSettingsCopy } = await import("../client/settings-host");
const { createOpenAssistant } = await import("../client/open-assistant");
const { registerSidebarSection, WithFleet } = await import("../client/fleet-view");
const { createFleetSources } = await import("../client/fleet");
const { resetAssistantHost, settleAssistantHost } = await import("../client/assistant-host");

const { Dimensions } = await import("./support/native/react-native.mjs" as string) as { Dimensions: { get(w: string): { width: number } } };
// The stand-in is a phone; a desktop has the panel beside the chat.
const phone = Dimensions.get;

type Opened = { host: string; params: Record<string, string> };
const undo: (() => void)[] = [];
afterEach(() => { undo.splice(0).forEach(f => f()); resetAssistantHost(); Dimensions.get = phone; delete registry().on; stand.refHost.set({ hosts: [], workspaces: [], titles: {} }); });
const registry = () => (globalThis as unknown as { __followUpSidebarSections: { sections: Map<string, unknown>; on?: unknown } }).__followUpSidebarSections;

/** One host's copy: its worker names an Assistant (kept after it was archived), its client opens screens on its host. */
function hostCopy(host: string, label: string, opened: Opened[], o: { runs: boolean; client?: boolean; known?: null }) {
  const status = { enabled: true, agentId: `agt_${label}`, workspaceId: `wks_${label}`, error: null };
  const store = { subscribe: () => () => undefined, version: () => 0, all: () => [], get: () => undefined, rows: () => [], archived: () => [], overseer: () => null };
  const sources = { paseo: store, live: store, inbox: store, extras: { ...store, overseer: () => status } };
  const beside: string[] = [];
  const client = {
    openScreen: (t: { params: Record<string, string> }) => { opened.push({ host, params: t.params }); },
    // Paseo knows the workspaces of the client's own host only, archived ones included.
    workspaceLayout: (id: string) => { if (id !== status.workspaceId) throw new Error("unknown workspace"); return { open: () => { beside.push(id); }, get: () => ({ tabs: [{ panelId: "chat" }] }) }; },
  };
  const rpc = async (c: { name: string }) => c.name === "follow.fleet-facts"
    ? { contract: ASSISTANT_FLEET_CONTRACT, assistant: o.runs ? { agentId: status.agentId, workspaceId: status.workspaceId, startedAt: "2026-12-01T00:00:00Z" } : null, sourcesSetUp: false, tracked: 1, fleet: null, retired: null }
    : { runsHere: o.runs, retired: false };
  const off = registerSidebarSection({ workspaceIds: () => [`wks_${label}`], subscribe: () => () => undefined, knownHost: () => o.known === null ? null : host, Body: () => null, contract: FLEET_CONTRACT,
    fleet: { sources, rpc, paseo: {}, openView() {}, dockSide() {}, ...(o.client === false ? {} : { client }) } } as never);
  undo.push(off);
  const key = [...registry().sections.keys()].at(-1)!;
  return { host, label, beside, sources, rpc, off, copy: { key, contract: FLEET_CONTRACT, hostId: host, label, online: true, sources, rpc, paseo: {}, openView() {}, dockSide() {} } as never as Parameters<typeof createFleetSources>[0],
    press: createOpenAssistant({ client, sources } as never, "follow-up", "follow-up-assistant") };
}
const hosts = [{ serverId: "srv-dev", label: "dev-box", status: "online" }, { serverId: "srv-lap", label: "laptop", status: "online" }];
const chat = (o: Opened | undefined) => ({ host: o?.host, open: o?.params.open });

test("two hosts: a press from either host's copy opens the Assistant that runs, on its host", async () => {
  const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false });
  assert.equal((await settleAssistantHost(hosts, [dev.copy, lap.copy]))?.hostId, "srv-dev");
  Dimensions.get = () => ({ width: 1440 });
  for (const from of [lap, dev]) {
    // The pinned row, the day's card and Set up; then Open full in its panel.
    for (const go of [() => from.press.open(), () => assert.equal(from.press.chat(), true)]) {
      opened.length = 0; go();
      assert.deepEqual(opened.map(chat), [{ host: "srv-dev", open: "agt_dev-box" }], `pressed on ${from.label}`);
    }
  }
  assert.deepEqual([dev.beside.length > 0, lap.beside], [true, []], "today's panel goes beside that chat, never beside the old one");
});

test("its host left the page, or runs a Follow-up that can't be asked to open: the panel, never the other host's old chat", async () => {
  const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false });
  await settleAssistantHost(hosts, [dev.copy, lap.copy]);
  undo[0]!();
  assert.equal(lap.press.chat(), false); assert.equal(opened.length, 0);
  lap.press.open(); assert.deepEqual(opened.map(o => [o.host, o.params.view]), [["srv-lap", "overseer"]]);
  // Nothing on that page names, opens or writes to the old one either: the row and its ask need a status.
  const here = createFleetSources(lap.copy, [lap.copy], hosts, [], null, true);
  assert.equal(here.extras.overseer(), null); assert.equal(here.ownerOfAgent("agt_laptop"), null);
  assert.equal(createFleetSources(lap.copy, [lap.copy, dev.copy], hosts, [], dev.copy).extras.overseer()?.agentId, "agt_dev-box");
});

test("an older copy there without its client: the panel", async () => {
  const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true, client: false }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false });
  await settleAssistantHost(hosts, [dev.copy, lap.copy]);
  lap.press.open(); assert.deepEqual(opened.map(o => [o.host, o.params.view]), [["srv-lap", "overseer"]]);
});

test("one host, or none chosen yet: its own Assistant, as before", () => {
  const opened: Opened[] = [], lap = hostCopy("srv-lap", "laptop", opened, { runs: true });
  lap.press.open(); assert.deepEqual(opened.map(chat), [{ host: "srv-lap", open: "agt_laptop" }]);
});

/** The page as Paseo draws it: the merged list, and Settings, each publishing the fleet its own way with its own keys. */
function page(copies: ReturnType<typeof hostCopy>[]) {
  stand.refHost.set({ hosts, workspaces: copies.map(c => ({ kind: "workspace", hostId: c.host, id: `wks_${c.label}`, key: `${c.host}/wks_${c.label}` })), titles: {} });
  const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  const draw = async (el: unknown) => { let r!: { unmount(): void }; await act(() => { r = create(el as never) as never; }); await settle();
    let on = true; const close = () => act(() => { if (on) { on = false; r.unmount(); } }); undo.push(() => void close()); return close; };
  const [lap] = copies.slice(-1);
  return {
    sidebar: () => draw(ce(WithFleet, { own: lap!.sources as never, openView() {}, dockSide() {}, children: () => null })),
    settings: () => {
      const own = copies.map(c => { const s = registerSettingsCopy({ workspaceIds: () => [`wks_${c.label}`], subscribe: () => () => undefined, knownHost: () => null, open() {}, rpc: c.rpc as never }); undo.push(s.remove); return s.key; });
      return draw(ce(QueryClientProvider, { client: testQueryClient() }, ce(SettingsHostBar, { own: own.at(-1)!, host: { id: lap!.host, label: lap!.label }, category: "agents", theme, compact: false } as never)));
    },
  };
}
const pressed = (opened: Opened[], from: ReturnType<typeof hostCopy>) => { opened.length = 0; from.press.open(); return opened.map(o => [o.host, o.params.open ?? o.params.view]); };

// Settings publishes the same hosts under its own registry's keys; the press once looked the Assistant's copy up by key.
for (const order of [["sidebar", "settings"], ["settings", "sidebar"], ["settings"]] as const) for (const known of [undefined, null]) {
  if (order.length === 1 && known === null) continue; // Nothing placed that section yet: no merged list was drawn.
  test(`Settings open or closed, a press still opens the Assistant's chat: ${order.join(", then ")}${known === null ? ", its copy placed by the list alone" : ""}`, async () => {
    const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true, known }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false, known });
    const on = page([dev, lap]), close: (() => unknown)[] = [];
    const right = (when: string) => { for (const from of [lap, dev]) assert.deepEqual(pressed(opened, from), [["srv-dev", "agt_dev-box"]], `${when}, pressed on ${from.label}`); };
    for (const what of order) { close.push(await on[what]()); if (known !== null || close.length > 1 || what === "sidebar") right(`${what} drawn`); }
    await close.at(-1)!(); right("the last one closed");
  });
}

test("its copy left while Settings still lists that host: the panel, never the old chat", async () => {
  const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true, known: null }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false, known: null });
  const on = page([dev, lap]);
  await on.sidebar(); await on.settings();
  assert.deepEqual(pressed(opened, lap), [["srv-dev", "agt_dev-box"]]);
  await act(() => { dev.off(); });
  assert.deepEqual(pressed(opened, lap), [["srv-lap", "overseer"]]);
});

// A plugin update or reload registers that copy again under a new key; with no merged list drawn, nothing places it.
test("its copy registered again while no merged list is drawn: its chat; gone for good: the panel", async () => {
  const opened: Opened[] = [], dev = hostCopy("srv-dev", "dev-box", opened, { runs: true }), lap = hostCopy("srv-lap", "laptop", opened, { runs: false });
  const close = await page([dev, lap]).sidebar(); await close();
  dev.off();
  assert.deepEqual(pressed(opened, lap), [["srv-lap", "overseer"]], "away");
  const again = hostCopy("srv-dev", "dev-box", opened, { runs: true });
  assert.notEqual(registry().sections.get((dev.copy as { key: string }).key), registry().sections.get((again.copy as { key: string }).key));
  for (const from of [lap, again]) assert.deepEqual(pressed(opened, from), [["srv-dev", "agt_dev-box"]], `back, pressed on ${from.label}`);
  again.off();
  assert.deepEqual(pressed(opened, lap), [["srv-lap", "overseer"]], "gone for good");
});

// The page reloaded with the Assistant's host off: only the other host's copy is there, and no choice was made on that page.
test("the real worker: told another host has the Assistant, its status names none, and asking or starting it names that host", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null };
  class DaemonClient {
    connectionState = { status: "connected" }; async connect() {} async close() {}
    getLastServerInfoMessage() { return { version: "0.22.4", features: {} }; }
    async fetchWorkspaces() { return { entries: [], pageInfo: page }; }
    async fetchAgents() { return { entries: [], pageInfo: page }; }
    async listProjects() { return { projects: [] }; }
  }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load); t.after(() => { g.require = load; });
  const file = join(host.directory, "overseer.json"), kept = { version: 1, agentId: "agt_laptop", workspaceId: "wks_laptop", startedAt: "2026-12-01T00:00:00.000Z", generation: 3, error: null };
  await writeFile(file, JSON.stringify(kept));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async <T>(name: string, input: unknown = {}) => { const rpc = handlers.get(name) as Registered; return await rpc.run(await rpc.input.parseAsync(input), { paseo: {} }) as T; };
  const named = async () => { const s = await call<{ enabled: boolean; agentId: string | null; workspaceId: string | null }>("follow.overseer-status"); return [s.enabled, s.agentId, s.workspaceId]; };
  const runsOn = (id: string, label: string) => call("follow.set-fleet", { assistantHost: id, assistantLabel: label, here: "srv-lap", hosts: hosts.map(h => ({ id: h.serverId, label: h.label })), at: Date.now() });
  assert.deepEqual(await named(), [true, "agt_laptop", "wks_laptop"], "one host: as before");
  await runsOn("srv-dev", "dev-box");
  assert.deepEqual(await named(), [true, null, null]);
  await assert.rejects(call("follow.overseer-start"), /The Assistant runs on dev-box/);
  await assert.rejects(call("follow.overseer-ask", { text: "What is next?" }), /The Assistant runs on dev-box/);
  assert.equal(JSON.parse(await readFile(file, "utf8")).agentId, "agt_laptop", "kept, for when this host has it again");
  await runsOn("srv-lap", "laptop");
  assert.deepEqual(await named(), [true, "agt_laptop", "wks_laptop"]);
});
