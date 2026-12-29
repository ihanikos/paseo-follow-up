// a-view-reads-the-pictures-it-shows: a workspace view asks only for the pictures on or near the screen, at most four at
// a time, and a thumbnail as a small version. 2026-12-29: a made-up view of 72 pictures (11.9 MB) sent 72 calls at once, on
// every open, and everything else the app asked for waited behind them.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { act, colors, create, createElement } from "./support/render";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";
import { readRgba, writePng, type PngSpec } from "./support/png";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { MediaReads } from "../client/media-reads";
import { smallPng } from "../server/small-png";
import { imageSize } from "../shared/images";
import { Cards, CardsStore } from "../server/cards";
import { smallWidth } from "../shared/card-view";

type Node = { type: unknown; props: Record<string, any> };
type Root = { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };

// ---------- pictures ----------
type Px = PngSpec["sample"];
const noisy: Px = (x, y) => [(x * 7 + y * 13) & 255, (x * y) & 255, (x ^ y) & 255];
const png = (width: number, height: number, colorType: PngSpec["colorType"], sample: Px, more: Partial<PngSpec> = {}) => writePng({ width, height, colorType, sample, ...more });

test("a small version has the picture's shape and colors, for the kinds of PNG a screenshot tool writes", async () => {
  // Left half red, right half blue, over a strip of noise that makes a smaller one worth sending.
  const halves: Px = (x, y) => y < 400 ? (x < 600 ? [200, 20, 20] : [20, 20, 200]) : noisy(x, y);
  const kinds: [string, Buffer][] = [
    ["RGB", png(1200, 700, 2, halves)],
    ["RGBA", png(1200, 700, 6, (x, y) => [...halves(x, y), 255])],
    ["palette", png(1200, 700, 3, (x, y) => [y < 400 ? (x < 600 ? 0 : 1) : 2 + ((x * 31 + y * 17 + x * y) & 63)], { palette: [[200, 20, 20], [20, 20, 200], ...Array.from({ length: 64 }, (_, i) => [i * 4, 255 - i * 4, i] as [number, number, number])] })],
  ];
  for (const [kind, file] of kinds) {
    // A palette holds a pixel in a byte, so its picture has to shrink more to win.
    const w = kind === "palette" ? 240 : 480, small = await smallPng(file, w);
    assert.ok(small, kind); assert.ok(small.length < file.length * 0.8, `${kind}: smaller`);
    const p = readRgba(small);
    assert.deepEqual([p.width, p.height], [w, w * 7 / 12], `${kind}: same shape`);
    assert.deepEqual([p.at(10, 10), p.at(w - 10, 75)], [[200, 20, 20, 255], [20, 20, 200, 255]], `${kind}: its colors stay`);
  }
  const p = readRgba((await smallPng(png(1200, 700, 6, (x, y) => x < 601 ? [255, 255, 255, 0] : [...noisy(x, y), 255]), 480))!);
  assert.equal(p.at(5, 5)[3], 0, "see-through stays see-through"); assert.equal(p.at(470, 5)[3], 255);
  assert.ok(p.at(240, 5)[3] > 0 && p.at(240, 5)[3] < 255, "the edge between is in between");
});

test("a picture that wins nothing, or can't be read, keeps its full version", async () => {
  const file = png(1200, 700, 2, noisy);
  assert.equal(await smallPng(png(500, 300, 2, noisy), 480), null, "already about that small");
  assert.equal(await smallPng(Buffer.from("not a picture"), 480), null);
  assert.equal(await smallPng(file.subarray(0, file.length >> 1), 480), null, "cut off");
});

