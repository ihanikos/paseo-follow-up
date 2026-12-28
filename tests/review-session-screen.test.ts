// The review session's screen against a worker that answers late, out of order or not at all
// (a-review-session-goes-one-by-one, invariant 1465; what the worker does: invariant 1442). Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { NOW, pr } from "./support/inbox-pr";
import { until } from "./support/until";
import { QueryClientProvider } from "@tanstack/react-query";
import { buildInbox, type InboxPr } from "../shared/pr-inbox";
import type { HeldView, ReviewView } from "../shared/pr-review";
import { prInboxRpc, prReviewActRpc, prReviewRpc } from "../shared/contracts";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const native = await import("./support/native/react-native.mjs" as string) as { Platform: { OS: string } };
const { ReviewSessionScreen } = await import("../client/review-session");
const { createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet");
const { forgetKept, readKept, writeKept } = await import("../client/kept");
/** What the page keeps of the words. */
const allMine = () => JSON.stringify(readKept("review-session-words", {}));
const toasts = await import("../client/toast-store");

const A = "example/app#41", B = "example/app#42";
type Act = { key: string; op: string; event?: HeldView["event"]; summary?: string; head?: string; hold?: string; listed?: string[] };
const view = (key: string, o: Partial<ReviewView> = {}): ReviewView => ({ key, summary: "", head: "", comments: [], onGithub: 0, undoById: true, ...o });
const held = (o: Partial<HeldView> = {}): HeldView => ({ id: "h1", state: "held", event: "approve", head: "sha41", at: NOW, left: 8000, ...o });
const comment = { id: "c1", body: "Is this still true?", found: true, at: NOW, quote: { exact: "a line", before: "", after: "" } } as unknown as ReviewView["comments"][number];
/** A promise the test ends itself. */
const later = <T,>() => { let ok!: (v: T) => void, no!: (e: Error) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; };

async function open(t: TestContext, o: { /** The same app, the session opened again. */ again?: boolean; /** A second view beside this one, in the same app. */ beside?: { client: ReturnType<typeof testQueryClient>; clock: { now: number } }; prs?: InboxPr[]; act?: (a: Act) => unknown; ask?: (key: string) => unknown; detail?: () => unknown;
  /** Over several computers: the page's router, as it is now. */ route?: () => { fleet: ReturnType<typeof createPrsFleet>; alone: string | undefined } } = {}) {
  if (!o.again && !o.beside) { forgetKept(); t.mock.timers.enable({ apis: ["setTimeout"] }); }
  const clock = o.beside?.clock ?? { now: o.again ? 900_000 : 10_000 }; if (o.again) t.mock.restoreAll(); if (!o.beside) t.mock.method(performance, "now", () => clock.now);
  const writes: Act[] = [], asked: string[] = [], seen: string[] = [], details: string[] = [], opened: string[] = [], seenAt: [string, number][] = []; let reads = 0;
  const worker = { act: o.act ?? (a => ({ review: view(a.key, a.op === "hold" ? { held: held({ id: a.hold, event: a.event }) } : {}) })), ask: o.ask ?? (key => view(key)) };
  host.rpc.reply = (name, input) => {
    if (name === "follow.pr-review-act") { writes.push(input); return worker.act(input); }
    if (name === "follow.pr-detail") { details.push(input.key); o.detail?.(); return { files: [], images: {}, links: {} }; }
    if (name === "follow.pr-review") { asked.push(input.key); return worker.ask(input.key); }
    throw new Error("not in this test");
  };
  const asks = { requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }], author: { login: "rin-q", name: "Rin Quill" } };
  const client = o.beside?.client ?? testQueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["follow-up", "prs"], {});
  const invalidate = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((f: any, x: any) => { if (f?.queryKey?.[1] === "prs" || String(f?.queryKey?.[1]).startsWith("pr-inbox")) reads++; return invalidate(f, x); }) as never;
  const tree = (prs: InboxPr[]) => {
    const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs });
    const rows = inbox.sections.find(s => s.id === "review")!.rows;
    return createElement(QueryClientProvider, { client }, createElement(PrsFleetRouter as never, o.route?.() ?? { fleet: null }, createElement(ReviewSessionScreen, { theme, compact: true, now: NOW, rows, stacks: inbox.stacks, all: inbox.rows, prs, logins: ["kai-dev"], onSeen: (k: string, at: number) => { seen.push(k); seenAt.push([k, at]); }, sort: "updated", onSort() {}, openLink() {}, onOpen(k: string) { opened.push(k); }, onExit() {}, pane: () => null })));
  };
  const prs = o.prs ?? [pr({ number: 41, ...asks, updatedAt: NOW - 1e6 }), pr({ number: 42, ...asks, updatedAt: NOW - 2e6 })];
  /** `first`, drawn; then everything it set going, until it rests. */
  const settle = async (first?: () => void) => {
    await act(async () => { first?.(); });
    await act(async () => { for (let i = 0; i < 12; i++) { t.mock.timers.tick(1); await new Promise(r => setImmediate(r)); } });
    await act(async () => { t.mock.timers.tick(1); });
  };
  let r!: Rendered;
  await settle(() => { r = create(tree(prs), { createNodeMock: () => ({ contains: () => true, checkVisibility: () => true, getClientRects: () => ({ length: 1 }), querySelector: () => null }) }); });
  let left = false; const leave = async () => { if (!left) { left = true; await act(() => r.unmount()); } };
  t.after(leave);
  const texts = () => { const out: string[] = []; const walk = (n: TestNode | string) => { if (typeof n === "string") out.push(n); else n.children.forEach(walk); }; walk(r.root); return out.join(" | "); };
  const buttons = (label: string) => r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label);
  return {
    client, clock, worker, writes, asked, seen, seenAt, details, opened, settle, leave, texts, get reads() { return reads; },
    /** Time passes: the page's clock and its timers. */
    pass: async (ms: number) => { clock.now += ms; await settle(() => t.mock.timers.tick(ms)); },
    /** `after`: how long since the last thing (a finger is 600 ms). */
    press: async (label: string, at: "first" | "last" = "last", after = 600) => { clock.now += after; const b = buttons(label).at(at === "last" ? -1 : 0); assert.ok(b, `a button "${label}" in: ${texts()}`); await settle(() => { if (!b.props.disabled) b.props.onPress({ stopPropagation() {} }); }); },
    link: async (words: string) => { const l = r.root.findAll(n => n.type === "Text" && n.props.accessibilityRole === "link" && n.children.includes(words))[0]; assert.ok(l, `a link "${words}" in: ${texts()}`); await settle(() => l.props.onPress()); },
    off: (label: string) => !!buttons(label).at(-1)?.props.disabled,
    field: () => r.root.findAll(n => n.type === "TextInput")[0]?.props.value as string | undefined,
    type: async (v: string) => { const f = r.root.findAll(n => n.type === "TextInput")[0]; assert.ok(f, `a field in: ${texts()}`); await settle(() => f.props.onChangeText(v)); },
    /** The open field's own way in: what was dictated lands a moment later. */ typing: () => r.root.findAll(n => n.type === "TextInput")[0]!.props.onChangeText as (v: string) => void,
    /** The page's copy of a PR's review, as its next read brings it. */
    fresh: async (key: string, v: ReviewView) => { await settle(() => client.setQueryData(["follow-up", "pr-review", key], v)); },
    toasts: () => toasts.toastsNow().map(x => x.message),
    update: async (next: InboxPr[]) => { await settle(() => r.update(tree(next))); },
    prs,
  };
}
const holds = (w: Act[]) => w.filter(x => x.op === "hold");
/** Random orders tried; others by hand: FROM and SEEDS. */
const FROM = Number(process.env.FROM ?? 0), SEEDS = Number(process.env.SEEDS ?? 30);
const lost = () => { throw new Error("The connection was lost."); };

