import test from "node:test";
import assert from "node:assert/strict";
import { sourceFace, sourceTip } from "../shared/source-display";
import { applyTitle, HOVER_ATTR, wireHoverLabel } from "../shared/hover-title";
import type { BriefSource } from "../shared/brief-sources";

// an-icon-says-what-it-is: each icon in the Assistant's row of sources says what it is and what the Assistant reads
// there. 2026-12-17: four servers no product matched all wore the same database icon with nothing on hover.
type Row = Pick<BriefSource, "id" | "kind" | "label" | "server" | "adds" | "recipe">;
const ask = (server: string): Row => ({ id: `mcp:${server}`, kind: "ask", recipe: null, label: server, server, adds: "Asked each workday morning · a fast model picks the reads" });

test("servers no product matches never share one mark", () => {
  const faces = ["orbit-store", "kestrel", "plum-ops", "tidepool"].map(s => sourceFace(ask(s)));
  const marks = faces.map(f => f.brand ?? f.letter ?? f.icon);
  assert.equal(new Set(marks).size, marks.length, JSON.stringify(faces));
});

test("a server's name picks a fitting icon when one fits", () => {
  assert.equal(sourceFace(ask("acme-wiki")).icon, "FileText");
  assert.equal(sourceFace(ask("acme-calendar")).icon, "Calendar");
  assert.equal(sourceFace(ask("acme-wiki")).letter, undefined);
});

test("the tip names the source, its server when different, and what the Assistant reads there", () => {
  const recipe: Row = { id: "mcp:acme-cal", kind: "recipe", recipe: "calendar", label: "Calendar", server: "acme-cal", adds: "Your meetings" };
  assert.equal(sourceTip(recipe), "Calendar (acme-cal): reads your meetings.");
  assert.equal(sourceTip(recipe, "sign-in"), "Calendar (acme-cal): reads your meetings. Needs a sign-in.");
  assert.equal(sourceTip(ask("kestrel")), "Kestrel: asked each workday morning · a fast model picks the reads.");
  const known: Row = { id: "mcp:linear", kind: "recipe", recipe: "linear", label: "Linear", server: "linear", adds: "Your issue queue, swept each workday morning" };
  assert.equal(sourceTip(known, "failed"), "Linear: reads your issue queue, swept each workday morning. Isn't answering.");
});

test("a hover label's words are set on the node, never as a native title, and taken away with their text", () => {
  const attrs = new Map<string, string>([["title", "stale"]]);
  const node = { setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k), getAttribute: (k: string) => attrs.get(k) ?? null };
  applyTitle(node, "Close");
  assert.equal(attrs.get(HOVER_ATTR), "Close");
  assert.equal(attrs.has("title"), false, "Paseo's desktop window never draws a native title; Follow-up draws its own label");
  applyTitle(node, null);
  assert.equal(attrs.has(HOVER_ATTR), false);
  applyTitle(null, "x");
});

test("a re-render keeps a shown hover label up; an unmount or a pointer gone hides it", async () => {
  const shown: string[] = [];
  const hidden: string[] = [];
  const fns = new Map<string, (e: { pointerType?: string }) => void>();
  let hovered = false;
  let connected = true;
  const node = { addEventListener: (k: string, f: (e: { pointerType?: string }) => void) => void fns.set(k, f), removeEventListener: (k: string) => void fns.delete(k), matches: (q: string) => q === ":hover" && hovered, get isConnected() { return connected; } };
  const queue: (() => void)[] = [];
  const timers = { set: (f: () => void) => { queue.push(f); return queue.length; }, clear: () => {} };
  const flush = () => { while (queue.length) queue.shift()!(); };
  const show = (t: string) => void shown.push(t);
  const hide = (t: string) => void hidden.push(t);
  let off = wireHoverLabel(node, "Kestrel", show, hide, timers);
  fns.get("pointerenter")!({ pointerType: "mouse" }); hovered = true; flush();
  assert.deepEqual(shown, ["Kestrel"]);
  off(); off = wireHoverLabel(node, "Kestrel", show, hide, timers); flush();
  assert.deepEqual(hidden, [], "the same node, still under the pointer: the label stays");
  connected = false; off(); flush();
  assert.deepEqual(hidden, ["Kestrel"], "unmounted: the label goes with it");
});

test("a pressed control's label stays away though the press redraws it, until the pointer comes back; new words show", () => {
  const shown: string[] = [], fns = new Map<string, (e: { pointerType?: string }) => void>(), queue: (() => void)[] = [];
  const node = { addEventListener: (k: string, f: (e: { pointerType?: string }) => void) => void fns.set(k, f), removeEventListener: (k: string) => void fns.delete(k), matches: (q: string) => q === ":hover", isConnected: true };
  const timers = { set: (f: () => void) => { queue.push(f); return queue.length; }, clear: () => {} }, flush = () => { while (queue.length) queue.shift()!(); };
  const wire = (words: string) => wireHoverLabel(node, words, t => void shown.push(t), () => {}, timers);
  let off = wire("Add labels"); flush();
  assert.deepEqual(shown.splice(0), ["Add labels"]);
  fns.get("pointerdown")!({ pointerType: "mouse" });
  off(); off = wire("Add labels"); flush();
  off(); off = wire("Add labels"); flush();
  assert.equal(shown.length, 0, "the pointer never left: a redraw doesn't bring the label back over what the press opened");
  off(); off = wire("Copied"); flush();
  assert.deepEqual(shown.splice(0), ["Copied"], "the press changed the control's words, so they are news");
  fns.get("pointerleave")!({}); fns.get("pointerenter")!({ pointerType: "mouse" }); off(); off = wire("Add labels"); flush();
  assert.ok(shown.includes("Add labels"), "back on it, it says what it is again");
  off();
});

test("the fallback letter is a whole code point, not half of a surrogate pair", () => {
  assert.equal(sourceFace(ask("𐐨zorbel")).letter, "𐐀");
  assert.equal(sourceFace(ask("quillmoor")).letter, "Q");
});

test("the tip leads with the source's name as a title, in its own casing", () => {
  const fresh: Row = { ...ask("warehouse"), adds: "Not read yet. Preview to see what it would add." };
  assert.equal(sourceTip(fresh), "Warehouse: not read yet. Preview to see what it would add.");
  const cased: Row = { ...ask("mossbank"), label: "mossBank CRM", adds: "Reads accounts." };
  assert.equal(sourceTip(cased), "mossBank CRM (mossbank): reads accounts.");
});
