import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { bundleStores, fakeHost, settle } from "./client-stores";

/**
 * paseo-lists-come-from-the-host (invariant 881). On app open the client lists no Paseo directory whole: the
 * workspace and agent subscriptions open with one-row pages, which workspaces exist comes from Paseo's replica-backed
 * client state, and a row the state names without its details gets them later, off the open.
 */

const NOW = Date.parse("2026-12-15T09:00:00Z");
const root = join(import.meta.dirname, "..");

type Call = { kind: "workspaces" | "agents"; limit: number | undefined; cursor: string | undefined; subscribe: boolean };
type Row = { id: string; title: string; projectDisplayName?: string; githubRuntime?: { pullRequest: { number: number; title: string } } };

/** A fake host whose Paseo lists record every call and answer from `rows`, honouring the page size like the daemon. */
function paseoHost(rows: Row[]) {
  const host = fakeHost(true);
  const calls: Call[] = [];
  const refreshed: string[] = [];
  const page = (kind: Call["kind"], entries: unknown[]) => async (o: { page?: { limit?: number; cursor?: string }; subscribe?: object } = {}) => {
    calls.push({ kind, limit: o.page?.limit, cursor: o.page?.cursor, subscribe: !!o.subscribe });
    const start = o.page?.cursor ? Number(o.page.cursor) : 0;
    const end = start + (o.page?.limit ?? entries.length);
    return { entries: entries.slice(start, end), pageInfo: { nextCursor: end < entries.length ? String(end) : null }, subscription: { release: async () => undefined } };
  };
  const client = { ...host.client, paseo: {
    agents: { subscribe: () => () => undefined, list: page("agents", rows.map((r, i) => ({ agent: { id: `agent-${i}`, title: r.title, workspaceId: r.id } }))) },
    workspaces: { subscribe: () => () => undefined, list: page("workspaces", rows),
      ref: (id: string) => ({ refresh: async () => { refreshed.push(id); return rows.find(r => r.id === id) ?? null; } }) },
  } };
  return { host, client: client as never, calls, refreshed };
}

/** Paseo's client state for one host, as `usePluginClientStateSource` hands it over. */
const hostState = (workspaces: { id: string; title: string; hostId?: string }[]) => ({ subscribe: () => () => undefined, getSnapshot: () => ({ workspaces: workspaces.map(w => ({ name: w.title, ...w })) }) });

const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: `ws-${i}`, title: `Lantern ${i}`, projectDisplayName: "Orchard", githubRuntime: { pullRequest: { number: 100 + i, title: `Fix lantern ${i}` } } }));

test("paseo-lists-come-from-the-host: opening the client lists no workspace or agent page past the first row", { timeout: 60_000 }, async () => {
  const stores = await bundleStores();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  try {
    stores.clearLastKnown();
    const { client, calls } = paseoHost(rows(200));
    const end = stores.startLastKnownClient();
    const extras = stores.createHomeExtras(client);
    const workspaces = stores.createPaseoWorkspaces(client);
    await settle();
    // A surface mounts on a 0.21+ host: membership comes from its state, no listing.
    workspaces.adopt(hostState(rows(200)));
    mock.timers.tick(100); await settle();
    assert.ok(calls.length > 0, "the subscriptions are opened");
    for (const c of calls) assert.ok(c.limit === 1 && !c.cursor, `a ${c.kind} listing at open: limit ${c.limit}, cursor ${c.cursor}`);
    assert.equal(workspaces.all().length, 200, "every workspace is on the list");
    await extras.stop(); await workspaces.stop(); end();
  } finally { mock.timers.reset(); }
});

test("paseo-lists-come-from-the-host: no client module lists a Paseo directory outside the known one-row and fallback sites", async () => {
  // The class guard: a new `paseo.workspaces.list` / `paseo.agents.list` call anywhere in the client must be reviewed
  // here, so a mount-time listing of every workspace or agent can't come back unnoticed.
  const allowed = new Set([
    "client/home-view.ts: agents.list({ subscribe: {}, page: { limit: AGENT_FIRST_PAGE } })",
    "client/home-data.ts: workspaces.list({ subscribe: {}, page: { limit: PASEO_FIRST_PAGE } })",
    "client/home-data.ts: workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } })",
    // One page, once, and only of an older copy with several hosts: which host it is on.
    "client/copy-claims.ts: workspaces.list({ page: { limit: ASK_LIMIT } })",
  ]);
  const found: string[] = [];
  const files = [...(await readdir(join(root, "client"))).filter(f => /\.tsx?$/.test(f)).map(f => `client/${f}`), "index.client.tsx"];
  for (const f of files) {
    const src = await readFile(join(root, f), "utf8");
    for (const m of src.matchAll(/\b(workspaces|agents)\.list\(([^;\n]*?)\);/g)) found.push(`${f}: ${m[1]}.list(${m[2]})`);
  }
  assert.deepEqual(found.filter(x => !allowed.has(x)), [], "a new Paseo listing: open it with a one-row page and read the host's client state instead");
});

