// one-list-covers-every-host (invariant 356), fleet-sources-route-to-the-owner (363), a-host-label-names-only-the-others
// (364). With two hosts the sidebar view drew one section per host (#627), each taking half the height. Now the copies
// of Follow-up merge into one list: every host's rows in the same groups and sort, counts summed, a host without
// Follow-up as plain Quiet rows, and every action through the copy that owns the row. Every id and label is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { createFleetSources, fleetSourcesFor, ownerRpcFor, setFleetRouter, type FleetCopy } from "../client/fleet";
import { FLEET_CONTRACT, hostOfflineLine, labeledHosts, newestCopy } from "../shared/sidebar-hosts";
import { buildHome, homeCounts } from "../shared/home";

type Lite = { id: string; name: string; project: string | null; activityAt: string | null };
const lite = (id: string, name: string): Lite => ({ id, name, project: "acme", activityAt: "2026-12-10T09:00:00.000Z" });

/** A minimal store set for one copy: what the list reads, plus the inbox moves the menu calls. */
function fakeCopy(key: string, hostId: string, label: string, ws: Lite[], tracked: string[], agents: { agentId: string; workspaceId: string }[]) {
  const listeners = new Set<() => void>();
  let version = 0;
  const calls: string[] = [];
  const store = {
    subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
    version: () => version,
  };
  const rows = agents.map(a => ({ agentId: a.agentId, workspaceId: a.workspaceId, title: `agent ${a.agentId}`, status: "idle", needs: null, snooze: null, signedOffAt: null }));
  const live = tracked.map(id => ({ id, title: ws.find(w => w.id === id)!.name, mainAgentId: agents.find(a => a.workspaceId === id)?.agentId ?? null }));
  const sources = {
    paseo: { ...store, all: () => ws, get: (id: string) => ws.find(w => w.id === id), stop: async () => undefined },
    live: { ...store, all: () => live, get: (id: string) => live.find(w => w.id === id), archived: () => [], refresh: () => { calls.push("live.refresh"); }, nudge: () => undefined, revisionOf: () => undefined, accept: () => undefined, resync: () => undefined, stop: () => undefined },
    inbox: { ...store, enabled: () => true, data: () => null, rows: () => rows, subagents: () => ({}), overseer: () => null, refresh: () => { calls.push("inbox.refresh"); },
      signOff: async (ids: string[]) => { calls.push(`signOff:${ids.join(",")}`); }, snooze: async (ids: string[]) => { calls.push(`snooze:${ids.join(",")}`); },
      dismiss: async (id: string) => { calls.push(`dismiss:${id}`); } },
    extras: { ...store, lead: key },
  };
  const rpcCalls: unknown[] = [];
  const copy: FleetCopy = { key, contract: FLEET_CONTRACT, hostId, label, online: true, sources: sources as never,
    rpc: (async (_c: unknown, input: unknown) => { rpcCalls.push(input); return { ok: key }; }) as never, paseo: {} as never,
    openView: id => { calls.push(`openView:${id}`); }, dockSide: id => { calls.push(`dockSide:${id}`); } };
  const bump = () => { version++; for (const l of [...listeners]) l(); };
  return { copy, calls, rpcCalls, bump };
}

const alpha = fakeCopy("copy-alpha", "srv-alpha", "dev-box", [lite("wks_a1", "acme checkout"), lite("wks_a2", "acme search")], ["wks_a1", "wks_a2"], [{ agentId: "agt_a1", workspaceId: "wks_a1" }]);
const beta = fakeCopy("copy-beta", "srv-beta", "build-box", [lite("wks_b1", "acme ledger")], ["wks_b1"], [{ agentId: "agt_b1", workspaceId: "wks_b1" }]);
const hosts = [
  { serverId: "srv-alpha", label: "dev-box", status: "online" },
  { serverId: "srv-beta", label: "build-box", status: "online" },
  { serverId: "srv-gamma", label: "spare-box", status: "online" },
];
const plain = [{ hostId: "srv-gamma", workspace: lite("wks_c1", "acme sandbox") }];

test("one host: the view uses its own copy's sources, the same object as today", () => {
  const own = alpha.copy.sources;
  assert.equal(fleetSourcesFor(alpha.copy, [hosts[0]!], [alpha.copy], []), own);
  assert.equal(fleetSourcesFor(alpha.copy, [], [alpha.copy], []), own, "a Paseo without useHosts: one host, today's view");
});

