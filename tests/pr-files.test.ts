import { ALL_PATCH_LINES } from "../shared/diff-rows";
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence, fileTempDir } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { filesForAgent, patchForAgent, patchLines, patchGutter, gutterDigits, hangingIndent, fileName, prDetailSchema, prPatchesSchema, FILES_PAGE, PATCH_LINES, AGENT_PATCH_CHARS } from "../shared/pr-inbox";
/** PrInbox saves under its data dir; never the working directory (invariant 498). */
const DIR = fileTempDir("pr-files-");

// Invented data only: the pane's changed files and their patches (invariant 331).
const NOW = Date.parse("2026-03-10T12:00:00Z");
const KEY = "example/app#2140";

const fileNode = (path: string, o: Record<string, unknown> = {}) => ({ path, additions: 12, deletions: 3, changeType: "MODIFIED", ...o });
const FILES = [fileNode("src/webhooks/retry.ts"), fileNode("src/webhooks/queue.ts", { additions: 40, deletions: 0, changeType: "ADDED" }), fileNode("docs/old.md", { additions: 0, deletions: 9, changeType: "DELETED" })];
const detailReply = (head: string, files: unknown[], more = false, pr: Record<string, unknown> = {}) => ({ data: { repository: { pullRequest: {
  body: "Retries a failed delivery.", bodyHTML: "<p>Retries a failed delivery.</p>", headRefOid: head, baseRefName: "main", repository: { defaultBranchRef: { name: "main" } }, rebased: { filteredCount: 0 },
  reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  files: { totalCount: files.length + (more ? 130 : 0), pageInfo: { hasNextPage: more, endCursor: more ? "FCUR1" : null }, nodes: files },
  ...pr,
} } } });
const PATCH = "@@ -40,3 +40,5 @@ export function retry() {\n   const delay = base;\n-  return delay;\n+  const next = delay * 2;\n+  return Math.min(next, cap);\n }";
const restFile = (filename: string, patch?: string) => ({ filename, status: "modified", additions: 2, deletions: 1, ...(patch === undefined ? {} : { patch }) });

type Call = { kind: "graphql" | "rest"; query: string; variables?: Record<string, string> };
function deps(o: { calls: Call[]; head?: () => string; files?: unknown[]; more?: boolean; pages?: Record<number, unknown[]>; pr?: Record<string, unknown> }): PrInboxDeps {
  return {
    dir: DIR, now: () => NOW, on: () => true, workspaceOf: async () => null,
    api: { accounts: async () => ["kai-dev"] },
    act: async () => ({ state: "submitted", result: "ok" }),
    repoApi: checkedApi({
      graphql: async (_repo: string, query: string, variables: Record<string, string>) => {
        o.calls.push({ kind: "graphql", query, variables });
        if (variables.filesAfter) return detailReply(o.head?.() ?? "abc1234", [fileNode("src/z/later.ts")]);
        return detailReply(o.head?.() ?? "abc1234", o.files ?? FILES, o.more ?? false, o.pr);
      },
      rest: async (_repo: string, path: string) => {
        o.calls.push({ kind: "rest", query: path });
        const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
        return o.pages?.[page] ?? (page === 1 ? [restFile("src/webhooks/retry.ts", PATCH), restFile("src/webhooks/queue.ts", "@@ -0,0 +1 @@\n+export {};"), restFile("docs/old.md")] : []);
      },
    }),
  };
}

