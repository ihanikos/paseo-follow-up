import test from "node:test";
import assert from "node:assert/strict";
import { ASSISTANT_KEY } from "../shared/model";
import type { Question } from "../shared/questions";
import { ChannelDecisions } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { slackText } from "../server/slack-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-its-plan: a card that comes back after its start in chat failed reaches Slack and Telegram again, once
// for each time it came back, and its old message starts nothing. Stand-ins for both lines; invented data only.

const GO = "yes, start a new workspace for it";
for (const [channel, text] of [["telegram", botText], ["slack", slackText]] as const) test(`a card that came back goes to ${channel} again, once, with the reason; its old message starts nothing`, async t => {
  const f = await heldFixture(t);
  const sent: { words: string; key: string; buttons: { text: string; data: string }[] }[] = [], edits: { id: string; words: string }[] = [];
  const directory = fileTempDir("came-back-");
  // The line's own path sends one message per key.
  const open = () => new ChannelDecisions<string>({ shown: async (words: string) => words, directory, channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async (_chat, id, words) => { edits.push({ id, words }); },
    send: async (_route, words, key, _by, buttons) => { const at = sent.findIndex(s => s.key === key); return `m${at >= 0 ? at + 1 : sent.push({ words, key, buttons: buttons.flat() })}`; },
    answer: async (_w, id, choice, words, shown) => { await f.press(id, choice, words, undefined, [], shown); } });
  let line = open();
  const route = { chatId: "c1", bot: "bot" }, seen = async () => line.questionsChanged([{ id: ASSISTANT_KEY, questions: await f.questions() }]);
  const forward = (q: Question, again?: boolean) => line.forward(route, "a1", ASSISTANT_KEY, q, again);
  const dry = await f.plan({ task: "Move the export's old settings page.", title: "Export settings page", project: "acme/app" });
  const id = await f.card("Move the export settings page?", [{ label: "Yes", approves: [dry.askPlanId!] }, { label: "Not now" }]);
  assert.equal(await forward(await f.question(id)), true);
  assert.equal(await forward(await f.question(id)), false, "an ordinary card goes once");

  const failsInChat = async () => {
    f.typed(GO);
    const plan = await f.plan({ task: "Move the export's old settings page, and test it.", title: "Export settings page", project: "acme/app" });
    f.world.creating = async () => { f.world.creating = null; await seen(); throw new Error("no space left"); };
    await f.confirm(plan.planId!); await f.settle(); await seen();
    return f.reopened.at(-1)!;
  };
  for (const n of [1, 2]) {
    const back = await failsInChat();
    assert.equal(edits.length, 2 * n - 1); assert.match(edits.at(-1)!.words, /Closed in Paseo\.$/, "the message before says that it closed");
    assert.equal(await forward(back.question, back.again), true);
    assert.deepEqual([edits.length, edits.at(-1)!.id], [2 * n, `m${n}`], "then that it was sent again, and no older one changes"); assert.match(edits.at(-1)!.words, /sent again as it is now\.$/);
    line = open();
    assert.equal(await forward(back.question, back.again), false, "never twice for one time, after a restart too");
    assert.equal(await forward(await f.question(id)), false, "and not as an ordinary card");
    assert.equal(sent.length, n + 1);
    assert.match(sent.at(-1)!.words, /The start in chat failed: no space left/);
    assert.equal(sent.at(-1)!.words.split("Move the export settings page?").length, 2, "the question once");
    assert.equal(sent.at(-1)!.buttons[0]!.text.replace("\u2605 ", ""), "A. Start 1 workspace");
  }
  for (const old of sent.slice(0, -1)) await line.press("c1", old.buttons[0]!.data);
  await f.settle();
  assert.deepEqual([f.made.length, (await f.question(id)).answer], [0, null]);
  await line.press("c1", sent.at(-1)!.buttons[0]!.data); await f.settle();
  await line.press("c1", sent.at(-1)!.buttons[0]!.data); await f.settle();
  assert.equal(f.made.length, 1);
});
