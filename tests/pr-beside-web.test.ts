// The panel beside a view on the web (`a-pr-opens-beside-its-context`, client/pr-panel.tsx): what it does to the page's
// history and to the view's scrolls. A small stand-in for the browser: a history the router shares, scrollers, one
// popstate at a time. The real browser runs the same rules in scripts/shots/pr-in-place.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";

const { Platform } = await import("./support/native/react-native.mjs" as string);
Platform.OS = "web";
const { Suspense, useEffect, useRef, useState } = await import("react");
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
  /** How often a panel took the focus. */
  focused = 0;
  /** How many panel boxes were drawn: one that stays is one. */
  boxes = 0;
  /** The page's observers, each told only of a change in what it watches, as a real one is: on screen or not, or the size. */
  watched = new Set<{ of: () => unknown; last: unknown; tell: () => void }>(); IntersectionObserver: unknown; ResizeObserver: unknown;
  /** Lines of code painted as chosen in the panel. */
  lines = 0;
  /** What a chat holds that can take the focus. */
  found: unknown[] = [];
  /** What the page draws, by the selector that finds it. */
  drawn: (string | { as: string; inPanel: boolean })[] = [];
  /** Counts what is drawn over the page: a later one is over an earlier one. */
  layers = 0;
  document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelectorAll: (s: string) => this.drawn.filter(d => s.includes(typeof d === "string" ? d : d.as)) };
  /** The event sent last. */
  last: unknown;
  history: { readonly state: Entry["state"]; pushState(s: Entry["state"], t: string, u: string): void; back(): void };
  location: { readonly href: string };
  constructor() {
    const self = this;
    this.history = { get state() { return self.entries[self.at]!.state; }, pushState(state, _t, href) { self.entries = [...self.entries.slice(0, self.at + 1), { state, href }]; self.at++; },
      /* a browser goes back a moment later, from wherever the page is by then */ back() { setTimeout(() => { if (!self.at) return; self.at--; self.fire("popstate"); }, 5); } };
    const observer = (of: (at: At) => unknown) => class {
      mine: { of: () => unknown; last: unknown; tell: () => void }[] = [];
      constructor(readonly tell: () => void) {}
      observe(n: { at: At }) { const w = { of: () => of(n.at), last: of(n.at), tell: this.tell }; this.mine.push(w); self.watched.add(w); }
      disconnect() { for (const w of this.mine) self.watched.delete(w); }
    };
    this.IntersectionObserver = observer(at => !at.hidden && !at.scrolledOff);
    this.ResizeObserver = observer(at => at.hidden ? 0 : at.width);
    this.location = { get href() { return self.entries[self.at]!.href; } };
  }
  captured = new Set<Listener>();
  addEventListener(t: string, f: Listener, capture?: unknown) { if (capture) this.captured.add(f); (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(f); }
  removeEventListener(t: string, f: Listener) { this.listeners.get(t)?.delete(f); }
  fire(type: string, more: object = {}) { let stopped = false; const e = { ...more, type, stopImmediatePropagation() { stopped = true; } }; this.last = e; for (const f of [...this.listeners.get(type) ?? []]) { f(e); if (stopped) return false; } if (type === "popstate") this.routed.push(this.location.href); return true; }
  /** The page laid out again: every observer whose view changed hears it. */
  layout() { for (const w of [...this.watched]) { const now = w.of(); if (now !== w.last) { w.last = now; w.tell(); } } }
  /** A field losing the focus: that blur doesn't bubble, so the window hears it only while capturing. */
  blurInside() { for (const f of [...this.listeners.get("blur") ?? []]) if (this.captured.has(f)) f({ type: "blur", stopImmediatePropagation() {} }); }
  /** Esc as the keyboard sends it: whether its keydown and its keyup got past the panel. */
  esc(more: object = {}) { const e = { key: "Escape", target: null, preventDefault() {}, ...more }; return { down: this.fire("keydown", e), up: () => this.fire("keyup", e) }; }
  navigate(href: string) { this.history.pushState({ id: href }, "", href); }
}
const tick = (ms = 20) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

type Surface = "view" | "beside" | "dialog";
type PanelContent = Parameters<typeof import("../client/pr-panel").openPanel>[0];
type At = { left: number; width: number; hidden?: boolean; scrolledOff?: boolean };
/** A scroller in the view, and the view's root holding it. */
const scroller = (top: number) => ({ scrollTop: top, scrollLeft: 0 });
const rootOf = (scrollers: unknown[], at: At = { left: 0, width: 1160 }) => ({ at, isConnected: true, getClientRects: () => at.hidden ? [] : [1], getBoundingClientRect: () => at.hidden ? { left: 0, right: 0, top: 0, width: 0 } : { left: at.left, right: at.left + at.width, top: 0, width: at.width }, contains: (n: { inView?: boolean; of?: At } | null) => !!n?.inView && (n.of ?? at) === at, querySelectorAll: () => scrollers, compareDocumentPosition: () => 0, focus() {}, addEventListener() {}, removeEventListener() {} });
/** A control the developer presses: in `column` of the view, inside `marks` (test ids), or in the open panel. It counts its focus. */
const control = (column?: { left: number; right: number }, marks: string[] = [], inPanel = false) => {
  const pane = column && { getBoundingClientRect: () => ({ ...column, top: 0, width: column.right - column.left }), parentElement: null };
  const n = { focused: 0, inView: !!column, inPanel, isConnected: true, textContent: "", parentElement: pane ?? null, getAttribute: () => null, getClientRects: () => [1], contains: () => false,
    getBoundingClientRect: () => ({ left: column?.left ?? 0, right: (column?.left ?? 0) + 20, top: 0, width: 20 }), closest: (s: string): unknown => marks.length && s.includes("data-testid") ? marks.some(m => s.includes(`"${m}"`)) ? n : null : s.includes("data-") ? null : n, focus() { n.focused++; } };
  return n;
};

