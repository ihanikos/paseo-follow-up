// dictation-boxes-use-the-local-engine (AGENTS.md invariant 482). With the paseo-dictation plugin installed, a box
// dictates through its engine: a live bar with the time and the words so far, Done puts the text in at the caret,
// × cancels, a failure keeps the recording with Retry and Download. Without the plugin there's no mic and no error.
// These render the real QuestionBody and ReplyBox under the native stand-in, with a fake mic and fake worker replies.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement as ce } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { questionSchema, type Question } from "../shared/questions";
import { engineBar } from "../shared/dictation";
import { clock, workspace } from "./fixtures";
import { until } from "./support/until.ts";
const createElement = (type: unknown, props: unknown, ...kids: unknown[]) => ce(type as never, props as never, ...(kids as never[]));

register("./support/native/hooks.mjs", import.meta.url);
type Node = { type: unknown; props: Record<string, any>; findAll(f: (n: Node) => boolean): Node[] };
type RenderOptions = { createNodeMock?: (el: Node) => unknown };
const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown, options?: RenderOptions) => { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void }; act: (f: () => Promise<void> | void) => Promise<void> };
const { QuestionBody } = await import("../client/questions");
const { ReplyBox } = await import("../client/reply-box");
const { engineMic, engineSession, forgetEngineCheck } = await import("../client/dictation");
const { forgetDrafts } = await import("../client/question-draft");
const { forgetKept } = await import("../client/kept");
const { rpcCalls, rpc } = await import("./support/native/plugin-client.mjs" as string) as {
  rpcCalls: { name: string; input: Record<string, any> }[];
  rpc: { reply: (name: string, input: any) => unknown };
};

const colors = new Proxy({}, { get: () => "#888888" });
const theme = new Proxy({ colors }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : colors) }) as never;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const question: Question = questionSchema.parse({
  id: "Q7", title: "Which retry policy?", question: "How should failed charges retry?", askedBy: "main-agent",
  askedAt: new Date(clock).toISOString(), mode: "stop", options: [],
});

/** The engine as the worker relays it: what each op answers, and every op sent. */
type Rec = { id: string; state: string; text: string; pending: number; error?: string };
let engine: { check: string; finish: (id: string) => Rec; get: (id: string) => Rec | null; retry: (id: string) => Rec };
let feed: ((samples: Float32Array, rate: number) => void) | null = null;
let micStopped = 0;
const ops = () => rpcCalls.filter(c => c.name === "follow.dictation").map(c => c.input.op as string);
const defaultReply = rpc.reply;

beforeEach(() => {
  forgetKept(); forgetDrafts();
  rpcCalls.length = 0; feed = null; micStopped = 0;
  engineSession.dismiss(); forgetEngineCheck();
  engine = {
    check: "ok",
    finish: id => ({ id, state: "done", text: "retry twice then email the customer", pending: 0 }),
    get: id => ({ id, state: "recording", text: "retry twice", pending: 0 }),
    retry: id => ({ id, state: "done", text: "retry once a day", pending: 0 }),
  };
  engineMic.available = () => true;
  engineMic.canSave = () => true;
  engineMic.open = async onAudio => { feed = onAudio; return { stop: () => { micStopped++; } }; };
  rpc.reply = (name, input) => {
    if (name === "follow.dictation-check") return { state: engine.check, version: engine.check === "ok" ? 2 : null };
    if (name !== "follow.dictation") return (defaultReply as (n: string, i: unknown) => unknown)(name, input);
    if (input.op === "start") return { recording: { id: input.id, state: "recording", text: "", pending: 0 } };
    if (input.op === "chunk") return { seq: input.seq };
    if (input.op === "finish") return { recording: engine.finish(input.id) };
    if (input.op === "get") return { recording: engine.get(input.id) };
    if (input.op === "retry") return { recording: engine.retry(input.id) };
    if (input.op === "wav") return { wav: "UklGRg==", name: "dictation.wav" };
    if (input.op === "warm") return { problem: null };
    return { recording: { id: input.id, state: "cancelled", text: "", pending: 0 } };
  };
});
test.after(() => { rpc.reply = defaultReply; engineMic.open = undefined; });

const settle = (ms = 10) => act(async () => { await new Promise(res => setTimeout(res, ms)); });

