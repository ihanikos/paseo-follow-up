// Invariant 1301 (`paseo-s-sidebar-comes-back`): the Pull requests page closes Paseo's sidebar while it is open, and opens
// again only what it closed itself. A made-up app stands in for Paseo: one button, one remembered open/closed state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { documentAdapter, SettingsSync } from "../server/settings-sync";
import { displayPreferences } from "../shared/display";
import { planCatchUp } from "../shared/settings-sync";
import { hidesSidebar, SidebarHold, type SidebarPage } from "../shared/sidebar-hold";
import { mergeViewChoices, viewChoice } from "../shared/view-choices";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

/** Paseo as this sees it. `reload` starts a new page over the same device storage and the same remembered sidebar. */
function app(open = true) {
  const s = { open, presses: 0, button: true, says: true, wide: true, kept: false, watchers: new Set<() => void>(), soon: [] as (() => void)[] };
  const page: SidebarPage = {
    button: () => s.button && s.says ? { open: s.open, press: () => { s.presses++; toggle(); } } : null,
    wide: () => s.wide,
    watch: f => { s.watchers.add(f); return () => { s.watchers.delete(f); }; },
    soon: f => { s.soon.push(f); },
    kept: { get: () => s.kept, set: on => { s.kept = on; } },
  };
  const changed = () => { for (const f of [...s.watchers]) f(); };
  const toggle = () => { s.open = !s.open; changed(); };
  const settle = () => { for (const f of s.soon.splice(0)) f(); };
  let hold = new SidebarHold(page);
  return { s, changed, person: toggle, settle, hold: () => hold, reload: () => { s.watchers.clear(); s.soon.length = 0; hold = new SidebarHold(page); return hold; } };
}

test("opening the page closes an open sidebar, and leaving opens it again", () => {
  const a = app(), leave = a.hold().enter();
  assert.equal(a.s.open, false);
  leave(); leave(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses, a.s.kept, a.s.watchers.size], [true, 2, false, 0], "back, and nothing is left watching");
});

test("a sidebar the person had closed is never touched", () => {
  const a = app(false), leave = a.hold().enter();
  leave(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses], [false, 0]);
});

test("a sidebar the person opens on the page is theirs for that visit, closed again or not; the next visit starts anew", () => {
  for (const closesAgain of [false, true]) {
    const a = app(), leave = a.hold().enter();
    a.person();
    assert.equal(a.s.open, true, "left alone");
    if (closesAgain) a.person();
    leave(); a.settle();
    assert.deepEqual([a.s.open, a.s.presses], [!closesAgain, 1], "as the person left it");
    if (!closesAgain) { a.hold().enter(); assert.equal(a.s.open, false); }
  }
});

test("no button, one that doesn't say, or a phone's width: nothing happens", () => {
  for (const off of ["button", "says", "wide"] as const) {
    const a = app(); a.s[off] = false;
    const leave = a.hold().enter(); leave(); a.settle();
    assert.deepEqual([a.s.open, a.s.presses, a.s.watchers.size], [true, 0, 0], off);
  }
});

test("a screen without the button, or a narrow window, waits: the sidebar opens once it can", () => {
  for (const off of ["button", "wide"] as const) {
    const a = app(), leave = a.hold().enter();
    a.s[off] = false; leave(); a.settle(); a.changed();
    assert.equal(a.s.open, false, off);
    a.s[off] = true; a.changed();
    assert.deepEqual([a.s.open, a.s.watchers.size], [true, 0], off);
  }
});

test("another host's copy, or the page drawn anew, takes over without a flicker", () => {
  const a = app(), leave = a.hold().enter();
  leave(); const second = a.hold().enter(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses], [false, 1]);
  second(); a.settle();
  assert.equal(a.s.open, true);
  const x = a.hold().enter(), y = a.hold().enter();
  x(); a.settle(); assert.equal(a.s.open, false, "one is still up");
  y(); a.settle(); assert.equal(a.s.open, true);
});