test("pr-files-ride-the-description-read: the changed files come in the description's one request", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls })));
  const d = await inbox.detail(KEY);
  assert.equal(calls.length, 1, "one request for the description, its threads and its files");
  assert.match(calls[0]!.query, new RegExp(`files\\(first: ${FILES_PAGE}\\)`));
  assert.match(calls[0]!.query, /\{ totalCount pageInfo \{ hasNextPage endCursor \} nodes \{ path additions deletions changeType viewerViewedState \} \}/);
  assert.doesNotMatch(calls[0]!.query, /patch/, "no patch rides the read");
  assert.deepEqual(d.files, [
    { path: "src/webhooks/retry.ts", change: "modified", additions: 12, deletions: 3 },
    { path: "src/webhooks/queue.ts", change: "added", additions: 40, deletions: 0 },
    { path: "docs/old.md", change: "removed", additions: 0, deletions: 9 },
  ]);
  assert.equal(d.filesTotal, 3);
  assert.equal(d.filesCursor, null);
  assert.deepEqual(prDetailSchema.parse({ key: KEY, body: "", images: {} }).files, [], "an older read without files parses");
});

test("more files are read only on ask, and join the kept read", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, more: true })));
  const d = await inbox.detail(KEY);
  assert.equal(d.filesCursor, "FCUR1");
  assert.equal(d.filesTotal, 133);
  const page = await inbox.filesPage(KEY, "FCUR1");
  assert.equal(calls.length, 2);
  assert.match(calls[1]!.query, /files\(first: 100, after: \$filesAfter\)/);
  assert.equal(calls[1]!.variables!.filesAfter, "FCUR1");
  assert.doesNotMatch(calls[1]!.query, /bodyHTML|reviewThreads/, "the page reads files only");
  assert.deepEqual(page.files.map(f => f.path), ["src/z/later.ts"]);
  const again = await inbox.detail(KEY);
  assert.equal(calls.length, 2, "the kept read answers");
  assert.deepEqual(again.files.map(f => f.path), [...FILES.map(f => f.path), "src/z/later.ts"]);
});

test("pr-files-patches-read-on-open: a patch is read when its file opens, a page at a time, and kept for the head", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = [];
  let head = "abc1234";
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, head: () => head })));
  await inbox.detail(KEY);
  assert.equal(calls.filter(c => c.kind === "rest").length, 0, "opening the pane reads no patch");
  const p = await inbox.patch(KEY, "src/webhooks/retry.ts");
  const { marks, changed, ...plain } = p;
  assert.deepEqual(plain, { key: KEY, path: "src/webhooks/retry.ts", patch: PATCH, why: null });
  assert.equal(marks?.length, changed?.length, "invariant 434: the worker's colours and changed words, a line each");
  const rest = calls.filter(c => c.kind === "rest");
  assert.deepEqual(rest.map(c => c.query), ["repos/example/app/pulls/2140/files?per_page=100&page=1"]);
  const q = await inbox.patch(KEY, "src/webhooks/queue.ts");
  assert.equal(q.patch, "@@ -0,0 +1 @@\n+export {};");
  assert.equal(calls.filter(c => c.kind === "rest").length, 1, "the page read once answers every file on it");
  const none = await inbox.patch(KEY, "docs/old.md");
  assert.equal(none.patch, null);
  assert.match(none.why ?? "", /no patch/i, "a file GitHub shows no patch for says so");
  await assert.rejects(inbox.patch(KEY, "src/elsewhere.ts"), /isn't in #2140/, "only a file the read listed");
  assert.equal(calls.filter(c => c.kind === "rest").length, 1, "a path the read didn't list reads nothing");
  head = "def5678";
  (inbox as unknown as { details: Map<string, unknown> }).details.clear();
  await inbox.detail(KEY);
  await inbox.patch(KEY, "src/webhooks/retry.ts");
  assert.equal(calls.filter(c => c.kind === "rest").length, 2, "a new head reads its patch again");
});

