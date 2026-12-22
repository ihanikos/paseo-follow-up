// a-host-filter-narrows-every-list (invariant 414). With two hosts or more, Display has a Host filter beside Project and
// Labels, saved as `home_view.hosts` (labels as the app names hosts), tested by the one filter rule
// (`filterKeeps`, invariant 354) against every row's `hostName` (client/fleet.ts). With one host nothing changes and the
// Host row doesn't show. The Display menu's rows sit in three plain sections. Every host, project and id is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { arrangeHome, arrangedCounts, DEFAULT_HOME_VIEW, detailsValue, DISPLAY_SECTIONS, parseHomeView, SHOW_ITEMS, type HomeView } from "../shared/home-arrange";
import { filterKeeps, filterName, filterOf, filterOn, narrowParts, unfiltered } from "../shared/filters";
import { GROUP_TITLE, HOME_GROUPS, type HomeModel, type PaseoWorkspaceLite, type Workstream } from "../shared/home";
import { displayPreferences } from "../shared/display";
import { createFleetSources, type FleetCopy } from "../client/fleet";
import { FLEET_CONTRACT } from "../shared/sidebar-hosts";

const row = (id: string, group: Workstream["group"], project: string): Workstream =>
  ({ key: `ws:${id}`, agentId: `ag-${id}`, workspaceId: id, title: `T ${id}`, agent: null, project, group, tier: 2, icon: "Circle", tone: "muted", line: "", word: null, badges: [], pr: null, at: null, readyToArchive: false, sig: id }) as Workstream;
const model = (rows: Workstream[]): HomeModel => {
  const groups = HOME_GROUPS.map(id => ({ id, title: GROUP_TITLE[id], items: rows.filter(r => r.group === id) })).filter(g => g.items.length);
  return { groups, needs: rows.filter(r => r.group === "needs").length, running: 0, byKey: new Map(rows.map(r => [r.key, r])), hold: null, sort: "priority", rankedAt: null } as HomeModel;
};
// Three invented hosts: dev-box (d*), laptop (l*), build-box (b*). Projects example/app and example/web.
const rows = [
  row("d1", "needs", "example/app"), row("d2", "running", "example/web"), row("l1", "needs", "example/app"),
  row("l2", "needs", "example/web"), row("l3", "quiet", "example/app"), row("b1", "waiting", "example/web"),
];
const HOST: Record<string, string> = { d: "dev-box", l: "laptop", b: "build-box" };
const fleetFacts = (id: string): PaseoWorkspaceLite => ({ id, name: id, project: rows.find(r => r.workspaceId === id)?.project ?? null, activityAt: null, labels: [], hostName: HOST[id[0]!] });
const oneHostFacts = (id: string): PaseoWorkspaceLite => ({ ...fleetFacts(id), hostName: undefined });
const view = (patch: Partial<HomeView> = {}): HomeView => ({ ...DEFAULT_HOME_VIEW, ...patch });
const kept = (v: HomeView, facts = fleetFacts) => arrangeHome(model(rows), v, facts).byGroup.flatMap(g => g.items.map(s => s.workspaceId)).sort();

test("filterKeeps: hosts combine with projects and labels; an unknown host keeps (invariant 7)", () => {
  assert.equal(filterKeeps(view({ hosts: ["laptop"] }), { project: "example/app", hostName: "laptop" }), true);
  assert.equal(filterKeeps(view({ hosts: ["laptop"] }), { project: "example/app", hostName: "dev-box" }), false);
  assert.equal(filterKeeps(view({ hosts: ["laptop", "dev-box"] }), { project: "example/app", hostName: "dev-box" }), true);
  assert.equal(filterKeeps(view({ hosts: ["laptop"], projects: ["example/web"] }), { project: "example/app", hostName: "laptop" }), false, "host and project combine");
  assert.equal(filterKeeps(view({ hosts: ["laptop"], projects: ["example/web"] }), { project: "example/web", hostName: "laptop" }), true);
  assert.equal(filterKeeps(view({ hosts: ["laptop"] }), { project: "example/app" }), true, "a surface that doesn't know the host (one host, a host's own tools) isn't narrowed by it");
  assert.equal(filterKeeps(view({ hosts: ["laptop"] }), { project: "example/app", hostName: null }), false, "a known-missing host is outside");
  assert.equal(filterKeeps({ projects: ["example/app"], labels: [] }, { project: "example/app", hostName: "laptop" }), true, "a view saved before hosts existed still reads");
});

