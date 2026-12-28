import test from "node:test";
import assert from "node:assert/strict";
import { showAsk } from "../client/ask-in-sight";
import { rowChips, type RowChip } from "../shared/row-chips";
import { questionSchema } from "../shared/questions";
import { questionDraftKey } from "../shared/question-draft";
import { until } from "./support/until";

// a-chip-starts-what-it-says: a chip that would open its card picks the option on the card that the Assistant's chat
// already shows, when that chat is in sight. Every other time the card opens. Invented data only.

const KEY = questionDraftKey("w", "Q1");
type Fake = { key: string; events: string[]; [k: string]: unknown };
/** A page with one chat: its list, a card for `key` in it, and what lies on top of the list's points. */
function page(o: { key?: string; covered?: boolean; hidden?: boolean; disabledFor?: number }) {
  const events: string[] = [];
  let reads = 0;
  const list: Record<string, unknown> = { parentElement: null, scrollHeight: 2048, clientHeight: 640, getBoundingClientRect: () => o.hidden ? { left: 0, top: 0, right: 0, bottom: 0 } : { left: 64, top: 0, right: 512, bottom: 640 }, contains: (n: unknown) => n === list || n === card };
  const button = { getAttribute: () => reads++ < (o.disabledFor ?? 0) ? "true" : null, focus: () => { events.push("focus"); }, scrollIntoView: () => { events.push("button"); } };
  const card: Record<string, unknown> = { key: o.key ?? KEY, dataset: { ask: o.key ?? KEY }, events, parentElement: list, scrollHeight: 200, clientHeight: 200, getBoundingClientRect: () => ({ left: 72, top: 832, right: 504, bottom: 1280 }), contains: (n: unknown) => n === card, scrollIntoView: () => { events.push("card"); }, querySelector: () => button };
  return { events, card: card as Fake, doc: { querySelectorAll: () => [card], elementFromPoint: () => o.covered ? {} : list, defaultView: { innerWidth: 1360, innerHeight: 640, getComputedStyle: (n: unknown) => ({ overflowY: n === list ? "auto" : "visible" }) } } };
}

test("the chat with that question is in sight: it scrolls to the card and Start it has the focus", async () => {
  const p = page({ disabledFor: 2 });
  assert.equal(showAsk(KEY, p.doc as never), true);
  await until(() => p.events.includes("focus"));
  assert.deepEqual(p.events, ["card", "button", "focus"], "once the pick is drawn, never on a disabled button");
});

for (const [what, o] of [["another question's card", { key: questionDraftKey("w", "Q2") }], ["a chat with something over it", { covered: true }], ["a chat that isn't drawn", { hidden: true }]] as const) test(`${what}: the card opens as before, and nothing scrolls`, () => {
  const p = page(o);
  assert.equal(showAsk(KEY, p.doc as never), false);
  assert.deepEqual(p.events, []);
});
test("no chat, and no page at all (the phone app): the card opens", () => {
  assert.equal(showAsk(KEY, { ...page({}).doc, querySelectorAll: () => [] } as never), false);
  assert.equal(showAsk(KEY, undefined), false);
});

test("the chip itself: one place or the other, never both, with the option picked", { timeout: 120_000 }, async t => {
  const { createElement } = await import("react");
  type Node = { props: Record<string, unknown> };
  const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void }; act: (f: () => Promise<void> | void) => Promise<void> };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { bundleClient, newProbe } = await import("./support/view-probe");
  (globalThis as { __viewProbe?: unknown }).__viewProbe = newProbe();
  const m = await bundleClient(process.cwd(), "chip-open-chat", `export { ChipLine } from "./client/row-chips"; export { getDraft, setDraft } from "./client/question-draft";`) as Record<string, never>;
  const colors = new Proxy({}, { get: () => "#444444" }), theme = new Proxy({ colors }, { get: (o, k) => k in o ? o[k as "colors"] : colors });
  const g = globalThis as { document?: unknown }, was = g.document;
  t.after(() => { g.document = was; });
  const q = { ...questionSchema.parse({ id: "Q1", title: "Two are free", question: "Two are free", recommend: "A", askedBy: "a1", askedAt: "2026-11-23T09:00:00.000Z", mode: "work-around", options: [{ letter: "A", label: "Start it" }, { letter: "B", label: "Leave it" }] }),
    options: [{ letter: "A", label: "Start 1 workspace in acme/app: ACME-12", consequence: 'ACME-12 already has the workspace "Refunds".', starts: "1f2e3d4c" }, { letter: "B", label: "Leave it" }] };
  for (const chat of [true, false]) {
    const got: RowChip[] = [], p = page({ covered: !chat });
    (m.setDraft as (k: string, d: object) => void)(KEY, { choice: null, words: "" });
    let r!: ReturnType<typeof create>;
    await act(() => { r = create(createElement(m.ChipLine, { s: { key: "overseer", workspaceId: `w-${chat}`, chips: rowChips({ key: "question", agentId: null, workspaceId: "w", questions: [q] }) }, theme, layout: "wide", above: 16, onChip: (_: unknown, c: RowChip) => got.push(c) } as never)); });
    await act(() => { (r.root.findAll(n => typeof n.props.onLayout === "function")[0]!.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width: 640, height: 24 } } }); });
    const press = (at: number) => { g.document = p.doc; (r.root.findAll(n => typeof n.props.onPress === "function" && typeof n.props.accessibilityLabel === "string").at(at)!.props.onPress as (e: unknown) => void)({ nativeEvent: { detail: 1 } }); g.document = was; };
    await act(() => press(0));
    assert.equal((m.getDraft as (k: string) => { choice: string } | undefined)(KEY)?.choice, "A");
    assert.deepEqual(got.map(c => c.kind), chat ? [] : ["read"]);
    if (chat) await until(() => p.events.includes("focus")); else assert.deepEqual(p.events, []);
    // Open is the card, wherever the chat is.
    await act(() => press(-1));
    assert.deepEqual(got.map(c => c.kind), chat ? ["read"] : ["read", "read"]);
    await act(() => r.unmount());
  }
});