test("two hosts or more: one list, every host's workspaces, rows and tracked workspaces, a plain host's in Quiet", () => {
  const fleet = createFleetSources(alpha.copy, [alpha.copy, beta.copy], hosts, plain);
  assert.deepEqual(fleet.paseo.all().map(w => w.id).sort(), ["wks_a1", "wks_a2", "wks_b1", "wks_c1"]);
  assert.deepEqual(fleet.live.all().map(w => w.id).sort(), ["wks_a1", "wks_a2", "wks_b1"]);
  assert.deepEqual(fleet.inbox.rows().map(r => r.agentId).sort(), ["agt_a1", "agt_b1"]);
  assert.equal(fleet.live.get("wks_b1")?.id, "wks_b1", "a lookup finds the owner's copy");
  // Readers memoise on what a store returns: the same list until a copy changes.
  assert.equal(fleet.inbox.rows(), fleet.inbox.rows());
  assert.equal(fleet.paseo.all(), fleet.paseo.all());
  // The model the list builds, over every host's Paseo workspaces (no tracked fixtures needed for Quiet).
  const model = buildHome({ rows: [], tracked: [], paseo: fleet.paseo.all() as never, now: Date.parse("2026-12-10T10:00:00.000Z") });
  const quiet = [...model.byKey.values()].filter(s => s.group === "quiet").map(s => s.workspaceId).sort();
  assert.deepEqual(quiet, ["wks_a1", "wks_a2", "wks_b1", "wks_c1"], "every host's workspaces in one Quiet group, the plain host's included");
  assert.equal(homeCounts(model).quiet, 4, "one set of numbers, summed over every host");
});

test("the merged stores change when any copy changes, and only then", () => {
  const fleet = createFleetSources(alpha.copy, [alpha.copy, beta.copy], hosts, plain);
  let heard = 0;
  const off = fleet.live.subscribe(() => { heard++; });
  const v0 = fleet.live.version();
  const rows0 = fleet.inbox.rows();
  beta.bump();
  assert.equal(heard, 1);
  assert.notEqual(fleet.live.version(), v0);
  assert.notEqual(fleet.inbox.rows(), rows0, "a new list once a copy moved");
  off();
});

test("an agent's actions go to the host Paseo names for its workspace, also while an older copy draws its row", async () => {
  // Beta runs an older Follow-up that draws alpha's agents too: one from its Needs you, one from its followed workspaces.
  const own = fakeCopy("copy-alpha", "srv-alpha", "dev-box", [], [], []);
  const older = fakeCopy("copy-beta", "srv-beta", "build-box", [lite("wks_a1", "acme checkout"), lite("wks_a2", "acme search")], ["wks_a2"], [{ agentId: "agt_a1", workspaceId: "wks_a1" }, { agentId: "agt_b1", workspaceId: "wks_b1" }, { agentId: "agt_b2", workspaceId: "wks_background" }]);
  (older.copy.sources.live.all()[0] as { mainAgentId: string }).mainAgentId = "agt_a2";
  const named: Record<string, string> = { wks_a1: "srv-alpha", wks_a2: "srv-alpha", wks_b1: "srv-beta" };
  const fleet = createFleetSources(own.copy, [own.copy, older.copy], hosts, [], null, false, id => named[id]);
  await fleet.inbox.snooze(["agt_a1", "agt_a2", "agt_b1", "agt_b2"], "next-event");
  // Paseo names no host for a background workspace: the copy that draws it is asked, as before.
  assert.deepEqual([own.calls, older.calls], [["snooze:agt_a1,agt_a2"], ["snooze:agt_b1,agt_b2"]]);
});

test("a Read sent past an older copy's row carries that row's seq, with mute too", async () => {
  const own = fakeCopy("copy-alpha", "srv-alpha", "dev-box", [], [], []);
  const older = fakeCopy("copy-beta", "srv-beta", "build-box", [], [], [{ agentId: "agt_a1", workspaceId: "wks_a1" }]);
  (older.copy.sources.inbox.rows()[0] as { seq: number }).seq = 1;
  const got: unknown[] = [];
  (own.copy.sources.inbox as { signOff: unknown }).signOff = async (ids: string[], options: unknown) => { got.push([ids, options]); };
  const fleet = createFleetSources(own.copy, [own.copy, older.copy], hosts, [], null, false, () => "srv-alpha");
  await fleet.inbox.signOff(["agt_a1"]); await fleet.inbox.signOff(["agt_a1"], { muteTurn: true });
  assert.deepEqual(got, [[["agt_a1"], { seqs: { agt_a1: 1 } }], [["agt_a1"], { muteTurn: true, seqs: { agt_a1: 1 } }]]);
  assert.deepEqual(older.calls, []);
});

