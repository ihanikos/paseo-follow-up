// Invariant 434: the files tree's rows as drawn. A folder row carries no line totals (its file count while folded); a
// file row is never silent about its change; names are in the UI font; a chain folds only over a lone child folder;
// Files is not held to the reading width.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as ce } from "react";
import { act, colors, create } from "./support/render";

type Node = { children: (Node | string)[]; props: Record<string, unknown>; findAll(f: (n: Node) => boolean): Node[] };
type Root = { root: Node; unmount(): void };
const { FolderRow } = await import("../client/pr-detail");
const { fileTree } = await import("../shared/file-tree");

const ctx = { theme: { colors }, compact: false, now: 0, openLink: () => {} };
const textOf = (n: Node | string): string => typeof n === "string" ? n : n.children.map(textOf).join("");
const file = (path: string, additions: number, deletions: number) => ({ path, change: "MODIFIED", additions, deletions });

async function rowText(t: { after(f: () => void): void }, row: unknown, open: boolean) {
  let r!: Root;
  await act(() => { r = create(ce(FolderRow as never, { ctx, row, open, first: true, onToggle: () => {} } as never)); });
  t.after(() => r.unmount());
  const label = r.root.findAll(n => typeof n.props.accessibilityLabel === "string")[0]!.props.accessibilityLabel as string;
  return { text: textOf(r.root as never), label };
}

const flat = (st: unknown) => ([st].flat(Infinity).filter(Boolean) as object[]).reduce((a: object, x: object) => ({ ...a, ...x }), {}) as Record<string, unknown>;
const MONO_RE = /monospace/;

test("a folder row shows no line totals: its file count while folded, nothing while open; its name in the UI font", async t => {
  const rows = fileTree([file("src/audit/flush.ts", 34, 12), file("src/audit/queue.ts", 88, 0), file("src/http/audit.ts", 18, 25)] as never);
  const audit = rows.find(r => r.kind === "folder" && r.path === "src/audit")!;
  const open = await rowText(t, audit, true), folded = await rowText(t, audit, false);
  assert.equal(open.text, "audit", "an open folder row is its name alone");
  assert.equal(folded.text, "audit2", "a folded folder row adds its file count");
  for (const r of [open, folded]) assert.doesNotMatch(r.text, /[+−]\d/, "no +N −N on a folder row");
  assert.match(folded.label, /^Folder src\/audit, 2 files, folded$/);
});

test("a file row says +N −N, or its change word when it has no line changes; names in the UI font", async t => {
  const { FileRow } = await import("../client/pr-detail") as unknown as { FileRow: unknown };
  const s = { key: "example/app#1", repo: "example/app" };
  const draw = async (f: object) => {
    let r!: Root;
    await act(() => { r = create(ce(FileRow as never, { ctx, s, file: f, first: true, depth: 1, label: "x.ts" } as never)); });
    t.after(() => r.unmount());
    return r;
  };
  const changed = await draw(file("src/audit/x.ts", 34, 12));
  assert.match(textOf(changed.root as never), /\+34 −12$/);
  const renamed = await draw({ path: "src/audit/README.md", change: "renamed", additions: 0, deletions: 0 });
  assert.match(textOf(renamed.root as never), /renamed$/, "a pure rename says renamed, never nothing");
  const label = renamed.root.findAll(n => typeof n.props.accessibilityLabel === "string")[0]!.props.accessibilityLabel as string;
  assert.match(label, /renamed, no line changes/);
  const name = changed.root.findAll(n => n.children.includes("x.ts"))[0]!;
  assert.doesNotMatch(String(flat(name.props.style).fontFamily ?? ""), MONO_RE, "a file name is in the UI font");
});

test("Files takes the pane's width; only the prose sections keep the reading width", () => {
  const src = readFileSync(new URL("../client/pr-detail.tsx", import.meta.url), "utf8");
  assert.equal((src.match(/maxWidth: 760/g) ?? []).length, 0, "the cap is the named READING_MAX");
  // The prose sections are Raisables (overlay-takes-clicks-where-it-draws), at the reading width.
  assert.match(src, /<Raisable viewRef=\{anchors\?\.description\} style=\{\{ maxWidth: READING_MAX,/);
  assert.match(src, /<Raisable viewRef=\{anchors\?\.conversation\} style=\{\{ maxWidth: READING_MAX,/);
  assert.match(src, /<View ref=\{anchors\?\.files\} collapsable=\{false\}>/, "the Files section has no maxWidth");
  assert.match(src, /\{reading \? <View key="reading"[^\n]*\n    <\/View>\n    \{files\}/, "Files sits under the facts and reading row, so the facts column never narrows it");
  assert.match(src, /justifyContent: talk \? "space-between" : "flex-end"/, "with the conversation beside the text the facts end where the files end");
});

test("a folder chains into one row only when it holds one folder and nothing else", () => {
  const labels = (paths: string[]) => fileTree(paths.map(p => file(p, 1, 0)) as never).filter(r => r.kind === "folder").map(r => r.label);
  assert.deepEqual(labels(["test/audit/writer.test.ts", "test/audit/queue.test.ts"]), ["test/audit"], "test/ holding only audit/ is one row");
  assert.deepEqual(labels(["test/audit/writer.test.ts", "test/http/audit.test.ts"]), ["test", "audit", "http"], "test/ with two folders stays its own row");
  // The render's PR #2201 as the fixture lists it: src/ holds audit/, config/ and http/; test/ holds audit/ and http/;
  // only http/ under test/ holds a lone file, and docs/ holds img/ and a file. So no chain there, by the rule.
  const pr2201 = ["src/audit/flush.ts", "src/config/defaults.ts", "src/http/middleware/audit.ts", "src/http/routes/admin.ts", "docs/audit.md", "docs/img/audit-flow.png", "test/audit/writer.test.ts", "test/http/audit.test.ts"];
  assert.deepEqual(labels(pr2201), ["docs", "img", "src", "audit", "config", "http", "middleware", "routes", "test", "audit", "http"]);
  assert.deepEqual(labels(["src/audit/flush.ts", "src/audit/queue.ts", "docs/a.md"]), ["docs", "src/audit"], "src/ holding only audit/ is one row");
  assert.deepEqual(labels(["test/audit/writer.test.ts", "test/setup.ts"]), ["test", "audit"], "test/ with a file of its own stays its own row");
});
