import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { until } from "./support/until";
import { INDEX_SPLIT, indexDefaultFraction, navBack, navGo, sectionSummary, showAllWords, unsettledRows } from "../shared/view-r";
import { INDEX_FRACTION_KEY, isViewKey, readSplitSeed, splitSeedKey, writeSplitSeed, type KeyValue } from "../shared/settings-nav";
import { DISPLAY_KEYS } from "../shared/display";
import { paneBounds, sideWidth } from "../shared/split";
import { agentTree, childrenOf, descendants, subagentCounts, type AgentInfo } from "../server/inbox";
import { finishedLink } from "../shared/finished";
import { agentTreeRpc } from "../shared/contracts";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * The developer's feedback on the new view in a tab (2026-12-05), invented data only:
 * 269 the-index-is-on-the-right-and-resizable, 270 one-back-follows-history, 271 only-unsettled-by-default.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const memory = (): KeyValue => { const m = new Map<string, string>(); return { get: k => m.get(k) ?? null, set: (k, v) => { m.set(k, v); } }; };

// ─── 269 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("269: the tab's index is the right side of a ResizableSplit, the reader the main side", async () => {
  const src = await readFile(join(root, "client/view-r.tsx"), "utf8");
  assert.match(src, /<DisplaySplit\b[^>]*field="view_index_fraction"/s, "the index's divider is a saved split (invariants 32, every-divider-is-saved)");
  assert.match(src, /<IndexSplit theme=\{theme\} width=\{width\} main=\{readerBody\} side=/, "the reader is the main side and the index the side pane, which ResizableSplit draws on the right");
  assert.match(src, /mainTestID="follow-up-reader" sideTestID="follow-up-index"/);
  assert.doesNotMatch(src, /INDEX_W\(/, "no fixed index width is left");
});

test("269: sensible bounds: the default is the old fixed column (300 px in a 1120 px view), never under 240 px, the reader keeps 420 px", () => {
  // The view's own width: Paseo's sidebar open leaves the tab about 1120 px; the old column was 272/300/320 px by it.
  for (const [w, px] of [[1120, 300], [1440, 320], [1000, 272], [1680, 380]] as const) assert.equal(Math.round(indexDefaultFraction(w) * w), px, `${w} px view`);
  assert.deepEqual(paneBounds(1440, INDEX_SPLIT.minSide, INDEX_SPLIT.minMain), [240, 1020]);
  assert.equal(sideWidth(INDEX_SPLIT.range[1], 1440, INDEX_SPLIT.minSide, INDEX_SPLIT.minMain), 720, "at most half the tab");
  // The tab with Paseo's explorer open is about 900 px: the old 272 px column, and the reader keeps its 420 px.
  assert.equal(sideWidth(indexDefaultFraction(900), 900, INDEX_SPLIT.minSide, INDEX_SPLIT.minMain), 272);
});

test("269: the width is the developer's (Display view_index_fraction); this device's last share seeds the first frame", () => {
  assert.ok(DISPLAY_KEYS.includes("view_index_fraction"), "a Display field: every device and agent reads the same");
  assert.equal(splitSeedKey("view_index_fraction"), INDEX_FRACTION_KEY, "the per-device share from before carries over as the seed");
  assert.ok(isViewKey(INDEX_FRACTION_KEY));
  const store = memory();
  assert.equal(readSplitSeed("view_index_fraction", store), undefined, "unset: the default");
  writeSplitSeed("view_index_fraction", 0.3, store);
  assert.equal(readSplitSeed("view_index_fraction", store), 0.3);
  for (const bad of ["x", "0.9", "-1", ""]) { store.set(INDEX_FRACTION_KEY, bad); assert.equal(readSplitSeed("view_index_fraction", store), undefined, bad); }
});

