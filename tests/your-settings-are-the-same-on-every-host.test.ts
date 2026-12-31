// your-settings-are-the-same-on-every-host (AGENTS.md invariant 481). 2026-12-14, the developer: a teammate runs
// Follow-up on a laptop and a VM, each with its own settings, and asked for a sync option. Q287 = A: settings sync on
// their own, no Sync button; a one-time card when two hosts already differ. Every id and label here is invented
// (dev-box, laptop, example/app, acme/api).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import {
  SETTING_SCOPE, firstMeeting, hashValue, meetingLine, planCatchUp, syncedLine, fieldWords, kindOf, valueWords, keepSettings, differWords,
  type SyncCopy, type SyncView,
} from "../shared/settings-sync";
import { SettingsSync, agentsAdapter, documentAdapter, mapStoreAdapter, type SyncAdapter } from "../server/settings-sync";
import { AgentSettingsStore } from "../server/agent-settings";
import { chooseSettingsHost, resetSettingsSync, syncNow, useSettingsSyncState, type SettingsSyncCopy } from "../client/settings-sync";
import * as contracts from "../shared/contracts";
import { english, englishText, type Tr } from "../shared/i18n";
import { displayPreferences } from "../shared/display";
import { questionPreferences } from "../shared/questions";
import { stateSchema } from "../shared/model";
import { prWorkflowConfigSchema } from "../shared/workflows";
import { reviewerConfigSchema } from "../shared/reviewers";
import { dispatchFileSchema } from "../shared/dispatch";
import { parseAgentSettings, type AgentSettingsFile } from "../shared/agent-settings";

const NOW = Date.parse("2026-12-15T09:00:00.000Z");

// ---------- every field has a kind ----------

const FULL_AGENTS: Required<AgentSettingsFile> = { version: 1, roles: {}, enable_wait: false, enable_outside_runs: false, enable_keep_tasks: false, enable_coordination_tips: false, enable_task_links: false, enable_task_movers: false, enable_task_updates: false, task_updates: { dry_run: false }, parked_wakes: { dry_run: false }, outdated_asks: { dry_run: true }, enable_task_nudges: false, enable_landed_closes: false, landed_closes: {dry_run: false}, enable_turn_dispositions: false, turn_dispositions: {dry_run: false}, enable_parked_wakes: false, agent_messages_per_hour: 40 };
test("481: every field of every settings store has a kind, so a new setting picks one once", () => {
  const shapes: [keyof typeof SETTING_SCOPE, Record<string, unknown>][] = [
    ["display", (displayPreferences.schema as unknown as { shape: Record<string, unknown> }).shape],
    ["questions", (questionPreferences.schema as unknown as { shape: Record<string, unknown> }).shape],
    ["state", stateSchema.shape], ["prWorkflow", prWorkflowConfigSchema.shape], ["reviewers", reviewerConfigSchema.shape],
    ["dispatch", dispatchFileSchema.shape],
    // agents.json has no zod schema: a full file (Required<>, so a new field fails the typecheck here) through its parser.
    ["agents", parseAgentSettings(FULL_AGENTS).file],
  ];
  for (const [store, shape] of shapes) {
    const missing = Object.keys(shape).filter(f => !kindOf(store, f));
    assert.deepEqual(missing, [], `${store} has fields with no kind in SETTING_SCOPE: give each one`);
    const stale = Object.keys(SETTING_SCOPE[store]).filter(f => !(f in shape));
    assert.deepEqual(stale, [], `${store}'s SETTING_SCOPE names fields the store no longer has`);
  }
  // Facts about a machine and per-workspace exceptions are never copied.
  assert.equal(kindOf("state", "reportWorkspaceId"), "machine");
  assert.equal(kindOf("state", "workspaceOptOuts"), "workspace");
  assert.equal(kindOf("dispatch", "lastProjectId"), "machine");
});

// ---------- the plan ----------

const FAMILIES = ["display.home_sort", "display.language", "agents.roles", "prWorkflow.repos"];
const view = (fields: SyncView["fields"], patch: Partial<SyncView> = {}): SyncView => ({ contract: 1, fields, families: FAMILIES, tracked: 0, choice: null, ...patch });
const copy = (hostId: string, label: string, v: SyncView): SyncCopy => ({ hostId, label, view: v });