/** Runs `body` on a fresh page; each `copy()` is one host's Follow-up, its own module, with a view on screen. */
let copies = 0;
async function onPage(body: (page: Page, copy: (scrollers?: unknown[], at?: At, as?: Surface) => Promise<{ panel: typeof import("../client/pr-panel"); shown(): number; view: Rendered; also(scrollers: unknown[], at?: At, card?: boolean): Promise<Rendered>; resize(width: number): Promise<void>; hide(on: boolean): Promise<void>; scrollOff(): Promise<void>; dialog(content: PanelContent | null): Promise<void>; dropOwner(): Promise<void>; closeDialog(gone: boolean): Promise<void>; redraw(): Promise<void> }>) => Promise<void>) {
  const page = new Page(); const g = globalThis as Record<string | symbol, unknown>;
  const put = ["addEventListener", "removeEventListener", "innerWidth", "document", "history", "location", "IntersectionObserver", "ResizeObserver"] as const;
  const was = put.map(k => Object.getOwnPropertyDescriptor(g, k));
  for (const k of put) { const v = page[k] as unknown; Object.defineProperty(g, k, { configurable: true, writable: true, value: typeof v === "function" ? (v as () => void).bind(page) : v }); }
  delete g[Symbol.for("paseo-follow-up.pr-panel")];
  const views: Rendered[] = [];
  try {
    await body(page, async (scrollers = [], at: At = { left: 0, width: 1160 }, as: Surface = "view") => {
      const panel = await import(`../client/pr-panel?copy=${++copies}` as string) as typeof import("../client/pr-panel");
      let laid: (width: number) => void = () => undefined, setDialog!: (c: PanelContent | null) => void, closeDialog!: () => void, redraw!: () => void;
      // As a surface has them: its children don't render again with the panel.
      let dropOwner!: () => void;
      const kids = createElement(() => { const [on, set] = useState(true); dropOwner = () => set(false); return on ? createElement(Owner, null) : null; }, null);
      function Surface({ root }: { root: ReturnType<typeof rootOf> }) { const frame = useRef(root); const room = panel.usePrRoom(frame, theme); laid = room.onLayout!; return createElement("View", { testID: "surface", content: room.content }, room.panel as never, kids); }
      /** A chat row, the pill's popover or the sidebar: no KeyboardRoom of its own, the panel's host beside its content. */
      function Beside() { return createElement("View", { testID: "surface" }, createElement(panel.PrPanelHost, { theme })); }
      /** A workspace's PR in its owner's own dialog (a small window). */
      function Owner() {
        const [c, set] = useState<PanelContent | null>(null), [, again] = useState(0); setDialog = set; redraw = () => again(n => n + 1);
        const slot = panel.usePanelSlot(c ? c.label : null, c, "", c?.draw ?? (() => null), () => set(null)); closeDialog = slot.close;
        return c && !slot.beside ? c.draw({ width: 390, sheet: true, onClose: () => set(null) }) as never : null;
      }
      const mount = async (within: unknown[], place?: At, card?: boolean) => { let view!: Rendered; await act(async () => { const root = rootOf(within, within === scrollers ? at : place); view = create(card ? createElement(panel.PrPanelHost, { theme, kind: "chat" }) : as === "beside" ? createElement(Beside, null) : createElement(Surface, { root }), { createNodeMock: (el: { props: { testID?: string; style?: { display?: string; zIndex?: number } } }) => el.props.style?.display === "none" ? { parentElement: root } : el.props.testID === "follow-up-pr-panel" ? page.boxes++ >= 0 && { getClientRects: () => at.hidden ? [] : [1], inView: [el.props.style].flat(3).some(s => s?.zIndex === 40), of: root.at, made: ++page.layers, contains: (n: { inPanel?: boolean } | null) => !!n?.inPanel, compareDocumentPosition(n: { made?: number } | null) { return (n?.made ?? 0) > this.made ? 4 : 0; }, focus() { page.focused++; }, querySelectorAll: (s: string) => ({ length: s === "[data-on]" ? page.lines : 0 }) } : null }); }); views.push(view); return view; };
      const view = await mount(scrollers);
      // `also`: another view of the same copy (or a chat's `card`), on screen beside the first. `resize`: the first view gets another width.
      return { panel, view, also: async (within, place, card) => { const first = laid, other = await mount(within, place, card); laid = first; return other; }, resize: width => act(async () => { at.width = width; laid(width); page.layout(); }), dialog: c => act(async () => { setDialog(c); }), dropOwner: () => act(async () => { dropOwner(); }), closeDialog: gone => act(async () => { closeDialog(); if (gone) dropOwner(); }), redraw: () => act(async () => { redraw(); }),
        hide: on => act(async () => { at.hidden = on; laid(on ? 0 : at.width); page.layout(); }), scrollOff: () => act(async () => { at.scrolledOff = true; page.layout(); }), shown: () => view.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel").length };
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

test("the open PR pressed again keeps its tab and scroll, whatever width its surface got since; another PR is placed anew", async () => {
  await onPage(async (_page, copy) => {
    let mounts = 0;
    function Body() { useEffect(() => { mounts++; }, []); return null; }
    const draw = () => createElement(Body, null);
    // Opened beside a narrow view that got the room to dock; opened docked in a view that got too narrow.
    for (const [from, to] of [[400, 1160], [1160, 300]] as const) {
      const { panel, view, resize, shown } = await copy([], { left: 0, width: from }), layers = () => view.root.findAll(n => n.type === "Modal").length;
      const press = (label: string) => act(async () => { panel.openPanel({ label, draw }); });
      mounts = 0; await press("Pull request #142"); await resize(to); const was = layers();
      await press("Pull request #142");
      assert.deepEqual([mounts, shown(), layers()], [1, 1, was], `${from} to ${to}`);
      assert.ok(view.root.findAll(n => n.props.testID === "follow-up-pr-panel" && !!(n.props.dataSet as { followPrPanel?: string } | undefined)?.followPrPanel).length, "marked data-follow-pr-panel, so the page's ⌘F leaves it alone (client/page-find.ts)");
      await press("Pull request #215");
      assert.deepEqual([shown(), layers()], [1, to === 300 ? 1 : 0], `${from} to ${to}: another PR has the place its view has now`);
      await act(async () => { panel.closePanel(); }); await tick();
      // Another repository's PR of the same number is another PR.
      const of = (pr: string) => act(async () => { panel.openPanel({ label: "Pull request #142", pr, draw }); });
      await resize(from); await of("example/app#142"); await resize(to); await of("example/APP#142"); assert.equal(layers(), was, `${from} to ${to}: the same PR`);
      await of("example/lib#142"); assert.equal(layers(), to === 300 ? 1 : 0, `${from} to ${to}: the same number elsewhere`);
      await act(async () => { panel.closePanel(); }); await tick();
    }
    // Closed, a PR has no place any more: opened again it gets the one its view has now.
    const { panel, view, resize } = await copy([], { left: 0, width: 1160 }), press = () => act(async () => { panel.openPanel({ label: "Pull request #142", draw }); });
    await press(); await act(async () => { panel.closePanel(); }); await tick(); await resize(300); await press();
    assert.equal(view.root.findAll(n => n.type === "Modal").length, 1, "over the page, never squeezed into a 300 px view");
    await act(async () => { panel.closePanel(); }); await tick();
  });
});

/**
 * The place rule (invariant 462.2, "One panel"): where the open PR is once it is pressed again, by where it was pressed.
 * `view`: in its view; `over`: over the page; `other`: in the other view. `kept`: the same panel, with its tab, scroll
 * and draft; else a new one, over whatever was drawn meanwhile. `focus`: who has it once Esc closed the PR.
 */
type PrPlace = "view" | "over" | "other";
const PLACES: Record<string, { docked: [PrPlace, "kept" | "new"]; floating: [PrPlace, "kept" | "new"]; focus: "pressed" | "first" | "nobody" }> = {
  "the same link": { docked: ["view", "kept"], floating: ["over", "kept"], focus: "pressed" },
  "another column of the view": { docked: ["view", "kept"], floating: ["over", "kept"], focus: "pressed" },
  "a dialog over the view": { docked: ["over", "new"], floating: ["over", "new"], focus: "pressed" },
  "the dialog it was opened from": { docked: ["over", "kept"], floating: ["over", "kept"], focus: "pressed" },
  "another view": { docked: ["other", "new"], floating: ["other", "new"], focus: "pressed" },
  "another chat card": { docked: ["over", "new"], floating: ["over", "new"], focus: "pressed" },
  "inside the panel": { docked: ["view", "kept"], floating: ["over", "kept"], focus: "first" },
  "a link that is gone since": { docked: ["view", "kept"], floating: ["over", "kept"], focus: "nobody" },
};
test("the open PR pressed again: its place, whether it is the same panel, what Esc closes and where the focus goes", async () => {
  for (const [where, want] of Object.entries(PLACES)) for (const start of ["docked", "floating"] as const) await onPage(async (page, copy) => {
    const cell = `${where}, ${start}`, at: At = { left: 0, width: start === "docked" ? 1160 : 400 }, there: At = { left: 0, width: 1160 };
    let mounts = 0; function Body() { useEffect(() => { mounts++; }, []); return null; }
    const { panel, view, also } = await copy([], at), second = where === "another view" || where === "another chat card" ? await also([], there, where === "another chat card") : null;
    const link = (more: object, column?: { left: number; right: number }) => Object.assign(control(column), more), narrow = start === "floating";
    const press = (target: object) => act(async () => { page.fire("pointerdown", { target }); assert.ok(panel.openPanel({ label: "Pull request #142", draw: () => createElement(Body, null) })); });
    const panels = (r: Rendered) => r.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel").length, over = (r: Rendered) => r.root.findAll(n => n.type === "Modal").length;
    const place = () => { const all = [view, ...second ? [second] : []]; assert.equal(all.reduce((n, r) => n + panels(r), 0), 1, `${cell}: one panel`); return all.some(over) ? "over" : panels(view) ? "view" : "other"; };
    /** A dialog the view opens now, over all that is drawn, and a link in it. */
    const dialog = () => { const made = ++page.layers, inside = link({ made }); page.drawn = [{ as: '[aria-modal="true"]', inPanel: false, made, getClientRects: () => [1], contains: (n: unknown) => n === inside } as never]; return inside; };
    const first = where === "the dialog it was opened from" ? dialog() : link({ of: at }, narrow ? { left: 0, right: 390 } : { left: 0, right: 577 });
    await press(first); assert.equal(place(), narrow || where === "the dialog it was opened from" ? "over" : "view", `${cell}: opened`); mounts = 0;
    const again = where === "a dialog over the view" ? dialog() : second ? link({ of: there }, { left: 0, right: 577 }) : where === "inside the panel" ? control(undefined, [], true)
      : where === "another column of the view" ? link({ of: at }, narrow ? { left: 10, right: 400 } : { left: 677, right: 1160 }) : where === "a link that is gone since" ? link({ isConnected: false }) : first;
    await press(again); assert.deepEqual([place(), mounts ? "new" : "kept"], want[start], cell);
    // Pressed there once more it has nothing new to move for.
    mounts = 0; if (where === "a dialog over the view") { await press(again); assert.deepEqual([place(), mounts], ["over", 0], `${cell}, twice`); }
    first.focused = again.focused = 0; await act(async () => { assert.equal(page.esc().down, false, `${cell}: Esc is the panel's, never the dialog's under it`); }); assert.equal(panel.prOpen(), false, cell); await tick();
    assert.deepEqual([first.focused, again.focused], want.focus === "nobody" ? [0, 0] : want.focus === "first" ? [1, 0] : first === again ? [1, 1] : [0, 1], `${cell}: the focus`);
  });
});

test("over a dialog of Paseo's, the panel keeps the focus it is given, once each time", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy([], { left: 0, width: 400 }), field = control(undefined, [], true), theirs = control();
    // Paseo's dialog: a focus outside it goes back in, a microtask later.
    const pull = async () => { page.fire("focusin", { target: field }); await Promise.resolve(); page.fire("focusin", { target: theirs }); };
    const dialog = { as: '[aria-modal="true"]', inPanel: false, made: ++page.layers, getClientRects: () => [1], contains: (n: unknown) => n === theirs } as never;
    page.drawn = [dialog]; page.fire("pointerdown", { target: theirs }); await open(panel); await tick();
    await pull(); assert.equal(field.focused, 1, "taken back in that same moment, so the dialog lets it be");
    page.fire("focusin", { target: theirs }); assert.equal(field.focused, 1, "a dialog that still pulls keeps it");
    page.fire("focusin", { target: field }); await tick(); page.fire("focusin", { target: theirs }); assert.equal(field.focused, 1, "the developer went to the dialog");
    await pull(); assert.equal(field.focused, 2, "back in the panel: once more");
    page.drawn = []; await pull(); assert.equal(field.focused, 2, "no dialog: the focus goes where it goes");
    await act(async () => { panel.closePanel(); });
  });
});

/**
 * An Esc with a PR open over one of Paseo's dialogs. The app hears it first and closes its top dialog, so Follow-up's own
 * (client/modal.tsx) asks the panel. `stays`: what is still open. `heard`: the page's own listeners got the key.
 */
type EscCase = { stays: ("PR" | "dialog")[]; heard: boolean; at?: "the PR's field" | "the dialog's field"; up?: "lines" | "recording" | "preview" | "picture"; under?: boolean; type?: string; key?: string };
const ESC_OVER: Record<string, EscCase> = {
  "the PR has the focus": { stays: ["dialog"], heard: false },
  "typing in the PR": { stays: ["PR", "dialog"], heard: true, at: "the PR's field" },
  "lines of code chosen in the PR": { stays: ["PR", "dialog"], heard: true, up: "lines" },
  "a recording in the PR": { stays: ["PR", "dialog"], heard: true, up: "recording" },
  "a link's preview over the PR": { stays: ["PR", "dialog"], heard: true, up: "preview" },
  "a picture over the PR": { stays: ["PR", "dialog"], heard: true, up: "picture" },
  "typing in the dialog": { stays: ["PR"], heard: true, at: "the dialog's field" },
  "the PR is under the dialog": { stays: ["PR"], heard: false, under: true },
  "the dialog's Close": { stays: ["PR"], heard: false, type: "click" },
  "Enter on the dialog's Close": { stays: ["PR"], heard: false, key: "Enter" },
};
test("Esc with a PR over a dialog: what is over the PR or in it first, then the PR, then the dialog", async () => {
  const { Modal } = await import("../client/modal"), g = globalThis as { event?: unknown; KeyboardEvent?: unknown };
  class Key { defaultPrevented = false; stopped = false; isComposing = false; currentTarget: unknown = null; constructor(readonly type: string, o: object) { Object.assign(this, o); } preventDefault() { this.defaultPrevented = true; } stopImmediatePropagation() { this.stopped = true; } }
  const had = g.KeyboardEvent; g.KeyboardEvent = Key;
  // `app`: whether the app leaves an input method's keys alone, as Paseo does; one that doesn't asks its dialog again.
  try { for (const app of [true, false]) for (const [what, c] of Object.entries(ESC_OVER)) await onPage(async (page, copy) => {
    const cell = `${what}${app ? "" : ", an app that takes every Esc"}`, { panel } = await copy([], { left: 0, width: 400 }), link = control();
    let dialog = true, heard = 0;
    let r!: Rendered; await act(async () => { r = create(createElement(Modal, { title: "A question", open: true, onOpenChange: (next: boolean) => { dialog = next; } } as never)); });
    const close = () => (r.root.findAll(n => n.type === "Modal")[0]!.props as { onRequestClose(): void }).onRequestClose();
    const node = (as: string, more: object) => ({ as, inPanel: false, made: ++page.layers, getClientRects: () => [1], contains: () => false, closest: () => null, querySelectorAll: () => [], ...more }) as never;
    const paseos = () => node('[aria-modal="true"]', { contains: (n: unknown) => n === link });
    // A Layer of Follow-up's as the browser has it: a modal element that holds the mark.
    const layer = () => { const mark = node("[data-follow-up-layer]", { closest: () => mark }); return [node('[aria-modal="true"]', { querySelectorAll: (s: string) => s === "[data-follow-up-layer]" ? [mark] : [] }), mark]; };
    const first = c.under ? null : paseos();
    page.fire("pointerdown", { target: c.under ? control({ left: 0, right: 390 }) : link }); await open(panel); await tick();
    page.drawn = [first ?? paseos(), ...c.up === "picture" ? layer() : [], ...c.up === "recording" ? [{ as: "[data-dictating]", inPanel: true, getClientRects: () => [1] } as never] : []];
    if (c.up === "lines") page.lines = 1;
    if (c.up === "preview") panel.setPreviewing(link);
    const target = Object.assign(control(undefined, [], c.at !== "the dialog's field"), c.at ? { tagName: "TEXTAREA" } : {}, { dispatchEvent: (e: Key) => {
      e.currentTarget = globalThis; (e as { target?: unknown }).target = target;
      if (!app) { g.event = e; close(); return true; }
      assert.equal(e.isComposing, true, `${cell}: the app lets it by`);
      for (const f of [...page.listeners.get("keydown")!]) { f(e as never); if (e.stopped) return !e.defaultPrevented; }
      e.currentTarget = page.document; assert.equal(e.isComposing, false, `${cell}: an Esc like any other from there`); heard++;
      // The preview closes on it, so the panel has the next one.
      if (c.up && c.up !== "picture" && !(e as { repeat?: boolean }).repeat) { e.preventDefault(); panel.setPreviewing(null); }
      return !e.defaultPrevented;
    } });
    const press = (repeat = false) => act(async () => { g.event = Object.assign(new Key(c.type ?? "keydown", { key: c.key ?? "Escape", repeat }), { target }); try { close(); } finally { delete g.event; } });
    await press();
    const stays = [...panel.prOpen() ? ["PR"] : [], ...dialog ? ["dialog"] : []];
    // What listens on the page never hears an Esc that the app keeps to itself; the panel does all the same.
    if (app || !["preview"].includes(c.up ?? "")) assert.deepEqual(stays, c.stays, cell);
    if (app) assert.equal(heard, c.heard ? 1 : 0, `${cell}: heard`);
    if (c.up === "preview" && app) { await press(true); assert.deepEqual([panel.prOpen(), dialog], [true, true], `${cell}: held down it closes nothing more`); }
    if (what === "the PR has the focus") {
      await press(true); assert.equal(dialog, true, `${cell}: held down it does one thing`);
      page.fire("keyup", { key: "Escape", preventDefault() {} }); await press(); assert.equal(dialog, false, `${cell}: then the dialog`);
    }
    page.lines = 0; panel.setPreviewing(null); await act(async () => { panel.closePanel(); r.unmount(); });
  }); } finally { g.KeyboardEvent = had; }
});

test("a dialog of one host's copy asks the PR that another host's copy opened over it, and once that is closed it has its own Esc", async () => {
  const { overDialog } = await import("../client/modal"), g = globalThis as { event?: unknown; KeyboardEvent?: unknown }, had = g.KeyboardEvent;
  g.KeyboardEvent = class { constructor(readonly type: string, o: object) { Object.assign(this, o); } };
  try { await onPage(async (page, copy) => {
    // The one made last is the dialog's: its `overDialog` is the one asked.
    const theirs = await copy([], { left: 0, width: 400 }), mine = await copy([], { left: 0, width: 400 });
    const asks = async (repeat = false) => { let keeps!: boolean; await act(async () => { g.event = { type: "keydown", key: "Escape", repeat, target: { dispatchEvent: () => true }, preventDefault() {}, stopImmediatePropagation() {} }; try { keeps = overDialog.esc!(); } finally { delete g.event; } }); return keeps; };
    await open(mine.panel); await act(async () => { mine.panel.closePanel(); }); await tick();
    await open(theirs.panel); await tick();
    assert.deepEqual([await asks(), theirs.panel.prOpen()], [true, false], "the PR closes, the dialog stays");
    assert.equal(await asks(true), true, "held down it does nothing more");
    page.fire("keyup", { key: "Escape", preventDefault() {}, stopImmediatePropagation() {} }); await tick();
    assert.equal(await asks(), false, "then the dialog");
  }); } finally { g.KeyboardEvent = had; }
});

test("every dialog of Paseo's in the client is client/modal.tsx's, which asks an open PR for its Esc", async () => {
  const { readdir, readFile } = await import("node:fs/promises"), dir = new URL("../client/", import.meta.url), others: string[] = [];
  // `AutoSheet`, a phone's sheet that opens by itself (setup, What's new): a phone draws a PR as a sheet of its own, never over that one with an Esc.
  const own = ["modal.tsx", "layer.tsx"];
  for (const f of (await readdir(dir, { recursive: true })).filter(f => /\.tsx?$/.test(f) && !own.includes(f))) {
    const src = await readFile(new URL(f, dir), "utf8");
    // By name, or a file that has the whole kit (`* as ui`, a later import) and names a Modal anywhere.
    for (const m of src.matchAll(/(?:(import|export)\s*(?:type\s*)?(?:\{([^}]*)\}|\*[^;"']*?)\s*from|import\s*\(|require\s*\()\s*["']@getpaseo\/plugin\/client\/ui["']/g)) if (/\bModal\b/.test(m[2] ?? src)) others.push(f);
  }
  assert.deepEqual(others, [], "import Modal from ./modal instead");
});

test("a PR followed in the panel is the open one: pressed again it stays as it is, and the one before it is placed anew", async () => {
  await onPage(async (page, copy) => {
    let mounts = 0; function Body() { useEffect(() => { mounts++; }, []); return null; }
    const { panel, view, resize } = await copy([], { left: 0, width: 400 }), layers = () => view.root.findAll(n => n.type === "Modal").length;
    const press = (pr: string, inPanel = false) => act(async () => { page.fire("pointerdown", { target: inPanel ? control(undefined, [], true) : control({ left: 0, right: 400 }) }); panel.openPanel({ label: pr, pr, draw: () => createElement(Body, { key: pr } as never) }); });
    await press("example/app#142"); await press("example/app#215", true); await resize(1160);
    mounts = 0; await press("example/app#215"); assert.deepEqual([layers(), mounts], [1, 0], "beside the view, where it stood, never mounted again");
    await press("example/app#142"); assert.equal(layers(), 0, "another PR: docked in the room the view has now");
    await act(async () => { panel.closePanel(); });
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

test("a PR pressed in another column is placed beside that column, and each PR that opens takes the focus", async () => {
  await onPage(async (page, copy) => {
    const { panel, view, shown } = await copy();
    const press = async (n: unknown, label: string) => { page.fire("pointerdown", { target: n }); await open(panel, label); };
    const laid = () => view.root.findAll(n => n.props.testID === "surface")[0]!.props.content as { width: number; marginLeft: number };
    const list = { left: 0, right: 577 }, reader = { left: 677, right: 1160 };
    await press(control(list), "Pull request #142");
    assert.deepEqual([laid().marginLeft, page.focused], [-dockPlace(1160, list)!.shift, 1]);
    await press(control(reader), "Pull request #215");
    assert.deepEqual([laid().marginLeft, page.focused, shown()], [-dockPlace(1160, reader)!.shift, 2, 1], "beside the reader now");
    await press(control(undefined, [], true), "Pull request #430");
    assert.deepEqual([laid().marginLeft, page.focused, shown()], [-dockPlace(1160, reader)!.shift, 3, 1], "followed from the panel: it stays, and has the focus");
    await act(async () => { panel.closePanel(); });
  });
});

test("a PR followed in a sheet returns the focus to what opened the sheet", async () => {
  await onPage(async (page, copy) => {
    page.innerWidth = (globalThis as { innerWidth?: number }).innerWidth = 700;
    const { panel } = await copy([], { left: 0, width: 700 });
    const link = control({ left: 0, right: 700 }), within = control();
    page.fire("pointerdown", { target: link }); await open(panel);
    page.fire("pointerdown", { target: within }); await open(panel, "Pull request #215");
    await act(async () => { panel.closePanel(); });
    assert.deepEqual([link.focused, within.focused], [1, 0]);
  });
});

test("a workspace's PR that changes while its panel is open keeps the view's own scrolls", async () => {
  await onPage(async (_page, copy) => {
    const list = scroller(300);
    const { panel, dialog, shown } = await copy([list]);
    await dialog(content("Pull request #142")); assert.equal(shown(), 1);
    list.scrollTop = 260; await tick(320); // the narrower view laid out again
    await dialog(content("Pull request #215")); assert.equal(shown(), 1); await tick(320);
    await act(async () => { panel.closePanel(); });
    assert.equal(list.scrollTop, 300);
  });
});

test("a workspace's PR is drawn again once for each render of its owner, never by itself", async () => {
  await onPage(async (_page, copy) => {
    let draws = 0;
    // The owner hands its panel new content on every render: were it drawn again by that, the two would never stop.
    const draw = () => { if (++draws > 50) throw new Error("drawn without end"); return null; };
    const { panel, dialog, redraw, shown } = await copy();
    await dialog({ label: "Pull request #142", draw }); await tick(320); assert.equal(shown(), 1);
    for (let n = 1; n <= 3; n++) { draws = 0; await redraw(); await tick(50); assert.ok(draws >= 1 && draws <= 3, `render ${n}: drawn ${draws} times`); }
    draws = 0; await tick(300); assert.equal(draws, 0, "nothing is drawn at rest");
    await act(async () => { panel.closePanel(); });
  });
});

test("a workspace's PR whose owner leaves the view goes with it, and the view stays as it was", async () => {
  await onPage(async (page, copy) => {
    const { dialog, dropOwner, shown } = await copy();
    await dialog(content("Pull request #142")); assert.deepEqual([shown(), page.at], [1, 1]);
    await dropOwner(); await tick(450);
    assert.deepEqual([shown(), page.at, page.routed], [0, 0, []]);
  });
});

test("a workspace's PR pressed again in the view stays as it is, takes the focus and returns to that press", async () => {
  await onPage(async (page, copy) => {
    const { dialog, shown } = await copy(); let mounts = 0;
    function Body() { useEffect(() => { mounts++; }, []); return null; }
    const pr = () => ({ label: "Pull request #142", draw: () => createElement(Body, null) });
    const row = control({ left: 0, right: 560 }), merge = control({ left: 0, right: 560 });
    page.fire("pointerdown", { target: row }); await dialog(pr());
    page.fire("pointerdown", { target: merge }); await dialog(pr());
    assert.deepEqual([mounts, page.boxes, page.focused, shown()], [1, 1, 2, 1]);
    await dialog(null); await tick();
    assert.deepEqual([row.focused, merge.focused, page.at], [0, 1, 0]);
  });
});

test("a workspace's PR stays as it was opened, beside the view or in its owner's dialog, whatever width the window gets", async () => {
  await onPage(async (page, copy) => {
    const g = globalThis as { innerWidth?: number; __nativeWindowWidth?: number };
    try {
      for (const [from, to, beside] of [[1440, 700, 1], [700, 1440, 0]] as const) {
        g.innerWidth = g.__nativeWindowWidth = from; let mounts = 0;
        function Body() { useEffect(() => { mounts++; }, []); return null; }
        const { view, dialog, shown, redraw } = await copy([], { left: 0, width: 700 });
        await dialog({ label: "Pull request #142", draw: () => createElement(Body, null) }); assert.equal(shown(), beside);
        g.innerWidth = g.__nativeWindowWidth = to; await redraw();
        assert.deepEqual([mounts, shown(), page.at], [1, beside, 1], `${from} to ${to}`);
        await dialog(null); await tick(); await act(async () => { view.unmount(); });
      }
    } finally { delete g.__nativeWindowWidth; }
  });
});

test("a PR's own dialog, closed, takes its history entry with it at once", async () => {
  await onPage(async (page, copy) => {
    (globalThis as { innerWidth?: number }).innerWidth = 700;
    const { dialog } = await copy([], { left: 0, width: 700 });
    await dialog(content("Pull request #142")); assert.equal(page.at, 1);
    await dialog(null); await tick();
    assert.deepEqual([page.at, page.routed], [0, []]);
  });
});

test("a PR's own dialog whose owner goes as it closes takes its history entry with it at once", async () => {
  await onPage(async (page, copy) => {
    (globalThis as { innerWidth?: number }).innerWidth = 700;
    const { dialog, closeDialog } = await copy([], { left: 0, width: 700 });
    await dialog({ ...content("Pull request #142") });
    await closeDialog(true); await tick();
    assert.deepEqual([page.at, page.routed], [0, []]);
  });
});

test("a view that changed width while no PR was open is measured again at every later change", async () => {
  await onPage(async (_page, copy) => {
    const { panel, view, resize } = await copy([], { left: 0, width: 900 });
    const docked = () => !!view.root.findAll(n => n.props.testID === "surface")[0]!.props.content;
    await open(panel); await resize(880); assert.equal(docked(), false);
    await act(async () => { panel.closePanel(); }); await tick();
    await resize(1160); await open(panel); assert.equal(docked(), true);
    await resize(880); assert.equal(docked(), false, "too narrow to dock in again");
    await act(async () => { panel.closePanel(); });
  });
});

test("Esc is the input method's while it composes and a recording's while it runs, then the panel's", async () => {
  await onPage(async (page, copy) => {
    const { panel, shown } = await copy(); await open(panel);
    await act(async () => { assert.ok(page.esc({ isComposing: true }).down); }); assert.equal(shown(), 1);
    page.drawn = [{ as: "[data-dictating]", getClientRects: () => [1] } as never];
    await act(async () => { assert.ok(page.esc().down); }); assert.equal(shown(), 1);
    page.drawn = [];
    await act(async () => { assert.equal(page.esc().down, false); }); assert.equal(shown(), 0);
  });
});

test("an Esc used inside the panel gets there and no further, its keyup too; one used behind the panel is left alone", async () => {
  await onPage(async (page, copy) => {
    const { panel, view, shown } = await copy(); await open(panel);
    const field = { inPanel: true, tagName: "INPUT" }, outside = { tagName: "INPUT" }, mark = { as: "[data-dictating]", inPanel: true, getClientRects: () => [1] }, away = { as: "[data-dictating]", inPanel: false, getClientRects: () => [] };
    /** The panel's own handler, after React's in the field: whether the key went on to the page behind it. */
    const past = (e: object) => { let on = true; page.esc(e);
      view.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel")[0]!.props.onKeyDown({ key: "Escape", nativeEvent: page.last, stopPropagation() { on = false; } }); return on; };
    for (const [what, e, drawn] of [["a field", { target: field }, []], ["an input method", { target: field, isComposing: true }, []], ["a recording", { target: field }, [mark]], ["a recording, with another in a hidden tab", { target: field }, [away, mark]]] as const) {
      page.drawn = [...drawn];
      await act(async () => { assert.equal(past(e), false, what); }); assert.equal(shown(), 1, what);
      assert.equal(page.fire("keyup", { key: "Escape", preventDefault() {} }), false, `${what}: a dialog behind it never hears the keyup`);
    }
    page.drawn = [away];
    await act(async () => { const e = page.esc({ target: outside, isComposing: true }); assert.ok(e.down && e.up(), "an input method in the view"); }); assert.equal(shown(), 1);
    for (const target of [outside, { tagName: "TEXTAREA" }, { tagName: "DIV", isContentEditable: true }]) { await act(async () => { const e = page.esc({ target }); assert.ok(e.down && e.up(), `${target.tagName} in the view`); }); assert.equal(shown(), 1); }
    await act(async () => { assert.equal(page.esc({ target: { tagName: "BUTTON" } }).down, false, "anything else in the view: the panel closes"); }); assert.equal(shown(), 0);
    await act(async () => { panel.closePanel(); });
  });
});

test("Esc is the command's while a card's terminal has the keyboard, with its text selected too; without the keyboard it closes the panel", async () => {
  const { RunTerminal } = await import("../client/run-terminal");
  await onPage(async (page, copy) => {
    const { panel, shown } = await copy(), sent: string[] = []; let r!: Rendered;
    // The card's own terminal, its box and hidden field as the browser has them: a press in its text puts the focus on the box.
    const on = new Map<string, (e: object) => void>(), field = { tagName: "INPUT", focus() {}, closest: () => null };
    const marked = () => !!r.root.findAll(n => n.type === "View" && n.props.tabIndex === -1)[0]!.props.dataSet?.typing;
    const box = { at: { hidden: true }, tagName: "DIV", isConnected: true, offsetParent: null, contains: (n: unknown) => n === box || n === field, closest: (s: string) => s === "[data-typing]" && marked() ? box : null,
      addEventListener: (k: string, f: never) => { on.set(k, f); }, removeEventListener: (k: string) => { on.delete(k); } };
    const el = (live: boolean) => createElement(RunTerminal, { command: "make deploy", terminal: "t1", live, write: (d: string) => { sent.push(d); }, theme, compact: false, workspaceId: "ws-1", leaveTo: "", takeFocus: () => false, onKeyboard() {}, onPicture() {} });
    await act(async () => { r = create(el(true), { createNodeMock: (n: { type: unknown }) => n.type === "TextInput" ? field : n.type === "View" ? box : { scrollToEnd() {} } }); });
    /** Esc as the browser sends it: the window's listener first, then the box's. */
    const esc = (target: object) => act(async () => { const e = { stopPropagation() {} }; if (page.esc({ ...e, target }).down) on.get("keydown")?.(page.last as object); });
    const move = (from: object | null, to: object) => act(async () => { if (from) on.get("focusout")!({ target: from, relatedTarget: to }); if (box.contains(to)) on.get("focusin")!({ target: to, relatedTarget: from }); });
    try {
      await open(panel); await move(null, box); await esc(box); assert.deepEqual([shown(), sent], [0, []], "its text selected before it had the keyboard: the panel closes");
      await open(panel); await move(box, field); await esc(field); assert.deepEqual([shown(), sent], [1, ["\x1b"]], "in its field");
      await move(field, box); await esc(box); assert.deepEqual([shown(), sent], [1, ["\x1b", "\x1b"]], "its text selected or a button held: the command still hears it");
      await move(box, { tagName: "BUTTON" }); await esc(box); assert.deepEqual([shown(), sent.length], [0, 2], "the keyboard went elsewhere: the panel closes"); await tick();
      await open(panel); await move(null, field); await move(field, box); await act(async () => { r.update(el(false)); }); await esc(box); assert.deepEqual([shown(), sent.length], [0, 2], "the command ended: the panel closes");
    } finally { await act(async () => { r.unmount(); }); }
  });
});

test("Esc in the panel ends what is chosen in the code, or a comment's box open on it, before it closes the panel", async () => {
  await onPage(async (page, copy) => {
    const { panel, shown } = await copy(); (page.document as { body?: unknown }).body = {};
    const button = { inPanel: true, tagName: "DIV" }, body = (page.document as { body?: unknown }).body;
    for (const target of [button, body]) {
      await open(panel); page.lines = 2;
      await act(async () => { const e = page.esc({ target }); assert.ok(e.down, "the code has it"); assert.equal(e.up(), false, "a dialog behind the panel never hears its keyup"); }); assert.equal(shown(), 1);
      page.lines = 0; await act(async () => { assert.equal(page.esc({ target }).down, false); }); assert.equal(shown(), 0, "the next one closes it"); await tick();
    }
    // From the view behind it the panel closes, as without lines chosen.
    await open(panel); page.lines = 2; await act(async () => { assert.equal(page.esc({ target: { tagName: "BUTTON" } }).down, false); }); assert.equal(shown(), 0);
  });
});

test("Esc closes the panel that another view of the page took over, whichever of the two drew first", async () => {
  await onPage(async (page, copy) => {
    const { panel, also, shown } = await copy(); await also([]);
    const first = () => { page.fire("pointerdown", { target: control({ left: 0, right: 560 }) }); return open(panel, "Pull request #215"); };
    const last = () => { page.fire("pointerdown", { target: control() }); return open(panel); };
    for (const ways of [[last, first], [first, last], [first, last, first]]) {
      for (const way of ways) { await way(); assert.equal(shown(), way === first ? 1 : 0); }
      await act(async () => { assert.equal(page.esc().down, false, `${ways.length}`); }); assert.equal(panel.prOpen(), false); await tick();
    }
  });
});

test("the panel takes its own Esc whole, and the next one is the page's", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy();
    for (const released of [true, false]) {
      await open(panel);
      await act(async () => { const own = page.esc(); assert.equal(own.down, false); for (let i = 0; i < 3; i++) assert.equal(page.esc({ repeat: true }).down, false, "held down, it is still the panel's"); if (released) assert.equal(own.up(), false, "its keyup never closes a dialog under it"); });
      await tick();
      const next = page.esc(); assert.ok(next.down && next.up(), `${released}: a dialog hears it`);
    }
  });
});

test("an Esc held down does one thing: what the keyboard repeats of it goes nowhere, and nothing is left of it", async () => {
  await onPage(async (page, copy) => {
    const { panel, shown } = await copy(); const heard = () => ["keydown", "keyup", "blur"].map(t => page.listeners.get(t)?.size ?? 0);
    const idle = heard(); await open(panel);
    // Used by a field in the panel, which then goes: the panel stays open.
    await act(async () => { assert.ok(page.esc({ target: { inPanel: true, tagName: "INPUT" } }).down, "the field has it"); }); page.blurInside();
    for (let i = 0; i < 3; i++) await act(async () => { assert.equal(page.esc({ repeat: true }).down, false); }); assert.equal(shown(), 1);
    page.fire("keyup", { key: "Escape", preventDefault() {} }); assert.deepEqual(heard(), idle, "released");
    // The window loses the focus with the key down: its keyup goes elsewhere.
    await act(async () => { page.esc(); }); assert.equal(shown(), 0); assert.equal(page.esc({ repeat: true }).down, false);
    page.fire("blur"); assert.deepEqual(heard(), idle, "the window left");
    const e = page.esc(); assert.ok(e.down && e.up(), "the next Esc is the page's");
    // Behind the panel, a window listener that came after the panel's own (Catch up's) hears none of it.
    let behind = 0; await open(panel); const view = (k: { key?: string }) => { if (k.key === "Escape") behind++; }; page.addEventListener("keydown", view as never, true);
    await act(async () => { page.esc(); }); page.esc({ repeat: true }); assert.equal(behind, 0); page.fire("keyup", { key: "Escape", preventDefault() {} });
    assert.ok(page.esc().down); assert.equal(behind, 1); page.removeEventListener("keydown", view as never);
  });
});

test("an Esc something else took first leaves the PR open however long it is held, and its repeats go on to the view", async () => {
  await onPage(async (page, copy) => {
    const { panel, shown } = await copy(); await open(panel);
    // What took it is gone after the first keydown; the repeats are aimed at the page.
    for (const [what, first] of [["a field in the view", { target: { tagName: "INPUT" } }], ["an input method in the view", { target: { tagName: "INPUT" }, isComposing: true }]] as const) {
      await act(async () => { assert.ok(page.esc(first).down, what); });
      for (let i = 0; i < 3; i++) await act(async () => { assert.ok(page.esc({ repeat: true }).down, `${what}: as without a panel`); });
      assert.equal(shown(), 1, what); assert.ok(page.fire("keyup", { key: "Escape", preventDefault() {} }));
    }
    await act(async () => { assert.equal(page.esc().down, false, "a new press is the panel's"); }); assert.equal(shown(), 0);
  });
});

test("a link in the Pull requests page's pane opens in it, also when the list doesn't hold that PR", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy(); const went: string[] = []; panel.setPrPane(k => { went.push(k); });
    for (const [id, taken] of [["follow-up-pr-pane", true], ["follow-up-pr-linked", true], ["home", false]] as const) {
      page.fire("pointerdown", { target: control(undefined, [id]) });
      assert.equal(panel.takenByPane("example/app#215"), taken, id);
    }
    assert.equal(went.length, 2);
    // A page that leaves, or draws again, after another one set its pane.
    const leave = panel.setPrPane(() => { went.push("the page that left"); }), last = panel.setPrPane(k => { went.push(k); }); leave();
    page.fire("pointerdown", { target: control(undefined, ["follow-up-pr-pane"]) });
    assert.equal(panel.takenByPane("example/app#7"), true); assert.equal(went.at(-1), "example/app#7");
    last(); assert.equal(panel.takenByPane("example/app#8"), false, "no page is left");
  });
});

test("a link in the pane of a PR opened by its link opens there while the list is still being read", async () => {
  const [{ PrsPage }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }] = await Promise.all([import("../client/prs"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string)]);
  const was = rpc.reply; rpc.reply = () => new Promise(() => undefined);
  try {
    await onPage(async page => {
      Object.assign(page.document, { querySelector: () => null, getElementById: () => null, body: { style: {} } });
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, createElement(PrsPage, { theme, compact: false, params: { item: "example/app#142" }, deps: {} } as never)); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); });
      const pane = () => r.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-linked").map(n => JSON.stringify(n.findAll(x => x.type === "Text").map(x => x.props.children))).join();
      try {
        assert.match(pane(), /142/);
        page.fire("pointerdown", { target: control(undefined, ["follow-up-pr-linked"]) });
        await act(async () => { assert.equal(plain.takenByPane("example/app#215"), true); });
        assert.match(pane(), /215/); assert.doesNotMatch(pane(), /142/); assert.equal(plain.prOpen(), false, "no second panel");
      } finally { await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { rpc.reply = was; }
});

test("a link in the review session's PR, or on the narrow page's own PR screen, is not the list's pane's", async t => {
  const [{ PrsPage }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { baseView }, { pr }, { until }] = await Promise.all([import("../client/prs"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./support/slow-prs-page"), import("./support/inbox-pr"), import("./support/until")]);
  const served = { ...await baseView(t), prs: [pr({ number: 142, requested: "noa-dev" })] };
  const g = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown }, frames = [g.requestAnimationFrame, g.cancelAnimationFrame]; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => undefined;
  t.after(() => { [g.requestAnimationFrame, g.cancelAnimationFrame] = frames; });
  const was = rpc.reply; rpc.reply = (name: string) => name === "follow.pr-inbox" ? Promise.resolve(structuredClone(served)) : new Promise(() => undefined);
  try {
    for (const compact of [false, true]) await onPage(async page => {
      Object.assign(page.document, { querySelector: () => null, getElementById: () => null, body: { style: {} } });
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, createElement(PrsPage, { theme, compact, params: { item: "example/app#142" }, deps: {} } as never)); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); });
      const taken = async () => { page.fire("pointerdown", { target: control(undefined, ["follow-up-pr-pane"]) }); let is!: boolean; await act(async () => { is = plain.takenByPane("example/app#215"); }); return is; };
      try {
        if (compact) { await tick(); assert.equal(await taken(), false, "the narrow page"); return; }
        const start = () => r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Review 1")[0];
        await act(async () => { await until(() => !!start(), "Needs your review"); });
        await act(async () => { start()!.props.onPress(); }); assert.ok(!start(), "the session is on");
        assert.equal(await taken(), false, "the session");
      } finally { await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { rpc.reply = was; }
});

test("Merge pressed again on the PR open beside the view checks it again, and a plan on screen stays", async () => {
  const [{ PrSheet }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { pr, snapshot, workspace }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./fixtures")]);
  const key = "example/app#142", part = { key, repo: "example/app", number: 142, title: "Retry declined cards", url: "https://github.com/example/app/pull/142", head: "first-head", blockers: [] }, was = rpc.reply; let checks = 0;
  const w = workspace({ prs: [pr({ key, repo: "example/app", number: 142, snapshot: snapshot({ title: part.title, url: part.url, reviewDecision: "APPROVED" }) })] });
  let answer = () => {};
  rpc.reply = (name: string) => name === "follow.prepare-pr-action" ? new Promise(done => { const id = `plan-${++checks}`; answer = () => done({ id, kind: "merge", workspaceId: w.id, prs: [part, part], blockers: [], via: "graphite" }); }) : new Promise(() => undefined);
  const answered = async () => { await tick(); await act(async () => { answer(); }); await tick(); };
  try {
    await onPage(async () => {
      let again!: () => Promise<void>, decide!: (d: string) => Promise<void>;
      const at = (reviewDecision: string) => ({ ...w, prs: [{ ...w.prs[0]!, snapshot: { ...w.prs[0]!.snapshot!, reviewDecision } }] });
      function Owner() { const [press, set] = useState<object>({}), [d, setD] = useState("APPROVED"); again = () => act(async () => { set({}); }); decide = x => act(async () => { setD(x); }); return createElement(PrSheet, { workspace: at(d), prKey: key, intent: "merge", press, theme, compact: false, browserReady: false, onClose() {} } as never); }
      const owner = createElement(Owner, null);
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, owner); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); });
      const cancel = () => r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Cancel")[0];
      try {
        await answered();
        assert.equal(plain.prOpen(), true); assert.ok(cancel(), "its plan"); assert.equal(checks, 1);
        await again(); await tick(); assert.ok(cancel()); assert.equal(checks, 1, "the plan on screen stays");
        await act(async () => { cancel()!.props.onPress(); }); await tick(); assert.deepEqual([!!cancel(), checks], [false, 1]);
        await again(); await again(); await answered(); assert.ok(cancel(), "asked again"); assert.equal(checks, 2, "pressed twice while it is checked: one check");
        await act(async () => { cancel()!.props.onPress(); }); await decide("CHANGES_REQUESTED"); await decide("APPROVED"); await tick(); assert.deepEqual([!!cancel(), checks], [false, 2], "ready again, and nobody pressed");
      } finally { await act(async () => { plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { rpc.reply = was; }
});

test("Merge pressed while the PR's reviewers are being asked is checked once that is done", async () => {
  const [{ PrSheet }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { pr, snapshot, workspace }, { emptyReviewerConfig }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./fixtures"), import("../shared/reviewers")]);
  const key = "example/app#142", was = rpc.reply, w = workspace({ prs: [pr({ key, repo: "example/app", number: 142, snapshot: snapshot({ title: "Retry declined cards", url: "https://github.com/example/app/pull/142", prWorkflow: "github", mergeStateStatus: "CLEAN", reviewDecision: "", reviewers: { author: "noa-dev", requested: [], teams: [], reviewed: [], complete: true } } as never) })] });
  let asked!: () => void, checks = 0;
  rpc.reply = (name: string) => name === "follow.reviewer-settings" ? Promise.resolve({ config: { ...emptyReviewerConfig(), defaults: [{ login: "sam-dev", name: null }] }, repos: ["example/app"] })
    : name === "follow.request-reviewers" ? new Promise(done => { asked = () => done({ state: "submitted", result: "Asked sam-dev" }); }) : name === "follow.prepare-pr-action" ? Promise.resolve({ id: `plan-${++checks}`, kind: "merge", workspaceId: w.id, prs: [{ key, repo: "example/app", number: 142, title: "Retry declined cards", url: "", head: "first-head", blockers: [] }], blockers: [], via: "github" }) : new Promise(() => undefined);
  try {
    await onPage(async () => {
      let merge!: () => Promise<void>;
      function Owner() { const [press, set] = useState<object>({}); merge = () => act(async () => { set({}); }); return createElement(PrSheet, { workspace: w, prKey: key, intent: "merge", press, theme, compact: false, browserReady: false, onClose() {} } as never); }
      const owner = createElement(Owner, null);
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, owner); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); }); await tick();
      try {
        const cancel = r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Cancel")[0]; assert.ok(cancel, "its plan"); await act(async () => { cancel.props.onPress(); });
        const add = r.root.findAll(n => typeof n.props.onPress === "function" && /^Add reviewers/.test(String(n.props.accessibilityLabel ?? n.props.title)))[0]; assert.ok(add, "Add reviewers");
        await act(async () => { add.props.onPress(); }); await tick(); await merge(); await tick(); assert.equal(checks, 1, "not yet");
        await act(async () => { asked(); }); await tick(); assert.equal(checks, 2); await tick(); assert.equal(checks, 2, "once");
      } finally { await act(async () => { plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { rpc.reply = was; }
});

test("Add reviewers pressed again on the PR open beside the view opens its picker again", async () => {
  const [{ PrSheet }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { pr, snapshot, workspace }, { emptyReviewerConfig }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./fixtures"), import("../shared/reviewers")]);
  const key = "example/app#142", was = rpc.reply, w = workspace({ prs: [pr({ key, repo: "example/app", number: 142, snapshot: snapshot({ title: "Retry declined cards", url: "https://github.com/example/app/pull/142", reviewDecision: "REVIEW_REQUIRED", reviewers: { author: "noa-dev", requested: [], teams: [], reviewed: [], complete: true } } as never) })] });
  rpc.reply = (name: string) => name === "follow.reviewer-settings" ? Promise.resolve({ config: emptyReviewerConfig(), repos: ["example/app"] }) : new Promise(() => undefined);
  try {
    await onPage(async () => {
      let again!: () => Promise<void>;
      function Owner() { const [press, set] = useState<object>({}); again = () => act(async () => { set({}); }); return createElement(PrSheet, { workspace: w, prKey: key, intent: "reviewers", press, theme, compact: false, browserReady: false, onClose() {} } as never); }
      const owner = createElement(Owner, null);
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, owner); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); }); await tick();
      const cancel = () => r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Cancel")[0];
      try {
        assert.ok(cancel(), "the picker");
        await act(async () => { cancel()!.props.onPress(); }); await tick(); assert.ok(!cancel());
        await again(); await tick(); assert.ok(cancel(), "the picker again");
      } finally { await act(async () => { plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { rpc.reply = was; }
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

test("Back to a screen that was left with its panel open is that screen, with no Back to press twice", async () => {
  await onPage(async (page, copy) => {
    page.navigate("https://app/chat");
    const { panel, view } = await copy();
    await open(panel); await act(async () => { view.unmount(); });
    page.navigate("https://app/prs"); await tick(450);
    page.history.back(); await tick(40);
    assert.deepEqual([page.location.href, page.at, page.routed], ["https://app/chat", 1, ["https://app/chat"]], "the router heard one Back");
    page.history.back(); await tick();
    assert.equal(page.location.href, "https://app/home");
  });
});

test("a panel's history entry never costs a second Back: one closed on another screen, and the browser's Forward", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy(); // a surface that stays through a navigation, as the sidebar does
    await open(panel); page.navigate("https://app/chat");
    await act(async () => { panel.closePanel(); }); await tick();
    assert.equal(page.location.href, "https://app/chat", "closing leaves the screen on it alone");
    page.history.back(); await tick(40); assert.equal(page.at, 0, "one Back, past the panel's entry");
    for (const how of ["Close", "Back"]) {
      await open(panel); await act(async () => { if (how === "Close") panel.closePanel(); else page.history.back(); }); await tick();
      page.at++; page.fire("popstate"); await tick(40);
      assert.equal(page.at, 0, `Forward after ${how}: no entry without its panel`);
    }
  });
});

/** Every way a workspace's PR loses its view, with what Follow-up draws the panel in (`host`) and its owner. `back`: the first view as it was. */
type Stage = { screen: number; host: boolean; owner: boolean; row: "a" | "b"; prs: boolean; built: number };
const WAYS: Record<string, { /** Built for each row, as Home's pane; else one for all, as the side panel. */ keyed?: boolean; away: Partial<Stage>[]; back: Partial<Stage>[]; esc?: boolean; navigates?: boolean }> = {
  "another row of Home": { keyed: true, away: [{ row: "b" }], back: [{ row: "a" }] },
  "another workspace in the side panel": { away: [{ row: "b" }], back: [{ row: "a" }] },
  "the same row built anew": { keyed: true, away: [], back: [{ built: 1 }] },
  "the popover closed by a click outside, host and owner in one go": { away: [{ host: false, owner: false }], back: [{ host: true, owner: true }] },
  "the popover closed by Esc": { away: [{ host: false, owner: false }], back: [{ host: true, owner: true }], esc: true },
  "the host first, then the owner": { away: [{ host: false }, { owner: false }], back: [{ host: true, owner: true }] },
  "the owner first, then the host": { away: [{ owner: false }, { host: false }], back: [{ host: true, owner: true }] },
  "the host alone": { away: [{ host: false }], back: [{ host: true }] },
  "another screen": { away: [{ screen: 0 }], back: [{ screen: 1 }], navigates: true },
  "Paseo's rebuild of the view": { away: [], back: [{ screen: 2 }] },
  "the PR left the workspace and returned": { away: [{ prs: false }], back: [{ prs: true }] },
};
test("only a press opens a workspace's PR: whichever way its view went, back there nothing opens and nothing starts, with the setting or the feature off by then too", async () => {
  const [{ PrSheet }, plain, { useKept, readKept }, { QueryClientProvider }, { testQueryClient }, { rpc }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("../client/kept"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string)]);
  const client = testQueryClient(), was = rpc.reply; let checks = 0;
  rpc.reply = (name: string) => { if (name === "follow.prepare-pr-action") checks++; return new Promise(() => undefined); };
  const on = { ...displayValues() };
  const all = { a: await tracked("Retry declined cards"), b: { ...await tracked("Refund limits", [7]), id: "other" } };
  for (const w of Object.values(all)) for (const p of w.prs) p.snapshot!.reviewDecision = "APPROVED";
  try {
    for (const [name, way] of Object.entries(WAYS)) for (const intent of ["merge", null] as const) for (const width of [1440, 700]) for (const off of intent ? [null, "enable_pr_beside", "enable_prs"] : [null]) await onPage(async page => {
      const cell = `${name}, ${intent ?? "no action"}, ${width}, ${off ?? "on"}`, at = `${cell}:a:sheet`; (globalThis as { innerWidth?: number }).innerWidth = width; checks = 0;
      let press!: () => void, go!: (next: Partial<Stage>) => Promise<void>;
      function Pane({ row, prs }: Pick<Stage, "row" | "prs">) {
        const [sheet, set] = useKept<{ key: string; intent: typeof intent } | null>(`${cell}:${row}:sheet`, null), w = all[row]; press = () => set({ key: w.prs[0]!.key, intent });
        return createElement(PrSheet, { workspace: prs ? w : { ...w, prs: [] }, prKey: sheet?.key ?? null, intent: sheet?.intent ?? null, press: sheet, theme, compact: false, browserReady: false, onClose: () => set(null) });
      }
      function Host() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return room.panel as never; }
      function App() {
        const [s, set] = useState<Stage>({ screen: 1, host: true, owner: true, row: "a", prs: true, built: 0 }); go = next => act(async () => { set(x => ({ ...x, ...next })); });
        return s.screen ? createElement("View", { key: s.screen }, s.host ? createElement(Host, null) : null, s.owner ? createElement(Pane, { key: way.keyed ? `${s.row}:${s.built}` : "one", row: s.row, prs: s.prs }) : null) : null;
      }
      let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(App, null)), { createNodeMock: () => ({ getClientRects: () => [1], contains: () => false, compareDocumentPosition: () => 0, focus() {} }) }); });
      const drawn = () => r.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel" || typeof n.props.onOpenChange === "function" && !!n.props.open).length;
      const merges = intent === "merge" ? 1 : 0;
      try {
        await act(async () => { press(); }); await tick(); assert.deepEqual([plain.prOpen(), drawn() > 0, checks], [true, true, merges], `${cell}: a press opens it`);
        for (const step of way.away) await go(step);
        if (way.esc) page.esc(); if (way.navigates) page.navigate("https://app/elsewhere");
        if (off) await act(async () => { publishDisplay({ ...on, [off]: false } as never); });
        for (const step of way.back) await go(step);
        await tick();
        assert.deepEqual([plain.prOpen(), drawn(), checks, readKept(at, null)], [false, 0, merges, null], `${cell}: nobody pressed`);
        await act(async () => { press(); }); await tick(); assert.deepEqual([plain.prOpen(), drawn() > 0, checks], [!off, true, merges * 2], `${cell}: the next press opens it`);
      } finally { await act(async () => { publishDisplay(on as never); plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); }
    });
  } finally { rpc.reply = was; client.clear(); }
});

test("a workspace's PR sheet in a small window: closing takes its history entry at once, and a wider window keeps the same dialog", async () => {
  const [{ PrSheet }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { pr, snapshot, workspace }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./fixtures")]);
  rpc.reply = () => new Promise(() => undefined);
  const w = workspace({ prs: [pr({ key: "example/app#142", repo: "example/app", number: 142, snapshot: snapshot({ title: "Retry declined cards", url: "https://github.com/example/app/pull/142" }) })] });
  await onPage(async page => {
    const g = globalThis as { innerWidth?: number; __nativeWindowWidth?: number }; g.innerWidth = g.__nativeWindowWidth = 700;
    try {
      let again!: () => void;
      // As Home and a brief draw it: only while it is open.
      function Owner() { const [on, set] = useState(true), [, n] = useState(0); again = () => n(x => x + 1); return on ? createElement(PrSheet, { workspace: w, prKey: "example/app#142", intent: null, theme, compact: false, browserReady: false, onClose: () => set(false) }) : null; }
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, createElement(Owner, null)); }
      let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Room, null))); });
      const dialog = () => r.root.findAll(n => typeof n.props.onOpenChange === "function" && n.props.open)[0]; const was = dialog(); assert.ok(was); assert.equal(page.at, 1);
      g.innerWidth = g.__nativeWindowWidth = 1600; await act(async () => { again(); }); assert.ok(dialog(), "the same dialog, never the wide one");
      await act(async () => { dialog()!.props.onOpenChange(false); }); await tick();
      assert.deepEqual([dialog(), page.at], [undefined, 0]);
      await act(async () => { r.unmount(); });
    } finally { delete g.__nativeWindowWidth; }
  });
});

