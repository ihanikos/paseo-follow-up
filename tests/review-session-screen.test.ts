// The review session's screen against a worker that answers late, out of order or not at all
// (a-review-session-goes-one-by-one, invariant 1465; what the worker does: invariant 1442). Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { NOW, pr } from "./support/inbox-pr";
import { QueryClientProvider } from "@tanstack/react-query";
import { buildInbox, type InboxPr } from "../shared/pr-inbox";
import type { HeldView, ReviewView } from "../shared/pr-review";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { ReviewSessionScreen } = await import("../client/review-session");
const { forgetKept } = await import("../client/kept");

const A = "example/app#41", B = "example/app#42";
type Act = { key: string; op: string; event?: HeldView["event"]; summary?: string; head?: string };
const view = (key: string, o: Partial<ReviewView> = {}): ReviewView => ({ key, summary: "", head: "", comments: [], onGithub: 0, ...o });
const held = (o: Partial<HeldView> = {}): HeldView => ({ id: "h1", state: "held", event: "approve", head: "sha41", at: NOW, left: 8000, ...o });
const comment = { id: "c1", body: "Is this still true?", found: true, at: NOW, quote: { exact: "a line", before: "", after: "" } } as unknown as ReviewView["comments"][number];
/** A promise the test ends itself. */
const later = <T,>() => { let ok!: (v: T) => void, no!: (e: Error) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; };

async function open(t: TestContext, o: { prs?: InboxPr[]; act?: (a: Act) => unknown; ask?: (key: string) => unknown } = {}) {
  forgetKept();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 10_000; t.mock.method(performance, "now", () => clock);
  const writes: Act[] = [], asked: string[] = [], seen: string[] = []; let reads = 0;
  const worker = { act: o.act ?? (a => ({ review: view(a.key, a.op === "hold" ? { held: held({ event: a.event }) } : {}) })), ask: o.ask ?? (key => view(key)) };
  host.rpc.reply = (name, input) => {
    if (name === "follow.pr-review-act") { writes.push(input); return worker.act(input); }
    if (name === "follow.pr-review") { asked.push(input.key); return worker.ask(input.key); }
    throw new Error("not in this test");
  };
  const asks = { requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }], author: { login: "rin-q", name: "Rin Quill" } };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["follow-up", "prs"], {});
  const invalidate = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((f: any, x: any) => { if (f?.queryKey?.[1] === "prs" || String(f?.queryKey?.[1]).startsWith("pr-inbox")) reads++; return invalidate(f, x); }) as never;
  const tree = (prs: InboxPr[]) => {
    const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs });
    const rows = inbox.sections.find(s => s.id === "review")!.rows;
    return createElement(QueryClientProvider, { client }, createElement(ReviewSessionScreen, { theme, compact: true, now: NOW, rows, stacks: inbox.stacks, all: inbox.rows, prs, logins: ["kai-dev"], onSeen: (k: string) => { seen.push(k); }, sort: "updated", onSort() {}, openLink() {}, onExit() {}, pane: () => null }));
  };
  const prs = o.prs ?? [pr({ number: 41, ...asks, updatedAt: NOW - 1e6 }), pr({ number: 42, ...asks, updatedAt: NOW - 2e6 })];
  /** `first`, drawn; then everything it set going, until it rests. */
  const settle = async (first?: () => void) => {
    await act(async () => { first?.(); });
    await act(async () => { for (let i = 0; i < 12; i++) { t.mock.timers.tick(1); await new Promise(r => setImmediate(r)); } });
    await act(async () => { t.mock.timers.tick(1); });
  };
  let r!: Rendered;
  await settle(() => { r = create(tree(prs), { createNodeMock: () => ({}) }); });
  let left = false; const leave = async () => { if (!left) { left = true; await act(() => r.unmount()); } };
  t.after(leave);
  const texts = () => { const out: string[] = []; const walk = (n: TestNode | string) => { if (typeof n === "string") out.push(n); else n.children.forEach(walk); }; walk(r.root); return out.join(" | "); };
  const buttons = (label: string) => r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label);
  return {
    worker, writes, asked, seen, settle, leave, texts, get reads() { return reads; },
    /** Time passes: the page's clock and its timers. */
    pass: async (ms: number) => { clock += ms; await settle(() => t.mock.timers.tick(ms)); },
    press: async (label: string, at: "first" | "last" = "last") => { clock += 600; const b = buttons(label).at(at === "last" ? -1 : 0); assert.ok(b, `a button "${label}" in: ${texts()}`); await settle(() => { if (!b.props.disabled) b.props.onPress({ stopPropagation() {} }); }); },
    off: (label: string) => !!buttons(label).at(-1)?.props.disabled,
    field: () => r.root.findAll(n => n.type === "TextInput")[0]?.props.value as string | undefined,
    type: async (v: string) => { const f = r.root.findAll(n => n.type === "TextInput")[0]; assert.ok(f, `a field in: ${texts()}`); await settle(() => f.props.onChangeText(v)); },
    update: async (next: InboxPr[]) => { await settle(() => r.update(tree(next))); },
    prs,
  };
}
const holds = (w: Act[]) => w.filter(x => x.op === "hold");
const lost = () => { throw new Error("The connection was lost."); };

