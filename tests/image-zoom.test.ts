// an-opened-image-zooms (invariant 1405.2): an image opened over the window zooms with two fingers and moves with one,
// in every viewer, on Android as on iOS. 2026-12-25, a user report: on Android an opened image couldn't be zoomed. The
// viewer leaned on ScrollView's own zoom, which React Native has on iOS only, and a card's viewer had none at all.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { MAX_ZOOM, moveZoom, NO_ZOOM, type Point } from "../shared/image-zoom";

const { Dimensions, Platform, StatusBar } = await import("./support/native/react-native.mjs" as string) as { Dimensions: { get(of: string): { width: number; height: number } }; Platform: { OS: string }; StatusBar: { currentHeight?: number } };
const { MediaViewer } = await import("../client/card-viewer");
const { ImageViewer } = await import("../client/image-viewer");
const { Zoomable } = await import("../client/zoomable");

// ---------- the maths ----------
const phone = Dimensions.get("window");
const place = { center: { x: 195, y: 422 }, size: { width: 300, height: 600 }, room: { width: 390, height: 777 } };
const from = (view = NO_ZOOM, ...touches: Point[]) => ({ view, touches });

test("two fingers moving apart zoom around the point between them", () => {
  const v = moveZoom(from(NO_ZOOM, { x: 145, y: 422 }, { x: 245, y: 422 }), [{ x: 95, y: 422 }, { x: 295, y: 422 }], place);
  assert.deepEqual(v, { scale: 2, x: 0, y: 0 });
  // Off centre: the spot under the fingers (50 right of and 100 below the middle) stays under them.
  const off = moveZoom(from(NO_ZOOM, { x: 195, y: 522 }, { x: 295, y: 522 }), [{ x: 145, y: 522 }, { x: 345, y: 522 }], place);
  assert.equal(off.scale, 2); assert.equal(place.center.x + off.x + 2 * 50, 245); assert.equal(place.center.y + off.y + 2 * 100, 522);
});
test("an image never gets smaller than it opened, nor larger than the limit", () => {
  assert.deepEqual(moveZoom(from(NO_ZOOM, { x: 95, y: 422 }, { x: 295, y: 422 }), [{ x: 190, y: 422 }, { x: 200, y: 422 }], place), NO_ZOOM);
  assert.equal(moveZoom(from(NO_ZOOM, { x: 190, y: 422 }, { x: 200, y: 422 }), [{ x: 0, y: 422 }, { x: 390, y: 422 }], place).scale, MAX_ZOOM);
  // Two fingers reported at one spot never divide by nothing.
  assert.ok(Number.isFinite(moveZoom(from(NO_ZOOM, { x: 1, y: 1 }, { x: 1, y: 1 }), [{ x: 1, y: 1 }, { x: 9, y: 9 }], place).scale));
});
test("one finger moves a zoomed image to its edges and no further, and never an image at its own size", () => {
  const at2 = { scale: 2, x: 0, y: 0 };
  assert.deepEqual(moveZoom(from(at2, { x: 100, y: 100 }), [{ x: 133, y: 60 }], place), { scale: 2, x: 33, y: -40 });
  assert.deepEqual(moveZoom(from(at2, { x: 100, y: 100 }), [{ x: 5000, y: -5000 }], place), { scale: 2, x: (600 - 390) / 2, y: -(2 * 600 - 777) / 2 });
  assert.deepEqual(moveZoom(from(NO_ZOOM, { x: 100, y: 100 }), [{ x: 200, y: 300 }], place), NO_ZOOM);
});

