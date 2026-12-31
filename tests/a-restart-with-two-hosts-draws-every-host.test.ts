import test, { mock } from "node:test";
import { register } from "node:module";
import assert from "node:assert/strict";
import { bundleStores, bundleStoresCopy, fakeHost, settle, type Stores } from "./client-stores";
import { listEntry } from "../shared/list";
import { workspace as fixture } from "./fixtures";
import { isFleetMarkKey, readFleetMarks, LAST_KNOWN_MAX_AGE_MS, LAST_KNOWN_MAX_TOTAL_CHARS, LAST_KNOWN_PREFIX, hostOfKey, hostShare, hostedKey as keyOn, isHostedKey } from "../shared/last-known";
/** Records kept by a copy that was sure of its host (client/last-known.ts). */
const hostedKey = (host: string, name: string) => keyOn(host, `own:${name}`);

/**
 * a-restart-with-two-hosts-draws-every-host (amends invariant 213). With Follow-up on two hosts the page runs two
 * copies, each its own module. Before: a second copy alive meant nothing was kept or drawn, so every restart with two
 * hosts started Home and the sidebar blank until both workers answered. Now each copy keeps its records under its own
 * host and, after a restart, draws only its own host's, once it knows which host it is (a surface's host, its place in
 * the merged list, or its worker's `fleet.here`). One host is unchanged: drawn on the first read, no new keys, no call.
 */

const NOW = Date.parse("2026-11-20T09:00:00Z");
const HARBOR = "srv_harbor";
const KILN = "srv_kiln";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, clear: () => m.clear(),
  };
}
const keysOf = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort();

const workspace = (id: string, title: string) => listEntry(fixture({ id, title, prs: [] }));
const lite = (id: string, title: string) => ({ id, title, name: title, projectDisplayName: "Orchard", activityAt: null });
const never = new Promise<void>(() => undefined);
const asks = (agentId: string, workspaceId: string, title: string) => ({ etag: `e-${agentId}`, enabled: true, rows: [{ agentId, workspaceId, title, workspaceTitle: title, multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null, lastActivityAt: null, needs: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true }], unsorted: null, firstRun: false, batchUndo: null, signOffs: 0, error: null, overseer: null });

/** One host's copy: its own bundle instance, its own fake host, its own stores. */
async function start(stores: Stores, entries: unknown[], gate: Promise<void>) {
  const host = fakeHost(true);
  const end = stores.startLastKnownClient();
  const client = { ...host.client, paseo: { ...(host.client.paseo as object), workspaces: {
    subscribe: () => () => undefined,
    list: async () => { await gate; return { entries, pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }; },
  } } } as never;
  const live = stores.createLiveStore(client);
  const inbox = stores.createInboxStore(client) as unknown as { stop(): void; rows(): { agentId: string }[] };
  const extras = stores.createHomeExtras(client);
  const workspaces = stores.createPaseoWorkspaces(client);
  const keep = () => stores.keepLastKnown();
  const stop = async () => { live.stop(); inbox.stop(); await extras.stop(); await workspaces.stop(); end(); };
  return { host, live, inbox, extras, workspaces, keep, stop };
}

type Copy = Awaited<ReturnType<typeof start>>;
const titles = (c: Copy) => c.live.all().map(w => w.title).sort();

/** A page with both hosts' copies running and answered; each learns its host the two ways a live page has. */
async function firstPage(harbor: Stores, kiln: Stores) {
  const a = await start(harbor, [lite("w1", "Lantern repair")], Promise.resolve());
  const b = await start(kiln, [lite("w7", "Kiln schedule")], Promise.resolve());
  await settle();
  a.host.push("follow.workspaces-feed", { revision: 4, full: true, workspaces: [workspace("w1", "Lantern repair"), workspace("w2", "Harbor map")], removed: [], error: null });
  a.host.push("follow.inbox-feed", asks("a1", "w1", "Check the lantern"));
  b.host.push("follow.workspaces-feed", { revision: 8, full: true, workspaces: [workspace("w7", "Kiln schedule")], removed: [], error: null });
  b.host.push("follow.inbox-feed", asks("a7", "w7", "Fire the kiln"));
  mock.timers.tick(100); await settle();
  // Harbor's copy has a mounted surface (its host id); kiln's is placed by the merged list.
  harbor.noteLastKnownHost(HARBOR);
  kiln.noteFleetHost(KILN);
  // The page hides: every copy keeps while both are alive.
  a.keep(); b.keep();
  await a.stop(); await b.stop();
}

