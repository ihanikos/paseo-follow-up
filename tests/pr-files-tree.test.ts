// Invariant 434 (`pr-files-tree-and-highlight`): the Pull requests pane lists a PR's files as a list or a tree (Display
// prs_files_view), filters them in both, and draws each patch with the worker's colours and changed words; the
// highlighter never reaches the client bundle.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FILES_VIEW, FILTER_FROM, fileMatches, fileTree, filesView, filterFiles } from "../shared/file-tree";
import { changedRanges, highlightPatch, languageOf, tokenizeLine, wordChanges } from "../shared/highlight";
import { patchLines, PATCH_LINES, type PrFile } from "../shared/pr-inbox";
import { displayPreferences } from "../shared/display";
import { patchMarks } from "../server/pr-inbox";

const file = (path: string, additions = 1, deletions = 0, change: PrFile["change"] = "modified"): PrFile => ({ path, change, additions, deletions });
const FILES = [
  file("README.md", 3, 1),
  file("src/app/routes/home.tsx", 12, 4),
  file("src/app/routes/settings.tsx", 5, 0, "added"),
  file("src/lib/deep/only/child.ts", 2, 2),
  file("src/app/index.ts", 1, 1),
  file("tests/home.test.ts", 30, 0, "added"),
];
const shape = (rows: ReturnType<typeof fileTree>) => rows.map(r => `${"  ".repeat(r.depth)}${r.kind === "folder" ? `${r.label}/` : r.label}`);

test("tree: folders first then files, each by name; a single-child folder chain is one row", () => {
  assert.deepEqual(shape(fileTree(FILES)), [
    "src/",
    "  app/",
    "    routes/",
    "      home.tsx",
    "      settings.tsx",
    "    index.ts",
    "  lib/deep/only/",
    "    child.ts",
    "tests/",
    "  home.test.ts",
    "README.md",
  ]);
  const app = fileTree(FILES).find(r => r.kind === "folder" && r.path === "src/app");
  assert.deepEqual(app && app.kind === "folder" ? [app.files, app.additions, app.deletions] : null, [3, 18, 5], "a folder sums what it holds");
});

test("tree: a closed folder hides what it holds; the filter keeps only matching files' folders, open", () => {
  assert.deepEqual(shape(fileTree(FILES, new Set(["src/app"]))).slice(0, 4), ["src/", "  app/", "  lib/deep/only/", "    child.ts"]);
  assert.deepEqual(shape(fileTree(FILES, new Set(["src/app", "src"]), "routes home")), ["src/app/routes/", "  home.tsx"],
    "typing opens every folder that holds a match, and the chain folds again over what is left");
  assert.deepEqual(filterFiles(FILES, "TEST").map(f => f.path), ["tests/home.test.ts"], "case doesn't matter");
  assert.ok(fileMatches("src/app/routes/home.tsx", "app/routes"), "a slash matches across folders");
  assert.equal(filterFiles(FILES, "  ").length, FILES.length, "an empty filter keeps everything");
  assert.equal(FILTER_FROM, 4);
});

test("files view: a Display field, list unless it reads tree (invariant 7)", () => {
  assert.equal(DEFAULT_FILES_VIEW, "list");
  assert.equal(filesView(undefined), "list"); assert.equal(filesView({ prs_files_view: "bogus" }), "list"); assert.equal(filesView({ prs_files_view: "tree" }), "tree");
  assert.equal(displayPreferences.schema.parse({ prs_files_view: "tree" }).prs_files_view, "tree", "set_display and display_settings reach it");
  assert.equal(displayPreferences.schema.safeParse({ prs_files_view: "grid" }).success, false);
});

const runsOf = (s: string) => [...s.matchAll(/([a-z_])(\d+)/g)].map(m => [m[1]!, Number(m[2])] as const);
const painted = (text: string, enc: string) => { let at = 0; return runsOf(enc).map(([k, l]) => { const part = text.slice(at, at + l); at += l; return `${k}:${part}`; }).filter(p => !p.startsWith("_:") && !p.startsWith("p:")); };

test("highlight: languages by name and extension; unknown stays plain", () => {
  assert.equal(languageOf("src/a.tsx"), "js"); assert.equal(languageOf("x/Dockerfile"), "docker"); assert.equal(languageOf("a/b.py"), "py");
  assert.equal(languageOf("LICENSE"), null); assert.equal(highlightPatch("LICENSE", "@@ -1 +1 @@\n+text"), null);
});

