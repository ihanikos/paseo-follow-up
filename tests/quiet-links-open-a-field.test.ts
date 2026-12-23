// a-quiet-link-opens-its-field. 2026-12-22, the developer on a Done card with Add note and Reply instead: "why do we
// have a "add note" on these? together with reply seems unnecessary, also it just doesn't work lol". Add note picked
// Done with the note open, but the note is drawn inside an option's row and a Done card draws none, so the press only
// removed the link. The one-done-button tests matched the link in the source and passed. This one renders each kind of
// card, presses every quiet link on it, types in the field that opens, sends, and reads what reached the RPC.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { OTHER, questionSchema, TASK_DONE } from "../shared/questions";
import { briefSchema } from "../shared/brief";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement, theme } from "./support/render";
import { until } from "./support/until";

type Node = { type: unknown; props: Record<string, any> };
const { QuestionBody } = await import("../client/questions");
const { BriefCard } = await import("../client/brief");
const { NoteLink } = await import("../client/note-link");
const { forgetDrafts, getDraft, setDraft } = await import("../client/question-draft");
const { setImages: saveDraftImages } = await import("../client/reply-draft");
const { clearPendingAnswer } = await import("../client/pending-answers");
const { questionDraftKey } = await import("../shared/question-draft");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: Record<string, any> }[] };

// React logs a warning for each state update a finished send makes after its act; nothing here reads the console.
const real = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = real; });

const at = new Date(clock).toISOString();
const WORDS = "The key is in the staging vault, not production";
const TWO = [{ letter: "A", label: "First" }, { letter: "B", label: "Second" }];
const question = (over: Record<string, unknown> = {}) => questionSchema.parse({ id: "Q1", title: "Which bucket?", question: "Which bucket holds the exports?", askedBy: "main-agent", askedAt: at, mode: "stop", options: TWO, ...over });
const DONE = { title: "Add the staging key", question: "Add the staging key, then say it's done.", need: "action", options: [{ ...TASK_DONE }] };
const brief = (over: Record<string, unknown>) => briefSchema.parse({ id: "brief:quiet", source: "agent", kind: "decision", ask: "Two choices", at, workspaceId: workspace().id, questionIds: [], decisions: [], ...over });
const asked = (q: ReturnType<typeof question>) => ({ id: q.id, question: q.question, options: q.options });

const second = question({ id: "Q2", title: "Which region?", question: "Which region?" });
const done = question(DONE), pick = question(), free = question({ options: [] });
const block = (q: ReturnType<typeof question>) => ({ questions: [q], el: (w: unknown, compact: boolean) => createElement(QuestionBody, { workspace: w, question: q, theme, now: clock, compact } as never) });
const card = (b: ReturnType<typeof brief>, questions: ReturnType<typeof question>[] = []) => ({ questions, el: (w: unknown, compact: boolean) => {
  rpc.reply = name => name === "follow.inbox-brief" ? { brief: b } : { question: { answer: { delivery: { state: "sent" } } } };
  return createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w } } as never);
} });
/** Every kind of card that answers an ask, the quiet links it shows, and how its words are sent once typed. */
const CARDS: Record<string, { questions: ReturnType<typeof question>[]; el: (w: unknown, compact: boolean) => unknown; links: RegExp[]; send: RegExp | RegExp[]; first?: RegExp; choice?: string }> = {
  "a Done card": { ...block(done), links: [/^Reply$/], send: /^Send your Q1 answer/, choice: OTHER },
  "a question with options": { ...block(pick), links: [], send: /^Send your Q1 answer/ },
  "a question with no options": { ...block(free), links: [], send: /^Send your Q1 answer/ },
  "a turn-end card on a Done card": { ...card(brief({ kind: "action", ask: DONE.title, questionIds: ["Q1"], decisions: [asked(done)] }), [done]), links: [/^Reply$/], send: /^Send answer/, choice: OTHER },
  "a turn-end card with one decision": { ...card(brief({ ask: "Pick a bucket", decisions: [{ id: "D1", question: "Which bucket?", options: TWO }] })), links: [/^Add note$/, /^Reply$/], send: [/^Send A with your note/, /^Send reply/], choice: "A" },
  "a turn-end card with two decisions": { ...card(brief({ questionIds: ["Q1", "Q2"], decisions: [asked(pick), asked(second)] }), [pick, second]), links: [/^Add note$/, /^Add note$/], first: /^A: First/, send: /^Send 1 of 2/ },
  "an action with no card behind it": { ...card(brief({ kind: "action", ask: "Rotate the staging key", moves: [{ kind: "done", label: "Done" }] })), links: [/^Reply$/], send: /^Send reply/ },
};