test("481: per field, the newest change wins: a sort changed on laptop and a model changed on dev-box both survive", () => {
  const dev = copy("srv-dev", "dev-box", view({ "display.home_sort": { value: "priority", at: 100, host: "srv-dev" }, "agents.roles:overseer": { value: { model: "opus" }, at: 500, host: "srv-dev" } }));
  const lap = copy("srv-lap", "laptop", view({ "display.home_sort": { value: "recent", at: 400, host: "srv-lap" }, "agents.roles:overseer": { value: { model: "sonnet" }, at: 200, host: "srv-lap" } }));
  const { writes, unsettled } = planCatchUp([dev, lap]);
  assert.deepEqual(unsettled, []);
  assert.deepEqual(writes.get("srv-dev"), { "display.home_sort": { value: "recent", at: 400, host: "srv-lap" } });
  assert.deepEqual(writes.get("srv-lap"), { "agents.roles:overseer": { value: { model: "opus" }, at: 500, host: "srv-dev" } });
});

test("481: equal values, equal newest stamps on different values, or a field one copy doesn't know write nothing (nothing ping-pongs)", () => {
  const same = planCatchUp([copy("a", "dev-box", view({ "display.home_sort": { value: "recent", at: 9, host: "a" } })), copy("b", "laptop", view({ "display.home_sort": { value: "recent", at: 3, host: "a" } }))]);
  assert.equal(same.writes.size, 0);
  const tie = planCatchUp([copy("a", "dev-box", view({ "display.home_sort": { value: "recent", at: 9, host: "a" } })), copy("b", "laptop", view({ "display.home_sort": { value: "name", at: 9, host: "b" } }))]);
  assert.equal(tie.writes.size, 0);
  const older = planCatchUp([copy("a", "dev-box", view({ "display.language": { value: "en", at: 9, host: "a" } })), copy("b", "laptop", view({}, { families: ["display.home_sort"] }))]);
  assert.equal(older.writes.size, 0, "an older Follow-up that doesn't know the field is never written");
});

test("481: a host still on the default takes yours silently; two set values with no stamps wait for the first meeting", () => {
  const fresh = planCatchUp([
    copy("a", "dev-box", view({ "display.home_sort": { value: "recent", at: 0, host: null } })),
    copy("b", "laptop", view({ "display.home_sort": { value: null, at: 0, host: null, unset: true } })),
  ]);
  assert.deepEqual(fresh.writes.get("b"), { "display.home_sort": { value: "recent", at: 0, host: null } });
  assert.deepEqual(fresh.unsettled, []);
  const copies = [
    copy("a", "dev-box", view({ "display.home_sort": { value: "recent", at: 0, host: null }, "display.language": { value: "en", at: 0, host: null } })),
    copy("b", "laptop", view({ "display.home_sort": { value: "name", at: 0, host: null }, "display.language": { value: "en", at: 0, host: null } })),
  ];
  const met = planCatchUp(copies);
  assert.equal(met.writes.size, 0, "nothing is copied until a host is picked");
  assert.deepEqual(met.unsettled.map(d => d.key), ["display.home_sort"]);
  // The pick: every copy takes the chosen host's value, stamped now from it, so the card never comes back.
  const pick = firstMeeting(copies, met.unsettled, "b", NOW);
  assert.deepEqual(pick.get("a"), { "display.home_sort": { value: "name", at: NOW, host: "b", picked: true } });
  assert.deepEqual(pick.get("b"), { "display.home_sort": { value: "name", at: NOW, host: "b", picked: true } });
});