/** What the popover reads together with its workspace (client/joined-reads.ts): one left without an answer would hold the workspace back too. */
const JOINED = new Set(["follow.cards", "follow.reviewer-settings"]);

test("the composer pill's popover, opened again, shows no PR that was open as it closed", async () => {
  const [{ PillPopover }, plain, { writeKept, readKept }, { QueryClientProvider }, { testQueryClient }, { rpc }, { until }] = await Promise.all([import("../client/pill"), import("../client/pr-panel"), import("../client/kept"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./support/until")]);
  const w = await tracked("Retry declined cards", [142]), key = `pill:${w.id}:sheet`, client = testQueryClient(), was = rpc.reply; let checks = 0; w.prs[0]!.snapshot!.reviewDecision = "APPROVED";
  // A question of its own, so the popover has something to draw.
  (w as { questions: unknown[] }).questions = [{ id: "Q1", title: "Which TTL", question: "How long should a retry wait?", options: [{ letter: "A", label: "An hour" }, { letter: "B", label: "A day" }], askedBy: w.mainAgentId, at: new Date().toISOString(), via: "ask" }];
  rpc.reply = (n: string) => { if (n === "follow.prepare-pr-action") checks++; return n === "follow.get" ? Promise.resolve({ workspace: w, revision: 1, error: null }) : JOINED.has(n) ? Promise.reject(new Error("not in this test")) : new Promise(() => undefined); };
  const none = () => () => undefined, deps = { inbox: { rows: () => [], subagents: () => ({}), recent: () => null, doneWindow: () => false, subscribe: none, version: () => 0 }, live: { all: () => [w], get: () => w, revisionOf: () => 1, subscribe: none, version: () => 0, refresh() {} }, openPanel() {}, openNext() {} };
  const Canvas = ({ children }: { children?: unknown }) => createElement("View", null, children as never);
  try {
    for (const width of [1440, 700]) await onPage(async () => {
      (globalThis as { innerWidth?: number }).innerWidth = width; checks = 0;
      const popover = async () => { let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(PillPopover, { context: "agent", agentId: w.mainAgentId, workspaceId: w.id, theme, layout: { compact: false }, close() {}, deps, Canvas, raw: true } as never)), { createNodeMock: (el: { props: { testID?: string; style?: { display?: string } } }) => el.props.style?.display === "none" ? { parentElement: rootOf([], { left: 500, width: 400 }) } : el.props.testID === "follow-up-pr-panel" ? { getClientRects: () => [1], contains: () => false, compareDocumentPosition: () => 0, focus() {} } : null }); }); await act(async () => { await until(() => !!client.getQueryData(["follow-up", "workspace", w.id]), "the workspace is read"); }); await tick(); return r; };
      const first = await popover(); await act(async () => { writeKept(key, { key: w.prs[0]!.key, intent: "merge" }, null as never); }); await tick();
      assert.deepEqual([plain.prOpen(), checks], [true, 1], `${width}: a press in it opens the PR`);
      await act(async () => { first.unmount(); }); assert.equal(plain.prOpen(), false);
      const again = await popover(); assert.deepEqual([plain.prOpen(), checks, readKept(key, null)], [false, 1, null], `${width}: nobody pressed`);
      await act(async () => { again.unmount(); });
    });
  } finally { rpc.reply = was; client.clear(); }
});