async function mount(el: unknown, options?: RenderOptions) {
  const client = testQueryClient();
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(() => { r = create(createElement(QueryClientProvider, { client }, el), options); }); await settle(); }
  finally { console.error = orig; }
  const all = (f: (n: Node) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n));
  const labelled = (label: RegExp) => all(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? "")))[0];
  const press = async (label: RegExp) => { const n = labelled(label); assert.ok(n, `a control labelled ${label}`); await act(async () => { await n.props.onPress(); }); await settle(); };
  const field = () => all(x => typeof x.props.onChangeText === "function")[0];
  const texts = () => all(x => typeof x.props.children === "string").map(x => x.props.children as string);
  return { press, labelled, field, texts, root: () => r.root, unmount: () => act(() => r.unmount()) };
}
const card = (options?: RenderOptions) => mount(createElement(QuestionBody, { workspace: workspace({ questions: [question] }), question, theme, now: clock, compact: false }), options);

test("no paseo-dictation engine: no mic and no error", async () => {
  engine.check = "absent";
  const c = await card();
  assert.equal(!!c.labelled(/Dictat/), false, "no mic");
  assert.ok(c.field(), "the field is there as before");
  assert.ok(!c.texts().some(t => /dictat|microphone/i.test(t)), "nothing said about it");
  await c.unmount();
});

test("an app that can't record (a phone) asks nothing and draws no mic", async () => {
  engineMic.available = () => false;
  const c = await card();
  assert.equal(!!c.labelled(/Dictat/), false);
  assert.equal(rpcCalls.some(x => x.name === "follow.dictation-check"), false, "no check without a mic to offer");
  await c.unmount();
});

test("record, see the words so far, Done: the text lands in the field and nothing is sent", async () => {
  const c = await card();
  await c.press(/^Dictate$/);
  assert.deepEqual(ops().slice(0, 2).sort(), ["start", "warm"]);
  assert.ok(c.texts().includes("Listening…"), "the bar says it's listening");
  assert.ok(c.texts().includes("0:00"));
  const marked = () => c.root().findAll(n => (n.props.dataSet as { dictating?: string } | undefined)?.dictating === "1").length > 0;
  assert.ok(marked(), "Esc is the recording's, before a panel's beside it (client/pr-panel.tsx)");
  // 11 s of speech: one part is cut, kept and sent; the poll reads the words so far.
  const loud = new Float32Array(16_000).map((_, i) => Math.sin(i / 3) * 0.5);
  await act(() => { for (let s = 0; s < 11; s++) feed!(loud, 16_000); });
  await settle(1_100);
  assert.ok(ops().includes("chunk"), "a part went to the engine");
  assert.ok(c.texts().includes("0:11"), "the clock runs");
  assert.ok(c.texts().includes("retry twice"), "the live words show");
  await c.press(/^Done: stop and put the text in$/);
  assert.equal(micStopped, 1, "the mic stopped"); assert.ok(!marked());
  assert.equal(c.field().props.value, "retry twice then email the customer");
  assert.ok(ops().includes("finish") && ops().includes("inserted"), "finished, then marked inserted");
  assert.equal(rpcCalls.some(x => x.name === "follow.answer-question"), false, "dictation never sends");
  await c.unmount();
});

test("× cancels: nothing goes in the field", async () => {
  const c = await card();
  await c.press(/^Dictate$/);
  await c.press(/^Cancel dictation/);
  assert.ok(ops().includes("cancel"));
  assert.equal(c.field().props.value ?? "", "");
  assert.ok(c.labelled(/^Dictate$/), "back to the mic");
  await c.unmount();
});

test("a failure keeps the recording: Retry transcribes it again, Download asks for the .wav", async () => {
  engine.finish = id => ({ id, state: "failed", text: "", pending: 0, error: "The engine stopped five times." });
  const c = await card();
  await c.press(/^Dictate$/);
  await c.press(/^Done: stop and put the text in$/);
  assert.ok(c.texts().includes("Couldn't transcribe. Your recording is saved."));
  await c.press(/^Download the recording/);
  assert.ok(ops().includes("wav"));
  await c.press(/^Retry transcribing/);
  assert.ok(ops().includes("retry"));
  assert.equal(c.field().props.value, "retry once a day");
  await c.unmount();
});