test("481: the words", () => {
  assert.equal(meetingLine(["dev-box", "laptop"], 6), "dev-box and laptop have 6 settings set differently.");
  assert.equal(meetingLine(["dev-box", "laptop"], 1), "dev-box and laptop have 1 setting set differently.");
  assert.deepEqual([keepSettings("dev-box"), keepSettings("laptop")], ["Keep dev-box's settings", "Keep laptop's settings"], "every host's button is worded the same");
  assert.deepEqual(differWords([[{ login: "alice" }], [{ login: "bob" }]]), ["alice", "bob"]);
  assert.deepEqual(differWords([{ model: "opus" }, { model: "sonnet" }]), ["set differently", "set differently"], "values that would read the same never look equal");
  assert.deepEqual(syncedLine({ synced: ["dev-box", "laptop"], older: [], offline: [] }), { title: "Follow-up on dev-box and laptop", same: "Settings are the same on both.", notes: [], lines: ["Settings are the same on both."] });
  assert.equal(syncedLine({ synced: ["dev-box", "laptop", "tablet-box"], older: [], offline: [] })!.same, "Settings are the same on all 3.");
  assert.equal(syncedLine({ synced: ["dev-box", "laptop", "tablet-box"], older: [], offline: [] })!.title, "Follow-up on dev-box, laptop and tablet-box");
  assert.deepEqual(syncedLine({ synced: ["dev-box", "laptop"], older: ["tablet-box"], offline: ["laptop"] })!.lines, [
    "Settings are the same on dev-box and laptop.",
    "tablet-box runs an older Follow-up: update it to keep its settings the same.",
    "laptop is offline; it gets your changes when it's back.",
  ]);
  assert.equal(syncedLine({ synced: ["dev-box"], older: [], offline: [] }), null, "one host: no line");
  // Every synced field has its own name in the text layer (no humanized key reaches the card).
  const names = englishText().settings.sync.field as Record<string, Record<string, string>>;
  for (const [store, fields] of Object.entries(SETTING_SCOPE)) for (const [field, kind] of Object.entries(fields as Record<string, string>)) {
    if ((kind !== "yours" && kind !== "project") || (store === "agents" && field === "roles")) continue;
    assert.ok(names[store]?.[field], `${store}.${field} has its name in shared/text/settings.ts (settings.sync.field)`);
  }
  const fr: Tr = (k, v) => `«${english(k, v)}»`;
  assert.equal(keepSettings("laptop", fr), "«Keep laptop's settings»", "the card's words come from the Tr it is given");
  assert.equal(meetingLine(["dev-box", "laptop"], 2, fr).startsWith("«"), true);
  assert.equal(fieldWords("prWorkflow.repos:example/app"), "Pull requests · Workflow · example/app");
  assert.equal(fieldWords("agents.roles:overseer"), "Agents · Assistant");
  // See what differs names people, never "custom" for a list of reviewers.
  assert.equal(valueWords([{ login: "alice", name: null }, { login: "bob", name: "Bob B" }]), "alice, Bob B");
  assert.equal(valueWords(["a", "b", "c", "d"]), "a, b, c +1");
  assert.equal(valueWords([]), "none");
  assert.equal(valueWords({ model: "opus" }), "custom");
});

// ---------- the worker ----------

/** A host settings document in memory, written as Paseo's settings RPC writes it (a revision per write). */
function memoryDoc(initial: Record<string, unknown> = {}) {
  let values = { ...initial }, revision = 0;
  return {
    get values() { return values; },
    set(patch: Record<string, unknown>) { values = { ...values, ...patch }; revision++; },
    async read() { return { revision: String(revision), values: displayPreferences.schema.parse(values) as Record<string, unknown> }; },
    async write(rev: string, next: Record<string, unknown>) { if (rev !== String(revision)) throw new Error("conflict"); values = { ...next }; revision++; },
  };
}
function memoryFile<T extends Record<string, unknown>>(initial: T) {
  let file = structuredClone(initial);
  return { get file() { return file; }, read: async () => structuredClone(file), mutate: async (fn: (f: T) => void) => { const next = structuredClone(file); fn(next); file = next; } };
}
const DISPLAY_DEFAULTS = displayPreferences.schema.parse({}) as Record<string, unknown>;

async function host(t: { after(fn: () => void): void }, id: string, label: string, clock: { now: number }, display: Record<string, unknown> = {}, reviewers: Record<string, unknown> = {}) {
  const dir = await tempDir(t, `fu-settings-${label}-`);
  const doc = memoryDoc(display);
  const rev = memoryFile({ version: 1, repos: reviewers, defaults: [], migratedAt: null } as Record<string, unknown>);
  const adapters: SyncAdapter[] = [
    documentAdapter("display", doc, DISPLAY_DEFAULTS),
    mapStoreAdapter("reviewers", { read: rev.read as never, mutate: rev.mutate as never, defaults: { defaults: [] }, maps: ["repos"] }),
  ];
  const sync = trackPersistence(dir, new SettingsSync({ directory: dir, adapters, here: () => id, tracked: async () => (label === "dev-box" ? 4 : 1), now: () => clock.now }));
  // The copy the app holds: its RPCs run this host's handlers, as each host's own copy does.
  const rpc = (async (contract: { name: string }, input: any) => {
    if (contract.name === contracts.settingsSyncRpc.name) return sync.view();
    if (contract.name === contracts.settingsSyncApplyRpc.name) { const written = await sync.apply(input.fields); if (input.summary) sync.setSummary(input.summary); if (input.doneChoice !== undefined) await sync.clearChoice(input.doneChoice); return { written }; }
    if (contract.name === contracts.settingsUseHostRpc.name) { const s = await sync.summary(); const pick = s!.hosts.find(h => h.id === input.host || h.label === input.host)!; await sync.choose(pick.id, "developer"); return {}; }
    throw new Error(`no handler ${contract.name}`);
  }) as unknown as SettingsSyncCopy["rpc"];
  return { id, label, doc, rev, sync, copy: { hostId: id, label, online: true, rpc } as SettingsSyncCopy };
}