async function mount(el: (w: unknown, compact: boolean) => unknown, questions: ReturnType<typeof question>[], compact: boolean) {
  const w = workspace({ questions }), client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, el(w, compact) as never)); });
  const all = (f: (n: Node) => boolean) => r.root.findAll(f) as Node[];
  // Only what a person can press: a turn-end card's options are off until its first read lands.
  const control = (label: RegExp) => all(x => typeof x.props.onPress === "function" && !x.props.disabled && label.test(String(x.props.accessibilityLabel ?? "")))[0];
  const press = async (label: RegExp) => { await act(async () => { await until(() => !!control(label), `a control labelled ${label} that can be pressed`); }); await act(async () => { control(label)!.props.onPress(); }); };
  return {
    w, press, links: () => all(n => n.type === NoteLink),
    fields: () => all(n => typeof n.props.onChangeText === "function").filter((n, i, a) => a.findIndex(x => x.props.accessibilityLabel === n.props.accessibilityLabel) === i),
    focused: () => all(n => typeof n.props.onChangeText === "function" && n.props.autoFocus === true),
    /** Buttons that settle the card as done. */
    settles: () => [...new Set(all(x => typeof x.props.onPress === "function" && !x.props.disabled && /^(Done|Mark done)/.test(String(x.props.accessibilityLabel ?? x.props.label ?? ""))).map(x => String(x.props.accessibilityLabel ?? x.props.label)))],
    unmount: async () => { await act(() => { r.unmount(); }); client.clear(); },
  };
}
const sent = () => rpcCalls.filter(c => c.name === "follow.answer-question" || c.name === "follow.brief-action");

for (const compact of [false, true]) for (const [name, kind] of Object.entries(CARDS)) test(`every quiet link on ${name}${compact ? " (phone)" : ""} opens a field, and its words arrive`, async () => {
  forgetDrafts({ device: true });
  const probe = await mount(kind.el, kind.questions, compact);
  const labels = probe.links().map(l => String(l.props.label));
  assert.equal(labels.length, kind.links.length, `the quiet links: ${labels.join(", ") || "none"}`);
  labels.forEach((l, i) => assert.match(l, kind.links[i]!));
  await probe.unmount();
  for (let i = 0; i < labels.length; i++) {
    forgetDrafts({ device: true }); rpcCalls.length = 0;
    const c = await mount(kind.el, kind.questions, compact);
    if (kind.first) await c.press(kind.first);
    const before = c.fields().length;
    await act(async () => { await until(() => !c.links()[i]!.props.disabled, `${labels[i]} can be pressed`); });
    await act(async () => { c.links()[i]!.props.onPress(); });
    assert.equal(c.fields().length, before + 1, `${labels[i]} opens one field`);
    assert.ok(c.focused().length > 0, `${labels[i]} puts the caret in it`);
    await act(async () => { c.focused()[0]!.props.onChangeText(WORDS); });
    if (kind.first && i > 0) { await c.unmount(); continue; } // the note on the second decision goes with its own pick
    await c.press(Array.isArray(kind.send) ? kind.send[i]! : kind.send);
    await act(async () => { await until(() => sent().length > 0); });
    const input = sent()[0]!.input;
    assert.ok(JSON.stringify(input).includes(WORDS), `the words arrive: ${JSON.stringify(input)}`);
    if (kind.choice && "choice" in input) assert.equal(input.choice, kind.choice);
    await c.unmount();
  }
});

