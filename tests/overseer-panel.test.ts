// The Overseer panel (docs/morning-brief.md#the-overseer-panel): one component for Home's detail pane, the sidebar's
// click (Follow-up's screen, full width) and phones; it says each thing once. Every string and number here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import { MOVING_MAX, FINISHED_MAX, PANEL_SIDE_MIN, panelLayout, whatsMoving } from "../shared/overseer-panel";
import { buildHome, type HomeModel, type Workstream, type HomeGroupId } from "../shared/home";
import type { ActionItem, MainTask } from "../shared/daily-message";
import { FINISHED_WORD } from "../shared/finish";
import { clock, workspace } from "./fixtures";

// Wednesday 2026-03-04, 10:30 UTC.
const NOW = Date.parse("2026-03-04T10:30:00Z");
const TZ = "UTC";
const row = (key: string, group: HomeGroupId, patch: Partial<Workstream> = {}): Workstream => ({
  key, agentId: `a-${key}`, workspaceId: `w-${key}`, title: `Title ${key}`, agent: null, project: null, group, tier: group === "needs" ? 0 : null,
  icon: "Circle", tone: group === "running" ? "running" : "muted", line: `line ${key}`, word: null, badges: [], pr: null, at: "2026-03-04T09:00:00Z",
  readyToArchive: false, sig: key, ...patch }) as Workstream;
const model = (rows: Workstream[]): HomeModel => {
  const groups = (["needs", "updates", "older", "sending", "running", "waiting", "later", "quiet"] as HomeGroupId[]).map(id => ({ id, title: id, items: rows.filter(r => r.group === id) }));
  return { groups, needs: groups[0].items.length, byKey: new Map(rows.map(r => [r.key, r])), hold: null, sort: "recent", rankedAt: null } as HomeModel;
};
const task = (key: string): MainTask => ({ id: key, title: `Title ${key}`, why: "", open: { kind: "row", key } });
const action = (workspace: { key: string; title: string } | null): ActionItem => ({ id: "x1", kind: "chat", title: "Look at the retry bug", who: "Dana · DM", quote: null, url: null, source: "s", workspace });

test("what's moving: running workspaces with their now-line, capped", () => {
  const rows = Array.from({ length: MOVING_MAX + 3 }, (_, i) => row(`ws:r${i}`, "running", { lead: i === 0 ? { text: "Writing the retry test", position: "2 of 4" } : null }));
  const m = whatsMoving({ model: model(rows), tasks: [], actions: null, now: NOW, timeZone: TZ });
  assert.equal(m.running.length, MOVING_MAX);
  assert.equal(m.running[0].line, "Writing the retry test · 2 of 4");
  assert.equal(m.running[1].line, "line ws:r1");
  assert.equal(m.more, 3);
});

test("what's moving never repeats a Needs-you row", () => {
  // A Needs-you row whose agents also run ("2 running"): Needs you lists it, so the panel doesn't.
  const rows = [row("ws:n1", "needs", { running: 2 }), row("ws:r1", "running")];
  const m = whatsMoving({ model: model(rows), tasks: [], actions: null, now: NOW, timeZone: TZ });
  assert.deepEqual(m.running.map(x => x.key), ["ws:r1"]);
  // Another row of the same workspace (a second root agent) in Working is still that Needs-you workspace.
  const twin = [row("agent:n1", "needs", { workspaceId: "w-same" }), row("agent:n2", "running", { workspaceId: "w-same" })];
  assert.deepEqual(whatsMoving({ model: model(twin), tasks: [], actions: null, now: NOW, timeZone: TZ }).running, []);
});

test("no workspace twice: one in Your main tasks or on an action item is left out", () => {
  const rows = [row("ws:r1", "running"), row("ws:r2", "running"), row("ws:r3", "running")];
  const m = whatsMoving({ model: model(rows), tasks: [task("ws:r1")], actions: [action({ key: "ws:r2", title: "Title ws:r2" })], now: NOW, timeZone: TZ });
  assert.deepEqual(m.running.map(x => x.key), ["ws:r3"]);
  // A task names its row by key; another row of the same workspace counts as the same workspace.
  const same = [row("agent:x1", "running", { workspaceId: "w-1" }), row("agent:x2", "running", { workspaceId: "w-1" })];
  assert.deepEqual(whatsMoving({ model: model(same), tasks: [task("agent:x1")], actions: null, now: NOW, timeZone: TZ }).running, []);
});

test("a task naming its workspace as ws:<id> leaves out that workspace's agent row", () => {
  const rows = [row("agent:a1", "running", { workspaceId: "w-9" })];
  assert.deepEqual(whatsMoving({ model: model(rows), tasks: [task("ws:w-9")], actions: [action({ key: "ws:w-9", title: "x" })], now: NOW, timeZone: TZ }).running, []);
});