test("all-files-read-in-one-scroll: a dozen patches at once, asked twice at the same time, cost one REST page", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = [];
  const many = Array.from({ length: 100 }, (_, i) => fileNode(`src/f${String(i).padStart(3, "0")}.ts`));
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, files: many, pages: { 1: many.map(f => restFile(f.path, "@@ -1 +1 @@\n-a\n+b")) } })));
  await inbox.detail(KEY);
  const paths = many.map(f => f.path);
  const [a, b] = await Promise.all([inbox.severalPatches(KEY, paths.slice(0, 12)), inbox.severalPatches(KEY, paths.slice(12, 24))]);
  assert.deepEqual([a.path, ...a.also!.map(p => p.path)], paths.slice(0, 12));
  assert.deepEqual([b.path, ...b.also!.map(p => p.path)], paths.slice(12, 24));
  for (let i = 24; i < 100; i += 12) await inbox.severalPatches(KEY, paths.slice(i, i + 12));
  assert.equal(calls.filter(c => c.kind === "rest").length, 1, "100 files' patches are one GitHub read");
});

test("all-files-read-in-one-scroll: a file a new push dropped fails alone, and the others asked with it come", async t => {
  const dir = await tempDir(t, "pr-files-");
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls: [] })));
  for (const paths of [["src/webhooks/gone.ts", "src/webhooks/retry.ts"], ["src/webhooks/retry.ts", "src/webhooks/gone.ts"]]) {
    const got = await inbox.severalPatches(KEY, paths), all = [got, ...got.also];
    assert.deepEqual(all.map(p => p.path), paths);
    const [gone, retry] = [all.find(p => p.path.endsWith("gone.ts"))!, all.find(p => p.path.endsWith("retry.ts"))!];
    assert.equal(retry.patch, PATCH); assert.equal(retry.error, undefined);
    assert.equal(gone.patch, null); assert.match(gone.error!, /isn't in .* any more/);
    assert.deepEqual(prPatchesSchema.parse(got), got, "the reply carries it to the page");
  }
  await assert.rejects(inbox.patch(KEY, "src/webhooks/gone.ts"), /any more/, "one file on its own still throws");
});

test("a file past the first hundred reads its own page", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = [];
  const many = Array.from({ length: 100 }, (_, i) => fileNode(`src/f${String(i).padStart(3, "0")}.ts`));
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, files: many, more: true, pages: { 1: many.map(f => restFile(f.path, "@@ -1 +1 @@\n-a\n+b")), 2: [restFile("src/z/later.ts", "@@ -1 +1 @@\n-x\n+y")] } })));
  await inbox.detail(KEY);
  await inbox.filesPage(KEY, "FCUR1");
  const p = await inbox.patch(KEY, "src/z/later.ts");
  assert.equal(p.patch, "@@ -1 +1 @@\n-x\n+y");
  assert.deepEqual(calls.filter(c => c.kind === "rest").map(c => c.query), ["repos/example/app/pulls/2140/files?per_page=100&page=2"], "only the page that holds it");
});

test("a patch draws as lines, and an agent reads files and patches bounded", () => {
  const lines = patchLines(PATCH);
  assert.deepEqual(lines.map(l => l.kind), ["hunk", "context", "del", "add", "add", "context"]);
  assert.deepEqual(lines[2], { kind: "del", text: "  return delay;", old: 41, new: null });
  assert.deepEqual(lines[3], { kind: "add", text: "  const next = delay * 2;", old: null, new: 41 });
  const long = patchLines(`@@ -1,${PATCH_LINES + 50} +1,${PATCH_LINES + 50} @@\n${Array.from({ length: PATCH_LINES + 50 }, (_, i) => ` line ${i}`).join("\n")}`);
  assert.equal(long.length, PATCH_LINES, "a long patch draws its first lines");
  assert.deepEqual(fileName("src/webhooks/retry.ts"), { dir: "src/webhooks/", name: "retry.ts" });
  assert.deepEqual(fileName("README.md"), { dir: "", name: "README.md" });

  const d = prDetailSchema.parse({ key: KEY, body: "", images: {}, files: [{ path: "a.ts", change: "modified", additions: 1, deletions: 2 }], filesTotal: 140, filesCursor: "FCUR1" });
  assert.deepEqual(filesForAgent(d), { files: [{ path: "a.ts", change: "modified", additions: 1, deletions: 2 }], more: 139, filesAfter: "FCUR1" });
  const big = patchForAgent({ key: KEY, path: "a.ts", patch: "x".repeat(AGENT_PATCH_CHARS + 10), why: null });
  assert.equal(big.patch!.length, AGENT_PATCH_CHARS + 1);
  assert.equal(big.clipped, true);
  assert.deepEqual(patchForAgent({ key: KEY, path: "a.ts", patch: null, why: "No patch." }), { key: KEY, path: "a.ts", patch: null, why: "No patch." });
});

