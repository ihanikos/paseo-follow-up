import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement } from "./support/render";
import { until } from "./support/until";
import { testQueryClient } from "./support/query-client";
import type { FleetSources } from "../client/fleet";
import type { useRowMenu as UseRowMenu } from "../client/row-actions";

/**
 * a-copy-adopts-only-its-own-host (invariant 881), what it is for: a press on a workspace reaches the host the workspace
 * is on, or nothing. 2026-12-31: after a reload with two hosts, only one host's workspaces had loaded when the other
 * host's copy took what was there, so it listed that host's workspaces as its own. The pages here are the real copies' lists under the real merged list; only Paseo and the workers are stand-ins.
 */
const stand = await import("./support/native/plugin-client.mjs" as string) as {
  refHost: { set(v: { hosts: unknown[]; workspaces: unknown[]; titles: Record<string, string> }): void };
  clientStateHost: { set(present: boolean): void }; paseoHost: { set(api: unknown): void };
};
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createPaseoWorkspaces, HostWorkspaces } = await import("../client/home-data");
const { hostIdFor, PLACE_WAIT_MS, routed } = await import("../client/fleet");
const { FleetCore, registerSidebarSection } = await import("../client/fleet-view");
const { useRowMenu } = await import("../client/row-actions");
const { cardsRpc, waiveTaskRpc } = await import("../shared/contracts");
const { useJoinedRpc } = await import("../client/joined-reads");
const { FLEET_CONTRACT } = await import("../shared/sidebar-hosts");

const hostOf = (n: string) => ({ serverId: `srv_${n}`, label: n, status: "online" });
/** Loom has the most workspaces, so its rows are the ones a wrong copy would be placed by. */
const rowsOf = (n: string) => Array.from({ length: n === "loom" ? 4 : 2 }, (_, i) => ({ kind: "workspace", key: `srv_${n}:${n}-${i}`, hostId: `srv_${n}`, id: `${n}-${i}`, name: `${n} ${i}`, title: `${n} ${i}` }));
const tick = () => new Promise(r => setImmediate(r));

