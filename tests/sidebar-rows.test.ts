import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { bundleStores, fakeHost, settle } from "./client-stores";
import { displayPreferences, followUpRowMigration, followUpRowOn } from "../shared/display";
import { MODE } from "../shared/catch-up";
import { NEW_ICON, NEW_NAME } from "../shared/new-name";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { CATCH_UP_ICON, ROW_ICONS, catchUpRowOn, countRow, followUpRowActive, ownedTitle } from "../shared/sidebar-rows";

/**
 * Invariant 332 (`sidebar-rows-live-in-one-card`) and 333 (`the-sidebar-count-shows-once`). The real client modules
 * run against a fake host that records the sidebar registrations (tests/client-stores.ts).
 */
const root = join(import.meta.dirname, "..");
const read = (f: string) => readFile(join(root, f), "utf8");

async function open() {
  const stores = await bundleStores();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-11-25T10:00:00Z") });
  const host = fakeHost(true);
  const rows: { id: string; title: string; on: boolean }[] = [];
  host.client.addSidebarHeaderItem = (item: { id: string; title: string }) => { const r = { id: item.id, title: item.title, on: true }; rows.push(r); return () => { r.on = false; }; };
  const display = stores.contributeDisplay(host.client as never, { id: "follow-up-overview", title: "Follow-up", Component: () => null } as never);
  const key = { subscribe: () => () => undefined, label: () => null };
  const dispatch = stores.contributeNewRow(host.client as never, key as never, (() => undefined) as never);
  const catchUp = stores.contributeCatchUpRow(host.client as never, {} as never, "overview", () => undefined);
  const tick = async (ms: number) => { for (let t = 0; t < ms; t += 250) { mock.timers.tick(250); await settle(); } };
  await tick(500);
  const shown = (id: string) => rows.filter(r => r.id === id && r.on).length;
  const push = async (values: Record<string, unknown>) => { host.push("follow.display-feed", { status: "ready", revision: `r${Date.now()}`, values }); await tick(250); };
  const close = () => { catchUp(); dispatch(); display(); mock.timers.reset(); };
  return { rows, shown, push, close };
}

test("332: with four rows the Catch up row shows by default under an owned title, and a missing switch keeps it", { timeout: 60_000 }, async () => {
  const c = await open();
  try {
    assert.equal(c.shown("catch-up"), 0, "unread is the default, one row: Catch up is a button on Follow-up's row (one-sidebar-row)");
    await c.push({ sidebar_rows: "four" });
    assert.equal(c.shown("catch-up"), 1, "four rows: registered");
    assert.equal(c.rows.find(r => r.id === "catch-up")?.title, ownedTitle(MODE.name), "Paseo's Settings → Sidebar names the owner");
    assert.equal(c.rows.find(r => r.id === "new")?.title, `Follow-up: ${NEW_NAME}`);
    await c.push({ sidebar_rows: "four", home_sort: "recent" });
    assert.equal(c.shown("catch-up"), 1, "a document without the field keeps the row (unknown is not off)");
  } finally { c.close(); }
});

test("332: each row's switch removes only its own row, live, and on brings back one", { timeout: 60_000 }, async () => {
  const c = await open();
  try {
    await c.push({ sidebar_rows: "four", enable_catch_up_sidebar_row: false });
    assert.equal(c.shown("catch-up"), 0, "off: no Catch up row");
    assert.equal(c.shown("follow-up-overview"), 1, "Follow-up's row stays");
    assert.equal(c.shown("new"), 1, "Dispatch's row stays");
    await c.push({ sidebar_rows: "four", enable_catch_up_sidebar_row: true });
    assert.equal(c.shown("catch-up"), 1, "on again: one row, never two");
    await c.push({ sidebar_rows: "four", showSidebar: false, enable_catch_up_sidebar_row: true });
    assert.equal(c.shown("follow-up-overview"), 0, "Follow-up's row off");
    assert.equal(c.shown("catch-up"), 1, "Catch up is its own row: Home's off leaves it");
  } finally { c.close(); }
});

test("332: one Display field per row, on by default, so set_display reaches each", async () => {
  const d = displayPreferences.schema.parse({});
  assert.equal(followUpRowOn(d), true); assert.equal(d.enable_catch_up_sidebar_row, true); assert.equal(d.enable_new_sidebar_row, true);
  const mcp = await read("server/mcp.mjs");
  for (const f of ["enable_follow_up_sidebar_row", "showSidebar", "enable_catch_up_sidebar_row", "enable_new_sidebar_row"]) assert.match(mcp.split("\n").find(l => l.includes('["set_display"'))!, new RegExp(f), `set_display names ${f}`);
});

