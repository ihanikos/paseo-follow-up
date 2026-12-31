import test, { mock } from "node:test";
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