test("leaving the box mid-recording stops it, never drops it", async () => {
  const c = await card();
  await c.press(/^Dictate$/);
  await c.unmount();
  await settle();
  assert.equal(micStopped, 1);
  assert.ok(ops().includes("finish"), "stopped and finished, not cancelled");
  assert.equal(ops().includes("cancel"), false);
  assert.equal(ops().includes("inserted"), false, "text whose box is gone isn't marked inserted: it stays in the dictation plugin's Settings");
});

test("the reply box and the Assistant's box take the same mic, beside Add image and Send", async () => {
  const c = await mount(createElement(ReplyBox, { theme, compact: false, agentName: "the Assistant", onSend: async () => {}, target: { kind: "overseer" } }));
  await c.press(/^Dictate$/);
  await c.press(/^Done: stop and put the text in$/);
  assert.equal(c.field().props.value, "retry twice then email the customer");
  await c.unmount();
});

test("the bar's words: live, saving, slow, failed", () => {
  assert.deepEqual(engineBar({ phase: "recording", text: "", seconds: 75, pending: 0, saved: true, message: null }), { tone: "live", clock: "1:15", words: "Listening…", actions: ["cancel", "done"] });
  assert.equal(engineBar({ phase: "recording", text: "a ".repeat(100), seconds: 5, pending: 0, saved: true, message: null }).words.startsWith("…"), true, "the newest words show");
  assert.equal(engineBar({ phase: "transcribing", text: "", seconds: 0, pending: 3, saved: true, message: null }).words, "Still transcribing, your recording is saved · 3 parts left");
  assert.equal(engineBar({ phase: "transcribing", text: "", seconds: 0, pending: 1, saved: false, message: null }).words, "Saving your recording…");
  // Offline: "Saved on this device" only when it is; a part this device couldn't keep says to keep the page open.
  const away = { phase: "transcribing", text: "", seconds: 0, pending: 2, saved: false, message: null, offline: true };
  assert.equal(engineBar(away).words, "Saved on this device. It goes to your host when you're back online.");
  assert.equal(engineBar({ ...away, unsaved: true }).words, "Couldn't save on this device. Keep this page open until you're back online.");
  assert.equal(engineBar({ ...away, phase: "recording", unsaved: true }).words, "Couldn't save on this device. Keep this page open until you're back online.");
  // It outranks every other note: a mic that ended on its own ("What you said is kept") or a warning while recording.
  const lost = "Couldn't save on this device. Keep this page open until you're back online.";
  assert.deepEqual(engineBar({ ...away, unsaved: true, ended: "The mic stopped. What you said is kept." }), { tone: "warning", clock: null, words: lost, actions: [] });
  assert.equal(engineBar({ ...away, phase: "recording", unsaved: true, message: "The model is loading." }).words, lost);
  assert.deepEqual(engineBar({ phase: "failed", text: "", seconds: 0, pending: 0, saved: true, message: "x" }).actions, ["retry", "download", "dismiss"]);
});

test("a dictated field's place goes on its column, so a field beside Send can't be pushed wide by the bar's words", async () => {
  const { splitPlace } = await import("../client/dictation");
  const { wrap, own } = splitPlace({ flex: 1, minHeight: 44, paddingHorizontal: 10, borderWidth: 1 });
  assert.deepEqual(wrap, { flex: 1, minWidth: 0, minHeight: 44 }, "the column keeps the field's minHeight; heights only, so it still shrinks sideways beside Send");
  assert.deepEqual(own, { minHeight: 44, paddingHorizontal: 10, borderWidth: 1, flexGrow: 1, flexShrink: 1, flexBasis: "auto" },
    "the field fills the column and gives up height when the column gets less, never the bar (Report an issue on a phone)");
  // A field with nothing about its place keeps its style as it was, and its column none.
  const plain = { minHeight: 44 };
  assert.deepEqual(splitPlace(plain), { own: plain });
  assert.deepEqual(splitPlace([{ width: "100%" }, { marginTop: 4, padding: 8 }]).wrap, { width: "100%", marginTop: 4 });
});

