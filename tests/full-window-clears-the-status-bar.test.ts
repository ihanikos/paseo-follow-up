// a-full-window-layer-clears-the-status-bar (invariant 1405): a layer that covers the window starts at the very top of
// the screen on a phone (React Native draws its Modal edge to edge there), so whatever it puts at the top starts below
// the status bar or the notch. 2026-12-25, a user report: on Android the image viewer's X sat under the status bar and
// couldn't be tapped.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, colors, create, createElement, theme, type Rendered, type TestNode } from "./support/render";

const { Dimensions, Platform, StatusBar } = await import("./support/native/react-native.mjs" as string) as { Dimensions: { get(of: string): { width: number; height: number } }; Platform: { OS: string; isPad?: boolean }; StatusBar: { currentHeight?: number } };
const { MediaViewer } = await import("../client/card-viewer");
const { ImageViewer } = await import("../client/image-viewer");
const { WideDialog } = await import("../client/dialog-frame");

const phone = Dimensions.get("window");
const flat = (n: TestNode) => {
  const s = typeof n.props.style === "function" ? n.props.style({ pressed: false }) : n.props.style;
  return [s].flat(Infinity).filter(Boolean).reduce((a: object, b: object) => ({ ...a, ...b }), {}) as { top?: number; paddingTop?: number; marginTop?: number; position?: string; height?: number };
};
/** How far below the screen's top a node starts at the least: its own top and margin, and every top and padding above it. */
function clearOf(n: TestNode): number {
  let y = 0; let padded = true;
  for (let p: TestNode | null = n; p; p = p.parent) {
    if (typeof p.type !== "string") continue;
    const s = flat(p);
    if (p !== n && padded) y += s.paddingTop ?? 0;
    y += (s.top ?? 0) + (s.marginTop ?? 0);
    padded = s.position !== "absolute"; // a parent's padding never moves an absolute child
  }
  return y;
}
const pressable = (r: Rendered, label: string) => r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label && n.props.accessibilityRole === "button")[0]!;
const image = { url: "data:image/png;base64,AA==", label: "Order page", width: 400, aspect: 0.5 };
const draw = { boxes: [], color: "#ff0000", composer: () => null };
const viewed = { items: [{ src: { hash: "a".repeat(64), name: "order.png" }, label: "Order page" }], index: 0 };

async function render(t: { after(f: () => void): void }, el: unknown) {
  let r!: Rendered;
  await act(() => { r = create(el); });
  t.after(() => r.unmount());
  return r;
}
function on(t: { after(f: () => void): void }, os: string, height?: number) {
  const was = { os: Platform.OS, pad: Platform.isPad, height: StatusBar.currentHeight };
  Platform.OS = os; Platform.isPad = false; StatusBar.currentHeight = height;
  t.after(() => { Platform.OS = was.os; Platform.isPad = was.pad; StatusBar.currentHeight = was.height; });
}

for (const [os, height, least] of [["android", 41, 41], ["ios", undefined, 54]] as const) {
  test(`${os}: every image viewer's X sits below the status bar`, async t => {
    on(t, os, height);
    const viewer = await render(t, createElement(ImageViewer, { image, onClose() {} }));
    assert.ok(clearOf(pressable(viewer, "Close image")) >= least, `the notes and attached-image viewer: ${clearOf(pressable(viewer, "Close image"))}`);
    const media = await render(t, createElement(MediaViewer, { viewed, workspaceId: "ws-1", theme, onClose() {} }));
    assert.ok(clearOf(pressable(media, "Close")) >= least, `a card's viewer: ${clearOf(pressable(media, "Close"))}`);
  });

  test(`${os}: drawing on an image keeps its X, its hint and the picture below the status bar`, async t => {
    on(t, os, height);
    const r = await render(t, createElement(ImageViewer, { image, draw, onClose() {} }));
    await act(() => { pressable(r, "Comment").props.onPress(); });
    assert.ok(clearOf(pressable(r, "Close image")) >= least, "the X");
    const hint = r.root.findAll(n => n.type === "Text" && n.props.children === "Drag to draw a box")[0]!;
    assert.ok(clearOf(hint) >= least, "the hint");
    const picture = r.root.findAll(n => n.type === "Image")[0]!;
    assert.ok(clearOf(picture) >= least + 52, "the picture, under the X");
    // The room the bar takes comes off the picture, so the moves under it stay clear of it.
    assert.ok(clearOf(picture) + flat(picture).height! <= phone.height - 86, "the picture ends above the moves at the bottom");
  });

  test(`${os}: a dialog of our own on a tablet starts below the status bar`, async t => {
    on(t, os, height);
    const r = await render(t, createElement(WideDialog, { theme: { colors }, title: "Order page", open: true, onClose() {}, width: 700, footer: null, children: null }));
    assert.ok(clearOf(r.root.findAll(n => n.type === "View" && n.props.role === "dialog")[0]!) >= least);
  });
}

test("Android before its status bar was measured: the usual height, never none", async t => {
  on(t, "android", 0);
  const r = await render(t, createElement(ImageViewer, { image, onClose() {} }));
  assert.ok(clearOf(pressable(r, "Close image")) >= 24);
});

// The home-screen web app draws under the status bar too: Paseo's page asks for viewport-fit=cover with a see-through bar.
test("the web reads its own inset, and a plain browser window adds nothing", async t => {
  on(t, "web");
  const g = globalThis as { document?: unknown; getComputedStyle?: unknown };
  const was = { document: g.document, style: g.getComputedStyle };
  t.after(() => { g.document = was.document; g.getComputedStyle = was.style; });
  const { readTopInset } = await import("../client/kit");
  let left = 0; let css = "";
  g.document = { createElement: () => ({ style: { set cssText(v: string) { css = v; } }, remove() { left--; } }), body: { appendChild() { left++; } } };
  g.getComputedStyle = () => ({ paddingTop: "47px" });
  assert.equal(readTopInset(phone), 47);
  assert.match(css, /env\(safe-area-inset-top/); assert.equal(left, 0, "the probe never stays on the page");
  g.getComputedStyle = () => ({ paddingTop: "0px" });
  assert.equal(readTopInset({ width: 1440, height: 757 }), 0);
});

// The guard for the next one: whoever draws a layer of its own asks for the top inset too.
const NO_TOP: Record<string, string> = {
  "layer.tsx": "the shared Modal itself",
  "full-window.tsx": "the shared full-window Modal itself; what is drawn in it clears the bar",
  "pr-link.tsx": "the hover preview, placed beside its link; only a mouse opens it",
};
test("every client file that draws a layer over the window clears the status bar", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const missing: string[] = [];
  for (const f of (await readdir(dir)).filter(f => /\.tsx$/.test(f))) {
    const src = await readFile(join(dir, f), "utf8");
    if (/<(Layer|FullWindow)\b/.test(src) && !/useTopInset\(\)/.test(src) && !NO_TOP[f]) missing.push(f);
  }
  assert.deepEqual(missing, [], "start what the layer puts at the top below useTopInset() (client/kit.tsx), or list the file in NO_TOP with why");
});
