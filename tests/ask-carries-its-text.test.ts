import test from "node:test";
import assert from "node:assert/strict";
import { linksFor } from "../shared/points-at";
import { mkdir, readFile } from "node:fs/promises";
import { askQuestion, coverNote, developerAnswer, needsYouLinks, needsYouQuestions, syncTaskQuestions } from "../server/questions";
import { foldedLinksNote } from "../shared/one-ask";
import { rowChips } from "../shared/row-chips";
import { updateObligation } from "../server/obligations";
import { ChannelDecisions, TelegramDecisions } from "../server/telegram-decisions";
import { TEXT_MAX, checkedText } from "../shared/ask-text";
import { validateNeedsYou } from "../shared/brief";
import { listEntry, type ListWorkspace } from "../shared/list";
import { SlackInbound } from "../server/slack-inbound";
import { slackAsks } from "../server/slack-asks";
import { slackText } from "../server/slack-text";
import { act, create, createElement, theme } from "./support/render";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";
const { CopyText } = await import("../client/copy-text");
const { TypeScaleRoot } = await import("../client/type-scale");
// The native stand-in's clipboard: what was copied, in order.
const { copied } = await import("@getpaseo/plugin/client/ui" as string) as { copied: string[] };

/** Invariant an-ask-carries-its-text: what the developer sends or pastes is on the item, whole, with Copy. */
const MAIN = "main-agent";
const NOTE = "Hi Dana,\n\nThe menu is frozen from Monday.\n  - soups\n  - salads\n\nThanks!";
const noPr = (ref: string): string => { throw new Error(`no PR ${ref}`); };

test("the text is kept whole: line breaks and indents stay, only the blank lines around it go", () => {
  assert.equal(checkedText(`\n\n${NOTE.replace(/\n/g, "\r\n")}\n\n`), NOTE);
  assert.equal(checkedText("  indented first line"), "  indented first line");
  assert.equal(checkedText("x".repeat(TEXT_MAX))!.length, TEXT_MAX);
  assert.throws(() => checkedText("x".repeat(TEXT_MAX + 1)), /show_card/);
});

test("an action carries it, and an ask that says \"the note below\" is no pointer at nothing", () => {
  const call = validateNeedsYou({ kind: "action", ask: "Send Dana the note below", text: NOTE }, noPr);
  assert.equal(call.text, NOTE);
  assert.deepEqual(needsYouLinks(call, workspace({ prs: [] }), MAIN), {});
  assert.throws(() => needsYouLinks({ ...call, text: undefined }, workspace({ prs: [] }), MAIN), /goes in text/);
  assert.throws(() => validateNeedsYou({ kind: "done", ask: "Nothing needed.", text: NOTE }, noPr), /text is for an ask/);
  assert.throws(() => validateNeedsYou({ kind: "decision", ask: "Answer Q1", questions: ["Q1"], text: NOTE }, noPr), /show nowhere/);
});

test("a question and a needs_you decision carry it onto the card", () => {
  const w = workspace({ prs: [] });
  const options = [{ letter: "A", label: "Send it" }, { letter: "B", label: "Hold it" }];
  assert.equal(askQuestion(w, MAIN, { title: "Send this note?", question: "Is the draft below fine to send?", options, recommend: "A", text: NOTE }, "work-around", clock).question.text, NOTE);
  const r = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the greeting", text: NOTE, decisions: [{ question: "Which greeting?", options: [{ label: "Hi" }, { label: "Hello" }], recommend: 0 }] }, "work-around", clock, null);
  assert.equal(w.questions.find(q => q.id === r.createdIds[0])!.text, NOTE);
  // An open question's text reaches the list every surface draws from.
  assert.equal((listEntry(w) as ListWorkspace).questions.find(q => q.id === r.createdIds[0])!.text, NOTE);
});

test("a blocked task's card carries it, keeps it across status writes, and follows a change", () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, { title: "Tell Dana the menu is frozen", status: "blocked", need: "action", ask: "Send Dana the note below", text: NOTE, caller: MAIN });
  syncTaskQuestions(w, clock);
  updateObligation(w, { id: o.id, status: "blocked", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions.map(q => q.text), [NOTE]);
  updateObligation(w, { id: o.id, status: "blocked", text: "Shorter.", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions.map(q => q.text), ["Shorter."]);
  updateObligation(w, { id: o.id, status: "done", evidence: "sent", caller: MAIN });
  assert.equal(w.obligations[0].text, undefined);
  assert.throws(() => updateObligation(w, { title: "Plain", status: "waiting", text: NOTE, caller: MAIN }), /text goes with/);
});