test("a field that fills its sheet gives up height to the bar, never the other way (Report an issue on a phone)", async () => {
  const { DictatedField } = await import("../client/dictation");
  const flat = (style: unknown): Record<string, unknown> => Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : (style as Record<string, unknown>) ?? {};
  const c = await mount(createElement(DictatedField, { theme, compact: true, value: "", onChangeText: () => undefined, accessibilityLabel: "Describe it", multiline: true, style: { flex: 1, minHeight: 72 } }));
  await c.press(/^Dictate$/);
  const root = c.root();
  const bar = root.findAll(n => n.props.accessibilityLiveRegion === "polite")[0];
  assert.ok(bar, "the bar is up");
  assert.equal(flat(bar.props.style).flexShrink, 0, "the bar keeps its height");
  const input = c.root().findAll(n => typeof n.props.onChangeText === "function" && n.props.style !== undefined).at(-1)!;
  assert.equal(flat(input.props.style).flexShrink, 1, "the field is what shrinks");
  // ...but never below its own minHeight, and its column never gets less than the field plus the bar, so a sheet too
  // short for them grows and scrolls instead of drawing the field under the bar (the keyboard-up render: field gone).
  const column = () => root.findAll(n => typeof n.type === "string" && flat(n.props.style).flex === 1 && "minHeight" in flat(n.props.style))[0];
  assert.ok(column(), "the field's column");
  assert.equal(flat(column().props.style).minHeight, 72, "the field's minHeight before the bar is measured");
  // The column measures the bar's box around it (the bar's own onLayout only keeps it in view).
  const measured = root.findAll(n => typeof n.props.onLayout === "function" && n.props.accessibilityLiveRegion !== "polite" && n.findAll(m => m.props.accessibilityLiveRegion === "polite").length > 0).at(-1)!;
  await act(async () => { measured.props.onLayout({ nativeEvent: { layout: { height: 88 } } }); });
  assert.equal(flat(column().props.style).minHeight, 72 + 88 + 6, "the field, the gap and the bar");
  const box = root.findAll(n => typeof n.type === "string" && flat(n.props.style).position === "relative" && flat(n.props.style).flexShrink === 1)[0];
  assert.equal(flat(box?.props.style).minHeight, 72, "the field's own box keeps its minHeight while it gives way to the bar");
  await c.press(/Cancel dictation/);
  assert.equal(flat(column().props.style).minHeight, 72, "the bar's room goes when the bar does");
  await c.unmount();
});

// a-dictation-mic-can-end-on-its-own, a-dropped-connection-never-loses-a-recording (invariant 860): the recorder is
// paseo-dictation's own (client/dictation-kit/, its tests copied beside it); these check Follow-up's layer over it.
const speech = () => new Float32Array(16_000).map((_, i) => Math.sin(i / 3) * 0.5);

test("a phone that locks mid-recording keeps what was said: the bar says why, then the text lands in the field", async () => {
  let ended: ((problem: string | null) => void) | null = null;
  engineMic.open = async (onAudio, _onLevel, onEnded) => { feed = onAudio; ended = onEnded; return { stop: () => { micStopped++; } }; };
  let done = false;
  engine.finish = id => ({ id, state: "transcribing", text: "", pending: 1 });
  engine.get = id => done ? { id, state: "done", text: "retry twice", pending: 0 } : { id, state: "transcribing", text: "", pending: 1 };
  const { MIC_TAKEN } = await import("../client/dictation-kit/session");
  const c = await card();
  await c.press(/^Dictate$/);
  await act(() => { for (let s = 0; s < 3; s++) feed!(speech(), 16_000); });
  await act(async () => { ended!(MIC_TAKEN); });
  await settle(50);
  assert.equal(micStopped, 1, "the mic is closed");
  assert.ok(c.texts().includes(MIC_TAKEN), "the bar says the screen locked and what was said is kept");
  assert.ok(ops().includes("finish") && !ops().includes("cancel"), "stopped and transcribed, never dropped");
  done = true;
  await settle(1_100);
  assert.equal(c.field().props.value, "retry twice");
  await c.unmount();
});

