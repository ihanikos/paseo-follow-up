// Two windows of one browser keep their unsent words in the same place, each with a copy of its own (`words-survive-closing`,
// invariant 1465.7): what one types is in the other's box, never under it. Invented data only (acme/app #4417).
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, type Rendered } from "./support/render";

const disk = new Map<string, string>(), g = globalThis as { localStorage?: unknown; addEventListener?: unknown }; let full = false, hear: (e: { key: string | null }) => void = () => undefined;
g.localStorage = { get length() { return disk.size; }, key: (i: number) => [...disk.keys()][i] ?? null, getItem: (k: string) => disk.get(k) ?? null, removeItem: (k: string) => { disk.delete(k); }, setItem: (k: string, v: string) => { if (full) throw new Error("QuotaExceededError"); disk.set(k, v); } };
g.addEventListener = (name: string, f: typeof hear) => { if (name === "storage") hear = f; };
const { forgetKept, readKept, useKept } = await import("../client/kept");
const KEY = "pr-review:acme/app#4417:summary", AT = `follow-up:written:${KEY}`, NONE = null as { words: string } | null;
/** The other window writes, or clears; the browser tells this one. */
const other = (words: string | null) => act(async () => { if (words === null) disk.delete(AT); else disk.set(AT, JSON.stringify({ words })); hear({ key: AT }); });
async function box() { let kept!: ReturnType<typeof useKept<typeof NONE>>, r!: Rendered; const Box = () => { kept = useKept(KEY, NONE); return null; }; await act(async () => { r = create(createElement(Box, null)); }); return { words: () => kept[0]?.words, type: (words: string) => act(async () => { kept[1]({ words }); }), close: () => act(() => r.unmount()) }; }

test("what is typed in one window is in the other's open box, so typing on there takes it along", async () => {
  forgetKept(); const b = await box(); await b.type("The queue"); await other("The queue is never emptied."); assert.equal(b.words(), "The queue is never emptied.");
  await b.type(`${b.words()} And the cap is too low.`); assert.equal(JSON.parse(disk.get(AT)!).words, "The queue is never emptied. And the cap is too low.");
  await other(null); assert.equal(b.words(), undefined, "sent there: nothing is left to send here"); await b.close();
});
test("a box that is closed here finds the other window's words when it opens, not its own older copy", async () => {
  forgetKept(); let b = await box(); await b.type("The queue"); await b.close(); await other("The queue is never emptied."); assert.equal(readKept(KEY, NONE)?.words, "The queue is never emptied."); b = await box(); assert.equal(b.words(), "The queue is never emptied."); await b.close();
});
test("another key, or the whole storage cleared: nothing here changes", async () => {
  forgetKept(); const b = await box(); await b.type("Mine."); await act(async () => { hear({ key: "theme" }); hear({ key: null }); }); assert.equal(b.words(), "Mine."); await b.close();
});
test("words that couldn't be written here are nowhere else: the other window's never replace them", async () => {
  forgetKept(); const b = await box(); full = true; await b.type("Only here."); await other("Theirs."); assert.equal(b.words(), "Only here."); full = false; await b.close(); forgetKept();
});
