// an-image-alone-is-enough: anywhere Follow-up takes the developer's words and an image, an image alone sends.
// 2026-12-22, the developer, on a question's Something else holding a screenshot under "Your answer (required)" that
// couldn't be sent: "make it so I can send a message only with image". These render the real fields, read what reached
// the send, and check the worker records the picture and never holds empty words.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { fileTempDir, rm, testStore } from "./support/store-temp-dir";
import { testQueryClient } from "./support/query-client";
import { testQueue } from "./support/queue";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement, theme } from "./support/render";
import { until } from "./support/until";
import { answerDraft, answerMessage, isOther, OTHER, parseAnswerMessage, questionSchema, type Question } from "../shared/questions";
import { briefSchema, briefStep, type BriefContent } from "../shared/brief";
import { imageLine, imageTitle, isImageLine, type ImageRef } from "../shared/images";
import { stoppedTurn } from "../shared/turn-rows";
import { seedDraft } from "../shared/question-draft";
import { newRows, rowSource, sourceLine } from "../shared/new-view";
import { branchFor, parseSource, titleFor } from "../shared/dispatch";
import { paseoNamesFrom } from "../shared/workspace-name";
import { agentActor, DEVELOPER } from "../shared/actor";
import { allQuestions, outsideRunSchema } from "../shared/outside-run";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { Engine } from "../server/engine";
import { Store } from "../server/store";
import { ANSWER_IMAGES_MAX, ImageStore } from "../server/image-store";

type Node = { type: unknown; props: Record<string, any> };
type Rendered = { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const { QuestionBody } = await import("../client/questions");
const { ReplyBox } = await import("../client/reply-box");
const { ReplyForm } = await import("../client/your-questions");
const { MorePanel } = await import("../client/more-context");
const { BriefBody, BriefCard } = await import("../client/brief");
const { forgetDrafts } = await import("../client/question-draft");
const { askHeld, imageAsk } = await import("../client/home-chrome");
const { ImageField, useImageAttachments } = await import("../client/image-attach");
const { setContextSource } = await import("../client/context-source");
const pending = await import("../client/pending-answers");
const { rpcCalls, rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, any> }[]; rpc: { reply: (name: string, input: unknown) => unknown } };

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const shot = (read: () => Promise<string> = async () => PNG) => ({ name: "acme-checkout.png", mimeType: "image/png", bytes: 70, read });
const upload = { name: "acme-checkout.png", mimeType: "image/png" as const, data: PNG };
const sentReply = rpc.reply;
const ok = (name: string, input: unknown) => name === "follow.image-support" ? { ok: true, provider: "Claude", reason: null } : sentReply(name, input);

async function mount(el: unknown) {
  let r!: Rendered;
  const orig = console.error; console.error = () => {};
  try { await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, el)); }); } finally { console.error = orig; }
  const find = (f: (n: Node) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n))[0];
  const control = (label: RegExp) => { const n = find(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? x.props.label ?? x.props.title ?? ""))); assert.ok(n, `a control labelled ${label}`); return n; };
  const press = async (label: RegExp) => { await act(async () => { await control(label).props.onPress(); }); };
  const model = () => { const f = r.root.findAll(n => n.type === ImageField)[0]; assert.ok(f, "an ImageField"); return f.props.model as { images: unknown[]; add(i: unknown[]): Promise<void> }; };
  const paste = async (i = shot()) => { await act(async () => { await model().add([i]); }); };
  const settle = () => act(async () => { await new Promise(res => setTimeout(res, 20)); });
  const field = () => find(x => typeof x.props.onChangeText === "function")!;
  return { r, press, control, paste, model, settle, field, unmount: () => act(() => r.unmount()) };
}
const question: Question = questionSchema.parse({ id: "Q6", title: "Which empty state?", question: "What should the empty list show?", askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "stop",
  options: [{ letter: "A", label: "A blank list" }, { letter: "B", label: "A hint" }] });

test("a question's Something else sends with an image and no words, and the field stops saying required", async () => {
  rpcCalls.length = 0; rpc.reply = ok;
  const w = workspace({ questions: [question] });
  const card = await mount(createElement(QuestionBody, { workspace: w, question, theme, now: clock }));
  try {
    await card.press(/Something else/);
    assert.match(card.field().props.placeholder, /required/);
    await card.paste();
    assert.doesNotMatch(card.field().props.placeholder, /required/);
    await card.press(/^Send your Q6 answer/); await card.settle();
    const sent = rpcCalls.filter(c => c.name === "follow.answer-question");
    assert.equal(sent.length, 1, "it was sent");
    assert.equal(sent[0]!.input.choice, OTHER);
    assert.equal(sent[0]!.input.words, "The answer is the attached image.");
    assert.equal(sent[0]!.input.images.length, 1);
  } finally { await card.unmount(); rpc.reply = sentReply; pending.clearPendingAnswer(w.id, "Q6"); }
});