test("on Telegram it is behind a button, never posted by itself, and nothing in the message repeats it", async t => {
  const sent: { text: string; key: string; buttons: string[] }[] = [];
  const d = new TelegramDecisions({ directory: await tempDir(t, "ask-text-"), cards: async () => [], bot: async () => "1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock,
    send: async (_route, text, key, _agent, buttons) => { sent.push({ text, key, buttons: buttons.flat().map(b => b.text) }); return sent.length; } });
  assert.equal(await d.forward({ chatId: 5, bot: "1" }, MAIN, "ws-1", { id: "Q1", title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text: "a < b\nc" }), true);
  assert.deepEqual(sent.map(s => [s.key, s.buttons]), [["decision:ws-1:Q1", ["A. Yes", "Show the text to copy"]]]); assert.doesNotMatch(sent[0].text, /a &lt; b|In Paseo/);
});

const OPTIONS = [{ letter: "A", label: "Send it", consequence: "It goes out today." }, { letter: "B", label: "Hold it" }];
const ASK = { title: "Send this note?", question: "Is the draft below fine to send?", options: OPTIONS, recommend: "A" };

test("ask_question again with another text replaces the open question; what the repeat leaves out stays", () => {
  const w = workspace({ prs: [] });
  const first = askQuestion(w, MAIN, { ...ASK, background: "The kitchen asked for it.", links: [{ url: "https://example.com/menu", label: "Menu" }], text: NOTE }, "work-around", clock).question;
  // The same text, or none: the open card as it is.
  for (const text of [NOTE, `\n${NOTE}\n`, undefined]) assert.equal(askQuestion(w, MAIN, { ...ASK, text }, "work-around", clock).outcome, "duplicate");
  assert.equal(first.text, NOTE);
  const r = askQuestion(w, MAIN, { ...ASK, options: OPTIONS.map(({ letter, label }) => ({ letter, label })), text: "Shorter." }, "work-around", clock);
  assert.deepEqual([r.outcome, r.of, r.question.text], ["superseded", first.id, "Shorter."]);
  assert.match(r.instruction, /shows the new text/);
  assert.match(first.closed!.reason, new RegExp(`Superseded by ${r.question.id}`));
  assert.deepEqual([r.question.background, r.question.links, r.question.options], [first.background, first.links, first.options]);
  // Replaced for another reason, with no text given: the text stays, and the reply says so. "" clears it.
  const again = askQuestion(w, MAIN, ASK, "work-around", clock, { supersedes: r.question.id });
  assert.equal(again.question.text, "Shorter."); assert.match(again.instruction, /text to send stays/);
  assert.equal(askQuestion(w, MAIN, { ...ASK, question: "Can this go out?", text: "" }, "work-around", clock).question.text, undefined);
});

test("an open question without a text gets one the same way", () => {
  const w = workspace({ prs: [] });
  const plain = { title: "Send the menu note?", question: "Can the menu note go out today?", options: OPTIONS, recommend: "A" };
  const first = askQuestion(w, MAIN, plain, "work-around", clock).question;
  const r = askQuestion(w, MAIN, { ...plain, text: NOTE }, "work-around", clock);
  assert.deepEqual([r.outcome, r.of, r.question.text], ["superseded", first.id, NOTE]);
  assert.equal(w.questions.filter(q => !q.closed).length, 1);
});

test("needs_you again with another text replaces the open question, and counts as created so it goes to the phone", () => {
  const w = workspace({ prs: [] });
  const call = (text?: string) => ({ kind: "decision", ask: "Pick the greeting", ...(text ? { text } : {}), decisions: [{ question: "Which greeting opens the note?", options: [{ label: "Hi all" }, { label: "Hello team" }], recommend: 0 }] });
  const run = (text?: string) => needsYouQuestions(w, MAIN, call(text), "work-around", clock, null);
  const [first] = run(NOTE).createdIds;
  for (const text of [NOTE, undefined]) assert.deepEqual([run(text).questionIds, run(text).createdIds], [[first], []]);
  const r = run("Shorter.");
  assert.equal(r.createdIds.length, 1); assert.notEqual(r.createdIds[0], first);
  assert.deepEqual(w.questions.filter(q => !q.closed).map(q => [q.id, q.text]), [[r.createdIds[0], "Shorter."]]);
  // A question asked with ask_question stays that: a later needs_you in the turn that leaves it out doesn't close it.
  const w2 = workspace({ prs: [] });
  askQuestion(w2, MAIN, { title: "Which greeting?", question: "Which greeting opens the note?", options: [{ letter: "A", label: "Hi all" }, { letter: "B", label: "Hello team" }], recommend: "A" }, "work-around", clock);
  const made = needsYouQuestions(w2, MAIN, call(NOTE), "work-around", clock, null);
  assert.equal(w2.questions.find(q => q.id === made.createdIds[0])!.via, "ask");
});