// ─── 270 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("270: history order is card -> the question that opened it -> overview; stepping adds nothing", () => {
  const same = (a: string, b: string) => a === b;
  let h: string[] = [];
  h = navGo(h, "overview", "Q1", "press", same);
  h = navGo(h, "Q1", "card", "press", same);
  let b = navBack(h, "overview"); assert.equal(b.to, "Q1"); h = b.hist;
  b = navBack(h, "overview"); assert.equal(b.to, "overview"); h = b.hist;
  assert.deepEqual(navBack(h, "overview"), { to: "overview", hist: [] }, "with nothing left, the start");
  // Up/down stepping between rows never adds a step, nor does opening the page already shown.
  h = navGo([], "Q1", "Q2", "step", same);
  h = navGo(h, "Q2", "Q2", "press", same);
  assert.deepEqual(h, []);
});

type Probe = { texts: number; views: number; rpcs: Record<string, number>; layouts: { testID?: string; onLayout: (e: unknown) => void }[]; inputs: unknown[]; presses: { label?: string; selected?: boolean; onPress?: () => void; onLongPress?: () => void; onHoverIn?: () => void; style?: { opacity?: number } }[]; icons: string[]; spinners: number; hovers: { testID?: string; onMouseEnter: () => void; onMouseLeave?: () => void }[] };
type Listener = (e: unknown) => void;

