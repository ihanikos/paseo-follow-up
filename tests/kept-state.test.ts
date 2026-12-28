import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createElement } from "react";
import { act, create } from "./support/render";

// open-work-survives-a-view-rebuild: Paseo rebuilds Follow-up's view when the window crosses 768 px (a rotate, a
// resize), so every component mounts again. What the developer has open or typed must come back.
const { useKept, forgetKept, writeKept } = await import("../client/kept");

type Seen = { value: unknown; set: (v: unknown) => void };
function Probe({ k, initial, out }: { k: string | null; initial: unknown; out: Seen }) {
  const [value, set] = useKept(k, initial);
  out.value = value; out.set = set as (v: unknown) => void;
  return null;
}

async function mount(k: string | null, initial: unknown) {
  const out = {} as Seen;
  let r!: ReturnType<typeof create>;
  await act(() => { r = create(createElement(Probe, { k, initial, out })); });
  return { out, unmount: () => act(() => r.unmount()) };
}

test("open-work-survives-a-view-rebuild: a remount under the same key reads the value back", async () => {
  forgetKept();
  const a = await mount("panel:w1:sheet", null);
  await act(() => a.out.set({ key: "pr-142", intent: null }));
  await a.unmount();
  // The view rebuilt: the same surface mounts again and its sheet is still open.
  const b = await mount("panel:w1:sheet", null);
  assert.deepEqual(b.out.value, { key: "pr-142", intent: null });
  // Another surface or workspace keeps its own.
  const other = await mount("panel:w2:sheet", null);
  assert.equal(other.out.value, null);
  // Closed (back to the initial value): forgotten, so the next mount starts closed.
  await act(() => b.out.set(null));
  await b.unmount();
  assert.equal((await mount("panel:w1:sheet", null)).out.value, null);
  // A null key is plain state.
  const plain = await mount(null, "");
  await act(() => plain.out.set("typed"));
  await plain.unmount();
  assert.equal((await mount(null, "")).out.value, "");
});

test("open-work-survives-a-view-rebuild: a draft comes back, and a send that clears it forgets it", async () => {
  forgetKept();
  const a = await mount("ask:w1", "");
  await act(() => a.out.set("Why does the retry cap at 45 s?"));
  await a.unmount();
  const b = await mount("ask:w1", "");
  assert.equal(b.out.value, "Why does the retry cap at 45 s?");
  await act(() => b.out.set(""));
  await b.unmount();
  assert.equal((await mount("ask:w1", "")).out.value, "");
});

test("a-clear-before-close-is-kept: a value set just before the component unmounts is what a remount reads", async () => {
  // Dispatch clears its words and closes in one go after a send. React runs a queued update only on the next render,
  // and an unmounted component has none, so a write made inside the updater never happened and the sent words came back.
  forgetKept();
  const a = await mount("dispatch:query:", "");
  await act(() => a.out.set("Investigate the flaky login test"));
  await act(() => { a.out.set("Investigate the flaky login test, again"); a.out.set(""); a.unmount(); });
  assert.equal((await mount("dispatch:query:", "")).out.value, "", "the cleared field stays cleared");
  const b = await mount("dispatch:query:", "");
  await act(() => { b.out.set("half typed"); b.out.set((v: unknown) => `${v as string}, then closed`); b.unmount(); });
  assert.equal((await mount("dispatch:query:", "")).out.value, "half typed, then closed", "words not sent still come back");
});

test("words cleared and put back before anything is drawn are on screen again", async () => {
  // A Delete that fails at once: its words were cleared with it, and come back.
  forgetKept(); const draft = { words: "Per client?" }, a = await mount("pr-review:edit:c1", null); await act(() => a.out.set(draft));
  await act(() => { writeKept<object | null>("pr-review:edit:c1", null, null); writeKept<object | null>("pr-review:edit:c1", draft, null); });
  assert.deepEqual(a.out.value, draft); await a.unmount(); forgetKept();
});

/**
 * Every open sheet and every draft on the workspace surfaces lives in useKept, never in a component's useState. A
 * state named like one (below) declared with useState fails here; a new one that must stay local goes in EXEMPT with why.
 */
const KEPT_NAMES = ["sheet", "question", "oldQuestion", "specOpen", "laterOpen", "laterSheet", "words", "choice", "picked", "query"];
const EXEMPT: Record<string, string> = {
  // Settings screens aren't inside the rebuilt workspace view and keep their own drafts.
  "compass-settings.tsx:words": "a Settings screen's field",
  "morning-brief-settings.tsx:picked": "a Settings screen's choice",
  // A selection, not something typed: it follows the list and resets whenever the query changes.
  "new.tsx:picked": "Dispatch's highlighted row",
  // The peek's sheet is phones only: crossing 768 px leaves the phone layout, where it has no place.
  "turn-view.tsx:sheet": "the phone-only peek sheet",
  "pr-link.tsx:sheet": "a PR link's long-press preview sheet: a peek, read-only, nothing typed in it",
  // A filter inside an open menu: the menu itself closes on a rebuild, so its search text has nothing to come back to.
  "pick-list.tsx:query": "a pick list's search, which lives and dies with its open menu",
};

