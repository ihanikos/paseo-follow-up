// The words of a review when the app closes before anybody has them (words-survive-closing, invariant 1465.7): they are there
// when it is opened again, gone from this device once they went, and never sent by themselves or twice. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { storageChanged } from "./support/other-window";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { NOW } from "./support/inbox-pr";
import { A, B, holds, host, open, real, toasts, view, type Act, type Real } from "./support/session-screen";
import type { Disk } from "../client/kept";

const { forgetKept, writeKept } = await import("../client/kept"), W = await import("../client/review-words"), { Conversation } = await import("../client/pr-detail");
const HOUR = 3600_000, WORDS = "The retry loop never stops when the queue is empty.";
let loads = 0;
/** One device: its storage, its clock, the worker, and the app that is opened and closed on it. */
async function device(t: TestContext, m: Real = real()) {
  const has = new Map<string, string>(), wall = { now: NOW }, g = globalThis as { localStorage?: unknown }, was = Object.getOwnPropertyDescriptor(g, "localStorage"); let full = false;
  const disk: Disk = { get length() { return has.size; }, key: i => [...has.keys()][i] ?? null, getItem: k => has.get(k) ?? null, setItem: (k, v) => { if (full) throw new Error("QuotaExceededError"); has.set(k, v); }, removeItem: k => { has.delete(k); } };
  forgetKept(); Object.defineProperty(g, "localStorage", { value: disk, configurable: true, writable: true });
  t.after(() => { forgetKept(); if (was) Object.defineProperty(g, "localStorage", was); else delete g.localStorage; });
  let page!: Awaited<ReturnType<typeof open>>;
  const d = {
    m, has, wall, fill: (yes: boolean) => { full = yes; }, get page() { return page; },
    /** The words on disk, whichever key they are under. */ kept: () => [...has.values()].join("\n"),
    /** The app opened. `act`: what the worker does with what is sent; `ask`: what it says. */
    open: async (o: { act?: (a: Act) => unknown; ask?: (k: string, of?: { id: string; body: string }) => unknown; wideApp?: boolean; prs?: Parameters<typeof open>[1] extends { prs?: infer P } | undefined ? P : never } = {}) => {
      const load = (await import(`../client/review-session?load=${++loads}`) as typeof import("../client/review-session")).ReviewSessionScreen;
      for (const x of toasts.toastsNow()) toasts.dismissToast(x.id);
      t.mock.method(Date, "now", () => wall.now); page = await open(t, { act: a => m.act(a), ask: k => m.v(k), ...o, load }); return page;
    },
    /** The app is gone, at once: what it had on disk is all that is left. Nothing it still does reaches anybody. */
    close: async () => {
      const left = new Map(has); host.rpc.reply = () => new Promise(() => undefined); await page.leave(); t.mock.timers.reset(); t.mock.restoreAll();
      forgetKept(); has.clear(); for (const [k, v] of left) has.set(k, v);
    },
    /** Another window of the browser writes; the browser tells this one. */
    elsewhere: (key: string, v: unknown) => act(async () => { has.set(`follow-up:written:${key}`, JSON.stringify(v)); storageChanged(`follow-up:written:${key}`); }),
    pass: async (ms: number) => { wall.now += ms; await page.pass(ms); },
  };
  return d;
}
const never = () => new Promise(() => undefined);
const box = async (s: { press(l: string): Promise<void>; type(v: string): Promise<void> }, words: string) => { await s.press("Comment"); await s.type(words); };

