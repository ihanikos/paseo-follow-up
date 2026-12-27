// text-follows-paseo-sizes (invariant 479) on the Pull requests page: a PR's description, its reviews and thread
// comments are people's and agents' writing, so they read at Paseo's Content size (15 on web and desktop, 16 in the
// phone app, at the default) and follow the Content size setting, never Follow-up's small Interface body (13).
// 2026-12-20, the developer: "The PR desc text font is too small, make it regular size or even configurable".
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as ce } from "react";
const createElement = (type: unknown, props: unknown, ...kids: unknown[]) => ce(type as never, props as never, ...(kids as never[]));

register("./support/native/hooks.mjs", import.meta.url);
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => Rendered; act: (f: () => Promise<void> | void) => Promise<void> };
const scale = await import("../client/type-scale");
const { text } = await import("../client/kit");
const { RichText } = await import("../client/rich-text");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = join(import.meta.dirname, "..");
const colors = new Proxy({}, { get: () => "#888888" }) as never;

test("the reading style is Paseo's default Content size on each platform", () => {
  const desk = text(colors, false).reading, phone = text(colors, true).reading;
  assert.equal(desk.fontSize, scale.paseoDefaultContent("web"), "desktop and web: 15, as Paseo's chat");
  assert.equal(phone.fontSize, scale.paseoDefaultContent("android"), "the phone app: 16");
  assert.ok(desk.fontSize > text(colors, false).body.fontSize, "larger than Follow-up's Interface body");
  assert.ok(desk.lineHeight >= desk.fontSize * 1.4 && phone.lineHeight >= phone.fontSize * 1.4, "a reading line height");
});

test("a PR's words draw at the reading size and follow Content size; Follow-up's labels keep Interface", async () => {
  // Content raised to 18.
  const theme = { colors, fontSize: { base: 15, content: 18, code: 12 } };
  const reading = text(colors, false).reading;
  let r!: Rendered;
  await act(() => {
    r = create(createElement(scale.TypeScaleRoot, { theme },
      createElement(RichText, { markdown: colors, style: reading }, "Moves the retry budget into the config.\n\n- keeps three attempts\n\n```\nnpm run check\n```")));
  });
  const own = (n: Node): string => n.children.map(c => typeof c === "string" ? c : own(c as Node)).join("");
  const styleOf = (words: string) => {
    const hit = r.root.findAll(n => n.type === "Text").filter(n => own(n).includes(words)).at(-1);
    assert.ok(hit, `no Text draws "${words}"`);
    return ([hit!.props.style].flat(Infinity) as Record<string, unknown>[]).reduce((a, s) => ({ ...a, ...s }), {} as Record<string, unknown>);
  };
  // The stand-in is the phone app (default Content 16); 15 written follows Content 18 by the same ratio.
  const grown = Math.round(15 * 18 / scale.paseoDefaultContent());
  assert.equal(styleOf("retry budget").fontSize, grown, "the reading size × Content ratio");
  assert.equal(styleOf("three attempts").fontSize, grown, "a bullet reads at the same size");
  assert.equal(styleOf("npm run check").fontSize, 12, "a code block follows Code size, unchanged");
  await act(() => r.unmount());
  // The pane's own section label (Block's head, as over Description) keeps Interface size when Content is raised.
  const { Block } = await import("../client/pr-detail");
  const labelSize = async (content: number) => {
    let b!: Rendered;
    await act(() => {
      b = create(createElement(scale.TypeScaleRoot, { theme: { colors, fontSize: { base: 15, content, code: 12 } } },
        createElement(Block, { theme: { colors }, label: "Description" }, createElement(RichText, { markdown: colors, style: reading }, "Body words."))));
    });
    const head = b.root.findAll(n => n.type === "Text" && n.props.accessibilityRole === "header")[0];
    assert.ok(head, "Block draws its label");
    const size = ([head.props.style].flat(Infinity) as Record<string, unknown>[]).reduce((a, s) => ({ ...a, ...s }), {} as Record<string, unknown>).fontSize;
    await act(() => b.unmount());
    return size;
  };
  assert.equal(await labelSize(24), await labelSize(scale.paseoDefaultContent()), "the label stays on Interface size");
});