test("481: the worker stamps what was there as unstamped, then every change with when and where; a write keeps the stamp it carried", async t => {
  const clock = { now: NOW };
  const dev = await host(t, "srv-dev", "dev-box", clock, { home_sort: "recent" });
  const first = await dev.sync.view();
  assert.deepEqual(first.fields["display.home_sort"], { value: "recent", at: 0, host: null });
  assert.equal(first.fields["display.language"], undefined, "a field at its default with no history isn't listed");
  clock.now += 60_000;
  dev.doc.set({ home_sort: "name" }); // the screen, an agent's set_display or a hand edit: every path counts
  assert.equal(await dev.sync.observe(), true);
  assert.deepEqual((await dev.sync.view()).fields["display.home_sort"], { value: "name", at: NOW + 60_000, host: "srv-dev" });
  // An older stamp never overwrites a newer one; a newer one lands and keeps its own stamp (no restamp: no ping-pong).
  assert.deepEqual(await dev.sync.apply({ "display.home_sort": { value: "priority", at: NOW, host: "srv-lap" } }), []);
  assert.deepEqual(await dev.sync.apply({ "display.home_sort": { value: "priority", at: NOW + 90_000, host: "srv-lap" } }), ["display.home_sort"]);
  assert.equal(dev.doc.values.home_sort, "priority");
  assert.equal(await dev.sync.observe(), false, "a field the sync wrote isn't a local change");
  assert.deepEqual((await dev.sync.view()).fields["display.home_sort"], { value: "priority", at: NOW + 90_000, host: "srv-lap" });
  // A removed entry is a change too: it reaches the others as unset.
  await dev.sync.apply({ "reviewers.repos:example/app": { value: ["alice"], at: NOW + 100_000, host: "srv-lap" } });
  assert.deepEqual(dev.rev.file.repos, { "example/app": ["alice"] });
  clock.now += 120_000;
  await dev.rev.mutate(f => { f.repos = {}; });
  await dev.sync.observe();
  assert.deepEqual((await dev.sync.view()).fields["reviewers.repos:example/app"], { value: null, at: clock.now, host: "srv-dev", unset: true });
});