test("words-survive-closing: sent, no answer, the app closed; opened again the words are there, and nothing goes by itself", async t => {
  const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) });
  await box(s, WORDS); await s.press("Comment"); assert.equal(holds(s.writes).length, 1); await d.close(); assert.ok(d.kept().includes(WORDS), "on this device");
  d.wall.now += 60_000; s = await d.open(); await d.pass(1000);
  assert.match(s.texts(), /Not sent/); await s.press("Comment"); assert.equal(s.field(), WORDS); assert.equal(holds(s.writes).length, 0);
  await d.pass(HOUR); assert.equal(holds(s.writes).length, 0, "nor later");
  await s.press("Comment"); assert.equal(holds(s.writes).length, 1); d.m.send(A); await d.pass(10_000); assert.ok(!d.kept().includes(WORDS), "gone from the device once it went");
  assert.deepEqual(d.m.log.filter(x => x.startsWith("hold") && x.includes(WORDS)).length, 1);
});
test("typed and closed right after the last letter: the words are there, saved with the worker, and off this device then", async t => {
  const d = await device(t); let s = await d.open(); await box(s, WORDS.slice(0, -1)); await s.type(WORDS); await d.close();
  assert.equal(d.m.sum[A] ?? "", "", "the worker never got them"); s = await d.open(); await d.pass(2000); await s.press("Comment"); assert.equal(s.field(), WORDS);
  assert.equal(d.m.sum[A], WORDS); assert.equal(d.kept().includes(WORDS), false); assert.equal(holds(s.writes).length, 0);
  // Emptied is a change too.
  await s.type(""); await d.close(); s = await d.open(); await d.pass(2000); assert.equal(d.m.sum[A], ""); assert.equal(d.has.size, 0, JSON.stringify([...d.has]));
});
test("the worker sent it while the app was closed: the PR says so and its words are not offered again", async t => {
  for (const later of [5_000, 60_000, 25 * HOUR]) {
    const d = await device(t); let s = await d.open({ act: a => { const out = d.m.act(a); return a.op === "hold" ? never() : out; } }); await box(s, WORDS); await s.press("Comment"); await d.close(); d.m.send(A);
    d.wall.now += later; s = await d.open(); await d.pass(30_000); assert.equal(holds(s.writes).length, 0); assert.equal(d.kept().includes(WORDS), false, `after ${later}`); assert.doesNotMatch(s.texts(), /Not sent|Maybe sent/);
    await s.press("Previous PR").catch(() => undefined); await d.close();
  }
});
test("closed and opened within its 8 seconds: the review goes on, and is not taken back", async t => {
  const d = await device(t); let s = await d.open({ act: a => { const out = d.m.act(a); return a.op === "hold" ? never() : out; } }); await box(s, WORDS); await s.press("Comment"); await d.close();
  d.wall.now += 2000; s = await d.open(); await d.pass(1000); assert.equal(d.m.log.filter(x => x.startsWith("undo")).length, 0); assert.equal(d.m.has[A]!.state, "held");
  d.m.send(A); await d.pass(30_000); assert.equal(d.kept().includes(WORDS), false); assert.equal(holds(s.writes).length, 0);
});
test("too long ago for the worker to know: the words are shown as maybe sent with a link, and go only by the developer's press, once", async t => {
  const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await box(s, WORDS); await s.press("Comment"); await d.close();
  d.wall.now += 25 * HOUR; s = await d.open(); await d.pass(30_000);
  assert.match(s.texts(), /Maybe sent already\. Look before you send it again\..*Open it on GitHub/); assert.equal(s.field(), WORDS); assert.equal(holds(s.writes).length, 0); assert.equal(d.m.sum[A] ?? "", "", "not saved as unsent ones either");
  await d.close(); s = await d.open(); await d.pass(30_000); assert.match(s.texts(), /Maybe sent already/, "still so after another start"); assert.equal(holds(s.writes).length, 0);
  await s.press("Skip"); assert.doesNotMatch(s.texts(), /Maybe sent already/); await s.press("Back"); assert.match(s.texts(), /Maybe sent already/, "skipped and come back to");
  if (s.field() === undefined) await s.press("Comment"); assert.equal(s.field(), WORDS); await s.press("Comment"); assert.equal(holds(s.writes).length, 1); d.m.send(A); await d.pass(10_000); assert.ok(!d.kept().includes(WORDS));
});
test("the clock was set back: how old the words are isn't known, so they are maybe sent", async t => {
  const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await box(s, WORDS); await s.press("Comment"); await d.close();
  d.wall.now -= HOUR; s = await d.open(); await d.pass(30_000); assert.match(s.texts(), /Maybe sent already/); assert.equal(holds(s.writes).length, 0);
});
test("other words came to the worker while the app was closed: both are kept", async t => {
  const d = await device(t); let s = await d.open(); await box(s, WORDS); await d.close(); d.m.sum[A] = "From the other device.";
  s = await d.open(); await d.pass(2000); await s.press("Comment"); assert.equal(s.field(), `From the other device.\n\n${WORDS}`); assert.equal(d.m.sum[A], s.field());
});
test("each PR has its own entry, and a page only writes and clears its own", async t => {
  const d = await device(t); const s = await d.open(); await box(s, WORDS);
  const mine = [...d.has.keys()].filter(k => k.includes("pr-review:words:")); assert.equal(mine.length, 1); assert.ok(mine[0]!.endsWith(A));
  // Another window of this app writes for the same PR, and for another one.
  const theirs = (k: string) => `follow-up:written:pr-review:words:other:${k}`; d.has.set(theirs(A), JSON.stringify({ text: "Theirs.", at: d.wall.now })); d.has.set(theirs(B), JSON.stringify({ text: "Theirs too.", at: d.wall.now }));
  await s.type(`${WORDS} More.`); await d.pass(2000); assert.equal(d.m.sum[A], `${WORDS} More.`); assert.deepEqual([...d.has.keys()].filter(k => k.includes("words:")).sort(), [theirs(A), theirs(B)].sort(), "ours is cleared, theirs stay");
});
test("an entry another window goes on writing is left to it: neither cleared nor put back", async t => {
  const d = await device(t); await d.open(); const theirs = `pr-review:words:other:${A}`, on = `follow-up:written:${theirs}`;
  d.has.set(on, JSON.stringify({ text: "First.", at: d.wall.now })); await act(async () => { W.adopt(); }); assert.equal(W.allMine()[A]!.text, "First.");
  d.has.set(on, JSON.stringify({ text: "First, and more.", at: d.wall.now + 1 })); await act(async () => { W.keep(A, { text: "Mine." }); }); assert.match(d.has.get(on)!, /First, and more/);
  // Cleared there: it isn't taken up here again.
  await act(async () => { W.keep(A, {}); W.adopt(); }); assert.equal(W.allMine()[A]!.text, "First, and more."); d.has.delete(on); await act(async () => { W.stillThere(A); }); assert.equal(W.allMine()[A], undefined);
});
test("the storage is full: it is said once, and typing and sending go on", async t => {
  const d = await device(t); const s = await d.open(); d.fill(true); await box(s, "A"); await s.type("Ab"); await s.type(WORDS);
  assert.equal(s.toasts().filter(x => /storage is full/.test(x)).length, 1); assert.equal(s.field(), WORDS); await s.press("Comment"); assert.equal(d.m.has[A]!.state, "held"); assert.ok(d.m.log.some(x => x.includes(WORDS)));
});
test("words another page left are changed here while the storage is full: what is on disk stays until the new ones are", async t => {
  const d = await device(t), left = `follow-up:written:pr-review:words:old:${A}`; d.has.set(left, JSON.stringify({ text: WORDS, base: "", at: d.wall.now })); const s = await d.open({ act: never }); await s.press("Comment"); assert.equal(s.field(), WORDS);
  d.fill(true); await s.type(`${WORDS} Always.`); assert.ok(d.has.get(left)?.includes(WORDS), "the only copy on disk"); await s.type(`${WORDS} Always so.`); assert.ok(d.has.has(left));
  d.fill(false); await s.type(`${WORDS} Always.`); assert.ok(d.kept().includes(`${WORDS} Always.`)); assert.equal(d.has.has(left), false, "written: the older one goes");
});
test("typed on another window's words while the storage is full, then that window sends or changes its own: what was typed here stays", async t => {
  for (const theirs of [null, "Something else."]) {
    const d = await device(t), left = `follow-up:written:pr-review:words:old:${A}`, put = (text: string) => d.has.set(left, JSON.stringify({ text, base: "", at: d.wall.now })); put(WORDS); const s = await d.open({ act: never }); await s.press("Comment"); assert.equal(s.field(), WORDS);
    d.fill(true); await s.type(`${WORDS} Always.`); d.wall.now += 60_000; if (theirs) put(theirs); else d.has.delete(left); await d.pass(3000); assert.equal(s.field(), `${WORDS} Always.`);
    d.fill(false); await s.type(`${WORDS} Always so.`); assert.ok(d.kept().includes("Always so.")); assert.equal(d.has.has(left), !!theirs, "what is that window's own now is left alone"); await d.close();
  }
});
test("another window went on with an old verdict while this one asked about it: its newer words are the ones shown, and nothing here is maybe sent", async t => {
  const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await box(s, WORDS); await s.press("Comment"); await d.close(); d.wall.now += 25 * HOUR;
  let go!: () => void; const wait = new Promise<void>(done => { go = done; }), [src] = [...d.has.keys()].filter(k => k.endsWith(A)); assert.ok(src);
  s = await d.open({ act: async a => { if (a.op === "undo") await wait; return d.m.act(a); } }); await d.pass(1000);
  d.has.set(src, JSON.stringify({ text: "Newer words.", base: "", at: d.wall.now })); go(); await d.pass(3000);
  assert.doesNotMatch(s.texts(), /Maybe sent/); assert.equal(W.allMine()[A]?.text ?? d.m.sum[A], "Newer words."); assert.equal(holds(s.writes).length, 0);
});
test("a broken entry never stops the session: it is said once and dropped, the others are read", async t => {
  const d = await device(t); d.has.set(`follow-up:written:pr-review:words:old:${B}`, "{"); d.has.set(`follow-up:written:pr-review:words:old2:${B}`, "7");
  for (const [i, x] of [{ way: { id: "h", verdict: "changes", words: "x", at: 1 } }, { way: { verdict: "comment", words: "x", at: 1 } }, { text: "x", told: 7 }].entries()) d.has.set(`follow-up:written:pr-review:words:odd${i}:${B}`, JSON.stringify({ ...x, at: d.wall.now }));
  d.has.set("follow-up:written:pr-review:words:old:no pull request", JSON.stringify({ text: "x", maybe: true, at: d.wall.now }));
  d.has.set(`follow-up:written:pr-review:words:old:${A}`, JSON.stringify({ text: WORDS, base: "", at: d.wall.now }));
  const s = await d.open(); await d.pass(2000); await s.press("Comment"); assert.equal(s.field(), WORDS); assert.equal(d.kept().includes("{"), false);
});
test("a reply put away with Esc, the app closed: opened again its button says there is a draft, and a press shows the words", async t => {
  const d = await device(t), said = "Because the first one can be lost."; let r!: Rendered;
  const thread = { id: "T1", path: "src/a.ts", line: 3, side: "new", resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: true, more: 0, comments: [{ id: "c1", author: "rin-q", body: "Why twice?", at: NOW, url: "" }] };
  const show = () => act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Conversation as never, { ctx: { theme, compact: false, now: NOW, openLink() {} }, s: { key: A, repo: "example/app", number: 41, url: "", headSha: "sha41", updatedAt: 1 }, detail: { files: [], threads: [thread], comments: [], reviews: [], links: {} }, queryKey: ["x"] }))); });
  const field = () => r.root.findAll(n => n.type === "TextInput")[0], press = (title: string) => act(async () => { r.root.findAll(n => n.type === "Pressable" && n.findAll(x => x.type === "Text").some(x => x.children.includes(title)))[0]!.props.onPress({ stopPropagation() {} }); });
  await show(); await press("Reply"); await act(async () => { field()!.props.onChangeText(said); }); await act(async () => { field()!.props.onKeyPress({ nativeEvent: { key: "Escape" } }); }); assert.ok(!field());
  const left = new Map(d.has); act(() => r.unmount()); forgetKept(); assert.equal(d.has.size, 0); for (const [k, v] of left) d.has.set(k, v);
  await show(); t.after(() => act(() => r.unmount())); assert.ok(!field()); await press("Reply · draft"); assert.equal(field()!.props.value, said);
});
test("taken over from before, saved with no answer and closed again: a review since may have taken the words, so they are maybe sent", async t => {
  const d = await device(t); let s = await d.open(); await box(s, WORDS); await d.close();
  s = await d.open({ act: a => { const out = d.m.act(a); return a.op === "summary" ? never() : out; } }); await d.pass(2000); assert.equal(d.m.sum[A], WORDS); await d.close();
  d.wall.now += 60_000; d.m.act({ key: A, op: "hold", hold: "elsewhere", event: "comment", summary: WORDS, head: "sha41" }); d.m.send(A); d.m.has[A] = { ...d.m.has[A]!, at: d.wall.now };
  s = await d.open(); await d.pass(5000); assert.match(s.texts(), /Maybe sent already/); assert.equal(d.m.sum[A], "", "not its unsent review again"); assert.equal(holds(s.writes).length, 0);
});
test("an approval without words that wasn't sent, the app closed: nothing is left, and nothing is said to be damaged", async t => {
  const d = await device(t); let s = await d.open({ act: a => { if (a.op === "hold") throw new Error("The connection was lost."); return d.m.act(a); } }); await s.press("Approve"); await d.pass(3000); assert.doesNotMatch(d.kept(), /told/); await d.close();
  s = await d.open(); await d.pass(2000); assert.ok(!s.toasts().some(x => /couldn't be read/.test(x)), s.toasts().join("; ")); assert.doesNotMatch(d.kept(), /told/);
});
test("the computer goes away just before the Undo that asks about a verdict that went: it is asked again, never called not sent", async t => {
  const { HostAway } = await import("../client/prs-fleet"), d = await device(t); let s = await d.open({ act: a => { const out = d.m.act(a); return a.op === "hold" ? never() : out; } }); await box(s, WORDS); await s.press("Comment"); await d.close(); d.m.send(A); delete d.m.has[A];
  d.wall.now += 60_000; let away = 0; s = await d.open({ act: a => { if (a.op === "undo" && !away++) throw new HostAway("away"); return d.m.act(a); } }); await d.pass(1000); await d.pass(5000); assert.ok(away > 1);
  assert.doesNotMatch(s.texts(), /Not sent/); assert.equal(d.m.sum[A], ""); assert.equal(d.kept().includes(WORDS), false);
});
test("another window sends the words this one took up while this one's save is refused: they don't come back here", async t => {
  const d = await device(t), theirs = `follow-up:written:pr-review:words:win1:${A}`; d.has.set(theirs, JSON.stringify({ text: WORDS, base: "", at: d.wall.now })); let first = true;
  await d.open({ act: a => { if (a.op === "summary" && first) { first = false; d.m.act({ key: A, op: "hold", hold: "h-win1", event: "comment", summary: WORDS, head: "sha41" }); d.has.delete(theirs); } return d.m.act(a); } });
  await d.pass(4000); assert.equal(first, false); d.m.send(A); for (let i = 0; i < 8; i++) await d.pass(10_000);
  assert.equal(d.m.sum[A], "", "not its unsent review again"); assert.equal(d.has.size, 0, d.kept());
});
test("tried again on every start while nobody answers: little is left on the device, and all of it goes with the words", async t => {
  const d = await device(t); let s = await d.open(); await box(s, WORDS); await d.close();
  let size = 0; for (const start of ["first", "second", "third", "fourth", "fifth"]) { d.wall.now += 60_000; s = await d.open({ act: never }); await d.pass(2000); await d.close(); size ||= d.kept().length; assert.ok(d.kept().length < size * 10, `${start}: ${d.kept().length}, at first ${size}`); }
  d.wall.now += 60_000; s = await d.open(); await d.pass(3000); assert.equal(d.m.sum[A], WORDS); assert.equal(d.has.size, 0, d.kept());
});
test("words that belong to another computer's review: this computer's own words for that PR are never mixed into them", async t => {
  const d = await device(t); d.m.sum[A] = "Written on this computer."; let mixed = "";
  d.has.set(`follow-up:written:pr-review:words:before:${A}`, JSON.stringify({ text: WORDS, base: "", host: "harbor", at: d.wall.now - HOUR }));
  // The page has this computer's review from before the session, and the other one doesn't answer yet.
  const s = await d.open({ ask: never, act: a => { mixed += a.summary ?? ""; return d.m.act(a); } }); await d.pass(3000); await s.fresh(A, { ...(d.m.v(A) as object), host: "kiln" } as never); await d.pass(3000);
  await s.press("Comment"); assert.equal(s.field(), WORDS); assert.doesNotMatch(d.kept(), /Written on this computer/); assert.doesNotMatch(mixed, /Written on this computer/);
});
test("maybe sent without words: skipped and come back to, it still says so", async t => {
  const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await s.press("Approve"); assert.equal(holds(s.writes).length, 1); await d.close();
  d.wall.now += 25 * HOUR; s = await d.open(); await d.pass(30_000); assert.match(s.texts(), /Maybe sent already/); await s.press("Skip"); await s.press("Back"); assert.match(s.texts(), /Maybe sent already/);
  await s.press("Comment"); assert.equal(s.field(), ""); assert.equal(holds(s.writes).length, 0);
});
test("maybe sent without words, then words are written on another device: they are shown, asked about before a verdict, and never covered", async t => {
  for (const reopened of [false, true]) {
    const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await s.press("Approve"); await d.close();
    d.wall.now += 25 * HOUR; s = await d.open(); await d.pass(30_000); assert.match(s.texts(), /Maybe sent already/);
    d.m.sum[A] = "From the laptop."; if (reopened) { await d.close(); s = await d.open(); } else await s.fresh(A, d.m.v(A) as never); await d.pass(3000);
    // Changed there once more: what this page read first covers nothing either.
    d.m.sum[A] = "From the laptop, again."; await s.fresh(A, d.m.v(A) as never); await d.pass(3000);
    await s.press("Approve"); await d.pass(1000); assert.equal(holds(s.writes).length, 0, "it asks first: there are words"); assert.equal(s.field(), "From the laptop, again.");
    await s.type("From the laptop, again. Fine."); await d.pass(3000); assert.equal(d.m.sum[A], "From the laptop, again. Fine."); await d.close();
  }
});
test("maybe sent without words, then a review with the words from another device goes: the ones they replaced don't come back as unsent", async t => {
  for (const more of ["", " Fine."]) {
    const d = await device(t); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await s.press("Approve"); await d.close();
    d.m.sum[A] = "Old words."; d.wall.now += 25 * HOUR; s = await d.open(); await d.pass(30_000); d.m.sum[A] = "New words."; await s.fresh(A, d.m.v(A) as never); await d.pass(3000);
    await s.press("Comment"); assert.equal(s.field(), "New words."); if (more) { await s.type(`New words.${more}`); await d.pass(3000); }
    await s.press("Comment"); await d.pass(1000); d.m.send(A); await d.pass(20_000); assert.deepEqual(holds(s.writes).map(x => x.summary), [`New words.${more}`]);
    assert.equal(d.m.sum[A] ?? "", "", "nothing is unsent"); assert.doesNotMatch(d.kept(), /words\./); await d.close();
  }
});
test("closed right after a verdict, opened and Undo pressed, closed before anybody heard it: it is taken back when the app opens again", async t => {
  const d = await device(t); let s = await d.open(); await box(s, WORDS); await s.press("Comment"); assert.equal(d.m.has[A]!.state, "held"); await d.close();
  d.wall.now += 1500; s = await d.open({ act: a => a.op === "undo" ? never() : d.m.act(a) }); await d.pass(500); await s.press("Undo"); await d.close();
  d.wall.now += 1500; s = await d.open(); await d.pass(2000); assert.equal(d.m.has[A], undefined, "taken back"); assert.equal(d.m.log.filter(x => x.startsWith("undo")).length, 1); assert.ok(d.m.sum[A] === WORDS || d.kept().includes(WORDS));
});

// ---------- a Summary typed on the PR's own page (`a-kept-summary-opens-its-box`) ----------

const PAGE = `pr-review:${A}:summary`;
/** Typed in the review box of the PR's own page, which writes it down like this at each letter; then the system ends the app. */
const leftOnPage = async (d: Awaited<ReturnType<typeof device>>, words: string, seen = [""]) => { await d.open(); writeKept(PAGE, { words, seen }, null); await d.close(); };
for (const wideApp of [false, true]) {
  const where = wideApp ? "on a computer" : "on a phone";
  test(`a-kept-summary-opens-its-box: written on the PR's page, the app killed; the session opened ${where} shows it by itself, and it goes with Approve`, async t => {
    const d = await device(t); await leftOnPage(d, WORDS); const before = JSON.stringify([...d.has]);
    const s = await d.open({ wideApp }); await d.pass(2000);
    assert.equal(s.field(), WORDS, "seen without a press"); assert.equal(s.writes.length, 0, "nothing sent or saved by showing it");
    assert.equal(d.has.get(`follow-up:written:${PAGE}`), JSON.stringify({ words: WORDS, seen: [""] })); assert.ok(JSON.stringify([...d.has]).startsWith(before.slice(0, -1)), "what was kept is as it was");
    if (!wideApp) await s.press("Close");
    await s.press("Approve"); if (!holds(s.writes).length) await s.press("Approve");
    assert.deepEqual(holds(s.writes).map(a => [a.event, a.summary]), [["approve", WORDS]]); d.m.send(A); await d.pass(10_000);
    assert.equal(d.kept().includes(WORDS), false, "gone from the device once it went");
  });
}
test("closed without a change it stays as it was, doesn't open again by itself on this visit, and is there on the next", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(1000); assert.equal(s.field(), WORDS);
  await s.press("Close"); await d.pass(5000); assert.equal(s.field(), undefined); assert.equal(s.writes.length, 0); assert.ok(d.has.has(`follow-up:written:${PAGE}`));
  await s.press("Skip"); assert.equal(s.field(), undefined, "another PR has none"); await s.press("Back"); await d.pass(1000); assert.equal(s.field(), WORDS);
});
test("typed on there, the words are the session's own: once on screen, once with the worker, none left behind", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(1000); await s.type(`${WORDS} Add a cap.`); assert.equal(s.field(), `${WORDS} Add a cap.`);
  await d.pass(2000); assert.equal(d.m.sum[A], `${WORDS} Add a cap.`); assert.equal(s.field(), `${WORDS} Add a cap.`); assert.equal(d.kept().includes(WORDS), false);
});
test("a verdict given with it that never arrives keeps the words", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); let s = await d.open({ act: a => a.op === "hold" ? never() : d.m.act(a) }); await d.pass(1000); await s.press("Comment"); assert.equal(holds(s.writes).length, 1); await d.close();
  assert.ok(d.kept().includes(WORDS)); d.wall.now += 60_000; s = await d.open(); await d.pass(1000); assert.match(s.texts(), /Not sent/); await s.press("Comment"); assert.equal(s.field(), WORDS);
});
test("an empty Summary, or one the worker has, opens nothing", async t => {
  for (const [words, sum] of [["", ""], ["  \n", ""], ["", WORDS], [WORDS, WORDS]] as const) {
    const d = await device(t); d.m.sum[A] = sum; await leftOnPage(d, words); const s = await d.open(); await d.pass(2000); assert.equal(s.field(), undefined, JSON.stringify([words, sum])); assert.equal(s.writes.length, 0); await d.close();
  }
});
test("one that was sent, its answer lost, opens nothing; one that never arrived opens, also when nobody can say", async t => {
  for (const [became, opens] of [["same", false], ["other", true], [undefined, true], ["lost", true]] as const) {
    const d = await device(t); await leftOnPage(d, WORDS, ["", WORDS]); const of: unknown[] = [];
    const s = await d.open({ ask: (k, x) => { if (!x) return d.m.v(k); of.push(x); if (became === "lost") throw new Error("The connection was lost."); return { ...d.m.v(k), ...(became ? { became } : {}) }; } }); await d.pass(2000);
    assert.deepEqual(of, [{ id: "sha41", body: WORDS }]); assert.equal(s.field(), opens ? WORDS : undefined, `${became}`); assert.equal(s.writes.length, 0); await d.close();
  }
});
test("typed over the Summary the worker has it takes its place; with others written since, both show", async t => {
  for (const [there, shown] of [["The retry loop", WORDS], ["Written elsewhere.", `Written elsewhere.\n\n${WORDS}`]] as const) {
    const d = await device(t); d.m.sum[A] = there; await leftOnPage(d, WORDS, ["The retry loop"]); const s = await d.open(); await d.pass(1000); assert.equal(s.field(), shown);
    await s.press("Comment"); assert.deepEqual(holds(s.writes).map(a => a.summary), [shown]); await d.close();
  }
});
test("the worker has the same words, its answer lost: changed, emptied or replaced in the session, exactly what was typed shows and goes", async t => {
  for (const typed of [WORDS.slice(0, -1), "", "Something else."]) {
    const d = await device(t); d.m.sum[A] = WORDS; await leftOnPage(d, WORDS); let s = await d.open(); await d.pass(1000); await s.press("Comment"); assert.equal(s.field(), WORDS);
    await s.type(typed); assert.equal(s.field(), typed); await d.pass(2000); assert.equal(s.field(), typed); assert.equal(d.m.sum[A], typed); await d.close();
    s = await d.open(); await d.pass(2000); assert.equal(s.field(), undefined, "nothing opens again"); await s.press("Approve"); if (!holds(s.writes).length) await s.press("Approve");
    assert.deepEqual(holds(s.writes).map(a => [a.event, a.summary]), [["approve", typed]]); await d.close();
  }
});
test("the worker has the same words: a verdict given with them leaves no copy on the device", async t => {
  const d = await device(t); d.m.sum[A] = WORDS; await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(1000); await s.press("Approve"); if (!holds(s.writes).length) await s.press("Approve");
  assert.deepEqual(holds(s.writes).map(a => a.summary), [WORDS]); d.m.send(A); await d.pass(10_000); assert.equal(d.kept().includes(WORDS), false);
});
test("typed before what waits on the PR was read: the page's words are not lost, and both show once it is", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); let read: () => void = () => undefined; const later = new Promise<void>(done => { read = done; });
  const s = await d.open({ ask: k => later.then(() => d.m.v(k)) }); await d.pass(500); await s.press("Comment"); assert.equal(s.field(), "", "not read yet"); await s.type("Typed early."); assert.equal(s.field(), "Typed early.");
  assert.ok(d.has.get(`follow-up:written:${PAGE}`)?.includes(WORDS), "still kept"); read(); await d.pass(2000); assert.equal(s.field(), `Typed early.\n\n${WORDS}`); assert.ok(d.kept().includes(WORDS));
});
test("open with nobody typing: nothing is written", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(500); const n = JSON.stringify([...d.has]); let sets = 0;
  const real = (globalThis as unknown as { localStorage: Disk }).localStorage, set = real.setItem; real.setItem = (k, v) => { sets++; set(k, v); }; await d.pass(10_000); await d.pass(10_000);
  assert.equal(sets, 0); assert.equal(JSON.stringify([...d.has]), n); assert.equal(s.field(), WORDS);
});
test("the storage is full: typed over or sent, the page's copy stays until the new words are on disk, and shows once meanwhile", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); let s = await d.open(); await d.pass(1000); d.fill(true);
  await s.type("The retry loop needs a cap."); assert.equal(s.field(), "The retry loop needs a cap.", "only what was typed"); assert.ok(d.has.has(`follow-up:written:${PAGE}`), "the only copy on disk");
  await s.type("The retry loop needs a limit."); assert.equal(s.field(), "The retry loop needs a limit."); d.fill(false); await s.type("The retry loop needs an end."); assert.equal(s.field(), "The retry loop needs an end.");
  assert.equal(d.has.has(`follow-up:written:${PAGE}`), false, "written: the older one goes"); assert.ok(d.kept().includes("needs an end.")); await d.close();
  const e = await device(t); await leftOnPage(e, WORDS); s = await e.open({ act: a => a.op === "hold" ? never() : e.m.act(a) }); await e.pass(1000); e.fill(true); await s.press("Comment"); assert.equal(holds(s.writes).length, 1); await e.close();
  assert.ok(e.kept().includes(WORDS), "closed with no answer: still on disk"); s = await e.open(); await e.pass(1000); assert.equal(s.field(), WORDS);
});
test("the storage is full, and the words typed over the page's reach the worker: its copy goes, and never comes back", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); let s = await d.open(); await d.pass(1000); d.fill(true); await s.type("Needs a cap."); await d.pass(2000);
  assert.equal(d.m.sum[A], "Needs a cap."); assert.equal(s.field(), "Needs a cap."); assert.equal(d.kept().includes(WORDS), false); await d.close();
  s = await d.open(); await d.pass(2000); assert.equal(s.field(), undefined); await s.press("Comment"); assert.equal(s.field(), "Needs a cap.");
});
test("another window changes the page's words while the storage is full here: what it wrote is shown too, and not cleared", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(1000); d.fill(true); await s.type("Needs a cap.");
  await d.elsewhere(PAGE, { words: "Written in the other window.", seen: [""] }); assert.equal(s.field(), "Needs a cap.\n\nWritten in the other window."); await d.pass(3000);
  assert.ok(d.kept().includes("Written in the other window.")); assert.equal(s.field(), "Needs a cap.\n\nWritten in the other window.");
});
test("another window changes the page's words while the worker is asked about the old ones: the new ones are asked about, and open", async t => {
  for (const first of ["before", "after"]) {
    const d = await device(t); await leftOnPage(d, WORDS, ["", WORDS]); const answers: (() => void)[] = [], of: string[] = [], other = `${WORDS} Add a cap.`;
    const s = await d.open({ ask: (k, x) => { if (!x) return d.m.v(k); of.push(x.body); return new Promise(done => answers.push(() => done({ ...d.m.v(k), became: x.body === WORDS ? "same" : "other" }))); } }); await d.pass(1000); assert.deepEqual(of, [WORDS]);
    await d.elsewhere(PAGE, { words: other, seen: ["", WORDS, other] }); assert.deepEqual(of, [WORDS, other]);
    if (first === "before") answers[0]!(); answers[1]!(); await d.pass(100); if (first === "after") answers[0]!(); await d.pass(1000);
    assert.equal(s.field(), other, first); assert.equal(s.writes.length, 0); await d.close();
  }
});
test("words another window goes on typing open the box once: closed, it stays closed", async t => {
  const d = await device(t); await leftOnPage(d, WORDS); const s = await d.open(); await d.pass(1000); await s.press("Close");
  await d.elsewhere(PAGE, { words: `${WORDS} Add`, seen: [""] }); await d.pass(1000); assert.equal(s.field(), undefined); await s.press("Comment"); assert.equal(s.field(), `${WORDS} Add`);
});