type Page = { names: string[]; mounted: string; loaded: string[]; late?: string };
/** A page with a copy per host: `names` in the order they registered, `mounted` draws, and only `loaded`'s workspaces are in the app yet. */
async function page({ names, mounted, loaded, late }: Page) {
  stand.clientStateHost.set(true);
  const hosts = names.map(hostOf), show = (from: readonly string[], more: object[] = []) => stand.refHost.set({ hosts, workspaces: [...from.flatMap(rowsOf), ...more], titles: {} });
  show(loaded);
  /** Which host each call reached. */
  const reached: string[] = [], offs: (() => void)[] = [];
  /** What each host's own Needs you names. */
  const inbox: Record<string, { agentId: string; workspaceId: string }[]> = {};
  const store = { subscribe: () => () => undefined, version: () => 0 };
  const start = (n: string) => {
    const list = async (o: { page?: { limit?: number } } = {}) => ({ entries: rowsOf(n).slice(0, o.page?.limit ?? 99), pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } });
    const api = { workspaces: { subscribe: () => () => undefined, list, archive: async (id: string) => { reached.push(`archive ${id} on ${n}`); return { error: null }; },
      ref: (id: string) => ({ refresh: async () => null, setPinned: async () => { reached.push(`pin ${id} on ${n}`); return { pinnedAt: null }; } }) } };
    const paseo = createPaseoWorkspaces({ paseo: api } as never);
    const rpc = async (_: unknown, input: { workspaceId?: string }) => { if (!input.workspaceId) throw new Error("not asked here"); reached.push(`task ${input.workspaceId} on ${n}`); return `answer from ${n}`; };
    const sources = { paseo, inbox: { ...store, rows: () => inbox[n] ?? [], subagents: () => ({}), refresh: () => undefined }, live: { ...store, all: () => [], archived: () => [], get: () => undefined, refresh: () => undefined, revisionOf: () => undefined }, extras: { ...store, overseer: () => null, view: () => ({}) } };
    offs.push(registerSidebarSection({ workspaceIds: paseo.ids, subscribe: paseo.subscribe, knownHost: () => null, Body: (() => null) as never, contract: FLEET_CONTRACT,
      fleet: { sources, rpc, paseo: api, openView: () => undefined, dockSide: () => undefined } as never }));
    return { n, api, rpc, paseo, sources };
  };
  const copies = names.filter(n => n !== late).map(start);
  let fleet!: FleetSources, menu!: ReturnType<typeof UseRowMenu>, cards!: (i: object) => Promise<unknown>;
  const Menu = ({ sources }: { sources: FleetSources }) => { menu = useRowMenu({ sources, openFull: () => undefined, openQuestion: () => undefined, overseerOn: false } as never); cards = useJoinedRpc(cardsRpc) as never; return null; };
  const draw = () => { const own = copies.find(c => c.n === mounted)!; stand.paseoHost.set(own.api);
    return createElement(QueryClientProvider, { client }, ...copies.map(c => createElement(HostWorkspaces, { key: c.n, paseo: c.paseo })),
      createElement(FleetCore, { hosts, own: own.sources, openView: () => undefined, dockSide: () => undefined, children: (f: { fleet: FleetSources }) => { fleet = f.fleet; return createElement(Menu, { sources: f.fleet }); } })); };
  const client = testQueryClient();
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(draw()); });
  const settled = async () => { await act(async () => { await until(() => copies.every(c => c.paseo.ids().length > 0), "each copy's first row"); await tick(); }); await act(async () => { r.update(draw()); await tick(); }); };
  await settled();
  return {
    hosts, reached, placed: () => fleet.copies.filter(c => c.hostId).map(c => [c.label, copies.find(x => x.rpc === c.rpc as unknown)!.n]).sort(),
    load: async (from: readonly string[], more?: object[]) => { show(from, more); await settled(); },
    arrive: async (n: string) => { copies.push(start(n)); await act(async () => { r.update(draw()); }); await settled(); },
    inbox, cards: (id: string) => cards({ workspaceId: id }).catch((e: Error) => e.message),
    /** Presses everything a row offers on a workspace; `ended` says where each landed, or that it was refused. */
    press: async (id: string) => {
      reached.length = 0;
      const local = copies.find(c => c.n === mounted)!, s = { key: `ws:${id}`, agentId: null, workspaceId: id, title: id, agent: null, readyToArchive: false };
      let refused: string | null | undefined;
      void routed(waiveTaskRpc, (i: { workspaceId: string }) => local.rpc(null, i))({ workspaceId: id }).then(() => { refused = null; }, (e: Error) => { refused = e.message; });
      for (const action of ["archive", "pin"]) await act(async () => { void menu.pick(s as never, { key: action, action, label: action } as never); await tick(); });
      return { now: [...reached], ended: async () => {
        await act(async () => { await until(() => refused !== undefined && (refused !== null || reached.length >= 3), `every press on ${id} (${reached.join(", ")}; ${refused})`, 3_000); });
        return { landed: [...reached].sort(), refused, terminal: hostIdFor(id, `srv_${mounted}`), opens: fleet.hostOf(id) };
      } };
    },
    gone: async () => { await act(async () => r.unmount()); },
    stop: async () => { await act(async () => { r.unmount(); }); offs.forEach(off => off()); for (const c of copies) await c.paseo.stop(); stand.paseoHost.set({}); },
  };
}
const right = (id: string, n: string) => ({ landed: [`archive ${id} on ${n}`, `pin ${id} on ${n}`, `task ${id} on ${n}`], refused: null, terminal: `srv_${n}`, opens: `srv_${n}` });
const orders = (names: string[]): string[][] => names.length < 2 ? [names] : names.flatMap(n => orders(names.filter(x => x !== n)).map(rest => [n, ...rest]));

for (const all of [["loom", "kiln"], ["loom", "kiln", "mill"]]) test(`a-press-goes-to-its-own-host: ${all.length} hosts, whichever host loaded first, registered first and is mounted`, async () => {
  for (const names of orders(all)) for (const first of all) for (const mounted of all) {
    const said = `${names.join(", ")} registered, ${first} loaded first, ${mounted} mounted`;
    const p = await page({ names, mounted, loaded: [first] });
    try {
      // Only one host's workspaces are in the app: a press on them goes there, now or once that is sure.
      const early = await p.press(`${first}-1`);
      await p.load(all);
      assert.deepEqual(await early.ended(), right(`${first}-1`, first), `${said}: pressed before the others loaded`);
      assert.deepEqual(p.placed(), [...all].sort().map(n => [n, n]), `${said}: every copy on its own host`);
      for (const n of all) for (const id of [`${n}-0`, `${n}-1`]) assert.deepEqual(await (await p.press(id)).ended(), right(id, n), `${said}: ${id}`);
    } finally { await p.stop(); }
  }
});