test("the Assistant's Done card follows a corrected text too", () => {
  const w = workspace({ prs: [] });
  const run = (text?: string) => needsYouQuestions(w, MAIN, { kind: "action", ask: "Send Dana the note", ...(text ? { text } : {}) }, "work-around", clock, null, null, { actionCard: true });
  run(NOTE); run(); assert.equal(w.questions.length, 1);
  const r = run("Shorter.");
  assert.deepEqual(w.questions.filter(q => !q.closed).map(q => [q.id, q.text]), [[r.createdIds[0], "Shorter."]]);
});

test("a needs_you text goes with one decision; two are refused with the way out", () => {
  const d = (question: string) => ({ question, options: [{ label: "Yes" }, { label: "No" }], recommend: 0 });
  assert.throws(() => validateNeedsYou({ kind: "decision", ask: "Two things to settle", text: NOTE, decisions: [d("Send it?"), d("Freeze it?")] }, noPr), /one decision.*ask_question/);
  assert.equal(validateNeedsYou({ kind: "decision", ask: "Can this go out?", text: NOTE, decisions: [d("Send it?")] }, noPr).text, NOTE);
});

test("on Slack it goes as plain text, so its marks are copied as they are", async t => {
  const directory = await tempDir(t, "ask-text-slack-");
  const posts: { text: string; mrkdwn?: boolean; blocks?: unknown[] }[] = [];
  const api = { postMessage: async (a: { channel: string; text: string; blocks?: unknown[] }) => { posts.push(a); return { channel: a.channel, ts: `1700000001.00000${posts.length}` }; } };
  const inbound = new SlackInbound({ directory, app: async () => "app1", withApi: async fn => fn(api as never), deliver: async () => {}, quietMs: 60_000, firstMs: 60_000 });
  t.after(() => inbound.stop());
  await inbound.message({ channel: "slack", key: "ev:1", dm: "D0ACMEDM01", ts: "1700000000.000100", threadTs: null, user: "U0ACMEDEV1", text: "hello", at: Date.now() });
  const d = new ChannelDecisions<string>({ directory, channel: "slack", text: slackText, cards: async () => [], bot: async () => "app1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock, shown: async words => words, question: async () => q,
    ...slackAsks({ answersCount: async () => true, link: async () => null, edit: async () => {}, reply: (text, key, agentId, root, buttons, plain) => inbound.reply(text, key, { kind: "agent", agentId, label: "acme" }, root, buttons, plain) }) });
  const text = "*Menu* is _final_: run `print` :tada:\n  a < b & c";
  const q = { id: "Q1", title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text };
  assert.equal(await d.forward({ chatId: "D0ACMEDM01", bot: "app1" }, MAIN, "ws-1", q), true);
  await d.press("D0ACMEDM01", (posts[0].blocks!.at(-1) as { elements: { value: string }[] }).elements[0].value);
  assert.deepEqual(posts[2].blocks, [{ type: "section", text: { type: "plain_text", text, emoji: false } }]);
  assert.match(posts[2].text, /a &lt; b &amp; c/);
  // The notification's line too: Slack reads that one as mrkdwn unless told not to.
  assert.deepEqual(posts.map(p => p.mrkdwn), [undefined, undefined, false]);
  assert.equal((posts[1].blocks as { text: { type: string } }[])[0].text.type, "mrkdwn");
  // The worker's own line passes it on.
  assert.match(await readFile("index.server.ts", "utf8"), /slackInbound\(\)\)\.reply\(text, key, await lineAuthor\(agentId\), root, buttons, plain\)/);
});