test("a host filter: the list keeps that host's rows, and its Needs you plus elsewhere is every Needs-you row", () => {
  const m = model(rows);
  assert.deepEqual(kept(view({ hosts: ["laptop"] })), ["l1", "l2", "l3"]);
  assert.deepEqual(kept(view({ hosts: ["laptop"], projects: ["example/app"] })), ["l1", "l3"]);
  assert.deepEqual(kept(view({ hosts: ["dev-box", "build-box"] })), ["b1", "d1", "d2"]);
  const all = arrangedCounts(m, arrangeHome(m, view(), fleetFacts)).needs;
  for (const hosts of [["laptop"], ["dev-box"], ["build-box"], ["laptop", "dev-box"]]) {
    const a = arrangeHome(m, view({ hosts }), fleetFacts);
    assert.equal(arrangedCounts(m, a).needs + a.outsideFilter, all, hosts.join(","));
    // The list keeps exactly what filterKeeps keeps: the one test (invariant 354).
    const listed = new Set(a.byGroup.flatMap(g => g.items.map(s => s.workspaceId)));
    for (const r of rows) assert.equal(listed.has(r.workspaceId), filterKeeps(view({ hosts }), fleetFacts(r.workspaceId!)), `${r.workspaceId} under ${hosts}`);
  }
  assert.equal(arrangeHome(m, view({ hosts: ["dev-box"] }), fleetFacts).outsideFilter, 2, "laptop's two asks wait elsewhere");
});

test("the list names its hosts only with two or more; one host offers none and a saved host filter hides nothing", () => {
  assert.deepEqual(arrangeHome(model(rows), view(), fleetFacts).hosts, ["build-box", "dev-box", "laptop"]);
  assert.deepEqual(arrangeHome(model(rows), view(), oneHostFacts).hosts, []);
  assert.deepEqual(kept(view({ hosts: ["laptop"] }), oneHostFacts), rows.map(r => r.workspaceId).sort(), "one host: nothing to narrow by");
});

test("each filter is named on the line, Clear clears them all, and agents read them", () => {
  assert.equal(filterOn(view({ hosts: ["laptop"] })), true);
  assert.equal(filterName(view({ hosts: ["laptop"], projects: ["example/app"] })), "Project: example/app · Host: laptop");
  assert.deepEqual(narrowParts(view({ hosts: ["laptop"] })), ["Host: laptop"]);
  assert.deepEqual(unfiltered(view({ hosts: ["laptop"], projects: ["example/app"], labels: ["billing"] })), view(), "End clears hosts too");
  assert.deepEqual(filterOf(view({ hosts: ["laptop"] })), { hosts: ["laptop"], projects: [], labels: [], name: "Host: laptop" });
});

test("home_view.hosts is a Display field set_display can write; a view saved without it reads as no host filter", async () => {
  const parsed = displayPreferences.schema.parse({ home_view: { hosts: ["laptop"] } }) as { home_view: HomeView };
  assert.deepEqual(parsed.home_view.hosts, ["laptop"]);
  assert.deepEqual(parseHomeView({ projects: ["example/app"] }).hosts, []);
  const tool = await readFile(new URL("../server/mcp.mjs", import.meta.url), "utf8");
  assert.match(tool, /hosts: \[\\"laptop\\"\]/, "set_display's description says how to filter to a host");
});

