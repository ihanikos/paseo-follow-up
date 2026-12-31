// One comment sent by itself, as the page shows it over the real worker (`one-comment-goes-by-itself`): Send now and its Undo,
// what GitHub refuses, and the bar that says what isn't sent. Invented data only (acme/app #4417).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { FakeTimers } from "./support/fake-timers";
import { until } from "./support/until";
import { HEAD, KEY, hub } from "./support/review-hub";
import { QueryClientProvider } from "@tanstack/react-query";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";
import type { ReviewAct, ReviewView } from "../shared/pr-review";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { LastTime, useLineNotes, WaitingReply } = await import("../client/line-notes");
const { reviewKey, Unsent, useBecame, useReview } = await import("../client/pr-review");
const { submitKey } = await import("../client/kit");
const { forgetKept } = await import("../client/kept");

const FILE = "src/limiter.ts", CODE = ["function take() {", "  tokens -= 1;", "  return tokens > 0;", "}"], NOW = Date.UTC(2027, 0, 5, 10);
async function page(t: TestContext, o: { compact?: boolean; single?: false } = {}) {
  forgetKept(); const h = hub(), g = h.g, dir = await tempDir(t, "now-"), timers = new FakeTimers(), asked: string[] = [], pressed: string[] = [];
  const w = trackPersistence(dir, new PrReviews({ dir, now: () => NOW + timers.now, timers, graphql: h.api.graphql }));
  const shown = (v: ReviewView): ReviewView => o.single === false ? { ...v, single: undefined } : v;
  /** While set, a read of the review was made and its answer is still on its way. */ const slow = { wait: null as Promise<void> | null, /** The next change never arrives at the worker. */ gone: false };
  let out = 0; const answer = async (name: string, input: ReviewAct & { path: string }) => {
    if (name === "follow.pr-review") { const of = (input as { of?: { id: string; body: string } }).of, v = shown(await (of ? w.ask(KEY, of) : w.view(KEY))); await slow.wait; return v; }
    if (name === "follow.pr-review-act" && slow.gone) { slow.gone = false; throw new Error("The connection was lost."); }
    if (name === "follow.pr-review-act") { const out = await w.act(input, DEVELOPER); return { ...out, review: shown(out.review) }; }
    if (name === "follow.pr-patch") return { path: input.path, head: HEAD, patch: `@@ -0,0 +1,4 @@\n${CODE.map(x => `+${x}`).join("\n")}` };
    throw new Error(name);
  };
  host.rpc.reply = (name, input) => { out++; return answer(name, input).finally(() => { out--; }); };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), again = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((f: { queryKey: unknown[] }) => { asked.push(f.queryKey.slice(1).join(" ")); return again(f as never); }) as never;
  const s = { key: KEY, headSha: HEAD, repo: "acme/app" }, files = new Set([FILE]), ctx = { theme, compact: !!o.compact } as never; let lines!: ReturnType<typeof useLineNotes>, became!: ReturnType<typeof useBecame>, r!: Rendered;
  const Page = () => {
    const { review, act: write, waits } = useReview(s); became = useBecame(KEY); lines = useLineNotes({ ctx, s: s as never, review, act: write as never, files, open: true });
    return createElement("View", null, ...lines.threads.map(x => createElement("View", { key: x.id }, lines.draw(x))), o.compact ? lines.rest : null,
      ...(review?.comments ?? []).filter(c => c.reply).map(c => createElement(WaitingReply, { key: c.id, ctx, k: KEY, n: c as never, act: write as never, redraw: () => undefined })),
      createElement(Unsent, { ctx, k: KEY, all: waits, onSubmit: () => pressed.push("send all") }));
  };
  /** Until every call is answered and drawn. */
  const rest = async () => { let quiet = 0; await act(() => until(async () => { await new Promise(done => setImmediate(done)); quiet = out > 0 || client.isFetching() ? 0 : quiet + 1; return quiet > 3; })); };
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Page, {})), { createNodeMock: () => null } as never); }); await rest(); assert.ok(lines.press, "the page has the review"); t.after(() => act(() => r.unmount()));
  const words = (n: TestNode): string => n.children.map(c => typeof c === "string" ? c : words(c)).join(" ");
  const buttons = (title: string) => r.root.findAll(n => n.type === "Pressable" && (n.props.accessibilityLabel === title || n.findAll(x => x.type === "Text" && x.children.includes(title)).length > 0));
  const press = async (title: string, at = -1) => { const b = buttons(title).at(at); assert.ok(b, `a button "${title}" in: ${words(r.root)}`); await act(async () => { b.props.onPress({}); }); await rest(); };
  return { g, w, client, slow, became: (id: string, body: string) => became(id, body), asked, pressed, rest, buttons, text: () => words(r.root), count: (title: string) => buttons(title).length,
    press,
    /** The code pressed, and words typed in its box. */
    write: async (line: number, body: string) => { await act(async () => { (lines.press as unknown as { open(p: object): void }).open({ path: FILE, side: "new", line, code: [CODE[line - 1]] }); }); await rest(); if (o.compact) await press("Comment"); const f = r.root.findAll(n => n.type === "TextInput").at(-1)!; await act(async () => { f.props.onChangeText(body); }); await rest(); },
    bar: () => { const b = r.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-unsent")[0]; return b ? words(b).replace(/\s+/g, " ").trim() : null; },
    /** The worker's wait ends, GitHub answers, and the page looks again. */
    pass: async () => { await timers.fire(); await (w.held as unknown as { tail: Promise<void> }).tail; await act(async () => { await client.refetchQueries({ queryKey: reviewKey(KEY) }); }); await rest(); } };
}