async function renderView(width: number, place: "tab" | "panel", tag: string, patch: (w: ReturnType<typeof import("./support/view-r-cost").packed>) => unknown = w => w, compact = false, linkedPatch: (l: ReturnType<typeof import("./support/view-r-cost").linked>) => unknown = l => l) {
  const { bundleView, newProbe } = await import("./support/view-probe");
  const { viewCards, linked, packed } = await import("./support/view-r-cost");
  const { testQueryClient } = await import("./support/query-client");
  const { create } = await import("react-test-renderer" as string) as { create: (el: unknown) => { toJSON(): unknown; unmount(): void } };
  const probe = { ...newProbe(), presses: [], icons: [], spinners: 0, hovers: [] } as Probe;
  (globalThis as { __viewProbe?: unknown }).__viewProbe = probe;
  (globalThis as { __viewProbeRpc?: unknown }).__viewProbeRpc = { "follow.cards": () => ({ cards: viewCards(), removed: [] }), "follow.linked-items": () => linkedPatch(linked()), "follow.updates": () => ({ version: "2.6.0", phase: { kind: "current" } }),
    "follow.reviewer-settings": () => ({ config: { defaults: [], repos: {} }, noReviewRepos: [] }) };
  // The keys' document: the view's listeners, latest render's, so Esc can be pressed.
  const listeners = new Map<string, Listener>();
  (globalThis as { document?: unknown }).document = { addEventListener: (t: string, f: Listener, cap?: boolean) => listeners.set(`${t}:${!!cap}`, f), removeEventListener: (t: string, f: Listener, cap?: boolean) => { if (listeners.get(`${t}:${!!cap}`) === f) listeners.delete(`${t}:${!!cap}`); }, querySelector: () => null, body: { style: {} } };
  const { WorkspaceView, display } = await bundleView(root, tag);
  display?.publishDisplay?.({ enable_workspace_view_beta: true, enable_cards: true });
  const theme = { colors: new Proxy({}, { get: () => "#000" }) };
  const props = { theme, layout: { compact }, workspace: patch(packed()), folds: { isOpen: () => true, toggle: () => undefined, version: "" }, openSettings: () => undefined, openOverview: () => undefined, resize: null, place };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: { toJSON(): unknown; unmount(): void };
  // Outside act throughout: a reader drawing an agent's steps (the overview) keeps act from ever settling; React's own
  // scheduler flushes each update, and every step waits for it.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  // Waits on the view's own renders (tests/support/until.ts, never a fixed time): it has drawn since `mark` (its
  // pressables are listed again) and the draw count held still across one poll, so every follow-up render landed.
  let last = -1;
  const quiet = () => { const n = probe.texts + probe.views; const same = n === last; last = n; return same; };
  const settle = async (label: string) => { last = -1; await until(() => probe.presses.length > 0 && quiet(), label); };
  r = create(createElement(QueryClientProvider, { client }, createElement(WorkspaceView as never, props as never)));
  await until(() => probe.layouts.some(l => l.testID === `follow-up-view-${place}`), "the view's layout target");
  const view = probe.layouts.filter(l => l.testID === `follow-up-view-${place}`).at(-1)!;
  probe.presses = [];
  view.onLayout({ nativeEvent: { layout: { width, height: 900, x: 0, y: 0 } } }); await settle(`the view drawn at ${width}`);
  const words = () => JSON.stringify(r.toJSON());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  /** Presses the latest pressable whose label matches, then lets the view settle; returns how many Backs it drew. */
  const press = async (label: RegExp | string) => {
    const hit = [...probe.presses].reverse().find(p => typeof label === "string" ? p.label === label : label.test(p.label ?? ""));
    assert.ok(hit?.onPress, `nothing to press: ${label}`);
    probe.presses = [];
    // Outside act: the overview's agent reader keeps act from ever settling; React's own scheduler flushes it.
    hit.onPress!(); await settle(`the view after pressing ${label}`);
  };
  const key = async (k: string) => {
    probe.presses = [];
    const target = { tagName: "DIV", closest: (q: string) => q.includes("follow-up-reader") ? {} : null, getAttribute: () => null };
    listeners.get("keydown:false")?.({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target, preventDefault() {} }); await settle(`the view after ${k}`);
  };
  const backs = () => probe.presses.filter(p => p.label === "Back").length;
  /** Hovers or long-presses the latest row whose label matches, then lets the view settle. */
  const gesture = async (kind: "onHoverIn" | "onLongPress", label: RegExp) => {
    const hit = [...probe.presses].reverse().find(p => label.test(p.label ?? "") && p[kind]);
    assert.ok(hit, `nothing to ${kind}: ${label}`);
    probe.presses = []; hit[kind]!(); await settle(`the view after ${kind} on ${label}`);
  };
  /** The finger that opened a sheet lifts, past the sheet's tail (sheetArmed), so its items take a press. */
  // The tail is timed on gestureNow (performance.now, invariant 883), so that is the clock that moves.
  const lift = () => {
    listeners.get("pointerup:true")?.({});
    const real = performance.now.bind(performance);
    Object.defineProperty(performance, "now", { configurable: true, writable: true, value: () => real() + 1000 });
    return () => { delete (performance as { now?: unknown }).now; };
  };
  /** The pointer enters or leaves the latest View whose testID matches (a DOM hover: client/hover-within.ts). */
  const pointer = async (testID: RegExp, inside: boolean) => {
    const hit = [...probe.hovers].reverse().find(h => testID.test(h.testID ?? ""));
    assert.ok(hit, `no DOM hover on ${testID}`);
    probe.presses = []; probe.hovers = []; (inside ? hit.onMouseEnter : hit.onMouseLeave!)(); await settle(`the view after the pointer ${inside ? "enters" : "leaves"} ${testID}`);
  };
  const done = async () => { r.unmount(); client.clear(); delete (globalThis as { document?: unknown }).document; };
  return { press, key, backs, words, done, probe, gesture, lift, pointer };
}

