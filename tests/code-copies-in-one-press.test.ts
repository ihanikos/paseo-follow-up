// Invariant `code-copies-in-one-press`. 2026-12-22: an agent put two messages to send on one card as two code blocks;
// the developer couldn't copy them (no Copy, and a selection took the line numbers along) and asked for both again.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, create, createElement, theme } from "./support/render";
import { parseMd } from "../shared/card-md";
import type { Block } from "../shared/cards";

const { BlockView } = await import("../client/card-blocks");
const { CopyText } = await import("../client/copy-text");
const { copied, failCopies } = await import("@getpaseo/plugin/client/ui" as string) as { copied: string[]; failCopies: (on: boolean) => void };

type Node = { type: unknown; props: Record<string, unknown> };
const ctx = (compact: boolean) => ({ workspaceId: "w1", theme, compact, width: compact ? 360 : 700, stale: false, changed: [] });
async function drawn(blocks: unknown[], compact: boolean, run: (find: (label: string | RegExp) => Node[], all: (p: (n: Node) => boolean) => Node[]) => Promise<void>) {
  let r: ReturnType<typeof create> | undefined;
  await act(async () => { r = create(createElement("div" as never, null, ...blocks.map((b, i) => createElement(BlockView, { key: i, block: b as Block, ctx: ctx(compact) as never })))); });
  const all = (p: (n: Node) => boolean) => r!.root.findAll(n => typeof n.type === "string" && p(n as never)) as unknown as Node[];
  try {
    await run(label => all(n => typeof n.props.onPress === "function" && typeof n.props.accessibilityLabel === "string"
      && (typeof label === "string" ? n.props.accessibilityLabel === label : label.test(n.props.accessibilityLabel))), all);
  } finally { await act(async () => { r!.unmount(); }); }
}
const press = (n: Node) => act(async () => { await (n.props.onPress as (e?: unknown) => unknown)({}); });

const NOTE = "Hi Dana,\n\n  - the soups move to lunch\n\tthe salads stay\n\nThanks!\n";
const LONG = Array.from({ length: 45 }, (_, i) => `Line ${i + 1} of the note`).join("\n");
const DIFF = "@@ -1,2 +1,2 @@\n-const open = 9\n+const open = 10\n  done()";

test("every code block on a card has its own Copy, which takes exactly its text", async () => {
  for (const compact of [false, true]) await drawn([{ type: "code", text: NOTE }, { type: "code", text: LONG }, { type: "code", text: DIFF, diff: true, ref: "src/menu.ts:10-12", lang: "ts" }], compact, async find => {
    const buttons = find("Copy code");
    assert.equal(buttons.length, 3, "one per block");
    copied.length = 0;
    for (const b of buttons) await press(b);
    assert.deepEqual(copied, [NOTE, LONG, DIFF], "whole when folded, breaks and tabs kept, no line numbers");
    assert.equal(find("Copied").length, 3, "each says Copied");
  });
});

test("an ask's text and a card's code side by side: each Copy takes its own, and only the pressed one says Copied", async () => {
  const SEND = "Hi Lee,\n\nthe menu is frozen.";
  for (const compact of [false, true]) for (const [mine, other, text] of [["Copy text", "Copy code", SEND], ["Copy code", "Copy text", NOTE]] as const) {
    let r: ReturnType<typeof create> | undefined;
    const buttons = (label: string) => r!.root.findAll(n => typeof n.type === "string" && typeof n.props.onPress === "function" && n.props.accessibilityLabel === label) as unknown as Node[];
    try {
      await act(async () => { r = create(createElement("div" as never, null, createElement(CopyText, { text: SEND, theme, compact }), createElement(BlockView, { block: { type: "code", text: NOTE } as Block, ctx: ctx(compact) as never }))); });
      copied.length = 0;
      await press(buttons(mine)[0]!);
      assert.deepEqual(copied, [text]);
      assert.deepEqual([buttons("Copied").length, buttons(mine).length, buttons(other).length], [1, 0, 1]);
    } finally { await act(async () => { r?.unmount(); }); }
  }
});

