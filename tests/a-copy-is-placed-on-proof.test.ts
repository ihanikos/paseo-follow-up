import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement } from "./support/render";
import { until } from "./support/until";
import { testQueryClient } from "./support/query-client";
import type { FleetSources } from "../client/fleet";

/**
 * a-copy-is-placed-on-proof (invariant 356): a copy of an older Follow-up also lists rows kept from another host. The
 * page counted them, put that copy on the other host, and a press meant for that host went through it. Fictional: loom
 * runs this Follow-up, kiln (and mill) an older one or this one.
 */
const stand = await import("./support/native/plugin-client.mjs" as string) as { refHost: { set(v: { hosts: unknown[]; workspaces: unknown[]; titles: Record<string, string> }): void } };
const { QueryClientProvider } = await import("@tanstack/react-query");
const { FleetCore, registerSidebarSection } = await import("../client/fleet-view");
const { registerSettingsCopy, useFollowUpHosts } = await import("../client/settings-host");
const { FLEET_CONTRACT } = await import("../shared/sidebar-hosts");

const LOOMS = ["loom-0", "loom-1", "loom-2"];
type Spec = { n: string; /** What its list names. */ ids: string[]; told?: boolean; proven?: boolean; /** Its Paseo answers at once, or once `answer` is called; the first `fails` asks fail. */ held?: boolean; fails?: number; /** Agents its Needs you draws. */ agents?: { agentId: string; workspaceId: string }[] };
const tick = () => new Promise(r => setImmediate(r));

async function page(specs: Spec[], mounted: string, names = specs.map(s => s.n)) {
  const hosts = names.map(n => ({ serverId: `srv_${n}`, label: n, status: "online" }));
  const refs = (all: readonly string[]) => all.map(id => ({ kind: "workspace", key: id, hostId: `srv_${id.split("-")[0]}`, id, name: id, title: id }));
  const own = (n: string) => [`${n}-0`, `${n}-1`, `${n}-2`];
  const show = (all: readonly string[]) => stand.refHost.set({ hosts, workspaces: refs(all), titles: {} });
  show(names.flatMap(own));
  const reached: string[] = [], asks: string[] = [], offs: (() => void)[] = []; let answer!: () => void;
  const gate = new Promise<void>(r => { answer = r; });
  const copies = specs.map(s => {
    let left = s.fails ?? 0;
    const store = { subscribe: () => () => undefined, version: () => 0 };
    const paseo = { workspaces: { list: async () => { asks.push(s.n); if (left-- > 0) throw new Error("not yet"); if (s.held) await gate; return { entries: own(s.n).map(id => ({ id })) }; } } };
    const sources = { paseo: { ...store, all: () => [], get: () => undefined, ids: () => s.ids }, live: { ...store, all: () => [], archived: () => [], get: () => undefined, refresh: () => undefined, revisionOf: () => undefined }, extras: { ...store },
      inbox: { ...store, rows: () => s.agents ?? [], subagents: () => ({}), refresh: () => undefined, snooze: async (ids: string[]) => { reached.push(`${ids.join(",")} on ${s.n}`); } } };
    const shared = { workspaceIds: () => s.ids, subscribe: () => () => undefined, knownHost: () => s.told ? `srv_${s.n}` : null, ...(s.proven ? { proven: true } : {}) };
    offs.push(registerSidebarSection({ ...shared, Body: (() => null) as never, contract: FLEET_CONTRACT, fleet: { sources, rpc: async () => ({}), paseo, openView: () => undefined, dockSide: () => undefined } as never }));
    const settings = registerSettingsCopy({ ...shared, open: () => undefined, client: { paseo } as never }); offs.push(settings.remove);
    return { n: s.n, sources, key: settings.key };
  });
  let fleet: FleetSources | null = null, settings: string[][] = [];
  const lead = copies.find(c => c.n === mounted)!;
  const Settings = () => { settings = useFollowUpHosts({ key: lead.key, hostId: `srv_${mounted}` }).map(h => [h.host.label, copies.find(c => c.key === h.key)!.n]); return null; };
  const client = testQueryClient();
  const draw = () => createElement(QueryClientProvider, { client }, createElement(Settings, {}),
    createElement(FleetCore, { hosts, own: lead.sources, openView: () => undefined, dockSide: () => undefined, children: (f: { fleet: FleetSources | null }) => { fleet = f.fleet; return null; } }));
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(draw()); await tick(); });
  const again = () => act(async () => { r.update(draw()); await tick(); });
  return {
    asks, settings: () => settings, show: async (all: readonly string[]) => { show(all); await again(); },
    placed: () => fleet!.copies.filter(c => c.hostId).map(c => [c.label, copies.find(x => x.sources === c.sources as unknown)!.n]).sort(),
    // Outside `act`: the answer itself redraws the page.
    answered: async (want: number) => { answer(); await until(() => fleet!.copies.filter(c => c.hostId).length === want, "every copy on its host", 8_000); await again(); },
    rows: () => fleet!.inbox.rows().length,
    press: async (agentId: string) => { reached.length = 0; await fleet!.inbox.snooze([agentId], "next-event"); return [...reached]; },
    stop: async () => { await act(async () => { r.unmount(); }); offs.forEach(off => off()); },
  };
}
const AGENT = { agentId: "a1", workspaceId: "loom-1" };

