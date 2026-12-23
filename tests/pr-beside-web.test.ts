// The panel beside a view on the web (`a-pr-opens-beside-its-context`, client/pr-panel.tsx): what it does to the page's
// history and to the view's scrolls. A small stand-in for the browser: a history the router shares, scrollers, one
// popstate at a time. The real browser runs the same rules in scripts/shots/pr-in-place.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";

const { Platform } = await import("./support/native/react-native.mjs" as string);
Platform.OS = "web";
const { useEffect, useRef } = await import("react");
const { displayValues, publishDisplay } = await import("../client/display-store");
const { dockPlace } = await import("../shared/pr-panel");
publishDisplay({ ...displayValues(), enable_pr_beside: true } as never);

type Entry = { state: Record<string, unknown> | null; href: string };
type Listener = (e: { type: string; stopImmediatePropagation(): void }) => void;
class Page {
  entries: Entry[] = [{ state: { id: "home" }, href: "https://app/home" }]; at = 0;
  listeners = new Map<string, Set<Listener>>();
  /** What the router heard: a pop the panel kept to itself never reaches it. */
  routed: string[] = [];
  innerWidth = 1440;
  document = { activeElement: null, querySelectorAll: () => [] };
  history: { readonly state: Entry["state"]; pushState(s: Entry["state"], t: string, u: string): void; back(): void };
  location: { readonly href: string };
  constructor() {
    const self = this;
    this.history = { get state() { return self.entries[self.at]!.state; }, pushState(state, _t, href) { self.entries = [...self.entries.slice(0, self.at + 1), { state, href }]; self.at++; },
      /* a browser goes back a moment later, from wherever the page is by then */ back() { setTimeout(() => { if (!self.at) return; self.at--; self.fire("popstate"); }, 5); } };
    this.location = { get href() { return self.entries[self.at]!.href; } };
  }
  addEventListener(t: string, f: Listener) { (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(f); }
  removeEventListener(t: string, f: Listener) { this.listeners.get(t)?.delete(f); }
  fire(type: string) { let stopped = false; for (const f of [...this.listeners.get(type) ?? []]) { f({ type, stopImmediatePropagation() { stopped = true; } }); if (stopped) return; } if (type === "popstate") this.routed.push(this.location.href); }
  navigate(href: string) { this.history.pushState({ id: href }, "", href); }
}
const tick = (ms = 20) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

/** A scroller in the view, and the view's root holding it. */
const scroller = (top: number) => ({ scrollTop: top, scrollLeft: 0 });
const rootOf = (scrollers: unknown[], at = { left: 0, width: 1160 }) => ({ at, isConnected: true, getClientRects: () => [1], getBoundingClientRect: () => ({ left: at.left, right: at.left + at.width, top: 0, width: at.width }), contains: () => false, querySelectorAll: () => scrollers, compareDocumentPosition: () => 0, focus() {}, addEventListener() {}, removeEventListener() {} });

/** Runs `body` on a fresh page; each `copy()` is one host's Follow-up, its own module, with a view on screen. */
let copies = 0;
async function onPage(body: (page: Page, copy: (scrollers?: unknown[], at?: { left: number; width: number }) => Promise<{ panel: typeof import("../client/pr-panel"); shown(): number; view: Rendered; also(scrollers: unknown[]): Promise<void>; resize(width: number): Promise<void> }>) => Promise<void>) {
  const page = new Page(); const g = globalThis as Record<string | symbol, unknown>;
  const put = ["addEventListener", "removeEventListener", "innerWidth", "document", "history", "location"] as const;
  const was = put.map(k => Object.getOwnPropertyDescriptor(g, k));
  for (const k of put) { const v = page[k] as unknown; Object.defineProperty(g, k, { configurable: true, writable: true, value: typeof v === "function" ? (v as () => void).bind(page) : v }); }
  delete g[Symbol.for("paseo-follow-up.pr-panel")];
  const views: Rendered[] = [];
  try {
    await body(page, async (scrollers = [], at = { left: 0, width: 1160 }) => {
      const panel = await import(`../client/pr-panel?copy=${++copies}` as string) as typeof import("../client/pr-panel");
      let laid!: (width: number) => void;
      function Surface({ root }: { root: ReturnType<typeof rootOf> }) { const frame = useRef(root); const room = panel.usePrRoom(frame, theme); laid = room.onLayout!; return createElement("View", { testID: "surface", content: room.content }, room.panel as never); }
      const mount = async (within: unknown[]) => { let view!: Rendered; await act(async () => { view = create(createElement(Surface, { root: rootOf(within, within === scrollers ? at : undefined) })); }); views.push(view); return view; };
      const view = await mount(scrollers);
      // `also`: another view of the same copy, on screen beside the first. `resize`: the first view gets another width.
      return { panel, view, also: async within => { const first = laid; await mount(within); laid = first; }, resize: width => act(async () => { at.width = width; laid(width); }), shown: () => view.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel").length };
    });
  } finally {
    await act(async () => { for (const v of views) v.unmount(); }); await tick(450);
    put.forEach((k, i) => { const d = was[i]; if (d) Object.defineProperty(g, k, d); else delete g[k]; });
  }
}
const content = (label: string) => ({ label, draw: () => null });
const open = (panel: typeof import("../client/pr-panel"), label = "Pull request #142") => act(async () => { assert.ok(panel.openPanel(content(label))); });

test("a scroll the developer made beside the panel stays, and one the panel's layout moved goes back", async () => {
  await onPage(async (_page, copy) => {
    const question = scroller(120), list = scroller(300), still = scroller(40);
    const { panel } = await copy([question, list, still]);
    await open(panel);
    list.scrollTop = 260; // the narrower view laid out again
    await tick(320);
    question.scrollTop = 480; // read on while the PR is open
    await act(async () => { panel.closePanel(); });
    assert.deepEqual([question.scrollTop, list.scrollTop, still.scrollTop], [480, 300, 40]);
  });
});

test("a scroll right after the panel opened is the developer's too", async () => {
  await onPage(async (page, copy) => {
    const question = scroller(120);
    const { panel } = await copy([question]);
    await open(panel);
    page.fire("wheel"); question.scrollTop = 200;
    await tick(320);
    await act(async () => { panel.closePanel(); });
    assert.equal(question.scrollTop, 200);
  });
});

test("two hosts' copies show one panel between them, and each Close and Back is the open one's", async () => {
  await onPage(async (page, copy) => {
    const a = await copy(), b = await copy();
    await open(a.panel); assert.deepEqual([a.shown(), b.shown()], [1, 0]);
    await open(b.panel, "Pull request #215"); assert.deepEqual([a.shown(), b.shown()], [0, 1], "the second takes the first one's place");
    assert.equal(page.at, 1, "one history entry between them");
    let after = 0;
    await act(async () => { b.panel.closePanel(undefined, () => { after++; }); }); await tick();
    assert.deepEqual([after, page.at, b.shown()], [1, 0, 0], "Close is back where it was, and what follows it runs");
    assert.deepEqual(page.routed, [], "the router never moved");
    await open(a.panel); await act(async () => { page.history.back(); }); await tick();
    assert.deepEqual([a.shown(), page.at, page.routed.length], [0, 0, 0], "Back closes the other copy's");
    page.navigate("https://app/prs"); page.history.back(); await tick();
    assert.deepEqual(page.routed, ["https://app/home"], "the next Back is the router's");
  });
});

test("a scroll the developer made stays when another view takes the panel", async () => {
  await onPage(async (_page, copy) => {
    const question = scroller(120), list = scroller(300);
    const { panel, also } = await copy([question, list]);
    await open(panel);
    list.scrollTop = 260; await tick(320);
    question.scrollTop = 480;
    await also([]); await open(panel, "Pull request #215");
    assert.deepEqual([question.scrollTop, list.scrollTop], [480, 300], "only what the panel's layout moved goes back");
  });
});

test("a resize keeps the open PR as it is: its tab, scroll and focus", async () => {
  await onPage(async (_page, copy) => {
    let mounts = 0, unmounts = 0;
    function Body() { useEffect(() => { mounts++; return () => { unmounts++; }; }, []); return null; }
    // Opened docked, then opened in a view too narrow to dock in: each way across, and with its tab hidden meanwhile.
    for (const [from, ...to] of [[1160, 1100, 700, 980, 0, 1160], [700, 640, 1160, 700]] as const) {
      mounts = unmounts = 0;
      const { panel, view, resize, shown } = await copy([], { left: 0, width: from });
      const laid = () => (view.root.findAll(n => n.props.testID === "surface")[0]!.props.content as { width: number } | undefined)?.width;
      await act(async () => { panel.openPanel({ label: "Pull request #142", draw: () => createElement(Body, null) }); });
      let was: number | undefined = dockPlace(from, null)?.content; assert.equal(laid(), was);
      for (const width of to) {
        await resize(width); if (width) was = dockPlace(width, null)?.content;
        assert.deepEqual([mounts, unmounts, shown()], [1, 0, 1], `${width}`);
        assert.equal(laid(), was, `${width}: the view beside it is placed again, docked where it has the room`);
      }
      await act(async () => { panel.closePanel(); }); await tick();
    }
  });
});

test("a panel is never opened narrower than its least width; a surface that gets narrower later keeps it whole", async () => {
  await onPage(async (_page, copy) => {
    let mounts = 0; const widths: number[] = [];
    function Body({ width }: { width: number }) { useEffect(() => { mounts++; }, []); widths.push(width); return null; }
    const draw = (p: { width: number }) => createElement(Body, { width: p.width });
    const layers = (view: Rendered) => view.root.findAll(n => n.type === "Modal").length;
    const small = await copy([], { left: 0, width: 300 });
    await act(async () => { small.panel.openPanel({ label: "Pull request #142", draw }); });
    assert.equal(layers(small.view), 1, "over the page, not squeezed into a 300 px view");
    await act(async () => { small.panel.closePanel(); }); await tick();
    const wide = await copy([], { left: 0, width: 1160 }); mounts = 0;
    await act(async () => { wide.panel.openPanel({ label: "Pull request #142", draw }); });
    await wide.resize(300);
    assert.deepEqual([mounts, wide.shown(), layers(wide.view)], [1, 1, 0], "the same panel, inside its view");
    assert.equal(widths.at(-1), 284, "as wide as the view allows");
  });
});

test("a panel opened beside a narrow surface stays beside it, whatever width that surface gets", async () => {
  await onPage(async (_page, copy) => {
    let mounts = 0, unmounts = 0;
    function Body() { useEffect(() => { mounts++; return () => { unmounts++; }; }, []); return null; }
    const { panel, view, resize, shown } = await copy([], { left: 500, width: 400 });
    await act(async () => { panel.openPanel({ label: "Pull request #142", draw: () => createElement(Body, null) }); });
    await resize(1160);
    assert.deepEqual([mounts, unmounts, shown()], [1, 0, 1]);
    assert.equal(view.root.findAll(n => n.props.testID === "surface")[0]!.props.content, undefined, "the surface keeps its own width");
  });
});

test("closing a PR read from another's words returns to that one, and one opened any other way closes the pane", async () => {
  const { usePaneTrail } = await import("../client/pr-panel");
  let pane!: ReturnType<typeof usePaneTrail>;
  function Pane() { pane = usePaneTrail("A"); return null; }
  let r!: Rendered; await act(async () => { r = create(createElement(Pane, null)); });
  const does = async (f: () => void) => { await act(async () => f()); return pane.open; };
  assert.equal(await does(() => pane.follow("B")), "B");
  assert.equal(await does(() => pane.close()), "A", "back to the PR it was read from");
  await does(() => pane.follow("B")); await does(() => pane.show("C"));
  assert.equal(await does(() => pane.show("B")), "B");
  assert.equal(await does(() => pane.close()), null, "B was picked in the list: nothing to return to");
  await act(async () => { r.unmount(); });
});

test("a panel closed twice goes back once", async () => {
  await onPage(async (page, copy) => {
    page.navigate("https://app/chat");
    const { panel } = await copy(); let after = 0;
    await open(panel);
    await act(async () => { panel.closePanel(undefined, () => { after++; }); assert.ok(panel.openPanel(content("again"))); panel.closePanel(undefined, () => { after++; }); }); await tick();
    assert.deepEqual([page.location.href, after], ["https://app/chat", 2]);
  });
});

test("leaving the view with the panel open keeps the screen the router opens", async () => {
  await onPage(async (page, copy) => {
    const { panel, view } = await copy();
    await open(panel);
    await act(async () => { view.unmount(); });
    page.navigate("https://app/prs"); // the router pushes once the old screen is gone
    await tick(450);
    assert.equal(page.location.href, "https://app/prs");
    assert.deepEqual(page.routed, [], "nothing went back under it");
  });
});

test("a view that goes away with no other screen opening takes the panel's history entry with it", async () => {
  await onPage(async (page, copy) => {
    const { panel, view } = await copy();
    await open(panel); assert.equal(page.at, 1);
    await act(async () => { view.unmount(); }); await tick(450);
    assert.equal(page.at, 0); assert.deepEqual(page.routed, []);
  });
});
