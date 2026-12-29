import test from "node:test";
import { rmSync, fileTempDir } from "./support/store-temp-dir";
import { join } from "node:path";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, cpSync, writeFileSync } from "node:fs";
import { TABLES, buildSettingsIndex, renderSettingsIndex, OUT } from "../scripts/settings-index.mjs";
import { SETTINGS_INDEX_CATEGORIES } from "../shared/settings-index.mjs";
import { SYNONYMS, closestCategory, groupSettingHits, searchSettings, settingPath } from "../shared/settings-search.mjs";
import { ENGLISH_SETTINGS, ENGLISH_SETTINGS as SETTINGS_INDEX, settingsForAgent } from "../shared/settings-agent.mjs";
import { SETTINGS_CATEGORIES, readOpen, writeOpen } from "../shared/settings-nav";
import { ROOT_ID, findSettingRow, holdReveal, pickSetting, revealPending, revealSetting } from "../client/settings-reveal";
import { callableTools, findActions } from "../server/mcp.mjs";
import { until } from "./support/until";

// Invariant 268, every-setting-is-findable: Settings search's index is read from the settings screens themselves
// (scripts/settings-index.mjs), never a hand-kept list, and every setting it holds is found by the words people use.

const built = buildSettingsIndex();
const top = (q: string) => searchSettings(q, ENGLISH_SETTINGS)[0]?.entry;
const labels = (q: string, n = 5) => searchSettings(q, ENGLISH_SETTINGS).slice(0, n).map(h => h.entry.label);

test("the built index is the one the screens build, and the walk read every label", () => {
  assert.equal(readFileSync(new URL(`../${OUT}`, import.meta.url), "utf8"), renderSettingsIndex(built), "run node scripts/settings-index.mjs");
  assert.deepEqual(built.unread, [], "a settings row's label the walk can't read: make it static, or list it in UNREAD_OK with why");
});

test("every category is indexed, in the tabs' order and words", () => {
  assert.deepEqual(SETTINGS_INDEX_CATEGORIES, SETTINGS_CATEGORIES.map(c => ({ id: c.id, title: c.title })));
  for (const c of SETTINGS_CATEGORIES) assert.ok(SETTINGS_INDEX.filter(e => e.category === c.id).length >= 2, `${c.id} has settings in the index`);
  const ids = SETTINGS_INDEX.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
});