test("Copy text on a folded text copies all of it", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the note`).join("\n");
  let r: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { r = create(createElement(CopyText, { text: long, theme, compact: true })); });
    const words = r!.root.findAll(n => n.props.numberOfLines === 12);
    assert.ok(words.length, "the text is folded");
    const button = r!.root.findAll(n => typeof n.props.onPress === "function" && (n.props.title === "Copy text" || n.props.accessibilityLabel === "Copy text"))[0];
    copied.length = 0;
    await act(async () => { await (button.props.onPress as () => unknown)(); });
    assert.deepEqual(copied, [long]);
  } finally { await act(async () => { r?.unmount(); }); }
});

test("the text follows Content size, and so does the estimate that folds it; its buttons stay on Interface size", async () => {
  // 13 lines of 40 characters: short of the fold at the default size, two drawn lines each at double.
  const text = Array.from({ length: 13 }, () => "x".repeat(40)).join("\n");
  const drawn = async (content: number) => {
    let r: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { r = create(createElement(TypeScaleRoot, { theme: { fontSize: { base: 15, content, code: 12 } } as never }, createElement(CopyText, { text, theme, compact: false }))); });
      const size = (match: (n: { props: Record<string, unknown> }) => boolean) => Object.assign({}, ...[r!.root.findAll(n => (n.type as unknown) === "Text" && match(n))[0].props.style].flat(9).filter(Boolean)) as { fontSize: number; lineHeight: number };
      const words = size(n => n.props.children === text), button = size(n => n.props.children === "Copy text");
      return { words: [words.fontSize, words.lineHeight], button: button.fontSize, folded: r!.root.findAll(n => n.props.numberOfLines === 12).length > 0 };
    } finally { await act(async () => { r?.unmount(); }); }
  };
  const usual = await drawn(16), large = await drawn(32);
  assert.deepEqual([usual.words, usual.folded], [[13, 20], false]);
  assert.deepEqual([large.words, large.folded], [[26, 40], true]);
  assert.equal(large.button, usual.button);
});

test("a very long text is refused at once, and one that fits once its blank lines go is taken", () => {
  const started = performance.now();
  // Spaces inside the text: trimming with a pattern read this run again from each of its characters.
  assert.throws(() => checkedText(`x${" ".repeat(200_000)}!`), /up to 3000 characters/);
  assert.throws(() => checkedText(`x${"\n ".repeat(100_000)}!`), /up to 3000 characters/);
  assert.ok(performance.now() - started < 1_000, `took ${Math.round(performance.now() - started)} ms`);
  const most = "x".repeat(TEXT_MAX);
  assert.equal(checkedText(`${"\r\n".repeat(4_000)}${most}${"\n ".repeat(4_000)}`), most);
  assert.equal(checkedText("a\r\n".repeat(TEXT_MAX / 2))!.length, TEXT_MAX - 1);
});

test("only whole blank lines go: the last line keeps its spaces and tabs", () => {
  assert.equal(checkedText("\n \t\nDana\tMonday\t\t\n  \n\n"), "Dana\tMonday\t\t");
  assert.equal(checkedText("one\n\n  two  "), "one\n\n  two  ");
  for (const blank of ["", "  ", "\n \t\r\n"]) assert.equal(checkedText(blank), "");
});

test("a text answers only words that can mean it: a card the ask names is linked, renders it shows nowhere are refused", () => {
  const cards = [{ id: "menu-card", title: "Menu" }];
  const links = (question: string, at: { cards?: typeof cards; kept?: { url: string; label?: string }[] } = {}) => linksFor<{ url?: string; card?: string; label?: string }>({ question }, undefined, { cards: at.cards ?? [], agentId: MAIN, text: NOTE, kept: at.kept });
  for (const ask of ["Send Dana the note below", "Can I send the draft above?", "Paste this below.", "Send the reply I wrote", "Post it (text below)", "Send Dana the text in chat"]) assert.deepEqual(links(ask), [], ask);
  for (const ask of ["Do these renders look right?", "Is the page below fine to publish?", "Send the note below. Do these renders look right?", "Approve the design as shown above", "Send it, see attached"]) assert.throws(() => links(ask), /goes in text|show_card/, ask);
  assert.deepEqual(links("See the Menu card above, then send it", { cards }), [{ card: "menu-card" }]);
  assert.deepEqual(links("Send the note below, then see the Menu card above", { cards }), [{ card: "menu-card" }]);
  // What the ask it replaces linked still comes along.
  const kept = [{ url: "https://example.com/menu" }];
  assert.deepEqual(links("Send Dana the note below", { kept }), kept);
});

test("a task whose ask another question already covers says its text isn't on that question, and how to put it there", () => {
  const w = workspace({ prs: [] });
  const ask = { title: "Tell Dana the menu is frozen", question: "Send Dana the menu note?", options: [{ letter: "A", label: "Send it" }, { letter: "B", label: "Hold it" }], recommend: "A" };
  const q = askQuestion(w, MAIN, ask, "work-around", clock).question;
  const o = updateObligation(w, { title: ask.title, status: "blocked", ask: ask.question, text: NOTE, caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.equal(w.obligations[0].coveredBy, q.id);
  assert.match(coverNote(w, o.id)!, new RegExp(`text isn't on it.*ask_question.*text.*replaces=\\["${q.id}"\\]`));
  // On the question already: nothing to say.
  q.text = NOTE;
  assert.doesNotMatch(coverNote(w, o.id)!, /isn't on it/);
});