test("every row action goes through the copy that owns the row (fleet-sources-route-to-the-owner)", async () => {
  const fleet = createFleetSources(alpha.copy, [alpha.copy, beta.copy], hosts, plain);
  await fleet.inbox.signOff(["agt_a1", "agt_b1"]);
  assert.ok(alpha.calls.includes("signOff:agt_a1") && beta.calls.includes("signOff:agt_b1"), "each agent signed off on its own host");
  assert.ok(!alpha.calls.includes("signOff:agt_b1,agt_a1") && !alpha.calls.some(c => c.includes("agt_b1")));
  await fleet.inbox.dismiss("agt_b1");
  assert.ok(beta.calls.includes("dismiss:agt_b1"));
  assert.equal(fleet.ownerOf("wks_b1"), beta.copy);
  assert.equal(fleet.ownerOf("wks_c1"), null, "a plain host has no Follow-up to act through");
  assert.equal((fleet.extras as unknown as { lead: string }).lead, "copy-alpha", "the developer-level extras come from the mounted copy");
  // RPCs a surface makes with a workspace or agent id (the row menu's send, the chips' answer) reach the owner's host.
  const off = setFleetRouter(fleet);
  try {
    assert.equal(ownerRpcFor({ workspaceId: "wks_b1" }), beta.copy.rpc);
    // A Reply and its image check name the item one and two levels down.
    assert.equal(ownerRpcFor({ target: { workspaceId: "wks_b1", key: "hold" }, words: "Wait" }), beta.copy.rpc);
    assert.equal(ownerRpcFor({ target: { kind: "reply", about: { workspaceId: "wks_b1", key: "hold" } } }), beta.copy.rpc);
    assert.equal(ownerRpcFor({ agentId: "agt_b1" }), beta.copy.rpc);
    assert.equal(ownerRpcFor({ workspaceId: "wks_a1" }), null, "the mounted copy's own rows keep its own RPCs");
    assert.equal(ownerRpcFor({}), null);
  } finally { off(); }
  assert.equal(ownerRpcFor({ workspaceId: "wks_b1" }), null, "no fleet: nothing is rerouted");
  fleet.openView("wks_b1");
  assert.ok(beta.calls.includes("openView:wks_b1"), "the workspace view opens through its owner");
});

test("a host label names every host but the one holding most of your tracked workspaces, never by route", () => {
  assert.deepEqual([...labeledHosts(hosts, new Map([["srv-alpha", 2], ["srv-beta", 1]]))].sort(), ["srv-beta", "srv-gamma"]);
  assert.deepEqual([...labeledHosts(hosts, new Map([["srv-beta", 5], ["srv-alpha", 2]]))].sort(), ["srv-alpha", "srv-gamma"]);
  assert.deepEqual([...labeledHosts([hosts[0]!], new Map([["srv-alpha", 2]]))], [], "one host: no label");
  const fleet = createFleetSources(alpha.copy, [alpha.copy, beta.copy], hosts, plain);
  const byId = new Map(fleet.paseo.all().map(w => [w.id, w]));
  assert.equal(byId.get("wks_a1")?.host, undefined, "the main host's rows carry no label");
  assert.equal(byId.get("wks_b1")?.host, "build-box");
  assert.equal(byId.get("wks_c1")?.host, "spare-box");
});

test("an offline host: its rows stay as last seen, muted, with one foot line", () => {
  const down = hosts.map(h => (h.serverId === "srv-beta" ? { ...h, status: "offline" } : h));
  const fleet = createFleetSources(alpha.copy, [alpha.copy, beta.copy], down, plain);
  assert.equal(fleet.paseo.all().find(w => w.id === "wks_b1")?.offline, true);
  assert.equal(fleet.paseo.all().find(w => w.id === "wks_a1")?.offline, undefined);
  assert.equal(hostOfflineLine("build-box", Date.parse("2026-12-10T10:42:00")), "Can't reach build-box. Showing what it had at 10:42.");
});

test("version handoff: the newest copy by semver precedence; missing or unparsable never wins; ties stay with the mounted copy", () => {
  const c = (key: string, version?: string, eligible = true) => ({ key, version, eligible });
  assert.equal(newestCopy([c("self", "2.8.0-beta.1"), c("b", "2.8.0-rc.0"), c("c", "2.8.0")], "self"), "c");
  assert.equal(newestCopy([c("self", "2.8.0-beta.1"), c("b", "2.8.0-rc.0")], "self"), "b");
  assert.equal(newestCopy([c("self", "2.8.0-beta.2"), c("b", "2.8.0-beta.10")], "self"), "b", "numeric prerelease parts compare as numbers");
  assert.equal(newestCopy([c("self", "2.8.0"), c("b", "2.8.0-rc.0")], "self"), "self");
  assert.equal(newestCopy([c("b", "2.8.0"), c("self", "2.8.0")], "self"), "self", "equal versions: the mounted copy");
  assert.equal(newestCopy([c("self", "2.8.0-beta.1"), c("b"), c("d", "next")], "self"), "self", "missing or unparsable never wins");
  assert.equal(newestCopy([c("self"), c("b", "not-a-version")], "self"), "self");
  assert.equal(newestCopy([c("self", "2.8.0-beta.1"), c("b", "3.0.0", false), c("d", "2.8.0")], "self"), "d", "a copy whose host left: the next newest");
});
