/**
 * a-press-in-the-terminal-keeps-the-keyboard (run-on-the-card, invariant 1551): pressing, holding or selecting in a card's
 * terminal that has the keyboard changes nothing one can see. The browser moves the focus the way it does on the page.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { holdKeyboard } from "../client/terminal-keyboard";

/** A page with the terminal's box, its hidden field, a line of its text, and another field. */
function page() {
  type El = { name: string; focus(): void }; const on = new Map<string, (e: any) => void>(); let active: El | null = null, selected = "";
  const el = (name: string): El => ({ name, focus: () => move(self[name]!) }), self: Record<string, El> = {}; for (const n of ["field", "text", "box", "other"]) self[n] = el(n);
  const inside = (e: unknown) => !!e && (e as El).name !== "other";
  function move(to: El | null) { const from = active; if (from === to) return; active = to; if (inside(from)) on.get("focusout")?.({ target: from, relatedTarget: to }); if (inside(to)) on.get("focusin")?.({ target: to, relatedTarget: from }); }
  const seen: boolean[] = [], sent: string[] = [], box = { addEventListener: (k: string, f: (e: any) => void) => { on.set(k, f); }, removeEventListener: (k: string) => { on.delete(k); }, contains: inside };
  const stop = holdKeyboard(box as never, self.field as never, { on: v => { seen.push(v); }, key: e => { sent.push(e.key); }, selected: () => !!selected });
  return { self, seen, sent, on, stop, at: () => active?.name ?? null, select: (s: string) => { selected = s; },
    down(name: string, pointerType = "mouse") { on.get("pointerdown")?.({ pointerType }); let kept = false; on.get("mousedown")?.({ target: self[name], preventDefault: () => { kept = true; } }); if (!kept) move(inside(self[name]) && name !== "field" ? self.box! : self[name]!); return kept; },
    key(key: string, more: object = {}) { let went = false; on.get("keydown")?.({ key, target: active, preventDefault: () => { went = true; }, ...more }); return went; }, leave: () => move(self.other!) };
}

test("a held button, a press and a selection keep the keyboard; another field takes it", () => {
  const p = page(); p.self.field!.focus(); assert.deepEqual(p.seen, [true]);
  p.down("text"); assert.deepEqual(p.seen, [true], "held: nothing changes"); p.self.field!.focus(); assert.deepEqual(p.seen, [true], "and nothing on release");
  p.down("text"); p.select("Apply?"); assert.deepEqual(p.seen, [true]); p.key("Control"); assert.equal(p.at(), "box"); p.key("c", { ctrlKey: true }); p.key("c", { metaKey: true }); assert.equal(p.at(), "box", "the selection is copied, not lost"); assert.deepEqual(p.sent, []);
  p.key("y"); assert.equal(p.at(), "field", "the next key is the terminal's again"); assert.deepEqual(p.sent, ["y"]); p.select(""); p.key("c", { ctrlKey: true }); assert.deepEqual(p.sent, ["y", "c"], "nothing selected: Ctrl+C is the command's");
  p.leave(); assert.deepEqual(p.seen, [true, false]); p.key("y"); assert.equal(p.sent.length, 2);
});

test("selecting text never takes the keyboard when the terminal didn't have it", () => {
  const p = page(); p.leave(); p.down("text"); p.select("Apply?"); assert.deepEqual(p.seen, []); p.key("y"); assert.deepEqual([p.sent, p.at()], [[], "box"]);
});

test("a finger's tap leaves the phone's keyboard up; a mouse can still select", () => {
  const p = page(); assert.equal(p.down("text", "touch"), false, "no keyboard here yet"); p.self.field!.focus();
  assert.equal(p.down("text", "touch"), true); assert.equal(p.at(), "field"); assert.equal(p.down("text"), false); p.stop(); assert.equal(p.on.size, 0);
});