test("what's moving: workspaces finished since this morning, newest first; yesterday's stay out", () => {
  const rows = [
    row("ws:f1", "quiet", { tone: "success", icon: "CircleCheck", line: "Finished · #191 merged", doneNote: "#191 merged", at: "2026-03-04T08:10:00Z" }),
    row("ws:f2", "quiet", { tone: "success", icon: "CircleCheck", line: "Finished", at: "2026-03-04T10:14:00Z" }),
    row("ws:f0", "quiet", { tone: "success", icon: "CircleCheck", line: "Finished", at: "2026-03-03T18:00:00Z" }),
    row("ws:q1", "quiet", { tone: "muted", at: "2026-03-04T10:00:00Z" }),
  ];
  const m = whatsMoving({ model: model(rows), tasks: [], actions: null, now: NOW, timeZone: TZ });
  assert.deepEqual(m.finished.map(x => x.key), ["ws:f2", "ws:f1"]);
  assert.deepEqual(m.finished.map(x => x.line), ["Finished 10:14", "Finished 08:10 · #191 merged"]);
  assert.ok(m.finished.length <= FINISHED_MAX);
});

test("a finished workspace says its state once, whatever word its Home row uses", () => {
  const at = new Date(clock).toISOString();
  const home = buildHome({ rows: [], paseo: [], now: clock, tracked: [workspace({ id: "w-coupons", title: "Coupon expiry", prs: [], completion: { summary: "Coupons expire after 90 days", declaredAt: at } })] });
  const lines = (m: HomeModel) => whatsMoving({ model: m, tasks: [], actions: null, now: clock, timeZone: TZ }).finished.map(x => x.line);
  const said = `${FINISHED_WORD} ${at.slice(11, 16)} · Coupons expire after 90 days`;
  assert.deepEqual(lines(home), [said]);
  // The row's own display text can change its word; the panel reads the note, never that text.
  const reworded = home.groups.flatMap(g => g.items).map(s => ({ ...s, line: s.line.replace(FINISHED_WORD, "Wrapped up") }));
  assert.deepEqual(lines(model(reworded)), [said]);
});

test("nothing moving: the section has nothing to draw", () => {
  const m = whatsMoving({ model: model([row("ws:n1", "needs")]), tasks: [], actions: null, now: NOW, timeZone: TZ });
  assert.equal(m.running.length + m.finished.length, 0);
});

test("wide panes put the message and the conversation side by side; narrow panes and phones stack them", () => {
  assert.equal(panelLayout(PANEL_SIDE_MIN, false), "side");
  assert.equal(panelLayout(PANEL_SIDE_MIN - 1, false), "stacked");
  assert.equal(panelLayout(1440, true), "stacked");
  assert.equal(panelLayout(0, false), "stacked");
});

const src = (p: string) => readFile(new URL(`../${p}`, import.meta.url), "utf8");

test("one panel component: Home's pane, the sidebar's screen and phones all draw OverseerPanel", async () => {
  const home = await src("client/home.tsx");
  assert.match(home, /from "\.\/overseer-panel"/);
  assert.doesNotMatch(home, /function OverseerPane\b|function BriefPane\b|function TodayMessage\b/, "the old panes are gone from Home");
  // Home's detail pane: the panel when the Overseer is selected and when nothing is.
  const detail = home.slice(home.indexOf("const panel ="), home.indexOf("const nothing ="));
  assert.equal((detail.match(/<OverseerPanel\b/g) ?? []).length, 1, "one panel element serves both");
  assert.match(detail, /const detail = current\s*\?[^;]*: panel;/, "nothing selected: the panel");
  assert.match(home, /params\.view === "overseer"[\s\S]{0,200}{panel}/, "Follow-up's screen draws the panel full width for the sidebar");
  await assert.rejects(access(new URL("../client/daily-brief.tsx", import.meta.url)), "client/daily-brief.tsx is removed");
});

test("the sidebar's Assistant row and the chat card open the real chat with the panel beside, else the panel", async () => {
  const sidebar = await src("client/sidebar-view.tsx");
  const pick = sidebar.slice(sidebar.indexOf("if (key === OVERSEER_KEY)"), sidebar.indexOf("const target = rowTarget(key,"));
  assert.doesNotMatch(pick, /openAgent/, "the row opens the panel; Open full is in the panel");
  const client = await src("index.client.tsx"), open = await src("client/open-assistant.ts");
  assert.match(open, /if \(!chat\(\)\) own\.client\.openScreen\(\{ screenId, params: \{ view: "overseer"/, "the real chat with the panel beside where Paseo can, else the panel alone, full width");
  assert.match(open, /placement: \{ type: phoneWidth\(\) \? "explorer" : "beside" \}/);
  assert.match(open, /if \(!phoneWidth\(\)\) \{/, "a phone opens the chat full screen");
  assert.match(open, /\{ intent: "background" \}/, "the panel goes beside the chat without taking focus");
  const side = await src("client/assistant-side.tsx");
  assert.match(side, /<OverseerPanel\b[^>]*chat=\{false\}/, "beside the chat: no second conversation");
  assert.match(client, /contributeDayCard\(client, assistant\.open, sources\)/);
  assert.match(client, /inboxSidebarView\(sources, assistant\.open,/);
});

test("the panel: Open full, What's moving in Home's small caps, the reply box docked on narrow panes", async () => {
  const panel = await src("client/overseer-panel.tsx");
  assert.match(panel, /title="Open full"/);
  assert.match(panel, /sectionHead\(/, "section headers in Home's small caps");
  assert.match(panel, /"What's moving"/);
  assert.match(panel, /<DockedPane\b[\s\S]*dock=/, "stacked: the reply box is the pane's dock, pinned under the scroll");
  assert.match(panel, /whatsMoving\(/);
  assert.doesNotMatch(panel, /Morning brief|Compass|mcpproxy/, "no concept names on screen");
});