test("a patch's gutter: old | new on desktop, new with a removed line's old dimmed on a phone", () => {
  // A hunk where old and new numbers drift apart, so a single mixed column would read 29, 21, 30.
  const lines = patchLines("@@ -17,4 +28,5 @@\n ctx a\n-gone one\n+new one\n+new two\n ctx b\n\\ No newline at end of file");
  const two = lines.map(l => patchGutter(l, "two").map(c => c.text));
  assert.deepEqual(two, [["", ""], ["17", "28"], ["18", ""], ["", "29"], ["", "30"], ["19", "31"], ["", ""]],
    "context lines show both numbers, a removed line only its old, an added line only its new");
  assert.ok(lines.flatMap(l => patchGutter(l, "two")).every(c => !c.dim), "desktop dims nothing");
  const one = lines.map(l => patchGutter(l, "one"));
  assert.deepEqual(one.map(c => c.map(x => x.text)), [[""], ["28"], ["18"], ["29"], ["30"], ["31"], [""]],
    "a phone's one gutter is the new numbers, a removed line its old one");
  assert.deepEqual(one.map(c => c[0].dim), [false, false, true, false, false, false, false], "only the removed line's old number is dimmed");
  assert.equal(gutterDigits(lines, "old"), 2);
  assert.equal(gutterDigits(patchLines("@@ -998,2 +1000,2 @@\n-a\n+b\n c"), "new"), 4, "a gutter is as wide as its biggest number");
});

test("a wrapped diff line hangs under its own indent, tabs to the next stop", () => {
  assert.deepEqual(hangingIndent("    return delay;"), { columns: 4, rest: "return delay;" });
  assert.deepEqual(hangingIndent("plain();"), { columns: 0, rest: "plain();" });
  assert.deepEqual(hangingIndent("\t\tif (x) {"), { columns: 8, rest: "if (x) {" }, "a tab is four columns");
  assert.deepEqual(hangingIndent("  \tmixed"), { columns: 4, rest: "mixed" }, "a tab goes to the next stop, not four more");
  assert.deepEqual(hangingIndent("\tx", 8), { columns: 8, rest: "x" });
  assert.deepEqual(hangingIndent("      "), { columns: 0, rest: "" }, "a blank line has nothing to hang");
  assert.deepEqual(hangingIndent(" ".repeat(60) + "deep", 4, 16), { columns: 16, rest: " ".repeat(44) + "deep" },
    "past the cap the rest keeps its spaces, so nothing of the line is lost");
});