/** The composer pill's real popover over one workspace with PR #142 and one ask: what it shows, a press, and what changes in it. */
async function pillPopover() {
  const [{ PillPopover }, plain, { writeKept, readKept }, { QueryClientProvider }, { testQueryClient }, { rpc }, { until }] = await Promise.all([import("../client/pill"), import("../client/pr-panel"), import("../client/kept"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./support/until")]);
  const w = await tracked("Retry declined cards", [142]), key = `pill:${w.id}:sheet`, was = rpc.reply; w.prs[0]!.snapshot!.reviewDecision = "APPROVED";
  const asks = [{ id: "Q1", title: "Which TTL", question: "How long should a retry wait?", options: [{ letter: "A", label: "An hour" }, { letter: "B", label: "A day" }], askedBy: w.mainAgentId, at: new Date().toISOString(), via: "ask" }];
  const mine = w as unknown as { questions: unknown[] };
  let checks = 0, rows: unknown[] = [], undo = false, v = 0, client = testQueryClient(), r: Rendered | null = null; const heard = new Set<() => void>();
  rpc.reply = (n: string) => { if (n === "follow.prepare-pr-action") checks++; return n === "follow.get" ? Promise.resolve({ workspace: { ...w }, revision: 1, error: null }) : JOINED.has(n) ? Promise.reject(new Error("not in this test")) : new Promise(() => undefined); };
  const none = () => () => undefined, Canvas = ({ children }: { children?: unknown }) => createElement("View", null, children as never);
  const deps = { inbox: { rows: () => rows, subagents: () => ({}), recent: () => undo ? { agentIds: [w.mainAgentId], at: Date.now() } : null, doneWindow: () => false, subscribe: (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; }, version: () => v }, live: { all: () => [w], get: () => w, revisionOf: () => 1, subscribe: none, version: () => 0, refresh() {} }, openPanel() {}, openNext() {} };
  const now = new Date().toISOString(), row = (flagged: boolean) => ({ agentId: w.mainAgentId, status: "idle", needs: flagged ? { reasons: [{ reason: "finished", at: now, detail: "" }], since: now } : null, snooze: null, brief: null, signedOffAt: null, undoable: undo, seq: 1, muteTurn: false, enable_finish_flags: true, delegatedFrom: null });
  return {
    plain, checks: () => checks, kept: () => !!readKept(key, null),
    fresh() { checks = 0; mine.questions = asks; writeKept(key, null, null as never); client.clear(); client = testQueryClient(); },
    /** The chat's row is flagged (its section moves above Sign off) or no longer, or just signed off, or its one ask is settled (the section goes). */
    show: (what: string) => act(async () => { undo = what === "undo"; rows = [row(what === "flagged")]; v++; for (const f of [...heard]) f(); if (what === "settled") { mine.questions = []; client.setQueryData(["follow-up", "workspace", w.id], (d?: { workspace: object }) => d && { ...d, workspace: { ...d.workspace, questions: [] } }); } }),
    async open(copies = 1) {
      await act(async () => { r = create(createElement(QueryClientProvider, { client }, ...Array.from({ length: copies }, (_, key) => createElement(PillPopover, { key, context: "agent", agentId: w.mainAgentId, workspaceId: w.id, theme, layout: { compact: false }, close() {}, deps, Canvas, raw: true } as never))), { createNodeMock: (el: { props: { testID?: string; style?: { display?: string } } }) => el.props.style?.display === "none" ? { parentElement: rootOf([], { left: 500, width: 400 }) } : el.props.testID === "follow-up-pr-panel" ? { getClientRects: () => [1], contains: () => false, compareDocumentPosition: () => 0, focus() {} } : null }); });
      await act(async () => { await until(() => !!client.getQueryData(["follow-up", "workspace", w.id]), "the workspace is read"); }); await tick();
    },
    async press(intent: "merge" | null) { await act(async () => { writeKept(key, { key: w.prs[0]!.key, intent }, null as never); }); await tick(); },
    async close() { await act(async () => { plain.closePanel(); r?.unmount(); r = null; }); },
    said: () => r!.root.findAll(n => typeof n.props.title === "string").map(n => n.props.title as string).join("|"),
    /** How many dialogs and layers it draws. */
    drawn: () => r!.root.findAll(n => (n.type as unknown) === "Modal" && n.props.visible !== false).length,
    /** The PR's own dialog; the panel beside a narrow surface is a layer too. */
    dialog: () => !!r && !plain.prOpen() && r.root.findAll(n => (n.type as unknown) === "Modal" && n.props.visible !== false).length > 0,
    end() { rpc.reply = was; client.clear(); },
  };
}

test("a PR opened from the composer pill's popover stays open while the popover shows something else", async () => {
  const pill = await pillPopover();
  try {
    for (const [from, to] of [["plain", "flagged"], ["flagged", "plain"], ["flagged", "undo"], ["plain", "settled"]] as const) for (const width of [1440, 700]) for (const intent of ["merge", null] as const) await onPage(async () => {
      (globalThis as { innerWidth?: number }).innerWidth = width; const at = `${from} to ${to}, ${width}, ${intent}`;
      pill.fresh(); await pill.show(from); await pill.open(); const before = pill.said();
      await pill.press(intent);
      assert.deepEqual([pill.plain.prOpen(), pill.checks()], [true, intent ? 1 : 0], `${at}: a press opens it`);
      await pill.show(to); await tick(450);
      if (to !== "settled") assert.notEqual(pill.said(), before, `${at}: the popover shows something else`);
      assert.deepEqual([pill.plain.prOpen(), pill.checks(), pill.kept()], [true, intent ? 1 : 0, true], `${at}: nobody closed it`);
      await pill.close();
    });
  } finally { pill.end(); }
});

test("a press opens its PR once while the popover's content is mounted twice, and closing it closes it in both", async () => {
  const pill = await pillPopover();
  try {
    for (const width of [1440, 700]) for (const intent of ["merge", null] as const) await onPage(async () => {
      const g = globalThis as { innerWidth?: number; __nativeWindowWidth?: number }; g.innerWidth = g.__nativeWindowWidth = width; const at = `${width}, ${intent}`;
      pill.fresh(); await pill.show("plain"); await pill.open(2);
      for (const n of [1, 2]) {
        await pill.press(intent); await tick(60);
        assert.deepEqual([pill.plain.prOpen(), pill.drawn(), pill.kept()], [true, 1, true], `${at}: press ${n} opens one`);
        // Pressed again while its plan is still being read: nothing more starts, in either copy.
        await pill.press(intent); await tick(60);
        assert.deepEqual([pill.plain.prOpen(), pill.drawn(), pill.kept()], [true, 1, true], `${at}: press ${n} again keeps one`);
        assert.equal(pill.checks(), intent ? n : 0, `${at}: opening ${n} reads its merge plan once`);
        await act(async () => { pill.plain.closePanel(); }); await tick(60);
        assert.deepEqual([pill.plain.prOpen(), pill.drawn(), pill.kept()], [false, 0, false], `${at}: closed for good`);
      }
      await pill.close();
    });
  } finally { delete (globalThis as { __nativeWindowWidth?: number }).__nativeWindowWidth; pill.end(); }
});

test("without PRs beside the view, the composer pill's PR dialog lives in the section that opened it", async () => {
  const pill = await pillPopover();
  publishDisplay({ ...displayValues(), enable_pr_beside: false } as never);
  try {
    // Each step, whether the dialog shows and how often its merge check ran: what the popover did before the setting existed.
    for (const [from, ...steps] of [
      ["plain", ["closed", false, 1], ["settled", false, 1], ["flagged", false, 1], ["reopened", false, 1]],
      ["plain", ["flagged", true, 2]],
      ["flagged", ["plain", true, 2]],
      ["plain", ["settled", false, 1]],
      ["flagged", ["undo", false, 1], ["flagged", true, 2]],
      ["plain", ["reopened", true, 2]],
    ] as [string, ...[string, boolean, number][]][]) for (const width of [1440, 700]) for (const intent of ["merge", null] as const) await onPage(async () => {
      const g = globalThis as { innerWidth?: number; __nativeWindowWidth?: number }; g.innerWidth = g.__nativeWindowWidth = width; let at = `${from}, ${width}, ${intent}`;
      pill.fresh(); await pill.show(from); await pill.open(); await pill.press(intent);
      assert.deepEqual([pill.dialog(), pill.checks()], [true, intent ? 1 : 0], `${at}: a press opens it`);
      for (const [step, shown, checks] of steps) {
        at += ` > ${step}`;
        if (step === "closed") await pill.close(); else if (step === "reopened") { await pill.close(); await pill.open(); } else await pill.show(step);
        await tick(60); assert.deepEqual([pill.dialog(), pill.checks(), pill.plain.prOpen()], [shown, intent ? checks : 0, false], at);
      }
      await pill.close();
    });
  } finally { delete (globalThis as { __nativeWindowWidth?: number }).__nativeWindowWidth; pill.end(); publishDisplay({ ...displayValues(), enable_pr_beside: true } as never); }
});

test("turning PRs beside the view on moves the composer pill's open PR beside it; turning it off closes the panel, and the next press opens the dialog", async () => {
  const pill = await pillPopover(), set = (on: boolean) => act(async () => { publishDisplay({ ...displayValues(), enable_pr_beside: on } as never); });
  try {
    for (const on of [true, false]) for (const from of ["plain", "flagged"]) for (const intent of ["merge", null] as const) await onPage(async () => {
      const g = globalThis as { innerWidth?: number; __nativeWindowWidth?: number }; g.innerWidth = g.__nativeWindowWidth = 1440; const at = `${on ? "on" : "off"} first, ${from}, ${intent}`;
      await set(on); pill.fresh(); await pill.show(from); await pill.open(); await pill.press(intent);
      assert.deepEqual([pill.plain.prOpen(), pill.dialog()], [on, !on], `${at}: a press opens it`);
      const read = pill.checks(); await set(!on); await tick(60);
      if (on) assert.equal(pill.checks(), read, `${at}: its merge isn't read again`);
      assert.deepEqual([pill.plain.prOpen(), pill.dialog(), pill.kept()], [!on, false, !on], `${at}: one PR beside the view, or none`);
      if (on) { await pill.press(intent); assert.deepEqual([pill.plain.prOpen(), pill.dialog()], [false, true], `${at}: a press opens the dialog`); }
      await pill.close();
    });
  } finally { delete (globalThis as { __nativeWindowWidth?: number }).__nativeWindowWidth; await pill.close(); pill.end(); await set(true); }
});

test("a press opens a PR whose sheet mounts with it, in a development build too", async () => {
  const [{ PrSheet }, plain, { StrictMode }, { QueryClientProvider }, { testQueryClient }, { rpc }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("react"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string)]);
  const w = await tracked("Retry declined cards", [142]), was = rpc.reply; rpc.reply = () => new Promise(() => undefined);
  try { for (const width of [1440, 700]) await onPage(async () => {
    (globalThis as { innerWidth?: number }).innerWidth = width; const client = testQueryClient(); let press!: () => void;
    function Pane() { const [sheet, set] = useState<{ key: string } | null>(null); press = () => set({ key: w.prs[0]!.key }); return sheet && createElement(PrSheet, { workspace: w, prKey: sheet.key, intent: null, press: sheet, theme, compact: false, browserReady: false, onClose: () => set(null) }); }
    function Host() { return plain.usePrRoom(useRef(rootOf([])), theme).panel as never; }
    let r!: Rendered; await act(async () => { r = create(createElement(StrictMode, null, createElement(QueryClientProvider, { client }, createElement("View", null, createElement(Host, null), createElement(Pane, null))))); });
    await act(async () => { press(); }); await tick(); assert.equal(plain.prOpen(), true, `${width}`);
    await act(async () => { plain.closePanel(); r.unmount(); }); client.clear();
  }); } finally { rpc.reply = was; }
});

test("a PR opened from a brief reads its workspace once", async () => {
  const [{ openWorkspacePr }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string)]);
  const w = await tracked("Retry declined cards"), was = rpc.reply, live = { get: () => w, subscribe: () => () => undefined, revisionOf: () => 1 } as never; let reads = 0;
  rpc.reply = (name: string) => name === "follow.get" ? (reads++, new Promise(done => setTimeout(() => done({ workspace: w, revision: 1, error: null }), 30))) : new Promise(() => undefined);
  try { await onPage(async () => {
    function Room() { return plain.usePrRoom(useRef(rootOf([])), theme).panel as never; }
    const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); });
    await act(async () => { openWorkspacePr({ workspaceId: w.id, pr: w.prs[0]!, intent: "merge", live }); }); await tick(150);
    assert.deepEqual([plain.prOpen(), reads], [true, 1]);
    await act(async () => { plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); client.clear();
  }); } finally { rpc.reply = was; }
});

