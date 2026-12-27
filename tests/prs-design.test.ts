// The Pull requests page's design pass, 2026-12-12 (the live review's four approved items). Invented text only.
// 425 `a-fold-hides-more-than-it-costs`: "Show all 7" hid two rows behind a press.
// 426 `headings-step-above-the-text`: a description's headings drew at the text's size, only semibold.
// 427 `a-gear-lands-on-its-settings`: the page's gear opened Following's top, not the page's own settings.
// 428 `one-repository-for-list-and-stats`: List and Stats each had a repository picker, and the header moved between them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as ce } from "react";
import { PAGE, foldHides } from "../shared/paged";
import { parseMarkdown } from "../shared/markdown";
import { PRS_SETTINGS } from "../shared/settings-nav";
import { SETTINGS_INDEX } from "../shared/settings-index.mjs";
import { act, create } from "./support/render";

const root = join(import.meta.dirname, "..");

// ---------- 425 ----------

test("a-fold-hides-more-than-it-costs: a fold hides more than two rows, or none", () => {
  assert.equal(PAGE.slack, 2);
  for (const n of [0, 1, 5, 6, 7]) assert.equal(foldHides(n), false, `${n} rows show whole`);
  assert.equal(foldHides(8), true, "three hidden: Show all 8");
  assert.equal(foldHides(4, 2), false); assert.equal(foldHides(5, 2), true);
});

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Renderer = { root: { findAll(f: (n: Node) => boolean): Node[] }; toJSON(): unknown };
const colors = new Proxy({}, { get: () => "#888888" }) as never;
const theme = { colors, dark: true } as never;
const textOf = (j: unknown): string => typeof j === "string" ? j : Array.isArray(j) ? j.map(textOf).join("") : j && typeof j === "object" ? ((j as { children?: unknown[] }).children ?? []).map(textOf).join("") : "";
async function render(el: unknown) { let r: Renderer | undefined; await act(async () => { r = create(el); }); return r!; }

test("a-fold-hides-more-than-it-costs: a section of 7 shows all 7 with no Show all; 8 folds to 5", async () => {
  const { PagedRows } = await import("../client/paged-list");
  const { Text } = await import("react-native" as string) as { Text: never };
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `Row ${i + 1}`);
  const draw = (n: number) => render(ce(PagedRows as never, { items: rows(n), row: (r: string) => ce(Text, { key: r }, r), open: false, onToggle: () => undefined, theme, compact: false } as never));
  const seven = textOf((await draw(7)).toJSON());
  assert.ok(seven.includes("Row 7") && !seven.includes("Show all"), seven);
  const eight = textOf((await draw(8)).toJSON());
  assert.ok(eight.includes("Row 5") && !eight.includes("Row 6") && eight.includes("Show all 8"), eight);
});

// ---------- 426 ----------

test("headings-step-above-the-text: h1-h3 a size step above the text, h4-h6 its size; all semibold", async () => {
  assert.deepEqual(parseMarkdown("# One\n## Two\n### Three\n#### Four").map(b => b.kind === "heading" ? b.level : 0), [1, 2, 3, 4]);
  const { RichText, headingStyle } = await import("../client/rich-text");
  const base = { fontSize: 13, lineHeight: 19 };
  assert.deepEqual(headingStyle(1, base), { fontWeight: "600", fontSize: 16, lineHeight: 23 });
  assert.deepEqual(headingStyle(3, base), { fontWeight: "600", fontSize: 14, lineHeight: 20 });
  assert.deepEqual(headingStyle(4, base), { fontWeight: "600" });
  const r = await render(ce(RichText as never, { markdown: colors, style: base } as never, "## Testing\n\nRan the suite."));
  const head = r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "header")[0]!;
  const flat = Object.assign({}, ...[head.props.style].flat(5).filter(Boolean));
  assert.equal(flat.fontSize, 15, "h2 at 13 + 2");
});