test("a reload never leaves the sidebar closed for good, on the page or elsewhere", () => {
  const a = app(); a.hold().enter();
  const leave = a.reload().enter();
  assert.deepEqual([a.s.open, a.s.presses], [false, 1], "back on the page: still closed, and still owed");
  leave(); a.settle();
  assert.equal(a.s.open, true);
  const b = app(); b.hold().enter();
  b.s.button = false; b.reload().restore(); // elsewhere, before Paseo drew its button
  b.s.button = true; b.changed();
  assert.deepEqual([b.s.open, b.s.kept], [true, false]);
  const c = app(false); c.reload().restore();
  assert.equal(c.s.open, false, "a start owes nothing Follow-up didn't close");
});

// 2026-12-27, on by default: "make that the default".
test("never chosen, the page hides the sidebar; not before the settings are read, and never on a phone", () => {
  const read = (view_choices: unknown) => viewChoice({ view_choices }, "prs_sidebar") ?? null;
  assert.equal(hidesSidebar({ can: true, known: true, choice: read({}) }), true);
  assert.equal(hidesSidebar({ can: true, known: true, choice: read({ prs_sidebar: "hidden" }) }), true);
  assert.equal(hidesSidebar({ can: true, known: true, choice: read({ prs_sidebar: "shown" }) }), false);
  for (const choice of [null, "hidden", "shown"]) {
    assert.equal(hidesSidebar({ can: true, known: false, choice }), null, "nothing moves before the choice is known");
    assert.equal(hidesSidebar({ can: false, known: true, choice }), false, "no such sidebar on a phone");
  }
});

test("turned off is a saved choice, so it is still off after a reload; forgetting it goes back to the default by name", () => {
  const off = mergeViewChoices({ prs_group: "stack" }, { prs_sidebar: "shown" });
  assert.deepEqual(off, { prs_group: "stack", prs_sidebar: "shown" });
  const reloaded = displayPreferences.schema.parse(JSON.parse(JSON.stringify({ view_choices: off })));
  assert.equal(viewChoice(reloaded, "prs_sidebar"), "shown");
  assert.deepEqual(mergeViewChoices(off, { prs_view: "stats" }), { prs_group: "stack", prs_view: "stats", prs_sidebar: "shown" }, "another choice keeps it");
  assert.deepEqual(mergeViewChoices(off, { prs_sidebar: null }), { prs_group: "stack", prs_sidebar: "hidden" });
  assert.deepEqual(mergeViewChoices({}, { prs_sidebar: null }), {});
  assert.throws(() => mergeViewChoices({}, { prs_sidebar: "open" }), /prs_sidebar can't be/);
  // The page's Display menu and the Settings row save the same two values, and start from the same default.
  for (const file of ["client/prs.tsx", "client/prs-entry.tsx"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(src, /useViewChoice<string>\("prs_sidebar", "hidden"\)/, file);
    assert.match(src, /setSidebar\((\w+) \? "hidden" : "shown"\)/, file);
  }
});

test("an agent's set_display turns it off with the same value, and back on", async () => {
  let display = { revision: "r1", values: { view_choices: { prs_repo: "acme/web" } } as Record<string, unknown> };
  const agent = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined },
    display: { read: async () => display, write: async (_r: string, values: Record<string, unknown>) => { display = { revision: "r2", values }; return { status: "saved" }; } },
  } as unknown as AgentActionDeps);
  const set = async (prs_sidebar: string | null) => {
    const plan = await agent.run("a", "set_display", { values: { view_choices: { prs_sidebar } } }) as { planId: string };
    await agent.run("a", "set_display", { confirm: true, planId: plan.planId });
    return display.values.view_choices;
  };
  assert.deepEqual(await set("shown"), { prs_repo: "acme/web", prs_sidebar: "shown" });
  assert.deepEqual(await set("hidden"), { prs_repo: "acme/web", prs_sidebar: "hidden" });
});

/** 2.11's own merge: it knows `prs_sidebar` as `hidden` only, so any other choice made there drops a `shown`. */
const on211 = (saved: Record<string, unknown>, patch: Record<string, unknown>) => {
  const { prs_sidebar, ...rest } = saved;
  return { ...rest, ...(prs_sidebar === "hidden" ? { prs_sidebar } : {}), ...patch };
};

