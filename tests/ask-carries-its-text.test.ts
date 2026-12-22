import test from "node:test";
import assert from "node:assert/strict";
import { linksFor } from "../shared/points-at";
import { mkdir, readFile } from "node:fs/promises";
import { askQuestion, needsYouLinks, needsYouQuestions, syncTaskQuestions } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { ChannelDecisions, TelegramDecisions } from "../server/telegram-decisions";
import { TEXT_MAX, checkedText } from "../shared/ask-text";
import { validateNeedsYou } from "../shared/brief";
import { listEntry, type ListWorkspace } from "../shared/list";
import { SlackInbound } from "../server/slack-inbound";
import { slackText } from "../server/slack-text";
import { act, create, createElement, theme } from "./support/render";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";
const { CopyText } = await import("../client/copy-text");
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

test("on Telegram it is its own message before the question; when it can't go, the question says where it is", async t => {
  for (const fails of [false, true]) {
    const directory = await tempDir(t, "ask-text-"); await mkdir(directory, { recursive: true });
    const sent: { text: string; key: string; buttons: number }[] = [];
    const d = new TelegramDecisions({ directory, cards: async () => [], bot: async () => "1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock,
      send: async (_route, text, key, _agent, buttons) => { if (fails && key.endsWith(":text")) throw new Error("offline"); sent.push({ text, key, buttons: buttons.length }); return sent.length; } });
    assert.equal(await d.forward({ chatId: 5, bot: "1" }, MAIN, "ws-1", { id: "Q1", title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text: "a < b\nc" }), true);
    if (fails) { assert.equal(sent.length, 1); assert.match(sent[0].text, /In Paseo: <b>The text to send<\/b>/); }
    else { assert.deepEqual(sent.map(s => [s.key, s.buttons]), [["decision:ws-1:Q1:text", 0], ["decision:ws-1:Q1", 1]]); assert.equal(sent[0].text, "a &lt; b\nc"); assert.doesNotMatch(sent[1].text, /In Paseo/); }
  }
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
  const posts: { text: string; blocks?: unknown[] }[] = [];
  const api = { postMessage: async (a: { channel: string; text: string; blocks?: unknown[] }) => { posts.push(a); return { channel: a.channel, ts: `1700000001.00000${posts.length}` }; } };
  const inbound = new SlackInbound({ directory, app: async () => "app1", withApi: async fn => fn(api as never), deliver: async () => {}, quietMs: 60_000, firstMs: 60_000 });
  t.after(() => inbound.stop());
  await inbound.message({ channel: "slack", key: "ev:1", dm: "D0ACMEDM01", ts: "1700000000.000100", threadTs: null, user: "U0ACMEDEV1", text: "hello", at: Date.now(), files: false });
  const d = new ChannelDecisions<string>({ directory, channel: "slack", text: slackText, cards: async () => [], bot: async () => "app1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock,
    send: async (route, text, key, agentId, buttons, _pictures, plain) => (await inbound.reply(text, key, { kind: "agent", agentId, label: "acme" }, route.replyTo ?? null, buttons.flat(), plain)).ts });
  const text = "*Menu* is _final_: run `print` :tada:\n  a < b & c";
  assert.equal(await d.forward({ chatId: "D0ACMEDM01", bot: "app1" }, MAIN, "ws-1", { id: "Q1", title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text }), true);
  assert.deepEqual(posts[0].blocks, [{ type: "section", text: { type: "plain_text", text, emoji: false } }]);
  assert.match(posts[0].text, /a &lt; b &amp; c/);
  assert.equal((posts[1].blocks as { text: { type: string } }[])[0].text.type, "mrkdwn");
  // The worker's own line passes it on.
  assert.match(await readFile("index.server.ts", "utf8"), /buttons\.flat\(\), plain\)/);
});

test("Copy text on a folded text copies all of it", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the note`).join("\n");
  let r: ReturnType<typeof create> | undefined;
  await act(async () => { r = create(createElement(CopyText, { text: long, theme, compact: true })); });
  const words = r!.root.findAll(n => n.props.numberOfLines === 12);
  assert.ok(words.length, "the text is folded");
  const button = r!.root.findAll(n => typeof n.props.onPress === "function" && (n.props.title === "Copy text" || n.props.accessibilityLabel === "Copy text"))[0];
  copied.length = 0;
  await act(async () => { await (button.props.onPress as () => unknown)(); });
  assert.deepEqual(copied, [long]);
  await act(async () => { r!.unmount(); });
});

test("a text answers \"the note below\", never \"the PRs linked below\"", () => {
  assert.deepEqual(linksFor({ question: "Send Dana the note below" }, undefined, { cards: [], agentId: null, text: "The kitchen is ready." }), []);
  assert.throws(() => linksFor({ question: "Send Dana the PRs linked below" }, undefined, { cards: [], agentId: null, text: "The kitchen is ready." }), /links:\[/);
});