async function withStorage(run: (g: { localStorage: Storage }) => Promise<void>) {
  const g = globalThis as { localStorage?: Storage; location?: { pathname: string } };
  const before = { storage: g.localStorage, location: g.location };
  g.localStorage = memoryStorage();
  // The route is harbor's: the route never names the kiln copy's host.
  g.location = { pathname: `/h/${HARBOR}/workspace/w1` };
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  try { await run(g as { localStorage: Storage }); }
  finally { mock.timers.reset(); g.localStorage = before.storage; g.location = before.location; }
}

test("two hosts: each copy keeps under its own host, and the page is marked as one with several hosts", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async g => {
    harbor.clearLastKnown();
    await firstPage(harbor, kiln);
    const keys = keysOf(g.localStorage);
    assert.ok(keys.includes(hostedKey(HARBOR, "workspaces")) && keys.includes(hostedKey(KILN, "workspaces")), "both hosts' lists are kept");
    assert.ok(keys.every(k => isFleetMarkKey(k) || isHostedKey(k)), "nothing kept without a host");
    assert.deepEqual([...readFleetMarks(keys, k => g.localStorage.getItem(k), NOW).keys()].sort(), [HARBOR, KILN]);
    assert.ok(g.localStorage.getItem(hostedKey(KILN, "workspaces"))!.includes("Kiln schedule"));
    assert.ok(!g.localStorage.getItem(hostedKey(KILN, "workspaces"))!.includes("Lantern repair"), "a copy keeps only its own rows");
  });
});

test("after a restart with two hosts each copy draws its own host's last rows once it knows its host, never the other's", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async () => {
    harbor.clearLastKnown();
    await firstPage(harbor, kiln);

    // The page reloads: both copies start again, their workers and Paseo's lists haven't answered.
    const a = await start(harbor, [], never);
    const b = await start(kiln, [], never);
    try {
      assert.deepEqual(titles(a), [], "before a copy knows its host it draws nothing (the route is not its host)");
      assert.deepEqual(titles(b), [], "the kiln copy doesn't draw the route host's rows");
      // Each learns its host: harbor finds one of its own workspaces in the app's list, kiln's surface mounts.
      harbor.noteFleetHost(HARBOR);
      kiln.noteLastKnownHost(KILN);
      mock.timers.tick(10); await settle();
      assert.deepEqual(titles(a), ["Harbor map", "Lantern repair"], "harbor draws its own last list");
      assert.deepEqual(titles(b), ["Kiln schedule"], "kiln draws its own last list");
      assert.deepEqual(a.inbox.rows().map(r => r.agentId), ["a1"], "and its own Needs you");
      assert.deepEqual(b.inbox.rows().map(r => r.agentId), ["a7"]);
      assert.deepEqual(a.workspaces.all().map(w => w.name).sort(), ["Lantern repair"], "Paseo's rows (the header buttons) too");

      // The feeds then replace what was kept, as with one host.
      b.host.push("follow.workspaces-feed", { revision: 9, full: true, workspaces: [workspace("w8", "Quarry log")], removed: [], error: null });
      mock.timers.tick(100); await settle();
      assert.deepEqual(titles(b), ["Quarry log"]);
    } finally { await a.stop(); await b.stop(); }
  });
});