test("the Assistant's action asked again with another text keeps the context it leaves out", () => {
  const w = workspace({ prs: [] });
  const run = (text: string, context?: string) => needsYouQuestions(w, MAIN, { kind: "action", ask: "Send Dana the note", text, ...(context ? { context } : {}) }, "work-around", clock, null, null, { actionCard: true });
  run(NOTE, "Use the kitchen channel."); run("Shorter.");
  const open = () => w.questions.filter(q => !q.closed).map(q => [q.question, q.text]);
  assert.deepEqual(open(), [["Use the kitchen channel.", "Shorter."]]);
  run("Shortest.", "Use the front desk channel.");
  assert.deepEqual(open(), [["Use the front desk channel.", "Shortest."]]);
});

test("a repeat whose text is already on the card isn't told it is missing", async () => {
  assert.equal(foldedLinksNote([{ id: "Q1", via: "needs_you", text: NOTE }], { text: NOTE }), null);
  assert.match(foldedLinksNote([{ id: "Q1", via: "needs_you", text: "Older." }], { text: NOTE })!, /your text isn't on it/);
  assert.match(foldedLinksNote([{ id: "Q1", via: "needs_you" }], { text: NOTE })!, /your text isn't on it/);
  // Only the card without it is named, and links are still said back.
  const two = foldedLinksNote([{ id: "Q1", via: "ask", text: NOTE }, { id: "Q2", via: "ask" }], { text: NOTE })!;
  assert.match(two, /Q2/); assert.doesNotMatch(two, /Q1/);
  assert.match(foldedLinksNote([{ id: "Q1", via: "ask", text: NOTE }], { links: true, text: NOTE })!, /your links aren't on it/);
  assert.match(await readFile("index.server.ts", "utf8"), /foldedLinksNote\(linked\.shownAs, \{ links, text: ownText \}\)/);
});

test("Done counts for the text it was pressed on: a text changed since is refused, and every surface sends the one it showed", async () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, { title: "Tell Dana the menu is frozen", status: "blocked", need: "action", ask: "Send Dana the note below", text: NOTE, caller: MAIN });
  syncTaskQuestions(w, clock);
  const q = w.questions[0], pressed = { asked: q.question, askedText: q.text };
  updateObligation(w, { id: o.id, status: "blocked", text: "Shorter.", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.equal(w.questions[0].id, q.id, "the same card, its text replaced in place");
  assert.throws(() => developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, pressed), /text to send changed since you saw it, so nothing was sent/);
  assert.equal(w.questions[0].answer, null);
  // A text it had none of, and one that went, count as changes too; a client that doesn't say is taken as before.
  assert.throws(() => developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, { askedText: "" }), /changed since/);
  assert.equal(developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, { asked: q.question, askedText: "Shorter." }).answer!.choice, "A");
  const chips = rowChips({ key: "action", agentId: MAIN, workspaceId: "ws-1", questions: [{ id: "Q1", title: "Send it", question: "Send Dana the note below", text: NOTE, options: [{ letter: "A", label: "Done" }], recommend: null, need: "action" }] } as never)!;
  assert.equal((chips.target as { askedText?: string }).askedText, NOTE);
  // Each place that answers a question passes it on, down to the record.
  for (const [file, sends] of [["client/questions.tsx", 1], ["client/brief.tsx", 2], ["client/row-chips.tsx", 1], ["server/engine.ts", 1], ["index.server.ts", 1]] as const)
    assert.ok((await readFile(file, "utf8")).split("askedText").length > sends, file);
});

