// "3/4": a PR's comments, resolved of all, the same number in the list, a review session and the open PR, and a Resolve
// moves all of them at once. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, colors, create, createElement } from "./support/render";
import { host, native, open } from "./support/session-screen";
import { NOW, pr } from "./support/inbox-pr";
const { openInCode, PrDetailBody } = await import("../client/pr-detail");
const { PRS_KEY } = await import("../client/prs-entry");

const asks = { requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }], author: { login: "rin-q", name: "Rin Quill" }, updatedAt: NOW - 1e6 };
test("a session says a PR's comments in its head and on its row, before and after the review, and follows the list", async t => {
  const of = (resolved: number) => [pr({ number: 41, ...asks, threads: { resolved, total: 4, fromOthers: true } }), pr({ number: 42, ...asks })];
  const s = await open(t, { prs: of(1) }), said = (w: string) => s.texts().split(" | ").filter(x => x === w).length;
  assert.equal(said("1/4"), 1, "the head"); assert.ok(s.labels().includes("1 of 4 comments resolved"), "in words for a screen reader");
  await s.press("0 of 2 done"); assert.equal(said("1/4"), 1, "the list, which on a phone takes the head's place"); assert.ok(s.labels().includes("Change 41, 1 of 4 comments resolved"));
  await s.update(of(4)); assert.equal(said("4/4"), 1, "it follows"); await s.press("0 of 2 done"); assert.equal(said("4/4"), 1, "so does the head");
  await s.press("Approve"); assert.ok(!s.labels().some(l => /comments? resolved/.test(l)), "a PR without comments says nothing");
  await s.press("1 of 2 done"); assert.equal(said("4/4"), 1, "a reviewed row keeps its count");
});

test("a Resolve moves the list's count at once, and back when GitHub refuses", async t => {
  native.Platform.OS = "web"; t.after(() => { native.Platform.OS = "ios"; });
  const client = testQueryClient(), list = pr({ number: 41, ...asks, threads: { resolved: 1, total: 2, fromOthers: true } }), other = pr({ number: 42, ...asks, threads: { resolved: 0, total: 1, fromOthers: true } });
  const thread = (id: string, resolved: boolean) => ({ id, path: "src/a.ts", line: 3, resolved, outdated: false, canReply: true, canResolve: true, canUnresolve: true, comments: [{ id: `${id}c`, author: "rin-q", body: "One thing.", at: NOW, url: "https://github.com/example/app/pull/41" }] });
  const detail = { body: "Words.", files: [], filesTotal: 0, threads: [thread("T1", true), thread("T2", false)], threadsTotal: 2, reviews: [] };
  client.setQueryData(["k"], detail); client.setQueryData(PRS_KEY, { prs: [list, other], turn: 1 });
  let answer!: (e: Error) => void; const was = host.rpc.reply; host.rpc.reply = () => new Promise((_, no) => { answer = no; }); t.after(() => { host.rpc.reply = was; });
  const s = { key: "example/app#41", repo: "example/app", number: 41, url: "https://github.com/example/app/pull/41", headSha: "abc", updatedAt: 1 };
  const draw = () => createElement(QueryClientProvider, { client }, createElement(PrDetailBody, { ctx: { theme: { colors }, compact: false, now: NOW, openLink() {} }, s,
    description: { enabled: true, body: "Words.", loading: false, error: null, detail: client.getQueryData(["k"]), queryKey: ["k"] }, facts: () => null, initialWidth: 700 } as never));
  let r!: ReturnType<typeof create>; await act(async () => { r = create(draw()); }); t.after(() => { r.unmount(); client.clear(); });
  const counts = () => (client.getQueryData(PRS_KEY) as { prs: typeof list[] }).prs.map(p => `${p.threads.resolved}/${p.threads.total}`);
  assert.ok(r.root.findAll(n => n.type === "Text" && n.children.join("") === "1 of 2 comments resolved").length, "Conversation's heading");
  const press = r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === "Resolve")[0]; assert.ok(press, "a Resolve");
  await act(async () => { press.props.onPress({}); }); assert.deepEqual(counts(), ["2/2", "0/1"], "before GitHub answers");
  await act(async () => { answer(new Error("No.")); }); assert.deepEqual(counts(), ["1/2", "0/1"]);
});

test("the count's press goes to the first comment that isn't resolved: in Conversation when one is open there, else on its line", () => {
  const thread = (id: string, path: string, resolved = false, body = "One thing.") => ({ id, path, line: 3, resolved, outdated: false, comments: [{ id: `${id}c`, author: "rin-q", body, at: NOW, url: "" }] });
  const to = (inCode: boolean, ...threads: ReturnType<typeof thread>[]) => openInCode({ files: [{ path: "src/a.ts" }, { path: "docs/guide.md" }], threads } as never, inCode);
  assert.equal(to(true, thread("T1", "src/a.ts", true), thread("T2", "src/a.ts"), thread("T3", "src/a.ts")), "T2", "a session has them on their lines");
  assert.equal(to(true, thread("T2", "src/a.ts"), { ...thread("T5", "docs/guide.md"), line: 9 }, { ...thread("T6", "docs/guide.md"), line: 4 }), "T6", "the first one down the page, whatever was written first");
  assert.equal(to(true, thread("T2", "src/a.ts"), thread("T4", "src/gone.ts")), null, "one whose file isn't in the diff stands in Conversation");
  assert.equal(to(false, thread("T2", "src/a.ts")), null, "the page lists every thread in Conversation");
  assert.equal(to(true, thread("T1", "src/a.ts", true)), null, "none open");
});