test("a-copy-adopts-only-its-own-host: rows an earlier version saved under the wrong host's name are never drawn or taken, and go", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async g => {
    harbor.clearLastKnown();
    await firstPage(harbor, kiln);
    // A bad load of an earlier version kept harbor's rows as kiln's.
    for (const name of ["paseo", "workspaces", "inbox"]) { const v = g.localStorage.getItem(hostedKey(HARBOR, name)); if (v) g.localStorage.setItem(keyOn(KILN, name), v.replaceAll(HARBOR, KILN)); g.localStorage.removeItem(hostedKey(KILN, name)); }
    assert.ok(g.localStorage.getItem(keyOn(KILN, "workspaces"))!.includes("Lantern repair"));
    const b = await start(kiln, [lite("w7", "Kiln schedule")], Promise.resolve());
    try {
      kiln.noteFleetHost(KILN); mock.timers.tick(100); await settle();
      assert.deepEqual([titles(b), b.inbox.rows()], [[], []]);
      assert.deepEqual(b.workspaces.all().map(w => w.name), ["Kiln schedule"], "only what its own host listed");
      b.keep();
      assert.equal(g.localStorage.getItem(keyOn(KILN, "workspaces")), null, "dropped");
    } finally { await b.stop(); }
  });
});

/** What this device kept while it knew harbor alone. */
async function harborAlone(harbor: Stores) {
  harbor.clearLastKnown();
  const one = await start(harbor, [lite("w1", "Lantern repair")], Promise.resolve()); await settle();
  one.host.push("follow.workspaces-feed", { revision: 4, full: true, workspaces: [workspace("w1", "Lantern repair")], removed: [], error: null });
  one.host.push("follow.inbox-feed", asks("a1", "w1", "Check the lantern"));
  mock.timers.tick(100); await settle();
  harbor.noteLastKnownHost(HARBOR); one.keep(); await one.stop();
}
const drawn = (c: Copy) => [titles(c), c.inbox.rows().map(r => r.agentId), c.workspaces.all().map(w => w.id)];
const NOTHING = [[], [], []], HARBORS = [["Lantern repair"], ["a1"], ["w1"]];

test("a-second-host-draws-only-its-own-rows: the first page with a second host, whichever copy starts first, also when it hides before the first answer", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  for (const first of ["kiln", "harbor"]) await withStorage(async g => {
    await harborAlone(harbor);
    const one = await start(first === "kiln" ? kiln : harbor, [], never);
    assert.deepEqual(drawn(one), HARBORS, "alone on the page, it draws at once as with one host");
    const two = await start(first === "kiln" ? harbor : kiln, [], never), k = first === "kiln" ? one : two, h = first === "kiln" ? two : one;
    assert.deepEqual([drawn(k), drawn(h)], [NOTHING, NOTHING], "with a second copy, nobody's until a copy knows its host");
    kiln.noteFleetHost(KILN); harbor.noteLastKnownHost(HARBOR); mock.timers.tick(100); await settle();
    // Harbor's copy started second: its one-host records went when it did, as before.
    assert.deepEqual([drawn(k), drawn(h)], [NOTHING, first === "harbor" ? HARBORS : NOTHING]);
    // The page hides before kiln's first answer: nothing of harbor's is kept as kiln's, so the next page has none either.
    k.keep(); h.keep(); await k.stop(); await h.stop();
    for (const key of keysOf(g.localStorage)) if (hostOfKey(key) === KILN) assert.doesNotMatch(g.localStorage.getItem(key)!, /Lantern|"a1"|"w1"/, key);
    const again = await start(kiln, [], never), other = await start(harbor, [], never);
    kiln.noteFleetHost(KILN); harbor.noteLastKnownHost(HARBOR); mock.timers.tick(100); await settle();
    assert.deepEqual([drawn(again), drawn(other)], [NOTHING, first === "harbor" ? HARBORS : NOTHING]);
    await again.stop(); await other.stop();
  });
});