test("481: two hosts through the app: changes converge both ways, the first meeting waits for one pick, and agents read it", async t => {
  resetSettingsSync();
  t.after(() => resetSettingsSync());
  const clock = { now: NOW };
  // Both saved settings before 2.9: home_sort differs (the card), language only on dev-box (laptop takes it silently).
  const dev = await host(t, "srv-dev", "dev-box", clock, { home_sort: "recent", language: "en" });
  const lap = await host(t, "srv-lap", "laptop", clock, { home_sort: "name" });
  const g = globalThis as { __followUpSettingsSync?: { copies: SettingsSyncCopy[] } };
  await syncNow(clock.now); // creates the shared state
  g.__followUpSettingsSync!.copies = [dev.copy, lap.copy];
  await syncNow(clock.now);
  assert.equal(lap.doc.values.language, "en", "a host still on the default takes yours silently");
  assert.equal(dev.doc.values.home_sort, "recent", "nothing is copied before the pick");
  assert.equal(lap.doc.values.home_sort, "name");
  const state = (globalThis as unknown as { __followUpSettingsSync: { state: ReturnType<typeof useSettingsSyncState> } }).__followUpSettingsSync.state;
  assert.deepEqual(state.unsettled.map(d => d.key), ["display.home_sort"]);
  assert.deepEqual(state.offer.map(o => o.label), ["dev-box", "laptop"], "the host with most tracked workspaces first");
  // Agents read the same through settings_hosts (the summary the app handed each copy).
  const summary = await lap.sync.summary();
  assert.deepEqual(summary!.differ.map(d => [d.setting, d.values.map(v => `${v.host}: ${v.value}`)]), [["Display · Home's order", ["dev-box: recent", "laptop: name"]]]);
  // The pick (the card's button, or use_host_settings): laptop's everywhere.
  clock.now += 1000;
  await chooseSettingsHost("srv-lap", clock.now);
  assert.equal(dev.doc.values.home_sort, "name");
  assert.deepEqual((globalThis as unknown as { __followUpSettingsSync: { state: { unsettled: unknown[] } } }).__followUpSettingsSync.state.unsettled, [], "the card is gone for good");
  assert.equal(await lap.sync.choice(), null, "the choice is carried out once");
  // From now on a change on either host reaches the other: an agent's set_display on laptop, a click on dev-box.
  clock.now += 60_000; lap.doc.set({ home_sort: "priority" }); await lap.sync.observe();
  clock.now += 60_000; await dev.rev.mutate(f => { f.repos = { "example/app": ["alice"] }; }); await dev.sync.observe();
  (g.__followUpSettingsSync as unknown as { views: Map<string, unknown> }).views.clear(); // no feeds here: read again
  await syncNow(clock.now);
  assert.equal(dev.doc.values.home_sort, "priority");
  assert.deepEqual(lap.rev.file.repos, { "example/app": ["alice"] });
  // Settled: another pass writes nothing.
  (g.__followUpSettingsSync as unknown as { views: Map<string, unknown> }).views.clear();
  const before = [hashValue(dev.doc.values), hashValue(lap.doc.values)];
  await syncNow(clock.now);
  assert.deepEqual([hashValue(dev.doc.values), hashValue(lap.doc.values)], before);
});

test("481: one host: no catch-up, no card, no line", async t => {
  resetSettingsSync();
  t.after(() => resetSettingsSync());
  const clock = { now: NOW };
  const dev = await host(t, "srv-dev", "dev-box", clock, { home_sort: "recent" });
  const g = globalThis as { __followUpSettingsSync?: { copies: SettingsSyncCopy[]; state: { synced: unknown[]; unsettled: unknown[] } } };
  await syncNow(clock.now);
  g.__followUpSettingsSync!.copies = [dev.copy];
  await syncNow(clock.now);
  assert.deepEqual(g.__followUpSettingsSync!.state.synced, []);
  assert.equal(await dev.sync.summary(), null, "nothing is handed to a lone host");
});

test("a-stopped-task-wakes-nobody: an older host's saved switch is neither taken nor offered, and holds up no other setting", async t => {
  const dir = await tempDir(t, "fu-old-switch-"); const clock = { now: NOW };
  const old = { enable_task_wakes: false, task_wakes: { dry_run: false } };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 1, roles: {}, ...old, enable_task_nudges: false }));
  // What 2.11 kept of its own settings: the switch was changed here, so it has a stamp.
  await writeFile(join(dir, "settings-sync.json"), JSON.stringify({ version: 1, baselined: true, choice: null, summary: null, fields: { "agents.enable_task_wakes": { h: hashValue(false), at: NOW - 5, host: "srv-dev" }, "agents.enable_task_nudges": { h: hashValue(false), at: NOW - 5, host: "srv-dev" } } }));
  const agents = trackPersistence(dir, new AgentSettingsStore(dir));
  const sync = trackPersistence(dir, new SettingsSync({ directory: dir, adapters: [agentsAdapter(agents as never)], here: () => "srv-dev", tracked: async () => 1, now: () => clock.now }));
  const mine = await sync.view();
  assert.deepEqual([mine.fields["agents.enable_task_nudges"], mine.families.filter(f => /task_wakes/.test(f))], [{ value: false, at: NOW - 5, host: "srv-dev" }, []]);
  // The older host turned its switch on again and changed another setting: only the other one crosses, and nothing is asked.
  const older = view({ "agents.enable_task_wakes": { value: null, at: NOW + 9, host: "srv-lap", unset: true }, "agents.task_wakes": { value: { per_hour: 5 }, at: NOW + 9, host: "srv-lap" }, "agents.enable_task_links": { value: false, at: NOW + 9, host: "srv-lap" } }, { families: [...mine.families, "agents.enable_task_wakes", "agents.task_wakes"] });
  const { writes, unsettled } = planCatchUp([copy("srv-dev", "dev-box", mine), copy("srv-lap", "laptop", older)]);
  assert.deepEqual([[...writes.keys()].sort(), Object.keys(writes.get("srv-dev")!), Object.keys(writes.get("srv-lap")!), unsettled], [["srv-dev", "srv-lap"], ["agents.enable_task_links"], ["agents.enable_task_nudges"], []]);
  assert.deepEqual(await sync.apply({ ...writes.get("srv-dev")!, "agents.enable_task_wakes": { value: false, at: NOW + 9, host: "srv-lap" }, "agents.task_wakes": { value: { per_hour: 5 }, at: NOW + 9, host: "srv-lap" } }), ["agents.enable_task_links"]);
  await agents.setTaskMovers(false); await agents.flush();
  assert.deepEqual(JSON.parse(await readFile(join(dir, "agents.json"), "utf8")), { version: 1, roles: {}, enable_task_links: false, enable_task_nudges: false, enable_task_movers: false });
});