test("while the image is still being read Send waits; a failed send keeps the image, says so, and types nothing into the field", async () => {
  rpcCalls.length = 0;
  rpc.reply = (name, input) => { if (name === "follow.answer-question") throw new Error("Paseo isn't reachable"); return ok(name, input); };
  const q = { ...question, id: "Q7" };
  const w = workspace({ questions: [q] });
  const el = () => createElement(QuestionBody, { workspace: w, question: q, theme, now: clock });
  let card = await mount(el());
  try {
    await card.press(/Something else/);
    let done!: (v: string) => void;
    const slow = new Promise<string>(res => { done = res; });
    let added!: Promise<void>;
    await act(async () => { added = card.model().add([shot(() => slow)]); });
    await card.press(/^Send your Q7 answer/); await card.settle();
    assert.equal(rpcCalls.filter(c => c.name === "follow.answer-question").length, 0, "nothing goes while the image is being read");
    await act(async () => { done(PNG); await added; });
    await card.press(/^Send your Q7 answer/); await card.settle();
    assert.equal(rpcCalls.filter(c => c.name === "follow.answer-question").length, 1);
    await card.unmount(); card = await mount(el());
    assert.equal(card.model().images.length, 1, "the image is kept");
    assert.match(JSON.stringify((card.r as unknown as { toJSON(): unknown }).toJSON()), /Not sent/);
    assert.equal(card.field().props.value, "", "the line is ours, never typed for the developer");
    rpc.reply = ok;
    await card.press(/^Retry sending your Q7 answer/); await card.settle();
    const again = rpcCalls.filter(c => c.name === "follow.answer-question").at(-1)!.input;
    assert.equal(again.words, imageLine("answer", 1)); assert.equal(again.images.length, 1);
  } finally { await card.unmount(); rpc.reply = sentReply; pending.clearPendingAnswer(w.id, "Q7"); }
});

test("the reply box, a follow-up question and More context send an image alone", async () => {
  rpcCalls.length = 0; rpc.reply = ok;
  try {
    const sends: { text: string; images?: unknown[] }[] = [];
    const box = await mount(createElement(ReplyBox, { theme, compact: false, agentName: "the Assistant", target: { kind: "overseer" }, onSend: async (text: string, images?: unknown[]) => { sends.push({ text, images }); } }));
    assert.equal(box.control(/^Send$/).props.disabled, true, "nothing to send yet");
    await box.paste(); await box.press(/^Send$/); await box.settle();
    assert.deepEqual(sends.map(s => [s.text, s.images?.length]), [["The message is the attached image.", 1]]);
    await box.unmount();
    const asks: [string, unknown[] | undefined][] = [];
    const more = await mount(createElement(MorePanel, { theme, compact: false, blank: true, onClose: () => {}, target: { kind: "agent", agentId: "main-agent" }, onAsk: async (ask: string, images?: unknown[]) => { asks.push([ask, images]); } } as never));
    await more.paste(); await more.press(/Ask the agent/i); await more.settle();
    assert.equal(asks[0]?.[0], "The question is the attached image."); assert.equal(asks[0]?.[1]?.length, 1);
    await more.unmount();
    const none: never[] = [];
    const replies: { action: string; text?: string; images?: unknown[] }[] = [];
    setContextSource({ subscribe: () => () => undefined, version: () => 0, context: () => none, agentActivity: () => null, questionAction: async (i: never) => { replies.push(i); return { request: {} }; } } as never);
    const form = await mount(createElement(ReplyForm, { r: { id: "C1", workspaceId: "w", agentId: "a", ask: "Why?" }, theme, compact: false, onSent: () => {}, onCancel: () => {} } as never));
    await form.paste(); await form.press(/Send reply/i); await form.settle();
    assert.deepEqual(replies.map(r => [r.action, r.text, r.images?.length]), [["reply", "The message is the attached image.", 1]]);
    await form.unmount();
  } finally { rpc.reply = sentReply; setContextSource(null); }
});

test("a brief card's Something else can send with an image alone", async () => {
  const b = briefSchema.parse({ id: "brief:t1", source: "agent", kind: "decision", ask: "Which format?", at: new Date(clock).toISOString(), sourceLine: "main agent",
    decisions: [{ id: "D1", question: "Which format?", options: [{ letter: "A", label: "CSV" }, { letter: "B", label: "JSON" }] }] });
  function Card() { const img = useImageAttachments({ target: null }); return createElement(BriefBody, { b, c: colors, compact: false, tight: false, embedded: false, height: 800, mode: "send", picks: { D1: OTHER }, onPick: () => {}, busy: null, words: {}, notes: {}, notesOpen: {}, img } as never); }
  const card = await mount(createElement(Card, {}));
  assert.equal(card.control(/Send answer/).props.disabled, true);
  await card.paste();
  assert.equal(card.control(/Send answer/).props.disabled, false);
  assert.doesNotMatch(card.field().props.placeholder, /required/);
  await card.unmount();
});

