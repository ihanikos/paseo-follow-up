// Invariants 421 (`a-chevron-opens-its-list`), 422 (`a-link-holds-any-words`) and 423
// (`a-default-split-follows-its-width`), 424 (`a-block-has-content`), 430 (`a-table-head-keeps-its-words`), 2026-12-12. Invented text only.
// 424: a PR waiting on the developer's review drew a bare STATUS head in the pane with nothing under it.
// 423: the Pull requests pane opened at 559 px or 722 px in the same 1440 window, depending on how the page was
// reached: its default share jumped from 0.5 to 0.65 at 1100 px and was read from a width measured outside the split.
// 421: the Pull requests page's repository filter drew a folder, its value and a chevron, but each press stepped to the
// next repository instead of opening a list. A control drawn with a chevron opens its list; a pick changes the value.
// 422: a review bot's link whose words are an image and a label over several lines (`[`, newline, image, words,
// newline, `](url)`) read as raw marks: the link's words could hold neither a `[` nor a `]`, so the image inside broke it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createElement as ce } from "react";
import { parseInline, parseMarkdown, type MdSpan } from "../shared/markdown";
import { bodyMarkdown } from "../shared/pr-inbox";
import { inline } from "../shared/card-md";
import { act, create } from "./support/render";

const URL_ = "https://review-bot.example.com/open?action=fix-all&repo=example%2Fapp&pr=4107&token=c2FtcGxl";
const BADGE = "https://review-bot.example.com/badges/fix-all.svg";
const spansOf = (md: string): MdSpan[] => parseMarkdown(md).flatMap(b => b.kind === "paragraph" ? b.spans : b.kind === "list" ? b.items.flatMap(i => i.spans) : []);
const raw = (spans: MdSpan[]) => spans.filter(s => !s.url && /\[|\]\(|review-bot\.example\.com/.test(s.text)).map(s => s.text);

// ---------- 422: the parser ----------

test("a-link-holds-any-words: an image and words over several lines are one link", () => {
  const md = `Found 1 issue.\n\n[\n![Fix All in Editor](${BADGE}) Fix All in Editor\n](${URL_})`;
  const link = spansOf(md).filter(s => s.url === URL_);
  assert.deepEqual(raw(spansOf(md)), [], "no raw [, ]( or URL left as words");
  assert.equal(link.length, 2, "the image and its words, both inside the link");
  assert.deepEqual(link[0], { text: "Fix All in Editor", url: URL_, image: BADGE });
  assert.equal(link[1]!.text, " Fix All in Editor", "the line breaks around the words read as nothing at the ends");
});

test("a-link-holds-any-words: the <img> tag form, as a PR body or comment carries it", () => {
  const md = bodyMarkdown(`\`plan\` can be undefined here.\n\n[\n<img alt="Fix in Editor" src="${BADGE}" width="120" height="28"> Fix in Editor\n](${URL_})`);
  const spans = spansOf(md);
  assert.deepEqual(raw(spans), []);
  assert.ok(spans.some(s => s.image === BADGE && s.url === URL_), "the image links");
  assert.ok(spans.some(s => s.text.trim() === "Fix in Editor" && s.url === URL_ && !s.image), "the words link");
});

test("a-link-holds-any-words: brackets inside a link's words, nested or escaped, and links that wrap mid-words", () => {
  assert.deepEqual(parseInline("see [the [draft] notes](https://example.com/n)"), [{ text: "see " }, { text: "the [draft] notes", url: "https://example.com/n" }]);
  assert.deepEqual(parseInline("[a \\] b](https://example.com/b)"), [{ text: "a ] b", url: "https://example.com/b" }]);
  assert.deepEqual(parseMarkdown("Read [the\nlong guide](https://example.com/g) first.")[0], { kind: "paragraph", spans: [{ text: "Read " }, { text: "the long guide", url: "https://example.com/g" }, { text: " first." }] });
  // A badge link on one line, as README badges are written.
  assert.deepEqual(parseInline(`[![build](${BADGE})](${URL_})`), [{ text: "build", url: URL_, image: BADGE }]);
});

test("a-link-holds-any-words: what isn't a link still reads as typed, nothing dropped", () => {
  for (const s of ["[ not closed ![i](https://example.com/i.png) words", "a ] stray", "[x] then [y](javascript:alert(1))", "[a [b](https://example.com/b)"]) {
    const spans = parseInline(s);
    assert.ok(!spans.some(x => x.url?.startsWith("javascript")), s);
    const words = spans.map(x => x.text).join("");
    for (const w of s.replace(/!\[i\]\([^)]*\)/, "i").split(/[\s[\]()!]+/).filter(w => w && !w.startsWith("https") && !w.startsWith("example") && !w.startsWith("javascript") && !w.startsWith("alert")))
      assert.ok(words.includes(w), `${s}: "${w}" kept in ${JSON.stringify(spans)}`);
  }
  // An unclosed bracket before a real link doesn't swallow it.
  assert.deepEqual(parseInline("[a [b](https://example.com/b)").filter(x => x.url), [{ text: "b", url: "https://example.com/b" }]);
  // A link across a blank line is two paragraphs, as GitHub reads it.
  assert.equal(parseMarkdown(`[\n\nwords](${URL_})`).length, 2);
});