test("481: every agents.json switch and the load threshold travel between hosts (a switch off on one host is off on the other)", async () => {
  const file: Record<string, unknown> = { roles: {} };
  const set = (field: string) => async (v: unknown) => { if (v === true || v === null) delete file[field]; else file[field] = v; };
  const store = {
    load: async () => ({ file: file as never }), save: async () => undefined,
    setWait: set("enable_wait"), setOutsideRuns: set("enable_outside_runs"), setCoordinationTips: set("enable_coordination_tips"),
    setTaskLinks: set("enable_task_links"), setTaskMovers: set("enable_task_movers"), setAgentMessagesPerHour: set("agent_messages_per_hour"),
    setKeepTasks: set("enable_keep_tasks"),
    setParkedWakes: set("enable_parked_wakes"),
    setTurnDispositions: set("enable_turn_dispositions"),
    setTurnDispositionSettings: async (v: unknown) => { if (v === null) delete file.turn_dispositions; else file.turn_dispositions = { ...(file.turn_dispositions as object ?? {}), ...(v as object) }; },
    setTaskUpdates: set("enable_task_updates"),
    setTaskUpdateSettings: async (v: unknown) => { if (v === null) delete file.task_updates; else file.task_updates = v; },
    setParkedWakeSettings: async (v: unknown) => { if (v === null) delete file.parked_wakes; else file.parked_wakes = v; },
    setOutdatedAskSettings: async (v: unknown) => { if (v === null) delete file.outdated_asks; else file.outdated_asks = v; },
    setLandedCloses: set("enable_landed_closes"),
    setLandedCloseSettings: async (v: unknown) => { if (v === null) delete file.landed_closes; else file.landed_closes = { ...(file.landed_closes as object ?? {}), ...(v as object) }; },
    setTaskNudges: set("enable_task_nudges"),
  };
  const adapter = agentsAdapter(store);
  for (const field of Object.keys(SETTING_SCOPE.agents)) if (field !== "version") assert.ok(adapter.families.some(f => f.startsWith(`agents.${field}`)), `agents.${field} is synced`);
  await adapter.write({ "agents.enable_task_movers": false, "agents.agent_messages_per_hour": 30 });
  assert.deepEqual(file, { roles: {}, enable_task_movers: false, agent_messages_per_hour: 30 });
  const read = await adapter.read();
  assert.equal(read["agents.enable_task_movers"], false);
  assert.equal(read["agents.enable_task_links"], undefined);
  assert.equal(read["agents.agent_messages_per_hour"], 30);
  await adapter.write({ "agents.enable_task_movers": undefined });
  assert.equal(file.enable_task_movers, undefined, "back on");
  // Landed closes: the other host's settings replace this host's whole, and none means the defaults.
  const raw = file as Record<string, unknown>;
  raw.landed_closes = { settle_hours: 5 };
  await adapter.write({ "agents.landed_closes": { dry_run: false } });
  assert.deepEqual(raw.landed_closes, { dry_run: false });
  assert.deepEqual((await adapter.read())["agents.landed_closes"], { dry_run: false });
  await adapter.write({ "agents.landed_closes": undefined });
  assert.equal(raw.landed_closes, undefined, "back to the defaults");
  // A host on an older version still offers the stopped-task wake's settings: this one takes none of them.
  assert.ok(!adapter.families.some(f => /task_wakes/.test(f)));
  await adapter.write({ "agents.enable_task_wakes": false, "agents.task_wakes": { dry_run: false } });
  assert.deepEqual(file, { roles: {}, agent_messages_per_hour: 30 });
});