// In review of #1221: one image on the card made every empty Something else count as answered by it.
for (const stored of [true, false]) test(`on a card with several ${stored ? "questions" : "decisions"} an image answers only the one it was added to`, async () => {
  const at = new Date(clock).toISOString();
  const ids = ["Q1", "Q2"], options = [{ letter: "A", label: "First" }, { letter: "B", label: "Second" }];
  const questions = stored ? ids.map(id => questionSchema.parse({ id, title: `Choice ${id}`, question: `Which one for ${id}?`, askedBy: "main-agent", askedAt: at, mode: "stop", options })) : [];
  const w = workspace({ questions });
  const b = briefSchema.parse({ id: `brief:two-${stored}`, source: "agent", kind: "decision", ask: "Two choices", at, workspaceId: w.id, questionIds: stored ? ids : [], decisions: ids.map(id => ({ id, question: `Which one for ${id}?`, options })) });
  /** Something else on both, words per question, an image in one field; what was sent, and what the bar said. */
  const run = async (words: Record<string, string>, imageOn: string, sends: RegExp, change?: { pickA: string; drawn: string | null }) => {
    forgetDrafts({ device: true }); rpcCalls.length = 0;
    rpc.reply = (name, input) => name === "follow.inbox-brief" ? { brief: b } : name === "follow.answer-question" ? { question: { answer: { delivery: { state: "sent" } } } } : ok(name, input);
    const card = await mount(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w } } as never));
    const all = (f: (n: Node) => boolean) => card.r.root.findAll(f);
    const other = () => all(n => typeof n.props.onPress === "function" && !n.props.disabled && /^Something else/.test(String(n.props.accessibilityLabel ?? "")) && typeof n.type !== "string").filter((n, i, a) => a.findIndex(x => x.props.onPress === n.props.onPress) === i);
    await act(async () => { await until(() => other().length === 2, "both answers open"); });
    for (const i of [0, 1]) await act(async () => { other()[i]!.props.onPress(); });
    const fields = () => all(n => n.type === ImageField);
    assert.equal(fields().length, 2);
    const typed = () => all(n => typeof n.props.onChangeText === "function" && /^Your answer/.test(String(n.props.accessibilityLabel ?? ""))).filter((n, i, a) => a.findIndex(x => x.props.accessibilityLabel === n.props.accessibilityLabel) === i);
    for (const [i, id] of ids.entries()) if (words[id]) await act(async () => { typed()[i]!.props.onChangeText(words[id]); });
    await act(async () => { await fields()[ids.indexOf(imageOn)]!.props.model.add([shot()]); });
    assert.deepEqual(fields().map(f => f.props.row), ids.map(id => id === imageOn), "the picture sits in the field it was added to");
    assert.deepEqual(typed().map(f => /required/.test(f.props.placeholder)), ids.map(id => id !== imageOn), "the other one still asks for an answer");
    if (change) {
      // That question changes to option A: its field closes, and the picture goes where it is drawn now.
      const a = all(n => typeof n.props.onPress === "function" && !n.props.disabled && /^A[:. ]/.test(String(n.props.accessibilityLabel ?? "")));
      const own = a.filter((n, i) => a.findIndex(x => x.props.onPress === n.props.onPress) === i);
      await act(async () => { own[ids.indexOf(change.pickA)]!.props.onPress(); });
      const left = ids.filter(id => id !== change.pickA);
      assert.deepEqual(fields().map(f => f.props.row), left.map(id => id === change.drawn), "drawn in the field still open");
      assert.deepEqual(typed().map(f => /required/.test(f.props.placeholder)), left.map(id => id !== change.drawn), "and it counts as that answer");
    }
    await card.press(sends);
    const sent = () => rpcCalls.filter(c => c.name === "follow.answer-question" || c.name === "follow.brief-action");
    await act(async () => { await until(() => sent().length === (stored ? Object.keys({ ...words, [imageOn]: 1, ...(change ? { Q1: 1, Q2: 1 } : {}) }).length : 1), "the send"); });
    const out = sent().flatMap(({ input: s }) => (s.choices ?? [s]).map((x: any) => [x.questionId ?? x.decisionId, x.words, stored ? s.images?.length ?? 0 : null]));
    await card.unmount(); rpc.reply = sentReply;
    return out;
  };
  const line = "The answer is the attached image.", n = (k: number) => stored ? k : null;
  assert.deepEqual(await run({ Q1: "Like this" }, "Q1", /^Send 1 of 2/), [["Q1", "Like this", n(1)]], "Q2 has no answer yet");
  assert.deepEqual(await run({}, "Q2", /^Send 1 of 2/), [["Q2", line, n(1)]]);
  assert.deepEqual(await run({ Q1: "Neither" }, "Q2", /^Send answers/), [["Q1", "Neither", n(0)], ["Q2", line, n(1)]], "the image rides the answer it is");
  const toQ2 = { pickA: "Q1", drawn: "Q2" };
  assert.deepEqual(await run({ Q2: "Like this" }, "Q1", /^Send answers/, toQ2), [["Q1", undefined, n(0)], ["Q2", "Like this", n(1)]], "the picture goes with the answer it is drawn in");
  assert.deepEqual(await run({}, "Q1", /^Send answers/, toQ2), [["Q1", undefined, n(0)], ["Q2", line, n(1)]], "and is that answer");
});