test("a-link-holds-any-words: a wrapped list item keeps its image link", () => {
  const items = parseMarkdown(`- [![Fix](${BADGE}) Fix](${URL_})\n  and more words`).flatMap(b => b.kind === "list" ? b.items : []);
  assert.equal(items.length, 1);
  assert.ok(items[0]!.spans.some(s => s.image === BADGE && s.url === URL_), JSON.stringify(items[0]!.spans));
  assert.ok(items[0]!.spans.some(s => s.text.includes("and more words")));
});

test("a-link-holds-any-words: a card's inline runs read a linked image as its link", () => {
  const runs = inline(`[![Fix](${BADGE}) Fix now](${URL_})`);
  assert.ok(runs.length > 0 && runs.every(r => r.url === URL_), JSON.stringify(runs));
});

/**
 * Twice the text takes about twice the reads of it (a walk per marker takes four times as many). The reads are counted,
 * never timed: a time limit fails on a slow runner, and the count is the same on any machine. A search (indexOf,
 * lastIndexOf, includes) counts every character it scans. Not counted: what a regular expression scans, and work on a
 * slice of the text (a slice is one read), so a slice and a regex per marker would pass here.
 */
function parsesInLinearReads(marker: string) {
  const reads = (n: number) => {
    const source = marker.repeat(n); let count = 0;
    const searches: Record<string, unknown> = {
      indexOf(find: string, from = 0) { const at = source.indexOf(find, from); count += Math.max(0, (at < 0 ? source.length : at + find.length) - from); return at; },
      lastIndexOf(find: string, from = source.length) { const at = source.lastIndexOf(find, from); count += Math.max(0, Math.min(from + find.length, source.length) - Math.max(at, 0)); return at; },
      includes(find: string, from = 0) { return (searches.indexOf as typeof source.indexOf)(find, from) >= 0; },
    };
    const text = new Proxy(new String(source), { get(target, key) {
      count++;
      if (typeof key === "string" && Object.hasOwn(searches, key)) return searches[key];
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    parseInline(text as unknown as string);
    return count;
  };
  const [once, twice] = [reads(1_000), reads(2_000)];
  assert.ok(once >= 1_000, `the parse read the counted text: ${once}`);
  assert.ok(twice < once * 2.5, `unclosed ${JSON.stringify(marker)} parses in linear time: ${once} reads for 1,000, ${twice} for 2,000`);
}

test("a-link-holds-any-words: nested emphasis reads as GitHub reads it (bold in italic, italic in bold, *** and ___ runs)", () => {
  const table: [string, { text: string; bold?: true; italic?: true }[]][] = [
    ["Made with *help from **Quill***", [{ text: "Made with " }, { text: "help from ", italic: true }, { text: "Quill", bold: true, italic: true }]],
    ["**bold *italic* bold**", [{ text: "bold ", bold: true }, { text: "italic", bold: true, italic: true }, { text: " bold", bold: true }]],
    ["*italic **bold** italic*", [{ text: "italic ", italic: true }, { text: "bold", bold: true, italic: true }, { text: " italic", italic: true }]],
    ["***both** then italic*", [{ text: "both", bold: true, italic: true }, { text: " then italic", italic: true }]],
    ["***both***", [{ text: "both", bold: true, italic: true }]],
    ["_note from __Quill___", [{ text: "note from ", italic: true }, { text: "Quill", bold: true, italic: true }]],
    ["___both___ and __bold _in_ it__", [{ text: "both", bold: true, italic: true }, { text: " and " }, { text: "bold ", bold: true }, { text: "in", bold: true, italic: true }, { text: " it", bold: true }]],
    ["**a** and **b**", [{ text: "a", bold: true }, { text: " and " }, { text: "b", bold: true }]],
  ];
  for (const [md, want] of table) assert.deepEqual(parseInline(md), want, md);
  // What doesn't close still reads as typed, and a long run of openers stays fast (one scan each).
  assert.equal(parseInline("*a **b").map(s => s.text).join(""), "*a **b");
  // Unclosed openers cost one walk in all, never one per opener (8,000 of them once took 4.5 s).
  for (const m of ["*a ", "**a ", "_a ", "~~a "]) parsesInLinearReads(m);
});

test("422: unmatched link brackets parse in linear time, and an inner link still balances", () => {
  // Each `[` used to walk the rest of the text looking for its `]`: 32,000 of them took ~5e8 steps.
  for (const m of ["[", "[a ", "[`x` ", "**label** ["]) {
    parsesInLinearReads(m);
    const spans = parseInline(m.repeat(32000));
    if (!m.includes("*")) assert.equal(spans.map(s => s.text).join(""), m.replace(/`/g, "").repeat(32000).replace(/`/g, ""));
  }
  // An outer `[` that never closes leaves the inner link whole.
  assert.deepEqual(parseInline("[[docs](https://example.com/d) and [more](https://example.com/m)"),
    [{ text: "[" }, { text: "docs", url: "https://example.com/d" }, { text: " and " }, { text: "more", url: "https://example.com/m" }]);
  assert.deepEqual(parseInline("[a [b] c](https://example.com/x) [x"), [{ text: "a [b] c", url: "https://example.com/x" }, { text: " [x" }]);
});

// ---------- 422: RichText draws one link, no thumbnail, no raw marks ----------

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Renderer = { root: { findAll(f: (n: Node) => boolean): Node[] }; toJSON(): unknown; unmount(): void };
const { RichText } = await import("../client/rich-text");
const colors = new Proxy({}, { get: () => "#888888" }) as never;
const textOf = (j: unknown): string => typeof j === "string" ? j : Array.isArray(j) ? j.map(textOf).join("") : j && typeof j === "object" ? ((j as { children?: unknown[] }).children ?? []).map(textOf).join("") : "";
async function render(el: unknown) { let r: Renderer | undefined; await act(async () => { r = create(el); }); return r!; }

test("a-link-holds-any-words: RichText draws the bot's link as one link: the image's glyph and its words once", async () => {
  const opened: string[] = [];
  const r = await render(ce(RichText as never, { markdown: colors, onOpenLink: (u: string) => opened.push(u) } as never, `Found 1 issue.\n\n[\n![Fix All in Editor](${BADGE}) Fix All in Editor\n](${URL_})`));
  const text = textOf(r.toJSON());
  assert.ok(!/\]\(|review-bot|^\[/m.test(text), `no raw marks: ${text}`);
  assert.equal(text.split("Fix All in Editor").length - 1, 1, `the words once (the image's alt names it for a reader, not twice on screen): ${text}`);
  const links = r.root.findAll(n => n.props.accessibilityRole === "link" && typeof n.type === "string");
  assert.equal(links.length, 1, "one link, one anchor and one tab stop: the glyph and the words inside it");
  assert.ok(links.every(l => /Fix All in Editor/.test(String(l.props.accessibilityLabel))), "each part of it is named by its words");
  assert.equal(r.root.findAll(n => n.props.accessibilityRole === "button" && /View image/.test(String(n.props.accessibilityLabel))).length, 0, "a linked image is no thumbnail");
});

test("a-link-holds-any-words: a badge link on one line acts as the link, never as its image", async () => {
  const opened: string[] = [];
  const r = await render(ce(RichText as never, { markdown: colors, onOpenLink: (u: string) => opened.push(u) } as never, `[![x](${BADGE}) View the run](https://ci.example.com/runs/88)`));
  const labels = r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "link").map(n => String(n.props.accessibilityLabel));
  assert.ok(labels.length === 1 && labels[0] === "Open View the run", JSON.stringify(labels));
  assert.ok(!labels.some(l => /^Open image/.test(l)), "the image doesn't open itself");
});

// ---------- 423: the pane's default width follows the split's width ----------

test("a-default-split-follows-its-width: the pane's default is half the page, growing to the wide pane while the list keeps its titles", async () => {
  const { prPaneFraction, PR_PANE, sideWidth } = await import("../shared/split");
  const px = (w: number) => sideWidth(prPaneFraction(w), w, 360, 380);
  // The page areas of a 1440, 1920 and 2560 window: about half at 1440, so the list's titles and row facts stay whole.
  assert.equal(px(1120), 560, "1440: half");
  assert.equal(px(1600), 800, "1920: half, past the wide pane");
  assert.equal(px(2240), 1120, "2560: half");
  // Between, the pane grows to the wide pane (its facts column) only as far as the list keeps PR_PANE.keep.
  assert.equal(px(1300), PR_PANE.want, "the wide pane once the list can keep its share");
  for (let w = 760; w < 2600; w++) {
    const a = px(w); const b = px(w + 1);
    assert.ok(b >= a, `monotonic: ${w} ${a} → ${w + 1} ${b}`);
    assert.ok(b - a <= 2, `continuous: ${w} ${a} → ${w + 1} ${b}`);
    const f = prPaneFraction(w); assert.ok(f >= PR_PANE.range[0] && f <= PR_PANE.range[1], `inside the range at ${w}: ${f}`);
    if (w >= 1120) assert.ok(w - a >= PR_PANE.keep, `the list keeps ${PR_PANE.keep} px at ${w}: ${w - a}`);
  }
  assert.equal(prPaneFraction(0), PR_PANE.range[0], "unmeasured: half");
  const { ResizableSplit } = await import("../client/split");
  const r = await render(ce(ResizableSplit as never, { theme, main: null, side: null, fraction: undefined, defaultFraction: prPaneFraction, minSide: 360, minMain: 380, range: [0.3, 0.75], onCommit: () => undefined, label: "Resize", testID: "split" } as never));
  const side = () => r.root.findAll(n => typeof n.type === "string" && n.props.testID === "split-side")[0]!;
  const layout = async (width: number) => { const box = r.root.findAll(n => typeof n.type === "string" && n.props.testID === "split")[0]!; await act(async () => { (box.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width, height: 800 } } }); }); };
  const widthOf = () => (side().props.style as { width: number }).width;
  await layout(1120); assert.equal(widthOf(), 560, "the split's measured width decides, not one read before it");
  await layout(1600); assert.equal(widthOf(), 800, "and again when it changes");
  const src = await readFile(join(import.meta.dirname, "../client/prs.tsx"), "utf8");
  assert.match(src, /defaultFraction=\{prPaneFraction\}/, "the page's pane uses the one curve");
  assert.equal(Number(/const WIDE_PANE = (\d+);/.exec(src)?.[1]) + 2, PR_PANE.want, "the wide pane is the pane's facts layout plus its border");
});

