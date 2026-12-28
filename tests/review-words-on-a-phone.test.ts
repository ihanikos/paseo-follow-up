// Paseo's phone app has no page storage: the words nobody has yet are in a device settings document there
// (words-survive-closing, invariant 1465.7; client/kept-device.ts). The fake keeps Paseo's own rules: a save names the revision
// it changes and is refused when that moved on, and one that can't be read is an error. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { useEffect, useState } from "react";
import { act, create, createElement } from "./support/render";
import { NOW } from "./support/inbox-pr";
import { A, B, open, real, toasts } from "./support/session-screen";

const sdk = await import("./support/native/plugin-client.mjs" as string) as { settingsHost: { hook(f: unknown): void } };
type Values = { entries: Record<string, string> };
/** The phone's storage row, and the document as the app has it. */
const phone = { row: null as string | null, broken: false, fails: false, running: 0, most: 0, saves: 0, gate: null as Promise<void> | null, /** Paseo's save says no and doesn't throw. */ no: false };
let doc: { status: string; values?: Values; revision?: string } = { status: "loading" }, n = 0; const subs = new Set<() => void>(), tell = () => subs.forEach(f => f());
const wait = globalThis.setTimeout, turn = () => new Promise(r => setImmediate(r));
const load = async () => { await turn(); doc = phone.broken ? { status: "error" } : { status: "ready", values: phone.row ? JSON.parse(phone.row) : { entries: {} }, revision: `r${n}` }; tell(); };
const save = async (values: Values, revision: string) => {
  phone.running++; phone.most = Math.max(phone.most, phone.running); phone.saves++;
  try { await turn(); if (phone.fails) throw new Error("disk full"); if (phone.no) return false; if (revision !== `r${n}`) return false; await phone.gate; phone.row = JSON.stringify(values); n++; doc = { status: "ready", values, revision: `r${n}` }; tell(); return true; } finally { phone.running--; }
};
sdk.settingsHost.hook(() => { const [, draw] = useState(0); useEffect(() => { const f = () => draw(x => x + 1); subs.add(f); return () => { subs.delete(f); }; }, []); return { ...doc, save, reload: load }; });
const { useWordsDevice, deviceDisk } = await import("../client/kept-device"), { forgetKept, readKept, writeKept, keptKeys } = await import("../client/kept");
const Phone = () => { useWordsDevice(); return null; }, KEY = `pr-review:${A}:line:src/a.ts|new|3|sha1`, rest = async () => { await act(async () => { for (let i = 0; i < 30; i++) await new Promise(r => wait(r, 0)); }); };
/** The app opened over what the phone has. */
const start = async (t: TestContext) => { doc = { status: "loading" }; let r!: ReturnType<typeof create>; await act(async () => { r = create(createElement(Phone as never, {})); }); t.after(() => act(() => { r.unmount(); })); return { ready: async () => { await act(load); await rest(); } }; };
const entries = () => (phone.row ? (JSON.parse(phone.row) as Values).entries : {}), said = () => toasts.toastsNow().map(x => x.message);
const clean = async (t: TestContext) => { t.after(async () => { Object.assign(phone, { broken: false, fails: false, no: false, gate: null }); forgetKept(); await rest(); }); for (const x of toasts.toastsNow()) toasts.dismissToast(x.id); };