test("a host on 2.11 never undoes the off, and both hosts still get each other's other choices", async t => {
  const clock = { now: Date.parse("2026-12-27T09:00:00.000Z") };
  const defaults = displayPreferences.schema.parse({}) as Record<string, unknown>;
  const host = async (id: string) => {
    let values: Record<string, unknown> = {}, revision = 0;
    const dir = await tempDir(t, `fu-side-${id}-`);
    const doc = { read: async () => ({ revision: String(revision), values: displayPreferences.schema.parse(values) as Record<string, unknown> }), write: async (_r: string, next: Record<string, unknown>) => { values = next; revision++; } };
    const sync = trackPersistence(dir, new SettingsSync({ directory: dir, adapters: [documentAdapter("display", doc, defaults)], here: () => id, tracked: async () => 1, now: () => clock.now }));
    return { sync, get choices() { return (values.view_choices ?? {}) as Record<string, unknown>; }, get sort() { return values.home_sort; },
      set: async (patch: Record<string, unknown>) => { clock.now += 60_000; await doc.write("", { ...values, ...patch }); await sync.observe(); } };
  };
  const mine = await host("dev-box"), old = await host("laptop"), third = await host("tablet-box"), all = { "dev-box": mine, laptop: old, "tablet-box": third };
  const catchUp = async (...ids: (keyof typeof all)[]) => {
    let writes = 0;
    for (let round = 0; round < 6; round++) {
      const plan = planCatchUp(await Promise.all(ids.map(async id => ({ hostId: id, label: id, view: await all[id].sync.view() }))));
      if (!plan.writes.size) { assert.deepEqual(plan.unsettled, []); return writes; }
      for (const [id, w] of plan.writes) { writes++; await all[id as keyof typeof all].sync.apply(w); }
    }
    throw new Error("the hosts never settle");
  };
  for (const h of Object.values(all)) await h.sync.observe();
  await mine.set({ view_choices: { prs_sidebar: "shown" } });
  await catchUp("dev-box", "laptop", "tablet-box");
  assert.deepEqual([old.choices, third.choices], [{ prs_sidebar: "shown" }, { prs_sidebar: "shown" }], "2.11 keeps the value it is given");
  // A choice made on 2.11 drops it there; another setting changes too. The third host is away.
  await old.set({ view_choices: on211(old.choices, { stats_period: "30d" }), home_sort: "name" });
  assert.deepEqual(old.choices, { stats_period: "30d" });
  await catchUp("dev-box", "laptop");
  assert.deepEqual(mine.choices, { stats_period: "30d", prs_sidebar: "shown" }, "still off, with 2.11's own choice");
  assert.equal(mine.sort, "name", "and nothing else is held up");
  await catchUp("dev-box", "laptop", "tablet-box");
  for (const h of [old, third]) assert.deepEqual(h.choices, { stats_period: "30d", prs_sidebar: "shown" }, "every host has both");
  assert.equal(await catchUp("dev-box", "laptop", "tablet-box"), 0, "settled: nothing goes back and forth");
  // The app holds each host's last view and hears of a new one through the feed, so what the sync added is told.
  let told = 0; mine.sync.onChange = () => { told++; };
  await old.set({ view_choices: on211(old.choices, { stats_period: "week" }) });
  const from = (await old.sync.view()).fields["display.view_choices"]!, key = "display.view_choices";
  await mine.sync.apply({ [key]: from });
  assert.equal(told, 1, "the off that was kept is told");
  assert.equal(mine.choices.prs_sidebar, "shown");
  await mine.sync.apply({ [key]: { ...from, at: from.at + 10 } });
  await catchUp("dev-box", "laptop", "tablet-box");
  // The developer picked that host's settings for every host: they come as they are.
  await mine.sync.apply({ [key]: { value: { stats_period: "week" }, at: clock.now + 50, host: "laptop", picked: true } });
  assert.deepEqual(mine.choices, { stats_period: "week" });
  // Turned on again, on this version or by 2.11's own switch, it is on everywhere.
  await old.set({ view_choices: on211(old.choices, { prs_sidebar: "hidden" }) });
  await catchUp("dev-box", "laptop", "tablet-box");
  for (const h of [mine, third]) assert.equal(h.choices.prs_sidebar, "hidden");
});