test("paseo-lists-come-from-the-host: a kept row the host's state doesn't name is removed; a new one draws from the state; details are read only when a surface asks", { timeout: 60_000 }, async () => {
  const stores = await bundleStores();
  const g = globalThis as { sessionStorage?: Storage; localStorage?: Storage };
  const before = { session: g.sessionStorage, local: g.localStorage };
  const memory = (): Storage => { const m = new Map<string, string>(); return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, clear: () => m.clear() }; };
  g.sessionStorage = memory(); g.localStorage = memory();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  try {
    stores.clearLastKnown();
    const all = rows(3);
    // The last client kept ws-0 and a workspace archived since (ws-gone).
    const first = paseoHost([all[0]!, { id: "ws-gone", title: "Old kiln" }]);
    let end = stores.startLastKnownClient();
    const one = stores.createPaseoWorkspaces(first.client);
    one.adopt(hostState([{ id: "ws-0", title: "Lantern 0" }, { id: "ws-gone", title: "Old kiln" }]));
    one.whole(); mock.timers.tick(100); await settle();
    stores.keepLastKnown(); await one.stop(); end();

    const second = paseoHost(all);
    end = stores.startLastKnownClient();
    const buttons = new Set<string>();
    const ws = stores.createPaseoWorkspaces(second.client, { onAdd: id => buttons.add(id), onRemove: id => buttons.delete(id) });
    assert.deepEqual(ws.all().map(w => w.id).sort(), ["ws-0", "ws-gone"], "the kept rows draw first");
    await settle();
    ws.adopt(hostState(all.map(r => ({ id: r.id, title: r.title }))));
    mock.timers.tick(100); await settle();
    assert.deepEqual(ws.all().map(w => w.id).sort(), ["ws-0", "ws-1", "ws-2"], "the host's state decides which rows exist");
    assert.deepEqual([...buttons].sort(), ["ws-0", "ws-1", "ws-2"], "and the header buttons follow");
    assert.equal(ws.all().find(w => w.id === "ws-0")?.pr?.title, "Fix lantern 0", "a kept row keeps its details");
    assert.equal(ws.all().find(w => w.id === "ws-2")?.name, "Lantern 2", "a new row draws from the state");
    mock.timers.tick(60_000); await settle();
    assert.deepEqual(second.refreshed, [], "no detail read on its own, at open or later");
    assert.equal(second.calls.filter(c => c.kind === "workspaces" && c.limit !== 1).length, 0, "and no listing");
    ws.details("ws-2"); ws.details("ws-2"); ws.details("ws-0");
    await settle(); mock.timers.tick(100); await settle();
    assert.deepEqual(second.refreshed, ["ws-2"], "a row menu reads its own row once; a row with details reads nothing");
    assert.equal(ws.all().find(w => w.id === "ws-2")?.pr?.title, "Fix lantern 2");
    ws.whole(); await settle();
    assert.equal(second.calls.filter(c => c.kind === "workspaces" && !c.subscribe).length, 1, "search reads the rest once");
    await ws.stop(); end();
  } finally { mock.timers.reset(); g.sessionStorage = before.session; g.localStorage = before.local; }
});

test("paseo-lists-come-from-the-host: a phone open with nothing kept lists nothing; an older host lists at the surface's mount; a first open with no surface lists after the open", { timeout: 60_000 }, async () => {
  const stores = await bundleStores();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  try {
    stores.clearLastKnown();
    const whole = (calls: Call[]) => calls.filter(c => c.kind === "workspaces" && !c.subscribe).length;

    // Android keeps nothing between opens (sessionStorage): 200 rows come from the state, and nothing is listed.
    let h = paseoHost(rows(200));
    let ws = stores.createPaseoWorkspaces(h.client);
    ws.adopt(hostState(rows(200)));
    mock.timers.tick(60_000); await settle();
    assert.equal(whole(h.calls), 0, "no listing at open or after");
    assert.equal(h.refreshed.length, 0);
    assert.equal(ws.all().length, 200);
    await ws.stop();

    // A surface outside the host's state provider hands over nothing; an older host (no state at all) lists once.
    h = paseoHost(rows(5));
    ws = stores.createPaseoWorkspaces(h.client);
    ws.adopt(undefined);
    await settle();
    assert.equal(whole(h.calls), 0, "a surface without the host's state waits for another");
    ws.adopt(null);
    await settle(); mock.timers.tick(100); await settle();
    assert.equal(whole(h.calls), 1, "a host before client state lists every workspace once");
    assert.equal(ws.all().length, 5);
    await ws.stop();

    // A first open (nothing kept) with no Follow-up surface on screen still registers its header buttons, after the open.
    h = paseoHost(rows(4));
    const buttons = new Set<string>();
    ws = stores.createPaseoWorkspaces(h.client, { onAdd: id => buttons.add(id) });
    await settle();
    assert.equal(whole(h.calls), 0);
    mock.timers.tick(10_000); await settle();
    assert.equal(whole(h.calls), 1);
    assert.equal(buttons.size, 4);
    await ws.stop();
  } finally { mock.timers.reset(); }
});