// Done settles the card without the words in its Reply, so the two are never on a card together.
for (const label of ["a turn-end card on a Done card", "an action with no card behind it", "a Done card"]) for (const compact of [false, true]) test(`${label}: Done never drops an open Reply${compact ? ", phone" : ""}`, async () => {
  forgetDrafts({ device: true }); rpcCalls.length = 0;
  const kind = CARDS[label]!, c = await mount(kind.el, kind.questions, compact);
  await act(async () => { await until(() => c.links().some(l => !l.props.disabled), "Reply can be pressed"); });
  const had = c.settles();
  await c.press(/^(Reply|Write a reply)/);
  await act(async () => { c.focused()[0]!.props.onChangeText(WORDS); });
  // The panel's card lists Done as an option then: a pick, which sends nothing until its own button is pressed.
  if (label === "a Done card") await c.press(/^A[.:] Done/);
  else {
    assert.deepEqual(c.settles(), [], "nothing on the card settles it without the words");
    assert.ok(had.length > 0, "Done was there");
    await c.press(/^Close the reply without sending/);
    assert.equal(c.fields().length, 0, "Cancel closes the field"); assert.deepEqual(c.settles(), had, "and Done is back");
    await c.press(/^Reply/); assert.equal(c.focused()[0]!.props.value, "", "the cancelled words are gone");
  }
  assert.equal(sent().length, 0); await c.unmount();
});

test("Done sends Done alone: words left in a closed Reply never go along unseen", async () => {
  forgetDrafts({ device: true }); rpcCalls.length = 0;
  const c = await mount(CARDS["a Done card"]!.el, [done], false);
  // A draft from before, with Done picked and words nobody can see on the card.
  await act(async () => { setDraft(questionDraftKey(c.w.id, "Q1"), { choice: TASK_DONE.letter, words: WORDS, noteOpen: true }); });
  assert.equal(c.fields().length, 0, "a Done card draws no field");
  await c.press(/^Done: tell the agent/);
  await act(async () => { await until(() => sent().length > 0); });
  assert.deepEqual([sent()[0]!.input.choice, sent()[0]!.input.words], [TASK_DONE.letter, undefined]);
  await act(async () => { await until(() => !getDraft(questionDraftKey(c.w.id, "Q1")), "a Done that landed takes the closed Reply's draft with it"); });
  await c.unmount();
});

test("Retry after a Done that failed sends Done alone too, never an image left in a closed Reply", async () => {
  forgetDrafts({ device: true }); rpcCalls.length = 0;
  saveDraftImages(questionDraftKey(workspace().id, "Q1"), [{ name: "vault.png", mimeType: "image/png", data: "aW1hZ2U=" }] as never);
  const c = await mount(CARDS["a Done card"]!.el, [done], false);
  await act(async () => { setDraft(questionDraftKey(c.w.id, "Q1"), { choice: TASK_DONE.letter, words: WORDS, noteOpen: true }); });
  rpc.reply = name => { if (name === "follow.answer-question") throw new Error("The host is restarting."); return null; };
  await c.press(/^Done: tell the agent/);
  await c.press(/^Retry sending your Q1 answer/);
  await act(async () => { await until(() => sent().length > 1); });
  for (const call of sent()) assert.deepEqual([call.input.choice, call.input.words, call.input.images], [TASK_DONE.letter, undefined, undefined]);
  // What the closed Reply held is not lost: Reply opens with it, on this card and on one drawn anew.
  await c.press(/^Reply to Q1/);
  assert.equal(c.focused()[0]?.props.value, WORDS, "Reply has its words back");
  await c.unmount(); rpcCalls.length = 0;
  rpc.reply = () => ({ question: { answer: { delivery: { state: "sent" } } } });
  const again = await mount(CARDS["a Done card"]!.el, [done], false);
  assert.equal(again.fields()[0]?.props.value, WORDS, "and a remount keeps them");
  await again.press(/^Send your Q1 answer/);
  await act(async () => { await until(() => sent().length > 0); });
  assert.deepEqual([sent()[0]!.input.choice, sent()[0]!.input.words, sent()[0]!.input.images?.map((i: { name: string }) => i.name)], [OTHER, WORDS, ["vault.png"]], "the Reply sends its words with its image");
  await again.unmount();
  clearPendingAnswer(c.w.id, "Q1");
});