/** The Overview's board on screen: its Needs-you card's head ("Needs you 3", "1 of 3"). */
const BOARD = /"Needs you"," 3","\d"," of ","3"/;
test("270: the tab has one plain Back that follows history; Esc follows it; stepping adds nothing", { timeout: 240_000 }, async () => {
  const v = await renderView(1440, "tab", "view-r-tab-back-wide");
  try {
    // The view opens on the Overview (invariant 343): its Needs-you card holds the first ask; nothing to go back to.
    assert.match(v.words(), BOARD, "the Overview's Needs-you card");
    assert.match(v.words(), /Where should retry state live/);
    assert.equal(v.backs(), 0, "at the start there is nothing to go back to");
    // On the Overview an ask's index row moves the card to it (invariant 343): no page, no step of the history.
    await v.press(/^Show the retry banner to guest shoppers too.*Q2/);
    assert.match(v.words(), /"2"," of ","3"/, "the card shows Q2");
    assert.equal(v.backs(), 0, "moving the card is no step");
    // Pull requests is machinery: it starts folded (invariant 272), so open it first.
    await v.press(/^Pull requests, /);
    await v.press(/^Stack Checkout retries/);
    assert.equal(v.backs(), 1, "one Back on screen");
    // Off the Overview, an ask's row opens its page.
    await v.press(/^Where should retry state live.*Q1/);
    assert.doesNotMatch(v.words(), BOARD, "the question on its own page");
    assert.equal(v.backs(), 1);
    await v.press("Back");
    assert.match(v.words(), /PRs, in merge order/, "Back: the stack before it");
    await v.key("Escape");
    assert.match(v.words(), BOARD, "Esc: then the Overview");
    assert.equal(v.backs(), 0, "at the start there is nothing to go back to");
    assert.doesNotMatch(v.words(), /Back to /, "no Back names where it goes");
  } finally { await v.done(); }
});

test("270: stepping between asks adds no history step", { timeout: 240_000 }, async () => {
  const v = await renderView(1440, "tab", "view-r-tab-back-step");
  try {
    // An ask's page, reached from a page (on the Overview the row moves the card instead, invariant 343).
    await v.press(/^Pull requests, /);
    await v.press(/^Stack Checkout retries/);
    await v.press(/^Where should retry state live.*Q1/);
    await v.press("Next");
    assert.match(v.words(), /retry banner to guest shoppers/, "Next walks to Q2");
    await v.press("Back");
    assert.match(v.words(), /PRs, in merge order/, "Back skips the walk: straight to the stack");
  } finally { await v.done(); }
});

test("343: the Overview's Needs-you card browses its asks in place; the index's first row is the Overview", { timeout: 240_000 }, async () => {
  const v = await renderView(1440, "tab", "view-r-tab-board");
  try {
    assert.match(v.words(), /"1"," of ","3"/, "the card counts its asks");
    await v.press("Next ask");
    assert.match(v.words(), /"2"," of ","3"/, "Next ask: the second, in the card");
    // The card and the index are one thing: the index marks the ask the card shows.
    const marked = v.probe.presses.filter(x => x.selected && !/^Ask \d/.test(x.label ?? "")).map(x => x.label ?? "");
    assert.ok(marked.some(l => /retry banner to guest shoppers/.test(l)), `the index marks Q2: ${marked.join(" | ")}`);
    assert.equal(v.backs(), 0, "browsing the card is no step of the history");
    assert.match(v.words(), /"Overview","ACME-412 Retry declined card payments"/, "the index's first row: Overview, the goal's first line under it");
    await v.press(/^Ask 3 of 3: /);
    assert.match(v.words(), /"3"," of ","3"/, "a title in the card opens that ask in the card");
    assert.equal(v.backs(), 0);
  } finally { await v.done(); }
});