test("copying the path and copying the code can't be mixed up", async () => {
  await drawn([{ type: "code", text: DIFF, ref: "src/menu.ts:10-12" }], false, async find => {
    copied.length = 0;
    await press(find("Copy path src/menu.ts:10-12")[0]!);
    assert.deepEqual(copied, ["src/menu.ts:10-12"]);
    assert.equal(find("Copied").length, 0, "the code's button doesn't claim it");
  });
});

test("a copy that fails never says Copied", async () => {
  await drawn([{ type: "code", text: NOTE }], false, async find => {
    failCopies(true);
    try { await press(find("Copy code")[0]!); } finally { failCopies(false); }
    assert.equal(find("Copied").length, 0);
  });
});

test("on web the line numbers are never part of a selection", async () => {
  const { Platform } = await import("react-native"); const was = Platform.OS;
  Platform.OS = "web";
  try { await drawn([{ type: "code", text: NOTE }], false, async (_find, all) => {
    const numbers = all(n => n.props.importantForAccessibility === "no" && /^\d+$/.test(String(n.props.children)));
    assert.equal(numbers.length, 6);
    for (const n of numbers) assert.equal(n.props.selectable, false);
    assert.equal(all(n => n.props.selectable === true && /^Hi Dana,$/.test(String(n.props.children))).length, 1, "the lines are");
  }); } finally { Platform.OS = was; }
});

test("a fence in a card's text is code, with the same Copy", async () => {
  const md = "Send this:\n\n```\nHi Dana,\n\n  - soups\n```\n\nThen tell me.";
  assert.deepEqual(parseMd(md).map(b => b.kind), ["p", "code", "p"]);
  await drawn([{ type: "text", md }], true, async find => {
    copied.length = 0;
    await press(find("Copy code")[0]!);
    assert.deepEqual(copied, ["Hi Dana,\n\n  - soups"]);
  });
});

/**
 * The class: a selectable monospace text is something a person may need, so a Copy sits with it. A new one without
 * fails here; give it <CopyButton>, or say below why nobody copies it.
 */
const NO_COPY: Record<string, string> = {
  "client/brief.tsx": "an agent's error: its item's ⋯ menu has Copy error",
  "client/pr-detail.tsx": "a PR's patch, line by line: a selection gives the lines, and the file opens on GitHub",
  "client/question-context.tsx": "one line, the short path of a file that can't open here",
  "client/report-issue.tsx": "the error is already part of the report being written",
};
test("every selectable monospace text in the client has a Copy with it", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const missing: string[] = [], used = new Set<string>();
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".tsx"))) {
    const lines = (await readFile(join(dir, f), "utf8")).split("\n");
    lines.forEach((l, i) => {
      if (!/<(?:Rich)?Text\b[^>]*\bselectable(?!=\{false\})/.test(l) || !/fontFamily|\bmono(?:Text)?\b|\bfont\b|CODE_FONT|\[style, box/.test(l)) return;
      if (/Copy(?:Button|Row)\b|icon="Copy"|copyText\(|read\("copy"\)|onPress=\{\(\) => setup && copy|onPress=\{copy\}|\bcopy\(tr, /.test(lines.slice(Math.max(0, i - 12), i + 13).join("\n"))) return;
      if (NO_COPY[`client/${f}`]) { used.add(`client/${f}`); return; }
      missing.push(`client/${f}:${i + 1}`);
    });
  }
  assert.deepEqual(missing, [], "selectable monospace text without a Copy");
  assert.deepEqual(Object.keys(NO_COPY).filter(k => !used.has(k)), [], "a reason nothing needs any more");
});

test("one copy control: cards, Markdown and a text to send all draw CopyButton", async () => {
  const read = (f: string) => readFile(join(import.meta.dirname, "..", "client", f), "utf8");
  for (const f of ["card-blocks.tsx", "rich-text.tsx", "copy-text.tsx"]) assert.ok(/<CopyButton\b/.test(await read(f)), f);
  assert.ok(!/copyText\(text\)/.test(await read("rich-text.tsx")), "Markdown keeps no copy of its own");
});