test("unfolding-reads-one-file-once: opened lines come from one read of the file at the patch's head", async t => {
  const dir = await tempDir(t, "pr-files-");
  const calls: Call[] = []; let head = "abc1234", fails = false;
  const text = ["export const base = 1;", ...Array.from({ length: 38 }, (_, i) => `const n${i + 2} = ${i};`), "  const delay = base;", "  const next = delay * 2;", "  return Math.min(next, cap);", "}", "// end"].join("\n") + "\n";
  const d = deps({ calls, head: () => head });
  const rest = d.repoApi.rest!;
  d.repoApi.rest = async (repo, path, ...more) => {
    if (!path.includes("/contents/")) return rest(repo, path, ...more);
    calls.push({ kind: "rest", query: path });
    if (fails) throw new Error("GitHub is away");
    return path.includes("queue.ts") ? { encoding: "none", content: "" } : { encoding: "base64", content: Buffer.from(text).toString("base64") };
  };
  const inbox = trackPersistence(dir, new PrInbox(d));
  const reads = () => calls.filter(c => c.query.includes("/contents/")).map(c => c.query);
  const path = "src/webhooks/retry.ts";
  fails = true; await assert.rejects(inbox.lines(KEY, path, [[30, 39]]), /GitHub is away/);
  fails = false;
  const [one, two] = await Promise.all([inbox.lines(KEY, path, [[30, 39]]), inbox.lines(KEY, path, [[30, 39], [44, 44]])]);
  assert.deepEqual(reads(), Array(2).fill("repos/example/app/contents/src/webhooks/retry.ts?ref=abc1234"), "a failed read is asked again; every bar after it shares one");
  assert.equal(calls.filter(c => /pulls\/2140\/files/.test(c.query)).length, 1, "the patch is the page already read");
  const lines = patchLines(one.patch!, Infinity);
  assert.deepEqual([lines[1]!.new, lines[1]!.text, one.total, one.open], [30, "const n30 = 28;", 44, [[30, 39]]]);
  assert.equal(one.marks!.length, lines.length, "coloured line by line, the opened ones too"); assert.ok(one.marks![1]);
  assert.equal(patchLines(two.patch!, Infinity).at(-1)!.text, "// end");
  prPatchesSchema.parse(two);
  await assert.rejects(inbox.lines(KEY, "src/webhooks/queue.ts", [[1, 9]]), /too large, or not text/);
  await assert.rejects(inbox.lines(KEY, "src/elsewhere.ts", [[1, 9]]), /isn't in #2140/, "only a file the read listed");
  assert.equal(reads().length, 3, "nothing is read for it");
});

test("a-place-that-repeats-is-no-proof: where a comment's lines are is told from the file on both commits, each read once", async t => {
  const dir = await tempDir(t, "pr-files-"), calls: Call[] = []; let head = "abc1234"; const d = deps({ calls, head: () => head }), rest = d.repoApi.rest!; let fails: Error | null = null;
  const was = ["function cap() {", "  return 40;", "  done();", "}"], files: Record<string, string[] | null> = { aaa1111: was, bbb2222: ["// The cap", ...was], ccc3333: was, ddd4444: null };
  // Where each commit left the base branch, and the file there.
  const left: Record<string, string> = { aaa1111: "ba5e001", bbb2222: "ba5e001", ccc3333: "ba5e002", ddd4444: "ba5e003" }; Object.assign(files, { ba5e001: was, ba5e002: ["import x;", ...was], ba5e003: ["function refund() {", "  return 40;", "  done();", "}"] });
  d.repoApi.rest = async (repo, path, ...more) => {
    const of = /\/compare\/[^.]+\.\.\.(\w+)/.exec(path)?.[1]; if (of) { calls.push({ kind: "rest", query: path }); if (!left[of]) throw Object.assign(new Error("Not Found"), { status: 404 }); return { merge_base_commit: { sha: left[of] } }; }
    const ref = /\/contents\/.*\?ref=(\w+)/.exec(path)?.[1]; if (!ref) return rest(repo, path, ...more);
    calls.push({ kind: "rest", query: path }); if (fails) throw fails; const f = files[ref]; if (f === undefined) throw Object.assign(new Error("Not Found"), { status: 404 });
    return f ? { encoding: "base64", content: Buffer.from(f.join("\n") + "\n").toString("base64") } : { encoding: "none", content: "" };
  };
  const inbox = trackPersistence(dir, new PrInbox(d)), reads = () => calls.filter(c => c.query.includes("/contents/")).length;
  const at = (now: string, side: "old" | "new" = "new") => (head = now, inbox).lineNow({ key: KEY, path: "src/webhooks/retry.ts", side, was: "aaa1111", now, from: 2, line: 2 });
  fails = new Error("GitHub is away"); await assert.rejects(at("bbb2222"), /GitHub is away/, "not known yet: never a no"); fails = null; const before = reads();
  assert.deepEqual(await Promise.all([at("bbb2222"), at("bbb2222")]), [3, 3]); assert.equal(await at("bbb2222"), 3); assert.equal(reads() - before, 2, "one read a commit, however many comments");
  const some = calls.length; assert.deepEqual(await Promise.all([at("bbb2222", "old"), at("bbb2222", "old")]), [2, 2], "a deleted line: what the diff starts from didn't move"); assert.equal(calls.slice(some).filter(c => c.kind === "rest").length, 2, "one read a commit, however many ask");
  assert.equal(await at("ccc3333", "old"), 3, "it moved, and the line with it"); assert.equal(await at("ddd4444", "old"), null, "the same words in another function there"); assert.equal(await at("eee5555", "old"), null, "nobody can say");
  assert.equal(await at("ddd4444"), null, "GitHub doesn't send it"); assert.equal(await at("eee5555"), null, "no such file there");
  await assert.rejects(inbox.lineNow({ key: KEY, path: "src/elsewhere.ts", side: "new", was: "aaa1111", now: "bbb2222", from: 1, line: 1 }), /isn't in #2140/, "only a file the read listed");
});

test("a deleted line on a PR in a stack: once its base may have been another one, nobody can say where it is, and it waits", async t => {
  // The parent adds pay() with refund()'s guard above it, and the PR deletes both. Then the parent is amended: from the branch as it is now, the old commit left it at main, where line 3 is refund()'s guard.
  const refund = ["function refund(card) {", "  if (!card) return null;", "}", "export {};"], pay = ["function pay(card) {", "  if (!card) return null;", "}"];
  const files: Record<string, string[]> = { ba5e001: ["// cards", ...refund], ba5e002: ["// cards, 2", ...pay, ...refund] };
  const ask = async (pr: { base?: string; changed?: number | null }) => {
    const d = deps({ calls: [], head: () => "bbb2222", pr: { baseRefName: pr.base ?? "main", rebased: pr.changed === null ? undefined : { filteredCount: pr.changed ?? 0 } } });
    d.repoApi.rest = async (_repo, path) => { const of = /\/compare\/.+\.\.\.(\w+)/.exec(path)?.[1]; return of ? { merge_base_commit: { sha: of === "aaa1111" ? "ba5e001" : "ba5e002" } } : { encoding: "base64", content: Buffer.from(files[/ref=(\w+)/.exec(path)![1]!]!.join("\n")).toString("base64") }; };
    return trackPersistence(await tempDir(t, "pr-files-"), new PrInbox(d)).lineNow({ key: KEY, path: "src/webhooks/retry.ts", side: "old", was: "aaa1111", now: "bbb2222", from: 3, line: 3 });
  };
  assert.equal(await ask({ base: "feat/pay" }), null, "never onto refund()"); assert.equal(await ask({ changed: 1 }), null, "the parent merged, and its child goes to main now"); assert.equal(await ask({ changed: null }), null, "GitHub didn't say");
  assert.equal(await ask({}), 6, "always on main: it goes along with refund()");
});

test("a deleted line is placed only with the base as it is on the commit asked about: one read before a push may be another", async t => {
  const at = { head: "aaa1111", base: "main" }, calls: Call[] = [], d = deps({ calls, head: () => at.head, pr: { get baseRefName() { return at.base; } } }), file = ["// cards", "  if (!card) return null;"];
  d.repoApi.rest = async (_repo, path) => path.includes("/compare/") ? { merge_base_commit: { sha: "ba5e001" } } : { encoding: "base64", content: Buffer.from(file.join("\n")).toString("base64") };
  const inbox = trackPersistence(await tempDir(t, "pr-files-"), new PrInbox(d)), ask = (now: string) => inbox.lineNow({ key: KEY, path: "src/webhooks/retry.ts", side: "old", was: "aaa1111", now, from: 2, line: 2 });
  await inbox.detail(KEY); at.head = "bbb2222"; at.base = "feat/pay"; assert.equal(await ask("bbb2222"), null, "on a parent now"); at.base = "main"; at.head = "ccc3333"; assert.equal(await ask("ccc3333"), 2, "read for that commit, and always on main");
  assert.equal(await ask("ddd4444"), null, "GitHub doesn't show that one");
});

test("the PR gets another base without a push: its files' patches are read again, and nobody can say where a deleted line of the old diff is", async t => {
  const at = { base: "feat/pay", changes: 0 }, calls: Call[] = [], d = deps({ calls, pr: { get baseRefName() { return at.base; }, get rebased() { return { filteredCount: at.changes }; } } });
  const inbox = trackPersistence(await tempDir(t, "pr-files-"), new PrInbox(d)), path = "src/webhooks/retry.ts", pages = () => calls.filter(c => /pulls\/2140\/files/.test(c.query)).length;
  assert.equal((await inbox.detail(KEY)).base, "feat/pay 0"); await inbox.patch(KEY, path); await inbox.patch(KEY, path); assert.equal(pages(), 1);
  at.base = "main"; at.changes = 1; assert.equal((await inbox.detail(KEY, { again: true })).base, "main 1"); await inbox.patch(KEY, path); assert.equal(pages(), 2, "the diff starts from another file");
  const asked = calls.length; assert.equal(await inbox.lineNow({ key: KEY, path, side: "old", was: "abc1234-", now: "abc1234", from: 2, line: 2 }), null); assert.equal(calls.length, asked, "and GitHub isn't asked");
});

/** A PR pushed to: `at` is the head each read answers with (the detail's, the files page's); each head has its own file and patch. */
function pushed(at: { detail: string; files: string }, bytes: (text: string) => Buffer = Buffer.from) {
  const body = (extra: string[]) => [...extra, ...Array.from({ length: 39 }, (_, i) => `const n${i + 1} = ${i};`), "  const delay = base;", "  const next = delay * 2;", "  return Math.min(next, cap);", "}"];
  const heads: Record<string, { text: string[]; patch: string }> = { "01d1111": { text: body([]), patch: PATCH }, "4e42222": { text: body(["// one", "// two"]), patch: PATCH.replace("@@ -40,3 +40,5 @@", "@@ -40,3 +42,5 @@") } };
  const calls: Call[] = [];
  const d = deps({ calls, head: () => at.detail });
  d.repoApi.rest = async (_repo, path) => {
    calls.push({ kind: "rest", query: path });
    const ref = /[?&]ref=(\w+)/.exec(path)?.[1];
    return ref ? { encoding: "base64", content: bytes(heads[ref]!.text.join("\n") + "\n").toString("base64") } : [{ ...restFile("src/webhooks/retry.ts", heads[at.files]!.patch), contents_url: `https://api.github.com/repos/example/app/contents/src/webhooks/retry.ts?ref=${at.files}` }];
  };
  return { d, calls, heads };
}
const RETRY = "src/webhooks/retry.ts";

test("unfolding-reads-one-file-once: a push the files page shows before the PR's read does never mixes two heads", async t => {
  const dir = await tempDir(t, "pr-files-");
  const at = { detail: "01d1111", files: "01d1111" }, { d, calls, heads } = pushed(at);
  const inbox = trackPersistence(dir, new PrInbox(d));
  await inbox.detail(KEY);
  // The push lands: the kept detail still says the old head, and the files page is already the new one's.
  at.files = "4e42222"; at.detail = "4e42222";
  const p = await inbox.lines(KEY, RETRY, [[30, 41]]);
  assert.equal(p.head, "4e42222", "read again, both at the new head");
  for (const l of patchLines(p.patch!, Infinity)) if (l.new) assert.equal(l.text, heads["4e42222"]!.text[l.new - 1], `line ${l.new}`);
  assert.equal(calls.filter(c => c.kind === "graphql").length, 2, "the detail once more");
  await inbox.lines(KEY, RETRY, [[20, 41]]);
  assert.equal(calls.filter(c => c.kind === "graphql").length, 2, "and never after that");
});

test("unfolding-reads-one-file-once: while GitHub's reads still differ the bar says so, and a later press works", async t => {
  const dir = await tempDir(t, "pr-files-");
  const at = { detail: "01d1111", files: "4e42222" }, { d, calls } = pushed(at);
  const inbox = trackPersistence(dir, new PrInbox(d));
  await assert.rejects(inbox.lines(KEY, RETRY, [[30, 39]]), /can't be opened right now: GitHub is still catching up/);
  assert.equal(calls.filter(c => c.kind === "graphql").length, 2, "one more read, not a loop");
  at.detail = "4e42222";
  assert.equal((await inbox.lines(KEY, RETRY, [[30, 41]])).head, "4e42222");
});

test("unfolding-reads-one-file-once: a reply names the lines really opened", async t => {
  const dir = await tempDir(t, "pr-files-");
  const at = { detail: "01d1111", files: "01d1111" }, { d, heads } = pushed(at);
  heads["01d1111"]!.text.push(...Array.from({ length: 7_000 }, (_, i) => `tail ${i}`));
  const inbox = trackPersistence(dir, new PrInbox(d));
  const p = await inbox.lines(KEY, RETRY, [[30, 39], [44, 7_043], [9_000, 9_019]]);
  assert.deepEqual(p.open, [[30, 39], [44, 43 + ALL_PATCH_LINES]], "at most that many from one gap, and nothing past the end");
  assert.equal(patchLines(p.patch!, Infinity).at(-1)!.new, 43 + ALL_PATCH_LINES);
  const rest = await inbox.lines(KEY, RETRY, [...p.open!, [44 + ALL_PATCH_LINES, 7_043]]);
  assert.equal(patchLines(rest.patch!, Infinity).at(-1)!.new, 7_043, "the next press opens the rest");
});

test("unfolding-reads-one-file-once: a file GitHub decoded otherwise opens, at the same head, without another read", async t => {
  const dir = await tempDir(t, "pr-files-");
  // The patch keeps a line whose text this file's bytes don't give back: nothing in common but the commit both name.
  const at = { detail: "01d1111", files: "01d1111" }, { d, calls, heads } = pushed(at, text => Buffer.from(text, "latin1"));
  heads["01d1111"]!.text[39] = "  const d\u00e9lai = base;"; heads["01d1111"]!.patch = PATCH.replace("  const delay = base;", "  const delai\u0301 = base;");
  const inbox = trackPersistence(dir, new PrInbox(d));
  const p = await inbox.lines(KEY, RETRY, [[30, 39]]);
  assert.deepEqual([p.head, p.open], ["01d1111", [[30, 39]]]);
  assert.equal(patchLines(p.patch!, Infinity)[1]!.text, "const n30 = 29;");
  assert.equal(calls.filter(c => c.kind === "graphql").length, 1, "it isn't a push, so nothing is read again");
});

test("unfolding-reads-one-file-once: a push is still seen in a file GitHub decoded otherwise", async t => {
  const dir = await tempDir(t, "pr-files-");
  const at = { detail: "01d1111", files: "01d1111" }, { d, heads } = pushed(at, text => Buffer.from(text, "latin1"));
  for (const h of Object.values(heads)) { h.text[h.text.indexOf("  const delay = base;")] = "  const d\u00e9lai = base;"; h.patch = h.patch.replace("  const delay = base;", "  const d\u00e9lai = base;"); }
  const inbox = trackPersistence(dir, new PrInbox(d));
  await inbox.detail(KEY);
  at.files = "4e42222"; at.detail = "4e42222";
  assert.equal((await inbox.lines(KEY, RETRY, [[30, 41]])).head, "4e42222");
});