// ---------- the viewers on a phone ----------
const image = { url: "data:image/png;base64,AA==", label: "Order page", width: 390, aspect: 0.5 };
const src = (k: string) => ({ hash: k.repeat(64), name: "order.png" });
const two = { items: [{ src: src("a"), label: "Order page" }, { src: src("c"), label: "Basket" }], index: 0 };
const pair = { items: [{ src: src("a"), before: src("b"), label: "Order page" }], index: 0 };
type T = { after(f: () => void): void };
async function render(t: T, os: string, el: () => unknown) {
  const was = Platform.OS; Platform.OS = os; StatusBar.currentHeight = 40;
  t.after(() => { Platform.OS = was; });
  let r!: Rendered;
  await act(() => { r = create(el()); });
  await act(async () => { await new Promise(f => setTimeout(f, 0)); });
  t.after(() => r.unmount());
  // The phone's own layout: the layer fills the window and the picture is 300x600 in it.
  const layer = r.root.findAll(n => typeof n.type === "string" && typeof n.props.onResponderMove === "function")[0];
  if (layer) await act(() => {
    layer.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, ...phone } } });
    moved(r).props.onLayout({ nativeEvent: { layout: { x: 45, y: 117, width: 300, height: 600 } } });
  });
  return r;
}
const moved = (r: Rendered): TestNode => r.root.findAll(n => n.type === "AnimatedView" && Array.isArray(n.props.style?.transform))[0]!;
const zoomOf = (r: Rendered) => { const [x, y, s] = moved(r).props.style.transform; return { x: x.translateX.v, y: y.translateY.v, scale: s.scale.v }; };
const layerOf = (r: Rendered) => r.root.findAll(n => typeof n.type === "string" && typeof n.props.onResponderMove === "function")[0]!;
const ev = (...at: [number, number][]) => ({ nativeEvent: { pageX: at[0]?.[0] ?? 0, pageY: at[0]?.[1] ?? 0, touches: at.map(([pageX, pageY], identifier) => ({ pageX, pageY, identifier })) } });
const up = (x: number, y: number) => ({ nativeEvent: { pageX: x, pageY: y, touches: [] } });
async function pinch(r: Rendered) {
  await act(() => { const l = layerOf(r).props; l.onResponderGrant(ev([150, 400])); l.onResponderMove(ev([150, 400], [250, 400])); l.onResponderMove(ev([100, 400], [300, 400])); });
}

for (const [name, el] of [
  ["the notes and attached-image viewer", (onClose: () => void) => createElement(ImageViewer, { image, onClose })],
  ["a card's viewer", (onClose: () => void) => createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose })],
] as const) {
  test(`Android, ${name}: a pinch zooms, one finger then moves it, and neither closes it`, async t => {
    let closed = 0;
    const r = await render(t, "android", () => el(() => { closed++; }));
    assert.equal(layerOf(r).props.onStartShouldSetResponder(), true);
    await pinch(r);
    assert.equal(zoomOf(r).scale, 2);
    const before = zoomOf(r);
    // One finger lifts and the other carries on: the image moves on from where it is, without a jump.
    await act(() => { const l = layerOf(r).props; l.onResponderMove(ev([300, 400])); });
    assert.deepEqual(zoomOf(r), before, "no jump as a finger lifts");
    await act(() => { const l = layerOf(r).props; l.onResponderMove(ev([320, 433])); l.onResponderRelease(up(320, 433)); });
    assert.deepEqual(zoomOf(r), { scale: 2, x: before.x + 20, y: before.y + 33 });
    assert.equal(closed, 0, "letting go of a pinch or a drag is not a tap");
  });
}

test("Android: a tap still closes the notes viewer; in a card's viewer only a tap outside the image does", async t => {
  let closed = 0;
  const tap = async (r: Rendered, x: number, y: number) => act(() => { const l = layerOf(r).props; l.onResponderGrant(ev([x, y])); l.onResponderRelease(up(x + 2, y)); });
  const notes = await render(t, "android", () => createElement(ImageViewer, { image, onClose() { closed++; } }));
  await tap(notes, 200, 400); assert.equal(closed, 1);
  const card = await render(t, "android", () => createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() { closed++; } }));
  await tap(card, 200, 400); assert.equal(closed, 1, "on the image");
  await tap(card, 10, 760); assert.equal(closed, 2, "beside it");
});

test("Android: the next image opens at its own size", async t => {
  const r = await render(t, "android", () => createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() {} }));
  await pinch(r); assert.equal(zoomOf(r).scale, 2);
  await act(() => { r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === "Next")[0]!.props.onPress(); });
  assert.equal(zoomOf(r).scale, 1);
});