test("332: the rows sit in one card, Sidebar, and nowhere else in Display", async () => {
  const display = await read("client/display.tsx");
  assert.match(display, /<SettingsSection title=\{tr\("settings\.display\.inTheSidebar"\)\}[^>]*>\s*<SidebarSetup /, "the shared SidebarSetup (invariant 451), which holds the rows");
  assert.ok(!/label="Sidebar item"/.test(display), "the old lone switch is gone");
  const card = await read("client/sidebar-rows.tsx");
  for (const f of ["enable_follow_up_sidebar_row", "enable_catch_up_sidebar_row", "enable_new_sidebar_row"]) assert.match(card, new RegExp(`const FIELDS = [^\\n]*"${f}"`), `${f} has its choice in the card`);
  const { ENGLISH_SETTINGS } = await import("../shared/settings-agent.mjs"), { searchSettings } = await import("../shared/settings-search.mjs");
  for (const q of ["home row sidebar", "catch up sidebar", "dispatch sidebar", "pull requests sidebar row"]) assert.ok(searchSettings(q, ENGLISH_SETTINGS).slice(0, 3).some((h: { entry: { id: string } }) => h.entry.id === "display.sidebar.its-buttons"), `Settings search finds "${q}"`);
});

test("332: Dispatch has one plain icon, on every Dispatch surface and on no other", async () => {
  assert.equal(ROW_ICONS.dispatch, NEW_ICON);
  for (const taken of ["Send", "Plus", "ListPlus", "SquarePen"]) assert.notEqual(NEW_ICON, taken, `${taken} is another thing's icon`);
  for (const metaphor of ["Pickaxe", "Hammer", "Wand", "WandSparkles", "Rocket", "Sparkles"]) assert.notEqual(NEW_ICON, metaphor, "a plain shape, never a metaphor");
  const files = ["index.client.tsx", ...(await readdir(join(root, "client"))).filter(f => /\.tsx?$/.test(f)).map(f => `client/${f}`),
    ...(await readdir(join(root, "shared"))).filter(f => /\.ts$/.test(f) && f !== "new-name.ts").map(f => `shared/${f}`),
    ...(await readdir(join(root, "server"))).filter(f => /\.(ts|mjs)$/.test(f) && !f.endsWith("-source.ts")).map(f => `server/${f}`)];
  const literal: string[] = [];
  for (const f of files) if ((await read(f)).includes(`"${NEW_ICON}"`)) literal.push(f);
  assert.deepEqual(literal, [], `${NEW_ICON} is spelled once, as NEW_ICON in shared/new-name.ts`);
  // Every Dispatch surface draws it: the row, Home's three buttons, ⌘K and its Settings tab.
  assert.match(await read("client/new-entry.tsx"), /icon=\{ROW_ICONS\.dispatch\}/);
  const home = await read("client/home.tsx");
  assert.equal((home.match(/icon=\{NEW_ICON\} (title|label)=\{NEW_NAME\}/g) ?? []).length, 3, "Home's Dispatch buttons");
  assert.ok(!/icon="Plus" (title|label)=\{NEW_NAME\}/.test(home), "no Dispatch button on Plus");
  assert.match(await read("index.client.tsx"), /id: "follow-up-new"[^\n]*icon: NEW_ICON/, "⌘K");
  assert.match(await read("shared/settings-nav.ts"), /id: "new", title: NEW_WORK, icon: NEW_ICON/, "its Settings tab");
});

test("332: Catch up has one icon, on every Catch up surface", async () => {
  // Its row, Home's Catch up button and ⌘K all read ROW_ICONS.catchUp, so changing it is one line.
  assert.match(await read("client/sidebar-rows.tsx"), /icon=\{ROW_ICONS\.catchUp\} label=\{MODE\.name\}/, "the row");
  assert.match(await read("client/catch-up.tsx"), /kind="primary" icon=\{ROW_ICONS\.catchUp\}/, "Home's Catch up button");
  assert.match(await read("index.client.tsx"), /id: "follow-up-catch-up"[^\n]*icon: ROW_ICONS\.catchUp/, "⌘K");
  // Catch up's own glyph (Q329): a valid host icon in currentColor, a card with the next one tilted behind it. The two
  // are the same card: the back one's every corner is an arc of the front rect's radius, and it has no sharp corner.
  assert.equal(ROW_ICONS.catchUp, CATCH_UP_ICON);
  const svg = CATCH_UP_ICON.svg;
  assert.equal(findSvgIconProblem(svg), null);
  assert.match(svg, /stroke="currentColor" stroke-width="1\.5" stroke-linecap="round" stroke-linejoin="round"/);
  const rx = svg.match(/<rect [^>]*rx="([\d.]+)"/)?.[1];
  const back = svg.match(/<path d="([^"]+)"/)?.[1] ?? "";
  assert.ok(rx, "the front card is a rounded rect");
  const arcs = [...back.matchAll(/A([\d.]+) ([\d.]+) /g)];
  assert.equal(arcs.length, 3, "the back card's three corners that show are rounded");
  for (const [, a, b] of arcs) assert.deepEqual([a, b], [rx, rx], "with the front card's radius");
  assert.equal((back.match(/L/g) ?? []).length, 4, "and straight edges between them, no extra corner");
});