test("a link to the developer's own machine in the PR's words opens in its workspace, in the sheet and in the panel beside the view", async () => {
  const [{ PrSheet, openWorkspacePr }, plain, { registerBrowser, LinkWorkspaceProvider }, { QueryClientProvider }, { testQueryClient }, { rpc }, { until }] = await Promise.all([import("../client/pr-sheet"), import("../client/pr-panel"), import("../client/open-link"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./support/until")]);
  const url = "http://localhost:8787/report", key = "example/app#142", w = await tracked("Retry declined cards"), opened: unknown[] = [], off = registerBrowser({ openBrowser: (i: unknown) => { opened.push(i); } }), was = rpc.reply;
  rpc.reply = (name: string) => name === "follow.pr-detail" ? { key, body: `The [report](${url}) follows #215.`, images: {}, links: { "#215": "https://github.com/example/app/pull/215" }, threads: [], threadsTotal: 0, threadsCursor: null, files: [], filesTotal: 0, filesCursor: null, assignees: [], linked: [], checks: [], checksTotal: 0, mine: true }
    : name === "follow.get" ? Promise.resolve({ workspace: w, revision: 1, error: null }) : new Promise(() => undefined);
  const live = { get: () => w, subscribe: () => () => undefined, revisionOf: () => 1 } as never, sheet = createElement(PrSheet, { workspace: w, prKey: key, intent: null, theme, compact: false, browserReady: false, onClose() {} });
  try {
    for (const how of ["the sheet", "beside the view", "from a brief"]) await onPage(async () => {
      publishDisplay({ ...displayValues(), enable_pr_beside: how !== "the sheet" } as never); opened.length = 0;
      // The panel is drawn at the surface's root, outside what gives the view's own links their workspace.
      function Room() { const room = plain.usePrRoom(useRef(rootOf([])), theme); return createElement("View", null, room.panel as never, how === "from a brief" ? null : createElement(LinkWorkspaceProvider, { workspaceId: w.id, children: sheet })); }
      const client = testQueryClient(); let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Room, null))); });
      try {
        if (how === "from a brief") await act(async () => { openWorkspacePr({ workspaceId: w.id, pr: w.prs[0]!, intent: "merge", live }); });
        const link = (label: RegExp) => r.root.findAll(n => typeof n.props.onPress === "function" && n.props.accessibilityRole === "link" && label.test(JSON.stringify([n.props.children, n.props.accessibilityLabel])))[0];
        await act(async () => { await until(() => !!link(/report/), `${how}: the description`); });
        assert.equal(plain.prOpen(), how !== "the sheet", how);
        await act(async () => { link(/report/)!.props.onPress({ preventDefault() {}, stopPropagation() {}, nativeEvent: { button: 0 } }); });
        assert.deepEqual(opened, [{ url, workspaceId: w.id }], how);
        assert.ok(link(/#215/), `${how}: a PR its words name is a link (a-prs-text-links-what-it-names)`);
      } finally { await act(async () => { plain.closePanel(); }); await tick(); await act(async () => { r.unmount(); }); client.clear(); }
    });
  } finally { off(); rpc.reply = was; publishDisplay({ ...displayValues(), enable_pr_beside: true } as never); }
});