test("every RichText on the PR page draws people's words with the reading style, never the Interface body", async () => {
  const detail = await readFile(join(ROOT, "client/pr-detail.tsx"), "utf8");
  const review = await readFile(join(ROOT, "client/pr-review.tsx"), "utf8");
  for (const [name, src] of [["pr-detail", detail], ["pr-review", review]] as const) {
    const tags = src.match(/<RichText\b[^>]*>/g) ?? [];
    assert.ok(tags.length > 0, name);
    for (const tag of tags) {
      if (/\bplain\b/.test(tag)) continue; // a one-line title inherits the label around it
      assert.doesNotMatch(tag, /style=\{\[?t[x]?\.body\b/, `${name}: ${tag}`);
    }
  }
  // The description, a sent review and the reviewer's own pending comments pass the reading style down.
  assert.match(detail, /<ReviewDescription [^>]*style=\{t\.reading\}/);
  assert.match(detail, /<RichText reading=\{c\} style=\{t\.reading\}>\{bodyMarkdown\(description\.body\)\}/);
  assert.match(detail, /<ReviewBodyView [^>]*style=\{tx\.reading\}/);
  // A thread comment (a description thread's first comment draws its words without the quote, invariant 1122).
  assert.match(detail, /<RichText reading=\{c\} style=\{tx\.reading\}>\{[^}]*bodyMarkdown\(m\.body\)\}/);
  assert.match(review, /<RichText reading=\{c\} style=\{t\.reading\}>\{cm\.body\}/);
});

test("the description's loading lines are the reading lines, at the Content ratio, so nothing jumps", async () => {
  const detail = await readFile(join(ROOT, "client/pr-detail.tsx"), "utf8");
  const skel = await readFile(join(ROOT, "client/prs-skeleton.tsx"), "utf8");
  assert.match(detail, /<SkeletonText [^>]*lineHeight=\{readingLine\}/);
  assert.match(detail, /const readingLine = scaleSize\(t\.reading\.lineHeight, useRoleScale\("content"\)\)/);
  assert.match(skel, /const lh = scaleSize\(text\(theme\.colors, compact\)\.reading\.lineHeight, useRoleScale\("content"\)\)/);
});

test("a quoted line of the description follows Content size too", async () => {
  const review = await readFile(join(ROOT, "client/pr-review.tsx"), "utf8");
  // One quote block draws every quoted line (the composer, a Pending card, a sent thread, a sent review: QuoteBlock,
  // invariant 1122), and it follows Content size.
  const quotes = review.match(/<Text numberOfLines=\{4\}[^>]*fontStyle: [^>]*"italic"[^>]*>/g) ?? [];
  assert.equal(quotes.length, 1);
  assert.equal((review.match(/<TextRole role="content"><Text numberOfLines=\{4\}/g) ?? []).length, 1);
  assert.match(review, /<QuoteBlock c=\{c\} muted=\{!there\}>\{sec\.quote\}<\/QuoteBlock>/, "a sent review's quote is the same block");
});

// The 12-20 render at Content 19: the description's table drew its last head as "Chan" over "ge" (invariant 430). The
// columns were measured at the written 15 px while the words drew at 19. Anything sized from the words' written size
// but drawn outside Text (a table's columns, a task box, a fold's chevron) takes the role's ratio itself.
test("a table's columns are measured at the size its words draw, at a raised Content size", async () => {
  const { columnWidths } = await import("../client/rich-text");
  const { parseMarkdown } = await import("../shared/markdown");
  const source = "| Endpoint | Before | After | Change |\n| :--- | ---: | ---: | :---: |\n| `GET /invoices` | 182 ms | 121 ms | -34% |";
  const table = parseMarkdown(source).find(b => b.kind === "table") as Extract<ReturnType<typeof parseMarkdown>[number], { kind: "table" }>;
  const theme = { colors, fontSize: { base: 15, content: 24, code: 12 } };
  const reading = text(colors, false).reading;
  let r!: Rendered;
  await act(() => { r = create(createElement(scale.TypeScaleRoot, { theme }, createElement(RichText, { markdown: colors, style: reading }, source))); });
  const frame = r.root.findAll(n => typeof n.props.accessibilityLabel === "string" && n.props.accessibilityLabel.startsWith("Table,") && typeof n.props.onLayout === "function")[0]!;
  const drawn = Math.round(15 * 24 / scale.paseoDefaultContent());
  const cells = () => r.root.findAll(n => n.type === "View" && typeof [n.props.style].flat()[0]?.width === "number").map(n => [n.props.style].flat()[0].width as number);
  // Wide: a grid, its columns measured at the drawn size.
  await act(() => frame.props.onLayout({ nativeEvent: { layout: { width: 600 } } }));
  assert.deepEqual(cells().slice(0, 4), columnWidths(598, table.head, table.rows, drawn), "measured at the drawn size");
  // A width where the written 15 px still fits a grid (and 110 px a column), but the words draw larger and their heads
  // don't fit: the rows stack.
  const { TABLE_MIN_COLUMN } = await import("../shared/markdown");
  const narrow = Array.from({ length: 100 }, (_, i) => 4 * TABLE_MIN_COLUMN + i * 4).find(w => columnWidths(w - 2, table.head, table.rows, 15) && !columnWidths(w - 2, table.head, table.rows, drawn));
  assert.ok(narrow, "the fixture tells the two sizes apart");
  await act(() => frame.props.onLayout({ nativeEvent: { layout: { width: narrow } } }));
  assert.deepEqual(cells(), [], "stacked, never a grid whose heads break inside a word");
  await act(() => r.unmount());
});