// ---------- 421: a chevron opens its list ----------

const { RepoMenu } = await import("../client/repo-menu" as string) as { RepoMenu: (p: object) => unknown };
const theme = { colors, dark: true } as never;

test("a-chevron-opens-its-list: the repository filter opens a menu; only a pick changes the value", async () => {
  const picks: (string | null)[] = [];
  const r = await render(ce(RepoMenu as never, { theme, compact: false, value: null, all: "All repositories", choices: [{ value: "example/app" }, { value: "example/web" }], onPick: (v: string | null) => picks.push(v) } as never));
  const button = () => r.root.findAll(n => n.props.accessibilityRole === "button" && typeof n.props.onPress === "function" && /^Repository: /.test(String(n.props.accessibilityLabel)))[0]!;
  assert.equal(button().props.accessibilityLabel, "Repository: All repositories");
  assert.equal((button().props.accessibilityState as { expanded: boolean }).expanded, false);
  await act(async () => { (button().props.onPress as () => void)(); });
  assert.deepEqual(picks, [], "opening picks nothing");
  assert.equal((button().props.accessibilityState as { expanded: boolean }).expanded, true);
  const items = () => r.root.findAll(n => n.props.accessibilityRole === "menuitem" && typeof n.props.onPress === "function" && typeof n.type === "string");
  assert.deepEqual(items().map(i => textOf(i)), ["All repositories", "example/app", "example/web"]);
  assert.deepEqual(items().map(i => (i.props.accessibilityState as { selected?: boolean }).selected), [true, false, false], "the current value is checked");
  await act(async () => { (items()[2]!.props.onPress as () => void)(); });
  assert.deepEqual(picks, ["example/web"]);
  assert.equal(items().length, 0, "a pick closes the menu");
});