test("Home's search and New take an image with nothing typed", () => {
  const images = { images: [{}], blocked: null, reading: false } as never;
  assert.equal(imageAsk({ query: "", images, askOn: true })?.ask, "The message is the attached image.");
  assert.equal(imageAsk({ query: "acme", images, askOn: true }), null, "typed words keep their own Ask row");
  assert.equal(imageAsk({ query: "", images, askOn: false }), null);
  const sources = { linear: { issues: [] }, routes: {}, compass: [] } as never;
  assert.equal(newRows(sources, "", clock).selected, null);
  const { rows, selected } = newRows(sources, "", clock, false, 2);
  assert.equal(selected, "words");
  assert.equal(rowSource(rows[0]), "The task is in the 2 attached images.");
  // Our line is for the agent: the row, the card, the title and the branch say it's an image.
  assert.equal(sourceLine(parseSource(rowSource(rows[0])!, 2), 2), "2 images");
  const one = parseSource(imageLine("task", 1), 1);
  assert.equal(one.title, "From an image"); assert.equal(one.body, "The task is the attached image.");
  assert.equal(sourceLine(one, 1), "Your image"); assert.equal(sourceLine(parseSource("Fix the export"), 1), "Your words · 1 image");
  assert.equal(titleFor(one), "From an image"); assert.equal(branchFor(one, "title"), "from-an-image");
  assert.equal(paseoNamesFrom({ kind: "text", words: one.body, images: 1 }), null, "Paseo never names a workspace from our line");
  assert.match(imageTitle(1, clock), /^From an image, .*\d/); assert.notEqual(imageTitle(1, clock), imageTitle(1, clock + 60_000));
// The same words typed with no image are the developer's own.
  const typed = parseSource(imageLine("task", 1), 0);
  assert.equal(typed.title, "The task is the attached image"); assert.equal(sourceLine(typed), "Your words");
  assert.equal(paseoNamesFrom({ kind: "text", words: typed.body }), typed.body);
});

test("every way an answer is read copes with an image alone", () => {
  const line = imageLine("answer", 1);
  const d = answerDraft(question, { choice: OTHER, words: " ", noteOpen: false, images: 1 });
  assert.ok(d.answer && isOther(d.answer)); assert.equal(d.words, line); assert.equal(d.hint, null);
  const note = answerDraft(question, { choice: "A", words: "", noteOpen: false, images: 1 });
  assert.equal(note.answer, "A"); assert.equal(note.words, "The note is the attached image.");
  assert.equal(answerDraft(question, { choice: OTHER, words: "", noteOpen: false }).answer, null, "no words and no image still can't send");
  assert.equal(parseAnswerMessage(answerMessage(question, OTHER, line))?.words, line, "the chat card reads the answer back");
  assert.equal(seedDraft({ choice: OTHER, words: line, images: 1 }).words, "", "a failed send");
  assert.equal(seedDraft({ choice: OTHER, words: line, images: [ref] }).words, "", "a recorded answer");
  assert.equal(seedDraft({ choice: OTHER, words: line }).words, line, "typed with no image, it is the developer's");
  assert.ok(!isImageLine("The answer is the attached image, but blue."));
});