test("333: the count shows once, on Catch up while its row is on, else on Follow-up's", async () => {
  assert.equal(countRow({ home: true, catchUp: true }), "catchUp");
  assert.equal(countRow({ home: true, catchUp: false }), "home");
  assert.equal(countRow({ home: false, catchUp: true }), "catchUp");
  assert.equal(countRow({ home: false, catchUp: false }), null);
  assert.equal(catchUpRowOn(null), true, "unread: on");
  assert.equal(catchUpRowOn({}), true);
  assert.equal(catchUpRowOn({ enable_catch_up_sidebar_row: false }), false);
  const live = await read("client/live.tsx");
  assert.match(live, /const shown = sidebarBadges\(\{ needs: count, [^}]*inSidebarView, catchUp: catchUpRowOn\(display\) \}\)\.home;/, "Follow-up's row yields the count to Catch up (one-sidebar-row: through sidebarBadges)");
  const card = await read("client/sidebar-rows.tsx");
  assert.match(card, /function FollowCatchUpRow[\s\S]*?useHomeCounts\(sources\)\.needs/, "Catch up counts what Follow-up's row counted");
  assert.match(card, /function CountedPreview[\s\S]*?useHomeCounts\(sources\)\.needs/, "Settings' picture shows the sidebar's own count");
  assert.ok(!/share\.data\?\.rows/.test(await read("client/display.tsx")), "never the inbox's row count, which counts what the sidebar doesn't");
});

test("332: one row lit at a time: Catch up's view lights Catch up's row, not Follow-up's, while that row is on", async () => {
  const catchUp = { screenId: "overview", params: { view: "catchup" } };
  assert.equal(followUpRowActive(catchUp, "overview", true), false, "Catch up open: only its own row is lit");
  assert.equal(followUpRowActive(catchUp, "overview", false), true, "no Catch up row: Follow-up's row stands for it");
  assert.equal(followUpRowActive({ screenId: "overview", params: { section: "needs" } }, "overview", true), true, "Home lights Follow-up's row");
  assert.equal(followUpRowActive({ screenId: "settings" }, "overview", true), false);
  assert.match(await read("client/live.tsx"), /active=\{followUpRowActive\(currentScreen, screenId, catchUpRowOn\(display\)\)\}/);
});

test("332: every row Follow-up registers in the sidebar is in the one card, under an owned title", async () => {
  const rows = ((await import("../shared/sidebar-rows")) as { SIDEBAR_CARD_ROWS?: readonly { id: string; field: string }[] }).SIDEBAR_CARD_ROWS ?? [];
  const files = (await readdir(join(root, "client"))).filter(f => /\.tsx?$/.test(f)).map(f => `client/${f}`);
  const registered: { id: string; title: string; file: string }[] = [];
  for (const f of files) for (const m of (await read(f)).matchAll(/addSidebarHeaderItem\(\{ id: "([^"]+)", title: ([^,]+),/g)) registered.push({ id: m[1]!, title: m[2]!, file: f });
  assert.ok(registered.length >= 3, `the scan finds the rows: ${registered.map(r => r.id).join(", ")}`);
  const card = new Map(rows.map(r => [r.id, r.field]));
  for (const r of registered) {
    assert.ok(card.has(r.id), `the "${r.id}" row (${r.file}) is in the sidebar but not in Settings → Display → Sidebar`);
    assert.match(r.title, /^ownedTitle\(/, `the "${r.id}" row's title names Follow-up in Paseo's Settings → Sidebar`);
  }
  assert.ok(card.has("follow-up-overview"), "Follow-up's own row (registered by index.client.tsx) is in the card");
  const src = await read("client/sidebar-rows.tsx");
  for (const [id, field] of card) assert.ok(new RegExp(`const FIELDS = [^\\n]*"${field}"`).test(src), `the card has a choice for "${id}" (${field})`);
});

test("2.9: showSidebar moves to enable_follow_up_sidebar_row once; either name reads, and the value carries over", () => {
  assert.equal(followUpRowOn({}), true, "unset: on");
  assert.equal(followUpRowOn({ showSidebar: false }), false, "the 2.8 name still reads before the move");
  assert.equal(followUpRowOn({ showSidebar: false, enable_follow_up_sidebar_row: true }), true, "the 2.9 name wins");
  assert.deepEqual(followUpRowMigration({ showSidebar: false, enable_inbox: true } as Record<string, unknown>), { enable_follow_up_sidebar_row: false, enable_inbox: true }, "moved, old key dropped");
  assert.deepEqual(followUpRowMigration({ showSidebar: true, enable_follow_up_sidebar_row: false } as Record<string, unknown>), { enable_follow_up_sidebar_row: false }, "a saved 2.9 value is never overwritten");
  assert.equal(followUpRowMigration({ enable_follow_up_sidebar_row: false }), null, "nothing to move: no write");
});