test("a pull request's words have one reading style: sections apart, clear bullets, code without a box, soft text over 7:1", async () => {
  const { RichText } = await import("../client/rich-text");
  const { text } = await import("../client/kit");
  const { contrast } = await import("../client/theme");
  const themes = {
    dark: { surface0: "#181b1a", foreground: "#fafafa", foregroundMuted: "#a1a5a4", accent: "#20744a", border: "#303432" },
    light: { surface0: "#ffffff", foreground: "#18181b", foregroundMuted: "#71717a", accent: "#20744a", border: "#e4e4e7" },
    // A pale muted tone on a light ground: its share backs off until it reads.
    pale: { surface0: "#ffffff", foreground: "#18181b", foregroundMuted: "#a1a1aa", accent: "#ffd84d", border: "#e4e4e7" },
  };
  const source = "Opening words.\n\n## Testing\n\n- Ran `npm test`\n- Twice\n\n> Quoted words\n\n```\nnpm run check\n```";
  type Look = Record<string, unknown>;
  const flat = (style: unknown): Look => Object.assign({}, ...[style].flat(5).filter(Boolean));
  for (const [name, c] of Object.entries(themes)) {
    const base = text(c as never).reading;
    const soft = contrast(base.color, c.surface0)!, full = contrast(c.foreground, c.surface0)!;
    assert.ok(soft >= 7 && soft < full - 1, `${name}: the words are softer than the foreground (${soft.toFixed(1)} of ${full.toFixed(1)})`);
    for (const reading of [true, false]) {
      const r = await render(ce(RichText as never, { [reading ? "reading" : "markdown"]: c, style: base } as never, source));
      const looks = (words: string) => r.root.findAll(n => typeof n.type === "string" && n.props.children !== undefined && [n.props.children].flat(3).includes(words)).map(n => flat(n.props.style));
      const head = flat(r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "header")[0]!.props.style);
      const list = flat(r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "list")[0]!.props.style);
      const code = looks("npm test")[0]!, bullet = looks("•")[0]!;
      if (!reading) { assert.ok(code.backgroundColor, "a card's code keeps its box"); assert.equal(head.fontSize, 17); assert.equal(head.marginTop, undefined); assert.equal(list.gap, 2); continue; }
      assert.equal(head.fontSize, 20); assert.equal(head.marginTop, 18); assert.equal(head.color, c.foreground);
      assert.equal(list.gap, 8); assert.equal(bullet.fontSize, 17);
      assert.equal(code.backgroundColor, undefined, "no box behind inline code");
      const [red, green, blue] = String(code.color).match(/\d+/g)!.map(Number);
      assert.ok(Math.max(red!, green!, blue!) - Math.min(red!, green!, blue!) <= 10, `${name}: code is neutral, never a link's colour (${code.color})`);
      assert.match(String(code.fontFamily), /mono|Menlo/i);
      const own = (n: { children: unknown[] }): string => n.children.map(x => typeof x === "string" ? x : own(x as never)).join("");
      const quoted = flat(r.root.findAll(n => n.type === "Text" && own(n as never) === "Quoted words")[0]!.props.style);
      for (const [what, look] of [["code", code], ["bullet", bullet], ["quote", quoted]] as [string, Look][]) assert.ok(contrast(String(look.color), c.surface0)! >= 7, `${name}: ${what} reads at 7:1 (${look.color})`);
      assert.ok(r.root.findAll(n => typeof n.type === "string" && !!flat(n.props.style).borderWidth && !!flat(n.props.style).backgroundColor).length, "a code block keeps its box");
    }
  }
});

test("a title's link keeps the title's colour until the pointer or focus is on it", async () => {
  const { LinkedText, PrLinksProvider } = await import("../client/rich-text");
  const known = Object.assign(new Map(), { words: { "APP-9": "https://linear.app/acme/issue/APP-9" }, look: { color: "#20744a" } });
  const r = await render(ce(PrLinksProvider as never, { prs: known } as never, ce(LinkedText as never, { rest: { color: "#18181b" } } as never, "APP-9: Keep the filters")));
  const colour = () => Object.assign({}, ...[r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "link")[0]!.props.style].flat(5).filter(Boolean)).color;
  const holder = r.root.findAll(n => typeof n.type === "string" && typeof n.props.onMouseEnter === "function")[0]!.props as unknown as Record<string, () => void>;
  assert.equal(colour(), "#18181b");
  for (const [on, off] of [["onMouseEnter", "onMouseLeave"], ["onFocus", "onBlur"]] as const) {
    await act(async () => holder[on]!()); assert.equal(colour(), "#20744a", on);
    await act(async () => holder[off]!()); assert.equal(colour(), "#18181b", off);
  }
  // With both, either one leaving keeps the look: the pointer passing over a link that has the keyboard's focus.
  for (const [first, second] of [["onMouseLeave", "onBlur"], ["onBlur", "onMouseLeave"]] as const) {
    await act(async () => { holder.onFocus!(); holder.onMouseEnter!(); });
    await act(async () => holder[first]!()); assert.equal(colour(), "#20744a", first);
    await act(async () => holder[second]!()); assert.equal(colour(), "#18181b", second);
  }
});

test("a heading's air follows the parser's own rule for a heading", async () => {
  const { isHeading, parseMarkdown } = await import("../shared/markdown");
  for (const [source, yes] of [["## Tests", true], ["   ## Tests", true], ["    ## Tests", false], ["#hashtag and words", false], ["####### seven", false], ["Words\n## later", false]] as const) {
    assert.equal(isHeading(source), yes, source);
    assert.equal(parseMarkdown(source)[0]!.kind === "heading", yes, `the parser agrees on ${source}`);
  }
});