test("a view that goes away with no other screen opening takes the panel's history entry with it", async () => {
  await onPage(async (page, copy) => {
    const { panel, view } = await copy();
    await open(panel); assert.equal(page.at, 1);
    await act(async () => { view.unmount(); }); await tick(450);
    assert.equal(page.at, 0); assert.deepEqual(page.routed, []);
  });
});

/**
 * A long chat as Paseo draws it: only the rows near what is read are there, so one that is scrolled away, or that newer
 * ones pushed up, is dropped. `row`: a card of Follow-up's in it; `stays`: the composer's item, which outlives them.
 */
async function longChat(page: Page, panel: typeof import("../client/pr-panel"), stays: boolean, around: (el: unknown) => unknown = el => el) {
  const at = { left: 900, width: 500, hidden: false, /** The chat goes as another host is found for its panel. */ leaves: false };
  const node = (parentElement: unknown, more: object = {}) => ({ ...rootOf([], at), parentElement, ...more });
  const inside = (n: { parentElement?: unknown } | null | undefined, of: unknown): boolean => !!n && (n === of || inside(n.parentElement as never, of));
  const seen = { left: 0, width: 250 }, app: object = { ...rootOf([], { left: 0, width: 4000 }), parentElement: null, contains: (n: never) => inside(n, app) };
  const tab: object = node(app, { contains: (n: never) => { if (at.leaves) at.hidden = true; return inside(n, tab); } }), chat: object = node(tab, { scrolls: true, contains: (n: never) => inside(n, chat), querySelectorAll: () => page.found });
  (globalThis as { getComputedStyle?: unknown }).getComputedStyle = (n: { scrolls?: boolean }) => ({ display: "block", overflowY: n.scrolls ? "auto" : "visible" });
  const boxStyle: { display?: string } = {};
  const host = async (frame: object, kind: "chat" | "stays", more: unknown = null) => {
    let r!: Rendered;
    const el = () => around(createElement("View", null, createElement(panel.PrPanelHost, { theme, kind }), more as never)) as never;
    await act(async () => { r = create(el(), { createNodeMock: (el: { props: { testID?: string; style?: { display?: string } } }) => el.props.style?.display === "none" ? { parentElement: frame }
      : el.props.testID === "follow-up-pr-panel" ? { style: boxStyle, getClientRects: () => [1], contains: (n: unknown) => n === "in the panel", compareDocumentPosition: () => 0, focus() { page.focused++; }, addEventListener() {}, removeEventListener() {} } : null }); });
    let on = true;
    return { root: () => r.root, redraw: () => act(async () => { r.update(el()); }), bodies: () => on ? r.root.findAll(n => n.props.testID === "pr-body").length : 0, unmount: () => act(async () => { on = false; r.unmount(); }) };
  };
  const composer = stays ? await host(node(tab), "stays") : null;
  return { at, composer, boxStyle, compose: () => host(node(tab), "stays"), /** A row of Follow-up's in the sidebar, on screen whatever tab is. */ sidebar: () => host({ ...rootOf([], seen), parentElement: app }, "stays"), row: async (more?: unknown) => { const frame: object = node(chat, { contains: (n: never) => inside(n, frame) }); return { ...await host(frame, "chat", more), link: Object.assign(control(), { parentElement: frame as never }) }; } };
}