test("an older copy is on no host until its own Paseo named a workspace, whatever it lists, and then on its own", { timeout: 60_000 }, async () => {
  // Loom's copy lists fewer than the older one keeps of loom, the same one, or nothing yet (told its host or not).
  for (const loom of [{ ids: ["loom-0"] }, { ids: [], told: true }, { ids: [] }]) for (const kept of [LOOMS, ["loom-0"], [...LOOMS, "kiln-0"]]) for (const flip of [false, true]) {
    const specs: Spec[] = [{ n: "loom", proven: true, ...loom }, { n: "kiln", ids: kept, held: true, agents: [AGENT] }];
    const p = await page(flip ? specs.reverse() : specs, "loom", ["loom", "kiln"]), said = JSON.stringify([loom, kept, flip]), sure = loom.ids.length > 0 || !!loom.told;
    try {
      assert.deepEqual(p.placed(), sure ? [["loom", "loom"]] : [], `${said}: before kiln answered`);
      assert.deepEqual(p.settings(), [["loom", "loom"]]);
      assert.deepEqual(await p.press("a1"), ["a1 on loom"], said);
      await p.answered(sure ? 2 : 1);
      assert.deepEqual(p.placed(), sure ? [["kiln", "kiln"], ["loom", "loom"]] : [["kiln", "kiln"]], said);
      assert.deepEqual(p.settings(), [["loom", "loom"], ["kiln", "kiln"]]);
      // Its row of loom's is drawn once loom's own copy is placed, and a press goes to loom's copy either way.
      assert.equal(p.rows(), sure ? 1 : 0, said);
      assert.deepEqual(await p.press("a1"), ["a1 on loom"], said);
      assert.deepEqual(p.asks, ["kiln"], "asked once, for every place that needs it");
    } finally { await p.stop(); }
  }
});

test("three hosts, one or two of them older: each copy on its own, one host never drawn by two; it stays when the named workspaces go", { timeout: 60_000 }, async () => {
  for (const olders of [["kiln"], ["kiln", "mill"]]) for (const flip of [false, true]) {
    const specs: Spec[] = ["loom", "kiln", "mill"].map(n => olders.includes(n) ? { n, ids: LOOMS } : { n, ids: [`${n}-0`], proven: true });
    const p = await page(flip ? specs.reverse() : specs, "loom", ["loom", "kiln", "mill"]);
    try {
      await p.answered(3);
      const all = [["kiln", "kiln"], ["loom", "loom"], ["mill", "mill"]];
      assert.deepEqual(p.placed(), all);
      await p.show(["loom-0", "kiln-9", "mill-0"]);
      assert.deepEqual(p.placed().filter(([host]) => host === "kiln"), [["kiln", "kiln"]]);
    } finally { await p.stop(); }
  }
});

test("a row an older copy kept of a host without Follow-up is not drawn", { timeout: 60_000 }, async () => {
  const p = await page([{ n: "loom", ids: LOOMS, proven: true }, { n: "kiln", ids: ["mill-1"], agents: [{ agentId: "a2", workspaceId: "mill-1" }, { agentId: "a3", workspaceId: "kiln-1" }] }], "loom", ["loom", "kiln", "mill"]);
  try { await p.answered(2); assert.equal(p.rows(), 1); assert.deepEqual(await p.press("a3"), ["a3 on kiln"]); } finally { await p.stop(); }
});

test("a failed ask is tried again; copies that prove their list, and a page with one host, ask nothing", { timeout: 60_000 }, async () => {
  const p = await page([{ n: "loom", ids: ["loom-0"], proven: true }, { n: "kiln", ids: LOOMS, fails: 1 }], "loom");
  try { assert.deepEqual(p.placed(), [["loom", "loom"]]); await p.answered(2); assert.deepEqual([p.placed(), p.asks], [[["kiln", "kiln"], ["loom", "loom"]], ["kiln", "kiln"]]); }
  finally { await p.stop(); }
  const both = await page([{ n: "loom", ids: ["loom-0"], proven: true }, { n: "kiln", ids: ["kiln-0"], proven: true }], "loom");
  try { assert.deepEqual([both.placed(), both.asks], [[["kiln", "kiln"], ["loom", "loom"]], []]); } finally { await both.stop(); }
  const one = await page([{ n: "loom", ids: LOOMS }], "loom");
  try { assert.deepEqual([one.placed(), one.settings(), one.asks], [[["loom", "loom"]], [["loom", "loom"]], []]); } finally { await one.stop(); }
});