test("Send now from the box: the comment says Sending with Undo, leaves the page once it is on GitHub, and the PR is read again", async t => {
  const p = await page(t); await p.write(2, "Never below zero?"); await p.press("Send now");
  assert.match(p.text(), /Never below zero\?/); assert.match(p.text(), /Sending/); assert.equal(p.bar(), null, "it isn't one that waits"); assert.deepEqual([p.count("Undo"), p.count("Edit"), p.count("Delete")], [1, 0, 0]);
  assert.ok(!p.asked.some(k => k.startsWith("pr-detail"))); await p.pass();
  assert.deepEqual(p.g.sent.map(s => [s.event, s.comments.map(c => c.body)]), [["COMMENT", ["Never below zero?"]]]);
  assert.doesNotMatch(p.text(), /Never below zero\?/, "it is a thread of the PR's by now"); assert.equal(p.asked.filter(k => k.startsWith("pr-detail")).length, 1);
});
test("a read that began before Send now and is answered after it changes nothing: the comment still says Sending, and leaves once it went", async t => {
  const p = await page(t); await p.write(2, "Never below zero?"); await p.press("Add to review");
  let go!: () => void; p.slow.wait = new Promise<void>(r => { go = r; }); let old!: Promise<void>; await act(async () => { old = p.client.refetchQueries({ queryKey: reviewKey(KEY) }); await until(() => p.client.isFetching() > 0); });
  await act(async () => { p.buttons("Send now").at(-1)!.props.onPress({}); await until(() => /Sending/.test(p.text())); }); const detail = p.asked.length;
  await act(async () => { go(); p.slow.wait = null; await old; }); await p.rest();
  assert.match(p.text(), /Sending/, "the older answer is dropped"); assert.equal(p.bar(), null); assert.equal(p.asked.length, detail, "and nothing is read again for it");
  await p.pass(); assert.doesNotMatch(p.text(), /Never below zero\?/); assert.equal(p.g.sent.length, 1);
});
for (const [what, start] of Object.entries({
  "a look at what became of a comment": async (p: Awaited<ReturnType<typeof page>>) => { const { id, body } = (await p.w.view(KEY)).comments[0]!; void p.became(id, body); },
  "the look after a change that never arrived": async (p: Awaited<ReturnType<typeof page>>) => { p.slow.gone = true; p.buttons("Add to review").at(-1)!.props.onPress({}); await until(() => !p.slow.gone); },
})) test(`${what} is older than a Send now made meanwhile: the comment still says Sending, and leaves once it went`, async t => {
  const p = await page(t); await p.write(2, "Never below zero?"); await p.press("Add to review"); await p.write(4, "One more.");
  let go!: () => void; p.slow.wait = new Promise<void>(r => { go = r; }); await act(async () => { await start(p); for (let i = 0; i < 8; i++) await new Promise(done => setImmediate(done)); });
  await act(async () => { p.buttons("Send now").at(0)!.props.onPress({}); await until(() => /Sending/.test(p.text())); });
  p.slow.wait = null; await act(async () => { go(); }); await p.rest(); assert.match(p.text(), /Sending/, "the older answer isn't put over it"); assert.equal(p.bar(), null);
  await p.pass(); assert.doesNotMatch(p.text(), /Never below zero\?/); assert.deepEqual(p.g.sent.map(s => s.comments.map(c => c.body)), [["Never below zero?"]]);
});
test("an older read lands while the page asks what became of a comment: one that did arrive is on screen after it", async t => {
  const p = await page(t), gate = () => { let go!: () => void; p.slow.wait = new Promise<void>(r => { go = r; }); return go; }, turn = async () => { for (let i = 0; i < 8; i++) await new Promise(done => setImmediate(done)); };
  const first = gate(); await act(async () => { void p.client.refetchQueries({ queryKey: reviewKey(KEY) }); await turn(); });
  await p.w.act({ key: KEY, op: "add", id: "late", line: { path: FILE, side: "new", line: 2, code: [CODE[1]!] }, head: HEAD, body: "Never below zero?" }, DEVELOPER);
  const second = gate(); let told = false; await act(async () => { void p.became("late", "Never below zero?").then(() => { told = true; }); await turn(); });
  await act(async () => { first(); await turn(); }); assert.doesNotMatch(p.text(), /Never below zero/, "the older read has no word of it");
  p.slow.wait = null; await act(async () => { second(); await turn(); }); await p.rest();
  assert.ok(told); assert.match(p.text(), /Never below zero\?/); assert.match(p.bar()!, /^1 comment not sent yet/);
});
test("Undo puts it back among those that wait, reads nothing of GitHub, and Send now is there again", async t => {
  const p = await page(t); await p.write(2, "Never below zero?"); await p.press("Send now"); await p.press("Undo");
  assert.match(p.text(), /Not sent yet/); assert.match(p.bar()!, /^1 comment not sent yet Approve and Request changes send it too\. Show Send$/); assert.deepEqual([p.g.log, p.asked.filter(k => k.startsWith("pr-detail"))], [[], []]);
  await p.press("Send now"); assert.equal(p.bar(), null); await p.pass(); assert.equal(p.g.sent.length, 1);
});
test("the bar counts what waits, goes from one to the next, sends them all, and is gone with the last", async t => {
  const p = await page(t); assert.equal(p.bar(), null);
  await p.write(2, "Never below zero?"); await p.press("Add to review"); await p.write(4, "And the test?"); await p.press("Add to review");
  assert.match(p.bar()!, /^2 comments not sent yet Approve and Request changes send them too\. Show Send all$/); await p.press("Send all"); assert.deepEqual(p.pressed, ["send all"]);
  await p.press("Delete"); assert.match(p.bar()!, /^1 comment /); await p.press("Delete"); assert.equal(p.bar(), null);
});
test("a review open on GitHub: one line says why, with everything that can be done, and the PR is read again", async t => {
  const p = await page(t); p.g.pending = { id: "PRR_theirs", comments: [{ id: "PRRC_t", body: "Started there.", path: FILE, line: 2 }] };
  await p.write(2, "Never below zero?"); await p.press("Send now"); await p.pass();
  assert.match(p.text(), /Not sent\. You have a review open on GitHub: finish it there, or press Send all to send both\./); assert.equal(p.text().split("Not sent").length, 2, "said once"); assert.doesNotMatch(p.text(), /Not sent yet/);
  assert.deepEqual(["Send now", "Edit", "Delete", "Undo"].map(p.count), [1, 1, 1, 0]); assert.match(p.bar()!, /^1 comment not sent yet/); assert.equal(p.asked.filter(k => k.startsWith("pr-detail")).length, 1);
});
test("a comment being changed and a reply go the same way", async t => {
  const p = await page(t); await p.write(2, "Never below zero?"); await p.press("Add to review"); await p.press("Edit");
  await p.w.act({ key: KEY, op: "add", id: "r1", reply: "PRRT_9", body: "Yes, please." }, DEVELOPER);
  assert.equal(p.count("Send now"), 1); await p.press("Send now"); assert.match(p.text(), /Sending/); await p.pass();
  assert.match(p.text(), /Yes, please\./); await p.press("Send now"); await p.pass(); assert.deepEqual(p.g.sent.map(s => s.comments[0]!.body), ["Never below zero?", "Yes, please."]); assert.equal(p.bar(), null);
});
test("on a phone the bar is short, and a computer that can't send one by itself offers no Send now", async t => {
  const phone = await page(t, { compact: true }); await phone.write(2, "Never below zero?"); await phone.press("Add to review"); assert.match(phone.bar()!, /^1 comment not sent yet Show Send$/);
  const old = await page(t, { single: false }); await old.write(2, "Never below zero?"); assert.equal(old.count("Send now"), 0); await old.press("Add to review"); assert.equal(old.count("Send now"), 0); assert.match(old.bar()!, /^1 comment/);
});
test("the key: Shift with the submit key, only where a box has that second way", () => {
  const key = (o: object) => ({ key: "Enter", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, repeat: false, isComposing: false, ...o }) as never, field = { tag: "TEXTAREA" } as never;
  assert.deepEqual([submitKey(key({}), field, false, true), submitKey(key({}), field, false), submitKey(key({ ctrlKey: false }), field, false, true), submitKey(key({ shiftKey: false }), field, false)], [true, false, false, true]);
});
test("every box with a Send now button hears its key", () => {
  const boxes = ["line-notes", "pr-detail", "pr-review"].map(f => { const code = readFileSync(new URL(`../client/${f}.tsx`, import.meta.url), "utf8"), with_ = (tag: string) => code.split("\n").filter(l => l.includes(`<${tag} `) && l.slice(l.indexOf(`<${tag} `)).includes("onNow=")).length; return [f, with_("Foot"), with_("SendScope"), with_("SubmitScope")] as const; });
  for (const [f, buttons, keys, bare] of boxes) { assert.ok(buttons, `${f} has such a box`); assert.equal(keys, buttons, f); assert.equal(bare, f === "pr-review" ? 1 : 0, `${f}: only SendScope, which asks whether this computer can, passes the key on`); }
});
test("a comment sent from this page is never listed as written last time, and doesn't push the code down", async t => {
  forgetKept(); const thread = (id: string, at: number) => ({ id, path: FILE, line: 2, resolved: false, outdated: false, more: 0, comments: [{ id: `${id}-1`, author: "kai-dev", body: `Words of ${id}`, at, url: "" }] });
  const drawn = (threads: object[]) => createElement(LastTime, { ctx: { theme, compact: false } as never, s: { key: KEY, me: ["kai-dev"] } as never, threads: threads as never }), said = (r: Rendered) => r.root.findAll(n => n.type === "Text").flatMap(n => n.children).filter(x => typeof x === "string" && x.startsWith("Words")), old = thread("old", 1), now = thread("now", Date.now() + 60_000);
  let r!: Rendered; await act(async () => { r = create(drawn([])); }); t.after(() => act(() => r.unmount()));
  await act(async () => { r.update(drawn([now])); }); assert.deepEqual(said(r), []); assert.equal(r.root.findAll(n => n.props.testID === "follow-up-pr-last-time").length, 0);
  await act(async () => { r.update(drawn([old, now])); }); assert.deepEqual(said(r), ["Words of old"]);
});