async function box(t: { after(fn: () => unknown): void }, content: Partial<BriefContent>) {
  const dir = fileTempDir("follow-image-alone-");
  const agent: AgentInfo = { id: "main", workspaceId: "w", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null };
  const directory = { agents: async () => [agent], workspaces: async () => [{ id: "w", name: "W" }], agent: async () => agent, tail: async () => [], clearAttention: async () => {} } as unknown as Directory;
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false } as never,
    guard: async () => null, graceMs: 5, now: () => clock, briefs: { sink: async () => {}, call: async () => null, pr: async () => null } } as never);
  const texts: string[] = []; const by: (string | undefined)[] = [];
  const q = await testQueue(dir, { deliver: async (target: { recipients: string[] }, text: string, _id: string, sender?: string) => { texts.push(text); by.push(sender); return target.recipients[0]!; } } as never);
  inbox.attachQueue(q.queue);
  const base = { source: "agent", kind: "decision", ask: "Which format?", sourceLine: "From the agent", decisions: [], ...content } as never;
  await inbox.store.mutate(s => { s.entries.main = { agentId: "main", brief: briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", content: base, flagged: true, seq: 1, questionIds: [] }, new Date(clock).toISOString()).brief } as never; });
  t.after(async () => { inbox.stop(); q.queue.stop(); await q.queue.writer.flush().catch(() => undefined); await inbox.store.flush?.().catch(() => undefined); await rm(dir, { recursive: true, force: true }); });
  return { inbox, texts, by, dir };
}
const ref: ImageRef = { id: "3f0c1f5e-1111-4222-8333-444455556666", mimeType: "image/png", bytes: 70, name: "acme-checkout.png" };

test("the worker fills the line for a brief answered or replied to with an image, and records the picture", async t => {
  const decisions = [{ id: "D1", question: "Which format?", options: [{ letter: "A", label: "CSV", consequence: null }, { letter: "B", label: "JSON", consequence: null }], recommend: null }] as never;
  const one = await box(t, { decisions });
  const b = await one.inbox.briefAction("main", { briefId: "brief:t1", decisionId: "D1", choice: OTHER, answerId: "answer-0001", images: [ref] });
  assert.equal(b.decisions[0]!.words, "The answer is the attached image."); assert.deepEqual(b.answerImages, [ref]);
  await one.inbox.idle();
  assert.match(one.texts.join(), /The answer is the attached image\./);
  const pair = await box(t, { decisions: ["D1", "D2"].map(id => ({ ...(decisions as any)[0], id })) as never });
  await assert.rejects(pair.inbox.briefAction("main", { briefId: "brief:t1", choices: ["D1", "D2"].map(decisionId => ({ decisionId, choice: OTHER })), answerId: "answer-0003", images: [ref] } as never), "nothing says which of the two it answers");
  const two = await box(t, { kind: "review" });
  const r = await two.inbox.briefAction("main", { briefId: "brief:t1", reply: "", answerId: "answer-0002", images: [ref] });
  assert.equal(r.state, "answered"); assert.deepEqual(r.answerImages, [ref]);
  await two.inbox.idle();
  assert.match(two.texts.join(), /The message is the attached image\./);
});

test("the worker records a question answered with an image alone, words and picture", async t => {
  const root = fileTempDir("follow-image-engine-"); t.after(() => rm(root, { recursive: true, force: true }));
  const store = testStore(Store, root);
  const w = workspace({ questions: [question] });
  await store.mutate(s => { s.workspaces.push(w); });
  const engine = new Engine(store, { observe: async () => new Map() } as never, { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined } as never, () => clock);
  const { question: q } = await engine.answer(w.id, "Q6", OTHER, undefined, "send", undefined, [ref]);
  assert.equal(q.answer!.words, "The answer is the attached image."); assert.deepEqual(q.answer!.images, [ref]);
  assert.deepEqual(questionSchema.parse(JSON.parse(JSON.stringify(q))).answer!.images, [ref], "kept in state.json");
  await store.flush();
});

// With a card answer's own rule (a-card-answer-is-the-developers): an image alone is an answer like any other, so it names its sender.
test("an answer that is only an image says who gave it: the developer, or the agent that answered for them", async t => {
  const HELPER = agentActor("release-agent", "Release captain");
  const root = fileTempDir("follow-image-by-"); t.after(() => rm(root, { recursive: true, force: true }));
  const store = testStore(Store, root);
  const ask = (id: string) => ({ id, title: `Ship ${id}?`, question: `Ship ${id}?`, options: [], askedBy: "helper", askedAt: new Date(clock).toISOString() });
  const w = workspace({ questions: [question, { ...question, id: "Q7", title: "Which full state?" }], outsideRun: outsideRunSchema.parse({ plugin: "Progress", title: "Release", done: 0, total: 1, asks: [ask("Q1"), ask("Q2")], startedAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString() }) });
  await store.mutate(s => { s.workspaces.push(w); });
  const engine = new Engine(store, { observe: async () => new Map() } as never, { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined } as never, () => clock);
  const q = await testQueue(root, { quiet: 60_000 }); engine.attachQueue(q.queue);
  t.after(async () => { q.queue.stop(); await q.queue.writer.flush().catch(() => undefined); await store.flush(); });
  const sent = (items: readonly { by?: string | null; images: ImageRef[]; text: string }[]) => items.map(i => [i.by, i.images, /The answer is the attached image\./.test(i.text)]);
  // A question of ours, then another plugin's ask: the developer's answer and an agent's.
  for (const [theirs, agents] of [["Q6", "Q7"], ["Progress Q1", "Progress Q2"]] as const) {
    const had = q.queue.list().items.length;
    await engine.answer(w.id, theirs, OTHER, undefined, "send", undefined, [ref]);
    await engine.answer(w.id, agents, OTHER, undefined, "send", HELPER, [ref]);
    assert.deepEqual(sent(q.queue.list().items.slice(had)), [["developer", [ref], true], ["agent:release-agent", [ref], true]], theirs);
    const now = (await store.snapshot()).workspaces[0]!;
    assert.deepEqual([theirs, agents].map(id => allQuestions(now).find(x => x.id === id)?.answer?.images), [[ref], [ref]], `${theirs}: the answered question shows its picture`);
  }
  // The turn-end card's own answer.
  const decisions = [{ id: "D1", question: "Which format?", options: [{ letter: "A", label: "CSV", consequence: null }, { letter: "B", label: "JSON", consequence: null }], recommend: null }] as never;
  for (const [actor, by] of [[DEVELOPER, "developer"], [HELPER, "agent:release-agent"]] as const) {
    const card = await box(t, { decisions });
    const b = await card.inbox.briefAction("main", { briefId: "brief:t1", decisionId: "D1", choice: OTHER, answerId: "answer-0001", images: [ref] }, actor);
    assert.equal(b.answeredBy, by);
    await card.inbox.idle();
    assert.deepEqual(card.by, [by]);
  }
});


test("a recorded answer's picture outlives its delivery, is read by id only, and the store stays bounded", async t => {
  const dir = fileTempDir("follow-answer-images-"); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ImageStore(dir);
  const [kept] = await store.save([upload]);
  await store.keep([kept!]); await store.remove([kept!]);
  assert.deepEqual(await readdir(store.dir), [], "the queue's copy is gone");
  assert.equal((await store.answerImage(kept!)).data, PNG);
  await store.sweep(async () => []);
  assert.equal((await store.answerImage(kept!)).data, PNG, "a worker start keeps it");
  await store.drop([kept!]);
  await assert.rejects(store.answerImage(kept!), /no longer kept/);
  for (let i = 0; i < ANSWER_IMAGES_MAX + 5; i++) await writeFile(join(store.answers, `${i}.png`), "x");
  const [late] = await store.save([upload]);
  await store.keep([late!]); await store.drop([late!]);
  assert.equal((await readdir(store.answers)).length, ANSWER_IMAGES_MAX + 5, "an answer that was refused takes nobody's picture");
  await store.keep([late!]); await store.trim();
  assert.equal((await store.answerImage(late!)).data, PNG);
  assert.ok((await readdir(store.answers)).length <= ANSWER_IMAGES_MAX);
});

test("an agent tool with images and no words sends the same line", async t => {
  const { AgentActions } = await import("../server/agent-actions");
  const root = fileTempDir("follow-image-tool-"); t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "acme-chart.png"); await writeFile(path, Buffer.from(PNG, "base64"));
  const calls: { method: string; input: any }[] = [];
  const rpcs = { validate: async (_m: string, i: unknown) => i, call: async (method: string, input: any) => { calls.push({ method, input }); return { ok: true }; } };
  const agent = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }), mutate: async () => undefined }, inbox: { noteAction: async () => undefined }, rpc: rpcs } as never);
  for (const [tool, args, field, line] of [
    ["overseer_ask", {}, "text", "The message is the attached image."],
    ["ask_context", { workspaceId: "w1" }, "ask", "The question is the attached image."],
    ["question_action", { id: "C1", action: "reply" }, "text", "The message is the attached image."],
  ] as const) {
    const plan = await agent.run("a1", tool, { ...args, images: [path] }) as { planId: string };
    await agent.run("a1", tool, { confirm: true, planId: plan.planId });
    assert.equal(calls.at(-1)!.input[field], line, tool);
  }
});