test("a mic that ends before anything was said is an error, never Listening over a dead mic", async () => {
  let ended: ((problem: string | null) => void) | null = null;
  engineMic.open = async (onAudio, _onLevel, onEnded) => { feed = onAudio; ended = onEnded; return { stop: () => { micStopped++; } }; };
  const c = await card();
  await c.press(/^Dictate$/);
  await act(async () => { ended!(null); });
  await settle();
  assert.ok(!c.texts().includes("Listening…"));
  assert.ok(c.texts().some(t => /stopped sending sound/.test(t)), "says the mic went quiet");
  assert.ok(ops().includes("cancel"), "nothing to keep");
  await c.unmount();
});

test("Done while the host can't be reached keeps asking: saved on this device, never failed", async () => {
  let refusals = 1;
  const reply = rpc.reply;
  rpc.reply = (name, input) => {
    if (name === "follow.dictation" && input.op === "finish" && refusals-- > 0) throw new Error("connection lost");
    return reply(name, input);
  };
  const c = await card();
  await c.press(/^Dictate$/);
  await act(() => { for (let s = 0; s < 3; s++) feed!(speech(), 16_000); });
  await c.press(/^Done: stop and put the text in$/);
  assert.ok(c.texts().includes("Saved on this device. It goes to your host when you're back online."));
  assert.ok(!c.texts().includes("Couldn't transcribe. Your recording is saved."), "not a failure");
  await settle(700);
  assert.equal(c.field().props.value, "retry twice then email the customer", "asked again and the text landed");
  await c.unmount();
});

test("parts a reload left on this device go to the host once a box can reach it; a toast says where the text is", async () => {
  const { EngineSession } = await import("../client/dictation-engine");
  type Part = { host: string; id: string; seq: number; pcm: Uint8Array; final: boolean };
  const stored: Part[] = [0, 1].map(seq => ({ host: "follow-up", id: "fuold000001", seq, pcm: new Uint8Array(3_200), final: seq === 1 }));
  const sent: string[] = [];
  const toasts: string[] = [];
  const session = new EngineSession({
    pollMs: 5, uploadBackoffMs: () => 1, orphaned: text => toasts.push(text),
    mirror: {
      async put(part) { stored.push(part as Part); },
      async drop(part) { const i = stored.findIndex(p => p.id === part.id && p.seq === part.seq); if (i >= 0) stored.splice(i, 1); },
      async pending(host) { return stored.filter(p => p.host === host); },
    },
  });
  let transcribed = false;
  session.connect(async input => {
    sent.push(input.op === "chunk" ? `chunk ${input.seq}` : input.op);
    if (input.op === "chunk") return { seq: input.seq };
    // The recorder finishes what the host has (all its parts), whatever state the old page left it in.
    if (input.op === "finish") { transcribed = true; return { recording: { id: input.id, state: "transcribing", text: "", pending: 2 } }; }
    if (input.op === "get") return { recording: { id: (input as { id: string }).id, state: transcribed ? "done" : "transcribing", text: "the old note", pending: 0 } };
    return { recording: { id: (input as { id: string }).id, state: "recording", text: "", pending: 0 } };
  });
  await until(() => toasts.length > 0, "the toast for the old recording");
  assert.deepEqual(sent.slice(0, 4), ["start", "chunk 0", "chunk 1", "finish"], "sent in order, then finished");
  assert.equal(stored.length, 0, "dropped from this device once the host has them");
  assert.deepEqual(toasts, ["the old note"]);
  assert.equal(sent.includes("inserted"), false, "its box is gone, so it stays in the dictation plugin's Settings");
});

test("Paseo's phone app can't save a file from a plugin: a failed bar offers Retry, never a Download that does nothing", async () => {
  engineMic.canSave = () => false;
  engine.finish = id => ({ id, state: "failed", text: "", pending: 0, error: "The engine stopped five times." });
  const c = await card();
  await c.press(/^Dictate$/);
  await c.press(/^Done: stop and put the text in$/);
  assert.ok(c.texts().includes("Couldn't transcribe. Your recording is saved."));
  assert.equal(!!c.labelled(/^Download the recording/), false, "no Download on the phone app");
  assert.ok(c.labelled(/^Retry transcribing/), "Retry stays");
  await c.unmount();
});

