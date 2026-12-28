import test from "node:test";
import assert from "node:assert/strict";
import { changedFiles, sameSpot, type Diff, type PageFile } from "../server/same-changes";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { checkedApi } from "./support/checked-graphql";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

// the-same-changes-need-no-second-look (invariant 1465): a PR that only moved to a newer base keeps its verdicts. Invented data only.
const file = (patch: string | null, o: Partial<PageFile> = {}): PageFile => { const l = (patch ?? "").split("\n"); return { patch, head: "aaa1111", status: "modified", from: "", plus: l.filter(x => x[0] === "+").length, minus: l.filter(x => x[0] === "-").length, blob: "b10b", ...o }; };
const diff = (files: Record<string, PageFile>, o: Partial<Diff> = {}): Diff => ({ total: Object.keys(files).length, files: new Map(Object.entries(files)), ...o });
const P = (from: number, add = "cap(next);", heading = " retry() {") => `@@ -${from},3 +${from},4 @@${heading}\n   const next = delay;\n+  ${add}\n   done();\n   last();`;
const same = (a: PageFile, b: PageFile) => changedFiles(diff({ "a.ts": a }), diff({ "a.ts": b }));

test("the same lines are the same change; another line, function, name or kind isn't", () => {
  assert.deepEqual(same(file(P(4)), file(P(4))), { changed: 0, moved: [] });
  assert.deepEqual(same(file(P(4)), file(P(9))), { changed: 0, moved: ["a.ts"] }, "elsewhere in the file: still to be looked for");
  for (const b of [file(P(4, "cap(prev);")), file(P(4, "cap(next); ")), file(P(4, undefined, " refund() {")), file(P(4), { status: "renamed", from: "b.ts" })]) assert.deepEqual(same(file(P(4)), b), { changed: 1, moved: [] });
  assert.deepEqual(changedFiles(diff({ "a.ts": file(P(4)), "b.ts": file(P(4)) }), diff({ "a.ts": file(P(4)), "c.ts": file(P(4)) })), { changed: 2, moved: [] }, "one gone, one new");
});
test("whatever isn't known whole can't be told: no patch, one cut short, a page not read, a diff read twice and not the same", () => {
  const a = file(P(4)), cut = file(P(4).slice(0, -10)), short = file(P(4), { plus: 9 });
  for (const b of [file(null, { plus: 4000 }), cut, short, file(null, { blob: null }), file("")]) { assert.equal(same(b, b), null); assert.equal(same(a, b), null); }
  for (const d of [undefined, diff({ "a.ts": a }, { total: 2 }), diff({ "a.ts": a }, { torn: true }), diff({})]) { assert.equal(changedFiles(d, diff({ "a.ts": a })), null); assert.equal(changedFiles(diff({ "a.ts": a }), d), null); }
  const image = (blob: string) => file(null, { blob }); assert.deepEqual(same(image("1"), image("1")), { changed: 0, moved: [] }); assert.equal(same(image("1"), image("2"))!.changed, 1);
});

const PAY = ["function pay(card) {", "  check(card);", "  charge(card);", "  log(card);", "  return card;", "}"], TWIN = PAY;
/** A file with a line added after `at`, its patch, and the file whole. */
const put = (base: string[], at: number, line = "  cap(card);") => { const text = [...base.slice(0, at), line, ...base.slice(at)], from = at - 2; return { text, f: file([`@@ -${from},6 +${from},7 @@`, ...base.slice(from - 1, at).map(l => ` ${l}`), `+${line}`, ...base.slice(at, at + 3).map(l => ` ${l}`)].join("\n")) }; };
test("the numbers moved: the same only when the base moved there, never from one function to another that reads alike", () => {
  const base = ["import a;", "import b;", ...PAY, "", "// second", ...TWIN, "", "export {};"], a = put(base, 5);
  const newer = ["import a;", "import z;", "import b;", ...base.slice(2)], b = put(newer, 6);
  assert.deepEqual(same(a.f, b.f), { changed: 0, moved: ["a.ts"] }); assert.ok(sameSpot(a.f, b.f, a.text, b.text), "a line came above it");
  const other = put(base, 13); assert.deepEqual(same(a.f, other.f), { changed: 0, moved: ["a.ts"] }, "the same lines, by themselves"); assert.ok(!sameSpot(a.f, other.f, a.text, other.text), "and in the other function");
  assert.ok(!sameSpot(a.f, put(newer, 14).f, a.text, put(newer, 14).text)); assert.ok(!sameSpot(a.f, b.f, a.text, a.text), "a file that isn't that one");
});
test("random files and bases: a change said to be at the same spot is on the very same line", () => {
  let n = 7; const rnd = (k: number) => (n = (n * 48271) % 2147483647) % k; let yes = 0;
  for (let i = 0; i < 4000; i++) {
    const line = () => ["  check(card);", "}", "", "  log(card);", `  step${rnd(6)}();`][rnd(5)]!, was = Array.from({ length: 14 + rnd(20) }, (_, id) => ({ id, t: line() }));
    const now = was.flatMap(l => rnd(14) ? [l] : rnd(2) ? [] : [{ id: -1, t: line() }, l]); if (now.length < 10) continue;
    const at = 3 + rnd(was.length - 6), to = 3 + rnd(now.length - 6), a = put(was.map(l => l.t), at), b = put(now.map(l => l.t), to);
    const x = same(a.f, b.f); if (!x || x.changed || !x.moved.length || !sameSpot(a.f, b.f, a.text, b.text)) continue;
    yes++; assert.deepEqual([now[to - 1]!.t, now[to]!.t], [was[at - 1]!.t, was[at]!.t]); assert.ok(now[to - 1]!.id === was[at - 1]!.id || now[to]!.id === was[at]!.id, JSON.stringify({ was: a.text, now: b.text }));
  }
  assert.ok(yes > 20, `${yes}`);
});