test("Cancel while an image is still being read drops it: it never lands in the next Reply", async () => {
  forgetDrafts({ device: true }); rpcCalls.length = 0;
  const b = briefSchema.parse({ id: "brief:cancel", source: "agent", kind: "action", ask: "Rotate the staging key", at: new Date(clock).toISOString(), workspaceId: workspace().id, questionIds: [], decisions: [], moves: [{ kind: "done", label: "Done" }] });
  rpc.reply = (name, input) => name === "follow.inbox-brief" ? { brief: b } : ok(name, input);
  const card = await mount(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => workspace() } } as never));
  try {
    await card.settle();
    for (const end of ["read", "failed"] as const) {
      await card.press(/^Reply/);
      let land!: (data: string) => void, fail!: (e: Error) => void, added!: Promise<void>;
      await act(async () => { added = card.model().add([shot(() => new Promise((res, rej) => { land = res; fail = rej; }))]); });
      assert.equal((card.model() as { reading?: boolean }).reading, true, "the read is under way");
      await card.press(/^Close the reply without sending/);
      await card.press(/^Reply/);
      assert.equal((card.model() as { reading?: boolean }).reading, false, "the new Reply doesn't wait for a picture it won't get");
      await act(async () => { if (end === "read") land(PNG); else fail(new Error("gone")); await added; });
      const now = card.model() as { images: unknown[]; reading?: boolean; refusal?: string | null };
      assert.deepEqual([now.images.length, now.reading, now.refusal], [0, false, null], `a cancelled image that was ${end} leaves nothing behind`);
      // The next one is taken as usual.
      await card.paste(); assert.equal(card.model().images.length, 1);
      await card.press(/^Close the reply without sending/);
    }
  } finally { rpc.reply = sentReply; await card.unmount(); }
});