test("a-second-host-draws-only-its-own-rows: a copy that knows its host when the page hides before its first list keeps nothing of the other host", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  // It learns its host with harbor's copy on the page, or before that one started.
  for (const early of [false, true]) await withStorage(async g => {
    await harborAlone(harbor);
    const k = await start(kiln, [], never);
    if (early) kiln.noteFleetHost(KILN);
    const h = await start(harbor, [], never);
    kiln.noteFleetHost(KILN); harbor.noteLastKnownHost(HARBOR); mock.timers.tick(100); await settle();
    k.keep(); await k.stop(); await h.stop();
    const saved = keysOf(g.localStorage).filter(key => hostOfKey(key) === KILN && /Lantern|"a1"|"w1"/.test(g.localStorage.getItem(key)!));
    assert.deepEqual(saved, [], early ? "known before the second copy" : "known after it");
  });
});

test("a-second-host-draws-only-its-own-rows: a copy still alone that turns out to be another host's takes the rows back, and what it was told itself stays", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async () => {
    await harborAlone(harbor);
    const k = await start(kiln, [], never);
    kiln.noteFleetHost(KILN);
    assert.deepEqual(drawn(k), NOTHING);
    await k.stop();
    // One host: learning the host the rows were kept for changes nothing.
    await harborAlone(harbor);
    const h = await start(harbor, [], never); harbor.noteLastKnownHost(HARBOR);
    assert.deepEqual(drawn(h), HARBORS);
    await h.stop();
    // The second copy comes after kiln's own first list: only what kiln said is left.
    await harborAlone(harbor);
    const told = await start(kiln, [], never);
    told.host.push("follow.workspaces-feed", { revision: 8, full: true, workspaces: [workspace("w7", "Kiln schedule")], removed: [], error: null });
    mock.timers.tick(100); await settle();
    const later = await start(harbor, [], never);
    assert.deepEqual(drawn(told), [["Kiln schedule"], [], []]);
    await told.stop(); await later.stop();
  });
});

test("a-second-host-draws-only-its-own-rows: one-host records go by the host the copy learned, not the route's", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async g => {
    // Kiln's copy alone (harbor is offline) while the route still names harbor.
    harbor.clearLastKnown();
    const k = await start(kiln, [lite("w7", "Kiln schedule")], Promise.resolve()); await settle();
    k.host.push("follow.inbox-feed", asks("a7", "w7", "Fire the kiln"));
    mock.timers.tick(100); await settle();
    kiln.noteFleetHost(KILN); k.keep(); await k.stop();
    const h = await start(harbor, [], never); harbor.noteLastKnownHost(HARBOR);
    assert.deepEqual(drawn(h), NOTHING, "kept as kiln's, so harbor doesn't draw it");
    const beside = await start(kiln, [], never); kiln.noteFleetHost(KILN);
    h.keep();
    assert.deepEqual(keysOf(g.localStorage).filter(key => hostOfKey(key) === HARBOR && /Kiln schedule|"a7"/.test(g.localStorage.getItem(key)!)), []);
    await h.stop(); await beside.stop();
    // A store that starts once kiln's copy knows its host draws none of harbor's.
    await harborAlone(harbor);
    const end = kiln.startLastKnownClient(); kiln.noteFleetHost(KILN);
    const late = kiln.createLiveStore(fakeHost(true).client as never);
    assert.deepEqual(late.all().map(w => w.title), []);
    late.stop(); end();
  });
});

test("a-second-host-draws-only-its-own-rows: rows taken back after the list fallback passed are listed again", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async () => {
    await harborAlone(harbor);
    const all = [lite("w5", "Newest"), lite("w1", "Lantern repair")], end = harbor.startLastKnownClient(), host = fakeHost(true);
    const list = async (o: { page: { limit: number } }) => ({ entries: o.page.limit === 1 ? all.slice(0, 1) : all, pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } });
    const ws = harbor.createPaseoWorkspaces({ ...host.client, paseo: { ...(host.client.paseo as object), workspaces: { subscribe: () => () => undefined, list } } } as never);
    const pass = async (ms: number) => { for (let t = 0; t < ms; t += 500) { mock.timers.tick(500); await settle(); } };
    await pass(20_000);
    const k = await start(kiln, [], never);
    await pass(1_000);
    assert.deepEqual(ws.all().map(w => w.id).sort(), ["w1", "w5"]);
    await ws.stop(); await k.stop(); end();
  });
});