test("a-running-command-needs-nobody: Run leaves its card on the Overview, with Stop and no count; on a phone and in the panel too", { timeout: 240_000 }, async () => {
  const running = { terminal: "t1", at: "2026-01-05T10:00:00.000Z" }, command = "npm run dev";
  for (const [width, place, compact] of [[1440, "tab", false], [390, "tab", true], [380, "panel", false]] as const) {
    const name = `${place} ${width}`;
    const alone = await renderView(width, place, `view-r-tab-runs-${place}-${width}`, w => { w.questions = [{ ...w.questions[0]!, need: "action", command, running }]; return w; }, compact);
    try {
      assert.match(alone.words(), /"Running","Where should retry state live/, `${name}: its card stays, titled Running`);
      assert.ok(alone.probe.presses.some(p => /^Stop/.test(p.label ?? "")), `${name}: Stop is on it: ${[...new Set(alone.probe.presses.map(p => p.label))].join(" | ").slice(0, 900)}`);
      assert.doesNotMatch(alone.words(), /"Needs you"," \d/, `${name}: nothing is counted`);
    } finally { await alone.done(); }
  }
  const v = await renderView(1440, "tab", "view-r-tab-runs-beside", w => { w.questions = w.questions.map((q, i) => i ? q : { ...q, need: "action", command, running }); return w; });
  try {
    assert.match(v.words(), /"1"," of ","2"/, "two asks are left, and the first one shows");
    assert.ok(["Ask 1 of 2: ", "Ask 2 of 2: "].every(l => v.probe.presses.some(p => p.label?.startsWith(l))), "its steps are numbered among the asks");
    await v.press(/^Running: /);
    assert.ok(v.probe.presses.some(p => /^Stop/.test(p.label ?? "")), "the running card is one press away");
    assert.doesNotMatch(v.words(), /"\d"," of ","\d"/, "and has no place among the asks");
  } finally { await v.done(); }
});

test("270: the side panel's tile list and reader share the one plain Back", { timeout: 240_000 }, async () => {
  const v = await renderView(440, "panel", "view-r-tab-back-panel");
  try {
    await v.press(/^PRs · /);
    assert.equal(v.backs(), 1, "the tile's list: one plain Back, never 'Needs you N'");
    assert.doesNotMatch(v.words(), /"Needs you",?" ?\d/, "the Back bar doesn't name Needs you");
    await v.press(/^Stack Checkout retries/);
    await v.press(/^#2143 Show retry progress/);
    assert.equal(v.backs(), 1, "the reader: one Back");
    await v.press("Back");
    assert.equal(v.backs(), 1, "Back: the tile's list again");
    assert.match(v.words(), /Pull requests/);
    await v.press("Back");
    assert.equal(v.backs(), 0, "then Needs you, with no Back");
  } finally { await v.done(); }
});

test("270: no back in the view names where it goes", async () => {
  const src = await readFile(join(root, "client/view-r.tsx"), "utf8");
  assert.doesNotMatch(src, /accessibilityLabel=\{?[`"]Back to/);
  assert.doesNotMatch(src, /<BackTo\b/);
});

// ─── 271 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const agent = (id: string, parent: string | null, patch: Partial<AgentInfo> = {}): AgentInfo => ({ id, workspaceId: "ws", parentAgentId: parent, title: id, status: "idle", archivedAt: null, updatedAt: "2026-12-01T10:00:00Z",
  lastUserMessageAt: null, requiresAttention: false, attentionReason: null, attentionTimestamp: null, createdAt: null, pendingPermissionIds: null, ...patch } as AgentInfo);

test("271 the 'N subagents' bug: Paseo closes a finished subagent and never archives it, so only unsettled ones count", () => {
  // The live shape, scaled down: a main agent that started many subagents over weeks, most closed (Paseo's idle unload).
  const closed = Array.from({ length: 40 }, (_, i) => agent(`c${i}`, "main", { status: "closed" }));
  const agents = [agent("main", null), ...closed, agent("run", "main", { status: "running" }), agent("idle", "main"), agent("deep", "c3", { status: "running" })];
  const kids = childrenOf(agents);
  assert.equal(descendants(kids, "main"), 3, "running, idle and a live child under a closed one; never the 40 closed");
  assert.equal(descendants(kids, "main", true), 43, "Show all N counts every live one");
  assert.deepEqual(agentTree(agents, "main", 200, false).map(n => n.agentId), ["c3", "deep", "run", "idle"], "the tree lists unsettled ones and the closed parent above a live one");
  assert.equal(agentTree(agents, "main", 200, true).length, 43);
  assert.deepEqual(subagentCounts(agents).main, { live: 3, all: 43, states: { working: 2 } }, "the list's counts: unsettled, and every live one for Show all");
  assert.ok(agentTreeRpc.input.safeParse({ agentId: "main", all: true }).success, "the tree reads every one on Show all");
});

test("271: section counts are what isn't settled; 'Show all N' counts everything", () => {
  const w = workspace({ prs: [pr({ key: "example/app#1", number: 1, snapshot: snapshot({ state: "MERGED" }) }), pr({ key: "example/app#2", number: 2, snapshot: snapshot({ state: "OPEN" }) }),
    pr({ key: "example/app#3", number: 3, snapshot: snapshot({ state: "CLOSED" }) })] });
  const ctx = { rows: [{ agentId: w.mainAgentId, status: "running" }, { agentId: "helper", status: "closed" }], subagents: { [w.mainAgentId]: { live: 4, all: 40 } }, needs: [], cards: [], resources: 2, resourcesAll: 5, permissions: 0, brief: null,
    tasks: [{ id: "t1", status: "done" }, { id: "t2", status: "waiting" }, { id: "t3", status: "waived" }] };
  const prs = sectionSummary("prs", w, 0, ctx);
  assert.equal(prs.count, 1, "open PRs only"); assert.equal(prs.all, 3);
  const agents = sectionSummary("agents", { ...w, contributorAgentIds: ["helper"] }, 0, ctx);
  assert.equal(agents.count, 1, "a closed contributor is settled"); assert.equal(agents.all, 2);
  assert.equal(agents.state, "1 working · 4 subagents", "the subagent count is the list's unsettled one");
  const tasks = sectionSummary("tasks", w, 0, ctx);
  assert.equal(tasks.count, 1); assert.equal(tasks.all, 3);
  const links = sectionSummary("resources", w, 0, ctx);
  assert.equal(links.count, 2); assert.equal(links.all, 5);
  assert.equal(sectionSummary("prs", workspace({ prs: [pr({ snapshot: snapshot({ state: "OPEN" }) })] }), 0, ctx).all, undefined, "nothing settled: no Show all");
});

test("271: a list shows its unsettled rows, then one 'Show all N' whenever anything is left out", () => {
  type R = { k: string; settled?: boolean };
  const rows: R[] = [{ k: "a" }, { k: "b", settled: true }, { k: "c" }];
  assert.deepEqual(unsettledRows(rows), { shown: [{ k: "a" }, { k: "c" }], all: 3 });
  assert.deepEqual(unsettledRows<R>([{ k: "a" }]), { shown: [{ k: "a" }], all: 0 }, "nothing left out: no Show all");
  assert.equal(unsettledRows<R>(Array.from({ length: 9 }, (_, i) => ({ k: `r${i}` })), 5).shown.length, 4, "a capped section keeps a slot for Show all");
  assert.equal(showAllWords(531), "Show all 531");
  assert.equal(finishedLink({ statusTone: "done" }), true);
  assert.equal(finishedLink({ statusTone: "cancelled" }), true);
  assert.equal(finishedLink({ statusTone: "active" }), false);
  assert.equal(finishedLink({ statusTone: null }), false, "an item with no status is relevant");
});

// ─── 207, spinners-turn-in-step ─────────────────────────────────────────────────────────────────────────────────────

test("207: a working agent's row in the view draws the shared Spinner, never a still LoaderCircle", { timeout: 240_000 }, async () => {
  const v = await renderView(1440, "tab", "view-r-tab-spinner", w => ({ ...w, questions: [], taskAgents: { ...w.taskAgents, [w.mainAgentId]: { title: null, state: "working" } } }));
  try {
    assert.doesNotMatch(v.words(), /"Main agent","Chat"[^]*"Agents"," 1","Main agent"/, "Agents starts folded (invariant 272)");
    await v.press(/^Agents, /);
    assert.match(v.words(), /"Agents"," 1","Main agent"/, "the main agent is listed, working");
    assert.ok(v.probe.spinners > 0, "its row turns: the Spinner (the system spinner, in step)");
    assert.ok(!v.probe.icons.includes("LoaderCircle"), "no still LoaderCircle outside reduced motion");
  } finally { await v.done(); }
});

test("207: under reduced motion the Spinner holds still: the same LoaderCircle mark, for every caller", async () => {
  const src = await readFile(join(root, "client/motion.tsx"), "utf8");
  const spinner = src.slice(src.indexOf("export function Spinner"), src.indexOf("/** The slice of a DOM element"));
  assert.match(spinner, /const reduced = useReducedMotion\(\)/);
  assert.match(spinner, /reduced \? <Icon name="LoaderCircle" size=\{size\} color=\{color\} \/>/);
  const view = await readFile(join(root, "client/view-r.tsx"), "utf8");
  assert.doesNotMatch(view, /"LoaderCircle"/, "the view draws working agents through Spinner only");
});

test("287: a resource row opens the resource; one … on the row's DOM hover holds Details and Unpin, and a phone's long-press opens the same menu", async () => {
  const v = await renderView(1440, "tab", "view-r-tab-row-menu");
  try {
    const dots = () => v.probe.presses.filter(p => p.label === "Actions for Payments data model");
    assert.equal(dots().length, 0, "at rest no row draws its …");
    assert.ok(!v.probe.presses.some(p => p.onHoverIn && /Payments data model/.test(p.label ?? "")), "the row's Pressable never reveals by its own hover");
    await v.pointer(/^follow-up-resource-link:https:\/\/docs\.acme\.dev\/payments\/data-model$/, true);
    assert.equal(dots().length, 1, "the row's DOM hover draws the …");
    // The pointer moving onto the … is still inside the row's View: no mouseleave, so the … stays (react-native-web's
    // Pressable hover would have ended here). Only leaving the row takes it away.
    await v.press("Actions for Payments data model");
    assert.ok(v.probe.presses.some(p => p.label === "Details: Who pinned it and why"), "the menu: Details");
    assert.ok(v.probe.presses.some(p => p.label === "Unpin"), "the menu: Unpin");
    const before = v.probe.rpcs["follow.set-linked-items"] ?? 0;
    // The renderer has no DOM box to anchor a popover at, so the menu draws as the sheet: lift the pointer past its guard.
    const restore = v.lift();
    try { await v.press("Unpin"); } finally { restore(); }
    assert.equal((v.probe.rpcs["follow.set-linked-items"] ?? 0) - before, 1, "Unpin: the one set-linked-items remove, unlink_item's path");
  } finally { await v.done(); }
  const p = await renderView(390, "panel", "view-r-tab-row-menu-phone", w => w, true);
  try {
    await p.press(/^Resources /);
    assert.ok(p.probe.presses.some(x => x.label === "Actions for Payments data model"), "touch: the … always shows");
    // The row itself, not its … (an icon button, whose long-press shows its name: an-icon-says-what-it-is).
    await p.gesture("onLongPress", /^(?!Actions for ).*Payments data model/);
    const restore = p.lift();
    try {
      const before = p.probe.rpcs["follow.set-linked-items"] ?? 0;
      await p.press("Unpin");
      assert.equal((p.probe.rpcs["follow.set-linked-items"] ?? 0) - before, 1, "sheet Unpin: the same remove");
    } finally { restore(); }
  } finally { await p.done(); }
});

test("273: a found link reads as the Linked sheet names it, never its raw key; a phone's found page isn't counted as a resource", async () => {
  // Two links only seen in the work (extracted, no title): a Slack thread and an artifact.
  const found = (l: ReturnType<typeof import("./support/view-r-cost").linked>) => ({ ...l, items: [...l.items, ...[["slack:C0RISK/1772618400.000300", "slack", "https://example.slack.com/archives/C0RISK/p1772618400000300"], ["https://claude.ai/artifact/acme-decline-table", "artifact", "https://claude.ai/artifact/acme-decline-table"]]
    .map(([key, kind, url]) => ({ ...l.items[0]!, key: key!, kind: kind!, url: url!, title: null, why: null, origin: "extracted", by: null }))] });
  const v = await renderView(1440, "tab", "view-r-tab-found-titles", w => w, false, found);
  try {
    await v.press(/more found/);
    assert.doesNotMatch(v.words(), /"slack:C0RISK/, "a Slack thread's key is never its title");
    assert.match(v.words(), /Slack thread/, "the Linked sheet's name for it");
  } finally { await v.done(); }
  const p = await renderView(390, "panel", "view-r-tab-found-phone", w => w, true, found);
  try {
    await p.press(/^Resources /);
    await p.press(/more found/);
    assert.doesNotMatch(p.words(), /Resources · \d+ of \d+/, "the found row is no resource in the step-through");
  } finally { await p.done(); }
});

// ─── 59 (the new view) ──────────────────────────────────────────────────────────────────────────────────────────────

// dismissing-anything-in-needs-you-sends-the-agent-nothing, where it shows: the item open in the reader is the selected
// one, so its x shows without hover, as Home's detail pane and Catch up's card do. 2026-12-06, the developer on
// 2.7.0-beta.23 with a question open in the new view: "where's the dismiss option?" (the x sat at opacity 0).
for (const [place, width] of [["tab", 1440], ["panel", 420]] as const) test(`59: the reader's open question shows its Remove x without hover (${place}, desktop)`, { timeout: 240_000 }, async () => {
  const v = await renderView(width, place, `view-r-dismiss-${place}`);
  try {
    // The panel lands on the Overview, whose Needs-you card shows the first ask in place (invariant 343).
    assert.match(v.words(), /Where should retry state live/, "a question is open in the reader");
    const xs = v.probe.presses.filter(p => /^Remove Q\d+: it no longer needs you/.test(p.label ?? ""));
    assert.ok(xs.length > 0, "the open question has its x");
    for (const x of xs) assert.equal(x.style?.opacity, 1, "shown, not opacity 0 until a hover nobody knows to make");
  } finally { await v.done(); }
});

test("348: the side panel's board carries no chat: no Chat tile, no send box, no last messages (the agent's chat is beside it)", { timeout: 240_000 }, async () => {
  for (const [width, compact, tag] of [[440, false, "view-r-panel-no-chat"], [390, true, "view-r-panel-no-chat-phone"]] as const) {
    const v = await renderView(width, "panel", tag, w => w, compact);
    try {
      assert.ok(!v.probe.layouts.some(l => l.testID === "follow-up-board-agent"), `${width}: no Chat tile in the panel`);
      assert.doesNotMatch(v.words(), /"Chat"/, `${width}: no Chat header in the panel`);
      assert.ok(!(v.probe.inputs as { label?: string }[]).some(i => /reply|message/i.test(i.label ?? "")), `${width}: no send box in the panel`);
      assert.match(v.words(), /"Needs you"/, `${width}: the board itself is drawn`);
    } finally { await v.done(); }
  }
});

test("#633 review: an open task in the new view's reader has Not needed, which opens the same sheet as the Tasks card's", { timeout: 240_000 }, async () => {
  const v = await renderView(1440, "tab", "view-r-tab-not-needed");
  try {
    await v.press(/Run the idempotency-key backfill after #2142 deploys/);
    assert.ok(v.probe.presses.some(p => p.label === "Mark Run the idempotency-key backfill after #2142 deploys not needed"), "the reader offers Not needed");
    await v.press("Mark Run the idempotency-key backfill after #2142 deploys not needed");
    assert.match(v.words(), /Why isn't it needed\?/, "the sheet asks why");
  } finally { await v.done(); }
});