test("every field whose words reach an agent asks the one rule, never its words alone", () => {
  for (const file of ["brief", "catch-up", "more-context", "your-questions", "reply-box", "home-chrome", "item-reply"]) {
    const s = readFileSync(`client/${file}.tsx`, "utf8");
    assert.match(s, /\bsendable\(/, `${file}: whether it can send comes from sendable()`);
    assert.match(s, /\bwordsToSend\(/, `${file}: what it sends comes from wordsToSend()`);
    assert.doesNotMatch(s, /!\w+(?:\[[^\]]+\])?\??\.trim\(\)[^\n]{0,40}img\??\.blocked/, `${file}: a Send gated on its words`);
  }
  assert.match(readFileSync("client/questions.tsx", "utf8"), /answerDraft\(q, \{[^}]*images:/);
  const q = readFileSync("client/questions.tsx", "utf8");
  for (const act of ["putIn", "copyOut"]) assert.match(q, new RegExp(`disabled=\\{!plain\\.answer \\|\\| run\\.isPending\\} onPress=\\{${act}\\}`), `${act} carries words only, so an image alone is nothing to it`);
  assert.match(readFileSync("client/new.tsx", "utf8"), /newRows\([^)]*taskImages\)/);
});

// The findings below: review of #1221, 2026-12-24.
test("Retry waits for an image still being read, and sends both", async () => {
  rpcCalls.length = 0;
  rpc.reply = (name, input) => { if (name === "follow.answer-question") throw new Error("Paseo isn't reachable"); return ok(name, input); };
  const q = { ...question, id: "Q8" }, w = workspace({ questions: [q] });
  const el = () => createElement(QuestionBody, { workspace: w, question: q, theme, now: clock });
  let card = await mount(el());
  const sent = () => rpcCalls.filter(c => c.name === "follow.answer-question");
  try {
    await card.press(/Something else/); await card.paste();
    await card.press(/^Send your Q8 answer/); await card.settle();
    await card.unmount(); card = await mount(el());
    rpc.reply = ok; rpcCalls.length = 0;
    let done!: (v: string) => void, added!: Promise<void>;
    await act(async () => { added = card.model().add([shot(() => new Promise(res => { done = res; }))]); });
    assert.equal(card.control(/^Retry sending your Q8 answer/).props.disabled, true);
    await card.press(/^Retry sending your Q8 answer/); await card.settle();
    assert.equal(sent().length, 0, "nothing goes without the second image");
    await act(async () => { done(PNG); await added; });
    await card.press(/^Retry sending your Q8 answer/); await card.settle();
    assert.deepEqual(sent().map(c => c.input.images.length), [2]);
  } finally { await card.unmount(); rpc.reply = sentReply; pending.clearPendingAnswer(w.id, "Q8"); }
});

test("an image for a second question on a card is refused where it was added, never sent with the first", async () => {
  forgetDrafts({ device: true }); rpcCalls.length = 0;
  const at = new Date(clock).toISOString(), ids = ["Q1", "Q2"], options = [{ letter: "A", label: "First" }, { letter: "B", label: "Second" }];
  const w = workspace({ questions: ids.map(id => questionSchema.parse({ id, title: `Choice ${id}`, question: `Which one for ${id}?`, askedBy: "main-agent", askedAt: at, mode: "stop", options })) });
  const b = briefSchema.parse({ id: "brief:second-image", source: "agent", kind: "decision", ask: "Two choices", at, workspaceId: w.id, questionIds: ids, decisions: ids.map(id => ({ id, question: `Which one for ${id}?`, options })) });
  let fail = true;
  rpc.reply = (name, input) => { if (name === "follow.answer-question" && fail) throw new Error("Paseo isn't reachable"); return name === "follow.inbox-brief" ? { brief: b } : name === "follow.answer-question" ? { question: { answer: { delivery: { state: "sent" } } } } : ok(name, input); };
  const card = await mount(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w } } as never));
  try {
    const other = () => card.r.root.findAll(n => typeof n.props.onPress === "function" && !n.props.disabled && /^Something else/.test(String(n.props.accessibilityLabel ?? "")) && typeof n.type !== "string").filter((n, i, a) => a.findIndex(x => x.props.onPress === n.props.onPress) === i);
    await act(async () => { await until(() => other().length === 2, "both answers open"); });
    for (const i of [0, 1]) await act(async () => { other()[i]!.props.onPress(); });
    const fields = () => card.r.root.findAll(n => n.type === ImageField).map(n => n.props as { row: boolean; model: { images: { name: string }[]; refusal: string | null; add(i: unknown[]): Promise<void> } });
    // The second one is added while the first is still being read, and again once it is there.
    let done!: (v: string) => void, first!: Promise<void>;
    await act(async () => { first = fields()[0]!.model.add([shot(() => new Promise(res => { done = res; }))]); });
    await act(async () => { await fields()[1]!.model.add([{ ...shot(), name: "second.png" }]); });
    await act(async () => { done(PNG); await first; });
    await act(async () => { await fields()[1]!.model.add([{ ...shot(), name: "second.png" }]); });
    assert.deepEqual(fields().map(f => f.row), [true, true]);
    assert.deepEqual(fields().map(f => f.model.images.map(i => i.name)), [["acme-checkout.png"], []]);
    assert.equal(fields()[0]!.model.refusal, null); assert.match(fields()[1]!.model.refusal ?? "", /another answer/);
    await card.press(/^Send 1 of 2/); await card.settle();
    const sent = () => rpcCalls.filter(c => c.name === "follow.answer-question").map(c => [c.input.questionId, c.input.images?.length ?? 0]);
    assert.deepEqual(sent().at(-1), ["Q1", 1]);
    // It failed: the question everywhere else shows the picture, never our line as the developer's words.
    const kept = pending.pendingAnswer(w.id, "Q1")!;
    assert.equal(kept.images, 1); assert.equal(seedDraft(kept).words, "");
    fail = false;
  } finally { rpc.reply = sentReply; await card.unmount(); for (const id of ids) pending.clearPendingAnswer(w.id, id); }
});