test("Android: holding a pair still shows the other side, and a pinch never flips it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const was = Platform.OS; Platform.OS = "android"; t.after(() => { Platform.OS = was; });
  let r!: Rendered;
  await act(() => { r = create(createElement(MediaViewer, { viewed: pair, workspaceId: "ws-1", theme, onClose() {} })); });
  t.after(() => r.unmount());
  const tag = () => r.root.findAll(n => n.type === "Text" && (n.props.children === "Before" || n.props.children === "After")).map(n => n.props.children)[0];
  assert.equal(tag(), "After");
  await act(() => { layerOf(r).props.onResponderGrant(ev([200, 400])); t.mock.timers.tick(200); });
  assert.equal(tag(), "Before", "held");
  await act(() => { layerOf(r).props.onResponderRelease(up(200, 400)); });
  assert.equal(tag(), "After", "let go");
  await act(() => { layerOf(r).props.onResponderGrant(ev([200, 400])); layerOf(r).props.onResponderMove(ev([200, 400], [250, 400])); t.mock.timers.tick(400); });
  assert.equal(tag(), "After", "two fingers zoom, they don't hold");
});

// The four below: a review of this change, 2026-12-25.
test("Android: a second finger that lands and rests ends the hold at once, and one still waiting", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const was = Platform.OS; Platform.OS = "android"; t.after(() => { Platform.OS = was; });
  const held: boolean[] = [];
  let r!: Rendered;
  await act(() => { r = create(createElement(Zoomable, { top: 0, bottom: 0, onTap() {}, onHold: (h: boolean) => { held.push(h); }, children: null })); });
  t.after(() => r.unmount());
  // React Native tells of every finger that lands as a start, the first one too, right after the grant.
  const land = (...at: [number, number][]) => layerOf(r).props.onResponderStart?.(ev(...at));
  await act(() => { layerOf(r).props.onResponderGrant(ev([200, 400])); land([200, 400]); t.mock.timers.tick(100); land([200, 400], [250, 400]); t.mock.timers.tick(400); });
  assert.deepEqual(held, [], "two fingers down before the hold began");
  await act(() => { layerOf(r).props.onResponderRelease(up(200, 400)); layerOf(r).props.onResponderGrant(ev([200, 400])); land([200, 400]); t.mock.timers.tick(200); });
  assert.deepEqual(held, [true], "one finger still holds");
  await act(() => { land([200, 400], [250, 400]); });
  assert.deepEqual(held, [true, false]);
});

test("Android: a finger that lifts and lands elsewhere starts anew, and a pinch counts from where its finger landed", async t => {
  const r = await render(t, "android", () => createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() {} }));
  const l = () => layerOf(r).props;
  await act(() => { l().onResponderGrant(ev([150, 400])); l().onResponderStart(ev([150, 400])); l().onResponderStart(ev([150, 400], [250, 400])); l().onResponderMove(ev([100, 400], [300, 400])); });
  assert.equal(zoomOf(r).scale, 2, "the first move counts");
  const was = zoomOf(r);
  // No move comes between the lift and the landing: there are two fingers before and after, but not the same two.
  await act(() => { l().onResponderStart(ev([100, 400], [119, 400])); });
  assert.deepEqual(zoomOf(r), was);
  await act(() => { l().onResponderMove(ev([100, 400], [119, 400])); });
  assert.deepEqual(zoomOf(r), was);
});

test("Android: a hold ends with the callback it began with, though the viewer stopped taking holds meanwhile", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const was = Platform.OS; Platform.OS = "android"; t.after(() => { Platform.OS = was; });
  const held: boolean[] = []; const layer = (onHold?: (h: boolean) => void) => createElement(Zoomable, { top: 0, bottom: 0, onTap() {}, onHold, children: null });
  let r!: Rendered;
  await act(() => { r = create(layer(h => { held.push(h); })); });
  t.after(() => r.unmount());
  await act(() => { layerOf(r).props.onResponderGrant(ev([200, 400])); t.mock.timers.tick(200); });
  await act(() => { r.update(layer()); }); // a tablet turned to where the pair shows side by side
  await act(() => { layerOf(r).props.onResponderRelease(up(200, 400)); });
  assert.deepEqual(held, [true, false]);
});