test("Approve shows the comments that wait on the description before it sends them", async t => {
  for (const waiting of [{ comments: [comment] }, { onGithub: 2 }]) {
    const s = await open(t, { ask: key => view(key, waiting) });
    await s.press("Approve");
    assert.equal(holds(s.writes).length, 0, "nothing is sent unseen");
    assert.notEqual(s.field(), undefined, "the box is open");
    assert.match(s.texts(), /With [12] comments? on the description/);
    await s.press("Approve");
    assert.equal(holds(s.writes).length, 1);
    await s.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  }
});
test("while it isn't read what waits on a PR, Approve opens the box", async t => {
  const s = await open(t, { ask: () => new Promise(() => undefined) });
  await s.press("Approve");
  assert.equal(holds(s.writes).length, 0); assert.notEqual(s.field(), undefined);
});

test("a verdict nobody answered isn't known: no second one can be given, and the worker is asked until it says", async t => {
  const s = await open(t, { act: a => a.op === "hold" ? lost() : { review: view(a.key) }, ask: lost });
  s.worker.ask = key => view(key); await s.pass(0); // the review itself was read
  s.worker.ask = lost;
  await s.press("Comment"); await s.type("One thing."); await s.press("Comment");
  assert.equal(holds(s.writes).length, 1);
  await s.press("Back (K)");
  assert.match(s.texts(), /Not known yet/); assert.doesNotMatch(s.texts(), /Not sent/);
  for (const v of ["Approve", "Request changes", "Comment"]) assert.ok(s.off(v), `${v} waits`);
  const before = s.asked.length;
  await s.pass(60_000); await s.pass(60_000); await s.pass(60_000);
  assert.ok(s.asked.length >= before + 3, "asked again and again");
  s.worker.ask = key => view(key, { held: held({ event: "comment", state: "sent", left: 0 }) });
  assert.equal(s.writes.filter(w => w.op === "summary").length, 0, "words that may have gone are not saved as unsent");
  await s.pass(60_000);
  assert.match(s.texts(), /Commented/); assert.doesNotMatch(s.texts(), /Not known yet/);
  assert.equal(holds(s.writes).length, 1, "it went once");
  await s.press("Comment"); assert.equal(s.field(), "", "words that went are not the draft any more");
});
test("a verdict that never reached the worker comes back as not sent, with its words", async t => {
  const s = await open(t, { act: lost });
  s.worker.ask = lost;
  await s.press("Comment"); await s.type("One thing."); await s.press("Comment"); await s.press("Back (K)");
  // What the worker still knows of is an older review, held before this one was given.
  s.worker.ask = key => view(key);
  await s.pass(60_000);
  assert.match(s.texts(), /Not sent: The connection was lost/); assert.ok(!s.off("Comment"));
  await s.press("Comment"); assert.equal(s.field(), "One thing.");
});
test("an older review of the same PR is never taken for this one", async t => {
  const old = held({ id: "old", state: "sent", event: "comment", left: 0 });
  const s = await open(t, { act: lost, ask: key => view(key, { held: old }) });
  await s.press("Approve");
  await s.press("Back (K)");
  assert.match(s.texts(), /Not sent: The connection was lost/);
});
test("an Undo nobody answered says so, and the review shows again as the worker has it", async t => {
  const s = await open(t);
  s.worker.act = a => a.op === "undo" ? lost() : { review: view(a.key, { held: held({ event: a.event }) }) };
  await s.press("Approve"); s.worker.ask = lost;
  await s.press("Undo");
  assert.match(s.texts(), /Not known yet/); assert.ok(s.off("Approve"), "no verdict while it isn't known");
  s.worker.ask = key => view(key, { held: held({ state: "sent", left: 0 }) });
  await s.pass(60_000);
  assert.match(s.texts(), /Approved/); assert.doesNotMatch(s.texts(), /Not known yet/);
});
test("an Undo nobody answered that did arrive: the PR is to do, its words in the box's field", async t => {
  const s = await open(t);
  s.worker.act = a => a.op === "undo" ? lost() : { review: view(a.key, { held: held({ event: a.event }) }) };
  await s.press("Comment"); await s.type("Kept?"); await s.press("Comment"); s.worker.ask = lost;
  await s.press("Undo");
  s.worker.ask = key => view(key);
  await s.pass(60_000);
  assert.doesNotMatch(s.texts(), /Not known yet|Not sent/); assert.ok(!s.off("Comment"));
  await s.press("Comment"); assert.equal(s.field(), "Kept?");
});