// ---------- 427 ----------

test("a-gear-lands-on-its-settings: the page's gear opens its own settings, per view, revealed like a search pick", async () => {
  for (const id of Object.values(PRS_SETTINGS)) assert.ok(SETTINGS_INDEX.some(e => e.id === id), `${id} is in the settings index`);
  const src = await readFile(join(root, "index.client.tsx"), "utf8");
  const prs = src.slice(src.indexOf("const PrsScreen"), src.indexOf("const Prs = "));
  assert.ok(!/openSettings: \(\) => openSettings\("agents"\)/.test(prs), "never another page's top");
  assert.match(prs, /openSettingAt\(PRS_SETTINGS\.stats/);
  assert.match(prs, /view === "stats" \? PRS_SETTINGS\.stats : PRS_SETTINGS\.list/);
  const { openSettingAt, pendingFor } = await import("../client/settings-reveal");
  const opened: string[] = []; const unfolded: string[] = [];
  openSettingAt(PRS_SETTINGS.list, c => opened.push(c), f => unfolded.push(f));
  assert.deepEqual(opened, ["reviewers"]);
  assert.equal(pendingFor("reviewers")?.entry.id, PRS_SETTINGS.list, "the Pull requests screen reveals the Pull requests section");
});

// ---------- 428 ----------

const sum = (n: number, median: number | null) => ({ n, median, p75: median });
const statsOut = { repo: "example/app", repos: [{ repo: "example/app", state: "on" }, { repo: "example/web", state: "paused" }], period: "week", range: { start: 1_767_996_000, end: 1_768_118_400 }, clock: "calendar", timeZone: "Africa/Cairo", hours: { days: [0, 1, 2, 3, 4], from: 540, to: 1080 },
  model: { team: { opened: 9, openedStacks: 7, merged: 6, wait: sum(9, 7200), timeToMerge: sum(0, null), reviewToMerge: sum(0, null), waitingNow: 1, reviews: 8, mergedWithoutReview: 0, deletedUsers: 0, bots: 0, sizes: {} },
    people: ["ava", "ben"].map((login, i) => ({ login, opened: 5 - i, openedStacks: 5 - i, merged: 3, wait: sum(3, 3600), reviews: 4, reviewStacks: 4, turnaround: sum(2, 3600) })), waiting: [], stale: 0 },
  person: null, sync: null, teamNotice: null, empty: null };

test("one-repository-for-list-and-stats: under the page's header, Stats draws no picker of its own", async () => {
  const { Leaderboard } = await import("../client/pr-stats");
  const buttons = (r: Renderer) => r.root.findAll(n => typeof n.type === "string" && typeof n.props.accessibilityLabel === "string" && (n.props.accessibilityLabel as string).startsWith("Repository:"));
  for (const compact of [false, true]) {
    const props = { theme, compact, now: 1_768_118_400, period: "week", sort: "opened", onSort: () => {}, onPeriod: () => {}, onRepo: () => {}, onPerson: () => {}, out: statsOut };
    assert.equal(buttons(await render(ce(Leaderboard as never, props as never))).length, 1, "standalone: its own picker");
    assert.equal(buttons(await render(ce(Leaderboard as never, { ...props, picker: false } as never))).length, 0, "under the page: the header's");
  }
});

test("one-repository-for-list-and-stats: one repository with no All is named, not a menu", async () => {
  const { RepoMenu } = await import("../client/repo-menu");
  const r = await render(ce(RepoMenu as never, { theme, compact: false, value: "example/app", choices: [{ value: "example/app" }], onPick: () => {} } as never));
  assert.equal(r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "button").length, 0);
  assert.match(textOf(r.toJSON()), /example\/app/);
});

test("one-repository-for-list-and-stats: one kept repository, the header's picker in both views, the sections column in Stats", async () => {
  const src = await readFile(join(root, "client/prs.tsx"), "utf8");
  assert.match(src, /useViewChoice<string \| null>\("prs_repo"/, "one selection, kept across the views' screens and saved (invariant 500)");
  assert.match(src, /useInboxRead\(on(, fleet)?\)/, "Stats reads the list too, for its column");
  const stats = src.slice(src.indexOf('if (view === "stats") {'), src.indexOf("if (!on) return"));
  assert.match(stats, /<SectionsColumn /, "Stats keeps the sections column, so the header holds its place");
  assert.match(stats, /onRepo: setRepo/, "Stats picks the page's repository");
  const header = src.slice(src.indexOf("function PageHeader("), src.indexOf("function SectionsColumn("));
  assert.ok(!/view === "list" && picker/.test(header), "the picker shows in both views");
  const index = await readFile(join(root, "index.client.tsx"), "utf8");
  assert.match(index, /<StatsPage [^>]*embedded link=\{link\}/);
});