test("a message stopped before it ran counts as sent again only with the same words and the same pictures", () => {
  const row = (turnId: string, text: string, ...pictures: string[]) => ({ turnId, item: { type: "user_message", text, messageId: turnId, ...(pictures.length ? { images: pictures.map(p => ({ id: `${turnId}-${p}`, fileName: "image.png", mimeType: "image/png", size: 4, path: `/tmp/paseo-attachments/${p}.png` })) } : {}) } });
  const line = imageLine("message", 1), state = (...rows: ReturnType<typeof row>[]) => stoppedTurn(rows, "t1").state;
  assert.equal(state(row("t1", line, "map"), row("t2", line, "boat")), "message", "another picture is another message");
  assert.equal(state(row("t1", line, "map"), row("t2", line, "map")), "resent");
  assert.equal(state(row("t1", line), row("t2", line)), "message", "a host that names no pictures proves nothing");
  assert.equal(state(row("t1", "Add the night boat"), row("t2", "Add the night boat")), "resent");
});

test("every field clears only the images it sent: one added meanwhile stays", () => {
  for (const file of ["reply-box", "catch-up", "home-chrome", "more-context", "your-questions"]) assert.match(readFileSync(`client/${file}.tsx`, "utf8"), /\bsentImages\(/, file);
});

test("Home's ask clears only what it sent: words and images added while it went stay", () => {
  const search = (query: string, ...ids: string[]) => { const s = { query, images: { images: ids.map(id => ({ id })), reading: false, remove: (id: string) => { s.gone.push(id); } }, setQuery: (q: string) => { s.query = q; }, gone: [] as string[] }; return s as any; };
  const alone = search("", "map"), landed = askHeld(alone);
  const now = search("And the piers", "map", "boat");
  assert.equal(landed(now), true, "something is left, so the search keeps the caret");
  assert.deepEqual([alone.gone, now.query], [["map"], "And the piers"]);
  const typed = search("Where is the boat?"), same = askHeld(typed);
  assert.equal(same(typed), false); assert.equal(typed.query, "");
});