test("Android: a zoomed image stays in its room when its size changes, and a hold gives the place back", async t => {
  const r = await render(t, "android", () => createElement(MediaViewer, { viewed: pair, workspaceId: "ws-1", theme, onClose() {} }));
  const sized = (width: number, height: number) => act(() => { moved(r).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }); });
  await pinch(r);
  await act(() => { const l = layerOf(r).props; l.onResponderMove(ev([300, 400])); l.onResponderMove(ev([5000, 400])); l.onResponderRelease(up(5000, 400)); });
  const corner = zoomOf(r); assert.ok(corner.x > 0);
  await sized(300, 600); assert.deepEqual(zoomOf(r), corner, "the same size changes nothing");
  // Held: the other side is narrower, and letting go shows this one where it was.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(() => { layerOf(r).props.onResponderGrant(ev([200, 400])); t.mock.timers.tick(200); });
  await sized(90, 600); assert.equal(zoomOf(r).x, 0, "narrower than the room: back in the middle");
  await act(() => { layerOf(r).props.onResponderRelease(up(200, 400)); });
  await sized(300, 600); assert.deepEqual(zoomOf(r), corner, "given back");
  // Switched for good: a drag then starts from what is on the screen.
  await sized(90, 600); await sized(300, 600); assert.equal(zoomOf(r).x, 0);
});

test("iOS: every viewer zooms with the platform's own zoom", async t => {
  for (const el of [createElement(ImageViewer, { image, onClose() {} }), createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() {} })]) {
    const r = await render(t, "ios", () => el);
    assert.equal(r.root.findAll(n => n.type === "ScrollView" && n.props.maximumZoomScale === MAX_ZOOM).length, 1);
    assert.ok(r.root.findAll(n => n.type === "ScrollView" && n.props.maximumZoomScale)[0]!.findAll(n => n.type === "Image" || n.type === "ActivityIndicator").length, "the picture is inside it");
  }
});

test("the X and the moves stay above a zoomed image", async t => {
  const r = await render(t, "android", () => createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() {} }));
  const order = r.root.findAll(n => typeof n.type === "string" && (typeof n.props.onResponderMove === "function" || ["Close", "Next"].includes(n.props.accessibilityLabel)));
  assert.equal(typeof order[0]!.props.onResponderMove, "function", "the zoom layer is drawn first, so everything after it is on top");
  assert.equal(order.length, 3);
});

// The guard for the next one: ScrollView's zoom does nothing on Android, so only the shared layer may use it.
test("no client file zooms with ScrollView's own zoom but the shared layer", async () => {
  const dir = join(import.meta.dirname, "..", "client"); const found: string[] = [];
  for (const f of (await readdir(dir, { recursive: true })).filter(f => /\.tsx$/.test(f) && f !== "zoomable.tsx")) if (/maximumZoomScale/.test(await readFile(join(dir, f), "utf8"))) found.push(f);
  assert.deepEqual(found, [], "maximumZoomScale works on iOS only: draw the image in Zoomable (client/zoomable.tsx)");
});

// Seen in this fix's own renders: zoomed in, a bright image lay under the X, white on white.
test("the X reads on a bright image zoomed under it", async t => {
  for (const os of ["android", "ios"]) for (const [label, el] of [["Close image", createElement(ImageViewer, { image, onClose() {} })], ["Close", createElement(MediaViewer, { viewed: pair, workspaceId: "ws-1", theme, onClose() {} })]] as const) {
    const r = await render(t, os, () => el);
    const x = r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label && n.props.accessibilityRole === "button")[0]!;
    let row = x.parent!; while (row.type !== "View") row = row.parent!; // a card's X sits on its title row's band
    const backs = [x.props.style({ pressed: false }).backgroundColor, row.props.style?.backgroundColor].map(c => Number(/^rgba\(0,0,0,(0\.\d+)\)$/.exec(String(c))?.[1] ?? 0));
    assert.ok(Math.max(...backs) >= 0.6, `${os}, ${label}: ${backs}`);
  }
});

test("an image opens under the X and the title, clear of the status bar too", async t => {
  for (const el of [createElement(ImageViewer, { image, onClose() {} }), createElement(MediaViewer, { viewed: two, workspaceId: "ws-1", theme, onClose() {} })]) {
    const r = await render(t, "android", () => el);
    assert.ok(layerOf(r).props.style.paddingTop >= 40 + 52, `a 40 px bar and a 52 px row: ${layerOf(r).props.style.paddingTop}`);
  }
});