test("a-second-host-draws-only-its-own-rows: a Read waiting for its host is sent there once that host names the agent, and nowhere else", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  for (const own of [true, false]) await withStorage(async () => {
    await harborAlone(harbor);
    const mine = own ? harbor : kiln, other = own ? kiln : harbor, sent: string[][] = []; let down = true;
    const end = mine.startLastKnownClient(), host = fakeHost(true), rpc = host.client.rpc as (c: { name: string }, i: unknown) => Promise<unknown>;
    host.client.rpc = (async (c: { name: string }, i: { agentIds: string[] }) => {
      if (c.name !== "follow.inbox-act") return rpc(c, i);
      if (down) throw new Error("down");
      sent.push(i.agentIds); return { results: i.agentIds.map(agentId => ({ agentId, ok: true, cameBack: false })) };
    }) as never;
    const inbox = mine.createInboxStore(host.client as never) as unknown as { signOff(ids: string[]): Promise<void>; recent(): unknown; stop(): void };
    await inbox.signOff(["a1"]); await settle();
    const two = await start(other, [], never);
    if (own) mine.noteLastKnownHost(HARBOR); else mine.noteFleetHost(KILN);
    down = false;
    host.push("follow.inbox-feed", own ? asks("a1", "w1", "Check the lantern") : asks("a7", "w7", "Fire the kiln"));
    await settle(); mock.timers.tick(1_000); await settle();
    assert.deepEqual([sent, !!inbox.recent()], own ? [[["a1"]], true] : [[], false]);
    inbox.stop(); await two.stop(); end();
  });
});

test("a-second-host-draws-only-its-own-rows: a workspace known only from the other host's kept rows belongs to nobody until its own host names it", { timeout: 60_000 }, async () => {
  register("./support/native/hooks.mjs", import.meta.url);
  const { createFleetSources } = await import("../client/fleet"), { FLEET_CONTRACT } = await import("../shared/sidebar-hosts");
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async () => {
    await harborAlone(harbor);
    const k = await start(kiln, [], never), h = await start(harbor, [], never);
    const copy = (c: Copy, hostId: string) => ({ key: hostId, contract: FLEET_CONTRACT, hostId, label: hostId, online: true, sources: { live: c.live, inbox: c.inbox, extras: c.extras, paseo: c.workspaces }, rpc: async () => ({}), paseo: {}, openView: () => undefined, dockSide: () => undefined }) as never;
    const lead = copy(h, HARBOR), fleet = createFleetSources(lead, [copy(k, KILN), lead], [HARBOR, KILN].map(id => ({ serverId: id, label: id, status: "online" })), []);
    // Paseo names no host for it: a background workspace.
    assert.deepEqual([fleet.ownerOf("w1")?.hostId, fleet.ownerOfAgent("a1")?.hostId, fleet.inbox.rows().length], [undefined, undefined, 0]);
    const acts = (c: Copy) => c.host.calls.filter(x => x.name === "follow.inbox-act").length;
    void Promise.resolve(fleet.inbox.signOff(["a1"])).catch(() => undefined); await settle();
    assert.equal(acts(k), 0, "kiln is asked nothing about harbor's agent");
    await k.stop(); await h.stop();
  });
});