test("words-survive-closing: a letter is saved at once, one save runs, and only the newest text waits behind it", async t => {
  await clean(t); const s = await start(t); await s.ready(); let go!: () => void; phone.gate = new Promise(r => { go = r; }); phone.saves = phone.most = 0;
  const text = "Why is this read twice?"; for (let i = 1; i <= text.length; i++) { writeKept(KEY, { words: text.slice(0, i) }, null as never); await turn(); }
  assert.equal(phone.saves, 1, "the first letter's is running, no other was begun"); go(); await rest();
  assert.deepEqual([phone.saves, phone.most], [2, 1], "then the newest, not one for each letter"); assert.match(Object.values(entries())[0]!, /read twice\?/);
  writeKept(KEY, null, null); await rest(); assert.deepEqual(entries(), {}, "gone from the phone once nobody needs them");
});
test("typed before the document was read, or after another copy of Follow-up saved: both texts are kept", async t => {
  await clean(t); phone.row = JSON.stringify({ entries: { "follow-up:written:pr-review:x:line:b": JSON.stringify({ words: "From before." }) } }); const s = await start(t);
  writeKept(KEY, { words: "Typed early." }, null as never); await s.ready(); assert.equal(Object.keys(entries()).length, 2); assert.equal((readKept("pr-review:x:line:b", null) as any).words, "From before."); assert.equal(keptKeys("pr-review:x:").length, 1);
  phone.row = JSON.stringify({ entries: { ...entries(), "follow-up:written:pr-review:y:line:c": "7" } }); n++; writeKept(KEY, { words: "Typed later." }, null as never); await rest();
  assert.equal(Object.keys(entries()).length, 3, "theirs stays"); assert.match(JSON.stringify(entries()), /Typed later/);
});
test("a document that can't be read, or a save that fails, is said once and stops nothing", async t => {
  await clean(t); phone.broken = true; const s = await start(t); await s.ready(); writeKept(KEY, { words: "Goes on." }, null as never); assert.equal((readKept(KEY, null) as any).words, "Goes on."); await rest(); assert.ok(said().length >= 1 && said().length <= 2, said().join("; "));
  phone.broken = false; await s.ready(); assert.match(JSON.stringify(entries()), /Goes on/, "and is saved as soon as that works");
  phone.fails = true; const before = said().length; for (const w of ["a", "ab", "abc"]) { writeKept(KEY, { words: w }, null as never); await rest(); } assert.ok(said().length - before <= 1); assert.equal((readKept(KEY, null) as any).words, "abc");
});
test("a document too large to be read back is never written", async () => {
  let saves = 0; const d = deviceDisk(() => ({ status: "ready", values: { entries: {} }, revision: "r", save: async () => { saves++; return true; } })); d.disk.setItem("k", "x".repeat(1_000_000)); await d.flush(); assert.equal(saves, 0); assert.equal(d.disk.getItem("k")!.length, 1_000_000);
});
test("the session is open before the phone's words were read: they come into the box then, and are saved with the worker", async t => {
  await clean(t); const m = real(); m.sum[A] = ""; phone.row = JSON.stringify({ entries: { [`follow-up:written:pr-review:words:old:${A}`]: JSON.stringify({ text: "Half a thought", base: "", at: Date.now() }), [`follow-up:written:pr-review:words:old:${B}`]: "{" } });
  const s = await start(t); let p!: Awaited<ReturnType<typeof open>>; p = await open(t, { ask: k => m.v(k), act: a => m.act(a) }); await p.press("Comment"); assert.equal(p.field(), "");
  phone.row = JSON.stringify({ entries: { [`follow-up:written:pr-review:words:old:${A}`]: JSON.stringify({ text: "Half a thought", base: "", at: Date.now() }) } }); await act(load); await p.settle(); await p.pass(2000);
  assert.equal(p.field(), "Half a thought"); assert.equal(m.sum[A], "Half a thought"); assert.ok(NOW);
});
/** The session over a worker, on a phone or in a browser: the same steps on both. */
const session = async (t: TestContext, dev: "phone" | "web", m = real(), worker: (a: any) => unknown = a => m.act(a)) => {
  await clean(t); phone.row = null; n++; const g = globalThis as { localStorage?: unknown }, h = new Map<string, string>();
  if (dev === "web") { g.localStorage = { get length() { return h.size; }, key: (i: number) => [...h.keys()][i] ?? null, getItem: (k: string) => h.get(k) ?? null, setItem: (k: string, v: string) => { h.set(k, v); }, removeItem: (k: string) => { h.delete(k); } }; t.after(() => { delete g.localStorage; }); }
  await (await start(t)).ready(); const p = await open(t, { ask: k => m.v(k), act: worker }); await rest(); await p.press("Comment");
  /** Real turns and the page's clock, in steps short enough for a loop to show. */
  const live = async (ms: number) => { for (let i = 0; i < ms / 50; i++) { await p.pass(50); for (let k = 0; k < 3; k++) await act(async () => { await turn(); }); } };
  /** Since the last count: questions to the worker, writes to it, saves on the phone. */
  let was = [0, 0, 0]; const count = () => { const now = [p.asked.length, p.writes.length, phone.saves], out = now.map((x, i) => x - was[i]!); was = now; return out as [number, number, number]; };
  count(); return { m, p, live, count };
};
for (const dev of ["web", "phone"] as const) test(`its own saves never start the session over (${dev}): a review that waits, a worker that can't be reached, quick typing`, async t => {
  const most = (what: string, [asks, writes, saves]: [number, number, number], limit: [number, number, number]) => assert.ok(asks <= limit[0] && writes <= limit[1] && saves <= (dev === "phone" ? limit[2] : 0), `${what}: ${asks} asks, ${writes} writes, ${saves} saves`);
  {
    const { m, p, live, count } = await session(t, dev), text = "The lock leaks here.";
    for (let i = 1; i <= 8; i++) { await p.type(text.slice(0, i)); await live(100); } await live(3000); most("eight letters in a second", count(), [1, 2, 14]); assert.equal(m.sum[A], text.slice(0, 8));
    await p.type(text); await live(2000); count(); await p.press("Comment"); await live(7000); assert.equal(m.has[A]!.state, "held"); most("a review that waits", count(), [3, 1, 6]);
    m.send(A); await live(10_000); most("and goes", count(), [4, 1, 6]); assert.deepEqual(dev === "phone" ? entries() : keptKeys("pr-review:words:"), dev === "phone" ? {} : [], "nothing stays on the device"); await p.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  }
  let tries = 0; const { p, live, count } = await session(t, dev, real(), async a => { if (a.op !== "summary") return undefined; if (++tries > 200) return new Promise(() => undefined); await new Promise(r => wait(r, 1)); throw new Error("offline"); });
  await p.type("The lock leaks here."); await live(5000); most("the worker can't be reached", count(), [2, 5, 8]); assert.ok(tries >= 2, "it is tried again");
});
test("what another window or computer's copy really changed is taken over while the session is open, once", async t => {
  const { m, p, live, count } = await session(t, "phone"); const theirs = `follow-up:written:pr-review:words:theirs:${B}`; count();
  phone.row = JSON.stringify({ entries: { [theirs]: JSON.stringify({ text: "From the other copy.", base: "", at: Date.now() }) } }); n++; await act(load); await live(3000);
  assert.equal(m.sum[B], "From the other copy."); assert.deepEqual(entries(), {}, "and off this phone once the worker has it"); const [asks, writes, saves] = count(); assert.ok(asks <= 3 && writes <= 2 && saves <= 6, `${asks} asks, ${writes} writes, ${saves} saves`);
});
for (const how of ["fails", "no", "large"] as const) test(`the phone can't write for a moment (${how}): the next change saves all that is missing`, async t => {
  await clean(t); phone.row = null; n++; await (await start(t)).ready(); const OLD = "pr-review:x:line:old"; writeKept(OLD, { words: "Went since." }, null as never); await rest(); assert.equal(Object.keys(entries()).length, 1);
  phone.saves = 0; if (how !== "large") phone[how] = true; writeKept(KEY, { words: how === "large" ? "x".repeat(1_000_000) : "a" }, null as never); await rest(); writeKept(OLD, null, null); await rest();
  assert.ok(phone.saves <= 6, `it isn't tried on and on: ${phone.saves}`); assert.equal(Object.keys(entries()).length, 1); if (how !== "large") phone[how] = false;
  writeKept(KEY, { words: "ab" }, null as never); await rest(); assert.deepEqual(Object.values(entries()), [JSON.stringify({ words: "ab" })], "the new one is there, and the one that went isn't");
});