test("Approve shows the comments that wait on the description before it sends them", async t => {
  for (const waiting of [{ comments: [comment] }, { onGithub: 2 }] as { comments?: ReviewView["comments"]; onGithub?: number }[]) {
    const s = await open(t, { ask: key => view(key, waiting) });
    await s.press("Approve");
    assert.equal(holds(s.writes).length, 0, "nothing is sent unseen");
    assert.notEqual(s.field(), undefined, "the box is open");
    assert.match(s.texts(), waiting.onGithub ? /With 2 comments you started on GitHub/ : /Goes out together.*“a line”.*Is this still true/);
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

/**
 * The worker as it is (server/held-reviews.ts, tests/held-reviews.test.ts): one hold a PR, a new one replaces it; an Undo
 * that names its hold takes back that one only, also before it arrives. `held`, `sum`, `log`: what it has and was told.
 */
function real() {
  const has: Record<string, HeldView> = {}, sum: Record<string, string> = {}, log: string[] = [], taken = new Set<string>(), went = new Set<string>();
  const v = (key: string) => view(key, { summary: sum[key] ?? "", ...(has[key] ? { held: has[key] } : {}) });
  const act = (a: Act) => {
    const w = has[a.key]; log.push([a.op, a.event, a.head, a.summary].filter(x => x !== undefined).join(" "));
    if (a.op === "hold" && !taken.has(a.hold!)) { if (w?.state === "sending") throw new Error("on its way"); sum[a.key] = a.summary ?? ""; has[a.key] = held({ id: a.hold, event: a.event, head: a.head }); }
    if (a.op === "summary") { if (w?.state === "held" || w?.state === "sending") throw new Error("about to go"); sum[a.key] = a.summary ?? ""; }
    if (a.op !== "undo") return { review: v(a.key) };
    const undone = w?.id === a.hold ? w!.state === "held" : !went.has(a.hold!);
    if (undone) { taken.add(a.hold!); if (w?.id === a.hold) delete has[a.key]; }
    return { review: v(a.key), undone };
  };
  return { has, sum, log, v, act, send: (key: string) => { const w = has[key]; if (w?.state !== "held") return; has[key] = { ...w, state: "sent", left: 0 }; went.add(w.id); sum[key] = ""; } };
}
type Real = ReturnType<typeof real>;
async function openReal(t: TestContext, o: { onAct?: (m: Real, a: Act) => unknown } = {}) {
  const m = real(); const s = await open(t, { ask: k => m.v(k), act: a => o.onAct ? o.onAct(m, a) : m.act(a) }); return { m, s };
}
const comments = (s: { press(l: string): Promise<void>; type(v: string): Promise<void> }, words: string, verdict = "Comment") => s.press(verdict).then(() => s.type(words)).then(() => s.press(verdict));

test("a verdict nobody answered isn't known: no second one can be given, and the worker is asked until it says", async t => {
  const { m, s } = await openReal(t);
  s.worker.act = a => { if (a.op === "hold") m.act(a); return lost(); }; await s.pass(0); s.worker.ask = lost;
  await comments(s, "One thing."); assert.equal(holds(s.writes).length, 1);
  await s.press("Back (K)");
  assert.match(s.texts(), /Not known yet/); assert.doesNotMatch(s.texts(), /Not sent/);
  for (const v of ["Approve", "Request changes", "Comment"]) assert.ok(s.off(v), `${v} waits`);
  const before = s.asked.length;
  await s.pass(60_000); await s.pass(60_000); await s.pass(60_000);
  assert.ok(s.asked.length >= before + 3, "asked again and again");
  assert.equal(s.writes.filter(w => w.op === "summary").length, 0, "words that may have gone are not saved as unsent");
  m.send(A); s.worker.ask = k => m.v(k); await s.pass(60_000);
  assert.match(s.texts(), /Commented/); assert.doesNotMatch(s.texts(), /Not known yet/);
  assert.equal(holds(s.writes).length, 1, "it went once");
  await s.press("Comment"); assert.equal(s.field(), "", "words that went are not the draft any more");
});
test("a verdict that never reached the worker is not sent once the worker said it never goes, its words kept", async t => {
  const { m, s } = await openReal(t); s.worker.ask = lost; s.worker.act = lost;
  await comments(s, "One thing."); const id = holds(s.writes)[0]!.hold!; await s.press("Back (K)"); assert.match(s.texts(), /Not known yet/);
  s.worker.ask = k => m.v(k); s.worker.act = m.act; await s.pass(60_000);
  assert.match(s.texts(), /Not sent: The connection was lost/); assert.ok(!s.off("Comment"));
  m.act({ key: A, op: "hold", event: "comment", summary: "One thing.", hold: id, head: "sha41" });
  assert.equal(m.has[A], undefined, "arriving after all, it is stopped: a second press can't send it twice");
  await s.press("Comment"); assert.equal(s.field(), "One thing.");
});
test("an older review of the same PR is never taken for this one, read before or not, and no word is lost", async t => {
  for (const known of [true, false]) {
    const { m, s } = await openReal(t); const old = held({ id: "old", state: "sent", event: "approve", left: 0 });
    if (known) { m.has[A] = old; await s.fresh(A, m.v(A)); } else s.worker.ask = lost;
    s.worker.act = lost; await comments(s, "One thing."); m.has[A] = old;
    s.worker.ask = k => m.v(k); s.worker.act = m.act; await s.pass(60_000); await s.press("Back (K)");
    assert.match(s.texts(), /Not sent: The connection was lost/); assert.doesNotMatch(s.texts(), /Approved/);
    await s.press("Comment"); assert.equal(s.field(), "One thing.");
    await s.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  }
});

test("Undo goes at once, though the hold isn't answered for longer than 8 seconds: the review never goes", async t => {
  const slow = later<unknown>(); const { m, s } = await openReal(t, { onAct: (m, a) => { const r = m.act(a); return a.op === "hold" ? slow.p.then(() => r) : r; } });
  await s.press("Approve"); await s.press("Undo");
  assert.equal(s.writes.at(-1)!.op, "undo"); assert.equal(s.writes.at(-1)!.hold, holds(s.writes)[0]!.hold, "it names its hold");
  assert.equal(m.has[A], undefined); assert.ok(!s.off("Approve"));
  await s.pass(9000); slow.ok(0); await s.settle();
  assert.equal(m.has[A], undefined); assert.doesNotMatch(s.texts(), /Approved|Approving/, "the hold's late answer changes nothing");
});
test("an Undo that overtakes its hold stops it when it arrives", async t => {
  const line = later<unknown>(); const { m, s } = await openReal(t, { onAct: (m, a) => a.op === "hold" ? line.p.then(() => m.act(a)) : m.act(a) });
  await s.press("Approve"); await s.press("Undo"); await s.leave();
  line.ok(0); await s.pass(1); assert.deepEqual(m.log.map(x => x.split(" ")[0]), ["undo", "hold"]); assert.equal(m.has[A], undefined);
});
test("while its Undo is on its way the PR says so and takes no verdict; then its words are back in the box", async t => {
  const undo = later<unknown>(); const { s } = await openReal(t, { onAct: (m, a) => a.op === "undo" ? undo.p.then(() => m.act(a)) : m.act(a) });
  await comments(s, "First"); await s.press("Undo");
  assert.match(s.texts(), /Taking it back/); for (const v of ["Approve", "Request changes", "Comment"]) assert.ok(s.off(v), v);
  assert.equal(s.field(), undefined);
  undo.ok(0); await s.settle();
  assert.doesNotMatch(s.texts(), /Taking it back/); assert.equal(s.field(), "First");
  await s.type("First, longer"); await s.press("Close"); await s.press("Comment"); assert.equal(s.field(), "First, longer");
});
test("Undo, then another verdict before the first hold answered: a late Undo never takes the second one back", async t => {
  const slow = later<unknown>(); let first = true;
  const { m, s } = await openReal(t, { onAct: (m, a) => { const r = m.act(a); if (a.op === "hold" && first) { first = false; return slow.p.then(() => r); } return r; } });
  await s.press("Approve"); await s.press("Undo"); await comments(s, "Please cap the wait.", "Request changes");
  slow.ok(0); await s.settle(); await s.pass(1000);
  assert.deepEqual([m.has[A]?.event, m.has[A]?.state], ["request_changes", "held"]); assert.equal(s.writes.filter(w => w.op === "undo").length, 1);
});
test("Undo takes back this window's review, never another window's that replaced it", async t => {
  const { m, s } = await openReal(t); await s.press("Approve");
  m.act({ key: A, op: "hold", event: "request_changes", summary: "Other window", head: "sha41", hold: "theirs" });
  await s.press("Undo");
  assert.equal(m.has[A]?.id, "theirs"); assert.match(s.texts(), /Changes requested/, "what waits there now is shown"); assert.ok(s.off("Approve"));
});
test("an Undo nobody answered says so and is sent again, until the worker says it never goes or that it went", async t => {
  for (const went of [false, true]) {
    const { m, s } = await openReal(t); await comments(s, "Kept?"); s.worker.act = lost; s.worker.ask = lost;
    await s.press("Undo"); assert.match(s.texts(), /Not known yet/); assert.ok(s.off("Approve"));
    if (went) m.send(A); s.worker.act = m.act; s.worker.ask = k => m.v(k); await s.pass(60_000);
    assert.doesNotMatch(s.texts(), /Not known yet/);
    if (went) assert.match(s.texts(), /Commented/); else { assert.equal(m.has[A], undefined); assert.equal(s.field(), "Kept?"); }
    await s.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  }
});
test("Undo too late says the review went out, and its words don't come back to be sent again", async t => {
  const { m, s } = await openReal(t); await comments(s, "First"); m.has[A] = { ...m.has[A]!, state: "sending", left: 0 };
  await s.press("Undo");
  assert.ok(s.toasts().some(x => /Too late to undo: your review on .*41 went out/.test(x)), s.toasts().join()); assert.equal(s.field(), undefined); assert.ok(s.off("Comment"));
  m.has[A] = { ...m.has[A]!, state: "sent" }; m.sum[A] = ""; await s.pass(60_000);
  await s.press("Comment"); assert.equal(s.field(), "");
});
test("Undo takes back the review pressed last, though an earlier one was answered after it", async t => {
  const slow = later<unknown>(); const { m, s } = await openReal(t, { onAct: (m, a) => { const r = m.act(a); return a.op === "hold" && a.key === A ? slow.p.then(() => r) : r; } });
  const B = s.prs[1]!; await s.press("Approve"); await s.press("Approve"); slow.ok(0); await s.settle();
  await s.press("Undo"); assert.deepEqual(Object.keys(m.has), [A], `#${B.number} was pressed last`);
});
test("Undo takes back the review pressed last, though an earlier one waits its turn past its 8 seconds", async t => {
  const { m, s } = await openReal(t); await s.press("Approve"); await s.pass(1000); await s.press("Approve"); await s.pass(7200);
  assert.equal(m.has[A]?.state, "held", "still waits for its turn"); await s.press("Undo", "last", 10); assert.deepEqual(Object.keys(m.has), [A]);
});
test("Undo pressed twice quickly takes back one review", async t => {
  const { m, s } = await openReal(t); await s.press("Approve"); await s.press("Approve"); await s.press("Undo"); await s.press("Undo", "last", 150);
  assert.deepEqual(Object.keys(m.has), [A]);
  await s.press("Undo"); assert.deepEqual(Object.keys(m.has), [], "a second one, meant");
});

const push = (s: { prs: InboxPr[] }) => [{ ...s.prs[0]!, headSha: "newhead41", pushedAt: NOW + 5, updatedAt: NOW + 5 }, s.prs[1]!];
test("pushed to while its verdict waited, then Undo: it says so and waits for a look", async t => {
  const { m, s } = await openReal(t); await comments(s, "Cap it.", "Request changes"); await s.update(push(s)); await s.press("Undo");
  assert.equal(s.field(), "Cap it."); assert.match(s.texts(), /New commits came in/); assert.ok(s.off("Request changes"));
  await s.press("New commits came in. Show them"); assert.ok(!s.off("Request changes"));
  await s.press("Request changes"); assert.equal(m.has[A]?.head, "newhead41"); assert.equal(m.sum[A], "Cap it.");
});
test("pushed to after it was skipped, then back: it says so and waits for a look; one never opened doesn't", async t => {
  const { s } = await openReal(t); await s.press("Skip"); await s.update(push(s)); await s.press("Back (K)");
  assert.match(s.texts(), /New commits came in/); assert.ok(s.off("Approve")); assert.equal(holds(s.writes).length, 0);
  await s.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  const { s: n } = await openReal(t); await n.update([n.prs[0]!, { ...n.prs[1]!, headSha: "newhead42", updatedAt: NOW + 5 }]); await n.press("Skip");
  assert.doesNotMatch(n.texts(), /New commits came in/); assert.ok(!n.off("Approve"));
});
test("a PR missing from one read of the list is to do again when it is back", async t => {
  const { s } = await openReal(t); await s.update([s.prs[1]!]); assert.ok(s.off("Approve")); await s.update(s.prs); assert.ok(!s.off("Approve"));
});

test("Approve on a commit already approved from here says so and sends nothing; with words it goes", async t => {
  const { m, s } = await openReal(t); await s.press("Approve"); m.send(A); await s.pass(8000); await s.press("Back (K)");
  await s.press("Approve");
  assert.equal(holds(s.writes).length, 1); assert.ok(s.toasts().includes("You already approved this commit"));
  await comments(s, "One more thing."); assert.equal(holds(s.writes).length, 2);
});
test("until GitHub was read for a PR, what waits there isn't known: the detail is read, then the review, and Approve opens the box", async t => {
  let read = false; const s = await open(t, { ask: key => view(key, read ? { onGithub: 1 } : { unread: true }) });
  await s.press("Approve"); assert.equal(holds(s.writes).length, 0); assert.match(s.texts(), /Not read yet if there are any/);
  assert.ok(s.details.includes(A)); read = true; await s.press("Close"); await s.press("Approve");
  assert.match(s.texts(), /With 1 comment/); assert.equal(holds(s.writes).length, 0);
});

test("words in an open box are saved a moment after typing stops, and the box keeps them", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("A long"); await s.pass(400); await s.type("A long thought");
  await s.pass(900); assert.deepEqual(m.log, [], "not on every letter"); await s.pass(200);
  assert.equal(m.sum[A], "A long thought"); assert.equal(s.field(), "A long thought");
});
test("words once saved never cover newer ones from another device", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Old words"); await s.press("Close"); await s.press("Skip");
  m.sum[A] = "Newer, longer words from the phone"; await s.fresh(A, m.v(A)); await s.press("Back (K)");
  await s.press("Comment"); assert.equal(s.field(), "Newer, longer words from the phone"); await s.press("Close"); await s.press("Next");
  assert.equal(m.sum[A], "Newer, longer words from the phone"); assert.equal(m.log.length, 1);
});

test("with its keys window open no key is a verdict; Shift+A opens nothing at the end or on a PR that takes no verdict", async t => {
  const g = globalThis as any, was = { os: native.Platform.OS, doc: g.document, add: g.addEventListener, off: g.removeEventListener }; let hear: ((e: any) => void) | null = null;
  native.Platform.OS = "web"; g.document = { body: {}, activeElement: null, visibilityState: "visible", querySelectorAll: () => [], querySelector: () => null };
  g.addEventListener = (type: string, f: any) => { if (type === "keydown") hear = f; }; g.removeEventListener = () => {};
  t.after(() => { native.Platform.OS = was.os; g.document = was.doc; g.addEventListener = was.add; g.removeEventListener = was.off; });
  const { s } = await openReal(t); const key = async (k: string, shiftKey = false) => { await s.pass(600); await s.settle(() => hear!({ key: k, shiftKey, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, preventDefault() {}, stopPropagation() {} })); };
  await key("s"); await key("a"); await key("r"); assert.equal(s.writes.length, 0); assert.equal(s.field(), undefined);
  await key("s"); await key("a"); assert.equal(holds(s.writes).length, 1, "closed: the keys are back");
  await key("k"); await key("A", true); assert.equal(s.field(), undefined, "one on its way");
  await key("j"); await key("a"); assert.equal(holds(s.writes).length, 2); await key("A", true); assert.equal(s.field(), undefined, "the end");
  await s.leave();
});

/** An open box on a line of code of `key`, which the page drew earlier and doesn't now (scrolled away, its file folded). */
const penOn = (key: string, words: string) => { writeKept(`pr-review:${key}:line-box`, { line: { path: "a.ts", side: "new", line: 3, code: ["x"], head: "sha41" } }, null as never); writeKept(`pr-review:${key}:line:a.ts|new|3|sha41`, { words, code: null }, null as never); };
test("a-typed-letter-is-never-a-verdict: also beside a box, a reply or an edit on the code that isn't drawn now", async t => {
  const g = globalThis as any, was = { os: native.Platform.OS, doc: g.document, add: g.addEventListener, off: g.removeEventListener }; let hear: ((e: any) => void) | null = null;
  native.Platform.OS = "web"; g.document = { body: {}, activeElement: null, visibilityState: "visible", querySelectorAll: () => [], querySelector: () => null };
  g.addEventListener = (type: string, f: any) => { if (type === "keydown") hear = f; }; g.removeEventListener = () => {};
  t.after(() => { native.Platform.OS = was.os; g.document = was.doc; g.addEventListener = was.add; g.removeEventListener = was.off; });
  const reply = { id: "c2", body: "Yes.", found: true, at: NOW, by: "you", reply: "T1" } as unknown as ReviewView["comments"][number];
  const { s } = await openReal(t); const key = async (k: string) => { await s.pass(600); await s.settle(() => hear!({ key: k, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, preventDefault() {}, stopPropagation() {} })); };
  const keys = async (what: string) => { for (const k of ["a", "c", "r", "j", "z", "s"]) await key(k); assert.equal(s.writes.length, 0, what); assert.equal(s.field(), undefined, what); assert.match(s.texts(), /1 of 2/, what); };
  penOn(A, "half a tho"); await keys("a box"); forgetKept("pr-review:");
  writeKept(`prs:${A}:T1:line-replying`, true, false); await keys("a reply"); forgetKept("prs:");
  await s.fresh(A, view(A, { comments: [reply] })); writeKept("pr-review:editing:c2", true, false); await keys("an edited reply"); forgetKept("pr-review:"); await s.fresh(A, view(A));
  writeKept(`pr-review:${A}:line-box`, { id: "gone", line: { path: "a.ts", side: "new", line: 3, code: [], head: "sha41" } }, null as never); await key("a"); assert.equal(holds(s.writes).length, 1, "a comment that went since holds no key");
  await s.leave();
});
test("a verdict never leaves words in an open box behind unasked: the first press goes to them and says so, the next one sends", async t => {
  const { s } = await openReal(t); penOn(A, "half a thought");
  await s.press("Approve"); assert.equal(s.writes.length, 0); assert.ok(s.toasts().some(x => /isn't added yet/.test(x as string)));
  penOn(A, "half a thought, and more"); await s.press("Approve"); assert.equal(s.writes.length, 0, "written on since: asked again");
  await s.press("Approve"); assert.equal(holds(s.writes).length, 1); assert.deepEqual(holds(s.writes)[0]!.listed, []);
  assert.equal((readKept(`pr-review:${A}:line:a.ts|new|3|sha41`, null) as any).words, "half a thought, and more", "and they stay here"); await s.leave();
});
test("a verdict names the comments its box showed, also while what waits on GitHub isn't known", async t => {
  const s = await open(t, { ask: key => view(key, { comments: [comment], unread: true }) }); await s.press("Approve"); assert.equal(holds(s.writes).length, 0); assert.match(s.texts(), /Goes out together.*Is this still true/);
  await s.press("Approve"); assert.deepEqual(holds(s.writes).map(x => x.listed), [["c1"]]); await s.leave();
});

/** An older Follow-up on the PR's computer. 2.11.0 knows no hold; the first beta with one takes no id, so its Undo takes back whatever waits. */
const olderWorker = (kind: "no hold" | "hold without ids") => { const m = real(); const strip = (v: ReviewView): ReviewView => { const { undoById: _, ...rest } = v; return rest; };
  return { m, ask: (k: string) => strip(m.v(k)), act: (a: Act) => { if (kind === "no hold" && (a.op === "hold" || a.op === "undo")) throw new Error("Invalid enum value."); return { review: strip(m.act({ ...a, hold: "theirs" } as Act).review) }; } }; };
for (const kind of ["no hold", "hold without ids"] as const) test(`a PR handled by a computer with an older Follow-up (${kind}) is read here and reviewed on its own page`, async t => {
  const o = olderWorker(kind); const s = await open(t, { ask: o.ask, act: o.act });
  assert.match(s.texts(), /is an older version/); for (const v of ["Approve", "Request changes", "Comment"]) { assert.ok(s.off(v), v); await s.press(v); }
  assert.equal(s.field(), undefined, "no box"); await s.pass(600_000); assert.deepEqual(s.writes, []); assert.doesNotMatch(s.texts(), /Not known yet/);
  await s.link("Open its own page"); assert.deepEqual(s.opened, [A]);
  await s.press("Skip"); assert.match(s.texts(), /2 of 2/, "going on works");
});
test("a review another window holds there offers no Undo here: that Follow-up would take back whatever waits", async t => {
  const o = olderWorker("hold without ids"); o.m.act({ key: A, op: "hold", event: "approve", head: "sha41", hold: "theirs" } as Act);
  const s = await open(t, { ask: o.ask, act: o.act }); assert.doesNotMatch(s.texts(), /Undo/); assert.match(s.texts(), /Approved/);
});
test("until the first read is back it isn't an older one, and nothing is sent; words typed meanwhile are kept", async t => {
  const slow = later<void>(); const o = olderWorker("no hold"); const s = await open(t, { ask: k => slow.p.then(() => o.ask(k)), act: o.act });
  assert.doesNotMatch(s.texts(), /older version/); await s.press("Comment"); await s.type("One thing."); await s.press("Comment"); assert.equal(holds(s.writes).length, 0);
  slow.ok(); await s.settle(); await s.settle(); assert.match(s.texts(), /older version/); assert.equal(s.field(), undefined); assert.equal(o.m.sum[A], "One thing.", "on its own page");
});

test("words once saved follow the worker: newer ones from another window are shown, and closing writes nothing", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Old words"); await s.pass(1500); assert.equal(m.sum[A], "Old words");
  m.sum[A] = "Newer words from the phone"; const n = s.writes.length;
  await s.press("Close"); assert.equal(m.sum[A], "Newer words from the phone", "not read here yet"); assert.equal(s.writes.length, n);
  await s.press("Comment"); await s.type("Old words, more"); await s.pass(1500); m.sum[A] = "Newer still"; const then = s.writes.length;
  await s.fresh(A, m.v(A)); assert.equal(s.field(), "Newer still", "read while the box is open"); await s.press("Close");
  assert.equal(m.sum[A], "Newer still"); assert.equal(s.writes.length, then);
});
test("a save that fails says so by the box and is tried again until it is through", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Old words"); s.worker.act = lost; await s.pass(1500);
  assert.match(s.texts(), /Not saved yet/); const n = s.writes.length; await s.pass(60_000); assert.ok(s.writes.length > n, "again"); assert.match(s.texts(), /Not saved yet/);
  s.worker.act = m.act; await s.pass(60_000); assert.equal(m.sum[A], "Old words"); assert.doesNotMatch(s.texts(), /Not saved yet/); assert.equal(s.field(), "Old words");
});
test("a save that fails as the box closes is tried again too, also after leaving", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Old words"); s.worker.act = lost; await s.press("Close"); await s.leave();
  s.worker.act = m.act; await s.pass(60_000); assert.equal(m.sum[A], "Old words");
});
for (const [what, theirs, shown] of [["others there by now stay", "Newer words from its own page", "Newer words from its own page"], ["none there: they are back", "", "First"], ["what was there before them: they are back", "Fir", "First"]] as const) test(`an Undo nobody answered, then its answer; ${what}`, async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Fir"); await s.pass(1500); await s.type("First");
  s.worker.act = lost; s.worker.ask = lost; await s.press("Comment"); await s.press("Back (K)");
  m.sum[A] = theirs; s.worker.act = m.act; s.worker.ask = k => m.v(k); await s.pass(60_000); await s.pass(60_000);
  await s.press("Comment"); assert.equal(s.field(), shown); await s.pass(1500); await s.press("Close"); assert.equal(m.sum[A], shown);
});
test("left while the answer to a verdict was lost, and it went: back in, its words aren't unsent ones", async t => {
  const { m, s } = await openReal(t, { onAct: (m, a) => { m.act(a); return new Promise(() => undefined); } });
  await comments(s, "One thing."); await s.leave(); m.send(A);
  const n = await open(t, { again: true, ask: k => m.v(k), act: m.act }); await n.settle(); await n.press("Back (K)"); assert.match(n.texts(), /Commented/);
  await n.press("Comment"); assert.equal(n.field(), ""); await n.press("Close"); assert.equal(m.sum[A], "");
});
test("a line deleted while its slow save was on its way stays deleted", async t => {
  const slow = later<void>(); let first = true;
  const { m, s } = await openReal(t, { onAct: (m, a) => { if (!first) return m.act(a); first = false; return slow.p.then(() => m.act(a)); } });
  await s.press("Comment"); await s.type("A wrong line"); await s.pass(1500); await s.type(""); await s.press("Close");
  slow.ok(); await s.settle(); await s.settle(); assert.equal(m.sum[A], ""); await s.press("Comment"); assert.equal(s.field(), "");
});
/** The worker, or the way to it: "ok"; "lost", nothing arrives; "unanswered", it arrives and its answer is lost; "slow", its answer waits; "late", it arrives late. */
type Net = "ok" | "lost" | "unanswered" | "slow" | "late";
function onNet(m: Real) {
  const n = { net: "ok" as Net, waits: [] as (() => void)[], ok: () => { n.net = "ok"; n.waits.splice(0).forEach(f => f()); }, act: (a: Act) => by(() => m.act(a), true), ask: (k: string) => by(() => m.v(k), false) };
  const by = (run: () => unknown, write: boolean): unknown => {
    if (n.net === "lost" || n.net === "unanswered" && !write) return lost();
    if (n.net === "late") return new Promise((ok, no) => n.waits.push(() => { try { ok(run()); } catch (e) { no(e); } }));
    const r = run(); return n.net === "unanswered" ? lost() : n.net === "slow" ? new Promise(ok => n.waits.push(() => ok(r))) : r;
  };
  return n;
}
const minutes = async (s: { pass(ms: number): Promise<void> }, n: number) => { for (let i = 0; i < n; i++) await s.pass(60_000); };
test("the connection drops while typing, one save arrived unanswered, one didn't, then the verdict: the newest words are back", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One."); w.net = "unanswered"; await s.pass(1500);
  w.net = "lost"; await s.type("One. Two."); await s.pass(1600); await s.type("One. Two. Three."); await s.press("Comment");
  w.ok(); await minutes(s, 8); await s.press("Back (K)"); await s.press("Comment"); assert.equal(s.field(), "One. Two. Three."); await s.press("Close"); assert.equal(m.sum[A], "One. Two. Three.");
});
test("words saved in part, the verdict offline, left for minutes: back in, the newest words are there", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One."); await s.pass(1500); assert.equal(m.sum[A], "One.");
  w.net = "lost"; await s.type("One. Two."); await s.press("Comment"); await s.leave(); await minutes(s, 7); w.ok();
  const n = await open(t, { again: true, ...w }); await minutes(n, 2); if (/2 of 2/.test(n.texts())) await n.press("Back (K)");
  await n.press("Comment"); assert.equal(n.field(), "One. Two."); await n.press("Close"); assert.equal(m.sum[A], "One. Two.");
});
test("a view rebuilt while a save fails: the old one never puts its older words back, nor sends them", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One."); w.net = "lost"; await s.pass(1500); await s.leave();
  const n = await open(t, { again: true, ...w }); await n.press("Comment"); await n.type("One. Two."); w.ok(); for (let i = 0; i < 3; i++) await n.pass(1500);
  assert.equal(n.field(), "One. Two."); assert.equal(m.sum[A], "One. Two."); await n.press("Comment"); assert.equal(m.has[A]?.state, "held"); assert.equal(m.sum[A], "One. Two.");
});
test("a view rebuilt during a slow save: words typed since for another PR stay", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One."); w.net = "slow"; await s.pass(1100); await s.leave();
  const n = await open(t, { again: true, ...w }); await n.press("Skip"); await n.press("Comment"); await n.type("For the second."); w.ok(); await n.settle(); assert.equal(n.field(), "For the second.");
  await n.pass(1500); await n.press("Close"); await minutes(n, 2); assert.deepEqual(m.sum, { [A]: "One.", [B]: "For the second." });
});
for (const unread of [false, true]) test(`a PR whose ${unread ? "read from GitHub" : "first read"} fails says so in the box and is read again while it is open; then its verdict goes`, async t => {
  const m = real(); let bad = true; const s = await open(t, { act: m.act, ask: k => { if (!unread && bad) return lost(); return { ...m.v(k), ...(unread && bad ? { unread: true } : {}) }; }, detail: () => unread && bad ? lost() : null });
  await s.press("Approve"); assert.match(s.texts(), /couldn't be read/); if (!unread) { assert.ok(s.off("Approve") || !holds(s.writes).length); await s.press("Approve"); assert.equal(holds(s.writes).length, 0); }
  await minutes(s, 1); assert.match(s.texts(), /couldn't be read/, "still"); bad = false; await minutes(s, 1); assert.doesNotMatch(s.texts(), /couldn't be read|Not read yet/);
  await s.press("Approve"); assert.equal(holds(s.writes).length, 1);
});
test("after a first read that failed, a press reads again", async t => {
  const m = real(); let bad = true; const s = await open(t, { act: m.act, ask: k => bad ? lost() : m.v(k) }); await s.press("Approve"); bad = false; await s.press("Approve");
  assert.doesNotMatch(s.texts(), /couldn't be read/); await s.press("Approve"); assert.equal(holds(s.writes).length, 1);
});
test("words typed before the first read is back never replace the ones that were there: both are kept", async t => {
  for (const leaves of [false, true]) { const m = real(); m.sum[A] = "From the phone."; let bad = true; const s = await open(t, { act: m.act, ask: k => bad ? lost() : m.v(k) });
    await s.press("Comment"); await s.type("From here."); await s.pass(1500); if (leaves) { await s.press("Close"); await s.press("Skip"); } bad = false; await minutes(s, 2);
    assert.equal(m.sum[A], "From the phone.\n\nFrom here."); await s.leave(); t.mock.timers.reset(); t.mock.restoreAll(); }
});
test("a space typed while a save is on its way stays", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("Hello"); w.net = "slow"; await s.pass(1100); await s.type("Hello "); w.ok(); await s.settle(); assert.equal(s.field(), "Hello ");
});

test("a slow first read answers after a save with what was there before it: the box keeps the newer words", async t => {
  const m = real(), slow = later<void>(); let n = 0; const s = await open(t, { act: m.act, ask: async k => { const v = m.v(k); if (k === A && !n++) await slow.p; return v; } });
  await s.press("Comment"); await s.type("One."); await s.pass(1500); assert.equal(m.sum[A], "One."); slow.ok(); await s.settle(); await s.settle(); assert.equal(s.field(), "One.");
  await s.type("One. Two."); await s.pass(1500); assert.equal(m.sum[A], "One. Two.");
});
test("unsaved words here while another window's verdict is slow to go: once it went the PR takes a verdict again, and the words are saved", async t => {
  const { m, s } = await openReal(t); await s.press("Comment"); await s.type("Unsaved."); s.worker.act = lost; await s.press("Close");
  m.act({ key: A, op: "hold", event: "approve", head: "sha41", summary: "", hold: "other" }); s.worker.act = m.act; await s.fresh(A, m.v(A)); m.has[A] = { ...m.has[A]!, state: "sending", left: 0 };
  const n = m.log.length; for (let i = 0; i < 6; i++) await s.pass(4000); assert.equal(m.log.length, n, "nothing is written while it goes"); assert.ok(s.off("Approve"));
  m.has[A] = { ...m.has[A]!, state: "sent" }; m.sum[A] = ""; await minutes(s, 3); assert.ok(!s.off("Approve"), s.texts()); assert.equal(m.sum[A], "Unsaved."); assert.doesNotMatch(s.texts(), /Not saved yet/);
});
for (const state of ["held", "sending"] as const) test(`words typed before the first read, another window's review there is ${state}: its words go once, and are not joined to these`, async t => {
  const m = real(), slow = later<void>(); m.act({ key: A, op: "hold", event: "comment", head: "sha41", summary: "Said already.", hold: "other" }); m.has[A] = { ...m.has[A]!, state, left: state === "held" ? 8000 : 0 };
  const s = await open(t, { act: m.act, ask: k => slow.p.then(() => m.v(k)) }); await s.press("Comment"); await s.type("One more."); slow.ok(); await s.settle(); await s.settle(); await s.pass(4000);
  assert.doesNotMatch(allMine(), /Said already/); assert.equal(s.field(), "One more.", "the box stays open under the typing"); m.has[A] = { ...m.has[A]!, state: "sent", left: 0 }; m.sum[A] = ""; await minutes(s, 8); assert.equal(m.sum[A], "One more.");
});
test("the same words typed again before the first read are not doubled", async t => {
  const m = real(); m.sum[A] = "One thing."; let bad = true; const s = await open(t, { act: m.act, ask: k => bad ? lost() : m.v(k) });
  await s.press("Comment"); await s.type("One thing."); bad = false; await minutes(s, 3); assert.equal(s.field(), "One thing."); assert.equal(m.sum[A], "One thing.");
});
test("two views at once: the older one, used, saves, undoes and sends; the newer one closed, it goes on", async t => {
  const m = real(), s = await open(t, { ask: k => m.v(k), act: m.act }); const two = () => open(t, { beside: s, ask: k => m.v(k), act: m.act });
  const n = await two(); await s.press("Comment"); await s.type("One thing."); await s.pass(1500); assert.equal(m.sum[A], "One thing."); await s.type(""); await s.press("Close"); await s.pass(0); assert.equal(m.sum[A], "");
  await s.press("Approve"); await s.press("Undo"); await s.pass(3000); assert.doesNotMatch(s.texts(), /Taking it back/); assert.equal(m.has[A], undefined); await n.leave();
  await s.press("Approve"); const o = await two(); await s.pass(1000); m.send(A); await s.pass(10_000); await o.leave(); await minutes(s, 2); await s.press("Back (K)"); assert.match(s.texts(), /Approved/);
});
test("a read of the review that works later, by itself, ends the line that it failed", async t => {
  const m = real(); let bad = true; const s = await open(t, { act: m.act, ask: k => bad ? lost() : m.v(k) }); await s.press("Comment"); assert.match(s.texts(), /couldn't be read/);
  bad = false; await s.settle(() => { void s.client.refetchQueries({ queryKey: ["follow-up", "pr-review", A] }); }); assert.doesNotMatch(s.texts(), /couldn't be read/);
});

for (const net of ["slow", "lost"] as const) test(`left before a verdict was answered, back in and past its PR before the first ask is answered (${net}): its words go once and the PR is free again`, async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One thing."); w.net = "slow"; await s.press("Comment"); await s.leave(); w.waits.length = 0; w.net = net;
  const n = await open(t, { beside: s, ...w }); if (/2 of 2/.test(n.texts())) await n.press("Back (K)"); await n.press("Next"); await n.press("Back (K)"); await n.pass(1200); await n.press("Next"); assert.equal(m.log.length, 1, "nothing is saved while it is on its way");
  w.ok(); await n.settle(); await n.pass(3000); m.send(A); await minutes(n, 3); if (/2 of 2/.test(n.texts())) await n.press("Back (K)"); assert.ok(!n.off("Comment"), n.texts()); assert.match(n.texts(), /Commented/); assert.equal(m.sum[A], "");
});
test("two views at once: one's verdict is on its way, so the other saves nothing and gives none; what is typed there meanwhile is saved alone once it went", async t => {
  const m = real(), w = onNet(m), s = await open(t, w), n = await open(t, { beside: s, ...w }); await s.press("Comment"); await n.press("Comment"); await s.type("One thing."); const late = n.typing(); w.net = "slow"; await s.press("Comment");
  assert.ok(n.off("Comment") && n.off("Approve")); assert.equal(n.field(), undefined, "its box closes too"); await n.settle(() => late("One thing. And one more.")); await n.pass(1500); assert.equal(m.log.length, 1); w.ok(); await n.settle(); await n.pass(1500); assert.equal(m.log.length, 1); m.send(A);
  await minutes(n, 3); assert.equal(m.sum[A], "And one more."); assert.ok(!n.off("Approve"), n.texts()); await n.leave(); await minutes(s, 1); if (/2 of 2/.test(s.texts())) await s.press("Back (K)"); assert.ok(!s.off("Approve"), s.texts());
});
test("a save overtaken by its verdict arrives after the review went: its words aren't unsent ones, and what was typed since stays", async t => {
  for (const more of ["", "And one more."]) { const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One thing."); w.net = "late"; await s.pass(1500); w.net = "ok"; const late = s.typing(); await s.press("Comment");
    if (more) await s.settle(() => late(`One thing. ${more}`)); m.send(A); await minutes(s, 2); w.ok(); await s.settle(); await minutes(s, 1); assert.equal(m.sum[A], more); await s.leave(); t.mock.timers.reset(); t.mock.restoreAll(); }
});
for (const [what, left] of [["it never arrived", true], ["the worker has forgotten it", false]] as const) test(`a verdict the worker doesn't know (${what}): its PR is free again after one good answer, with its words, and it never goes later`, async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type("One thing."); if (left) w.net = "lost"; await s.press("Comment"); await s.leave(); const id = holds(s.writes)[0]!.hold;
  delete m.has[A]; m.sum[A] = ""; w.ok(); const n = await open(t, { again: true, ...w }); await n.pass(3000); if (/2 of 2/.test(n.texts())) await n.press("Back (K)"); assert.ok(!n.off("Comment"), n.texts());
  assert.match(n.texts(), left ? /Not sent: The connection was lost\./ : /Not sent: It never arrived, or was taken back on another device\./, `said, not only back to do: ${n.texts()}`);
  if (left) { await n.press("Comment"); assert.equal(n.field(), "One thing."); await n.press("Close"); assert.equal(m.sum[A], "One thing."); }
  m.act({ key: A, op: "hold", event: "comment", head: "sha41", summary: "One thing.", hold: id }); assert.equal(m.has[A], undefined, "arriving late, it is taken back already");
});

/**
 * Two computers through the page's own router: `harbor` has the Assistant, `kiln` the workspace that tracks #41, so #41's
 * review lives there. `hear(false)`: kiln misses a read of the list, and #41 counts as harbor's until the next one.
 * `join(false)`: kiln is offline, so the page is over harbor alone.
 */
function twoComputers() {
  const at = { harbor: real(), kiln: real() }, net = { harbor: onNet(at.harbor), kiln: onNet(at.kiln) }; let heard = true, on = true; const calls: string[] = [];
  const list = (h: string) => ({ prs: [{ ...pr({ number: 41 }), ...(h === "kiln" ? { workspace: "ws-k" } : {}) }, pr({ number: 42 })], logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: h });
  const copy = (h: "harbor" | "kiln") => ({ hostId: h, rpc: (async (c: unknown, i: Act) => {
    if (h === "kiln" && !on) return lost(); if (c === prInboxRpc) return h === "kiln" && !heard ? lost() : list(h);
    if (c === prReviewRpc) { calls.push(`${h} ask`); return net[h].ask(i.key); } if (c === prReviewActRpc) { calls.push(`${h} ${i.op}`); return net[h].act(i); } return { files: [], images: {}, links: {} };
  }) as never });
  const fleet = createPrsFleet([copy("harbor"), copy("kiln")], () => "harbor")!, o = { act: net.harbor.act, ask: net.harbor.ask, route: () => ({ fleet: on ? fleet : null, alone: "harbor" }) };
  return { ...at, net, calls, o, hear: async (yes: boolean) => { heard = yes; await fleet.read({}); }, join: async (yes: boolean, s: { update(p: InboxPr[]): Promise<void>; prs: InboxPr[] }) => { on = yes; await s.update(s.prs); } };
}
for (const how of ["one list read missed", "the connection drops with the verdict", "that computer goes offline"] as const) for (const undo of [false, true]) test(`a verdict is asked about, and taken back, only on the computer it was given to (${how}${undo ? ", Undo" : ""})`, async t => {
  const x = twoComputers(); await x.hear(true); const s = await open(t, x.o); await s.press("Comment"); await s.type("One thing.");
  if (how.startsWith("the")) x.net.kiln.net = "unanswered"; await s.press("Comment"); await x.hear(false); if (how.startsWith("that")) await x.join(false, s); if (how.startsWith("the")) x.net.kiln.net = "lost";
  if (undo && !how.startsWith("the")) await s.press("Undo"); else if (undo) x.kiln.act({ key: A, op: "undo", hold: x.kiln.has[A]!.id }); await s.pass(9000); if (x.kiln.has[A]) x.kiln.send(A);
  if (/2 of 2/.test(s.texts())) await s.press("Back (K)"); if (how !== "one list read missed") assert.ok(s.off("Comment"), `not known yet: ${s.texts()}`);
  x.net.kiln.ok(); await x.hear(true); await x.join(true, s); await minutes(s, 2); assert.deepEqual(x.calls.filter(c => /harbor (undo|hold|summary)/.test(c)), []); assert.equal(x.harbor.log.length, 0);
  if (/2 of 2/.test(s.texts())) await s.press("Back (K)"); const went = x.kiln.has[A]?.state === "sent"; assert.equal(/Commented/.test(s.texts()), went, s.texts()); assert.ok(!s.off("Comment"), s.texts());
  if (!went) { if (s.field() === undefined) await s.press("Comment"); assert.equal(s.field(), "One thing."); }
});
test("words go to the computer that has the review, also while the list was read without it; a verdict that can't reach it isn't sent, and says why", async t => {
  const x = twoComputers(); x.kiln.sum[A] = "w0."; await x.hear(true); const s = await open(t, x.o); await s.press("Comment"); await x.hear(false); await s.type("w0. w1."); await s.pass(1500); assert.equal(x.kiln.sum[A], "w0. w1."); assert.equal(x.harbor.log.length, 0);
  await x.join(false, s); await s.type("w0. w1. w2."); await s.pass(1500); assert.match(s.texts(), /Not saved yet/); await s.press("Comment"); await s.settle(); if (/2 of 2/.test(s.texts())) await s.press("Back (K)");
  assert.match(s.texts(), /Not sent: The computer this review is on isn't connected\./); assert.ok(!s.off("Comment")); await x.join(true, s); await minutes(s, 2);
  assert.equal(x.kiln.sum[A], "w0. w1. w2."); assert.equal(x.harbor.log.length, 0); await s.press("Comment"); assert.equal(s.field(), "w0. w1. w2."); await s.press("Comment"); assert.equal(x.kiln.has[A]?.state, "held");
});
test("the PR's own page takes a held review back on its computer too, or says that one isn't connected", async t => {
  const { useReview } = await import("../client/pr-review"), x = twoComputers(); await x.hear(true); x.kiln.act({ key: A, op: "hold", event: "approve", head: "sha41", hold: "h7" });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); let page!: ReturnType<typeof useReview>;
  const Page = () => { page = useReview({ key: A, repo: "example/app", headSha: "sha41" }); return null; }, tree = () => createElement(QueryClientProvider, { client }, createElement(PrsFleetRouter as never, x.o.route(), createElement(Page, null)));
  const rest = (there: boolean) => until(async () => { await act(async () => { await new Promise(r => setImmediate(r)); }); return (page.review?.held?.state === "held") === there; }, "the page's own read"); let r!: Rendered; await act(async () => { r = create(tree(), { createNodeMock: () => ({}) }); }); t.after(() => act(() => r.unmount())); await rest(true);
  await x.join(false, { prs: [], update: async () => { await act(async () => r.update(tree())); } }); await assert.rejects(page.act({ op: "undo" }), /isn't connected/); assert.equal(x.kiln.has[A]?.state, "held");
  await x.join(true, { prs: [], update: async () => { await act(async () => r.update(tree())); } }); await x.hear(false); await act(async () => { await page.act({ op: "undo", hold: "h7" }); }); await rest(false); assert.equal(x.kiln.has[A], undefined); assert.equal(x.harbor.log.length, 0);
});
/**
 * The PR sheet of a workspace and a PR link's preview use the page's cached review but are drawn outside its router
 * (`route` null). `own`: the computer this copy of Follow-up is on; `copies`: every copy the app runs, as each registers.
 */
async function outside(t: TestContext, o: { own: string | null; copies: Record<string, unknown> }) {
  const { useReview, reviewKey } = await import("../client/pr-review"), { registerSettingsCopy } = await import("../client/settings-host"), { noteLastKnownHost, notedHost } = await import("../client/last-known");
  noteLastKnownHost(o.own); assert.equal(notedHost(), o.own, "a name once known stays: tests without one come first");
  for (const [h, rpc] of Object.entries(o.copies)) t.after(registerSettingsCopy({ workspaceIds: () => [], subscribe: () => () => undefined, knownHost: () => h, open: () => undefined, rpc: rpc as never }).remove);
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), rest = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setImmediate(r)); }); };
  const view = async (route: object | null) => {
    let page!: ReturnType<typeof useReview>, r!: Rendered; const Page = () => { page = useReview({ key: A, repo: "example/app", headSha: "sha41" }); return null; };
    await act(async () => { r = create(createElement(QueryClientProvider, { client }, route ? createElement(PrsFleetRouter as never, route, createElement(Page, null)) : createElement(Page, null)), { createNodeMock: () => ({}) }); }); t.after(() => act(() => r.unmount())); await rest();
    return { get review() { return page.review; }, get failed() { return page.failed; }, shows: (state: string | undefined) => until(async () => { await rest(); return page.review?.held?.state === state; }, `the view shows ${state}`), act: async (a: Omit<Act, "key">) => { let why = "ok"; await act(async () => { await page.act(a as never).catch((e: Error) => { why = e.message; }); }); await rest(); return why; } };
  };
  return { client, view, cached: () => client.getQueryData<ReviewView & { host?: string }>(reviewKey(A)), again: async () => { await act(async () => { await client.refetchQueries({ queryKey: reviewKey(A) }); }); await rest(); } };
}
const held7: Act = { key: A, op: "hold", event: "approve", head: "sha41", hold: "h7" };
test("one computer whose name is unknown for a moment: the words and the verdict still go", async t => {
  const m = real(); let alone: string | undefined = "harbor"; const s = await open(t, { act: m.act, ask: k => m.v(k), route: () => ({ fleet: null, alone }) }); await s.press("Comment"); await s.type("One thing.");
  alone = undefined; await s.update(s.prs); await s.pass(1500); assert.equal(m.sum[A], "One thing."); await s.press("Comment"); await s.settle(); assert.equal(m.has[A]?.state, "held");
});
for (const own of [null, "harbor"]) {
  for (const state of ["held", "sending"] as const) test(`one computer${own ? "" : " whose name isn't known yet"}: a review the page saw ${state} is asked about and changed from the PR sheet as before`, async t => {
    const m = real(); host.rpc.reply = (n: string, i: Act) => n === "follow.pr-review-act" ? m.act(i) : m.v(i.key); const x = await outside(t, { own, copies: { harbor: null } });
    m.act(held7); m.has[A] = { ...m.has[A]!, state }; await (await x.view({ fleet: null, alone: "harbor" })).shows(state);
    const sheet = await x.view(null), saves = async () => { assert.equal(await sheet.act({ op: "summary", summary: "More." }), "ok"); assert.equal(m.sum[A], "More."); }; await x.again(); assert.equal(sheet.failed, false); assert.equal(x.cached()?.host, "harbor");
    if (state === "held") { assert.equal(await sheet.act({ op: "undo", hold: "h7" }), "ok"); await sheet.shows(undefined); return saves(); }
    m.has[A] = { ...m.has[A]!, state: "sent", left: 0 }; await x.again(); await sheet.shows("sent"); assert.equal(sheet.failed, false); await saves();
  });
  test(`the PR sheet refuses what is for a computer it can't reach, and keeps what it knew${own ? "" : " (its own not known yet)"}`, async t => {
    const c = twoComputers(); await c.hear(true); host.rpc.reply = (_n: string, i: Act) => { c.calls.push("harbor"); return i.op ? c.harbor.act(i) : c.harbor.v(i.key); }; const x = await outside(t, { own, copies: { harbor: null, linden: null } });
    c.kiln.act(held7); await (await x.view(c.o.route())).shows("held"); const sheet = await x.view(null); c.calls.length = 0;
    for (const a of [{ op: "summary", summary: "More." }, { op: "submit", event: "approve" }, { op: "undo", hold: "h7" }]) assert.match(await sheet.act(a as Act), /isn't connected/);
    assert.deepEqual(c.calls, []); assert.equal(x.cached()?.host, "kiln"); assert.equal(x.cached()?.held?.state, "held"); assert.equal(c.harbor.log.length, 0);
  });
}
test("one copy is left and it isn't the one the review is on: the PR sheet refuses, though it could ask its own", async t => {
  const c = twoComputers(); await c.hear(true); host.rpc.reply = (_n: string, i: Act) => { c.calls.push("harbor"); return i.op ? c.harbor.act(i) : c.harbor.v(i.key); }; const x = await outside(t, { own: "harbor", copies: { harbor: null } });
  c.kiln.act(held7); await (await x.view(c.o.route())).shows("held"); const sheet = await x.view(null); c.calls.length = 0;
  for (const a of [{ op: "submit", event: "approve" }, { op: "undo", hold: "h7" }, { op: "summary", summary: "More." }]) assert.match(await sheet.act(a as Act), /isn't connected/);
  assert.deepEqual(c.calls, []); assert.equal(c.harbor.log.length, 0); assert.equal(x.cached()?.host, "kiln"); assert.equal(x.cached()?.held?.state, "held");
});
for (const undo of [true, false]) test(`the PR sheet asks about a review held on another computer${undo ? ", and takes it back," : ""} there, never on its own`, async t => {
  const c = twoComputers(); await c.hear(true); const lands = (h: "harbor" | "kiln") => async (_: unknown, i: Act) => { c.calls.push(`${h} ${i.op ?? "ask"}`); return i.op ? c.net[h].act(i) : c.net[h].ask(i.key); };
  host.rpc.reply = (_n: string, i: Act) => lands("harbor")(null, i); const x = await outside(t, { own: "harbor", copies: { harbor: lands("harbor"), kiln: lands("kiln") } });
  c.kiln.act(held7); await (await x.view(c.o.route())).shows("held"); const sheet = await x.view(null); c.calls.length = 0;
  await x.again(); assert.equal(sheet.failed, false); if (undo) { assert.equal(await sheet.act({ op: "undo", hold: "h7" }), "ok"); assert.equal(c.kiln.has[A], undefined); }
  else { c.kiln.send(A); await x.again(); await sheet.shows("sent"); }
  assert.deepEqual(c.calls, ["kiln ask", undo ? "kiln undo" : "kiln ask"]); assert.equal(c.harbor.log.length, 0);
});
test("a held review the PR sheet read or gave first says which computer it is on, so the page goes there for it", async t => {
  const c = twoComputers(); await c.hear(true); host.rpc.reply = (_n: string, i: Act) => i.op ? c.harbor.act(i) : c.harbor.v(i.key); const x = await outside(t, { own: "harbor", copies: { harbor: null, linden: null } });
  const sheet = await x.view(null); assert.equal(await sheet.act({ op: "hold", event: "approve", head: "sha41", hold: "h7" }), "ok"); assert.equal(x.cached()?.host, "harbor"); await x.again(); assert.equal(x.cached()?.host, "harbor");
  const page = await x.view(c.o.route()); c.calls.length = 0; assert.equal(await page.act({ op: "undo", hold: "h7" }), "ok"); assert.deepEqual(c.calls.filter(l => l.startsWith("kiln")), []); assert.equal(c.harbor.has[A], undefined);
});
for (const [sent, late, stays] of [["Fix this", "Fix this.", "Fix this."], ["I think", "I thinking it over again.", "I thinking it over again."], ["Fix this", "Fix this\nAnd that.", "And that."], ["Fix this", "Fix this", ""]] as const) test(`typed after the verdict, "${sent}" then ${JSON.stringify(late)}: only whole words that went are cut off`, async t => {
  const m = real(), w = onNet(m), s = await open(t, w); await s.press("Comment"); await s.type(sent); const type = s.typing(); await s.press("Comment"); await s.settle(() => type(late)); m.send(A); await minutes(s, 3); assert.equal(m.sum[A], stays);
});
test("a verdict refused while the session was closed says why when it is opened again", async t => {
  const m = real(), w = onNet(m), s = await open(t, w); const slow = later<void>(); s.worker.act = async a => { await slow.p; if (a.op === "hold") throw new Error("The commit you saw isn't the newest any more."); return m.act(a); };
  await s.press("Comment"); await s.type("One thing."); await s.press("Comment"); await s.leave(); slow.ok(); await s.settle(); const n = await open(t, { beside: s, ...w }); await n.pass(5000); if (/2 of 2/.test(n.texts())) await n.press("Back (K)");
  assert.match(n.texts(), /Not sent: The commit you saw isn't the newest any more\./); await n.press("Comment"); assert.equal(n.field(), "One thing.");
});

/**
 * The class of all of the above: typing, saving, sending, undoing, skipping, a view rebuilt and a connection that comes and
 * goes, in random orders with fixed seeds. In the end every word typed is with the worker or went out, and none is both.
 */
for (const two of [false, true]) test(`in random orders no word is lost and none that went comes back${two ? ", over two computers" : ""}`, async t => {
  const bad: string[] = [];
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    let z0 = seed * 7919 + 13; const rnd = (n: number) => { z0 = (Math.imul(z0, 1103515245) + 12345) & 0x7fffffff; return (z0 >> 8) % n; };
    const nets = ["ok", "lost", "unanswered", "slow", "late"] as const, early = seed % 2 === 1;
    const x = two ? twoComputers() : null, m = x?.kiln ?? real(), w = x?.net.kiln ?? onNet(m), io = x?.o ?? w; let on = true; await x?.hear(true); const out: string[] = [], typed: string[] = [], steps: string[] = [];
    if (early) { if (rnd(2)) { m.sum[A] = "w0."; typed.push("w0."); } w.net = nets[rnd(5)]!; steps.push(w.net); } let s = await open(t, io);
    const goes = () => { for (const c of x ? [m, x.harbor] : [m]) { if (c.has[A]?.state === "held") out.push(c.sum[A] ?? ""); c.send(A); } }, first = () => /1 of 2/.test(s.texts());
    for (let i = 0; i < 14; i++) { const r = rnd(x ? 16 : 13), box = s.field() !== undefined;
      if (r < 4 && first() && !/Not known yet|Taking back|New commits/.test(s.texts())) { if (!box) { if (s.off("Comment")) continue; await s.press("Comment"); } if (s.field() === undefined) continue; const word = `w${typed.length}.`; await s.type(`${s.field()} ${word}`.trim()); typed.push(word); steps.push(word); }
      else if (r === 4) { steps.push("pause"); await s.pass(1200); }
      else if (r === 5 && box) { steps.push("close"); await s.press("Close"); }
      else if (r === 6 && box && first()) { steps.push("send"); await s.press("Comment"); }
      else if (r === 7 && /Undo/.test(s.texts())) { steps.push("undo"); await s.press("Undo"); }
      else if (r === 8) { steps.push("move"); await s.press(!first() ? "Back (K)" : /\| Next \|/.test(s.texts()) ? "Next" : "Skip"); }
      else if (r === 9) { const net = nets[rnd(5)]!; steps.push(net); if (net === "ok") { w.ok(); await s.settle(); } else w.net = net; }
      else if (r === 10) { steps.push("rebuilt"); await s.leave(); s = await open(t, { again: true, ...io }); }
      else if (r === 12 && box && first()) { // a verdict, then away and back while it is on its way and the first ask waits or is lost
        const [one, two] = [nets[rnd(5)]!, nets[1 + rnd(4)]!]; steps.push(`send ${one}, left, back ${two}`); w.net = one; await s.press("Comment"); await s.leave(); w.net = two; s = await open(t, { ...(rnd(2) ? { again: true } : { beside: s }), ...io });
        for (let k = rnd(4); k > 0; k--) await s.press(!first() ? "Back (K)" : /\| Next \|/.test(s.texts()) ? "Next" : "Skip"); if (rnd(2)) await s.pass(1200); }
      else if (r > 13) { const yes = !!rnd(2); steps.push(`${yes ? "" : "not "}heard`); await x!.hear(yes); }
      else if (r === 13) { on = !on; steps.push(on ? "online" : "offline"); await x!.join(on, s); }
      else if (r === 11) { steps.push("goes"); goes(); await s.pass(2000); }
    }
    await x?.hear(true); await x?.join(true, s); w.ok(); await s.settle(); await minutes(s, 8); await s.leave(); const z = await open(t, { again: true, ...io }); await minutes(z, 8); await z.leave();
    const there = [m, ...x ? [x.harbor] : []].map(c => c.sum[A] ?? "").join(" "), gone = typed.filter(k => ![there, ...out].join(" ").includes(k)), twice = typed.filter(k => [there, ...out].join(" ").split(k).length > 2);
    if (gone.length || twice.length) bad.push(`${seed}: gone ${gone} twice ${twice} there "${there}" out ${JSON.stringify(out)} after ${steps.join(", ")}`);
    t.mock.timers.reset(); t.mock.restoreAll();
  }
  assert.deepEqual(bad, []);
});
test("a review that waits behind a slow one is asked about less and less often", async t => {
  const { m, s } = await openReal(t); await s.press("Approve"); m.has[A] = { ...m.has[A]!, left: 0 }; await s.pass(8000); const n = s.asked.length;
  for (let i = 0; i < 40; i++) await s.pass(300); assert.ok(s.asked.length - n <= 5, `${s.asked.length - n} times in 12 seconds`); assert.match(s.texts(), /Undo/);
});

test("leaving the session right after a verdict: the list is read again once the review went", async t => {
  const s = await open(t); await s.press("Approve");
  await s.leave(); const before = s.reads;
  s.worker.ask = key => view(key, { held: held({ id: holds(s.writes)[0]!.hold, state: "sent", left: 0 }) });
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

test("back in a session whose reviewed PR has left every list: it is still in the queue, and the session ends with it", async t => {
  const m = real(), s = await open(t, { act: a => m.act(a), ask: k => m.v(k) }); await s.press("Approve"); assert.equal(holds(s.writes).length, 1); const title = s.prs[0]!.title; await s.leave();
  const b = await open(t, { again: true, prs: [s.prs[1]!], act: a => m.act(a), ask: k => m.v(k) });
  await b.press("1 of 2 done"); assert.ok(b.texts().includes(title), "in the queue"); await b.press("1 of 2 done"); await b.press("Approve"); assert.match(b.texts(), /2 reviewed, none left/); assert.ok(b.texts().includes(title), "on the end page"); assert.ok(b.texts().includes("#41")); await b.leave();
});

test("the version on screen is what was read: not a newer one that came meanwhile, until the developer looks at it", async t => {
  const { s } = await openReal(t), was = s.prs[0]!.updatedAt; await s.pass(100); await s.update(push(s)); await s.pass(1500); assert.deepEqual(s.seenAt, [[A, was]]);
  await s.press("New commits came in. Show them"); await s.pass(1500); assert.deepEqual(s.seenAt.at(-1), [A, NOW + 5]); await s.leave();
});
test("words that couldn't be saved are tried again for as long as it takes, also after leaving", async t => {
  let off = true; const { m, s } = await openReal(t, { onAct: (m, a) => off && a.op === "summary" ? lost() : m.act(a) }); await s.press("Comment"); await s.type("Is this needed?"); await s.leave();
  for (let i = 0; i < 20; i++) await s.pass(60_000); const tried = s.writes.length; assert.ok(tried > 8, String(tried)); off = false; await s.pass(60_000); assert.equal(m.sum[A], "Is this needed?"); const done = s.writes.length; await s.pass(600_000); assert.equal(s.writes.length, done, "saved: no more");
});