test("the store makes a small version once, keeps it through a sweep and drops it with its picture", async t => {
  const dir = await tempDir(t, "pictures-"), root = await tempDir(t, "garden-");
  const file = png(1200, 700, 2, noisy); await writeFile(join(root, "bed.png"), file); await writeFile(join(root, "icon.png"), png(40, 40, 2, noisy));
  const cards = new Cards(trackPersistence(dir, new CardsStore(dir)), dir), author = { agentId: "a1", title: "Gardener", root };
  await cards.show("w1", author, { id: "beds", title: "Beds", blocks: [{ type: "media", items: [{ src: "bed.png" }, { src: "icon.png" }] }] });
  const [bed, icon] = ((await cards.list("w1")).cards[0]!.blocks[0] as unknown as { items: { src: { hash: string } }[] }).items.map(i => i.src.hash);
  const [a, b] = await Promise.all([cards.media("w1", bed, 480), cards.media("w1", bed, 480)]);
  assert.equal(a.data, b.data); assert.ok(a.bytes < file.length * 0.8);
  assert.equal(imageSize(Buffer.from(a.data, "base64"))!.width, 480);
  assert.equal((await cards.media("w1", bed)).bytes, file.length, "opened, it is the full picture");
  assert.equal(imageSize(Buffer.from((await cards.media("w1", icon, 480)).data, "base64"))!.width, 40);
  assert.deepEqual(await cards.sizes((await cards.list("w1")).cards), { [bed]: [1200, 700], [icon]: [40, 40] }, "each picture's own size, for the view to keep its place");
  const small = async () => (await readdir(join(dir, "cards-media"))).filter(n => n.includes(".w480.")).length;
  assert.equal(await small(), 2); await cards.sweep(); assert.equal(await small(), 2, "a sweep keeps them");
  await cards.forget(new Set()); assert.deepEqual(await readdir(join(dir, "cards-media")), [], "they go with their picture");
});

// ---------- the line ----------
test("reads go four at a time, one nobody shows any more leaves the line, and what was read is kept by size", async () => {
  const open: (() => void)[] = [], asked: string[] = [];
  const reads = new MediaReads(4, 25);
  const hold = (k: string) => reads.hold(k, () => { asked.push(k); return new Promise(r => open.push(() => r("x".repeat(10)))); });
  const held = ["a", "b", "c", "d", "e", "f"].map(hold);
  assert.deepEqual(asked, ["a", "b", "c", "d"]);
  held[4].release(); open.shift()!(); await held[0].promise; await until(() => asked.length === 5, "the next one starts");
  assert.deepEqual(asked, ["a", "b", "c", "d", "f"], "e left the line");
  while (open.length) open.shift()!(); await Promise.all([1, 2, 3, 5].map(i => held[i].promise));
  held.forEach(h => h.release()); held.forEach(h => h.release());
  const kept = ["a", "b", "c", "d", "f"].filter(k => reads.peek(k));
  assert.equal(kept.length, 2, "only what fits is kept once nobody shows it"); assert.ok(kept.includes("f"), "the last one shown stays");
  const before = asked.length; await hold("f").promise; assert.equal(asked.length, before, "a kept one isn't asked for again");
});

// ---------- the view ----------
const { Platform } = await import("./support/native/react-native.mjs" as string) as { Platform: { OS: string } };
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: never) => unknown } };
const { MediaBlock } = await import("../client/card-blocks");
const { useCards } = await import("../client/card-data");
const theme = new Proxy({ colors }, { get: (tt, k) => (k in tt ? tt[k as keyof typeof tt] : colors) }) as never;

/** A browser whose observers the test answers; `seen(n, true)` brings the nth watched element near the screen. */
function screen(t: { after(f: () => void): void }) {
  const saved = Platform.OS, g = globalThis as { IntersectionObserver?: unknown }, had = g.IntersectionObserver, watchers: ((v: boolean) => void)[] = [];
  Platform.OS = "web";
  g.IntersectionObserver = class { constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {} observe() { watchers.push(v => this.cb([{ isIntersecting: v }])); } disconnect() {} };
  t.after(() => { Platform.OS = saved; g.IntersectionObserver = had; });
  return watchers;
}
const block = (src: object, layout: string) => createElement(MediaBlock, { block: { type: "media", id: "b1", layout, items: [{ src }] } as never, ctx: { workspaceId: "w1", theme, width: 440, compact: false } as never });
const leaf = (n: number) => ({ hash: n.toString(16).padStart(64, "a"), mime: "image/png", bytes: 9, name: `petal-${n}.png`, path: `petal-${n}.png` });
const drawn = () => new Promise(r => setImmediate(r));