/** A copy with just enough stores for the merged Paseo list. */
function copy(key: string, hostId: string, label: string, ids: string[]): FleetCopy {
  const store = { subscribe: () => () => undefined, version: () => 0 };
  const ws = ids.map(id => ({ id, name: id, project: "example/app", activityAt: null }));
  const sources = {
    paseo: { ...store, all: () => ws, get: (id: string) => ws.find(w => w.id === id) },
    live: { ...store, all: () => ids.map(id => ({ id })), get: () => undefined, archived: () => [] },
    inbox: { ...store, rows: () => [], subagents: () => ({}) },
    extras: { ...store },
  };
  return { key, contract: FLEET_CONTRACT, hostId, label, online: true, sources: sources as never, rpc: (async () => null) as never, paseo: {} as never, openView: () => undefined, dockSide: () => undefined };
}

test("the merged list gives every row its host's name, the main host's too, while the shown label stays the others' only", () => {
  const hosts = [{ serverId: "srv-d", label: "dev-box", status: "online" }, { serverId: "srv-l", label: "laptop", status: "online" }, { serverId: "srv-b", label: "build-box", status: "online" }];
  const d = copy("copy-d", "srv-d", "dev-box", ["d1", "d2"]), l = copy("copy-l", "srv-l", "laptop", ["l1"]);
  const fleet = createFleetSources(d, [d, l], hosts, [{ hostId: "srv-b", workspace: { id: "b1", name: "b1", project: "example/web", activityAt: null } }]);
  const byId = new Map(fleet.paseo.all().map(w => [w.id, w]));
  assert.deepEqual(["d1", "l1", "b1"].map(id => byId.get(id)?.hostName), ["dev-box", "laptop", "build-box"]);
  assert.equal(byId.get("d1")?.host, undefined, "the main host's rows still show no label (invariant 364)");
  assert.equal(byId.get("l1")?.host, "laptop");
  assert.equal(fleet.paseo.get("l1")?.hostName, "laptop");
});

test("the Display menu: three plain sections, the filters first, plain values", async () => {
  assert.deepEqual([...DISPLAY_SECTIONS], ["Which workspaces", "Arrange", "Each row"]);
  assert.equal(detailsValue([...SHOW_ITEMS]), "All");
  assert.equal(detailsValue(["pr", "labels", "time"]), "PR, Labels, Time");
  assert.equal(detailsValue([]), "None");
  const src = await readFile(new URL("../client/home-chrome.tsx", import.meta.url), "utf8");
  // A row and its submenu share one title (`title.host`): read each back to its text key.
  const titles = new Map([...src.slice(src.indexOf("const title: Record<DisplayPage, string>")).split("};")[0]!.matchAll(/(\w+): tr\(("home\.displayMenu\.\w+")\)/g)].map(m => [m[1]!, m[2]!]));
  const start = src.indexOf("default: return <>");
  assert.ok(start >= 0 && titles.size === 8, "the root page and its eight titles are found");
  const root = src.slice(start, src.indexOf("</>;", start)).replace(/\btitle\.(\w+)/g, (_, k: string) => `tr(${titles.get(k)})`);
  const order = ["DISPLAY_SECTIONS[0]", "\"home.displayMenu.project\"", "\"home.displayMenu.host\"", "\"home.displayMenu.labels\"", "\"home.displayMenu.active\"", "\"home.displayMenu.background\"", "DISPLAY_SECTIONS[1]", "\"home.displayMenu.groupBy\"", "\"home.displayMenu.sortBy\"", "DISPLAY_SECTIONS[2]", "\"home.displayMenu.title\"", "\"home.displayMenu.details\""];
  const at = order.map(k => root.indexOf(k));
  assert.ok(at.every(n => n >= 0), `every row is on the root page: ${order.filter((_, n) => at[n]! < 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "rows in their sections' order");
  assert.ok(!/"Show background"|"Grouping"|"Focus"/.test(root), "the old labels are gone");
  assert.match(src, /filterPage\(title\.host, tr\("home\.displayMenu\.allHosts"\), "hosts", hostChoices\)/, "the Host page lists hosts");
  assert.match(src, /hosts\.length > 1 \|\| view\.hosts\.length > 0/, "the Host row shows with two or more hosts, or while one is picked");
  for (const f of ["../client/home.tsx", "../client/sidebar-view.tsx"]) {
    assert.match(await readFile(new URL(f, import.meta.url), "utf8"), /hosts=\{arranged\.hosts\}/, `${f} hands the menu its hosts`);
  }
});