test("a text can't be cleared from an ask that points at it with nothing else there", () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, { title: "Tell Dana the menu is frozen", status: "blocked", need: "action", ask: "Send Dana the note below", text: NOTE, caller: MAIN });
  assert.throws(() => updateObligation(w, { id: o.id, status: "blocked", text: "", caller: MAIN }), /goes in text/);
  assert.equal(w.obligations[0].text, NOTE);
  // Said to mean something else, or pointing at nothing: cleared.
  updateObligation(w, { id: o.id, status: "blocked", text: "", links: [], caller: MAIN });
  assert.equal(w.obligations[0].text, undefined);
  const plain = updateObligation(w, { title: "Call the kitchen", status: "blocked", need: "action", ask: "Call the kitchen about Monday", links: [{ label: "Menu", url: "https://example.com/menu" }], text: NOTE, caller: MAIN });
  updateObligation(w, { id: plain.id, status: "blocked", text: "", caller: MAIN });
  assert.deepEqual([w.obligations[1].text, w.obligations[1].links?.length], [undefined, 1]);
  const ask = { title: "Send this note?", question: "Can I send the note below?", options: [] };
  const first = askQuestion(w, MAIN, { ...ask, text: NOTE }, "work-around", clock).question;
  assert.throws(() => askQuestion(w, MAIN, { ...ask, text: "" }, "work-around", clock), /goes in text/);
  assert.deepEqual([first.closed, first.text], [null, NOTE]);
  const cleared = askQuestion(w, MAIN, { ...ask, text: "", links: [] }, "work-around", clock);
  assert.equal(cleared.question.text, undefined); assert.match(cleared.instruction, /Its text to send is gone/);
});

for (const line of ["slack", "telegram"] as const) test(`on ${line} a typed letter never answers a question that replaced the one it was typed for; its button does`, async t => {
  const directory = await tempDir(t, `ask-text-${line}-replaced-`);
  let sent = 0; const answers: string[] = [], buttons: string[] = [];
  const make = () => new ChannelDecisions<string>({ directory, channel: line, ...(line === "slack" ? { text: slackText, threadOf: () => "root" } : {}), cards: async () => [], bot: async () => "b", edit: async () => {}, name: async () => "acme", now: () => clock + sent,
    answer: async (_w, id, choice) => { answers.push(`${id}:${choice}`); }, send: async (_route, _text, _key, _agent, rows) => { if (rows.length) buttons.push(rows[0][0].data); return `m${++sent}`; } });
  let d = make();
  const route = { chatId: "c", bot: "b" };
  const q = (id: string, text: string, closed: unknown = null) => ({ id, title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text, closed });
  await d.forward(route, MAIN, "ws-1", q("Q1", NOTE));
  await d.forward(route, MAIN, "ws-1", q("Q2", "Shorter."));
  await d.questionsChanged([{ id: "ws-1", questions: [q("Q1", NOTE, { reason: "Superseded by Q2." }), q("Q2", "Shorter.")] }]);
  // A restart in between forgets nothing.
  d = make();
  const thread = line === "slack" ? "root" : null;
  assert.equal(await d.claims("c", thread, "a"), true);
  assert.match((await d.typed("c", thread, "a"))!, /changed/i);
  assert.deepEqual(answers, []);
  // On Telegram a reply to the new question's own message says which; in a Slack thread its button does.
  if (line === "telegram") await d.typed("c", `m${sent}`, "a"); else await d.press("c", buttons[1]);
  assert.deepEqual(answers, ["Q2:A"]);
  // A question that replaced nothing is answered by its letter as before.
  await d.forward(route, MAIN, "ws-1", q("Q3", "Another."));
  assert.equal(await d.typed("c", thread, "a"), null);
  assert.deepEqual(answers, ["Q2:A", "Q3:A"]);
});

test("a text answers \"the note below\", never \"the PRs linked below\"", () => {
  assert.deepEqual(linksFor({ question: "Send Dana the note below" }, undefined, { cards: [], agentId: null, text: "The kitchen is ready." }), []);
  assert.throws(() => linksFor({ question: "Send Dana the PRs linked below" }, undefined, { cards: [], agentId: null, text: "The kitchen is ready." }), /links:\[/);
});