const REFUSED = "Follow-up isn't connected yet.";
test("a-press-goes-to-its-own-host: a copy that registers late gets what was read and pressed before, without a second try", async () => {
  const p = await page({ names: ["loom", "kiln"], mounted: "loom", loaded: ["loom", "kiln"], late: "kiln" });
  try {
    assert.deepEqual(p.placed(), [["loom", "loom"]]);
    const cards = p.cards("kiln-1"), early = await p.press("kiln-1");
    assert.deepEqual(early.now, [], "nothing sent to the mounted host");
    await p.arrive("kiln");
    assert.deepEqual(p.placed(), [["kiln", "kiln"], ["loom", "loom"]]);
    assert.equal(await cards, "answer from kiln");
    const { landed, ...rest } = await early.ended();
    assert.deepEqual([[...new Set(landed)], rest], [right("kiln-1", "kiln").landed, { refused: null, terminal: "srv_kiln", opens: "srv_kiln" }]);
    assert.deepEqual(await (await p.press("loom-1")).ended(), right("loom-1", "loom"));
  } finally { await p.stop(); }
});

test("a-press-goes-to-its-own-host: a workspace nobody knows is refused after a wait, and at once when the list goes", async t => {
  const p = await page({ names: ["loom", "kiln"], mounted: "loom", loaded: ["loom", "kiln"] });
  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const waits = await p.press("gone-7");
    t.mock.timers.tick(PLACE_WAIT_MS); t.mock.timers.reset();
    assert.deepEqual(await waits.ended(), { landed: [], refused: REFUSED, terminal: null, opens: null });
    const cut = p.cards("gone-7");
    await p.gone();
    assert.equal(await cut, REFUSED);
  } finally { await p.stop(); }
});

test("a-press-goes-to-its-own-host: one just started, or in the background with only an ask to show for it, goes where its host's own copy says", async () => {
  const p = await page({ names: ["loom", "kiln"], mounted: "loom", loaded: ["loom", "kiln"] });
  try {
    for (const n of ["loom", "kiln"]) {
      // Paseo's list never names it; its agent's ask is in that host's Needs you.
      p.inbox[n] = [{ agentId: `${n}-helper`, workspaceId: `${n}-background` }];
      assert.deepEqual(await (await p.press(`${n}-background`)).ended(), right(`${n}-background`, n));
      // Started a moment ago: pressed before Paseo's list has it.
      p.inbox[n] = [];
      const first = await p.press(`${n}-new`);
      assert.deepEqual(first.now, []);
      await p.load(["loom", "kiln"], [{ kind: "workspace", key: `srv_${n}:${n}-new`, hostId: `srv_${n}`, id: `${n}-new`, name: "New", title: "New" }]);
      assert.deepEqual(await first.ended(), right(`${n}-new`, n));
    }
  } finally { await p.stop(); }
});

test("a-copy-adopts-only-its-own-host: a copy that can't tell its host lists its own after the usual wait, never another's; one host is as before", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const other = rowsOf("loom").map(w => ({ ...w }));
  const state = (workspaces: object[]) => ({ subscribe: () => () => undefined, getSnapshot: () => ({ workspaces }) }) as never;
  const start = (first: object[], whole = rowsOf("kiln")) => { let lists = 0;
    const list = async (o: { subscribe?: object } = {}) => { if (!o.subscribe) lists++; return { entries: o.subscribe ? first : whole, pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }; };
    return { paseo: createPaseoWorkspaces({ paseo: { workspaces: { subscribe: () => () => undefined, list, ref: () => ({ refresh: async () => null }) } } } as never), lists: () => lists }; };
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  // Several hosts, and its own connection named nothing yet.
  const lost = start([]);
  lost.paseo.adopt(state(other), null, true); await settle();
  assert.deepEqual(lost.paseo.all(), []);
  t.mock.timers.tick(10_000); await settle();
  assert.deepEqual([lost.paseo.all().map(w => w.id), lost.lists(), lost.paseo.listed()], [["kiln-0", "kiln-1"], 1, true]);
  // One host, or an app that doesn't say which hosts it has: what is loaded is taken at once, and nothing is listed.
  const one = start([]);
  one.paseo.adopt(state(rowsOf("kiln")), null); await settle();
  t.mock.timers.tick(10_000); await settle();
  assert.deepEqual([one.paseo.all().map(w => w.id), one.lists()], [["kiln-0", "kiln-1"], 0]);
  await lost.paseo.stop(); await one.paseo.stop();
});