test("every static settings row in the client is in the index (a screen the walk doesn't reach fails here)", () => {
  // A table's rows (TABLES) carry their per-row selects as choices: Provider, Model, Effort under each role.
  const indexed = new Set([...SETTINGS_INDEX.flatMap(e => [e.label, ...(e.also ?? [])]), ...TABLES.flatMap(t => t.options)]);
  const missing: string[] = [];
  for (const name of readdirSync(new URL("../client/", import.meta.url))) {
    if (!name.endsWith(".tsx")) continue;
    const src = readFileSync(new URL(`../client/${name}`, import.meta.url), "utf8");
    for (const m of src.matchAll(/<(SettingsSwitch|SettingsSelect|SettingsAction|SettingsInput|SettingsRow|SettingsSection)\b[^>]*?\s(?:label|title)="([^"]+)"/g)) {
      const label = m[2];
      if (/^(Couldn't|Could not|Try loading|Replace invalid|Use the default|Loading)\b/.test(label)) continue;
      if (!indexed.has(label)) missing.push(`${name}: ${m[1]} "${label}"`);
    }
  }
  assert.deepEqual(missing, [], "a settings row outside the screens FollowSettings renders: reach it from a category, or it isn't a setting");
});

test("synonyms name settings that exist", () => {
  const ids = new Set(SETTINGS_INDEX.map(e => e.id));
  assert.deepEqual(Object.keys(SYNONYMS).filter(id => !ids.has(id)), []);
});

test("every setting is found by its own label, first or among settings with the same label", () => {
  for (const e of SETTINGS_INDEX) {
    const hits = searchSettings(e.label, SETTINGS_INDEX, Infinity);
    const best = hits[0]?.rank;
    const peers = hits.filter(h => h.rank.tier === best?.tier && h.rank.strength === best?.strength);
    assert.ok(peers.some(h => h.entry.id === e.id) || hits.slice(0, 8).some(h => h.entry.id === e.id), `"${e.label}" finds ${e.id}`);
  }
});

test("forgiving matching: case, word order, partial words, a typo, words people use", () => {
  assert.equal(top("FIXES SENT AT ONCE")?.label, "Fixes sent at once");
  assert.equal(top("once fixes")?.label, "Fixes sent at once");
  assert.equal(top("fixes sen")?.label, "Fixes sent at once");
  assert.equal(top("language")?.label, "Language"); assert.ok(labels("langauge", 2).includes("Language"));
  assert.equal(top("composr pill")?.label, "What needs you, above the message box");
  assert.ok(labels("shortcut").includes("Search from anywhere"));
  assert.ok(labels("notifications").includes("A row for each agent that needs you"));
  assert.ok(labels("model", 8).includes("Assistant"));
  assert.ok(labels("changelog").includes("Release notes and past updates"));
  assert.equal(top("ranker")?.label, "AI priority");
});

test("'keyboard' finds the two shortcuts, never Language", () => {
  const SHORTCUTS = ["general.keys.search-from-anywhere", "general.keys.start-work-from-anywhere"];
  for (const q of ["keyboard", "keyboard shortcut"]) {
    const ids = searchSettings(q, ENGLISH_SETTINGS).map(h => h.entry.id);
    assert.deepEqual(ids.slice(0, 2).sort(), SHORTCUTS, q);
    assert.ok(!ids.includes("general.keys.language"), `${q} finds Language`);
  }
});

/** Names from before 2.11's settings pages that share no word with today's: SYNONYMS carries them. */
const OLD_NAMES = {
  "How Follow-up updates": "general.updates", "The queue holds": "reviewers.how-they-ship.label-goes-on",
  "Most of GitHub's hourly limit stats may use": "reviewers.statistics.most-of-github-s-hourly-limit",
  "Count stacks fairly": "reviewers.statistics.start-a-stacked-pull-request-s-clock-when-its-turn-comes",
  "Add a rule": "new.where-work-goes", "Flag merged and closed PRs": "display.home-and-the-sidebar-list.finished-workspaces-go-to-the-bottom",
  "Opening from the sidebar and Home": "display.opening", "Try new things": "display.new-still-changing",
};
test("a setting is still found by the name it had before", () => {
  const lost = (Object.entries(OLD_NAMES)).filter(([q, id]) => !searchSettings(q, ENGLISH_SETTINGS).slice(0, 5).some(h => h.entry.id === id)).map(([q]) => q);
  assert.deepEqual(lost, []);
});

test("How they ship's workflows: 'workflow' and 'review' land on the workflow rows", () => {
  const workflow = searchSettings("workflow", ENGLISH_SETTINGS).map(h => settingPath(h.entry));
  assert.equal(workflow[0], "Pull requests → How they ship → Ways to ship");
  for (const row of ["Ship with", "Merge method", "Review", "Review comments"]) assert.ok(workflow.includes(`Pull requests → Ways to ship → ${row}`), `workflow finds ${row}`);
  assert.equal(top("mark ready")?.label, "Mark it ready for review", "a step's switch, though its row is one of a workflow's");
  const review = searchSettings("review", ENGLISH_SETTINGS).slice(0, 5).map(h => settingPath(h.entry));
  assert.ok(review.includes("Pull requests → Ways to ship → Review"), JSON.stringify(review));
  assert.ok(review.includes("Pull requests → Ways to ship → Review comments"), JSON.stringify(review));
  assert.equal(top("graphite")?.label, "Ways to ship");
  assert.equal(top("workflows")?.label, "Ways to ship", "the word it had before");
});

test("action words are optional and lift switches: 'turn off the pill' finds the switch", () => {
  assert.equal(top("turn off the composer pill")?.label, "What needs you, above the message box");
  assert.equal(top("disable trust bypass")?.label, "Approve prompts for agents with full access");
  assert.equal(top("enable auto-send")?.kind, "switch");
  // A query of only such words still searches them.
  assert.ok(searchSettings("show", ENGLISH_SETTINGS).length > 0);
});

const RANK = "brief.what-decides-your-order.rank-my-work-from-my-sources";
test("a big feature's one switch is findable by its name (invariant 242, FeatureSwitch)", () => {
  for (const [q, id] of [["turn off Dispatch", "new.dispatch"], ["disable sources", RANK], ["rank my work", RANK]] as const) {
    const hit = top(q);
    assert.equal(hit?.id, id, q); assert.equal(hit?.kind, "switch", q);
  }
  // Bare "Dispatch" is also Agents' Dispatch agent row: both carry the exact name, so the switch is among the first two.
  assert.ok(searchSettings("Dispatch", ENGLISH_SETTINGS).slice(0, 2).some(h => h.entry.id === "new.dispatch"));
});

test("a query reaches across categories, grouped in the tabs' order with the best hit's group first", () => {
  const hits = searchSettings("auto-send", ENGLISH_SETTINGS);
  const cats = new Set(hits.map(h => h.entry.category));
  assert.ok(cats.size >= 1);
  const groups = groupSettingHits(searchSettings("review", ENGLISH_SETTINGS));
  assert.ok(groups.length >= 2, "review is on more than one page");
  assert.equal(groups[0].hits[0].entry.id, searchSettings("review", ENGLISH_SETTINGS)[0].entry.id);
  for (const g of groups) assert.ok(g.hits.every(h => h.entry.category === g.category));
});

test("matches are marked in the label, and a match elsewhere says where", () => {
  const hit = searchSettings("fixes once", ENGLISH_SETTINGS)[0];
  assert.deepEqual(hit.labelRanges, [[0, 5], [14, 18]]);
  const via = searchSettings("hotkey", ENGLISH_SETTINGS).find(h => h.entry.label === "Search from anywhere")!;
  assert.equal(via.via?.label, "Also called");
});

test("no match says so, and points at the closest category when its words are there", () => {
  assert.deepEqual(searchSettings("xyzzy plover", ENGLISH_SETTINGS), []);
  assert.equal(closestCategory("xyzzy plover", ENGLISH_SETTINGS), null);
  assert.deepEqual(searchSettings("composer workdays", ENGLISH_SETTINGS), []);
  assert.ok(closestCategory("composer workdays", ENGLISH_SETTINGS), "each word alone is somewhere");
  assert.deepEqual(searchSettings("   ", ENGLISH_SETTINGS), []);
});

test("numbers never fuzz", () => {
  assert.deepEqual(searchSettings("4123", ENGLISH_SETTINGS), []);
});

test("a pick opens the setting's folds and switches to its category", () => {
  const entry = SETTINGS_INDEX.find(e => e.folds.length > 0)!;
  for (const f of entry.folds) assert.equal(readOpen(f, false), false);
  const opened: string[] = [];
  pickSetting(entry, id => opened.push(id), id => writeOpen(id, true));
  assert.deepEqual(opened, [entry.category]);
  for (const f of entry.folds) assert.equal(readOpen(f, false), true, `fold ${f} opened`);
});

type FakeNode = { textContent: string; children: FakeNode[]; parentElement: FakeNode | null; tag: string };
const el = (tag: string, kids: (FakeNode | string)[]): FakeNode => {
  const node: FakeNode = { tag, textContent: "", children: [], parentElement: null };
  for (const k of kids) { const child = typeof k === "string" ? { tag: "text", textContent: k, children: [], parentElement: null } : k; child.parentElement = node; node.children.push(child); }
  node.textContent = node.children.map(c => c.textContent).join("");
  return node;
};
test("the reveal finds the setting's row in the page: its label widened to the row, never the card", () => {
  const row = el("row", [el("labels", [el("label", ["Fixes sent at once"]), el("hint", ["How many it sends."])]), el("value", ["3"])]);
  const other = el("row", [el("label", ["Pause fixes in a workspace that has been quiet for"]), el("value", ["3 days"])]);
  const card = el("card", [other, row]);
  const root = el("root", [el("section", [el("title", ["Advanced"]), card])]);
  assert.equal(findSettingRow(root as never, { label: "Fixes sent at once", hint: "How many it sends." }), row);
  assert.equal(findSettingRow(root as never, { label: "Nothing here", hint: null }), null);
});

test("a section is revealed by its heading alone, never widened to its card while the card is still loading (invariant 427)", () => {
  // The Stats gear reveals the PR statistics section. Found while its repository list was still short, the heading
  // widened to the whole section; the list filled in and the block outgrew the screen, so centring it put the heading
  // above the top (prs-design gear-stats, phone and 1440, 2026-12-19).
  const title = el("title", ["PR statistics"]);
  const section = el("section", [title, el("card", [el("row", [el("label", ["acme/app"]), el("value", ["On"])])])]);
  const root = el("root", [section]);
  assert.equal(findSettingRow(root as never, { label: "PR statistics", hint: "Who opens PRs.", kind: "section" }), title.children[0], "the heading's own text, not the section");
  assert.equal(findSettingRow(root as never, { label: "PR statistics", hint: "Who opens PRs." }), section, "without the kind it widens, as rows do");
});

test("a workflow's setting lands on the Ways to ship fold while the workflow's own row is closed", async () => {
  // As client/shipping.tsx draws it: the fold's heading goes on with the workflows' names, and each workflow is closed.
  const heading = el("text", ["Ways to ship · Agent merges, Team review"]);
  const root = el("root", [el("section", [el("title", ["How they ship"]), el("card", [el("fold", [el("head", [heading]), el("row", [el("label", ["Agent merges"]), el("line", ["GitHub · Squash"])])])])])]);
  let marked: unknown = null;
  const mark = (n: FakeNode) => { Object.assign(n, { scrollIntoView() {}, animate(this: unknown) { marked = this; } }); n.children.forEach(mark); };
  mark(root); Object.assign(root, { offsetParent: {} });
  const doc = { querySelector: () => root, querySelectorAll: () => [root] };
  for (const id of ["reviewers.how-they-ship.ways-to-ship", "reviewers.ways-to-ship.ship-with"]) {
    const entry = SETTINGS_INDEX.find(e => e.id === id)!;
    assert.ok(entry, id);
    assert.equal(revealSetting(entry, doc as never, { accent: "#3b82f6", surface0: "#ffffff", foreground: "#111111" } as never, true), true, id);
    assert.equal(marked, heading.children[0], id); marked = null;
  }
});

test("on web a pick is revealed on the screen that shows it: the row scrolls to the middle and is marked", async () => {
  const entry = SETTINGS_INDEX.find(e => e.label === "Fixes sent at once")!;
  // The category's page as Paseo draws it after the switch: the previous screen's copy still mounted but hidden.
  type Live = FakeNode & { offsetParent?: unknown; scrolled?: object; marked?: { keys: Record<string, unknown>[]; opts: Record<string, unknown> }; scrollIntoView?(o: object): void; animate?(k: Record<string, unknown>[], o: Record<string, unknown>): void };
  const live = (n: FakeNode): Live => Object.assign(n, { scrollIntoView(this: Live, o: object) { this.scrolled = o; }, animate(this: Live, keys: Record<string, unknown>[], opts: Record<string, unknown>) { this.marked = { keys, opts }; } });
  const rowOf = () => live(el("row", [el("labels", [el("label", ["Fixes sent at once"]), el("hint", [entry.hint ?? ""])]), el("value", ["2"])]));
  const hiddenRow = rowOf(), shownRow = rowOf();
  const hidden = Object.assign(el("root", [el("card", [el("row", [el("label", ["Pause fixes in a workspace that has been quiet for"])]), hiddenRow])]), { offsetParent: null });
  const shown = Object.assign(el("root", [el("section", [el("title", ["Advanced"]), el("card", [el("row", [el("label", ["Pause fixes in a workspace that has been quiet for"])]), shownRow])])]), { offsetParent: {} });
  const queried: string[] = [];
  const doc = { querySelector: () => hidden, querySelectorAll: (q: string) => { queried.push(q); return [hidden, shown]; } };
  const colors = { accent: "#3b82f6", surface0: "#ffffff", foreground: "#111111" } as never;
  const switched: string[] = [];
  pickSetting(entry, id => switched.push(id), () => undefined);
  assert.deepEqual(switched, ["agents"]);
  // Another category's screen leaves the pick alone; the screen that shows it reveals it.
  assert.equal(revealPending("display", doc as never, colors), undefined);
  const stop = revealPending("agents", doc as never, colors);
  await until(() => !!shownRow.marked, "the shown row's mark");
  stop?.();
  assert.ok(queried.every(q => q === `[data-testid="${ROOT_ID}"]`));
  assert.equal(hiddenRow.marked, undefined, "never the hidden copy");
  assert.deepEqual(shownRow.scrolled, { block: "center", behavior: "smooth" });
  assert.ok(shownRow.marked, "the row on screen is marked");
  assert.match(String(shownRow.marked!.keys[0].backgroundColor), /^rgba?\(|^#/);
  assert.ok(Number(shownRow.marked!.opts.duration) >= 2000, "long enough to see");
  // Done: a second reveal finds nothing pending.
  assert.equal(revealPending("agents", doc as never, colors), undefined);
});

test("a revealed row stays pinned while cards above it load (invariant 427): any growth above re-centres it, until the developer scrolls", () => {
  // A fake clock and page: the row sits 64 px into the settings root; cards above it load late and push it down.
  let now = 0; const timers: { at: number; fn: () => void }[] = [];
  const schedule = (fn: () => void, ms: number) => { const t = { at: now + ms, fn }; timers.push(t); return t; };
  const cancel = (t: unknown) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); };
  const run = (ms: number) => { const end = now + ms; for (;;) { timers.sort((a, b) => a.at - b.at); const t = timers[0]; if (!t || t.at > end) break; timers.shift(); now = t.at; t.fn(); } now = end; };
  let rowTop = 64; let scrolled = 0; const scrolls: object[] = [];
  // Scrolling moves the root and the row together; only growth above the row changes its offset in the root.
  const root = { getBoundingClientRect: () => ({ top: -scrolled }) };
  const row = { getBoundingClientRect: () => ({ top: rowTop - scrolled }), scrollIntoView(o: object) { scrolls.push(o); scrolled = rowTop - 400; } };
  const listeners = new Map<string, () => void>();
  const doc = { addEventListener: (t: string, f: () => void) => listeners.set(t, f), removeEventListener: (t: string) => listeners.delete(t) };
  holdReveal(row as never, root as never, doc as never, { schedule, cancel });
  run(300);
  assert.equal(scrolls.length, 0, "nothing moved: no re-scroll");
  rowTop += 320; run(300); // How they ship's card loads above the row
  assert.equal(scrolls.length, 1, "growth above the row re-centres it");
  assert.deepEqual(scrolls[0], { block: "center", behavior: "auto" });
  rowTop += 160; run(4000); // a later card, seconds on
  assert.equal(scrolls.length, 2, "a late card is caught too");
  listeners.get("wheel")?.(); // the developer scrolls on their own: the pin lets go
  rowTop += 200; run(1000);
  assert.equal(scrolls.length, 2, "after the developer's own scroll nothing pulls the page back");
  assert.equal(listeners.size, 0, "its listeners are gone");
  // Untouched, it lets go on its own after the hold window.
  const quiet = new Map<string, () => void>(); scrolls.length = 0;
  const stop = holdReveal(row as never, root as never, { addEventListener: (t: string, f: () => void) => quiet.set(t, f), removeEventListener: (t: string) => quiet.delete(t) } as never, { schedule, cancel });
  run(60_000); rowTop += 500; run(1000);
  assert.equal(scrolls.length, 0); assert.equal(quiet.size, 0); assert.equal(timers.length, 0);
  stop();
});

test("find_action lists the settings a query names, from the same index", () => {
  const callable = callableTools(false, false, false, true, true);
  const found = findActions({ query: "fixes sent at once" }, callable) as { settings?: { setting: string }[] };
  assert.equal(found.settings?.[0]?.setting, "Settings → Agents → What Follow-up does by itself → Fixes sent at once");
  assert.deepEqual(settingsForAgent("fixes sent at once")[0], found.settings?.[0]);
  assert.equal(settingPath(top("fixes sent at once")!), "Agents → What Follow-up does by itself → Fixes sent at once");
});


test("translated templates resolve exactly the same static values as literal templates", () => {
  const root = fileTempDir("settings-text-");
  try {
    for (const dir of ["client", "shared"]) cpSync(new URL(`../${dir}`, import.meta.url), join(root, dir), { recursive: true });
    writeFileSync(join(root, "shared/text/fixture.ts"), 'export default texts({fixture: {label: ["Resolver {{name}}", "Test row"]}});');
    const path = join(root, "client/display.tsx");
    const source = readFileSync(path, "utf8");
    const slot = 'label={tr("settings.display.searchFromAnywhere")}';
    for (const value of ['"Acme"', 'unknownName', 'condition ? "Acme" : "Other"']) {
      const entries = (expression: string) => {
        writeFileSync(path, source.replace(slot, `label={${expression}}`));
        return buildSettingsIndex(root).entries;
      };
      assert.deepEqual(entries(`tr("fixture.label", { name: ${value} })`), entries('`Resolver ${' + value + '}`'), value);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