test("highlight: runs cover each line exactly, and kinds land where a reader expects them", () => {
  const patch = [
    "@@ -1,5 +1,6 @@ export function greet",
    " /* opened in context",
    "  still a comment */",
    "-export function greet(name: string): string {",
    "+export async function greet(name: string, loud = false): Promise<string> {",
    "   const greeting = \"Hello\"; // say hi",
    " }",
  ].join("\n");
  const lines = patchLines(patch);
  const marks = highlightPatch("src/greet.ts", patch, lines)!;
  assert.equal(marks.length, lines.length, "one entry per drawn line");
  lines.forEach((l, i) => { if (l.kind !== "hunk") assert.equal(runsOf(marks[i]!).reduce((n, [, len]) => n + len, 0), l.text.length, `runs cover line ${i}`); });
  assert.equal(marks[0], "", "a hunk line has no runs");
  assert.deepEqual(painted(lines[2]!.text, marks[2]!), ["c: still a comment */"], "a comment opened in context colours the next line");
  assert.deepEqual(painted(lines[4]!.text, marks[4]!), ["k:export", "k:async", "k:function", "f:greet", "n:false", "t:Promise"]);
  assert.deepEqual(painted(lines[5]!.text, marks[5]!), ["k:const", "s:\"Hello\"", "c:// say hi"]);
});

test("highlight: each side keeps its own state, and a hunk resets both", () => {
  const patch = ["@@ -1,3 +1,3 @@", "-/* old opens", "+const fresh = 1;", " still old? */", "@@ -9 +9 @@", " after = 2"].join("\n");
  const lines = patchLines(patch); const marks = highlightPatch("a.js", patch, lines)!;
  assert.deepEqual(painted(lines[2]!.text, marks[2]!), ["k:const", "n:1"], "an added line doesn't inherit the removed line's open comment");
  assert.deepEqual(painted(lines[5]!.text, marks[5]!), ["n:2"], "a new hunk starts clean");
});

test("highlight: markup, YAML, Python, shell and JSON", () => {
  const one = (path: string, text: string) => painted(text, highlightPatch(path, `@@ -1 +1 @@\n+${text}`)![1]!);
  assert.deepEqual(one("a.html", `<a href="/x">hi</a>`), ["m:<a", "a:href", "s:\"/x\"", "m:>", "m:</a>"]);
  assert.deepEqual(one("a.yml", "port: 8080 # web"), ["a:port", "n:8080", "c:# web"]);
  assert.deepEqual(one("a.py", "def run(self):  # go"), ["k:def", "f:run", "k:self", "c:# go"]);
  assert.deepEqual(one("a.sh", "echo \"$HOME\" # x"), ["k:echo", "s:\"$HOME\"", "c:# x"]);
  assert.deepEqual(one("a.json", `"name": "app", "n": 2`), ["a:\"name\"", "s:\"app\"", "a:\"n\"", "n:2"]);
});

test("highlight: a very long line stays plain and costs nothing", () => {
  const long = "x".repeat(5000);
  assert.deepEqual(tokenizeLine(long, { family: "code" } as never, {}).runs, [{ kind: "_", length: 5000 }]);
});

test("changed words: paired lines mark what differs; whole-line rewrites and indent-only moves mark nothing", () => {
  const pair = wordChanges("  return fetch(url, { retries: 3 });", "  return fetch(url, { retries: 5, timeout });")!;
  const at = (t: string, r: string) => r.split(" ").map(x => { const [s, l] = x.split(",").map(Number); return t.slice(s!, s! + l!); });
  assert.deepEqual(at("  return fetch(url, { retries: 3 });", pair[0]), ["3"]);
  assert.deepEqual(at("  return fetch(url, { retries: 5, timeout });", pair[1]), ["5, timeout"]);
  assert.equal(wordChanges("const a = 1;", "throw new Error(\"nope\");"), null, "nothing in common: the tint says it all");
  assert.equal(wordChanges("    call();", "  call();"), null, "only the indent moved");
  const lines = patchLines(["@@ -1,3 +1,3 @@", "-a = 1", "-b = 2", "+a = 10", "+b = 2;"].join("\n"));
  assert.deepEqual(changedRanges(lines), ["", "4,1", "", "4,2", "5,1"], "the i-th removed line pairs with the i-th added one");
});

test("the worker sends colours and changed words a line each, capped like the pane (PATCH_LINES)", () => {
  const big = ["@@ -1,600 +1,600 @@", ...Array.from({ length: 600 }, (_, i) => ` const v${i} = ${i};`)].join("\n");
  const m = patchMarks("big.ts", big);
  assert.equal(m.marks?.length, PATCH_LINES); assert.equal(m.changed.length, PATCH_LINES);
  assert.equal(patchMarks("notes.unknownext", "@@ -1 +1 @@\n-a b\n+a c").marks, undefined, "an unknown language: no colours, changed words still");
});

test("invariant 434: the client bundle holds no highlighter (it runs in the worker; the bundle ships no grammar)", async () => {
  const { build } = await import("esbuild");
  const { CLIENT_EXTERNALS } = await import("../scripts/build-client.mjs" as string) as { CLIENT_EXTERNALS: string[] };
  const out = await build({ entryPoints: ["index.client.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "neutral", target: "es2020",
    mainFields: ["module", "main"], external: CLIENT_EXTERNALS, write: false, metafile: true, logLevel: "silent" });
  const inputs = Object.keys(out.metafile.inputs);
  assert.ok(inputs.some(i => i.endsWith("shared/file-tree.ts")), "the tree is the client's (a sanity check that the walk saw it)");
  assert.deepEqual(inputs.filter(i => i.endsWith("shared/highlight.ts")), []);
});