const KEY = "example/app#2140", NOW = Date.parse("2026-03-10T12:00:00Z");
type At = { files: Record<string, string | null>; /** Deleted by the PR: GitHub's list names the base's commit for them. */ gone?: string[]; /** The files page's own commit, when GitHub is behind. */ page?: string; total?: number; base?: string; texts?: Record<string, string[]> };
async function worker(t: import("node:test").TestContext, on: Record<string, At>, o: { head?: string; loses?: () => boolean } = {}) {
  const at = { head: o.head ?? "aaa1111" }, asked: string[] = [];
  const names = (x: At) => Object.keys(x.files), row = (p: string, patch: string | null, ref: string) => ({ ...file(patch), filename: p, status: "modified", additions: file(patch).plus, deletions: file(patch).minus, sha: "b10b", contents_url: `https://api.github.com/repos/example/app/contents/${p}?ref=${ref}`, ...(on[at.head]!.gone?.includes(p) ? { status: "removed", contents_url: `https://api.github.com/repos/example/app/contents/${p}?ref=ba5e001` } : {}), ...(patch === null ? { additions: 9000, patch: undefined } : { patch }) });
  const inbox = trackPersistence(await tempDir(t, "same-changes-"), new PrInbox({ dir: await tempDir(t, "same-changes-"), now: () => NOW, on: () => true, workspaceOf: async () => null, api: { accounts: async () => ["kai-dev"] }, act: async () => ({ state: "submitted", result: "ok" }),
    repoApi: checkedApi({
      graphql: async () => { asked.push("detail"); const x = on[at.head]!; return { data: { repository: { pullRequest: { body: "", bodyHTML: "", headRefOid: at.head, baseRefName: x.base ?? "main", repository: { defaultBranchRef: { name: "main" } }, rebased: { filteredCount: 0 }, reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, files: { totalCount: x.total ?? names(x).length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: names(x).map(path => ({ path, additions: 1, deletions: 0, changeType: "MODIFIED" })) } } } } }; },
      rest: async (_: string, path: string) => { asked.push(path); if (o.loses?.()) throw new Error("GitHub is away");
        const c = /contents\/(.+)\?ref=(\w+)/.exec(path); if (c) { const text = on[c[2]!]?.texts?.[c[1]!]; if (!text) throw Object.assign(new Error("Not Found"), { status: 404 }); return { encoding: "base64", content: Buffer.from(text.join("\n") + "\n").toString("base64") }; }
        const x = on[at.head]!; return /[?&]page=1$/.test(path) ? Object.entries(x.files).map(([p, patch]) => row(p, patch, x.page ?? at.head)) : []; },
    }) } as unknown as PrInboxDeps));
  /** He looked at commit `was`, its files read; then it was pushed to `now`. */
  const push = async (was: string, now: string, look = true) => { at.head = was; if (look) { await inbox.detail(KEY, { head: was }); await inbox.patch(KEY, Object.keys(on[was]!.files)[0]!); } at.head = now; asked.length = 0; return inbox.changedSince({ key: KEY, was, now }); };
  return { inbox, at, asked, push };
}
test("a PR moved to a newer base with its own lines unchanged has 0 files changed; one that did change says how many", async t => {
  const w = await worker(t, { aaa1111: { files: { "a.ts": P(4), "b.ts": P(7) } }, bbb2222: { files: { "a.ts": P(4), "b.ts": P(7) } }, ccc3333: { files: { "a.ts": P(4, "x();"), "b.ts": P(7), "c.ts": P(1) } } });
  assert.equal(await w.push("aaa1111", "bbb2222"), 0); assert.deepEqual(w.asked.map(x => x.slice(0, 6)), ["detail", "repos/"], "the reads that showing it takes anyway");
  assert.equal(await w.push("bbb2222", "ccc3333", false), 2, "from there on");
});
test("a PR that deletes a file too is compared as any other, and its page of files is read once; one with nothing but deleted files names no commit", async t => {
  const f = { "a.ts": P(4), "old.ts": "@@ -1,2 +0,0 @@\n-one();\n-two();" }, gone = ["old.ts"], w = await worker(t, { aaa1111: { files: f, gone }, bbb2222: { files: f, gone }, ccc3333: { files: { "old.ts": f["old.ts"] }, gone }, ddd4444: { files: { "old.ts": f["old.ts"] }, gone } });
  assert.equal(await w.push("aaa1111", "bbb2222"), 0); assert.equal((await w.inbox.patch(KEY, "old.ts")).head, "bbb2222", "a comment on it is on the PR's commit"); assert.equal(await w.push("ccc3333", "ddd4444"), null);
  assert.equal((await w.inbox.patch(KEY, "old.ts")).head, undefined);
});
test("moved lines are looked for in the file on both commits", async t => {
  const base = ["import a;", "import b;", ...PAY, "", "// second", ...TWIN, "", "export {};"], a = put(base, 5), newer = ["import z;", ...base], b = put(newer, 6), other = put(base, 13);
  const on = { aaa1111: { files: { "a.ts": a.f.patch }, texts: { "a.ts": a.text } }, bbb2222: { files: { "a.ts": b.f.patch }, texts: { "a.ts": b.text } }, ccc3333: { files: { "a.ts": other.f.patch }, texts: { "a.ts": other.text } }, ddd4444: { files: { "a.ts": b.f.patch } } };
  const w = await worker(t, on); assert.equal(await w.push("aaa1111", "bbb2222"), 0); assert.equal(await w.push("aaa1111", "ccc3333"), null, "in the other function"); assert.equal(await w.push("aaa1111", "ddd4444"), null, "GitHub has no such file");
});
test("nobody can tell: never looked at here, GitHub's files a push behind, too large, or the same commit read against two bases", async t => {
  const f = { "a.ts": P(4) }, w = await worker(t, { aaa1111: { files: f }, bbb2222: { files: f }, ccc3333: { files: f, page: "aaa1111" }, ddd4444: { files: { "a.ts": null } }, eee5555: { files: f, total: 301 }, fff6666: { files: f, total: 2 } });
  assert.equal(await w.push("aaa1111", "bbb2222", false), null, "this worker never read it"); assert.deepEqual(w.asked, [], "and asks GitHub nothing");
  for (const x of ["ccc3333", "ddd4444", "eee5555", "fff6666"]) { assert.equal(await w.push("aaa1111", x), null, x); assert.equal(await w.push(x, "bbb2222"), null, x); }
  const on: Record<string, At> = { aaa1111: { files: { "a.ts": P(4), "b.ts": P(7) }, base: "feat/pay" }, bbb2222: { files: f } }, two = await worker(t, on);
  await two.inbox.detail(KEY); await two.inbox.patch(KEY, "a.ts"); on.aaa1111 = { files: { "a.ts": P(4, "x();"), "b.ts": P(7) }, base: "main" }; await two.inbox.detail(KEY, { again: true }); await two.inbox.patch(KEY, "a.ts");
  assert.equal(await two.push("aaa1111", "bbb2222", false), null, "which of the two was on screen?");
});
test("what is remembered has one limit for all diffs together: the oldest go first, and one that went can't be told", async t => {
  const big = (n: number) => `@@ -0,0 +1,${n} @@\n${Array.from({ length: n }, (_, i) => `+${String(i).padStart(98, "x")}`).join("\n")}`, heads = Array.from({ length: 10 }, (_, i) => `abc123${i}`), patch = big(9_000);
  const w = await worker(t, Object.fromEntries([...heads, "bbb2222"].map(h => [h, { files: { "a.ts": patch } }])));
  for (const h of heads) { w.at.head = h; await w.inbox.detail(KEY, { head: h }); await w.inbox.patch(KEY, "a.ts"); }
  assert.equal(await w.push(heads[0]!, "bbb2222", false), null, "the first of ten"); assert.deepEqual(w.asked, []); assert.equal(await w.push(heads[1]!, "bbb2222", false), null);
  assert.equal(await w.push(heads[9]!, "bbb2222", false), 0); assert.equal(await w.push(heads[4]!, "bbb2222", false), 0, "one that still fits");
});
test("GitHub away: not an answer, and asked again it is one", async t => {
  let away = false; const f = { "a.ts": P(4) }, w = await worker(t, { aaa1111: { files: f }, bbb2222: { files: f } }, { loses: () => away });
  await w.inbox.detail(KEY); await w.inbox.patch(KEY, "a.ts"); away = true; await assert.rejects(w.push("aaa1111", "bbb2222", false), /GitHub is away/); away = false; assert.equal(await w.push("aaa1111", "bbb2222", false), 0);
});