test("Undo before the worker's answer, and typing goes on: nothing typed is lost", async t => {
  const answer = later<unknown>(); const s = await open(t);
  s.worker.act = a => a.op === "hold" ? answer.p : { review: view(a.key, { summary: "Old words" }) };
  await s.press("Comment"); await s.type("Old words"); await s.press("Comment");
  await s.press("Undo"); assert.equal(s.field(), "Old words", "Undo brings the words back");
  await s.type("Old words, and new ones");
  answer.ok({ review: view(A, { held: held({ event: "comment" }) }) }); await s.settle();
  assert.equal(s.field(), "Old words, and new ones");
  await s.press("Close");
  assert.equal(s.writes.filter(w => w.op === "summary").at(-1)?.summary, "Old words, and new ones", "and it is saved with the worker");
});
test("typed while Undo is on its way: saved once it is through, though the box was closed before", async t => {
  const undo = later<unknown>(); const s = await open(t);
  s.worker.act = a => a.op === "undo" ? undo.p : { review: view(a.key, a.op === "hold" ? { held: held({ event: "comment" }) } : { summary: a.summary ?? "" }) };
  await s.press("Comment"); await s.type("First"); await s.press("Comment"); await s.press("Undo");
  await s.type("First, longer"); await s.press("Close");
  undo.ok({ review: view(A, { summary: "First" }) }); await s.settle();
  await s.press("Comment"); assert.equal(s.field(), "First, longer");
  assert.equal(s.writes.filter(w => w.op === "summary").at(-1)?.summary, "First, longer");
});

test("leaving the session right after a verdict: the list is read again once the review went", async t => {
  const s = await open(t); await s.press("Approve");
  await s.leave(); const before = s.reads;
  s.worker.ask = key => view(key, { held: held({ state: "sent", left: 0 }) });
  await s.pass(8000);
  assert.ok(s.reads > before, "the PR leaves Needs your review without waiting for the list's next read");
  const asked = s.asked.length; await s.pass(60_000); assert.equal(s.asked.length, asked, "and nothing asks on");
});
test("after leaving, a worker that doesn't answer is asked a few times, never for good", async t => {
  const s = await open(t); await s.press("Approve"); await s.leave(); s.worker.ask = lost;
  for (let i = 0; i < 20; i++) await s.pass(60_000);
  const asked = s.asked.length; await s.pass(60_000); await s.pass(60_000);
  assert.equal(s.asked.length, asked);
});
test("a PR that left the list while the session is open says only what is known", async t => {
  const s = await open(t);
  await s.update([s.prs[1]!, { ...s.prs[0]!, draft: true }]);
  assert.match(s.texts(), /Now a draft/); assert.doesNotMatch(s.texts(), /someone else/);
});

test("a PR is marked read once it was on screen for a second; the one drawn ahead and one passed by are not", async t => {
  const s = await open(t);
  await s.pass(500); assert.deepEqual(s.seen, []);
  await s.press("Skip"); await s.pass(900); assert.deepEqual(s.seen, []);
  await s.pass(200); assert.deepEqual(s.seen, [B]);
});