test("a picture that was missing and is there when the card is shown again is read and drawn", async t => {
  for (const layout of ["grid", "single"]) {
    const watchers = screen(t); let asked = 0;
    rpc.reply = () => { asked++; return { mime: "image/png", data: "AAAA", bytes: 3 }; };
    let r!: Root; await act(() => { r = create(block({ missing: "no such file", name: "petal.png" }, layout), { createNodeMock: () => ({}) }); });
    await act(() => { for (const w of watchers) w(false); });
    await act(() => { (r as unknown as { update(el: unknown): void }).update(block(leaf(layout.length), layout)); });
    await act(async () => { for (const w of watchers) w(true); await drawn(); }); await act(async () => { await drawn(); });
    assert.equal(asked, 1, layout); assert.equal(r.root.findAll(n => n.type === "Image").length, 1, `${layout}: drawn, not a spinner for good`);
    await act(() => { r.unmount(); });
  }
});

test("a picture nobody has read yet already has its height, so what is below it stays where it is", async t => {
  screen(t); const src = leaf(77);
  rpc.reply = name => name === "follow.cards" ? { cards: [{ id: "c1" }], removed: [], sizes: { [src.hash]: [1200, 300] } } : new Promise(() => undefined);
  const View = () => useCards("w1", [{ id: "c1", updatedAt: "2031-04-02T08:00:00.000Z" }]).cards.length ? block(src, "single") : null;
  let r!: Root; const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(View, null)), { createNodeMock: () => ({}) }); });
  const box = () => r.root.findAll(n => n.type === "Pressable").map(n => { const st = n.props.style as unknown; return ([typeof st === "function" ? st({ pressed: false }) : st].flat(9) as ({ width: number; height: number } | null)[])[0]!; })[0];
  await until(async () => { await act(async () => { await drawn(); }); return !!box(); }, "the card");
  assert.equal(box()!.height / box()!.width, 300 / 1200, "the picture's own shape, before any byte of it");
  await act(() => { r.unmount(); }); client.clear();
});

test("opening a workspace with 90 pictures starts at most 4 reads, and none for what is far below the screen", async t => {
  const saved = Platform.OS, g = globalThis as { IntersectionObserver?: unknown }, had = g.IntersectionObserver;
  Platform.OS = "web"; const watchers: ((v: boolean) => void)[] = [];
  g.IntersectionObserver = class { constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {} observe() { watchers.push(v => this.cb([{ isIntersecting: v }])); } disconnect() {} };
  let now = 0, most = 0; const asked: { hash: string; width?: number }[] = [], answer: (() => void)[] = [];
  rpc.reply = (_name, input: { hash: string; width?: number }) => { asked.push(input); most = Math.max(most, ++now); return new Promise(r => answer.push(() => { now--; r({ mime: "image/png", data: "AAAA", bytes: 3 }); })); };
  const items = Array.from({ length: 90 }, (_, i) => ({ src: { hash: i.toString(16).padStart(64, "0"), mime: "image/png", bytes: 9, name: `leaf-${i}.png`, path: `leaf-${i}.png` } }));
  let r!: Root;
  await act(() => { r = create(createElement("View", null, ...items.map((it, i) => createElement(MediaBlock, { key: i, block: { type: "media", id: `b${i}`, layout: "grid", items: [it] } as never, ctx: { workspaceId: "w1", theme, width: 440, compact: false } as never }))), { createNodeMock: () => ({}) }); });
  t.after(() => { r.unmount(); Platform.OS = saved; g.IntersectionObserver = had; });
  assert.equal(watchers.length, 90); assert.equal(asked.length, 0, "nothing before the browser says what is on screen");
  await act(() => { watchers.forEach((w, i) => w(i < 9)); });
  assert.equal(asked.length, 4);
  for (let i = 0; i < 20 && answer.length; i++) await act(async () => { answer.shift()!(); await new Promise(r => setImmediate(r)); });
  assert.equal(asked.length, 9, "the nine on screen, and no other"); assert.equal(most, 4);
  assert.deepEqual([...new Set(asked.map(a => a.width))], [480], "a grid's picture is read small");
  assert.equal(r.root.findAll(n => n.type === "Image").length, 9);
});

test("a picture is never read smaller than the screen draws it", () => {
  assert.equal(smallWidth(200, 2), 480); assert.equal(smallWidth(240, 2), 480); assert.equal(smallWidth(241, 2), 960); assert.equal(smallWidth(480, 2), 960); assert.equal(smallWidth(481, 2), undefined); assert.equal(smallWidth(480, 1), 480);
});