test("a PR opened from a chat stays while its chat is there, whichever rows Paseo drops, and goes with the chat", async () => {
  await onPage(async (page, copy) => {
    for (const stays of [true, false]) for (const leave of ["hidden", "unmounted"]) {
      const cell = `${stays ? "the composer's item" : "another row"} draws it, ${leave}`;
      const { panel } = await copy([], { left: 0, width: 10, hidden: true }); let mounts = 0;
      function Body() { useEffect(() => { mounts++; }, []); return createElement("View", { testID: "pr-body" }); }
      const { at, composer, row } = await longChat(page, panel, stays);
      const card = await row(), later = await row(); page.focused = 0;
      const bodies = () => [composer, card, later].reduce((n, h) => n + (h?.bodies() ?? 0), 0);
      page.fire("pointerdown", { target: card.link });
      await act(async () => { assert.ok(panel.openPanel({ label: "Pull request #142", draw: () => createElement(Body, null) })); });
      assert.deepEqual([bodies(), page.at], [1, 1], cell);
      page.fire("pointerdown", { target: {} }); // the developer is elsewhere on the page by now
      card.link.isConnected = false; await card.unmount(); await tick(450);
      assert.deepEqual([bodies(), page.at, page.focused, mounts], [1, 1, 1, stays ? 1 : 2], `${cell}: the same PR${stays ? ", with all it holds" : ""}, and it takes no focus`);
      // The row comes back as another one, and says the same: Close returns to it.
      const again = await row(); page.found = [again.link];
      await act(async () => { panel.closePanel(); }); await tick(); assert.deepEqual([bodies(), page.at, again.link.focused], [0, 0, 1], cell);
      page.fire("pointerdown", { target: again.link }); await open(panel); assert.equal(panel.prOpen(), true);
      await again.unmount(); assert.equal(panel.prOpen(), true, cell);
      if (leave === "hidden") await act(async () => { at.hidden = true; page.layout(); });
      else { at.hidden = true; await later.unmount(); await act(async () => { page.layout(); }); }
      assert.equal(panel.prOpen(), false, `${cell}: gone with its chat`);
      await tick(450); assert.equal(page.at, 0, cell);
      await composer?.unmount(); if (leave === "hidden") await later.unmount();
    }
    delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle; page.found = [];
  });
});

test("the composer's item and Follow-up's sidebar rows draw a chat's panel, and every other registration is untouched", async () => {
  await onPage(async (_page, copy) => {
    const { panel } = await copy(); const got = new Map<string, { Component: unknown }>();
    const take = (k: string) => (item: { Component: unknown }) => { got.set(k, item); };
    const Row = () => null, client = panel.withPrPanel({ addTimelineRenderer: take("row"), addComposerPillItem: take("composer"), addSidebarHeaderItem: take("sidebar"), addScreen: take("screen") } as never) as unknown as Record<string, (i: object) => void>;
    for (const k of ["addTimelineRenderer", "addComposerPillItem", "addSidebarHeaderItem", "addScreen"]) client[k]!({ Component: Row });
    const kind = (k: string) => { const C = got.get(k)!.Component as (p: object) => { props: { children: { props: { kind?: string } }[] } } | null; return C === Row ? "as it was" : C({ theme })!.props.children[0]!.props.kind; };
    assert.deepEqual(["row", "composer", "sidebar", "screen"].map(kind), ["chat", "stays", "stays", "as it was"]);
  });
});

test("a PR over the page goes with its chat when Paseo suspends the chat that was left, and isn't there on the way back", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy([], { left: 0, width: 10, hidden: true });
    // Paseo 0.22: React hides a suspended tree and ends its layout effects, but neither updates nor unmounts it.
    let suspend!: (on: boolean) => void; const never = new Promise(() => undefined);
    function Never(): null { throw never; }
    function Workspace({ children }: { children: unknown }) { const [away, set] = useState(false); suspend = set; return createElement(Suspense, { fallback: null } as never, children as never, away ? createElement(Never, null) : null); }
    const { at, composer, boxStyle, row } = await longChat(page, panel, true, el => createElement(Workspace, null, el as never)); const back = suspend, card = await row();
    page.fire("pointerdown", { target: card.link }); await open(panel); await card.unmount();
    assert.deepEqual([panel.prOpen(), boxStyle.display], [true, ""]);
    await act(async () => { back(true); at.hidden = true; page.layout(); });
    assert.deepEqual([panel.prOpen(), boxStyle.display], [false, "none"], "the chat was left");
    await act(async () => { at.hidden = false; back(false); });
    assert.equal(composer!.root().findAll(n => n.props.testID === "follow-up-pr-panel").length, 0, "it stays closed on the way back");
    await composer!.unmount(); delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  });
});

test("a PR handed on as its chat goes doesn't stay over the next screen", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy([], { left: 0, width: 10, hidden: true });
    const { at, compose, row } = await longChat(page, panel, false), card = await row();
    page.fire("pointerdown", { target: card.link }); await open(panel);
    const other = await compose(); // what stays: here only once the PR is open
    at.leaves = true; await card.unmount(); assert.deepEqual([at.hidden, panel.prOpen()], [true, false]);
    await other.unmount(); delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  });
});

let stop: (() => void) | null = null;
test.afterEach(() => { stop?.(); stop = null; });
/**
 * What a brief in a chat has in the app: the real list store (client/live.tsx) through the source index.client.tsx gives
 * its cards (`chatSource`), and the worker's own replies, the list's and `follow.get`'s, made by its list cache.
 */
async function briefs(page: Page, panel: typeof import("../client/pr-panel")) {
  const [{ BriefCard }, { briefSchema }, { QueryClientProvider }, { testQueryClient }, native, { createLiveStore }, { chatSource }, { ListCache }, { boundHistory }] = await Promise.all([import("../client/brief"), import("../shared/brief"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("../client/live"), import("../client/assistant-asks"), import("../server/list-cache"), import("../shared/history")]);
  type W = import("../shared/model").Workspace; type State = Parameters<InstanceType<typeof ListCache>["answer"]>[0];
  let state = { workspaces: [] as W[] } as State, fails: Error | null = null; const cache = new ListCache(), client = testQueryClient(), rpc = native.rpc as { reply: unknown }, was = rpc.reply;
  const list = async (_: unknown, i: { since?: number; patch?: boolean }) => ({ ...cache.answer(state, i?.since, { patch: i?.patch }), error: null });
  const store = createLiveStore({ rpc: list } as never); stop = () => store.stop(); const live = chatSource(store, { overseer: () => null, subscribe: () => () => undefined, version: () => 0 });
  rpc.reply = (name: string, { workspaceId }: { workspaceId?: string } = {}) => {
    if (name !== "follow.get") return new Promise(() => undefined);
    if (fails) return Promise.reject(fails);
    const w = state.workspaces.find(w => w.id === workspaceId && w.enable_tracking); return Promise.resolve({ workspace: w ? boundHistory(w) : null, revision: cache.revisionAt(state), error: null });
  };
  const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: (id: string) => live.get(id), live };
  const brief = (n: number) => briefSchema.parse({ id: `brief:${n}`, source: "agent", kind: "reviewers", ask: "Who reviews it?", at: new Date().toISOString(), workspaceId: "workspace", questionIds: [], decisions: [], moves: [{ kind: "add_reviewers", label: "Pick reviewers", prKey: `example/app#${n}`, url: null, agentId: null }] });
  const chat = await longChat(page, panel, true, el => createElement(QueryClientProvider, { client }, el as never));
  const card = (n = 142) => chat.row(createElement(BriefCard, { item: { data: brief(n) }, theme, layout: { compact: false }, agentId: "main-agent", deps } as never));
  return { composer: chat.composer!, card, client,
    /** The worker has these workspaces from now on, and the list hears of it. */
    has: async (...workspaces: W[]) => { state = { ...state, workspaces }; await act(async () => { store.refresh(); }); await tick(); },
    /** Another surface reads the workspace, and its copy is kept. */
    kept: async () => { const { readWorkspace } = await import("../client/workspace-data"), { workspaceKey } = await import("../client/keys"); client.setQueryData(workspaceKey("workspace"), await readWorkspace((rpc.reply as (n: string, i: unknown) => never).bind(null, "follow.get") as never, "workspace")); },
    fails: (e: Error | null) => { fails = e; },
    press: async (c: Awaited<ReturnType<typeof card>>) => { page.fire("pointerdown", { target: c.link }); await act(async () => { c.root().findAll(n => n.type === "Pressable" && /^Pick reviewers|^Add reviewers/.test(String(n.props.accessibilityLabel ?? "")))[0]!.props.onPress({ nativeEvent: { button: 0 } }); }); await tick(); },
    says: (words: string) => chat.composer!.root().findAll(n => n.type === "Text" && [n.props.children].flat().join("") === words).length,
    end: async () => { await act(async () => { panel.closePanel(); }); await tick(); await chat.composer!.unmount(); stop?.(); client.clear(); rpc.reply = was; delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle; } };
}
test("a merge check or a reviewer picker cancelled in a chat's panel or sheet stays cancelled when another row draws it on", async () => {
  const [{ PrControls }, plain, { QueryClientProvider }, { testQueryClient }, { rpc }, { pr, snapshot, workspace }, { emptyReviewerConfig }] = await Promise.all([import("../client/pr-controls"), import("../client/pr-panel"), import("@tanstack/react-query"), import("./support/query-client"), import("./support/native/plugin-client.mjs" as string), import("./fixtures"), import("../shared/reviewers")]);
  const it = pr({ key: "example/app#142", repo: "example/app", number: 142, snapshot: snapshot({ reviewDecision: "APPROVED", reviewers: { author: "noa-dev", requested: [], teams: [], reviewed: [], complete: true } } as never) }), w = workspace({ prs: [it] }), part = { key: it.key, repo: it.repo, number: 142, title: "Retry declined cards", url: it.snapshot!.url, head: "first-head", blockers: [] };
  const was = rpc.reply, client = testQueryClient(); let checks = 0;
  rpc.reply = (name: string) => name === "follow.prepare-pr-action" ? Promise.resolve({ id: `plan-${++checks}`, kind: "merge", workspaceId: w.id, prs: [part, part], blockers: [], via: "graphite" })
    : name === "follow.reviewer-settings" ? Promise.resolve({ config: emptyReviewerConfig(), repos: ["example/app"] }) : new Promise(() => undefined);
  try {
    for (const width of [1440, 700]) for (const intent of ["merge", "reviewers"] as const) await onPage(async page => {
      const cell = `${intent}, ${width}`; (globalThis as { innerWidth?: number }).innerWidth = width; checks = 0;
      const { row } = await longChat(page, plain, false, el => createElement(QueryClientProvider, { client }, el as never));
      const card = await row(), later = await row(), named = (c: typeof card, title: RegExp) => c.root().findAll(n => typeof n.props.onPress === "function" && title.test(String(n.props.title)))[0];
      page.fire("pointerdown", { target: card.link });
      await act(async () => { plain.openPanel({ label: "Pull request #142", draw: () => createElement(PrControls, { pr: it, workspace: w, theme, compact: false, browserReady: false, intent }) as never }); }); await tick();
      assert.ok(named(card, /^Cancel$/), `${cell}: open`); await act(async () => { named(card, /^Cancel$/)!.props.onPress(); });
      card.link.isConnected = false; await card.unmount(); await tick();
      assert.ok(named(later, /^Merge/), `${cell}: the other row draws it`); assert.deepEqual([!!named(later, /^Cancel$/), checks], [false, intent === "merge" ? 1 : 0], `${cell}: nobody pressed`);
      await act(async () => { plain.closePanel(); }); await tick(); await later.unmount();
    });
  } finally { rpc.reply = was; client.clear(); delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle; }
});

/** The workspace as the worker holds it, with these PRs. */
async function tracked(title: string, prs = [142, 215]) {
  const { pr, snapshot, workspace } = await import("./fixtures");
  return workspace({ prs: prs.map(n => pr({ key: `example/app#${n}`, repo: "example/app", number: n, snapshot: snapshot({ title: `${title} ${n}`, url: `https://github.com/example/app/pull/${n}` }) })) });
}

test("a PR a brief opened is the chat's: read anew while Paseo drops the brief's row, and closed, it stays closed when the row is back", async () => {
  const plain = await import("../client/pr-panel");
  await onPage(async page => {
    const g = globalThis as { innerWidth?: number };
    for (const width of [1440, 700]) {
      g.innerWidth = width;
      const { card, press, says, has, end } = await briefs(page, plain); await has(await tracked("Retry declined cards"));
      const first = await card(); await press(first);
      assert.equal(says("Retry declined cards 142"), 1, `${width}: open, drawn by what stays`);
      await first.unmount(); await tick();
      // Its `updatedAt` is the same: the list's revision alone says it changed.
      await has(await tracked("Retry cards for 72 hours"));
      assert.equal(says("Retry cards for 72 hours 142"), 1, `${width}: its row is gone, and it says what its workspace says now`);
      page.focused = 0; const back = await card(); await tick();
      assert.deepEqual([page.focused, says("Retry cards for 72 hours 142")], [0, 1], `${width}: the row is back, and the PR stays as it is`);
      await act(async () => { plain.closePanel(); }); await tick(); await back.unmount(); const again = await card(); await tick();
      assert.deepEqual([plain.prOpen(), page.at], [false, 0], `${width}: closed is closed`);
      await press(again); await again.unmount(); const other = await card(215); await press(other); await other.unmount(); const third = await card(); await tick();
      assert.deepEqual([says("Retry cards for 72 hours 215"), says("Retry cards for 72 hours 142")], [1, 0], `${width}: another PR keeps its place`);
      await third.unmount(); await end();
    }
  });
});