// ask-keeps-room-for-its-words (invariant 482): on a phone Home's ask sits beside five icon buttons, and its mic and
// Add image took the words' last 44 px, so the field drew no input at all (Home at 390, 2026-12-15). On a phone the
// ask is the field alone until it's in use; then it takes the row, with its mic and Add image.
test("a phone's Home ask keeps room for its words: the mic and Add image come with the whole row, once it's in use", async () => {
  const { SearchField } = await import("../client/home-chrome");
  const { useImageAttachments } = await import("../client/image-attach");
  const { useState } = await import("react");
  const wide: boolean[] = [];
  function Ask({ dense }: { dense: boolean }) {
    const [query, setQuery] = useState("");
    const images = useImageAttachments({ target: { kind: "overseer" } });
    const omnibox = { query, setQuery, move: () => {}, inputRef: { current: null }, askOn: true, images, setPhysical: () => {}, onSearchLayout: () => {}, enterItem: () => null } as never;
    return createElement(SearchField, { theme, omnibox, dense, onEnter: () => {}, onWide: (w: boolean) => wide.push(w) });
  }
  const phone = await mount(createElement(Ask, { dense: true }));
  assert.equal(!!phone.labelled(/^Dictate$/), false, "idle on a phone: the field alone, so its words have the room");
  const pill = phone.root().findAll(n => n.type === "View" && n.props.style?.flexDirection === "row" && n.props.style?.height === 44)[0];
  assert.equal(pill?.props.style.minHeight, 44, "and it keeps its 44 px height with no controls in it (it fell to its text, 19 px)");
  assert.notEqual(wide.at(-1), true, "the row keeps its icon buttons");
  await act(() => { phone.field().props.onFocus?.(); }); await settle();
  assert.ok(phone.labelled(/^Dictate$/), "in use: the mic is there");
  assert.equal(wide.at(-1), true, "and the ask takes the row");
  await phone.press(/^Dictate$/);
  await act(() => { phone.field().props.onBlur?.(); }); await settle();
  assert.equal(wide.at(-1), true, "a recording keeps the row while the keyboard is down");
  assert.ok(phone.labelled(/^Done: stop and put the text in$/), "and its Done");
  const bar = phone.root().findAll(n => n.props.accessibilityLiveRegion === "polite")[0];
  const floats = (n: Node | null): boolean => { for (let p = n as (Node & { parent?: Node | null }) | null; p; p = p.parent ?? null) if (p.props?.style?.position === "absolute") return true; return false; };
  assert.equal(floats(bar), false, "on a phone the bar is in the page's flow: it pushes the counts and Catch up down, never over them");
  await phone.press(/^Done: stop and put the text in$/);
  assert.equal(phone.field().props.value, "retry twice then email the customer");
  assert.equal(wide.at(-1), true, "words in the ask keep it wide");
  await phone.unmount();
  assert.equal(wide.at(-1), false, "leaving Home gives the row back");
  const desk = await mount(createElement(Ask, { dense: false }));
  assert.ok(desk.labelled(/^Dictate$/), "a desktop's ask has room: the mic is always there");
  await desk.unmount();
});

// a-dictating-box-stays-open (invariant 482): a pick's note is one quiet line until it's in use; its recording counts
// as in use, so the field keeps its height under the bar instead of shrinking to the placeholder with the mic over the
// option above and the bar over the next (phone, 2026-12-15). Every box that goes quiet asks DictationField (`open`).
test("a pick's note stays open while its mic records, after the caret has left it", async () => {
  const picky: Question = questionSchema.parse({ ...question, id: "Q8", options: [
    { letter: "A", label: "Retry once a day" }, { letter: "B", label: "Retry with backoff" }, { letter: "C", label: "Ask for another card" }] });
  const c = await mount(createElement(QuestionBody, { workspace: workspace({ questions: [picky] }), question: picky, theme, now: clock, compact: true }));
  const pick = c.labelled(/Retry with backoff/);
  assert.ok(pick, "option B");
  await act(async () => { await pick.props.onPress(); }); await settle();
  const note = () => c.field();
  assert.equal(note().props.numberOfLines, 1, "an unused note is one quiet line");
  await act(() => { note().props.onFocus?.(); }); await settle();
  await c.press(/^Dictate$/);
  await act(() => { note().props.onBlur?.(); }); await settle();
  assert.equal(note().props.numberOfLines, undefined, "recording: the note keeps its full height");
  assert.ok(c.labelled(/^Done: stop and put the text in$/), "and its mic (Done) stays in the field");
  await c.unmount();
});