test("a feed that answers before the copy knows its host wins; a copy that never learns its host keeps nothing", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async g => {
    harbor.clearLastKnown();
    await firstPage(harbor, kiln);
    const kept = g.localStorage.getItem(hostedKey(KILN, "workspaces"));

    const a = await start(harbor, [], never);
    const b = await start(kiln, [], never);
    try {
      b.host.push("follow.workspaces-feed", { revision: 9, full: true, workspaces: [workspace("w8", "Quarry log")], removed: [], error: null });
      mock.timers.tick(100); await settle();
      kiln.noteFleetHost(KILN);
      mock.timers.tick(10); await settle();
      assert.deepEqual(titles(b), ["Quarry log"], "the fresh answer stays");
      // Harbor's copy never learns its host this time: its keep writes nothing and leaves kiln's records alone.
      a.keep();
      assert.equal(g.localStorage.getItem(hostedKey(KILN, "workspaces")), kept, "another host's record is untouched");
      assert.ok(g.localStorage.getItem(hostedKey(HARBOR, "workspaces"))!.includes("Lantern repair"), "its own last record stands");
    } finally { await a.stop(); await b.stop(); }
  });
});

test("one host is unchanged: drawn on the first read, the same keys", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores();
  await withStorage(async g => {
    harbor.clearLastKnown();
    const a = await start(harbor, [lite("w1", "Lantern repair")], Promise.resolve());
    await settle();
    a.host.push("follow.workspaces-feed", { revision: 4, full: true, workspaces: [workspace("w1", "Lantern repair")], removed: [], error: null });
    mock.timers.tick(100); await settle();
    harbor.noteLastKnownHost(HARBOR);
    a.keep(); await a.stop();
    const keys = keysOf(g.localStorage);
    assert.ok(keys.length > 0 && keys.every(k => k.startsWith(LAST_KNOWN_PREFIX) && !isHostedKey(k) && !isFleetMarkKey(k)), "one host's keys, as before");
    assert.ok(keys.includes(LAST_KNOWN_PREFIX + "workspaces"));

    const again = await start(harbor, [], never);
    try {
      assert.deepEqual(titles(again), ["Lantern repair"], "drawn on the first read, before anything else");
    } finally { await again.stop(); }
  });
});

test("back to one host: once the other host's mark ages out the records are one host's again", { timeout: 60_000 }, async () => {
  const harbor = await bundleStores(); const kiln = await bundleStoresCopy();
  await withStorage(async g => {
    harbor.clearLastKnown();
    await firstPage(harbor, kiln);
    // Kiln is removed from Paseo. Within the age limit harbor still waits for its host, then draws its own.
    mock.timers.setTime(NOW + 3600_000);
    const a = await start(harbor, [], never);
    assert.deepEqual(titles(a), []);
    harbor.noteLastKnownHost(HARBOR); mock.timers.tick(10); await settle();
    assert.deepEqual(titles(a), ["Harbor map", "Lantern repair"]);
    a.keep(); await a.stop();
    // Days later kiln's mark is past the age limit: harbor is alone, one host again, and its keep
    // writes one host's records and drops the marker and the hosted ones.
    mock.timers.setTime(NOW + LAST_KNOWN_MAX_AGE_MS + 2 * 3600_000);
    const b = await start(harbor, [], never);
    try {
      await settle();
      b.host.push("follow.workspaces-feed", { revision: 6, full: true, workspaces: [workspace("w1", "Lantern repair")], removed: [], error: null });
      mock.timers.tick(100); await settle();
      harbor.noteLastKnownHost(HARBOR);
      b.keep();
      const keys = keysOf(g.localStorage);
      assert.ok(keys.length > 0 && keys.every(k => !isHostedKey(k) && !isFleetMarkKey(k)), "one host's records only");
    } finally { await b.stop(); }
    const c = await start(harbor, [], never);
    try { assert.deepEqual(titles(c), ["Lantern repair"], "drawn on the first read again"); }
    finally { await c.stop(); }
  });
});

test("each host keeps within its share, so two hosts fit where one host's records did", () => {
  assert.equal(hostShare(1), LAST_KNOWN_MAX_TOTAL_CHARS);
  assert.equal(hostShare(2), Math.floor(LAST_KNOWN_MAX_TOTAL_CHARS / 2));
  assert.equal(hostOfKey(hostedKey("srv:odd/one", "inbox")), "srv:odd/one");
  assert.equal(hostOfKey(LAST_KNOWN_PREFIX + "inbox"), null);
});