test("a brief's PR newer than the copy another surface kept opens, and one that its workspace no longer has closes and says so", async () => {
  const plain = await import("../client/pr-panel"), { errorToasts: toasts } = await import("./support/native/plugin-ui.mjs" as string) as { errorToasts: string[] };
  await onPage(async page => {
    const { card, press, says, has, kept, fails, end } = await briefs(page, plain), told = () => toasts.splice(0); told();
    await has(await tracked("Retry declined cards", [142])); await kept();
    await has(await tracked("Retry declined cards")); const row = await card(215); await press(row); await tick();
    assert.deepEqual([says("Retry declined cards 215"), told()], [1, []], "read once more before it counts as gone");
    await has(await tracked("Retry declined cards", [142])); await tick();
    assert.deepEqual([plain.prOpen(), told()], [false, ["Couldn't show #215: This workspace no longer has it."]], "taken out of the workspace");
    await has(await tracked("Retry declined cards")); await press(row); assert.equal(plain.prOpen(), true);
    // A read that fails finds nothing: the PR on screen stays.
    fails(new Error("The host is offline")); await has(); await tick();
    assert.deepEqual([plain.prOpen(), says("Retry declined cards 215"), told()], [true, 1, []], "its workspace left the list, and the read of it failed");
    fails(null); await has(await tracked("Retry declined cards")); await has(); await tick();
    assert.deepEqual([plain.prOpen(), told()], [false, ["Couldn't show #215: Follow-up has no record of this workspace."]], "the workspace itself is gone");
    await has(await tracked("Retry declined cards")); fails(new Error("The host is offline")); await press(row); await tick();
    assert.deepEqual([plain.prOpen(), told()], [false, ["Couldn't show #215: The host is offline"]], "a read that fails says why");
    fails(null); await row.unmount(); await end();
  });
});

test("Follow-up's sidebar row draws a chat's PR beside that chat, and it goes when the chat is hidden", async () => {
  await onPage(async (page, copy) => {
    const { floatPlace } = await import("../shared/pr-panel");
    const { panel } = await copy([], { left: 0, width: 10, hidden: true });
    const { at, sidebar, row } = await longChat(page, panel, false), stays = await sidebar();
    page.fire("pointerdown", { target: {} }); assert.equal(panel.openPanel(content("Pull request #142")), false, "no surface of its own: the caller goes to the full page");
    const card = await row(); page.fire("pointerdown", { target: card.link }); await open(panel);
    const left = () => ([stays.root().findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-panel")[0]!.props.style].flat(3) as { left?: number }[]).find(s => s?.left !== undefined)!.left;
    card.link.isConnected = false; (card.link as { parentElement: unknown }).parentElement = null; await card.unmount();
    // The window gets another width: it is placed again, with the pressed link gone.
    const g = globalThis as { __nativeWindowWidth?: number }; g.__nativeWindowWidth = 1500; await stays.redraw();
    const chat = { left: 900, right: 1400 }; assert.notEqual(floatPlace([chat], 1500).left, floatPlace([], 1500).left);
    assert.equal(left(), floatPlace([chat], 1500).left, "beside the chat"); delete g.__nativeWindowWidth;
    await act(async () => { at.hidden = true; page.layout(); }); assert.equal(panel.prOpen(), false);
    await stays.unmount(); delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  });
});

test("a PR handed on while the developer is in it keeps the focus", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy([], { left: 0, width: 10, hidden: true });
    const { row } = await longChat(page, panel, false), card = await row(), later = await row();
    page.fire("pointerdown", { target: card.link }); await open(panel); page.focused = 0;
    (page.document as { activeElement: unknown }).activeElement = "in the panel"; await card.unmount();
    assert.deepEqual([page.focused, panel.prOpen()], [1, true]);
    page.document.activeElement = null; await act(async () => { panel.closePanel(); }); await later.unmount();
    delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  });
});

test("a workspace's PR pressed again after the window got small stays beside the view", async () => {
  await onPage(async (page, copy) => {
    const g = globalThis as { innerWidth?: number }; let mounts = 0;
    function Body() { useEffect(() => { mounts++; }, []); return null; }
    const { dialog, shown } = await copy([], { left: 0, width: 700 }); const pr = () => ({ label: "Pull request #142", draw: () => createElement(Body, null) });
    await dialog(pr()); g.innerWidth = 700; await dialog(pr());
    assert.deepEqual([mounts, shown()], [1, 1]);
    await act(async () => { assert.equal(page.esc().down, false); }); assert.equal(shown(), 0);
  });
});

test("a PR that replaced another on the next screen leaves no Back that does nothing", async () => {
  await onPage(async (page, copy) => {
    const { panel } = await copy(); // a surface that stays through a navigation
    await open(panel); page.navigate("https://app/chat"); await open(panel, "Pull request #215");
    await act(async () => { panel.closePanel(); }); await tick(); assert.equal(page.location.href, "https://app/chat");
    page.history.back(); await tick(40); assert.deepEqual([page.at, page.location.href], [0, "https://app/home"]);
  });
});

test("a sheet Paseo closes as another screen opens never goes back from that screen", async () => {
  await onPage(async (page, copy) => {
    const at: At = { left: 0, width: 700 }; (globalThis as { innerWidth?: number }).innerWidth = 700;
    const { panel, shown } = await copy([], at); let onClose!: () => void;
    await act(async () => { panel.openPanel({ label: "Pull request #142", draw: p => { onClose = p.onClose; return createElement("View", null); } }); });
    assert.equal(panel.prOpen(), true);
    // Paseo 0.22: the workspace is hidden, its sheets close themselves, and only then the router enters the new address.
    at.hidden = true; await act(async () => { onClose(); }); page.navigate("/next"); await tick(500);
    assert.deepEqual([panel.prOpen(), shown(), page.location.href, page.entries.length, page.at], [false, 0, "/next", 3, 2]);
    // The entry it left is gone once the page is back on it.
    page.history.back(); await tick(60);
    assert.deepEqual([page.at, page.history.state?.followUpPrPanel], [0, undefined]);
  });
});

test("a PR opened just after its surface went is still open once the first one's owner is told", async () => {
  await onPage(async (_page, copy) => {
    const { panel } = await copy(); let press!: (k: string) => void, only!: (on: boolean) => void; const closed: string[] = [];
    function Owner() { const [at, set] = useState<{ k: string } | null>(null), k = at?.k ?? null; press = k => set({ k }); panel.usePanelSlot(k, at, k ?? "", () => null, () => { closed.push(k!); set(null); }); return null; }
    function Room() { const room = panel.usePrRoom(useRef(rootOf([])), theme); return room.panel as never; }
    function Home() { const [on, set] = useState(true); only = set; return createElement("View", null, on ? createElement(Room, null) : null, createElement(Owner, null)); }
    let r!: Rendered; await act(async () => { r = create(createElement(Home, null)); });
    await act(async () => { press("Pull request #142"); }); await act(async () => { only(false); });
    await act(async () => { only(true); }); await act(async () => { press("Pull request #215"); });
    await tick(450);
    assert.deepEqual([closed, panel.prOpen()], [["Pull request #142"], true]);
    await act(async () => { panel.closePanel(); r.unmount(); });
  });
});

/**
 * Every way a panel is drawn, and everything that can happen to it next. `docked` and `floating` are inside the view and
 * go where it goes; `layer` and `sheet` are drawn over the page, so they never outlast the view they were opened from.
 * A panel that is there still is the one that was opened: nothing in it starts over. A PR followed from it takes its
 * place: where it stands, or, once a sheet's or a dialog's window has the room, beside the view.
 */
type Place = "docked" | "floating" | "layer" | "sheet" | "hidden" | "closed";
const FOLLOW = "a PR in it is followed", WIDE_FOLLOW = "the window widens, then a PR in it is followed";
/** Pressed in the view behind it, which a sheet and a dialog keep from a press. */
const AGAIN = "the same PR is pressed again", OTHER = "another PR is pressed in the view";
const IN_VIEW = { [FOLLOW]: "floating", [WIDE_FOLLOW]: "docked", hidden: "hidden", "scrolled off, then hidden": "hidden", "hidden, then Back": "hidden" } as const;
/** Whatever width its view gets, a panel over the page stays as it is, and it ends once the view is hidden. */
const OVER = (p: Place, wide: Place = p) => ({ [FOLLOW]: p, [WIDE_FOLLOW]: wide, wider: p, narrower: p, "under 416 px": p, "scrolled off": p, hidden: "closed", "scrolled off, then hidden": "closed", "hidden, then shown": "closed", "hidden, then Back": "closed" } as const);
const LAYER = { ...OVER("layer"), [AGAIN]: "layer", [OTHER]: "layer" } as const;
const OPENED: Record<string, { at: At; as?: Surface; window?: number; place: Place; then: Record<string, Place> }> = {
  "docked": { at: { left: 0, width: 1160 }, place: "docked",
    then: { ...IN_VIEW, [FOLLOW]: "docked", wider: "docked", narrower: "floating", "under 416 px": "floating", "scrolled off": "docked", "hidden, then shown": "docked", [AGAIN]: "docked", [OTHER]: "docked" } },
  "floating in the view": { at: { left: 0, width: 700 }, place: "floating",
    then: { ...IN_VIEW, wider: "docked", narrower: "floating", "under 416 px": "floating", "scrolled off": "floating", "hidden, then shown": "floating", [AGAIN]: "floating", [OTHER]: "floating" } },
  "in a layer beside the view": { at: { left: 500, width: 400 }, place: "layer", then: LAYER },
  "in a layer over the page": { at: { left: 0, width: 300 }, place: "layer", then: LAYER },
  "from a chat row, the pill or the sidebar": { at: { left: 0, width: 700 }, as: "beside", place: "layer", then: LAYER },
  "as a sheet": { at: { left: 0, width: 700 }, window: 700, place: "sheet", then: OVER("sheet", "docked") },
  "as a sheet, from a chat row": { at: { left: 0, width: 700 }, as: "beside", window: 700, place: "sheet", then: OVER("sheet", "layer") },
  "as its owner's dialog": { at: { left: 0, width: 700 }, as: "dialog", window: 700, place: "sheet", then: OVER("sheet", "docked") },
};
const ENDS = ["the view unmounts", "another view opens a PR", "Close", "Esc", "Back"];
for (const [how, { at, as, window: innerWidth, place, then }] of Object.entries(OPENED)) test(`a panel opened ${how}: what each thing that happens next does to it`, async () => {
  await onPage(async (page, copy) => {
    for (const [next, want] of [...Object.entries(then), ...ENDS.map(e => [e, "closed"] as const)]) {
      (globalThis as { innerWidth?: number }).innerWidth = innerWidth ?? 1440;
      const cell = `${how}, ${next}`, was = { ...at }; let mounts = 0, onClose!: () => void;
      page.focused = page.boxes = 0;
      function Body(_: { sheet: boolean }) { useEffect(() => { mounts++; }, []); return null; }
      const { panel, view, also, resize, hide, scrollOff, dialog, redraw } = await copy([], was, as);
      const where = (): Place => {
        const body = view.root.findAll(n => (n.type as unknown) === Body)[0];
        if (!body) return "closed";
        if (body.props.sheet) return "sheet";
        if (view.root.findAll(n => n.type === "Modal").length) return "layer";
        if (was.hidden) return "hidden";
        return view.root.findAll(n => n.props.testID === "surface")[0]!.props.content ? "docked" : "floating";
      };
      const pr: PanelContent = { label: "Pull request #142", draw: p => { onClose = p.onClose; return createElement(Body, { sheet: p.sheet }); } };
      if (as === "dialog") await dialog(pr); else await act(async () => { panel.openPanel(pr); });
      assert.equal(where(), place, `${how}: opened`);
      const back = async () => { page.history.back(); await tick(); };
      const follow = () => act(async () => { page.fire("pointerdown", { target: control(undefined, [], true) }); panel.openPanel({ ...pr, label: "Pull request #215" }); });
      const pressed = control({ left: 0, right: Math.min(560, at.width) }), press = () => act(async () => { page.fire("pointerdown", { target: pressed }); panel.openPanel({ ...pr, draw: p => { onClose = p.onClose; return createElement(Body, { sheet: p.sheet }); } }); });
      const does: Record<string, () => Promise<unknown>> = {
        [AGAIN]: press, [OTHER]: press, [FOLLOW]: follow, [WIDE_FOLLOW]: async () => { (globalThis as { innerWidth?: number }).innerWidth = 1440; await resize(1160); await follow(); },
        wider: async () => { if (as === "dialog") { (globalThis as { innerWidth?: number }).innerWidth = 1440; await redraw(); } await resize(Math.max(1160, at.width + 240)); }, narrower: () => resize(at.width - (at.width > 700 ? 460 : 40)), "under 416 px": () => resize(280),
        "scrolled off": scrollOff, "scrolled off, then hidden": async () => { await scrollOff(); await hide(true); }, hidden: () => hide(true), "hidden, then shown": async () => { await hide(true); await hide(false); }, "hidden, then Back": async () => { await hide(true); await back(); },
        "the view unmounts": () => act(async () => { view.unmount(); }),
        "another view opens a PR": async () => { await also([]); await open(panel, "Pull request #215"); },
        Close: () => act(async () => { onClose(); }),
        // A sheet and a dialog are the host's own modal, whose Esc is its Close.
        Esc: () => act(async () => { if (place === "sheet") onClose(); else page.fire("keydown", { key: "Escape", target: null, preventDefault() {} }); }),
        Back: back,
      };
      await does[next]!();
      const now = next === "the view unmounts" ? "closed" : where();
      assert.equal(now, want, cell);
      if (next === AGAIN || next === OTHER) {
        assert.deepEqual([page.boxes, page.focused], [1, 2], `${cell}: the same box, with the focus`); if (next === AGAIN) assert.equal(mounts, 1, `${cell}: it keeps all it holds`);
        await act(async () => { panel.closePanel(); }); assert.equal(pressed.focused, 1, `${cell}: Close returns to that press`);
      } else if (next === FOLLOW || next === WIDE_FOLLOW) { if (place !== "sheet") assert.equal(page.focused, 2, `${cell}: it has the focus`); page.focused = 0; }
      else if (want !== "closed") assert.equal(mounts, 1, `${cell}: the same panel, with all it holds`);
      assert.ok(!was.hidden || now === "hidden" || now === "closed", `${cell}: nothing is left over the page that is shown instead`);
      await act(async () => { panel.closePanel(); }); await tick();
      await act(async () => { if (next !== "the view unmounts") view.unmount(); });
    }
  });
});