test("open-work-survives-a-view-rebuild: no open sheet or draft is held in useState", async () => {
  const dir = new URL("../client/", import.meta.url);
  const found: string[] = [];
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".tsx"))) {
    const src = await readFile(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/const \[(\w+), set\w+\] = useState\b/g)) {
      if (!KEPT_NAMES.includes(m[1])) continue;
      const id = `${f}:${m[1]}`;
      if (id in EXEMPT) continue;
      found.push(id);
    }
  }
  assert.deepEqual(found, [], `kept outside the component with useKept (client/kept.ts): ${found.join(", ")}`);
});

test("words for a review last over a reload, until they are added or sent; nothing else does, and a page without storage goes on", async t => {
  const g = globalThis as { localStorage?: unknown }, was = Object.getOwnPropertyDescriptor(g, "localStorage"), m = new Map<string, string>();
  const put = (value: unknown) => Object.defineProperty(g, "localStorage", { value, configurable: true, writable: true });
  t.after(() => { if (was) Object.defineProperty(g, "localStorage", was); else delete g.localStorage; });
  put({ get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } });
  /** The module as a page that was just loaded has it. */
  const page = (n: number) => import(`../client/kept?reload=${n}`) as Promise<typeof import("../client/kept")>;
  const a = await page(1), box = "pr-review:acme/app#4417:line:a.ts|new|3", reply = "prs:acme/app#4417:T1:line-reply";
  a.writeKept(box, { words: "half a thought", code: null }, null as never); a.writeKept(reply, "Yes, but", ""); a.writeKept("prs:acme/app#4417:files-filter", "src", "");
  const b = await page(2); assert.deepEqual(b.keptKeys("prs:acme/app#4417:"), [reply]); assert.deepEqual(b.readKept(box, null), { words: "half a thought", code: null }); assert.equal(b.readKept(reply, ""), "Yes, but"); assert.equal(b.readKept("prs:acme/app#4417:files-filter", ""), "");
  b.writeKept(reply, "", ""); assert.equal((await page(3)).readKept(reply, ""), ""); m.set("follow-up:written:pr-review:x", "{"); assert.equal(b.readKept("pr-review:x", 7), 7);
  put({ get length() { throw new Error("shut off"); }, getItem() { throw new Error("shut off"); }, setItem() { throw new Error("full"); } }); const c = await page(4); c.writeKept(box, "kept here", ""); assert.equal(c.readKept(box, ""), "kept here"); assert.deepEqual(c.keptKeys("pr-review:"), [box]);
});
test("a storage that fails: what can't be read is said once, and what was cleared stays cleared", async t => {
  const g = globalThis as { localStorage?: unknown }, was = Object.getOwnPropertyDescriptor(g, "localStorage"), m = new Map<string, string>(); let fails = "";
  const on = (what: string) => { if (fails === what) throw new Error("not now"); };
  Object.defineProperty(g, "localStorage", { configurable: true, writable: true, value: { get length() { on("list"); return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => { on("read"); return m.get(k) ?? null; }, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { on("remove"); m.delete(k); } } });
  t.after(() => { if (was) Object.defineProperty(g, "localStorage", was); else delete g.localStorage; });
  const load = async (n: string) => { const k = await import(`../client/kept?fails=${n}`) as typeof import("../client/kept"), said: string[] = []; k.onTrouble(x => said.push(x)); return { k, said }; }, reply = "prs:acme/app#4417:T1:line-reply";
  const a = await load("1"); a.k.writeKept(reply, "Yes, but", ""); fails = "remove"; a.k.writeKept(reply, "", ""); assert.equal(a.k.readKept(reply, ""), "", "sent: it isn't a draft again"); assert.deepEqual(a.said, ["write"]);
  fails = "read"; const b = await load("2"); assert.equal(b.k.readKept(reply, ""), ""); assert.equal(b.k.written(reply), null); assert.deepEqual(b.said, ["read"], "once");
  fails = "list"; const c = await load("3"); assert.deepEqual(c.k.keptKeys("prs:"), []); assert.deepEqual(c.said, ["read"]);
  // Shut off altogether: nothing was ever kept there, so nothing is said before something can't be written.
  Object.defineProperty(g, "localStorage", { configurable: true, get() { throw new Error("shut off"); } }); const d = await load("4"); assert.equal(d.k.readKept(reply, ""), ""); assert.deepEqual(d.said, []); d.k.writeKept(reply, "Yes", ""); assert.deepEqual(d.said, ["write"]);
});
