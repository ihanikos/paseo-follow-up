import test from "node:test";
import assert from "node:assert/strict";
import { DEVELOPER } from "../shared/actor";
import { ASSISTANT_KEY } from "../shared/model";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { slackText } from "../server/slack-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-its-plan on Slack and Telegram: the message says what a press starts, in the worker's words, whoever
// wrote the rest of it, and a press there is the same press as the app's. Invented data only.

const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText as DecisionText]];
for (const [channel, text] of LINES) {
  const setup = async (t: { after(fn: () => unknown): void }) => {
    const f = await heldFixture(t);
    const sent: { text: string; buttons: { text: string; data: string }[] }[] = [];
    const line = new ChannelDecisions<string>({ directory: fileTempDir("one-press-line-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined,
      send: async (_route, words, _key, _by, buttons) => { sent.push({ text: words, buttons: buttons.flat() }); return `m${sent.length}`; },
      answer: async (workspaceId, questionId, choice, words) => { await f.parts.engine.answer(workspaceId, questionId, choice, words, "send", DEVELOPER); } });
    const dry = await f.plan({ linear_keys: ["ACME-12", "ACME-14"], project: "acme/app", task: "Footer <first>." });
    const id = await f.card("Two small issues are free", [{ label: "Tidy up", approves: [dry.askPlanId!] }, { label: "Skip" }]);
    return { f, line, sent, id, route: { chatId: "c1", bot: "bot" } };
  };
  const says = (words: string) => {
    assert.equal(words.match(/A\. Start 1 workspace in acme\/app: ACME-12, ACME-14/g)?.length, 1, "what A starts, said once");
    assert.match(words, /[Nn]amed "ACME-12 Title of ACME-12 \+1", on a new branch from main, with Claude\./);
    assert.doesNotMatch(words, /not the developer's words|is background/, "the heading is for the new agent, not for the developer");
    assert.match(words, /Footer &lt;first&gt;\./, "the brief too, as text");
  };

  test(`${channel}: a card that goes there says what a press starts, and a press starts it once`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    assert.equal(await line.forward(route, "a1", ASSISTANT_KEY, await f.question(id)), true);
    says(sent[0]!.text);
    const told = await Promise.all([line.press("c1", sent[0]!.buttons[0]!.data), line.press("c1", sent[0]!.buttons[0]!.data), f.press(id).then(() => null, () => null)]);
    await f.settle();
    assert.equal(f.made.length, 1, JSON.stringify(told));
    assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /Already answered/);
  });

  test(`${channel}: under the Assistant's own message too, whatever its words say`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    await line.put(route, "a1", "Nothing starts if you press A.", "put-1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
    says(sent[0]!.text);
    await line.press("c1", sent[0]!.buttons[1]!.data); await f.settle();
    assert.deepEqual(f.made, [], "Skip");
  });

  test(`${channel}: a press that couldn't be recorded isn't "already answered"`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    await line.forward(route, "a1", ASSISTANT_KEY, await f.question(id));
    const answer = f.parts.engine.answer.bind(f.parts.engine);
    f.parts.engine.answer = async () => { throw new Error("disk full"); };
    assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /didn't go through/);
    f.parts.engine.answer = answer;
    await line.press("c1", sent[0]!.buttons[0]!.data); await f.settle();
    assert.equal(f.made.length, 1);
  });
}

test("work without an issue: its name is said once, and whole when the option cuts it", async t => {
  const f = await heldFixture(t);
  const option = async (title: string) => {
    const dry = await f.plan({ project: "acme/app", title, task: "Give refunds their own column." });
    return (await f.question(await f.card(`Start on ${title}?`, [{ label: "Yes", approves: [dry.askPlanId!] }, { label: "Skip" }]))).options[0]!;
  };
  const short = await option("Refunds column");
  assert.match(short.label, /"Refunds column"/);
  assert.equal(short.consequence, "On a new branch from main, with Claude.");
  const long = `Refunds column ${"and its totals ".repeat(6)}at the end`;
  const cut = await option(long);
  assert.ok(!cut.label.includes(long) && cut.consequence!.includes(`Named "${long}"`), `${cut.label} | ${cut.consequence}`);
});