test("a-chevron-opens-its-list: every control drawn with a chevron-down says it expands (no stepper dressed as a menu)", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const bad: string[] = [];
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".tsx"))) {
    const src = await readFile(join(dir, f), "utf8");
    for (const m of src.matchAll(/<Icon name="ChevronDown"/g)) {
      const opener = src.lastIndexOf("<Pressable", m.index);
      if (opener < 0) continue;
      const tag = src.slice(opener, m.index);
      if (tag.includes("</Pressable>")) continue; // not inside a control: a hint glyph
      // A fold's chevron is a ternary on its open state (ChevronRight when closed): it says expanded already.
      if (/accessibilityState=\{[^\n]*expanded|aria-expanded/.test(tag)) continue;
      bad.push(`client/${f}:${src.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(bad, [], "a chevron-down control opens a list and says whether it is open");
});

// ---------- 424: a block with nothing under its label draws nothing ----------

test("a-block-has-content: a side-column block with no content draws no bare head", async () => {
  const { Block, drawsSomething } = await import("../client/pr-detail");
  for (const empty of [null, false, undefined, "", [false, null], [[], [undefined]]]) assert.equal(drawsSomething(empty as never), false, JSON.stringify(empty));
  assert.equal(drawsSomething([false, ce("span", null, "x")] as never), true);
  const none = await render(ce(Block as never, { theme, label: "Status" } as never, false, null));
  assert.equal(none.toJSON(), null, "nothing under Status: no block at all");
  const { Text } = await import("react-native" as string) as { Text: never };
  const some = await render(ce(Block as never, { theme, label: "Status" } as never, false, ce(Text, null, "Checks passed")));
  assert.match(textOf(some.toJSON()), /Status.*Checks passed/);
  // The pane's Status lines are null, not an empty wrapper, when there is nothing to say.
  const src = await readFile(join(import.meta.dirname, "..", "client", "pr-detail.tsx"), "utf8");
  assert.match(src, /const statusLines = glyphs\.length > 0 && </);
});

// ---------- 430: a table's head never breaks inside a word ----------
// 2026-12-12, the live review at 1920: the description's table drew its last head as "Chang" over "e". Column shares
// came from character counts, so a short column's share could fall under its bold head word's width.
// A conservative ruler for a bold word (wider than the drawn glyphs), independent of the code under test.
const ruler = (word: string, size: number) => [...word].reduce((a, ch) => a + size * (/[mwMW]/.test(ch) ? 0.92 : /[A-Z0-9]/.test(ch) ? 0.68 : /[ijlt.,:;'|!]/.test(ch) ? 0.3 : 0.58), 0);
const TABLES = [
  "| Endpoint | Before | After | Change |\n| :--- | ---: | ---: | :---: |\n| `GET /invoices` | 182 ms | 121 ms | **-34%** |\n| `POST /seats` (adds a seat, then reads the plan again to check the new limit) | 240 ms | 233 ms | -3% |",
  "| Step | Throughput | Memory |\n| - | - | - |\n| warm cache with a very long description of what happens in this step and why it matters | 1 | 2 |",
  "| a | b | Percentage | Wallclock | c |\n| - | - | - | - | - |\n| 1 | 2 | 3 | 4 | 5 |",
];
const pxOf = (w: unknown, total: number) => typeof w === "number" ? w : typeof w === "string" && w.endsWith("%") ? parseFloat(w) / 100 * total : NaN;

test("a-table-head-keeps-its-words: at every width each head cell holds its longest word and a short value stays whole, or the rows stack", async () => {
  for (const md of TABLES) for (const size of [13, 14, 15]) {
    const r = await render(ce(RichText as never, { markdown: colors, style: { fontSize: size } } as never, md));
    const box = r.root.findAll(n => typeof n.props.onLayout === "function" && /^Table, /.test(String(n.props.accessibilityLabel)))[0]!;
    assert.ok(box, "the table measures itself");
    const table = parseMarkdown(md)[0] as { head: MdSpan[][]; rows: MdSpan[][][] };
    const heads = table.head.map(h => h.map(s => s.text).join(""));
    const values = table.rows.map(r => r.map(c => c.map(s => s.text).join("").trim()));
    for (let width = 300; width <= 1400; width += 7) {
      await act(async () => { (box.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width, height: 10 } } }); });
      if (r.root.findAll(n => n.props.accessibilityLabel === "Row 1").length) continue; // stacked: each head sits on its own line
      const cells = r.root.findAll(n => n.type === "View" && n.props.style !== undefined && (n.props.style as { paddingHorizontal?: number }).paddingHorizontal === 10 && (n.props.style as { width?: unknown }).width !== undefined);
      const headCells = cells.slice(0, heads.length);
      assert.equal(headCells.length, heads.length, `${width}: one cell per head`);
      headCells.forEach((cell, j) => {
        const room = pxOf((cell.props.style as { width?: unknown }).width, width) - 20 - (j ? 1 : 0);
        const longest = Math.max(...heads[j]!.split(/\s+/).map(w => ruler(w, size)));
        assert.ok(room >= longest, `${size}px at ${width}: head "${heads[j]}" gets ${room.toFixed(1)} px for a ${longest.toFixed(1)} px word`);
      });
      // A short value ("121 ms") stays on one line.
      values.forEach((row, i) => row.forEach((v, j) => {
        if (v.length > 12) return;
        const room = pxOf((cells[heads.length * (i + 1) + j]!.props.style as { width?: unknown }).width, width) - 20 - (j ? 1 : 0);
        assert.ok(room >= ruler(v, size), `${size}px at ${width}: value "${v}" gets ${room.toFixed(1)} px for ${ruler(v, size).toFixed(1)} px`);
      }));
    }
    r.unmount();
  }
});