// the-bar-lines-up-with-its-field (invariant 482): Dispatch's task is a borderless field in a box of its own, and its
// bar ran edge to edge into the box's rounded corners while the words sat 14 px in (2026-12-15, Dispatch renders).
test("the bar keeps a borderless field's side padding, and spans a field that is its own box", async () => {
  const { DictatedField, sideInset } = await import("../client/dictation");
  assert.equal(sideInset({ paddingHorizontal: 14, paddingTop: 12 }), 14, "Dispatch's task: borderless, 14 px in");
  assert.equal(sideInset({ borderWidth: 1, paddingHorizontal: 10 }), 0, "a bordered field is the box: the bar spans it");
  assert.equal(sideInset([{ padding: 10 }, { paddingLeft: 12 }]), 12);
  const c = await mount(createElement(DictatedField, { theme, compact: true, value: "", onChangeText: () => undefined, accessibilityLabel: "Task", multiline: true, style: { paddingHorizontal: 14, paddingTop: 12 } }));
  await c.press(/^Dictate$/);
  const barBox = c.root().findAll(n => typeof n.props.onLayout === "function" && n.props.style?.flexShrink === 0)[0];
  assert.ok(barBox, "the bar is up");
  assert.equal(barBox.props.style.marginHorizontal, 14, "it lines up with the words");
  await c.unmount();
});

// dictating-puts-the-keyboard-away (invariant 482): on a phone the mic puts the keyboard away; it took the room the
// field and its bar need (Report an issue with the keyboard up, 2026-12-15).
test("a phone's mic puts the keyboard away when dictation starts; a desktop's leaves focus alone", async () => {
  const rn = await import("react-native" as string) as { Keyboard: { dismiss: () => void } };
  const { DictatedField } = await import("../client/dictation");
  let dismissed = 0; const orig = rn.Keyboard.dismiss; rn.Keyboard.dismiss = () => { dismissed++; };
  try {
    for (const compact of [false, true]) {
      const c = await mount(createElement(DictatedField, { theme, compact, value: "", onChangeText: () => undefined, accessibilityLabel: "Describe it", multiline: true }));
      await c.press(/^Dictate$/);
      assert.equal(dismissed, compact ? 1 : 0, compact ? "phone: the keyboard goes" : "desktop: nothing");
      await c.press(/^Done: stop and put the text in$/);
      await c.unmount();
    }
  } finally { rn.Keyboard.dismiss = orig; }
});

// a-live-bar-stays-above-the-dock (invariant 887): on a phone the mic puts the keyboard away, so nothing has focus while
// recording and the focused-field reveal never runs. Report an issue's Done sat under its Start report dock until you
// scrolled (2026-12-16). The bar scrolls itself into view whenever it appears or grows, in any scroll view, any dock.
test("a live bar scrolls itself into view when it appears or grows, with the 16 px gap, so a dock never covers Done", async () => {
  const reveals: { block?: string; margin?: string }[] = [];
  const c = await card({ createNodeMock: el => {
    if ((el.props as { accessibilityLiveRegion?: string }).accessibilityLiveRegion !== "polite") return null;
    const style: { scrollMarginBottom?: string } = {};
    return { style, scrollIntoView: (o?: { block?: string }) => reveals.push({ block: o?.block, margin: style.scrollMarginBottom }) };
  } });
  await c.press(/^Dictate$/);
  const bar = () => c.root().findAll(n => typeof n.type !== "string" && n.props.accessibilityLiveRegion === "polite" && typeof n.props.onLayout === "function")[0];
  assert.ok(bar(), "the bar is up");
  const layout = (height: number) => act(() => { bar().props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } }); });
  await layout(44);
  assert.deepEqual(reveals, [{ block: "nearest", margin: "16px" }], "shown: scrolled into view, the least distance, 16 px clear of the dock");
  await layout(44);
  assert.equal(reveals.length, 1, "the same height doesn't scroll again (you may have scrolled away on purpose)");
  await layout(92);
  assert.equal(reveals.length, 2, "a second line (Done wrapped under the words) scrolls again");
  await layout(44);
  assert.equal(reveals.length, 2, "shrinking never scrolls");
  await c.unmount();
});
